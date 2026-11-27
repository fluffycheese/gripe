import { parseParticipantsInput } from '../domain/attribution.js';
import {
  checkLocalBridgeHealth,
  fetchAvailableProviderModels,
  runInvestigationTriageAndSynthesis
} from '../domain/llm-providers.js';
import {
  computeAuditAccounting,
  parseImportedJsonPayload,
  preParseAndMergeSweep
} from '../domain/pre-parser.js';
import { buildPromptHandoffBundle, parseImportedMarkdownReport } from '../domain/prompts.js';
import {
  buildCompleteReportBundle,
  renderExecutiveBriefingHtml,
  renderTechnicalDossierHtml,
  renderTechnicalDossierMarkdown
} from '../domain/reports.js';
import type {
  AuditAccounting,
  DirectApiVendor,
  Investigation,
  LlmExecutionConfig,
  LlmExecutionMode,
  Participant,
  RawSweepThreadInput
} from '../domain/types.js';
import {
  DEFAULT_LLM_CONFIG,
  DIRECT_API_VENDOR_MODELS,
  createEmptyInvestigation,
  getRecommendedModelsForConfig,
  isAgyOnlyModelSlug,
  normalizeLlmConfigModels
} from '../domain/types.js';
import {
  getActiveInvestigationId,
  getInvestigation,
  getLlmConfig,
  listInvestigations,
  saveInvestigation,
  saveLlmConfig,
  setActiveInvestigationId
} from './storage-idb.js';

interface OwaStatusResponse {
  ok?: boolean;
  tabFound?: boolean;
  authenticated?: boolean;
  host?: string;
  apiThreadCount?: number;
  sweeping?: boolean;
  paused?: boolean;
  error?: string;
}

interface SweepProgressMessage {
  type: 'SWEEP_PROGRESS';
  phase?: string;
  keywordIndex?: number;
  totalKeywords?: number;
  currentKeyword?: string;
  rowsInKeyword?: number;
  maxRowsPerKeyword?: number;
  threadsCaptured?: number;
  apiPayloads?: number;
  paused?: boolean;
}

interface SweepCompleteMessage {
  type: 'SWEEP_COMPLETE';
  stopped?: boolean;
  keywordsSearched?: string[];
  rawThreads?: RawSweepThreadInput[];
  apiPayloads?: number;
}

interface SweepErrorMessage {
  type: 'SWEEP_ERROR';
  error?: string;
}

type RuntimeEvent = SweepProgressMessage | SweepCompleteMessage | SweepErrorMessage;
type WizardStep = 1 | 2 | 3 | 4;

function el<T extends HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`Missing sidepanel DOM element #${id}`);
  return node as T;
}

const owaStatusPill = el<HTMLButtonElement>('owaStatusPill');
const owaStatusText = el<HTMLSpanElement>('owaStatusText');
const openOwaBtn = el<HTMLButtonElement>('openOwaBtn');
const investigateView = el<HTMLElement>('investigateView');
const currentThreadView = el<HTMLElement>('currentThreadView');
const modeTabs = Array.from(document.querySelectorAll<HTMLButtonElement>('.mode-tab'));

const investigationSelect = el<HTMLSelectElement>('investigationSelect');
const newInvestigationBtn = el<HTMLButtonElement>('newInvestigationBtn');
const openDashboardBtn = el<HTMLButtonElement>('openDashboardBtn');

const wizCards: Record<WizardStep, HTMLElement> = {
  1: el<HTMLElement>('wizStep1'),
  2: el<HTMLElement>('wizStep2'),
  3: el<HTMLElement>('wizStep3'),
  4: el<HTMLElement>('wizStep4')
};
const wizTriggers: Record<WizardStep, HTMLButtonElement> = {
  1: el<HTMLButtonElement>('wizTrigger1'),
  2: el<HTMLButtonElement>('wizTrigger2'),
  3: el<HTMLButtonElement>('wizTrigger3'),
  4: el<HTMLButtonElement>('wizTrigger4')
};
const wizSummaries: Record<WizardStep, HTMLSpanElement> = {
  1: el<HTMLSpanElement>('wizSummary1'),
  2: el<HTMLSpanElement>('wizSummary2'),
  3: el<HTMLSpanElement>('wizSummary3'),
  4: el<HTMLSpanElement>('wizSummary4')
};
const wizChevrons: Record<WizardStep, HTMLSpanElement> = {
  1: el<HTMLSpanElement>('wizChevron1'),
  2: el<HTMLSpanElement>('wizChevron2'),
  3: el<HTMLSpanElement>('wizChevron3'),
  4: el<HTMLSpanElement>('wizChevron4')
};

const invTitleInput = el<HTMLInputElement>('invTitleInput');
const goalInput = el<HTMLTextAreaElement>('goalInput');
const keywordsInput = el<HTMLTextAreaElement>('keywordsInput');
const maxRowsInput = el<HTMLInputElement>('maxRowsInput');
const fromMeCheckbox = el<HTMLInputElement>('fromMeCheckbox');
const participantsInput = el<HTMLTextAreaElement>('participantsInput');
const participantModeSelect = el<HTMLSelectElement>('participantModeSelect');
const participantsSummaryBadge = el<HTMLSpanElement>('participantsSummaryBadge');
const limitsSummaryBadge = el<HTMLSpanElement>('limitsSummaryBadge');
const saveBriefBtn = el<HTMLButtonElement>('saveBriefBtn');

