export type CaptureSource = 'api' | 'reading_pane' | 'list_row_only';

export type ParticipantHitChannel = 'from' | 'to' | 'cc' | 'body';

export interface Participant {
  id: string;
  name: string;
  email?: string;
  roleLabel: string;
  aliases: string[];
}

export interface InvestigationBrief {
  goal: string;
  keywords: string[];
  maxRowsPerKeyword: number;
  fromMeOnly: boolean;
  participants: Participant[];
  participantMode: 'spotlight' | 'strict_filter';
}

export interface ApiMailbox {
  Name?: string;
  EmailAddress?: string;
  RoutingType?: string;
}

export interface ApiMessage {
  messageId: string;
  subject: string;
  dateTimeSent: string;
  from: ApiMailbox | string | null;
  to: (ApiMailbox | string)[];
  cc: (ApiMailbox | string)[];
  uniqueBodyText: string;
  bodyText: string;
}

export interface RawSweepThreadInput {
  key?: string;
  conversationId?: string | null;
  subject?: string;
  listRowSummary?: string;
  matchedKeywords?: string[];
  readingPaneText?: string;
  apiMessages?: ApiMessage[];
}

export interface ThreadCapture {
  key: string;
  conversationId: string | null;
  captureSource: CaptureSource;
  subject: string;
  listRowSummary: string;
  matchedKeywords: string[];
  readingPaneText: string;
  apiMessages: ApiMessage[];
  cleanBodyText: string;
  snippetWindow: string;
  earliestDate: string;
  latestDate: string;
  participantHits: Record<string, ParticipantHitChannel[]>;
}

export type ExclusionCategory = 'AUTOMATED_NOISE' | 'BOILERPLATE_NOISE';

export interface ExclusionEntry {
  key: string;
  subject: string;
  earliestDate: string;
  latestDate: string;
  matchedKeywords: string[];
  category: ExclusionCategory;
  reason: string;
  captureSource: CaptureSource;
}

export type TriageClassification =
  | 'DIRECT_EVIDENCE'
  | 'RELEVANT_CONTEXT'
  | 'BOILERPLATE_NOISE';

export interface TriageVerdict {
  key: string;
  classification: TriageClassification;
  channelGroup: string;
  oneLineSummary: string;
  verbatimQuote: string;
  complianceTerms: string[];
}

export interface AttributionThreadRef {
  key: string;
  subject: string;
  date: string;
  channels: ParticipantHitChannel[];
  summary?: string;
}

export interface AttributionRow {
  participant: Participant;
  fromThreads: AttributionThreadRef[];
  toThreads: AttributionThreadRef[];
  ccThreads: AttributionThreadRef[];
  bodyMentionThreads: AttributionThreadRef[];
  totalUniqueThreads: number;
  summaryProblemsAndImprovements: string;
}

export interface SweepMeta {
  id: string;
  startedAt: string;
  completedAt: string;
  keywordsSearched: string[];
  rawCaptureCount: number;
  newUniqueCount: number;
  upgradedCount: number;
}

export interface AuditAccounting {
  rawCaptureCount: number;
  totalUniqueThreads: number;
  substantiveEvidenceCount: number;
  directEvidenceCount: number;
  relevantContextCount: number;
  automatedNoiseCount: number;
  boilerplateNoiseCount: number;
  unclassifiedCount: number;
  listRowOnlyCount: number;
  isBalanced: boolean;
}

export interface GlossaryEntry {
  term: string;
  meaning: string;
  whyItMatters: string;
}

export interface ThematicSection {
  title: string;
  summary: string;
  threadKeys: string[];
  findings: {
    key: string;
    date: string;
    subject: string;
    participantsLabel: string;
    summary: string;
    verbatimQuote: string;
  }[];
}

export interface ReportBundle {
  generatedAt: string;
  title: string;
  executivePurpose: string;
  overviewLeftTitle: string;
  overviewLeftBullets: string[];
  overviewRightTitle: string;
  overviewRightBullets: string[];
  glossary: GlossaryEntry[];
  themes: ThematicSection[];
  executiveBriefingHtml: string;
  technicalDossierMarkdown: string;
  technicalDossierHtml: string;
}

