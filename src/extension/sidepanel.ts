import { parseParticipantsInput } from '../domain/attribution.js';
import {
  checkLocalBridgeHealth,
  runInvestigationTriageAndSynthesis
} from '../domain/llm-providers.js';
import { computeAuditAccounting, preParseAndMergeSweep } from '../domain/pre-parser.js';
import { buildPromptHandoffBundle, parseImportedMarkdownReport } from '../domain/prompts.js';
import {
  buildCompleteReportBundle,
  renderExecutiveBriefingHtml,
  renderTechnicalDossierHtml,
  renderTechnicalDossierMarkdown
} from '../domain/reports.js';
import type {
  DirectApiVendor,
  Investigation,
  LlmExecutionConfig,
  LlmExecutionMode,
  Participant,
  RawSweepThreadInput
} from '../domain/types.js';
import { DEFAULT_LLM_CONFIG, createEmptyInvestigation } from '../domain/types.js';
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

const invTitleInput = el<HTMLInputElement>('invTitleInput');
const goalInput = el<HTMLTextAreaElement>('goalInput');
const keywordsInput = el<HTMLTextAreaElement>('keywordsInput');
const maxRowsInput = el<HTMLInputElement>('maxRowsInput');
const fromMeCheckbox = el<HTMLInputElement>('fromMeCheckbox');
const participantsInput = el<HTMLTextAreaElement>('participantsInput');
const participantModeSelect = el<HTMLSelectElement>('participantModeSelect');
const saveBriefBtn = el<HTMLButtonElement>('saveBriefBtn');

const sweepPhaseBadge = el<HTMLSpanElement>('sweepPhaseBadge');
const startSweepBtn = el<HTMLButtonElement>('startSweepBtn');
const pauseSweepBtn = el<HTMLButtonElement>('pauseSweepBtn');
const stopSweepBtn = el<HTMLButtonElement>('stopSweepBtn');
const sweepProgressBar = el<HTMLDivElement>('sweepProgressBar');
const sweepStatusText = el<HTMLDivElement>('sweepStatusText');
const accountingSummaryText = el<HTMLSpanElement>('accountingSummaryText');
const accountingBalancedPill = el<HTMLSpanElement>('accountingBalancedPill');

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
const apiEndpointInput = el<HTMLInputElement>('apiEndpointInput');
const triageModelInput = el<HTMLInputElement>('triageModelInput');
const synthesisModelInput = el<HTMLInputElement>('synthesisModelInput');

const runTriageBtn = el<HTMLButtonElement>('runTriageBtn');
const importMarkdownInput = el<HTMLTextAreaElement>('importMarkdownInput');
const importMarkdownBtn = el<HTMLButtonElement>('importMarkdownBtn');
const actionStatusText = el<HTMLDivElement>('actionStatusText');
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
let isSweeping = false;
let isPaused = false;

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
  accountingSummaryText.textContent = `Raw ${accounting.rawCaptureCount} -> Unique ${accounting.totalUniqueThreads} = ${accounting.substantiveEvidenceCount} Substantive + ${excluded} Excluded`;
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
  viewReportBtn.textContent = 'Open Interactive Workspace Dashboard ↗';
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

function syncLlmConfigToForm(cfg: LlmExecutionConfig): void {
  llmConfig = { ...DEFAULT_LLM_CONFIG, ...cfg };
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

  runTriageBtn.textContent =
    llmConfig.mode === 'prompt_handoff'
      ? 'Copy Prompt Bundle (Handoff Mode)'
      : 'Run Triage & Report';
}

async function readAndSaveLlmConfig(): Promise<LlmExecutionConfig> {
  const next: LlmExecutionConfig = {
    mode: llmModeSelect.value as LlmExecutionMode,
    bridgeUrl: bridgeUrlInput.value.trim() || DEFAULT_LLM_CONFIG.bridgeUrl,
    triageModel: triageModelInput.value.trim() || DEFAULT_LLM_CONFIG.triageModel,
    synthesisModel: synthesisModelInput.value.trim() || DEFAULT_LLM_CONFIG.synthesisModel,
    vendor: vendorSelect.value as DirectApiVendor,
    apiKey: apiKeyInput.value.trim(),
    ...(apiEndpointInput.value.trim() ? { apiEndpoint: apiEndpointInput.value.trim() } : {})
  };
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
    bridgeStatusText.textContent = `Bridge offline: ${health.error || 'Run npm run bridge'}`;
  }
}

