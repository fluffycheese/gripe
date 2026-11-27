import { buildAttributionMatrix } from './attribution.js';
import { computeAuditAccounting } from './pre-parser.js';
import {
  TRIAGE_JSON_SCHEMA,
  buildSynthesisPrompt,
  buildTriageBatchPrompts,
  parseImportedMarkdownReport,
  parseTriageBatchResponse
} from './prompts.js';
import { buildCompleteReportBundle } from './reports.js';
import {
  DIRECT_API_VENDOR_MODELS,
  isAgyOnlyModelSlug,
  type AuditAccounting,
  type DirectApiVendor,
  type ExclusionEntry,
  type Investigation,
  type LlmExecutionConfig,
  type TriageVerdict
} from './types.js';

export interface LocalBridgeHealthResult {
  ok: boolean;
  runner?: string;
  agyPath?: string;
  platform?: string;
  defaultTriageModel?: string;
  defaultSynthesisModel?: string;
  error?: string;
}

export interface ProviderModelsResult {
  ok: boolean;
  models: string[];
  triageModel: string;
  synthesisModel: string;
  error?: string;
}

function normalizeBaseUrl(url: string | undefined, fallback: string): string {
  const raw = (url || fallback).trim();
  return raw.replace(/\/+$/, '');
}

/** Recursively clones a JSON Schema while omitting additionalProperties for Gemini OpenAPI compatibility. */
export function toGeminiResponseSchema(schema: object): Record<string, unknown> {
  const clone = (value: unknown): unknown => {
    if (Array.isArray(value)) {
      return value.map(clone);
    }
    if (value !== null && typeof value === 'object') {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(value)) {
        if (k === 'additionalProperties') continue;
        out[k] = clone(v);
      }
      return out;
    }
    return value;
  };
  return clone(schema) as Record<string, unknown>;
}

function resolveEffectiveModel(
  config: LlmExecutionConfig,
  requestedModel: string,
  hasJsonSchema: boolean
): string {
  let candidate = (requestedModel || '').trim();
  if (config.mode !== 'direct_api') {
    return candidate;
  }
  if (config.vendor === 'gemini') {
    candidate = candidate.replace(/^models\//i, '');
  }
  if (!candidate || isAgyOnlyModelSlug(candidate)) {
    const defaults = DIRECT_API_VENDOR_MODELS[config.vendor] ?? DIRECT_API_VENDOR_MODELS.gemini;
    return hasJsonSchema ? defaults.triageModel : defaults.synthesisModel;
  }
  return candidate;
}

function sleep(ms: number): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function computeRetryDelayMs(res: Response, attempt: number, baseDelayMs: number): number {
  const maxCapMs = baseDelayMs < 100 ? Math.max(baseDelayMs * 4, 20) : 15_000;
  let delayMs = Math.min(maxCapMs, baseDelayMs * Math.pow(2, attempt));
  const retryAfterRaw = res.headers?.get('Retry-After');
  if (retryAfterRaw && /^\d+(?:\.\d+)?$/.test(retryAfterRaw.trim())) {
    const retryAfterMs = Math.round(Number(retryAfterRaw.trim()) * 1000);
    delayMs = Math.min(maxCapMs, Math.max(delayMs, retryAfterMs));
  }
  return delayMs;
}

async function fetchWithRetry(
  fetchImpl: typeof fetch,
  url: string,
  init: RequestInit,
  maxRetries: number,
  baseDelayMs: number
): Promise<Response> {
  let res: Response | null = null;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    res = await fetchImpl(url, init);
    if ((res.status !== 429 && res.status !== 503) || attempt >= maxRetries) {
      return res;
    }
    const delayMs = computeRetryDelayMs(res, attempt, baseDelayMs);
    await sleep(delayMs);
  }
  return res as Response;
}