export type LlmExecutionMode = 'local_cli' | 'direct_api' | 'prompt_handoff';

export type DirectApiVendor =
  | 'gemini'
  | 'openrouter'
  | 'anthropic'
  | 'openai'
  | 'ollama';

export interface LlmExecutionConfig {
  mode: LlmExecutionMode;
  bridgeUrl: string;
  triageModel: string;
  synthesisModel: string;
  vendor: DirectApiVendor;
  apiKey: string;
  apiEndpoint?: string;
}

export interface Investigation {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  brief: InvestigationBrief;
  sweeps: SweepMeta[];
  rawCaptureCount: number;
  threads: Record<string, ThreadCapture>;
  triageVerdicts: Record<string, TriageVerdict>;
  exclusionLog: ExclusionEntry[];
  attributionMatrix: AttributionRow[];
  report: ReportBundle | null;
}

export interface ProviderModelPair {
  triageModel: string;
  synthesisModel: string;
  presets: string[];
}

export const DIRECT_API_VENDOR_MODELS: Record<DirectApiVendor, ProviderModelPair> = {
  gemini: {
    triageModel: 'gemini-2.5-flash-lite',
    synthesisModel: 'gemini-2.5-flash-lite',
    presets: [
      'gemini-2.5-flash-lite',
      'gemini-2.5-flash',
      'gemini-2.5-pro',
      'gemini-3.5-flash-lite',
      'gemini-3.5-flash',
      'gemini-3.5-pro',
      'gemini-2.0-flash',
      'gemini-2.0-flash-lite'
    ]
  },
  openrouter: {
    triageModel: 'google/gemini-2.5-flash-lite',
    synthesisModel: 'google/gemini-2.5-flash',
    presets: [
      'google/gemini-2.5-flash-lite',
      'google/gemini-2.5-flash',
      'google/gemini-2.5-pro',
      'anthropic/claude-3.5-haiku',
      'anthropic/claude-3.7-sonnet',
      'openai/gpt-4o-mini'
    ]
  },
  anthropic: {
    triageModel: 'claude-3-5-haiku-latest',
    synthesisModel: 'claude-sonnet-4-0',
    presets: [
      'claude-3-5-haiku-latest',
      'claude-sonnet-4-0',
      'claude-3-7-sonnet-latest',
      'claude-3-5-sonnet-latest'
    ]
  },
  openai: {
    triageModel: 'gpt-4o-mini',
    synthesisModel: 'gpt-4o',
    presets: ['gpt-4o-mini', 'gpt-4o', 'o3-mini']
  },
  ollama: {
    triageModel: 'llama3.2',
    synthesisModel: 'qwen2.5:14b',
    presets: ['llama3.2', 'qwen2.5:14b', 'llama3.1', 'mistral']
  }
};

export const DEFAULT_LLM_CONFIG: LlmExecutionConfig = {
  mode: 'local_cli',
  bridgeUrl: 'http://127.0.0.1:43110',
  triageModel: 'gemini-3.8-flash-low',
  synthesisModel: 'gemini-4-argon-high',
  vendor: 'gemini',
  apiKey: ''
};

const AGY_ONLY_MODEL_RE = /^gemini-(?:3\.8|4-argon)/i;

/** Returns true when a model slug belongs exclusively to the local agy CLI runner. */
export function isAgyOnlyModelSlug(slug: string): boolean {
  const clean = (slug || '').trim();
  return (
    clean === 'gemini-3.8-flash-low' ||
    clean === 'gemini-4-argon-high' ||
    AGY_ONLY_MODEL_RE.test(clean)
  );
}

/** Returns recommended triage/synthesis models and preset options for a mode/vendor pair. */
export function getRecommendedModelsForConfig(
  mode: LlmExecutionMode,
  vendor: DirectApiVendor
): ProviderModelPair {
  if (mode === 'direct_api') {
    return DIRECT_API_VENDOR_MODELS[vendor] ?? DIRECT_API_VENDOR_MODELS.gemini;
  }
  return {
    triageModel: DEFAULT_LLM_CONFIG.triageModel,
    synthesisModel: DEFAULT_LLM_CONFIG.synthesisModel,
    presets: [DEFAULT_LLM_CONFIG.triageModel, DEFAULT_LLM_CONFIG.synthesisModel]
  };
}

