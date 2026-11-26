import { describe, expect, it, vi } from 'vitest';
import { parseParticipantsInput } from '../attribution.js';
import {
  checkLocalBridgeHealth,
  executeLlmPrompt,
  runInvestigationTriageAndSynthesis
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
import { DEFAULT_LLM_CONFIG, createEmptyInvestigation } from '../types.js';

const FORBIDDEN_EM_DASH_RE = new RegExp(`\\u2014|&${'mdash'};`, 'i');

function buildFixtureInvestigation() {
  const participants = parseParticipantsInput(
    [
      'Lord Carnarvon <lord@example.com> | Estate Principal',
      'Hannah Windmill <hannah@example.com> | Operations Lead'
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
        'From: Stephen Jackson <stephen@example.com>',
        'To: Lord Carnarvon <lord@example.com>',
        'Cc: Hannah Windmill <hannah@example.com>',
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
      listRowSummary: 'Hannah Windmill 2026-11-21 Attached security review'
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
    expect(batches[0].prompt).toContain('lord-carnarvon:[to]');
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
      '- **Legacy Failure**: Raised directly to Lord Carnarvon on 2026-11-20.',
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
      '- [conv_direct_1] | 2026-11-20 | Urgent GDPR & PCI Warning | Lord Carnarvon | Escalated failure | "GDPR and PCI-DSS compliance fail"'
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
            '- [conv_direct_1] | 2026-11-20 | Urgent GDPR & PCI Warning | Lord Carnarvon | Direct GDPR warning | "GDPR and PCI-DSS compliance fail"'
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
