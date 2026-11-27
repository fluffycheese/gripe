import { describe, expect, it, vi } from 'vitest';
import { parseParticipantsInput } from '../attribution.js';
import {
  buildGeminiFallbackChain,
  checkLocalBridgeHealth,
  clearGeminiFallbackCache,
  executeLlmPrompt,
  extractSuggestedGeminiModelFromError,
  fetchAvailableProviderModels,
  runInvestigationTriageAndSynthesis,
  toGeminiResponseSchema
} from '../llm-providers.js';
import { preParseAndMergeSweep } from '../pre-parser.js';
import {
  TRIAGE_JSON_SCHEMA,
  buildPromptHandoffBundle,
  buildSynthesisPrompt,
  buildTriageBatchPrompts,
  parseImportedMarkdownReport,
  parseTriageBatchResponse
} from '../prompts.js';
import {
  buildCompleteReportBundle,
  renderExecutiveBriefingHtml,
  renderTechnicalDossierHtml,
  renderTechnicalDossierMarkdown
} from '../reports.js';
import {
  DEFAULT_LLM_CONFIG,
  DIRECT_API_VENDOR_MODELS,
  createEmptyInvestigation,
  getRecommendedModelsForConfig,
  isAgyOnlyModelSlug,
  normalizeLlmConfigModels
} from '../types.js';

const FORBIDDEN_EM_DASH_RE = new RegExp(`\\u2014|&${'mdash'};`, 'i');

function buildFixtureInvestigation() {
  const participants = parseParticipantsInput(
    [
      'Arthur Pendelton <arthur@example.com> | Estate Principal',
      'Helena Vance <helena@example.com> | Operations Lead'
    ].join('\n')
  );

  const base = createEmptyInvestigation({
    id: 'inv_test_reports',
    title: 'Compliance & Security Timeline',
    brief: {
      goal: 'Document prior GDPR and PCI warnings across email channels',
      keywords: ['gdpr', 'pci-dss', 'security'],
      participants,
      participantMode: 'spotlight'
    }
  });

  return preParseAndMergeSweep(base, [
    {
      conversationId: 'conv_direct_1',
      subject: 'Urgent GDPR & PCI Warning',
      matchedKeywords: ['gdpr', 'pci-dss'],
      readingPaneText: [
        'From: Alex Mercer <alex@example.com>',
        'To: Arthur Pendelton <arthur@example.com>',
        'Cc: Helena Vance <helena@example.com>',
        'Sent: 2026-11-20',
        'GDPR and PCI-DSS compliance fail due to unpatched legacy components.'
      ].join('\n')
    },
    {
      conversationId: 'conv_noise_1',
      subject: 'Your DPD parcel is out for delivery',
      matchedKeywords: ['security'],
      readingPaneText: 'From: noreply@dpd.example.com\nYour parcel delivery is scheduled today.'
    },
    {
      conversationId: 'conv_list_only_1',
      subject: 'Attached Security Review PDF',
      matchedKeywords: ['security'],
      listRowSummary: 'Helena Vance 2026-11-21 Attached security review'
    }
  ]);
}