export async function checkLocalBridgeHealth(
  bridgeUrl = 'http://127.0.0.1:43110',
  fetchImpl: typeof fetch = globalThis.fetch
): Promise<LocalBridgeHealthResult> {
  const baseUrl = normalizeBaseUrl(bridgeUrl, 'http://127.0.0.1:43110');
  try {
    const res = await fetchImpl(`${baseUrl}/health`, { method: 'GET' });
    if (!res.ok) {
      return {
        ok: false,
        error: `Local bridge returned HTTP ${res.status}`
      };
    }
    const data = (await res.json()) as Record<string, unknown>;
    return {
      ok: Boolean(data.ok),
      runner: typeof data.runner === 'string' ? data.runner : undefined,
      agyPath: typeof data.agyPath === 'string' ? data.agyPath : undefined,
      platform: typeof data.platform === 'string' ? data.platform : undefined,
      defaultTriageModel:
        typeof data.defaultTriageModel === 'string' ? data.defaultTriageModel : undefined,
      defaultSynthesisModel:
        typeof data.defaultSynthesisModel === 'string' ? data.defaultSynthesisModel : undefined,
      error: typeof data.error === 'string' ? data.error : undefined
    };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err)
    };
  }
}

async function readErrorBody(res: Response, maxLen = 400): Promise<string> {
  try {
    const text = await res.text();
    return text.slice(0, maxLen);
  } catch {
    return '';
  }
}

const geminiFallbackCache = new Map<string, string>();

export function clearGeminiFallbackCache(): void {
  geminiFallbackCache.clear();
}