const sweepPhaseBadge = el<HTMLSpanElement>('sweepPhaseBadge');
const startSweepBtn = el<HTMLButtonElement>('startSweepBtn');
const pauseSweepBtn = el<HTMLButtonElement>('pauseSweepBtn');
const stopSweepBtn = el<HTMLButtonElement>('stopSweepBtn');
const sweepProgressBar = el<HTMLDivElement>('sweepProgressBar');
const sweepStatusText = el<HTMLDivElement>('sweepStatusText');
const accountingSummaryText = el<HTMLSpanElement>('accountingSummaryText');
const accountingBalancedPill = el<HTMLSpanElement>('accountingBalancedPill');
const sideJsonFileInput = el<HTMLInputElement>('sideJsonFileInput');
const sideJsonStatus = el<HTMLDivElement>('sideJsonStatus');

const promptStatsBadge = el<HTMLSpanElement>('promptStatsBadge');
const promptPreviewText = el<HTMLTextAreaElement>('promptPreviewText');
const copyPromptBtn = el<HTMLButtonElement>('copyPromptBtn');

const llmModeBadge = el<HTMLSpanElement>('llmModeBadge');
const llmModeSelect = el<HTMLSelectElement>('llmModeSelect');
const localCliFields = el<HTMLDivElement>('localCliFields');
const bridgeUrlInput = el<HTMLInputElement>('bridgeUrlInput');
const checkBridgeBtn = el<HTMLButtonElement>('checkBridgeBtn');
const bridgeStatusText = el<HTMLSpanElement>('bridgeStatusText');
const directApiFields = el<HTMLDivElement>('directApiFields');
const vendorSelect = el<HTMLSelectElement>('vendorSelect');
const apiKeyInput = el<HTMLInputElement>('apiKeyInput');
const testApiKeyBtn = el<HTMLButtonElement>('testApiKeyBtn');
const apiKeyStatusText = el<HTMLSpanElement>('apiKeyStatusText');
const apiEndpointInput = el<HTMLInputElement>('apiEndpointInput');
const triageModelInput = el<HTMLInputElement>('triageModelInput');
const synthesisModelInput = el<HTMLInputElement>('synthesisModelInput');
const providerModelsDatalist = el<HTMLDataListElement>('providerModelsDatalist');
const automatedRunBox = el<HTMLDivElement>('automatedRunBox');
const promptHandoffBox = el<HTMLDivElement>('promptHandoffBox');

const runTriageBtn = el<HTMLButtonElement>('runTriageBtn');
const triageProgressWrap = el<HTMLDivElement>('triageProgressWrap');
const triageStatusLabel = el<HTMLSpanElement>('triageStatusLabel');
const triageTimerText = el<HTMLSpanElement>('triageTimerText');
const triageProgressBar = el<HTMLDivElement>('triageProgressBar');
const importMarkdownInput = el<HTMLTextAreaElement>('importMarkdownInput');
const importMarkdownBtn = el<HTMLButtonElement>('importMarkdownBtn');
const actionStatusText = el<HTMLDivElement>('actionStatusText');

const reportReadySummary = el<HTMLDivElement>('reportReadySummary');
const reportActionsGroup = el<HTMLDivElement>('reportActionsGroup');
const viewBriefingDocBtn = el<HTMLButtonElement>('viewBriefingDocBtn');
const viewDossierDocBtn = el<HTMLButtonElement>('viewDossierDocBtn');
const viewReportBtn = el<HTMLButtonElement>('viewReportBtn');
const sideExportBriefingHtmlBtn = el<HTMLButtonElement>('sideExportBriefingHtmlBtn');
const sideExportDossierHtmlBtn = el<HTMLButtonElement>('sideExportDossierHtmlBtn');
const sideExportDossierMdBtn = el<HTMLButtonElement>('sideExportDossierMdBtn');
const sideExportJsonBtn = el<HTMLButtonElement>('sideExportJsonBtn');

let investigations: Investigation[] = [];
let activeInvestigation: Investigation = createEmptyInvestigation({
  title: 'New Investigation'
});
let llmConfig: LlmExecutionConfig = { ...DEFAULT_LLM_CONFIG };
const discoveredModelsByVendor: Partial<Record<DirectApiVendor, string[]>> = {};
let isSweeping = false;
let isPaused = false;
let isTriaging = false;
let activeWizardStep: WizardStep = 1;
let bridgeCheckedThisOpen = false;

function openHtmlDocumentInNewTab(htmlContent: string): void {
  const blob = new Blob([htmlContent], { type: 'text/html;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  chrome.tabs.create({ url }, () => {
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  });
}

function slugFileName(title: string): string {
  const clean = (title || 'gripe-report')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return clean || 'gripe-report';
}

function downloadTextFile(filename: string, content: string, mimeType: string): void {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    URL.revokeObjectURL(url);
    a.remove();
  }, 1200);
}

function showActionStatus(
  message: string,
  tone: 'ok' | 'warn' | 'err' | 'neutral' = 'neutral'
): void {
  if (!message) {
    actionStatusText.textContent = '';
    actionStatusText.className = 'alert-banner hidden';
    return;
  }
  actionStatusText.textContent = message;
  actionStatusText.className = 'alert-banner';
  if (tone === 'ok') actionStatusText.classList.add('is-ok');
  else if (tone === 'warn') actionStatusText.classList.add('is-warn');
  else if (tone === 'err') actionStatusText.classList.add('is-err');
}

function formatParticipantsForTextarea(participants: Participant[]): string {
  return participants
    .map((p) => {
      const id = p.email ? `${p.name} <${p.email}>` : p.name;
      const aliases = p.aliases.length ? ` | ${p.aliases.join('; ')}` : '';
      return `${id} | ${p.roleLabel}${aliases}`;
    })
    .join('\n');
}

function parseKeywordsInput(raw: string): string[] {
  return Array.from(
    new Set(
      raw
        .split(/[\n,]+/)
        .map((k) => k.trim())
        .filter(Boolean)
    )
  );
}