describe('prompts and triage response parsing', () => {
  it('batches candidate threads and builds dynamic triage prompts without em-dashes', () => {
    const { investigation, candidateThreads } = buildFixtureInvestigation();
    expect(candidateThreads).toHaveLength(2);

    const batches = buildTriageBatchPrompts(investigation.brief, candidateThreads, 1);
    expect(batches).toHaveLength(2);
    expect(batches[0].threadKeys).toEqual(['conv_direct_1']);
    expect(batches[0].prompt).toContain('Urgent GDPR & PCI Warning');
    expect(batches[0].prompt).toContain('arthur-pendelton:[to]');
    expect(batches[0].prompt).not.toMatch(FORBIDDEN_EM_DASH_RE);
    expect(batches[0].systemInstruction).not.toMatch(FORBIDDEN_EM_DASH_RE);
    expect(TRIAGE_JSON_SCHEMA.type).toBe('object');
  });

  it('parses fenced and raw JSON arrays from triage responses', () => {
    const raw = [
      'Here is the classification:',
      '```json',
      JSON.stringify([
        {
          key: 'conv_direct_1',
          classification: 'DIRECT_EVIDENCE',
          channelGroup: 'Estate Principal',
          oneLineSummary: 'Escalated GDPR and PCI-DSS compliance failure.',
          verbatimQuote: 'GDPR and PCI-DSS compliance fail due to unpatched legacy components.',
          complianceTerms: ['GDPR', 'PCI-DSS']
        },
        {
          key: 'conv_list_only_1',
          classification: 'BOILERPLATE_NOISE',
          channelGroup: 'General',
          oneLineSummary: 'Duplicate notification hit.',
          verbatimQuote: 'List-row hit only',
          complianceTerms: []
        }
      ]),
      '```'
    ].join('\n');

    const verdicts = parseTriageBatchResponse(raw);
    expect(verdicts).toHaveLength(2);
    expect(verdicts[0].classification).toBe('DIRECT_EVIDENCE');
    expect(verdicts[0].complianceTerms).toEqual(['GDPR', 'PCI-DSS']);
    expect(verdicts[1].classification).toBe('BOILERPLATE_NOISE');

    const objectWrapped = parseTriageBatchResponse(
      JSON.stringify({
        verdicts: [
          {
            key: 'conv_direct_1',
            classification: 'DIRECT_EVIDENCE',
            channelGroup: 'Estate Principal',
            oneLineSummary: 'Object-wrapped verdict payload.',
            verbatimQuote: 'GDPR and PCI-DSS compliance fail due to unpatched legacy components.',
            complianceTerms: ['GDPR']
          }
        ]
      })
    );
    expect(objectWrapped).toHaveLength(1);
    expect(objectWrapped[0].key).toBe('conv_direct_1');
    expect(objectWrapped[0].classification).toBe('DIRECT_EVIDENCE');
  });

  it('builds prompt handoff bundle, synthesis prompt, and parses imported markdown', () => {
    const { investigation, accounting } = buildFixtureInvestigation();
    investigation.triageVerdicts['conv_direct_1'] = {
      key: 'conv_direct_1',
      classification: 'DIRECT_EVIDENCE',
      channelGroup: 'Estate Principal',
      oneLineSummary: 'Escalated GDPR and PCI-DSS compliance failure.',
      verbatimQuote: 'GDPR and PCI-DSS compliance fail due to unpatched legacy components.',
      complianceTerms: ['GDPR', 'PCI-DSS']
    };

    const handoff = buildPromptHandoffBundle(investigation, accounting);
    expect(handoff.stats.candidateCount).toBe(2);
    expect(handoff.stats.approxTokens).toBeGreaterThan(20);
    expect(handoff.promptText).toContain('conv_direct_1');
    expect(handoff.promptText).not.toMatch(FORBIDDEN_EM_DASH_RE);

    const synthPrompt = buildSynthesisPrompt(investigation, accounting);
    expect(synthPrompt).toContain('Verified Substantive Evidence (1 threads)');
    expect(synthPrompt).not.toMatch(FORBIDDEN_EM_DASH_RE);

    const sampleMd = [
      '# Compliance & Security Timeline',
      '',
      '## Executive Purpose',
      'Documents verified GDPR and PCI warnings across 3 unique threads.',
      '',
      '## Overview: Estate Principal Warnings',
      '- **Legacy Failure**: Raised directly to Arthur Pendelton on 2026-11-20.',
      '',
      '## Overview: Operational Context',
      '- **Audit Coverage**: 100% of captured threads accounted for.',
      '',
      '## Plain-English Glossary',
      '| Term | Plain-English Meaning | Why It Matters |',
      '|---|---|---|',
      '| PCI-DSS | Payment card security standard | Required for online checkout |',
      '',
      '## Thematic Findings',
      '### Theme 1: Legacy Compliance Warnings',
      'Core compliance escalations.',
      '- [conv_direct_1] | 2026-11-20 | Urgent GDPR & PCI Warning | Arthur Pendelton | Escalated failure | "GDPR and PCI-DSS compliance fail"'
    ].join('\n');

    const parsed = parseImportedMarkdownReport(sampleMd, investigation);
    expect(parsed.executivePurpose).toContain('Documents verified GDPR');
    expect(parsed.overviewLeftTitle).toBe('Estate Principal Warnings');
    expect(parsed.overviewLeftBullets).toHaveLength(1);
    expect(parsed.overviewRightBullets).toHaveLength(1);
    expect(parsed.glossary).toHaveLength(1);
    expect(parsed.themes).toHaveLength(1);
    expect(parsed.themes?.[0].findings[0].key).toBe('conv_direct_1');
  });
});