async function handleStartSweep(): Promise<void> {
  const updated = readBriefIntoActiveInvestigation();
  if (updated.brief.keywords.length === 0) {
    showActionStatus('Add at least one keyword before starting a sweep.', 'warn');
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
    showActionStatus(sweepStatusText.textContent, 'err');
    return;
  }

  updateSweepControls(true, false);
}

async function handleRunTriage(): Promise<void> {
  const cfg = await readAndSaveLlmConfig();
  const inv = await persistAndReturnActive();

  if (cfg.mode === 'prompt_handoff') {
    await copyPromptBundleToClipboard();
    showActionStatus(
      'Prompt Handoff bundle copied. Paste it into your AI chat, then import the Markdown response below.',
      'ok'
    );
    return;
  }

  if (Object.keys(inv.threads).length === 0) {
    showActionStatus('Capture or import threads before running Triage & Report.', 'warn');
    return;
  }

  runTriageBtn.disabled = true;
  showActionStatus('Starting Stage 1 Triage & Stage 2 Synthesis...', 'neutral');
  try {
    const result = await runInvestigationTriageAndSynthesis({
      investigation: inv,
      config: cfg,
      onProgress: (msg) => {
        showActionStatus(msg, 'neutral');
      }
    });
    await persistActiveInvestigation(result.investigation);
    showActionStatus(
      `Report complete: ${result.accounting.substantiveEvidenceCount} Substantive Evidence, ${result.accounting.automatedNoiseCount + result.accounting.boilerplateNoiseCount} Excluded.`,
      'ok'
    );
    void chrome.runtime.sendMessage({
      type: 'OPEN_DASHBOARD',
      investigationId: result.investigation.id
    });
  } catch (err) {
    showActionStatus(err instanceof Error ? err.message : String(err), 'err');
  } finally {
    runTriageBtn.disabled = false;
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
    `Copied Prompt Handoff bundle (${bundle.stats.candidateCount} threads, ~${bundle.stats.approxTokens} tokens).`,
    'ok'
  );
}

async function handleImportMarkdown(): Promise<void> {
  const md = importMarkdownInput.value.trim();
  if (!md) {
    showActionStatus('Paste AI Markdown into the importer box first.', 'warn');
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
  showActionStatus('Imported AI Markdown and rendered Executive Briefing & Technical Dossier.', 'ok');
  void chrome.runtime.sendMessage({
    type: 'OPEN_DASHBOARD',
    investigationId: nextInv.id
  });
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
    showActionStatus('Created new Investigation workspace.', 'ok');
  });

  investigationSelect.addEventListener('change', async () => {
    const targetId = investigationSelect.value;
    const loaded = await getInvestigation(targetId);
    if (loaded) {
      activeInvestigation = loaded;
      await setActiveInvestigationId(loaded.id);
      syncFormFromInvestigation(loaded);
    }
  });

  saveBriefBtn.addEventListener('click', async () => {
    const updated = readBriefIntoActiveInvestigation();
    await persistActiveInvestigation(updated);
    showActionStatus('Investigation Brief saved.', 'ok');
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
    field.addEventListener('change', () => {
      void readAndSaveLlmConfig();
    });
  }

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
    showActionStatus(`Downloaded ${slug}-executive-briefing.html`, 'ok');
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
    showActionStatus(`Downloaded ${slug}-technical-dossier.html`, 'ok');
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
    showActionStatus(`Downloaded ${slug}-technical-dossier.md`, 'ok');
  });

  sideExportJsonBtn.addEventListener('click', () => {
    const slug = slugFileName(activeInvestigation.title);
    downloadTextFile(
      `${slug}-investigation.json`,
      JSON.stringify(activeInvestigation, null, 2),
      'application/json;charset=utf-8'
    );
    showActionStatus(`Downloaded ${slug}-investigation.json`, 'ok');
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
        showActionStatus(sweepStatusText.textContent, 'ok');
      });
      return;
    }

    if (msg.type === 'SWEEP_ERROR') {
      updateSweepControls(false, false);
      sweepProgressBar.style.width = '0%';
      const errText = msg.error || 'Sweep failed.';
      sweepStatusText.textContent = errText;
      showActionStatus(errText, 'err');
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
  await refreshOwaStatus();
}

void init();