/** Extracts a suggested Gemini replacement model slug from a Google API 404 error body. */
export function extractSuggestedGeminiModelFromError(
  errorBody: string,
  failedModel: string
): string | null {
  if (!errorBody) return null;
  const failedSlug = failedModel.replace(/^models\//i, '').trim().toLowerCase();
  const primaryMatches = errorBody.matchAll(/(?:use|to)\s+models\/([a-z0-9._-]+)/gi);
  for (const match of primaryMatches) {
    const candidate = (match[1] || '').replace(/\.+$/, '').trim();
    if (candidate && candidate.toLowerCase() !== failedSlug) {
      return candidate;
    }
  }
  const fallbackMatches = errorBody.matchAll(/models\/([a-z0-9._-]+)/gi);
  for (const match of fallbackMatches) {
    const candidate = (match[1] || '').replace(/\.+$/, '').trim();
    if (candidate && candidate.toLowerCase() !== failedSlug) {
      return candidate;
    }
  }
  return null;
}

/** Builds a deduplicated Gemini fallback model chain excluding the failed primary model. */
export function buildGeminiFallbackChain(
  primaryModel: string,
  hasJsonSchema: boolean,
  suggestedModel?: string | null
): string[] {
  const normalizedPrimary = primaryModel.replace(/^models\//i, '').trim();
  const defaults = hasJsonSchema
    ? [
        'gemini-3.5-flash-lite',
        'gemini-3.5-flash',
        'gemini-flash-lite-latest',
        'gemini-flash-latest',
        'gemini-2.5-flash',
        'gemini-2.5-flash-lite',
        'gemini-2.0-flash'
      ]
    : [
        'gemini-3.5-flash',
        'gemini-3.5-pro',
        'gemini-flash-latest',
        'gemini-3.5-flash-lite',
        'gemini-2.5-flash',
        'gemini-2.5-pro',
        'gemini-2.0-flash'
      ];

  const rawCandidates = [
    ...(suggestedModel ? [suggestedModel.replace(/^models\//i, '').trim()] : []),
    ...defaults
  ];

  const seen = new Set<string>();
  const result: string[] = [];
  for (const item of rawCandidates) {
    if (!item) continue;
    const key = item.toLowerCase();
    if (key === normalizedPrimary.toLowerCase() || seen.has(key)) continue;
    seen.add(key);
    result.push(item);
  }
  return result;
}

async function callGeminiGenerateContent(params: {
  base: string;
  apiKey: string;
  targetModel: string;
  body: Record<string, unknown>;
  fetchImpl: typeof fetch;
  maxRetries: number;
  retryBaseDelayMs: number;
}): Promise<
  | { ok: true; text: string }
  | { ok: false; status: number; statusText: string; detail: string }
> {
  const { base, apiKey, targetModel, body, fetchImpl, maxRetries, retryBaseDelayMs } = params;
  const url = `${base}/models/${encodeURIComponent(targetModel)}:generateContent?key=${encodeURIComponent(apiKey)}`;
  const res = await fetchWithRetry(
    fetchImpl,
    url,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey
      },
      body: JSON.stringify(body)
    },
    maxRetries,
    retryBaseDelayMs
  );
  if (!res.ok) {
    return {
      ok: false,
      status: res.status,
      statusText: res.statusText,
      detail: await readErrorBody(res, 1000)
    };
  }
  const data = (await res.json()) as {
    candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
  };
  const text =
    data.candidates?.[0]?.content?.parts
      ?.map((p) => p.text || '')
      .join('')
      .trim() || '';
  if (!text) throw new Error('Gemini API returned no candidate text.');
  return { ok: true, text };
}

function buildChatMessages(prompt: string, systemInstruction?: string) {
  const messages: Array<{ role: 'system' | 'user'; content: string }> = [];
  if (systemInstruction && systemInstruction.trim()) {
    messages.push({ role: 'system', content: systemInstruction.trim() });
  }
  messages.push({ role: 'user', content: prompt });
  return messages;
}

export async function executeLlmPrompt(params: {
  config: LlmExecutionConfig;
  prompt: string;
  systemInstruction?: string;
  model: string;
  jsonSchema?: object;
  fetchImpl?: typeof fetch;
  maxRetries?: number;
  retryBaseDelayMs?: number;
}): Promise<string> {
  const { config, prompt, systemInstruction, model, jsonSchema } = params;
  const fetchImpl = params.fetchImpl ?? globalThis.fetch;
  const maxRetries = params.maxRetries ?? (config.mode === 'direct_api' ? 2 : 0);
  const retryBaseDelayMs = params.retryBaseDelayMs ?? 1500;

  if (config.mode === 'prompt_handoff') {
    throw new Error(
      'Prompt Handoff Mode does not execute automated LLM requests. Use "Copy Dynamic Prompt & Clean Evidence" and paste the AI Markdown response into the UI importer.'
    );
  }

  const effectiveModel = resolveEffectiveModel(config, model, Boolean(jsonSchema));

  if (config.mode === 'local_cli') {
    const baseUrl = normalizeBaseUrl(config.bridgeUrl, 'http://127.0.0.1:43110');
    let res: Response;
    try {
      res = await fetchWithRetry(
        fetchImpl,
        `${baseUrl}/api/llm`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            model: effectiveModel,
            prompt,
            ...(systemInstruction ? { systemInstruction } : {}),
            ...(jsonSchema ? { jsonSchema } : {})
          })
        },
        maxRetries,
        retryBaseDelayMs
      );
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      throw new Error(
        `Cannot reach GRIPE Local CLI Bridge at ${baseUrl} (${detail}). Start the bridge in your terminal with "npm run bridge" (in /home/stevej/git/gripe), or switch Mode to "Prompt Handoff" or "Direct REST API".`
      );
    }

    if (!res.ok) {
      const detail = await readErrorBody(res);
      throw new Error(`Local CLI bridge error (HTTP ${res.status}): ${detail || res.statusText}`);
    }

    const data = (await res.json()) as { ok?: boolean; text?: string; error?: string };
    if (!data.ok || typeof data.text !== 'string') {
      throw new Error(data.error || 'Local CLI bridge returned an empty or invalid response.');
    }
    return data.text;
  }

  // direct_api mode
  const vendor = config.vendor;
  const apiKey = (config.apiKey || '').trim();

  if (vendor !== 'ollama' && !apiKey) {
    throw new Error(`Missing API key for Direct REST API vendor "${vendor}".`);
  }

  if (vendor === 'gemini') {
    const base = normalizeBaseUrl(
      config.apiEndpoint,
      'https://generativelanguage.googleapis.com/v1beta'
    );
    const body: Record<string, unknown> = {
      contents: [{ role: 'user', parts: [{ text: prompt }] }]
    };
    if (systemInstruction && systemInstruction.trim()) {
      body.systemInstruction = { parts: [{ text: systemInstruction.trim() }] };
    }
    if (jsonSchema) {
      body.generationConfig = {
        temperature: 0.1,
        responseMimeType: 'application/json',
        responseSchema: toGeminiResponseSchema(jsonSchema)
      };
    }

    const cacheKey = `${apiKey}::${effectiveModel}`;
    const initialModel = geminiFallbackCache.get(cacheKey) ?? effectiveModel;
    const firstAttempt = await callGeminiGenerateContent({
      base,
      apiKey,
      targetModel: initialModel,
      body,
      fetchImpl,
      maxRetries,
      retryBaseDelayMs
    });

    if (firstAttempt.ok) {
      return firstAttempt.text;
    }

    if (firstAttempt.status !== 404) {
      throw new Error(
        `Gemini API error (HTTP ${firstAttempt.status}): ${firstAttempt.detail.slice(0, 400) || firstAttempt.statusText}`
      );
    }

    if (initialModel !== effectiveModel) {
      geminiFallbackCache.delete(cacheKey);
    }

    const suggested = extractSuggestedGeminiModelFromError(firstAttempt.detail, initialModel);
    const fallbackCandidates = buildGeminiFallbackChain(
      initialModel,
      Boolean(jsonSchema),
      suggested
    ).slice(0, 3);

    for (const candidateModel of fallbackCandidates) {
      const fallbackAttempt = await callGeminiGenerateContent({
        base,
        apiKey,
        targetModel: candidateModel,
        body,
        fetchImpl,
        maxRetries,
        retryBaseDelayMs
      });
      if (fallbackAttempt.ok) {
        geminiFallbackCache.set(cacheKey, candidateModel);
        return fallbackAttempt.text;
      }
      if (fallbackAttempt.status !== 404) {
        throw new Error(
          `Gemini API error (HTTP ${fallbackAttempt.status}): ${fallbackAttempt.detail.slice(0, 400) || fallbackAttempt.statusText}`
        );
      }
    }

    const hint = ` Model "${effectiveModel}" was not found. Click "Test Key & Load Models" or select gemini-3.5-flash-lite / gemini-2.5-flash-lite / gemini-2.5-flash.`;
    throw new Error(
      `Gemini API error (HTTP ${firstAttempt.status}): ${firstAttempt.detail.slice(0, 400) || firstAttempt.statusText}${hint}`
    );
  }

  if (vendor === 'openrouter' || vendor === 'openai') {
    const defaultUrl =
      vendor === 'openrouter'
        ? 'https://openrouter.ai/api/v1/chat/completions'
        : 'https://api.openai.com/v1/chat/completions';
    const url = (config.apiEndpoint || defaultUrl).trim();
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`
    };
    if (vendor === 'openrouter') {
      headers['X-Title'] = 'GRIPE Extension';
    }

    const schemaRootType = (jsonSchema as { type?: string } | undefined)?.type;
    const body: Record<string, unknown> = {
      model: effectiveModel,
      messages: buildChatMessages(prompt, systemInstruction),
      ...(jsonSchema && schemaRootType === 'object'
        ? { response_format: { type: 'json_object' } }
        : {})
    };

    const res = await fetchWithRetry(
      fetchImpl,
      url,
      {
        method: 'POST',
        headers,
        body: JSON.stringify(body)
      },
      maxRetries,
      retryBaseDelayMs
    );
    if (!res.ok) {
      const detail = await readErrorBody(res);
      throw new Error(`${vendor} API error (HTTP ${res.status}): ${detail || res.statusText}`);
    }
    const data = (await res.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    const text = data.choices?.[0]?.message?.content?.trim() || '';
    if (!text) throw new Error(`${vendor} API returned empty message content.`);
    return text;
  }

  if (vendor === 'anthropic') {
    const url = (config.apiEndpoint || 'https://api.anthropic.com/v1/messages').trim();
    const body: Record<string, unknown> = {
      model: effectiveModel,
      max_tokens: 4096,
      ...(systemInstruction && systemInstruction.trim()
        ? { system: systemInstruction.trim() }
        : {}),
      messages: [{ role: 'user', content: prompt }]
    };

    const res = await fetchWithRetry(
      fetchImpl,
      url,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': apiKey,
          'anthropic-version': '2023-06-01'
        },
        body: JSON.stringify(body)
      },
      maxRetries,
      retryBaseDelayMs
    );
    if (!res.ok) {
      const detail = await readErrorBody(res);
      throw new Error(`Anthropic API error (HTTP ${res.status}): ${detail || res.statusText}`);
    }
    const data = (await res.json()) as {
      content?: Array<{ type?: string; text?: string }>;
    };
    const text =
      data.content
        ?.filter((c) => c.type === 'text' && typeof c.text === 'string')
        .map((c) => c.text)
        .join('')
        .trim() || '';
    if (!text) throw new Error('Anthropic API returned empty content.');
    return text;
  }

  // ollama
  const url = (config.apiEndpoint || 'http://localhost:11434/api/chat').trim();
  const body: Record<string, unknown> = {
    model: effectiveModel,
    stream: false,
    messages: buildChatMessages(prompt, systemInstruction),
    ...(jsonSchema ? { format: jsonSchema } : {})
  };
  const res = await fetchWithRetry(
    fetchImpl,
    url,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    },
    maxRetries,
    retryBaseDelayMs
  );
  if (!res.ok) {
    const detail = await readErrorBody(res);
    throw new Error(`Ollama API error (HTTP ${res.status}): ${detail || res.statusText}`);
  }
  const data = (await res.json()) as {
    message?: { content?: string };
    response?: string;
  };
  const text = (data.message?.content || data.response || '').trim();
  if (!text) throw new Error('Ollama returned an empty response.');
  return text;
}

const GEMINI_EXCLUDED_MODEL_RE =
  /embedding|imagen|veo|aqa|tts|image-generation|robotics|-image(?:-|$)/i;

function getGeminiVariantRank(suffix: string): number {
  const lower = suffix.toLowerCase();
  if (lower === 'flash-lite') return 0;
  if (lower === 'flash') return 1;
  if (lower === 'pro') return 2;
  if (lower.startsWith('flash-lite')) return 3;
  if (lower.startsWith('flash')) return 4;
  if (lower.startsWith('pro')) return 5;
  return 6;
}

function parseGeminiSortMeta(id: string): { version: number; rank: number } {
  const lower = id.toLowerCase();
  const versioned = /^gemini-(\d+(?:\.\d+)?)(?:-(.+))?$/i.exec(lower);
  if (versioned) {
    const version = Number(versioned[1]);
    const suffix = versioned[2] ?? '';
    return { version, rank: getGeminiVariantRank(suffix) };
  }
  const latestAlias = /^gemini-(.+)-latest$/i.exec(lower);
  if (latestAlias) {
    return { version: 2.1, rank: getGeminiVariantRank(latestAlias[1]) };
  }
  const legacyGemini = /^gemini-(.+)$/i.exec(lower);
  if (legacyGemini) {
    return { version: -1, rank: getGeminiVariantRank(legacyGemini[1]) };
  }
  return { version: -2, rank: 6 };
}

/** Sorts Gemini model IDs descending by numeric version and ascending by variant tier. */
export function compareGeminiModels(a: string, b: string): number {
  const ma = parseGeminiSortMeta(a);
  const mb = parseGeminiSortMeta(b);
  if (ma.version !== mb.version) {
    return mb.version - ma.version;
  }
  if (ma.rank !== mb.rank) {
    return ma.rank - mb.rank;
  }
  return a.localeCompare(b);
}

function pickVerifiedModels(
  vendor: DirectApiVendor,
  models: string[]
): { triageModel: string; synthesisModel: string } {
  const defaults = DIRECT_API_VENDOR_MODELS[vendor] ?? DIRECT_API_VENDOR_MODELS.gemini;
  if (!models.length) {
    return {
      triageModel: defaults.triageModel,
      synthesisModel: defaults.synthesisModel
    };
  }

  if (vendor === 'gemini') {
    const triageModel = models.includes(defaults.triageModel)
      ? defaults.triageModel
      : models.find((m) => /^gemini-\d+(?:\.\d+)?-flash-lite$/i.test(m)) ??
        models.find((m) => m.toLowerCase() === 'gemini-flash-lite-latest') ??
        models.find((m) => /flash-lite/i.test(m)) ??
        models.find((m) => /^gemini-\d+(?:\.\d+)?-flash$/i.test(m)) ??
        models.find((m) => /flash/i.test(m)) ??
        models[0];
    const synthesisModel = models.includes(defaults.synthesisModel)
      ? defaults.synthesisModel
      : models.find((m) => /^gemini-\d+(?:\.\d+)?-flash-lite$/i.test(m)) ??
        models.find((m) => /^gemini-\d+(?:\.\d+)?-flash$/i.test(m)) ??
        models.find((m) => m.toLowerCase() === 'gemini-flash-latest') ??
        models.find((m) => /^gemini-\d+(?:\.\d+)?-pro$/i.test(m)) ??
        models.find((m) => /flash/i.test(m)) ??
        models[0];
    return { triageModel, synthesisModel };
  }

  const triageModel =
    models.includes(defaults.triageModel)
      ? defaults.triageModel
      : defaults.presets.find((p) => models.includes(p)) ?? models[0];
  const synthesisModel =
    models.includes(defaults.synthesisModel)
      ? defaults.synthesisModel
      : defaults.presets.find((p) => models.includes(p) && p !== triageModel) ?? models[0];

  return { triageModel, synthesisModel };
}

function resolveModelsEndpoint(vendor: DirectApiVendor, apiEndpoint?: string): string {
  const raw = (apiEndpoint || '').trim().replace(/\/+$/, '');
  if (vendor === 'openrouter') {
    if (!raw) return 'https://openrouter.ai/api/v1/models';
    if (raw.endsWith('/chat/completions')) return raw.replace(/\/chat\/completions$/, '/models');
    return raw.endsWith('/models') ? raw : `${raw}/models`;
  }
  if (vendor === 'openai') {
    if (!raw) return 'https://api.openai.com/v1/models';
    if (raw.endsWith('/chat/completions')) return raw.replace(/\/chat\/completions$/, '/models');
    return raw.endsWith('/models') ? raw : `${raw}/models`;
  }
  if (vendor === 'anthropic') {
    if (!raw) return 'https://api.anthropic.com/v1/models';
    if (raw.endsWith('/messages')) return raw.replace(/\/messages$/, '/models');
    return raw.endsWith('/models') ? raw : `${raw}/models`;
  }
  // ollama
  if (!raw) return 'http://localhost:11434/api/tags';
  if (raw.endsWith('/api/chat')) return raw.replace(/\/api\/chat$/, '/api/tags');
  if (raw.endsWith('/api/generate')) return raw.replace(/\/api\/generate$/, '/api/tags');
  return raw.endsWith('/api/tags') ? raw : `${raw}/api/tags`;
}

/** Tests provider credentials and returns verified available model IDs plus recommended defaults. */
export async function fetchAvailableProviderModels(
  config: LlmExecutionConfig,
  fetchImpl: typeof fetch = globalThis.fetch
): Promise<ProviderModelsResult> {
  const vendor = config.vendor;
  const defaults = DIRECT_API_VENDOR_MODELS[vendor] ?? DIRECT_API_VENDOR_MODELS.gemini;
  const apiKey = (config.apiKey || '').trim();

  if (vendor !== 'ollama' && !apiKey) {
    return {
      ok: false,
      models: [...defaults.presets],
      triageModel: defaults.triageModel,
      synthesisModel: defaults.synthesisModel,
      error: `Missing API key for Direct REST API vendor "${vendor}".`
    };
  }

  try {
    let url = '';
    const headers: Record<string, string> = {};

    if (vendor === 'gemini') {
      const base = normalizeBaseUrl(
        config.apiEndpoint,
        'https://generativelanguage.googleapis.com/v1beta'
      );
      url = `${base}/models?pageSize=100&key=${encodeURIComponent(apiKey)}`;
      headers['x-goog-api-key'] = apiKey;
    } else if (vendor === 'openrouter' || vendor === 'openai') {
      url = resolveModelsEndpoint(vendor, config.apiEndpoint);
      headers.Authorization = `Bearer ${apiKey}`;
      if (vendor === 'openrouter') {
        headers['X-Title'] = 'GRIPE Extension';
      }
    } else if (vendor === 'anthropic') {
      url = resolveModelsEndpoint('anthropic', config.apiEndpoint);
      headers['x-api-key'] = apiKey;
      headers['anthropic-version'] = '2023-06-01';
    } else {
      url = resolveModelsEndpoint('ollama', config.apiEndpoint);
    }

    const res = await fetchImpl(url, { method: 'GET', headers });
    if (!res.ok) {
      const detail = await readErrorBody(res);
      return {
        ok: false,
        models: [...defaults.presets],
        triageModel: defaults.triageModel,
        synthesisModel: defaults.synthesisModel,
        error: `${vendor} models request failed (HTTP ${res.status}): ${detail || res.statusText}`
      };
    }

    const payload = (await res.json()) as Record<string, unknown>;
    let models: string[] = [];

    if (vendor === 'gemini') {
      const rawModels = Array.isArray(payload.models)
        ? (payload.models as Array<{ name?: string; supportedGenerationMethods?: string[] }>)
        : [];
      const seen = new Set<string>();
      const filtered = rawModels
        .filter(
          (m) =>
            Array.isArray(m.supportedGenerationMethods) &&
            m.supportedGenerationMethods.includes('generateContent')
        )
        .map((m) => (m.name || '').replace(/^models\//i, '').trim())
        .filter((id) => Boolean(id) && !GEMINI_EXCLUDED_MODEL_RE.test(id))
        .filter((id) => {
          if (seen.has(id)) return false;
          seen.add(id);
          return true;
        });

      models = filtered.sort(compareGeminiModels);
    } else if (vendor === 'ollama') {
      const rawModels = Array.isArray(payload.models)
        ? (payload.models as Array<{ name?: string }>)
        : [];
      models = Array.from(
        new Set(rawModels.map((m) => (m.name || '').trim()).filter(Boolean))
      );
    } else {
      const rawModels = Array.isArray(payload.data)
        ? (payload.data as Array<{ id?: string }>)
        : [];
      models = Array.from(
        new Set(rawModels.map((m) => (m.id || '').trim()).filter(Boolean))
      );
    }

    if (!models.length) {
      return {
        ok: false,
        models: [...defaults.presets],
        triageModel: defaults.triageModel,
        synthesisModel: defaults.synthesisModel,
        error: `No compatible models returned by ${vendor}.`
      };
    }

    const picked = pickVerifiedModels(vendor, models);
    return {
      ok: true,
      models,
      triageModel: picked.triageModel,
      synthesisModel: picked.synthesisModel
    };
  } catch (err) {
    return {
      ok: false,
      models: [...defaults.presets],
      triageModel: defaults.triageModel,
      synthesisModel: defaults.synthesisModel,
      error: err instanceof Error ? err.message : String(err)
    };
  }
}

function buildStage1Snapshot(
  investigation: Investigation,
  nextVerdicts: Record<string, TriageVerdict>
): { investigation: Investigation; accounting: AuditAccounting } {
  const nonBoilerplateExclusions = investigation.exclusionLog.filter(
    (e) =>
      e.category === 'AUTOMATED_NOISE' ||
      e.reason === 'Excluded by strict Participant filter'
  );
  const existingExclKeys = new Set(nonBoilerplateExclusions.map((e) => e.key));
  const boilerplateExclusions: ExclusionEntry[] = [];

  for (const verdict of Object.values(nextVerdicts)) {
    if (
      verdict.classification === 'BOILERPLATE_NOISE' &&
      !existingExclKeys.has(verdict.key) &&
      investigation.threads[verdict.key]
    ) {
      const t = investigation.threads[verdict.key];
      boilerplateExclusions.push({
        key: t.key,
        subject: t.subject || '(No Subject)',
        earliestDate: t.earliestDate,
        latestDate: t.latestDate,
        matchedKeywords: [...t.matchedKeywords],
        category: 'BOILERPLATE_NOISE',
        reason: verdict.oneLineSummary || 'Classified as Boilerplate Noise during Triage',
        captureSource: t.captureSource
      });
    }
  }

  const nextExclusionLog = [...nonBoilerplateExclusions, ...boilerplateExclusions];
  const nextAttributionMatrix = buildAttributionMatrix(
    investigation.threads,
    investigation.brief.participants,
    nextVerdicts
  );

  const stage1Inv: Investigation = {
    ...investigation,
    updatedAt: new Date().toISOString(),
    triageVerdicts: { ...nextVerdicts },
    exclusionLog: nextExclusionLog,
    attributionMatrix: nextAttributionMatrix
  };

  return {
    investigation: stage1Inv,
    accounting: computeAuditAccounting(stage1Inv)
  };
}

export async function runInvestigationTriageAndSynthesis(params: {
  investigation: Investigation;
  config: LlmExecutionConfig;
  fetchImpl?: typeof fetch;
  maxRetries?: number;
  retryBaseDelayMs?: number;
  onProgress?: (msg: string, progressPct?: number) => void;
  onBatchComplete?: (
    partialInvestigation: Investigation,
    accounting: AuditAccounting
  ) => Promise<void> | void;
}): Promise<{ investigation: Investigation; accounting: AuditAccounting }> {
  const {
    investigation,
    config,
    fetchImpl,
    maxRetries,
    retryBaseDelayMs,
    onProgress,
    onBatchComplete
  } = params;

  if (config.mode === 'prompt_handoff') {
    throw new Error(
      'Cannot run automated Triage & Synthesis in Prompt Handoff Mode. Copy the handoff bundle and import the generated Markdown report instead.'
    );
  }

  const excludedKeys = new Set(investigation.exclusionLog.map((e) => e.key));
  const nextVerdicts: Record<string, TriageVerdict> = { ...investigation.triageVerdicts };

  const untriagedCandidates = Object.values(investigation.threads).filter(
    (t) => !excludedKeys.has(t.key) && !nextVerdicts[t.key]
  );

  const batches = buildTriageBatchPrompts(investigation.brief, untriagedCandidates);
  for (const batch of batches) {
    const pct = Math.max(8, Math.round(((batch.batchIndex + 0.25) / (batches.length + 1)) * 100));
    onProgress?.(
      `Stage 1 Triage: classifying batch ${batch.batchIndex + 1} of ${batches.length} (${batch.threadKeys.length} emails)...`,
      pct
    );
    const raw = await executeLlmPrompt({
      config,
      prompt: batch.prompt,
      systemInstruction: batch.systemInstruction,
      model: config.triageModel,
      jsonSchema: TRIAGE_JSON_SCHEMA,
      fetchImpl,
      maxRetries,
      retryBaseDelayMs
    });
    const verdicts = parseTriageBatchResponse(raw);
    for (const v of verdicts) {
      if (investigation.threads[v.key]) {
        nextVerdicts[v.key] = v;
      }
    }

    if (onBatchComplete) {
      const snapshot = buildStage1Snapshot(investigation, nextVerdicts);
      await onBatchComplete(snapshot.investigation, snapshot.accounting);
    }
  }

  const { investigation: stage1Inv, accounting } = buildStage1Snapshot(investigation, nextVerdicts);

  onProgress?.('Stage 2 Synthesis: writing Executive Briefing and Technical Dossier...', 86);
  const synthesisPrompt = buildSynthesisPrompt(stage1Inv, accounting);
  const synthesisMarkdown = await executeLlmPrompt({
    config,
    prompt: synthesisPrompt,
    systemInstruction:
      'You are an audit-grade investigator. Follow the exact Markdown heading template and never use em-dashes.',
    model: config.synthesisModel,
    fetchImpl,
    maxRetries,
    retryBaseDelayMs
  });

  const draft = parseImportedMarkdownReport(synthesisMarkdown, stage1Inv);
  const report = buildCompleteReportBundle(stage1Inv, accounting, draft);

  const finalInv: Investigation = {
    ...stage1Inv,
    updatedAt: new Date().toISOString(),
    report
  };

  onProgress?.('Reports complete.', 100);

  return {
    investigation: finalInv,
    accounting
  };
}