describe('llm-providers 3 execution modes', () => {
  it('checks local bridge health gracefully', async () => {
    const mockFetch = vi.fn(async () =>
      new Response(
        JSON.stringify({
          ok: true,
          runner: 'agy',
          agyPath: '/usr/bin/agy',
          platform: 'linux',
          defaultTriageModel: 'gemini-3.8-flash-low',
          defaultSynthesisModel: 'gemini-4-argon-high'
        }),
        { status: 200 }
      )
    ) as unknown as typeof fetch;

    const health = await checkLocalBridgeHealth('http://127.0.0.1:43110/', mockFetch);
    expect(health.ok).toBe(true);
    expect(health.agyPath).toBe('/usr/bin/agy');
  });

  it('executes local_cli, direct_api vendors, and rejects prompt_handoff execution', async () => {
    await expect(
      executeLlmPrompt({
        config: { ...DEFAULT_LLM_CONFIG, mode: 'prompt_handoff' },
        prompt: 'test',
        model: 'gemini-3.8-flash-low'
      })
    ).rejects.toThrow(/Prompt Handoff Mode/i);

    const localFetch = vi.fn(async () =>
      new Response(JSON.stringify({ ok: true, text: '[{"key":"k1"}]' }), { status: 200 })
    ) as unknown as typeof fetch;
    const localOut = await executeLlmPrompt({
      config: { ...DEFAULT_LLM_CONFIG, mode: 'local_cli' },
      prompt: 'classify',
      model: 'gemini-3.8-flash-low',
      jsonSchema: TRIAGE_JSON_SCHEMA,
      fetchImpl: localFetch
    });
    expect(localOut).toBe('[{"key":"k1"}]');

    const offlineFetch = vi.fn(async () => {
      throw new TypeError('Failed to fetch');
    }) as unknown as typeof fetch;
    await expect(
      executeLlmPrompt({
        config: { ...DEFAULT_LLM_CONFIG, mode: 'local_cli' },
        prompt: 'classify',
        model: 'gemini-3.8-flash-low',
        fetchImpl: offlineFetch
      })
    ).rejects.toThrow(/Cannot reach GRIPE Local CLI Bridge/);

    const geminiFetch = vi.fn(async () =>
      new Response(
        JSON.stringify({
          candidates: [{ content: { parts: [{ text: 'gemini response' }] } }]
        }),
        { status: 200 }
      )
    ) as unknown as typeof fetch;
    const geminiOut = await executeLlmPrompt({
      config: {
        ...DEFAULT_LLM_CONFIG,
        mode: 'direct_api',
        vendor: 'gemini',
        apiKey: 'test-key'
      },
      prompt: 'hi',
      model: 'gemini-2.5-flash-lite',
      fetchImpl: geminiFetch
    });
    expect(geminiOut).toBe('gemini response');

    const openrouterFetch = vi.fn(async () =>
      new Response(
        JSON.stringify({ choices: [{ message: { content: 'openrouter response' } }] }),
        { status: 200 }
      )
    ) as unknown as typeof fetch;
    const orOut = await executeLlmPrompt({
      config: {
        ...DEFAULT_LLM_CONFIG,
        mode: 'direct_api',
        vendor: 'openrouter',
        apiKey: 'or-key'
      },
      prompt: 'hi',
      model: 'google/gemini-2.5-flash',
      fetchImpl: openrouterFetch
    });
    expect(orOut).toBe('openrouter response');

    const anthropicFetch = vi.fn(async () =>
      new Response(
        JSON.stringify({ content: [{ type: 'text', text: 'claude response' }] }),
        { status: 200 }
      )
    ) as unknown as typeof fetch;
    const claudeOut = await executeLlmPrompt({
      config: {
        ...DEFAULT_LLM_CONFIG,
        mode: 'direct_api',
        vendor: 'anthropic',
        apiKey: 'ant-key'
      },
      prompt: 'hi',
      model: 'claude-3-5-sonnet-latest',
      fetchImpl: anthropicFetch
    });
    expect(claudeOut).toBe('claude response');

    const ollamaFetch = vi.fn(async () =>
      new Response(JSON.stringify({ message: { content: 'ollama response' } }), { status: 200 })
    ) as unknown as typeof fetch;
    const ollamaOut = await executeLlmPrompt({
      config: {
        ...DEFAULT_LLM_CONFIG,
        mode: 'direct_api',
        vendor: 'ollama',
        apiKey: ''
      },
      prompt: 'hi',
      model: 'llama3.2',
      fetchImpl: ollamaFetch
    });
    expect(ollamaOut).toBe('ollama response');
  });

  it('runs end-to-end triage and synthesis while maintaining 100% accounting balance', async () => {
    const { investigation } = buildFixtureInvestigation();
    let callNum = 0;

    const mockFetch = vi.fn(async () => {
      callNum++;
      if (callNum === 1) {
        return new Response(
          JSON.stringify({
            ok: true,
            text: JSON.stringify([
              {
                key: 'conv_direct_1',
                classification: 'DIRECT_EVIDENCE',
                channelGroup: 'Estate Principal',
                oneLineSummary: 'Direct GDPR warning.',
                verbatimQuote: 'GDPR and PCI-DSS compliance fail',
                complianceTerms: ['GDPR']
              },
              {
                key: 'conv_list_only_1',
                classification: 'BOILERPLATE_NOISE',
                channelGroup: 'General',
                oneLineSummary: 'Non-substantive attachment mention.',
                verbatimQuote: 'List-row hit only',
                complianceTerms: []
              }
            ])
          }),
          { status: 200 }
        );
      }

      return new Response(
        JSON.stringify({
          ok: true,
          text: [
            '## Executive Purpose',
            'All 3 unique threads accounted for.',
            '',
            '## Thematic Findings',
            '### Theme 1: Compliance Warnings',
            '- [conv_direct_1] | 2026-11-20 | Urgent GDPR & PCI Warning | Arthur Pendelton | Direct GDPR warning | "GDPR and PCI-DSS compliance fail"'
          ].join('\n')
        }),
        { status: 200 }
      );
    }) as unknown as typeof fetch;

    const result = await runInvestigationTriageAndSynthesis({
      investigation,
      config: { ...DEFAULT_LLM_CONFIG, mode: 'local_cli' },
      fetchImpl: mockFetch
    });

    expect(result.accounting.isBalanced).toBe(true);
    expect(result.accounting.totalUniqueThreads).toBe(3);
    expect(result.accounting.substantiveEvidenceCount).toBe(1);
    expect(result.accounting.automatedNoiseCount).toBe(1);
    expect(result.accounting.boilerplateNoiseCount).toBe(1);
    expect(result.investigation.report?.executiveBriefingHtml).toContain('@page');
  });

  it('normalizes model configs across local_cli and direct_api vendors and auto-remaps agy slugs', async () => {
    expect(isAgyOnlyModelSlug('gemini-3.8-flash-low')).toBe(true);
    expect(isAgyOnlyModelSlug('gemini-4-argon-high')).toBe(true);
    expect(isAgyOnlyModelSlug('gemini-2.5-flash')).toBe(false);

    const localRec = getRecommendedModelsForConfig('local_cli', 'gemini');
    expect(localRec.triageModel).toBe('gemini-3.8-flash-low');
    expect(localRec.synthesisModel).toBe('gemini-4-argon-high');

    const geminiNorm = normalizeLlmConfigModels(
      {
        ...DEFAULT_LLM_CONFIG,
        mode: 'direct_api',
        vendor: 'gemini',
        triageModel: 'gemini-3.8-flash-low',
        synthesisModel: 'gemini-4-argon-high'
      },
      'local_cli',
      'gemini'
    );
    expect(geminiNorm.triageModel).toBe(DIRECT_API_VENDOR_MODELS.gemini.triageModel);
    expect(geminiNorm.synthesisModel).toBe(DIRECT_API_VENDOR_MODELS.gemini.synthesisModel);

    const strippedNorm = normalizeLlmConfigModels({
      ...DEFAULT_LLM_CONFIG,
      mode: 'direct_api',
      vendor: 'gemini',
      triageModel: 'models/gemini-2.5-flash-lite',
      synthesisModel: 'models/gemini-2.5-pro'
    });
    expect(strippedNorm.triageModel).toBe('gemini-2.5-flash-lite');
    expect(strippedNorm.synthesisModel).toBe('gemini-2.5-pro');

    const vendorSwitchNorm = normalizeLlmConfigModels(
      {
        ...geminiNorm,
        vendor: 'anthropic'
      },
      'direct_api',
      'gemini'
    );
    expect(vendorSwitchNorm.triageModel).toBe(DIRECT_API_VENDOR_MODELS.anthropic.triageModel);
    expect(vendorSwitchNorm.synthesisModel).toBe(DIRECT_API_VENDOR_MODELS.anthropic.synthesisModel);

    const backToLocal = normalizeLlmConfigModels(
      {
        ...vendorSwitchNorm,
        mode: 'local_cli'
      },
      'direct_api',
      'anthropic'
    );
    expect(backToLocal.triageModel).toBe(DEFAULT_LLM_CONFIG.triageModel);
    expect(backToLocal.synthesisModel).toBe(DEFAULT_LLM_CONFIG.synthesisModel);

    const seenUrls: string[] = [];
    const seenHeaders: Array<Record<string, string>> = [];

    const mockGeminiFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      seenUrls.push(String(input));
      seenHeaders.push((init?.headers as Record<string, string>) || {});
      return new Response(
        JSON.stringify({
          candidates: [{ content: { parts: [{ text: '{"verdicts":[]}' }] } }]
        }),
        { status: 200 }
      );
    }) as unknown as typeof fetch;

    await executeLlmPrompt({
      config: {
        ...DEFAULT_LLM_CONFIG,
        mode: 'direct_api',
        vendor: 'gemini',
        apiKey: 'gem-key'
      },
      prompt: 'triage',
      model: 'gemini-3.8-flash-low',
      jsonSchema: TRIAGE_JSON_SCHEMA,
      fetchImpl: mockGeminiFetch
    });

    await executeLlmPrompt({
      config: {
        ...DEFAULT_LLM_CONFIG,
        mode: 'direct_api',
        vendor: 'gemini',
        apiKey: 'gem-key'
      },
      prompt: 'synthesize',
      model: 'models/gemini-4-argon-high',
      fetchImpl: mockGeminiFetch
    });

    expect(seenUrls[0]).toContain('/models/gemini-2.5-flash-lite:generateContent');
    expect(seenUrls[1]).toContain('/models/gemini-2.5-flash-lite:generateContent');
    expect(seenHeaders[0]['x-goog-api-key']).toBe('gem-key');
  });

  it('strips additionalProperties in toGeminiResponseSchema and enforces Gemini responseSchema + 404 hint', async () => {
    const cleaned = toGeminiResponseSchema(TRIAGE_JSON_SCHEMA);
    expect(cleaned).not.toHaveProperty('additionalProperties');
    const serialized = JSON.stringify(cleaned);
    expect(serialized).not.toContain('additionalProperties');
    expect(cleaned.type).toBe('object');

    let capturedBody: Record<string, unknown> = {};
    let capturedHeaders: Record<string, string> = {};
    const schemaFetch = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      capturedHeaders = (init?.headers as Record<string, string>) || {};
      capturedBody = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
      return new Response(
        JSON.stringify({
          candidates: [{ content: { parts: [{ text: '{"verdicts":[]}' }] } }]
        }),
        { status: 200 }
      );
    }) as unknown as typeof fetch;

    await executeLlmPrompt({
      config: {
        ...DEFAULT_LLM_CONFIG,
        mode: 'direct_api',
        vendor: 'gemini',
        apiKey: 'gem-key-2'
      },
      prompt: 'classify',
      model: 'gemini-2.5-flash-lite',
      jsonSchema: TRIAGE_JSON_SCHEMA,
      fetchImpl: schemaFetch
    });

    expect(capturedHeaders['x-goog-api-key']).toBe('gem-key-2');
    const genCfg = capturedBody.generationConfig as Record<string, unknown>;
    expect(genCfg.temperature).toBe(0.1);
    expect(genCfg.responseMimeType).toBe('application/json');
    expect(genCfg.responseSchema).toEqual(cleaned);

    const notFoundFetch = vi.fn(async () => new Response('Model not found', { status: 404 })) as unknown as typeof fetch;
    await expect(
      executeLlmPrompt({
        config: {
          ...DEFAULT_LLM_CONFIG,
          mode: 'direct_api',
          vendor: 'gemini',
          apiKey: 'gem-key-2'
        },
        prompt: 'hi',
        model: 'gemini-unknown-model',
        fetchImpl: notFoundFetch
      })
    ).rejects.toThrow(/Test Key & Load Models.*gemini-2\.5-flash-lite/);
  });

  it('discovers available Gemini models via fetchAvailableProviderModels', async () => {
    let requestedUrl = '';
    let requestedHeaders: Record<string, string> = {};
    const listFetch = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      requestedUrl = String(url);
      requestedHeaders = (init?.headers as Record<string, string>) || {};
      return new Response(
        JSON.stringify({
          models: [
            { name: 'models/embedding-001', supportedGenerationMethods: ['embedContent'] },
            { name: 'models/gemini-1.5-pro', supportedGenerationMethods: ['generateContent'] },
            { name: 'models/gemini-2.0-flash', supportedGenerationMethods: ['generateContent'] },
            { name: 'models/gemini-2.5-flash', supportedGenerationMethods: ['generateContent'] },
            { name: 'models/gemini-2.5-flash-lite', supportedGenerationMethods: ['generateContent'] },
            { name: 'models/imagen-3.0-generate', supportedGenerationMethods: ['generateContent'] }
          ]
        }),
        { status: 200 }
      );
    }) as unknown as typeof fetch;

    const result = await fetchAvailableProviderModels(
      {
        ...DEFAULT_LLM_CONFIG,
        mode: 'direct_api',
        vendor: 'gemini',
        apiKey: 'gem-list-key'
      },
      listFetch
    );

    expect(result.ok).toBe(true);
    expect(requestedUrl).toContain('/v1beta/models?pageSize=100&key=gem-list-key');
    expect(requestedHeaders['x-goog-api-key']).toBe('gem-list-key');
    expect(result.models).toEqual([
      'gemini-2.5-flash-lite',
      'gemini-2.5-flash',
      'gemini-2.0-flash',
      'gemini-1.5-pro'
    ]);
    expect(result.triageModel).toBe('gemini-2.5-flash-lite');
    expect(result.synthesisModel).toBe('gemini-2.5-flash-lite');

    const missingKeyResult = await fetchAvailableProviderModels({
      ...DEFAULT_LLM_CONFIG,
      mode: 'direct_api',
      vendor: 'gemini',
      apiKey: ''
    });
    expect(missingKeyResult.ok).toBe(false);
    expect(missingKeyResult.models).toEqual(DIRECT_API_VENDOR_MODELS.gemini.presets);
  });

  it('sorts gemini-3.5-* ahead of 2.5-* while defaulting to gemini-2.5-flash-lite when present, and falls back when absent', async () => {
    const listFetch = vi.fn(async () =>
      new Response(
        JSON.stringify({
          models: [
            { name: 'models/gemini-2.0-flash', supportedGenerationMethods: ['generateContent'] },
            { name: 'models/gemini-2.5-flash', supportedGenerationMethods: ['generateContent'] },
            { name: 'models/gemini-2.5-flash-lite', supportedGenerationMethods: ['generateContent'] },
            { name: 'models/gemini-3.5-flash', supportedGenerationMethods: ['generateContent'] },
            { name: 'models/gemini-3.5-flash-lite', supportedGenerationMethods: ['generateContent'] },
            { name: 'models/gemini-3.5-pro', supportedGenerationMethods: ['generateContent'] },
            { name: 'models/gemini-flash-lite-latest', supportedGenerationMethods: ['generateContent'] },
            { name: 'models/gemini-flash-latest', supportedGenerationMethods: ['generateContent'] },
            { name: 'models/gemini-2.5-flash-image', supportedGenerationMethods: ['generateContent'] },
            { name: 'models/gemini-2.5-flash-image-preview', supportedGenerationMethods: ['generateContent'] },
            { name: 'models/gemini-robotics-er-1.5', supportedGenerationMethods: ['generateContent'] },
            { name: 'models/gemini-image-generation', supportedGenerationMethods: ['generateContent'] }
          ]
        }),
        { status: 200 }
      )
    ) as unknown as typeof fetch;

    const result = await fetchAvailableProviderModels(
      {
        ...DEFAULT_LLM_CONFIG,
        mode: 'direct_api',
        vendor: 'gemini',
        apiKey: 'gem-35-key'
      },
      listFetch
    );

    expect(result.ok).toBe(true);
    expect(result.models).toEqual([
      'gemini-3.5-flash-lite',
      'gemini-3.5-flash',
      'gemini-3.5-pro',
      'gemini-2.5-flash-lite',
      'gemini-2.5-flash',
      'gemini-flash-lite-latest',
      'gemini-flash-latest',
      'gemini-2.0-flash'
    ]);
    expect(result.triageModel).toBe('gemini-2.5-flash-lite');
    expect(result.synthesisModel).toBe('gemini-2.5-flash-lite');

    const without25LiteFetch = vi.fn(async () =>
      new Response(
        JSON.stringify({
          models: [
            { name: 'models/gemini-3.5-pro', supportedGenerationMethods: ['generateContent'] },
            { name: 'models/gemini-3.5-flash', supportedGenerationMethods: ['generateContent'] },
            { name: 'models/gemini-3.5-flash-lite', supportedGenerationMethods: ['generateContent'] }
          ]
        }),
        { status: 200 }
      )
    ) as unknown as typeof fetch;

    const fallbackResult = await fetchAvailableProviderModels(
      {
        ...DEFAULT_LLM_CONFIG,
        mode: 'direct_api',
        vendor: 'gemini',
        apiKey: 'gem-35-only-key'
      },
      without25LiteFetch
    );

    expect(fallbackResult.ok).toBe(true);
    expect(fallbackResult.models).toEqual([
      'gemini-3.5-flash-lite',
      'gemini-3.5-flash',
      'gemini-3.5-pro'
    ]);
    expect(fallbackResult.triageModel).toBe('gemini-3.5-flash-lite');
    expect(fallbackResult.synthesisModel).toBe('gemini-3.5-flash-lite');
  });

  it('extracts suggested Gemini replacement model and builds deduplicated fallback chain', () => {
    const errorMsg =
      'This model models/gemini-2.5-flash-lite is no longer available to new users. Please update your code to use models/gemini-3.5-flash-lite';
    expect(extractSuggestedGeminiModelFromError(errorMsg, 'gemini-2.5-flash-lite')).toBe(
      'gemini-3.5-flash-lite'
    );
    expect(extractSuggestedGeminiModelFromError('No models mentioned here', 'gemini-2.5-flash')).toBeNull();

    const chain = buildGeminiFallbackChain('gemini-2.5-flash-lite', true, 'gemini-3.5-flash-lite');
    expect(chain[0]).toBe('gemini-3.5-flash-lite');
    expect(chain).not.toContain('gemini-2.5-flash-lite');
    expect(new Set(chain).size).toBe(chain.length);
  });

  it('falls back to suggested Gemini model on HTTP 404 and caches fallback per API key and model', async () => {
    clearGeminiFallbackCache();
    const calledUrls: string[] = [];
    const fallbackFetch = vi.fn(async (url: RequestInfo | URL) => {
      const urlStr = String(url);
      calledUrls.push(urlStr);
      if (urlStr.includes('/models/gemini-2.5-flash-lite:generateContent')) {
        return new Response(
          JSON.stringify({
            error: {
              code: 404,
              message:
                'This model models/gemini-2.5-flash-lite is no longer available to new users. Please update your code to use models/gemini-3.5-flash-lite'
            }
          }),
          { status: 404 }
        );
      }
      if (urlStr.includes('/models/gemini-3.5-flash-lite:generateContent')) {
        return new Response(
          JSON.stringify({
            candidates: [{ content: { parts: [{ text: '{"verdicts":[]}' }] } }]
          }),
          { status: 200 }
        );
      }
      return new Response('Unexpected model', { status: 404 });
    }) as unknown as typeof fetch;

    const firstOut = await executeLlmPrompt({
      config: {
        ...DEFAULT_LLM_CONFIG,
        mode: 'direct_api',
        vendor: 'gemini',
        apiKey: 'gem-fallback-key'
      },
      prompt: 'triage batch 1',
      model: 'gemini-2.5-flash-lite',
      jsonSchema: TRIAGE_JSON_SCHEMA,
      fetchImpl: fallbackFetch
    });

    expect(firstOut).toBe('{"verdicts":[]}');
    expect(calledUrls).toHaveLength(2);
    expect(calledUrls[0]).toContain('/models/gemini-2.5-flash-lite:generateContent');
    expect(calledUrls[1]).toContain('/models/gemini-3.5-flash-lite:generateContent');

    const secondOut = await executeLlmPrompt({
      config: {
        ...DEFAULT_LLM_CONFIG,
        mode: 'direct_api',
        vendor: 'gemini',
        apiKey: 'gem-fallback-key'
      },
      prompt: 'triage batch 2',
      model: 'gemini-2.5-flash-lite',
      jsonSchema: TRIAGE_JSON_SCHEMA,
      fetchImpl: fallbackFetch
    });

    expect(secondOut).toBe('{"verdicts":[]}');
    expect(calledUrls).toHaveLength(3);
    expect(calledUrls[2]).toContain('/models/gemini-3.5-flash-lite:generateContent');
  });

  it('retries on HTTP 429 rate-limit responses and succeeds', async () => {
    let attempts = 0;
    const retryFetch = vi.fn(async () => {
      attempts++;
      if (attempts < 3) {
        return new Response('Rate limited', {
          status: 429,
          headers: { 'Retry-After': '1' }
        });
      }
      return new Response(
        JSON.stringify({
          candidates: [{ content: { parts: [{ text: 'recovered after 429' }] } }]
        }),
        { status: 200 }
      );
    }) as unknown as typeof fetch;

    const output = await executeLlmPrompt({
      config: {
        ...DEFAULT_LLM_CONFIG,
        mode: 'direct_api',
        vendor: 'gemini',
        apiKey: 'gem-retry-key'
      },
      prompt: 'hi',
      model: 'gemini-2.5-flash',
      fetchImpl: retryFetch,
      maxRetries: 2,
      retryBaseDelayMs: 1
    });

    expect(attempts).toBe(3);
    expect(output).toBe('recovered after 429');
  });

  it('invokes onBatchComplete per Stage 1 Triage batch with balanced accounting', async () => {
    const base = createEmptyInvestigation({
      id: 'inv_batch_cb',
      title: 'Multi-Batch Callback Test',
      brief: {
        goal: 'Verify incremental batch checkpointing',
        keywords: ['audit'],
        participants: parseParticipantsInput('Arthur Pendelton <arthur@example.com> | Principal'),
        participantMode: 'spotlight'
      }
    });

    const rawInputs = Array.from({ length: 22 }, (_, i) => ({
      conversationId: `conv_b_${i + 1}`,
      subject: `Audit Notice ${i + 1}`,
      matchedKeywords: ['audit'],
      readingPaneText: `From: Arthur Pendelton <arthur@example.com>\nSent: 2026-11-20\nAudit review item ${i + 1}.`
    }));
    rawInputs.push({
      conversationId: 'conv_noise_batch',
      subject: 'Your DPD parcel is arriving',
      matchedKeywords: ['audit'],
      readingPaneText: 'From: noreply@dpd.example.com\nYour parcel audit tracking update.'
    });

    const { investigation } = preParseAndMergeSweep(base, rawInputs);

    let callIdx = 0;
    const batchFetch = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      callIdx++;
      const parsedBody = JSON.parse(String(init?.body || '{}')) as {
        contents?: Array<{ parts?: Array<{ text?: string }> }>;
      };
      const promptText = parsedBody.contents?.[0]?.parts?.[0]?.text || '';
      if (callIdx <= 2) {
        const keys = Array.from(promptText.matchAll(/THREAD_KEY:\s*(conv_b_\d+)/g)).map((m) => m[1]);
        const verdicts = keys.map((key, idx) => ({
          key,
          classification: idx % 5 === 0 ? 'BOILERPLATE_NOISE' : 'DIRECT_EVIDENCE',
          channelGroup: 'Principal',
          oneLineSummary: `Summary for ${key}`,
          verbatimQuote: `Audit review item for ${key}`,
          complianceTerms: ['Audit']
        }));
        return new Response(
          JSON.stringify({
            candidates: [{ content: { parts: [{ text: JSON.stringify({ verdicts }) }] } }]
          }),
          { status: 200 }
        );
      }

      return new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: [
                      '## Executive Purpose',
                      'Checkpointed multi-batch investigation.',
                      '',
                      '## Thematic Findings',
                      '### Theme 1: Audit Reviews',
                      '- [conv_b_2] | 2026-11-20 | Audit Notice 2 | Arthur Pendelton | Summary for conv_b_2 | "Audit review item 2"'
                    ].join('\n')
                  }
                ]
              }
            }
          ]
        }),
        { status: 200 }
      );
    }) as unknown as typeof fetch;

    const checkpoints: Array<{ triagedCount: number; unclassifiedCount: number; isBalanced: boolean }> = [];
    const result = await runInvestigationTriageAndSynthesis({
      investigation,
      config: {
        ...DEFAULT_LLM_CONFIG,
        mode: 'direct_api',
        vendor: 'gemini',
        apiKey: 'gem-batch-key',
        triageModel: 'gemini-3.8-flash-low',
        synthesisModel: 'gemini-4-argon-high'
      },
      fetchImpl: batchFetch,
      retryBaseDelayMs: 1,
      onBatchComplete: (partialInv, accounting) => {
        checkpoints.push({
          triagedCount: Object.keys(partialInv.triageVerdicts).length,
          unclassifiedCount: accounting.unclassifiedCount,
          isBalanced: accounting.isBalanced
        });
      }
    });

    expect(checkpoints).toHaveLength(2);
    expect(checkpoints[0]).toEqual({ triagedCount: 20, unclassifiedCount: 2, isBalanced: true });
    expect(checkpoints[1]).toEqual({ triagedCount: 22, unclassifiedCount: 0, isBalanced: true });
    expect(result.accounting.isBalanced).toBe(true);
    expect(result.accounting.totalUniqueThreads).toBe(23);
    expect(result.accounting.unclassifiedCount).toBe(0);
  });
});