function determineRecommendedWizardStep(inv: Investigation): WizardStep {
  if (inv.report) return 4;
  if (Object.keys(inv.threads).length > 0) return 3;
  if (inv.brief.keywords.length > 0) return 2;
  return 1;
}

function setActiveWizardStep(step: WizardStep, scroll = true): void {
  activeWizardStep = step;
  for (const idx of [1, 2, 3, 4] as WizardStep[]) {
    const expanded = idx === step;
    wizCards[idx].classList.toggle('is-expanded', expanded);
    wizTriggers[idx].setAttribute('aria-expanded', String(expanded));
    wizChevrons[idx].textContent = expanded ? '-' : '+';
  }
  if (step === 3 && llmConfig.mode === 'local_cli' && !bridgeCheckedThisOpen) {
    bridgeCheckedThisOpen = true;
    void handleCheckBridge();
  }
  if (scroll) {
    wizCards[step].scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }
}

function updateSummaryPill(elNode: HTMLSpanElement, label: string, tone: 'done' | 'active' | 'pending' | 'neutral'): void {
  elNode.textContent = label;
  elNode.className = 'wiz-summary-pill';
  if (tone === 'done') elNode.classList.add('is-done');
  else if (tone === 'active') elNode.classList.add('is-active');
  else if (tone === 'pending') elNode.classList.add('is-pending');
}

function updateWizardSummaries(inv: Investigation, accounting: AuditAccounting): void {
  const kwCount = inv.brief.keywords.length;
  const partCount = inv.brief.participants.length;
  const maxRows = inv.brief.maxRowsPerKeyword || 100;

  participantsSummaryBadge.textContent = `${partCount} tracked${
    inv.brief.participantMode === 'strict_filter' ? ' (strict)' : ''
  }`;
  limitsSummaryBadge.textContent = `${maxRows} rows/kw · ${inv.brief.fromMeOnly ? 'from:me' : 'All mail'}`;

  if (kwCount > 0) {
    updateSummaryPill(wizSummaries[1], `${kwCount} keyword(s)`, 'done');
  } else {
    updateSummaryPill(wizSummaries[1], 'Add keywords', 'pending');
  }

  const excluded = accounting.automatedNoiseCount + accounting.boilerplateNoiseCount;
  if (isSweeping) {
    updateSummaryPill(wizSummaries[2], isPaused ? 'Paused' : 'Sweeping...', 'active');
  } else if (accounting.totalUniqueThreads > 0) {
    updateSummaryPill(
      wizSummaries[2],
      `${accounting.totalUniqueThreads} emails (${excluded} noise)`,
      'done'
    );
  } else {
    updateSummaryPill(wizSummaries[2], 'No emails yet', activeWizardStep === 2 ? 'active' : 'neutral');
  }

  const modeShort =
    llmConfig.mode === 'local_cli'
      ? 'Local agy'
      : llmConfig.mode === 'direct_api'
        ? llmConfig.vendor.toUpperCase()
        : 'Copy & Paste';
  if (isTriaging) {
    updateSummaryPill(wizSummaries[3], 'Analyzing...', 'active');
  } else if (inv.report) {
    updateSummaryPill(
      wizSummaries[3],
      `Done (${accounting.substantiveEvidenceCount} hits)`,
      'done'
    );
  } else if (accounting.totalUniqueThreads > 0) {
    updateSummaryPill(
      wizSummaries[3],
      `${modeShort} · ${accounting.unclassifiedCount || accounting.totalUniqueThreads} queued`,
      activeWizardStep === 3 ? 'active' : 'pending'
    );
  } else {
    updateSummaryPill(wizSummaries[3], modeShort, 'neutral');
  }

  if (inv.report) {
    updateSummaryPill(wizSummaries[4], `${accounting.substantiveEvidenceCount} findings`, 'done');
    reportReadySummary.textContent = '';
    const strong = document.createElement('strong');
    strong.textContent = 'Reports ready: ';
    reportReadySummary.appendChild(strong);
    reportReadySummary.appendChild(
      document.createTextNode(
        `${accounting.directEvidenceCount} Priority Warnings, ${accounting.relevantContextCount} Context records (${excluded} noise filtered cleanly). Open the Easy-Read Executive Briefing or Full Technical Dossier directly in a tab below.`
      )
    );
  } else if (accounting.totalUniqueThreads > 0) {
    updateSummaryPill(wizSummaries[4], 'Draft ready', 'pending');
    reportReadySummary.textContent =
      `${accounting.totalUniqueThreads} emails collected. You can open a deterministic draft preview below, or finish Step 3 (AI Triage) for full plain-English narrative.`;
  } else {
    updateSummaryPill(wizSummaries[4], 'Pending', 'neutral');
    reportReadySummary.textContent =
      'Collect emails in Step 2 and run AI Triage in Step 3 to view your Executive Briefing and Technical Dossier.';
  }
}

function syncFormFromInvestigation(inv: Investigation): void {
  invTitleInput.value = inv.title;
  goalInput.value = inv.brief.goal;
  keywordsInput.value = inv.brief.keywords.join(', ');
  maxRowsInput.value = String(inv.brief.maxRowsPerKeyword || 100);
  fromMeCheckbox.checked = Boolean(inv.brief.fromMeOnly);
  participantsInput.value = formatParticipantsForTextarea(inv.brief.participants);
  participantModeSelect.value = inv.brief.participantMode;

  refreshAccountingAndPrompt(inv);
}

