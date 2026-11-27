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
import type {
  AuditAccounting,
  ExclusionEntry,
  Investigation,
  LlmExecutionConfig,
  TriageVerdict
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

function normalizeBaseUrl(url: string | undefined, fallback: string): string {
  const raw = (url || fallback).trim();
  return raw.replace(/\/+$/, '');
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

async function readErrorBody(res: Response): Promise<string> {
  try {
    const text = await res.text();
    return text.slice(0, 400);
  } catch {
    return '';
  }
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
}): Promise<string> {
  const { config, prompt, systemInstruction, model, jsonSchema } = params;
  const fetchImpl = params.fetchImpl ?? globalThis.fetch;

  if (config.mode === 'prompt_handoff') {
    throw new Error(
      'Prompt Handoff Mode does not execute automated LLM requests. Use "Copy Dynamic Prompt & Clean Evidence" and paste the AI Markdown response into the UI importer.'
    );
  }

  if (config.mode === 'local_cli') {
    const baseUrl = normalizeBaseUrl(config.bridgeUrl, 'http://127.0.0.1:43110');
    let res: Response;
    try {
      res = await fetchImpl(`${baseUrl}/api/llm`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model,
          prompt,
          ...(systemInstruction ? { systemInstruction } : {}),
          ...(jsonSchema ? { jsonSchema } : {})
        })
      });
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
    const url = `${base}/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
    const body: Record<string, unknown> = {
      contents: [{ role: 'user', parts: [{ text: prompt }] }]
    };
    if (systemInstruction && systemInstruction.trim()) {
      body.systemInstruction = { parts: [{ text: systemInstruction.trim() }] };
    }
    if (jsonSchema) {
      body.generationConfig = { responseMimeType: 'application/json' };
    }

    const res = await fetchImpl(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    });
    if (!res.ok) {
      const detail = await readErrorBody(res);
      throw new Error(`Gemini API error (HTTP ${res.status}): ${detail || res.statusText}`);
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
    return text;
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
      model,
      messages: buildChatMessages(prompt, systemInstruction),
      ...(jsonSchema && schemaRootType === 'object'
        ? { response_format: { type: 'json_object' } }
        : {})
    };

    const res = await fetchImpl(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(body)
    });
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
      model,
      max_tokens: 4096,
      ...(systemInstruction && systemInstruction.trim()
        ? { system: systemInstruction.trim() }
        : {}),
      messages: [{ role: 'user', content: prompt }]
    };

    const res = await fetchImpl(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01'
      },
      body: JSON.stringify(body)
    });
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
    model,
    stream: false,
    messages: buildChatMessages(prompt, systemInstruction),
    ...(jsonSchema ? { format: jsonSchema } : {})
  };
  const res = await fetchImpl(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  });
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

export async function runInvestigationTriageAndSynthesis(params: {
  investigation: Investigation;
  config: LlmExecutionConfig;
  fetchImpl?: typeof fetch;
  onProgress?: (msg: string, progressPct?: number) => void;
}): Promise<{ investigation: Investigation; accounting: AuditAccounting }> {
  const { investigation, config, fetchImpl, onProgress } = params;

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
      fetchImpl
    });
    const verdicts = parseTriageBatchResponse(raw);
    for (const v of verdicts) {
      if (investigation.threads[v.key]) {
        nextVerdicts[v.key] = v;
      }
    }
  }

  // Keep exclusionLog synchronized with BOILERPLATE_NOISE verdicts for 100% audit balance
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
    triageVerdicts: nextVerdicts,
    exclusionLog: nextExclusionLog,
    attributionMatrix: nextAttributionMatrix
  };

  const accounting = computeAuditAccounting(stage1Inv);

  onProgress?.('Stage 2 Synthesis: writing Executive Briefing and Technical Dossier...', 86);
  const synthesisPrompt = buildSynthesisPrompt(stage1Inv, accounting);
  const synthesisMarkdown = await executeLlmPrompt({
    config,
    prompt: synthesisPrompt,
    systemInstruction:
      'You are an audit-grade investigator. Follow the exact Markdown heading template and never use em-dashes.',
    model: config.synthesisModel,
    fetchImpl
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