describe('dual report renderers', () => {
  it('renders A4 print-ready HTML and Markdown with balanced accounting and zero em-dashes', () => {
    const { investigation, accounting } = buildFixtureInvestigation();
    const bundle = buildCompleteReportBundle(investigation, accounting);

    expect(bundle.executiveBriefingHtml).toContain('size: A4 portrait');
    expect(bundle.executiveBriefingHtml).toContain('Plain-English Glossary');
    expect(bundle.executiveBriefingHtml).not.toMatch(FORBIDDEN_EM_DASH_RE);

    const md = renderTechnicalDossierMarkdown(investigation, accounting);
    expect(md).toContain('## Executive Accounting');
    expect(md).toContain('## 1. Participant Attribution Matrix');
    expect(md).toContain('## 3. Complete Exclusion Log');
    expect(md).toContain('conv_noise_1');
    expect(md).not.toMatch(FORBIDDEN_EM_DASH_RE);

    const dossierHtml = renderTechnicalDossierHtml(investigation, accounting);
    expect(dossierHtml).toContain('Technical Dossier');
    expect(dossierHtml).toContain('Exclusion Log');
    expect(dossierHtml).not.toMatch(FORBIDDEN_EM_DASH_RE);

    const briefingHtml = renderExecutiveBriefingHtml(investigation, accounting);
    expect(briefingHtml).toContain('Executive Briefing');
    expect(briefingHtml).not.toMatch(FORBIDDEN_EM_DASH_RE);
  });
});