function refreshAccountingAndPrompt(inv: Investigation): void {
  const accounting = computeAuditAccounting(inv);
  const excluded = accounting.automatedNoiseCount + accounting.boilerplateNoiseCount;
  accountingSummaryText.textContent = `Collected: ${accounting.totalUniqueThreads} unique emails (${accounting.rawCaptureCount} hits · ${excluded} noise filtered)`;
  accountingBalancedPill.textContent = accounting.isBalanced ? 'Balanced' : 'Check';
  accountingBalancedPill.className = `accounting-pill ${
    accounting.isBalanced ? 'is-balanced' : 'is-pending'
  }`;

  const bundle = buildPromptHandoffBundle(inv, accounting);
  promptStatsBadge.textContent = `${bundle.stats.candidateCount} threads (~${bundle.stats.approxTokens} tok)`;
  promptPreviewText.value = bundle.promptText;

  const hasContent = Object.keys(inv.threads).length > 0 || Boolean(inv.report);
  reportActionsGroup.classList.toggle('hidden', !hasContent);
  viewBriefingDocBtn.textContent = inv.report
    ? 'View Executive Briefing (Easy Read) ↗'
    : 'View Draft Executive Briefing ↗';
  viewDossierDocBtn.textContent = inv.report
    ? 'View Technical Dossier (Full Audit) ↗'
    : 'View Draft Technical Dossier ↗';
  viewReportBtn.textContent = 'Open Full Interactive Dashboard ↗';

  updateWizardSummaries(inv, accounting);
}

function renderInvestigationSelector(): void {
  investigationSelect.innerHTML = '';
  for (const inv of investigations) {
    const opt = document.createElement('option');
    opt.value = inv.id;
    const count = Object.keys(inv.threads).length;
    opt.textContent = `${inv.title} (${count})`;
    if (inv.id === activeInvestigation.id) opt.selected = true;
    investigationSelect.appendChild(opt);
  }
}

function readBriefIntoActiveInvestigation(): Investigation {
  const updated: Investigation = {
    ...activeInvestigation,
    title: invTitleInput.value.trim() || 'Untitled Investigation',
    updatedAt: new Date().toISOString(),
    brief: {
      goal: goalInput.value.trim(),
      keywords: parseKeywordsInput(keywordsInput.value),
      maxRowsPerKeyword: Math.max(1, Number.parseInt(maxRowsInput.value, 10) || 100),
      fromMeOnly: fromMeCheckbox.checked,
      participants: parseParticipantsInput(participantsInput.value),
      participantMode:
        participantModeSelect.value === 'strict_filter' ? 'strict_filter' : 'spotlight'
    }
  };
  return updated;
}

async function persistActiveInvestigation(inv: Investigation): Promise<void> {
  activeInvestigation = inv;
  await saveInvestigation(inv);
  await setActiveInvestigationId(inv.id);

  const idx = investigations.findIndex((i) => i.id === inv.id);
  if (idx >= 0) investigations[idx] = inv;
  else investigations.unshift(inv);

  renderInvestigationSelector();
  refreshAccountingAndPrompt(inv);
  chrome.runtime
    .sendMessage({ type: 'INVESTIGATION_UPDATED', investigationId: inv.id })
    .catch(() => {});
}

function populateModelDatalist(cfg: LlmExecutionConfig): void {
  const recommended = getRecommendedModelsForConfig(cfg.mode, cfg.vendor);
  const discovered = cfg.mode === 'direct_api' ? (discoveredModelsByVendor[cfg.vendor] ?? []) : [];
  const options = Array.from(new Set([...discovered, ...recommended.presets]));

  providerModelsDatalist.replaceChildren();
  for (const modelId of options) {
    const opt = document.createElement('option');
    opt.value = modelId;
    providerModelsDatalist.appendChild(opt);
  }

  const vendorDefaults =
    cfg.mode === 'direct_api'
      ? (DIRECT_API_VENDOR_MODELS[cfg.vendor] ?? DIRECT_API_VENDOR_MODELS.gemini)
      : recommended;
  triageModelInput.placeholder = vendorDefaults.triageModel;
  synthesisModelInput.placeholder = vendorDefaults.synthesisModel;
}

function syncLlmConfigToForm(cfg: LlmExecutionConfig): void {
  llmConfig = normalizeLlmConfigModels({ ...DEFAULT_LLM_CONFIG, ...cfg });
  llmModeSelect.value = llmConfig.mode;
  llmModeBadge.textContent = llmConfig.mode;
  bridgeUrlInput.value = llmConfig.bridgeUrl;
  vendorSelect.value = llmConfig.vendor;
  apiKeyInput.value = llmConfig.apiKey;
  apiEndpointInput.value = llmConfig.apiEndpoint || '';
  triageModelInput.value = llmConfig.triageModel;
  synthesisModelInput.value = llmConfig.synthesisModel;

  localCliFields.classList.toggle('hidden', llmConfig.mode !== 'local_cli');
  directApiFields.classList.toggle('hidden', llmConfig.mode !== 'direct_api');
  automatedRunBox.classList.toggle('hidden', llmConfig.mode === 'prompt_handoff');
  promptHandoffBox.classList.toggle('hidden', llmConfig.mode !== 'prompt_handoff');

  populateModelDatalist(llmConfig);
  updateWizardSummaries(activeInvestigation, computeAuditAccounting(activeInvestigation));
}

async function readAndSaveLlmConfig(): Promise<LlmExecutionConfig> {
  const raw: LlmExecutionConfig = {
    mode: llmModeSelect.value as LlmExecutionMode,
    bridgeUrl: bridgeUrlInput.value.trim() || DEFAULT_LLM_CONFIG.bridgeUrl,
    triageModel: triageModelInput.value.trim(),
    synthesisModel: synthesisModelInput.value.trim(),
    vendor: vendorSelect.value as DirectApiVendor,
    apiKey: apiKeyInput.value.trim(),
    ...(apiEndpointInput.value.trim() ? { apiEndpoint: apiEndpointInput.value.trim() } : {})
  };
  const next = normalizeLlmConfigModels(raw, llmConfig.mode, llmConfig.vendor);
  await saveLlmConfig(next);
  syncLlmConfigToForm(next);
  return next;
}