function stripGeminiModelsPrefix(slug: string): string {
  return slug.replace(/^models\//i, '');
}

/** Normalizes triage and synthesis model slugs when switching modes or Direct API vendors. */
export function normalizeLlmConfigModels(
  config: LlmExecutionConfig,
  previousMode?: LlmExecutionMode,
  previousVendor?: DirectApiVendor
): LlmExecutionConfig {
  let triageModel = (config.triageModel || '').trim();
  let synthesisModel = (config.synthesisModel || '').trim();

  if (config.mode === 'direct_api' && config.vendor === 'gemini') {
    triageModel = stripGeminiModelsPrefix(triageModel);
    synthesisModel = stripGeminiModelsPrefix(synthesisModel);
  }

  const prevPair =
    previousMode || previousVendor
      ? getRecommendedModelsForConfig(
          previousMode ?? config.mode,
          previousVendor ?? config.vendor
        )
      : null;

  if (config.mode === 'direct_api') {
    const target = DIRECT_API_VENDOR_MODELS[config.vendor] ?? DIRECT_API_VENDOR_MODELS.gemini;
    const switched =
      (previousMode !== undefined && previousMode !== config.mode) ||
      (previousVendor !== undefined && previousVendor !== config.vendor);

    if (
      !triageModel ||
      isAgyOnlyModelSlug(triageModel) ||
      (switched && prevPair !== null && triageModel === prevPair.triageModel)
    ) {
      triageModel = target.triageModel;
    }

    if (
      !synthesisModel ||
      isAgyOnlyModelSlug(synthesisModel) ||
      (switched && prevPair !== null && synthesisModel === prevPair.synthesisModel)
    ) {
      synthesisModel = target.synthesisModel;
    }
  } else if (config.mode === 'local_cli') {
    const allDirectDefaults = Object.values(DIRECT_API_VENDOR_MODELS);
    const isDirectDefaultTriage = allDirectDefaults.some((p) => p.triageModel === triageModel);
    const isDirectDefaultSynth = allDirectDefaults.some(
      (p) => p.synthesisModel === synthesisModel
    );
    const switchedFromDirect = previousMode === 'direct_api' || previousMode === undefined;

    if (
      !triageModel ||
      (switchedFromDirect &&
        (isDirectDefaultTriage || (prevPair !== null && triageModel === prevPair.triageModel)))
    ) {
      triageModel = DEFAULT_LLM_CONFIG.triageModel;
    }

    if (
      !synthesisModel ||
      (switchedFromDirect &&
        (isDirectDefaultSynth || (prevPair !== null && synthesisModel === prevPair.synthesisModel)))
    ) {
      synthesisModel = DEFAULT_LLM_CONFIG.synthesisModel;
    }
  }

  return {
    ...config,
    triageModel,
    synthesisModel
  };
}

export function createEmptyInvestigation(partial?: {
  id?: string;
  title?: string;
  brief?: Partial<InvestigationBrief>;
}): Investigation {
  const now = new Date().toISOString();
  const id = partial?.id?.trim() || `inv_${Date.now().toString(36)}`;
  const brief: InvestigationBrief = {
    goal: partial?.brief?.goal ?? '',
    keywords: [...(partial?.brief?.keywords ?? [])],
    maxRowsPerKeyword: partial?.brief?.maxRowsPerKeyword ?? 100,
    fromMeOnly: partial?.brief?.fromMeOnly ?? false,
    participants: [...(partial?.brief?.participants ?? [])],
    participantMode: partial?.brief?.participantMode ?? 'spotlight'
  };

  return {
    id,
    title: partial?.title?.trim() || 'Untitled Investigation',
    createdAt: now,
    updatedAt: now,
    brief,
    sweeps: [],
    rawCaptureCount: 0,
    threads: {},
    triageVerdicts: {},
    exclusionLog: [],
    attributionMatrix: [],
    report: null
  };
}