function updateSweepControls(running: boolean, paused: boolean): void {
  isSweeping = running;
  isPaused = paused;
  startSweepBtn.disabled = running;
  pauseSweepBtn.classList.toggle('hidden', !running);
  stopSweepBtn.classList.toggle('hidden', !running);
  pauseSweepBtn.textContent = paused ? 'Resume' : 'Pause';
  sweepPhaseBadge.textContent = running ? (paused ? 'Paused' : 'Running') : 'Ready';
  updateWizardSummaries(activeInvestigation, computeAuditAccounting(activeInvestigation));
}

async function refreshOwaStatus(): Promise<void> {
  try {
    const res = (await chrome.runtime.sendMessage({
      type: 'CHECK_OWA_STATUS'
    })) as OwaStatusResponse;

    if (res?.tabFound && res.authenticated) {
      owaStatusPill.className = 'status-pill is-connected';
      owaStatusText.textContent = `Connected: ${res.host || 'OWA'}`;
      openOwaBtn.classList.add('hidden');
      if (res.sweeping) {
        updateSweepControls(true, Boolean(res.paused));
      }
      return;
    }

    if (res?.tabFound && !res.authenticated) {
      owaStatusPill.className = 'status-pill is-error';
      owaStatusText.textContent = 'Sign in required';
      openOwaBtn.classList.remove('hidden');
      return;
    }

    owaStatusPill.className = 'status-pill is-warning';
    owaStatusText.textContent = 'Not detected';
    openOwaBtn.classList.remove('hidden');
  } catch {
    owaStatusPill.className = 'status-pill is-warning';
    owaStatusText.textContent = 'Not detected';
    openOwaBtn.classList.remove('hidden');
  }
}

async function handleCheckBridge(): Promise<void> {
  const url = bridgeUrlInput.value.trim() || DEFAULT_LLM_CONFIG.bridgeUrl;
  bridgeStatusText.textContent = 'Checking local bridge...';
  const health = await checkLocalBridgeHealth(url);
  if (health.ok) {
    bridgeStatusText.textContent = `Bridge online (${health.runner || 'agy'} · ${health.platform || 'local'})`;
  } else {
    bridgeStatusText.textContent = `Bridge offline: run npm run bridge`;
  }
}

async function handleTestApiKey(): Promise<void> {
  const cfg = await readAndSaveLlmConfig();
  testApiKeyBtn.disabled = true;
  apiKeyStatusText.textContent = 'Testing key & loading models...';

  try {
    const result = await fetchAvailableProviderModels(cfg);
    if (result.ok) {
      discoveredModelsByVendor[cfg.vendor] = result.models;
      const vendorPresets = DIRECT_API_VENDOR_MODELS[cfg.vendor]?.presets ?? [];
      const nextTriage =
        !cfg.triageModel ||
        isAgyOnlyModelSlug(cfg.triageModel) ||
        !result.models.includes(cfg.triageModel) ||
        vendorPresets.includes(cfg.triageModel)
          ? result.triageModel
          : cfg.triageModel;
      const nextSynth =
        !cfg.synthesisModel ||
        isAgyOnlyModelSlug(cfg.synthesisModel) ||
        !result.models.includes(cfg.synthesisModel) ||
        vendorPresets.includes(cfg.synthesisModel)
          ? result.synthesisModel
          : cfg.synthesisModel;
      const updated = normalizeLlmConfigModels({
        ...cfg,
        triageModel: nextTriage,
        synthesisModel: nextSynth
      });
      await saveLlmConfig(updated);
      syncLlmConfigToForm(updated);
      apiKeyStatusText.textContent = `Verified: ${result.models.length} models loaded (${updated.triageModel} / ${updated.synthesisModel})`;
    } else {
      populateModelDatalist(cfg);
      apiKeyStatusText.textContent = result.error || 'Could not load models for this provider.';
    }
  } catch (err) {
    populateModelDatalist(cfg);
    apiKeyStatusText.textContent = err instanceof Error ? err.message : String(err);
  } finally {
    testApiKeyBtn.disabled = false;
  }
}

async function handleStartSweep(): Promise<void> {
  const updated = readBriefIntoActiveInvestigation();
  if (updated.brief.keywords.length === 0) {
    setActiveWizardStep(1);
    showActionStatus('Add at least one keyword in Step 1 before starting a sweep.', 'warn');
    return;
  }
  await persistActiveInvestigation(updated);

  const knownConversationIds = Object.values(updated.threads)
    .map((t) => t.conversationId)
    .filter((cid): cid is string => Boolean(cid));

  sweepProgressBar.style.width = '4%';
  sweepStatusText.textContent = 'Connecting to Outlook Web tab...';

  const res = (await chrome.runtime.sendMessage({
    type: 'START_OWA_SWEEP',
    payload: {
      keywords: updated.brief.keywords,
      maxRowsPerKeyword: updated.brief.maxRowsPerKeyword,
      fromMeOnly: updated.brief.fromMeOnly,
      knownConversationIds
    }
  })) as { ok?: boolean; tabFound?: boolean; error?: string };

  if (!res?.ok || res.tabFound === false) {
    sweepProgressBar.style.width = '0%';
    sweepStatusText.textContent =
      res?.error || 'Open and sign in to Outlook Web before starting a sweep.';
    return;
  }

  updateSweepControls(true, false);
}

async function handleInlineJsonImport(files: FileList | null): Promise<void> {
  const file = files?.[0];
  if (!file) return;
  sideJsonStatus.classList.remove('hidden');
  sideJsonStatus.textContent = `Importing ${file.name}...`;

  try {
    const parsedJson = JSON.parse(await file.text()) as unknown;
    const imported = parseImportedJsonPayload(parsedJson);

    if (imported.kind === 'gripe_investigation') {
      const incoming = imported.investigation;
      const activeHasData =
        Object.keys(activeInvestigation.threads).length > 0 ||
        Boolean(activeInvestigation.brief.goal.trim());
      if (!activeHasData) {
        await persistActiveInvestigation(incoming);
        syncFormFromInvestigation(incoming);
        sideJsonStatus.textContent = `Loaded "${incoming.title}" (${Object.keys(incoming.threads).length} emails).`;
        setActiveWizardStep(incoming.report ? 4 : 3);
        return;
      }
      const mergedBase: Investigation = {
        ...activeInvestigation,
        brief: {
          ...activeInvestigation.brief,
          keywords: Array.from(
            new Set([...activeInvestigation.brief.keywords, ...incoming.brief.keywords])
          ),
          participants:
            activeInvestigation.brief.participants.length > 0
              ? activeInvestigation.brief.participants
              : incoming.brief.participants
        },
        triageVerdicts: {
          ...incoming.triageVerdicts,
          ...activeInvestigation.triageVerdicts
        }
      };
      const merged = preParseAndMergeSweep(mergedBase, Object.values(incoming.threads), {
        keywordsSearched: incoming.brief.keywords
      });
      await persistActiveInvestigation(merged.investigation);
      sideJsonStatus.textContent = `Merged ${merged.accounting.totalUniqueThreads} unique emails.`;
      setActiveWizardStep(3);
      return;
    }

    const mergedKeywords = Array.from(
      new Set([...activeInvestigation.brief.keywords, ...imported.keywordsSearched])
    );
    const baseInv: Investigation = {
      ...readBriefIntoActiveInvestigation(),
      brief: {
        ...readBriefIntoActiveInvestigation().brief,
        keywords: mergedKeywords
      }
    };
    const merged = preParseAndMergeSweep(baseInv, imported.rawThreads, {
      keywordsSearched: imported.keywordsSearched
    });
    await persistActiveInvestigation(merged.investigation);
    syncFormFromInvestigation(merged.investigation);
    sideJsonStatus.textContent = `Imported ${imported.rawThreads.length} hits (${merged.accounting.totalUniqueThreads} unique emails).`;
    setActiveWizardStep(3);
  } catch (err) {
    sideJsonStatus.textContent = `Import error: ${err instanceof Error ? err.message : String(err)}`;
  } finally {
    sideJsonFileInput.value = '';
  }
}

function formatElapsedMmSs(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const mins = String(Math.floor(totalSec / 60)).padStart(2, '0');
  const secs = String(totalSec % 60).padStart(2, '0');
  return `${mins}:${secs}`;
}

async function handleRunTriage(): Promise<void> {
  const cfg = await readAndSaveLlmConfig();
  const inv = await persistAndReturnActive();

  if (cfg.mode === 'prompt_handoff') {
    await copyPromptBundleToClipboard();
    showActionStatus(
      'Prompt copied. Paste it into your web AI chat, then paste the Markdown reply below.',
      'ok'
    );
    return;
  }

  if (Object.keys(inv.threads).length === 0) {
    showActionStatus('Collect or import emails in Step 2 first.', 'warn');
    setActiveWizardStep(2);
    return;
  }

  isTriaging = true;
  runTriageBtn.disabled = true;
  triageProgressWrap.classList.remove('hidden');
  triageProgressBar.style.width = '5%';
  triageStatusLabel.textContent = 'Starting Stage 1 Triage...';
  const startedAt = Date.now();
  triageTimerText.textContent = '00:00';
  const timerId = setInterval(() => {
    triageTimerText.textContent = formatElapsedMmSs(Date.now() - startedAt);
  }, 1000);

  showActionStatus('');
  updateWizardSummaries(inv, computeAuditAccounting(inv));

  try {
    const result = await runInvestigationTriageAndSynthesis({
      investigation: inv,
      config: cfg,
      onProgress: (msg, progressPct) => {
        triageStatusLabel.textContent = msg;
        if (typeof progressPct === 'number') {
          triageProgressBar.style.width = `${Math.max(4, Math.min(100, progressPct))}%`;
        }
      },
      onBatchComplete: async (partialInv) => {
        await persistActiveInvestigation(partialInv);
      }
    });
    triageProgressBar.style.width = '100%';
    await persistActiveInvestigation(result.investigation);
    showActionStatus(
      `Complete: ${result.accounting.substantiveEvidenceCount} Substantive findings, ${result.accounting.automatedNoiseCount + result.accounting.boilerplateNoiseCount} Noise filtered.`,
      'ok'
    );
    setActiveWizardStep(4);
  } catch (err) {
    showActionStatus(err instanceof Error ? err.message : String(err), 'err');
  } finally {
    clearInterval(timerId);
    isTriaging = false;
    runTriageBtn.disabled = false;
    updateWizardSummaries(activeInvestigation, computeAuditAccounting(activeInvestigation));
  }
}

async function persistAndReturnActive(): Promise<Investigation> {
  const updated = readBriefIntoActiveInvestigation();
  await persistActiveInvestigation(updated);
  return updated;
}

async function copyPromptBundleToClipboard(): Promise<void> {
  const inv = await persistAndReturnActive();
  const accounting = computeAuditAccounting(inv);
  const bundle = buildPromptHandoffBundle(inv, accounting);
  await navigator.clipboard.writeText(bundle.promptText);
  showActionStatus(
    `Copied prompt (${bundle.stats.candidateCount} threads, ~${bundle.stats.approxTokens} tokens). Paste your AI response below.`,
    'ok'
  );
}

async function handleImportMarkdown(): Promise<void> {
  const md = importMarkdownInput.value.trim();
  if (!md) {
    showActionStatus('Paste the AI Markdown response above before building reports.', 'warn');
    return;
  }

  const inv = await persistAndReturnActive();
  const accounting = computeAuditAccounting(inv);
  const draft = parseImportedMarkdownReport(md, inv);
  const report = buildCompleteReportBundle(inv, accounting, draft);

  const nextInv: Investigation = {
    ...inv,
    updatedAt: new Date().toISOString(),
    report
  };
  await persistActiveInvestigation(nextInv);
  showActionStatus('Reports built from pasted AI response.', 'ok');
  setActiveWizardStep(4);
}

function attachListeners(): void {
  for (const tab of modeTabs) {
    tab.addEventListener('click', () => {
      const mode = tab.dataset.mode;
      for (const t of modeTabs) {
        t.classList.toggle('is-active', t === tab);
      }
      investigateView.classList.toggle('hidden', mode !== 'investigate');
      currentThreadView.classList.toggle('hidden', mode !== 'current-thread');
    });
  }

  for (const step of [1, 2, 3, 4] as WizardStep[]) {
    wizTriggers[step].addEventListener('click', () => {
      setActiveWizardStep(step);
    });
  }

  for (const navBtn of Array.from(document.querySelectorAll<HTMLButtonElement>('[data-goto-step]'))) {
    navBtn.addEventListener('click', async () => {
      const target = Number(navBtn.dataset.gotoStep) as WizardStep;
      if (target >= 1 && target <= 4) {
        if (activeWizardStep === 1) {
          await persistAndReturnActive();
        }
        setActiveWizardStep(target);
      }
    });
  }

  owaStatusPill.addEventListener('click', () => {
    void refreshOwaStatus();
  });

  openOwaBtn.addEventListener('click', () => {
    void chrome.runtime.sendMessage({ type: 'OPEN_OWA_TAB' });
  });

  openDashboardBtn.addEventListener('click', () => {
    void chrome.runtime.sendMessage({
      type: 'OPEN_DASHBOARD',
      investigationId: activeInvestigation.id
    });
  });

  newInvestigationBtn.addEventListener('click', async () => {
    const fresh = createEmptyInvestigation({
      title: `Investigation ${investigations.length + 1}`
    });
    await persistActiveInvestigation(fresh);
    syncFormFromInvestigation(fresh);
    showActionStatus('');
    triageProgressWrap.classList.add('hidden');
    setActiveWizardStep(1);
  });

  investigationSelect.addEventListener('change', async () => {
    const targetId = investigationSelect.value;
    const loaded = await getInvestigation(targetId);
    if (loaded) {
      activeInvestigation = loaded;
      await setActiveInvestigationId(loaded.id);
      syncFormFromInvestigation(loaded);
      showActionStatus('');
      triageProgressWrap.classList.add('hidden');
      setActiveWizardStep(determineRecommendedWizardStep(loaded));
    }
  });

  saveBriefBtn.addEventListener('click', async () => {
    const updated = readBriefIntoActiveInvestigation();
    await persistActiveInvestigation(updated);
    saveBriefBtn.textContent = 'Saved';
    setTimeout(() => {
      saveBriefBtn.textContent = 'Save Brief';
    }, 1200);
  });

  for (const input of [
    invTitleInput,
    goalInput,
    keywordsInput,
    maxRowsInput,
    fromMeCheckbox,
    participantsInput,
    participantModeSelect
  ]) {
    input.addEventListener('change', () => {
      void persistAndReturnActive();
    });
  }

  startSweepBtn.addEventListener('click', () => {
    void handleStartSweep();
  });

  pauseSweepBtn.addEventListener('click', async () => {
    if (isPaused) {
      await chrome.runtime.sendMessage({ type: 'RESUME_OWA_SWEEP' });
      updateSweepControls(true, false);
      sweepStatusText.textContent = 'Resuming sweep...';
    } else {
      await chrome.runtime.sendMessage({ type: 'PAUSE_OWA_SWEEP' });
      updateSweepControls(true, true);
      sweepStatusText.textContent = 'Sweep paused.';
    }
  });

  stopSweepBtn.addEventListener('click', async () => {
    await chrome.runtime.sendMessage({ type: 'STOP_OWA_SWEEP' });
    sweepStatusText.textContent = 'Stopping sweep and saving captured threads...';
  });

  sideJsonFileInput.addEventListener('change', () => {
    void handleInlineJsonImport(sideJsonFileInput.files);
  });

  copyPromptBtn.addEventListener('click', () => {
    void copyPromptBundleToClipboard();
  });

  for (const field of [
    llmModeSelect,
    bridgeUrlInput,
    vendorSelect,
    apiKeyInput,
    apiEndpointInput,
    triageModelInput,
    synthesisModelInput
  ]) {
    field.addEventListener('change', async () => {
      const next = await readAndSaveLlmConfig();
      if (field === llmModeSelect && next.mode === 'local_cli') {
        void handleCheckBridge();
      }
      if (field === vendorSelect) {
        const cached = discoveredModelsByVendor[next.vendor];
        apiKeyStatusText.textContent = cached?.length
          ? `${cached.length} models cached for ${next.vendor}.`
          : 'Paste key, then load valid models.';
      }
    });
  }

  testApiKeyBtn.addEventListener('click', () => {
    void handleTestApiKey();
  });

  checkBridgeBtn.addEventListener('click', () => {
    void handleCheckBridge();
  });

  runTriageBtn.addEventListener('click', () => {
    void handleRunTriage();
  });

  importMarkdownBtn.addEventListener('click', () => {
    void handleImportMarkdown();
  });

  viewBriefingDocBtn.addEventListener('click', () => {
    const accounting = computeAuditAccounting(activeInvestigation);
    const html = renderExecutiveBriefingHtml(
      activeInvestigation,
      accounting,
      activeInvestigation.report ?? undefined
    );
    openHtmlDocumentInNewTab(html);
  });

  viewDossierDocBtn.addEventListener('click', () => {
    const accounting = computeAuditAccounting(activeInvestigation);
    const html = renderTechnicalDossierHtml(
      activeInvestigation,
      accounting,
      activeInvestigation.report ?? undefined
    );
    openHtmlDocumentInNewTab(html);
  });

  viewReportBtn.addEventListener('click', () => {
    void chrome.runtime.sendMessage({
      type: 'OPEN_DASHBOARD',
      investigationId: activeInvestigation.id
    });
  });

  sideExportBriefingHtmlBtn.addEventListener('click', () => {
    const accounting = computeAuditAccounting(activeInvestigation);
    const slug = slugFileName(activeInvestigation.title);
    const html = renderExecutiveBriefingHtml(
      activeInvestigation,
      accounting,
      activeInvestigation.report ?? undefined
    );
    downloadTextFile(`${slug}-executive-briefing.html`, html, 'text/html;charset=utf-8');
  });

  sideExportDossierHtmlBtn.addEventListener('click', () => {
    const accounting = computeAuditAccounting(activeInvestigation);
    const slug = slugFileName(activeInvestigation.title);
    const html = renderTechnicalDossierHtml(
      activeInvestigation,
      accounting,
      activeInvestigation.report ?? undefined
    );
    downloadTextFile(`${slug}-technical-dossier.html`, html, 'text/html;charset=utf-8');
  });

  sideExportDossierMdBtn.addEventListener('click', () => {
    const accounting = computeAuditAccounting(activeInvestigation);
    const slug = slugFileName(activeInvestigation.title);
    const md = renderTechnicalDossierMarkdown(
      activeInvestigation,
      accounting,
      activeInvestigation.report ?? undefined
    );
    downloadTextFile(`${slug}-technical-dossier.md`, md, 'text/markdown;charset=utf-8');
  });

  sideExportJsonBtn.addEventListener('click', () => {
    const slug = slugFileName(activeInvestigation.title);
    downloadTextFile(
      `${slug}-investigation.json`,
      JSON.stringify(activeInvestigation, null, 2),
      'application/json;charset=utf-8'
    );
  });

  chrome.runtime.onMessage.addListener((msg: RuntimeEvent) => {
    if (!msg || typeof msg !== 'object') return;

    if (msg.type === 'SWEEP_PROGRESS') {
      updateSweepControls(true, Boolean(msg.paused));
      const kwIdx = Math.max(1, msg.keywordIndex || 1);
      const totalKw = Math.max(1, msg.totalKeywords || 1);
      const rows = msg.rowsInKeyword || 0;
      const maxRows = Math.max(1, msg.maxRowsPerKeyword || 100);
      const pct = Math.min(
        98,
        Math.round((((kwIdx - 1) + Math.min(1, rows / maxRows)) / totalKw) * 100)
      );
      sweepProgressBar.style.width = `${Math.max(5, pct)}%`;
      const actionVerb = msg.phase === 'delta_skip' ? 'Delta match' : 'Reading';
      sweepStatusText.textContent = `${actionVerb} (${kwIdx}/${totalKw} "${msg.currentKeyword || ''}"): ${rows}/${maxRows} rows | ${msg.threadsCaptured || 0} unique | ${msg.apiPayloads || 0} API`;
      return;
    }

    if (msg.type === 'SWEEP_COMPLETE') {
      updateSweepControls(false, false);
      sweepProgressBar.style.width = '100%';
      const rawThreads = msg.rawThreads || [];
      const current = readBriefIntoActiveInvestigation();
      const merged = preParseAndMergeSweep(current, rawThreads, {
        keywordsSearched: msg.keywordsSearched || current.brief.keywords
      });
      void persistActiveInvestigation(merged.investigation).then(() => {
        sweepStatusText.textContent = `${msg.stopped ? 'Sweep stopped' : 'Sweep complete'}: merged ${rawThreads.length} raw hits (${merged.accounting.totalUniqueThreads} unique total).`;
        setActiveWizardStep(3);
      });
      return;
    }

    if (msg.type === 'SWEEP_ERROR') {
      updateSweepControls(false, false);
      sweepProgressBar.style.width = '0%';
      sweepStatusText.textContent = msg.error || 'Sweep failed.';
    }
  });

  chrome.tabs.onActivated.addListener(() => {
    void refreshOwaStatus();
  });
  chrome.tabs.onUpdated.addListener((_tabId, changeInfo) => {
    if (changeInfo.status === 'complete') {
      void refreshOwaStatus();
    }
  });
}

async function init(): Promise<void> {
  attachListeners();

  const storedConfig = await getLlmConfig();
  syncLlmConfigToForm(storedConfig);

  investigations = await listInvestigations();
  const activeId = await getActiveInvestigationId();

  if (investigations.length === 0) {
    activeInvestigation = createEmptyInvestigation({
      title: 'Investigation 1'
    });
    await saveInvestigation(activeInvestigation);
    await setActiveInvestigationId(activeInvestigation.id);
    investigations = [activeInvestigation];
  } else {
    const matched = activeId ? investigations.find((i) => i.id === activeId) : undefined;
    activeInvestigation = matched ?? investigations[0];
    await setActiveInvestigationId(activeInvestigation.id);
  }

  renderInvestigationSelector();
  syncFormFromInvestigation(activeInvestigation);
  setActiveWizardStep(determineRecommendedWizardStep(activeInvestigation), false);
  await refreshOwaStatus();
}

void init();
