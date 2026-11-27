import {
  checkLocalBridgeHealth,
  fetchAvailableProviderModels,
  runInvestigationTriageAndSynthesis
} from '../domain/llm-providers.js';
import { generateStandaloneConsoleScript } from '../domain/console-script.js';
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
  AttributionThreadRef,
  DirectApiVendor,
  ExclusionEntry,
  Investigation,
  LlmExecutionConfig,
  LlmExecutionMode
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
  deleteInvestigation,
  getActiveInvestigationId,
  getInvestigation,
  getLlmConfig,
  listInvestigations,
  saveInvestigation,
  saveLlmConfig,
  setActiveInvestigationId
} from './storage-idb.js';

type DashboardTab =
  | 'executive-briefing'
  | 'technical-dossier'
  | 'attribution-matrix'
  | 'exclusion-log'
  | 'prompt-import';

function el<T extends HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`Missing dashboard DOM element #${id}`);
  return node as T;
}

function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

const invSelect = el<HTMLSelectElement>('invSelect');
const newInvBtn = el<HTMLButtonElement>('newInvBtn');
const deleteInvBtn = el<HTMLButtonElement>('deleteInvBtn');
const tabButtons = Array.from(document.querySelectorAll<HTMLButtonElement>('.tab-btn'));

const runTriageBtn = el<HTMLButtonElement>('runTriageBtn');
const openBriefingTabBtn = el<HTMLButtonElement>('openBriefingTabBtn');
const openDossierTabBtn = el<HTMLButtonElement>('openDossierTabBtn');
const exportHtmlBtn = el<HTMLButtonElement>('exportHtmlBtn');
const exportMdBtn = el<HTMLButtonElement>('exportMdBtn');
const exportJsonBtn = el<HTMLButtonElement>('exportJsonBtn');
const printPdfBtn = el<HTMLButtonElement>('printPdfBtn');

const reportTitle = el<HTMLHeadingElement>('reportTitle');
const reportGoal = el<HTMLParagraphElement>('reportGoal');
const reportGeneratedAt = el<HTMLSpanElement>('reportGeneratedAt');
const reportKeywordsMeta = el<HTMLSpanElement>('reportKeywordsMeta');
const statusBanner = el<HTMLDivElement>('statusBanner');

const kpiRawCaptures = el<HTMLSpanElement>('kpiRawCaptures');
const kpiSweepsSub = el<HTMLSpanElement>('kpiSweepsSub');
const kpiUniqueThreads = el<HTMLSpanElement>('kpiUniqueThreads');
const kpiListRowSub = el<HTMLSpanElement>('kpiListRowSub');
const kpiSubstantive = el<HTMLSpanElement>('kpiSubstantive');
const kpiSubstantiveSub = el<HTMLSpanElement>('kpiSubstantiveSub');
const kpiExcluded = el<HTMLSpanElement>('kpiExcluded');
const kpiExcludedSub = el<HTMLSpanElement>('kpiExcludedSub');
const accountingEquationText = el<HTMLSpanElement>('accountingEquationText');
const accountingBalanceBadge = el<HTMLSpanElement>('accountingBalanceBadge');

const stageRoot = el<HTMLElement>('stage-root');

let investigations: Investigation[] = [];
let activeInvestigation: Investigation = createEmptyInvestigation({ title: 'Investigation 1' });
let llmConfig: LlmExecutionConfig = { ...DEFAULT_LLM_CONFIG };
const discoveredModelsByVendor: Partial<Record<DirectApiVendor, string[]>> = {};
let activeTab: DashboardTab = 'executive-briefing';

let attributionQuery = '';
let attributionChannelFilter: 'all' | 'from' | 'to' | 'cc' | 'body' = 'all';
let exclusionQuery = '';
let exclusionCategoryFilter: 'ALL' | 'AUTOMATED_NOISE' | 'BOILERPLATE_NOISE' = 'ALL';
let exclusionSourceFilter: 'ALL' | 'api' | 'reading_pane' | 'list_row_only' = 'ALL';
let markdownImportDraft = '';

function setStatus(message: string, tone: 'ok' | 'warn' | 'err' | 'neutral' = 'neutral'): void {
  if (!message) {
    statusBanner.className = 'status-banner hidden no-print';
    statusBanner.textContent = '';
    return;
  }
  statusBanner.textContent = message;
  statusBanner.className = 'status-banner no-print';
  if (tone === 'ok') statusBanner.classList.add('is-ok');
  else if (tone === 'warn') statusBanner.classList.add('is-warn');
  else if (tone === 'err') statusBanner.classList.add('is-err');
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

let activePreviewFrame: HTMLIFrameElement | null = null;

function openHtmlDocumentInNewTab(htmlContent: string): void {
  const blob = new Blob([htmlContent], { type: 'text/html;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  chrome.tabs.create({ url }, () => {
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  });
}

function syncIframeHeight(frame: HTMLIFrameElement): void {
  try {
    const doc = frame.contentDocument;
    if (!doc) return;
    const toolbar = doc.querySelector<HTMLElement>('.doc-toolbar');
    if (toolbar) toolbar.style.display = 'none';
    const height = Math.max(760, doc.documentElement.scrollHeight + 28);
    frame.style.height = `${height}px`;
  } catch {
    // Keep minimum height if frame content is unavailable
  }
}

function renderA4DocumentPreview(params: {
  inv: Investigation;
  docLabel: string;
  fileSuffix: string;
  htmlContent: string;
}): void {
  const { inv, docLabel, fileSuffix, htmlContent } = params;
  if (!inv.report) {
    const draftNotice = h('div', 'status-banner no-print');
    draftNotice.textContent =
      'Showing deterministic Stage 0 draft document. Run Triage or import AI Markdown for full Stage 1-2 narrative.';
    stageRoot.appendChild(draftNotice);
  }

  const wrap = h('section', 'a4-document-preview');
  const bar = h('div', 'a4-preview-bar no-print');
  bar.appendChild(h('strong', undefined, docLabel));

  const controls = h('div', 'row');
  const openTabBtn = h('button', 'btn btn-sm btn-primary', 'Open in Standalone Tab ↗');
  openTabBtn.type = 'button';
  openTabBtn.addEventListener('click', () => openHtmlDocumentInNewTab(htmlContent));

  const dlBtn = h('button', 'btn btn-sm btn-secondary', `Save ${fileSuffix}`);
  dlBtn.type = 'button';
  dlBtn.addEventListener('click', () => {
    const file = `${slugFileName(inv.title)}-${fileSuffix}`;
    downloadTextFile(file, htmlContent, 'text/html;charset=utf-8');
    setStatus(`Saved ${file}`, 'ok');
  });

  controls.appendChild(openTabBtn);
  controls.appendChild(dlBtn);
  bar.appendChild(controls);
  wrap.appendChild(bar);

  const frame = document.createElement('iframe');
  frame.className = 'a4-preview-frame';
  frame.title = docLabel;
  frame.srcdoc = htmlContent;
  frame.addEventListener('load', () => {
    syncIframeHeight(frame);
    const doc = frame.contentDocument;
    if (doc) {
      doc.addEventListener('toggle', () => syncIframeHeight(frame), true);
    }
  });
  activePreviewFrame = frame;
  wrap.appendChild(frame);
  stageRoot.appendChild(wrap);
}

function formatDateRange(earliest: string, latest: string): string {
  if (earliest && latest) {
    return earliest === latest ? earliest : `${earliest} to ${latest}`;
  }
  return latest || earliest || 'Undated';
}

function renderInvestigationSelector(): void {
  invSelect.replaceChildren();
  for (const inv of investigations) {
    const count = Object.keys(inv.threads).length;
    const opt = h('option', undefined, `${inv.title} (${count})`);
    opt.value = inv.id;
    if (inv.id === activeInvestigation.id) opt.selected = true;
    invSelect.appendChild(opt);
  }
  deleteInvBtn.disabled = investigations.length <= 1;
}

function renderHeaderAndKpis(inv: Investigation, accounting: AuditAccounting): void {
  reportTitle.textContent = inv.report?.title || inv.title || 'Untitled Investigation';
  reportGoal.textContent = `Goal: ${inv.brief.goal || 'General email evidence investigation'}`;
  reportGeneratedAt.textContent = `Updated: ${(inv.report?.generatedAt || inv.updatedAt).slice(0, 19).replace('T', ' ')}`;
  reportKeywordsMeta.textContent = `Keywords: ${inv.brief.keywords.join(', ') || 'None'}`;

  kpiRawCaptures.textContent = String(accounting.rawCaptureCount);
  kpiSweepsSub.textContent = `${inv.sweeps.length} sweep(s) recorded`;

  kpiUniqueThreads.textContent = String(accounting.totalUniqueThreads);
  kpiListRowSub.textContent = `${accounting.listRowOnlyCount} list-row-only (PaneLen 0)`;

  kpiSubstantive.textContent = String(accounting.substantiveEvidenceCount);
  kpiSubstantiveSub.textContent = `${accounting.directEvidenceCount} Direct + ${accounting.relevantContextCount} Context`;

  const excludedTotal = accounting.automatedNoiseCount + accounting.boilerplateNoiseCount;
  kpiExcluded.textContent = String(excludedTotal);
  kpiExcludedSub.textContent = `${accounting.automatedNoiseCount} Automated + ${accounting.boilerplateNoiseCount} Boilerplate`;

  accountingEquationText.textContent =
    `Accounting: ${accounting.rawCaptureCount} Raw -> ${accounting.totalUniqueThreads} Unique = ` +
    `${accounting.substantiveEvidenceCount} Substantive + ${accounting.automatedNoiseCount} Automated Noise + ` +
    `${accounting.boilerplateNoiseCount} Boilerplate Noise + ${accounting.unclassifiedCount} Unclassified`;

  accountingBalanceBadge.textContent = accounting.isBalanced ? '100% Balanced' : 'Check Balance';
  accountingBalanceBadge.className = `badge ${accounting.isBalanced ? 'badge-ok' : 'badge-warn'}`;
}

function buildTable(headers: string[], rows: HTMLElement[][], emptyColspan?: number, emptyMsg?: string): HTMLElement {
  const wrap = h('div', 'table-wrap');
  const table = h('table');
  const thead = h('thead');
  const headRow = h('tr');
  for (const label of headers) {
    headRow.appendChild(h('th', undefined, label));
  }
  thead.appendChild(headRow);
  table.appendChild(thead);

  const tbody = h('tbody');
  if (rows.length === 0) {
    const tr = h('tr');
    const td = h('td', 'muted', emptyMsg || 'No records to display.');
    td.colSpan = emptyColspan ?? headers.length;
    tr.appendChild(td);
    tbody.appendChild(tr);
  } else {
    for (const cells of rows) {
      const tr = h('tr');
      for (const cell of cells) {
        tr.appendChild(cell);
      }
      tbody.appendChild(tr);
    }
  }
  table.appendChild(tbody);
  wrap.appendChild(table);
  return wrap;
}

function buildAttributionTable(
  inv: Investigation,
  query: string,
  channelFilter: 'all' | 'from' | 'to' | 'cc' | 'body'
): HTMLElement {
  const needle = query.trim().toLowerCase();
  const rows: HTMLElement[][] = [];

  const formatRefsCell = (refs: AttributionThreadRef[], active: boolean): HTMLTableCellElement => {
    const td = h('td');
    const filtered = refs.filter((r) => {
      if (!needle) return true;
      return (
        r.key.toLowerCase().includes(needle) ||
        r.subject.toLowerCase().includes(needle) ||
        r.date.toLowerCase().includes(needle)
      );
    });
    const list = needle && filtered.length > 0 ? filtered : refs;

    if (!active || list.length === 0) {
      td.appendChild(h('span', 'muted', 'None'));
      return td;
    }

    for (let i = 0; i < list.length; i++) {
      const ref = list[i];
      const item = h('div');
      if (i > 0) item.style.marginTop = '4px';
      const code = h('span', 'mono-code', ref.key);
      item.appendChild(code);
      item.appendChild(document.createTextNode(` (${ref.date || 'n/a'})`));
      if (ref.subject) {
        item.appendChild(h('span', 'sub-line', ref.subject));
      }
      td.appendChild(item);
    }
    return td;
  };

  for (const row of inv.attributionMatrix) {
    const matchesChannel =
      channelFilter === 'all' ||
      (channelFilter === 'from' && row.fromThreads.length > 0) ||
      (channelFilter === 'to' && row.toThreads.length > 0) ||
      (channelFilter === 'cc' && row.ccThreads.length > 0) ||
      (channelFilter === 'body' && row.bodyMentionThreads.length > 0);
    if (!matchesChannel) continue;

    if (needle) {
      const participantBlob = [
        row.participant.name,
        row.participant.email || '',
        row.participant.roleLabel,
        row.summaryProblemsAndImprovements
      ]
        .join(' ')
        .toLowerCase();
      const refBlob = [
        ...row.fromThreads,
        ...row.toThreads,
        ...row.ccThreads,
        ...row.bodyMentionThreads
      ]
        .map((r) => `${r.key} ${r.subject} ${r.date}`)
        .join(' ')
        .toLowerCase();
      if (!participantBlob.includes(needle) && !refBlob.includes(needle)) continue;
    }

    const whoCell = h('td');
    whoCell.appendChild(h('strong', undefined, row.participant.name));
    const roleSub = `${row.participant.roleLabel}${row.participant.email ? ` · ${row.participant.email}` : ''}`;
    whoCell.appendChild(h('span', 'sub-line', roleSub));

    const summaryCell = h('td');
    summaryCell.appendChild(h('strong', 'mono', String(row.totalUniqueThreads)));
    summaryCell.appendChild(h('span', 'sub-line', row.summaryProblemsAndImprovements));

    rows.push([
      whoCell,
      formatRefsCell(row.fromThreads, channelFilter === 'all' || channelFilter === 'from'),
      formatRefsCell(row.toThreads, channelFilter === 'all' || channelFilter === 'to'),
      formatRefsCell(row.ccThreads, channelFilter === 'all' || channelFilter === 'cc'),
      formatRefsCell(row.bodyMentionThreads, channelFilter === 'all' || channelFilter === 'body'),
      summaryCell
    ]);
  }

  return buildTable(
    ['Participant & Role', 'From:', 'To:', 'Cc:', 'Body Mentions', 'Total & Summary'],
    rows,
    6,
    inv.attributionMatrix.length === 0
      ? 'No tracked Participants configured in Investigation Brief.'
      : 'No Attribution Matrix rows match the active filter.'
  );
}

function renderExecutiveBriefingTab(inv: Investigation, accounting: AuditAccounting): void {
  const html = renderExecutiveBriefingHtml(inv, accounting, inv.report ?? undefined);
  renderA4DocumentPreview({
    inv,
    docLabel: 'Executive Briefing (Easy-Read Non-Technical Summary)',
    fileSuffix: 'executive-briefing.html',
    htmlContent: html
  });
}

function buildExclusionTable(entries: ExclusionEntry[]): HTMLElement {
  const rows = entries.map((e) => {
    const subjTd = h('td');
    subjTd.appendChild(h('strong', undefined, e.subject || '(No Subject)'));
    const sub = h('span', 'sub-line');
    sub.appendChild(h('span', 'mono-code', e.key));
    if (e.matchedKeywords.length) {
      sub.appendChild(document.createTextNode(` · kw: ${e.matchedKeywords.join(', ')}`));
    }
    subjTd.appendChild(sub);

    const dateTd = h('td', 'mono', formatDateRange(e.earliestDate, e.latestDate));

    const srcTd = h('td');
    const srcBadge = h(
      'span',
      `badge ${e.captureSource === 'list_row_only' ? 'badge-warn' : 'badge-cyan'}`,
      e.captureSource
    );
    srcTd.appendChild(srcBadge);

    const catTd = h('td');
    const catBadge = h(
      'span',
      `badge ${e.category === 'AUTOMATED_NOISE' ? 'badge-purple' : 'badge-err'}`,
      e.category
    );
    catTd.appendChild(catBadge);

    const reasonTd = h('td', undefined, e.reason);
    return [subjTd, dateTd, srcTd, catTd, reasonTd];
  });

  return buildTable(
    ['Thread Key & Subject', 'Date Range', 'Capture Source', 'Category', 'Exclusion Reason'],
    rows,
    5,
    'No excluded threads match the current filter.'
  );
}

function renderTechnicalDossierTab(inv: Investigation, accounting: AuditAccounting): void {
  const html = renderTechnicalDossierHtml(inv, accounting, inv.report ?? undefined);
  renderA4DocumentPreview({
    inv,
    docLabel: 'Technical Dossier (Forensic & Engineering Audit)',
    fileSuffix: 'technical-dossier.html',
    htmlContent: html
  });
}

function renderAttributionMatrixTab(inv: Investigation): void {
  const panel = h('section', 'panel');
  const head = h('div', 'panel-header');
  head.appendChild(h('h2', 'panel-title', 'Participant Attribution Matrix'));
  head.appendChild(
    h(
      'span',
      'badge badge-purple',
      `Mode: ${inv.brief.participantMode === 'strict_filter' ? 'Strict Filter' : 'Spotlight'}`
    )
  );
  panel.appendChild(head);

  const filterBar = h('div', 'filter-bar no-print');
  const searchInput = h('input') as HTMLInputElement;
  searchInput.type = 'text';
  searchInput.placeholder = 'Filter by participant name, email, role, subject, or thread key...';
  searchInput.value = attributionQuery;

  const channelSelect = h('select') as HTMLSelectElement;
  for (const [val, label] of [
    ['all', 'All Channels'],
    ['from', 'From: only'],
    ['to', 'To: only'],
    ['cc', 'Cc: only'],
    ['body', 'Body Mentions only']
  ]) {
    const opt = h('option', undefined, label);
    opt.value = val;
    if (val === attributionChannelFilter) opt.selected = true;
    channelSelect.appendChild(opt);
  }

  filterBar.appendChild(searchInput);
  filterBar.appendChild(channelSelect);
  panel.appendChild(filterBar);

  const tableHost = h('div');
  const repaintTable = () => {
    tableHost.replaceChildren(buildAttributionTable(inv, attributionQuery, attributionChannelFilter));
  };
  repaintTable();

  searchInput.addEventListener('input', () => {
    attributionQuery = searchInput.value;
    repaintTable();
  });
  channelSelect.addEventListener('change', () => {
    attributionChannelFilter = channelSelect.value as typeof attributionChannelFilter;
    repaintTable();
  });

  panel.appendChild(tableHost);
  stageRoot.appendChild(panel);
}

function renderExclusionLogTab(inv: Investigation): void {
  const panel = h('section', 'panel');
  const head = h('div', 'panel-header');
  head.appendChild(
    h('h2', 'panel-title', `Exclusion Log (${inv.exclusionLog.length} total)`)
  );
  head.appendChild(h('span', 'eyebrow', '100% Audit Ledger'));
  panel.appendChild(head);

  const filterBar = h('div', 'filter-bar no-print');
  const searchInput = h('input') as HTMLInputElement;
  searchInput.type = 'text';
  searchInput.placeholder = 'Search excluded subject, key, keyword, or exclusion reason...';
  searchInput.value = exclusionQuery;

  const catSelect = h('select') as HTMLSelectElement;
  for (const [val, label] of [
    ['ALL', 'All Categories'],
    ['AUTOMATED_NOISE', 'AUTOMATED_NOISE'],
    ['BOILERPLATE_NOISE', 'BOILERPLATE_NOISE']
  ]) {
    const opt = h('option', undefined, label);
    opt.value = val;
    if (val === exclusionCategoryFilter) opt.selected = true;
    catSelect.appendChild(opt);
  }

  const srcSelect = h('select') as HTMLSelectElement;
  for (const [val, label] of [
    ['ALL', 'All Capture Sources'],
    ['api', 'api'],
    ['reading_pane', 'reading_pane'],
    ['list_row_only', 'list_row_only (PaneLen 0)']
  ]) {
    const opt = h('option', undefined, label);
    opt.value = val;
    if (val === exclusionSourceFilter) opt.selected = true;
    srcSelect.appendChild(opt);
  }

  filterBar.appendChild(searchInput);
  filterBar.appendChild(catSelect);
  filterBar.appendChild(srcSelect);
  panel.appendChild(filterBar);

  const tableHost = h('div');
  const repaintTable = () => {
    const needle = exclusionQuery.trim().toLowerCase();
    const filtered = inv.exclusionLog.filter((e) => {
      if (exclusionCategoryFilter !== 'ALL' && e.category !== exclusionCategoryFilter) return false;
      if (exclusionSourceFilter !== 'ALL' && e.captureSource !== exclusionSourceFilter) return false;
      if (!needle) return true;
      const hay = [
        e.key,
        e.subject,
        e.reason,
        e.category,
        e.captureSource,
        ...e.matchedKeywords
      ]
        .join(' ')
        .toLowerCase();
      return hay.includes(needle);
    });
    tableHost.replaceChildren(buildExclusionTable(filtered));
  };
  repaintTable();

  searchInput.addEventListener('input', () => {
    exclusionQuery = searchInput.value;
    repaintTable();
  });
  catSelect.addEventListener('change', () => {
    exclusionCategoryFilter = catSelect.value as typeof exclusionCategoryFilter;
    repaintTable();
  });
  srcSelect.addEventListener('change', () => {
    exclusionSourceFilter = srcSelect.value as typeof exclusionSourceFilter;
    repaintTable();
  });

  panel.appendChild(tableHost);
  stageRoot.appendChild(panel);
}

async function importJsonText(jsonText: string, fileName: string): Promise<void> {
  const parsedJson = JSON.parse(jsonText) as unknown;
  const imported = parseImportedJsonPayload(parsedJson);

  if (imported.kind === 'gripe_investigation') {
    const incomingInv = imported.investigation;
    const activeHasData =
      Object.keys(activeInvestigation.threads).length > 0 ||
      Boolean(activeInvestigation.brief.goal.trim());

    if (!activeHasData) {
      // Load full snapshot cleanly and run deterministic attribution/exclusion accounting
      await saveInvestigation(incomingInv);
      await setActiveInvestigationId(incomingInv.id);
      activeInvestigation = incomingInv;
      investigations = await listInvestigations();
      renderAll();
      setStatus(
        `Loaded GRIPE snapshot "${incomingInv.title}" from ${fileName} (${Object.keys(incomingInv.threads).length} threads).`,
        'ok'
      );
      return;
    }

    const incomingThreads = Object.values(incomingInv.threads);
    const mergedBase: Investigation = {
      ...activeInvestigation,
      brief: {
        ...activeInvestigation.brief,
        keywords: Array.from(
          new Set([...activeInvestigation.brief.keywords, ...incomingInv.brief.keywords])
        ),
        participants:
          activeInvestigation.brief.participants.length > 0
            ? activeInvestigation.brief.participants
            : incomingInv.brief.participants
      },
      triageVerdicts: {
        ...incomingInv.triageVerdicts,
        ...activeInvestigation.triageVerdicts
      }
    };
    const merged = preParseAndMergeSweep(mergedBase, incomingThreads, {
      keywordsSearched: incomingInv.brief.keywords
    });
    await persistActiveInvestigation(merged.investigation);
    renderAll();
    setStatus(
      `Merged GRIPE snapshot "${fileName}": ${merged.accounting.totalUniqueThreads} unique threads (${merged.investigation.sweeps.at(-1)?.upgradedCount ?? 0} upgraded from list_row_only).`,
      'ok'
    );
    return;
  }

  // Legacy DevTools console-script export
  const mergedKeywords = Array.from(
    new Set([...activeInvestigation.brief.keywords, ...imported.keywordsSearched])
  );
  const baseInv: Investigation = {
    ...activeInvestigation,
    brief: {
      ...activeInvestigation.brief,
      keywords: mergedKeywords
    }
  };
  const merged = preParseAndMergeSweep(baseInv, imported.rawThreads, {
    keywordsSearched: imported.keywordsSearched
  });
  await persistActiveInvestigation(merged.investigation);
  renderAll();
  const lastSweep = merged.investigation.sweeps.at(-1);
  setStatus(
    `Imported ${fileName} (${imported.rawThreads.length} raw threads): ${merged.accounting.totalUniqueThreads} unique total, ${lastSweep?.newUniqueCount ?? 0} new, ${lastSweep?.upgradedCount ?? 0} upgraded from PaneLen 0.`,
    'ok'
  );
}

function renderPromptAndImportTab(inv: Investigation, accounting: AuditAccounting): void {
  const topGrid = h('div', 'two-col');

  // 1. JSON Import Dropzone + Standalone Console Script
  const importPanel = h('section', 'panel');
  const importHead = h('div', 'panel-header');
  importHead.appendChild(h('h2', 'panel-title', '1. Import OWA JSON & Console Script Fallback'));
  importHead.appendChild(h('span', 'eyebrow', 'Stage 0'));
  importPanel.appendChild(importHead);

  const dropzone = h('label', 'dropzone');
  dropzone.setAttribute('for', 'jsonFileInput');
  dropzone.appendChild(
    h('span', 'dropzone-title', 'Drop Outlook Web JSON export or GRIPE snapshot here')
  );
  dropzone.appendChild(
    h(
      'span',
      'dropzone-sub',
      'Accepts both GRIPE Investigation JSON and legacy DevTools script exports (including PaneLen: 0 list_row_only upgrades)'
    )
  );
  const fileInput = h('input') as HTMLInputElement;
  fileInput.id = 'jsonFileInput';
  fileInput.type = 'file';
  fileInput.accept = '.json,application/json';
  fileInput.className = 'hidden';
  dropzone.appendChild(fileInput);

  const handleFileList = async (files: FileList | null) => {
    const file = files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      await importJsonText(text, file.name);
    } catch (err) {
      setStatus(err instanceof Error ? err.message : String(err), 'err');
    }
  };

  fileInput.addEventListener('change', () => {
    void handleFileList(fileInput.files);
    fileInput.value = '';
  });
  dropzone.addEventListener('dragover', (ev) => {
    ev.preventDefault();
    dropzone.classList.add('is-dragover');
  });
  dropzone.addEventListener('dragleave', () => {
    dropzone.classList.remove('is-dragover');
  });
  dropzone.addEventListener('drop', (ev) => {
    ev.preventDefault();
    dropzone.classList.remove('is-dragover');
    void handleFileList(ev.dataTransfer?.files ?? null);
  });

  importPanel.appendChild(dropzone);

  const knownIds = Object.values(inv.threads)
    .map((t) => t.conversationId)
    .filter((cid): cid is string => Boolean(cid));
  const consoleScript = generateStandaloneConsoleScript(inv.brief, knownIds);

  const scriptDrawer = h('details', 'panel');
  scriptDrawer.style.padding = '10px 12px';
  const scriptSummary = h('summary');
  scriptSummary.style.cursor = 'pointer';
  scriptSummary.style.fontWeight = '600';
  scriptSummary.textContent = `+ Advanced: Manual DevTools Console Script Fallback (${knownIds.length} delta IDs)`;
  scriptDrawer.appendChild(scriptSummary);

  const scriptInner = h('div');
  scriptInner.style.marginTop = '10px';
  scriptInner.style.display = 'flex';
  scriptInner.style.flexDirection = 'column';
  scriptInner.style.gap = '8px';
  const scriptRow = h('div', 'row');
  const copyScriptBtn = h('button', 'btn btn-secondary', 'Copy Standalone Console Script');
  copyScriptBtn.type = 'button';
  copyScriptBtn.addEventListener('click', async () => {
    await navigator.clipboard.writeText(consoleScript);
    setStatus(
      `Copied standalone OWA DevTools console script (${inv.brief.keywords.length} keywords, ${knownIds.length} delta skip IDs).`,
      'ok'
    );
  });
  scriptRow.appendChild(copyScriptBtn);
  scriptInner.appendChild(scriptRow);
  scriptInner.appendChild(h('pre', 'code-preview', consoleScript));
  scriptDrawer.appendChild(scriptInner);
  importPanel.appendChild(scriptDrawer);

  // 2. LLM Execution Mode Settings
  llmConfig = normalizeLlmConfigModels({ ...DEFAULT_LLM_CONFIG, ...llmConfig });
  const llmPanel = h('section', 'panel');
  const llmHead = h('div', 'panel-header');
  llmHead.appendChild(h('h2', 'panel-title', '2. AI Analysis & Provider Setup'));
  const modeBadge = h('span', 'eyebrow', llmConfig.mode);
  llmHead.appendChild(modeBadge);
  llmPanel.appendChild(llmHead);

  const modeField = h('div', 'field');
  modeField.appendChild(h('label', undefined, 'Execution Mode'));
  const modeSelect = h('select') as HTMLSelectElement;
  for (const [val, label] of [
    ['local_cli', 'Local agy CLI Bridge (http://127.0.0.1:43110)'],
    ['direct_api', 'Direct REST API Key (Extension Origin fetch)'],
    ['prompt_handoff', 'Copy & Paste with Web AI (No API Key)']
  ]) {
    const opt = h('option', undefined, label);
    opt.value = val;
    if (val === llmConfig.mode) opt.selected = true;
    modeSelect.appendChild(opt);
  }
  modeField.appendChild(modeSelect);
  llmPanel.appendChild(modeField);

  const bridgeWrap = h('div', 'field');
  const bridgeRow = h('div', 'row');
  const bridgeHint = h('span', 'field-hint', 'Local bridge command: npm run bridge');
  bridgeHint.style.flex = '1';
  const checkBridgeBtn = h('button', 'btn btn-sm btn-secondary', 'Check Bridge');
  checkBridgeBtn.type = 'button';
  bridgeRow.appendChild(bridgeHint);
  bridgeRow.appendChild(checkBridgeBtn);
  bridgeWrap.appendChild(bridgeRow);
  llmPanel.appendChild(bridgeWrap);

  const directWrap = h('div', 'field');
  const vendorLabel = h('label', undefined, 'Direct REST Vendor');
  const vendorSelect = h('select') as HTMLSelectElement;
  for (const [val, label] of [
    ['gemini', 'Google Gemini'],
    ['openrouter', 'OpenRouter'],
    ['anthropic', 'Anthropic'],
    ['openai', 'OpenAI'],
    ['ollama', 'Local Ollama (localhost:11434)']
  ]) {
    const opt = h('option', undefined, label);
    opt.value = val;
    if (val === llmConfig.vendor) opt.selected = true;
    vendorSelect.appendChild(opt);
  }
  const keyLabel = h('label', undefined, 'API Key');
  const keyInput = h('input', 'mono') as HTMLInputElement;
  keyInput.type = 'password';
  keyInput.placeholder = 'Stored locally in extension storage';
  keyInput.value = llmConfig.apiKey;

  const keyTestRow = h('div', 'row');
  keyTestRow.style.justifyContent = 'space-between';
  keyTestRow.style.flexWrap = 'wrap';
  keyTestRow.style.gap = '8px';
  const testKeyBtn = h('button', 'btn btn-sm btn-secondary', 'Test Key & Load Models');
  testKeyBtn.type = 'button';
  const cachedForVendor = discoveredModelsByVendor[llmConfig.vendor];
  const keyStatusHint = h(
    'span',
    'field-hint',
    cachedForVendor?.length
      ? `${cachedForVendor.length} models cached for ${llmConfig.vendor}.`
      : 'Paste key, then load valid models.'
  );
  keyTestRow.appendChild(testKeyBtn);
  keyTestRow.appendChild(keyStatusHint);

  const modelsDatalist = document.createElement('datalist');
  modelsDatalist.id = 'dashProviderModelsDatalist';

  const modelsGrid = h('div', 'two-col');
  const triageField = h('div', 'field');
  triageField.appendChild(h('label', undefined, 'Stage 1 Triage Model'));
  const triageInput = h('input', 'mono') as HTMLInputElement;
  triageInput.type = 'text';
  triageInput.setAttribute('list', 'dashProviderModelsDatalist');
  triageInput.value = llmConfig.triageModel;
  triageField.appendChild(triageInput);

  const synthField = h('div', 'field');
  synthField.appendChild(h('label', undefined, 'Stage 2 Synthesis Model'));
  const synthInput = h('input', 'mono') as HTMLInputElement;
  synthInput.type = 'text';
  synthInput.setAttribute('list', 'dashProviderModelsDatalist');
  synthInput.value = llmConfig.synthesisModel;
  synthField.appendChild(synthInput);

  modelsGrid.appendChild(triageField);
  modelsGrid.appendChild(synthField);

  directWrap.appendChild(vendorLabel);
  directWrap.appendChild(vendorSelect);
  directWrap.appendChild(keyLabel);
  directWrap.appendChild(keyInput);
  directWrap.appendChild(keyTestRow);
  directWrap.appendChild(modelsGrid);
  directWrap.appendChild(modelsDatalist);
  llmPanel.appendChild(directWrap);

  const advAiDrawer = h('details', 'panel');
  advAiDrawer.style.padding = '10px 12px';
  const advAiSummary = h('summary');
  advAiSummary.style.cursor = 'pointer';
  advAiSummary.style.fontWeight = '600';
  advAiSummary.textContent = '+ Advanced: Bridge URL & Custom Endpoint';
  advAiDrawer.appendChild(advAiSummary);

  const advInner = h('div');
  advInner.style.marginTop = '10px';
  advInner.style.display = 'flex';
  advInner.style.flexDirection = 'column';
  advInner.style.gap = '8px';

  const bridgeUrlField = h('div', 'field');
  bridgeUrlField.appendChild(h('label', undefined, 'Local Bridge URL'));
  const bridgeInput = h('input', 'mono') as HTMLInputElement;
  bridgeInput.type = 'url';
  bridgeInput.value = llmConfig.bridgeUrl;
  bridgeUrlField.appendChild(bridgeInput);

  const endpointField = h('div', 'field');
  endpointField.appendChild(h('label', undefined, 'Custom REST Endpoint (optional)'));
  const endpointInput = h('input', 'mono') as HTMLInputElement;
  endpointInput.type = 'url';
  endpointInput.placeholder = 'Default vendor endpoint';
  endpointInput.value = llmConfig.apiEndpoint || '';
  endpointField.appendChild(endpointInput);

  advInner.appendChild(bridgeUrlField);
  advInner.appendChild(endpointField);
  advAiDrawer.appendChild(advInner);
  llmPanel.appendChild(advAiDrawer);

  const populateDashboardDatalist = (cfg: LlmExecutionConfig) => {
    const recommended = getRecommendedModelsForConfig(cfg.mode, cfg.vendor);
    const discovered = cfg.mode === 'direct_api' ? (discoveredModelsByVendor[cfg.vendor] ?? []) : [];
    const options = Array.from(new Set([...discovered, ...recommended.presets]));

    modelsDatalist.replaceChildren();
    for (const modelId of options) {
      const opt = document.createElement('option');
      opt.value = modelId;
      modelsDatalist.appendChild(opt);
    }
    triageInput.placeholder = recommended.triageModel;
    synthInput.placeholder = recommended.synthesisModel;
  };
  populateDashboardDatalist(llmConfig);

  const syncVisibility = () => {
    bridgeWrap.classList.toggle('hidden', modeSelect.value !== 'local_cli');
    directWrap.classList.toggle('hidden', modeSelect.value !== 'direct_api');
  };
  syncVisibility();

  const persistLlmFromControls = async () => {
    const prevMode = llmConfig.mode;
    const prevVendor = llmConfig.vendor;
    const raw: LlmExecutionConfig = {
      mode: modeSelect.value as LlmExecutionMode,
      bridgeUrl: bridgeInput.value.trim() || DEFAULT_LLM_CONFIG.bridgeUrl,
      triageModel: triageInput.value.trim(),
      synthesisModel: synthInput.value.trim(),
      vendor: vendorSelect.value as DirectApiVendor,
      apiKey: keyInput.value.trim(),
      ...(endpointInput.value.trim() ? { apiEndpoint: endpointInput.value.trim() } : {})
    };
    const next = normalizeLlmConfigModels(raw, prevMode, prevVendor);
    llmConfig = next;
    modeBadge.textContent = next.mode;
    triageInput.value = next.triageModel;
    synthInput.value = next.synthesisModel;
    populateDashboardDatalist(next);
    await saveLlmConfig(next);
    syncVisibility();
  };

  for (const ctrl of [
    modeSelect,
    bridgeInput,
    vendorSelect,
    keyInput,
    endpointInput,
    triageInput,
    synthInput
  ]) {
    ctrl.addEventListener('change', () => {
      void persistLlmFromControls().then(() => {
        if (ctrl === vendorSelect) {
          const cached = discoveredModelsByVendor[llmConfig.vendor];
          keyStatusHint.textContent = cached?.length
            ? `${cached.length} models cached for ${llmConfig.vendor}.`
            : 'Paste key, then load valid models.';
        }
      });
    });
  }

  testKeyBtn.addEventListener('click', async () => {
    await persistLlmFromControls();
    testKeyBtn.disabled = true;
    keyStatusHint.textContent = 'Testing key & loading models...';
    try {
      const result = await fetchAvailableProviderModels(llmConfig);
      if (result.ok) {
        discoveredModelsByVendor[llmConfig.vendor] = result.models;
        const vendorPresets = DIRECT_API_VENDOR_MODELS[llmConfig.vendor]?.presets ?? [];
        const nextTriage =
          !llmConfig.triageModel ||
          isAgyOnlyModelSlug(llmConfig.triageModel) ||
          !result.models.includes(llmConfig.triageModel) ||
          vendorPresets.includes(llmConfig.triageModel)
            ? result.triageModel
            : llmConfig.triageModel;
        const nextSynth =
          !llmConfig.synthesisModel ||
          isAgyOnlyModelSlug(llmConfig.synthesisModel) ||
          !result.models.includes(llmConfig.synthesisModel) ||
          vendorPresets.includes(llmConfig.synthesisModel)
            ? result.synthesisModel
            : llmConfig.synthesisModel;
        const updated = normalizeLlmConfigModels({
          ...llmConfig,
          triageModel: nextTriage,
          synthesisModel: nextSynth
        });
        llmConfig = updated;
        triageInput.value = updated.triageModel;
        synthInput.value = updated.synthesisModel;
        populateDashboardDatalist(updated);
        await saveLlmConfig(updated);
        keyStatusHint.textContent = `Verified: ${result.models.length} models loaded (${updated.triageModel} / ${updated.synthesisModel})`;
      } else {
        populateDashboardDatalist(llmConfig);
        keyStatusHint.textContent = result.error || 'Could not load models for this provider.';
      }
    } catch (err) {
      populateDashboardDatalist(llmConfig);
      keyStatusHint.textContent = err instanceof Error ? err.message : String(err);
    } finally {
      testKeyBtn.disabled = false;
    }
  });

  checkBridgeBtn.addEventListener('click', async () => {
    await persistLlmFromControls();
    bridgeHint.textContent = 'Checking local bridge...';
    const res = await checkLocalBridgeHealth(llmConfig.bridgeUrl);
    bridgeHint.textContent = res.ok
      ? `Bridge online (${res.runner || 'agy'} · ${res.platform || 'local'})`
      : `Bridge offline: ${res.error || 'Run npm run bridge'}`;
  });

  const runPanelBtn = h('button', 'btn btn-primary', 'Run AI Triage & Build Reports');
  runPanelBtn.type = 'button';
  runPanelBtn.addEventListener('click', () => {
    void persistLlmFromControls().then(() => handleRunTriage());
  });
  llmPanel.appendChild(runPanelBtn);

  topGrid.appendChild(importPanel);
  topGrid.appendChild(llmPanel);
  stageRoot.appendChild(topGrid);

  // 3. Zero-Login Prompt Handoff & Markdown Report Importer
  const handoffPanel = h('section', 'panel');
  const handoffHead = h('div', 'panel-header');
  handoffHead.appendChild(
    h('h2', 'panel-title', '3. Copy & Paste Web AI Handoff')
  );
  const handoff = buildPromptHandoffBundle(inv, accounting);
  handoffHead.appendChild(
    h(
      'span',
      'eyebrow',
      `${handoff.stats.candidateCount} candidates · ~${handoff.stats.approxTokens} tokens`
    )
  );
  handoffPanel.appendChild(handoffHead);

  const handoffActions = h('div', 'row');
  const copyHandoffBtn = h(
    'button',
    'btn btn-primary',
    '1. Copy Dynamic Prompt & Clean Evidence'
  );
  copyHandoffBtn.type = 'button';
  copyHandoffBtn.addEventListener('click', async () => {
    await navigator.clipboard.writeText(handoff.promptText);
    setStatus(
      `Copied Prompt Handoff bundle (${handoff.stats.candidateCount} threads, ~${handoff.stats.approxTokens} tokens).`,
      'ok'
    );
  });
  handoffActions.appendChild(copyHandoffBtn);
  handoffPanel.appendChild(handoffActions);

  const promptDrawer = h('details', 'panel');
  promptDrawer.style.padding = '10px 12px';
  const promptSummary = h('summary');
  promptSummary.style.cursor = 'pointer';
  promptSummary.style.fontWeight = '600';
  promptSummary.textContent = '+ Inspect Clean Prompt Text';
  promptDrawer.appendChild(promptSummary);
  const promptPre = h('pre', 'code-preview', handoff.promptText);
  promptPre.style.marginTop = '10px';
  promptDrawer.appendChild(promptPre);
  handoffPanel.appendChild(promptDrawer);

  const mdField = h('div', 'field');
  mdField.appendChild(h('label', undefined, 'Paste AI Markdown Response'));
  const mdTextarea = h('textarea') as HTMLTextAreaElement;
  mdTextarea.placeholder =
    'Paste the Markdown report generated by Antigravity, Claude, or ChatGPT using the Prompt Handoff headings...';
  mdTextarea.value = markdownImportDraft;
  mdTextarea.addEventListener('input', () => {
    markdownImportDraft = mdTextarea.value;
  });
  mdField.appendChild(mdTextarea);
  handoffPanel.appendChild(mdField);

  const importMdBtn = h(
    'button',
    'btn btn-secondary',
    'Import AI Markdown -> Render HTML Report'
  );
  importMdBtn.type = 'button';
  importMdBtn.addEventListener('click', async () => {
    const md = mdTextarea.value.trim();
    if (!md) {
      setStatus('Paste AI Markdown into the box before importing.', 'warn');
      return;
    }
    const latestAccounting = computeAuditAccounting(activeInvestigation);
    const draft = parseImportedMarkdownReport(md, activeInvestigation);
    const report = buildCompleteReportBundle(activeInvestigation, latestAccounting, draft);
    const nextInv: Investigation = {
      ...activeInvestigation,
      updatedAt: new Date().toISOString(),
      report
    };
    await persistActiveInvestigation(nextInv);
    activeTab = 'executive-briefing';
    syncTabButtons();
    renderAll();
    setStatus('Imported AI Markdown and rendered Executive Briefing & Technical Dossier.', 'ok');
  });
  handoffPanel.appendChild(importMdBtn);

  stageRoot.appendChild(handoffPanel);
}

function syncTabButtons(): void {
  for (const btn of tabButtons) {
    btn.classList.toggle('is-active', btn.dataset.tab === activeTab);
  }
}

function renderAll(): void {
  const accounting = computeAuditAccounting(activeInvestigation);
  activePreviewFrame = null;
  renderInvestigationSelector();
  renderHeaderAndKpis(activeInvestigation, accounting);
  stageRoot.replaceChildren();

  if (activeTab === 'executive-briefing') {
    renderExecutiveBriefingTab(activeInvestigation, accounting);
  } else if (activeTab === 'technical-dossier') {
    renderTechnicalDossierTab(activeInvestigation, accounting);
  } else if (activeTab === 'attribution-matrix') {
    renderAttributionMatrixTab(activeInvestigation);
  } else if (activeTab === 'exclusion-log') {
    renderExclusionLogTab(activeInvestigation);
  } else {
    renderPromptAndImportTab(activeInvestigation, accounting);
  }
}

async function persistActiveInvestigation(inv: Investigation): Promise<void> {
  activeInvestigation = inv;
  await saveInvestigation(inv);
  await setActiveInvestigationId(inv.id);
  investigations = await listInvestigations();
}

async function reloadFromStorage(targetId?: string): Promise<void> {
  if (runTriageBtn.disabled) return;
  investigations = await listInvestigations();
  if (investigations.length === 0) return;
  const resolvedId = targetId || (await getActiveInvestigationId()) || activeInvestigation.id;
  const matched = investigations.find((i) => i.id === resolvedId);
  activeInvestigation = matched ?? investigations[0];
  renderAll();
}

async function handleRunTriage(): Promise<void> {
  const storedCfg = await getLlmConfig();
  llmConfig = normalizeLlmConfigModels({ ...DEFAULT_LLM_CONFIG, ...storedCfg });

  if (llmConfig.mode === 'prompt_handoff') {
    const accounting = computeAuditAccounting(activeInvestigation);
    const handoff = buildPromptHandoffBundle(activeInvestigation, accounting);
    await navigator.clipboard.writeText(handoff.promptText);
    activeTab = 'prompt-import';
    syncTabButtons();
    renderAll();
    setStatus(
      `Prompt Handoff Mode: copied ${handoff.stats.candidateCount} threads (~${handoff.stats.approxTokens} tokens). Paste AI Markdown below to render.`,
      'ok'
    );
    return;
  }

  if (Object.keys(activeInvestigation.threads).length === 0) {
    setStatus(
      'No threads captured in this Investigation yet. Run a Sweep or import JSON in Prompt & Import.',
      'warn'
    );
    return;
  }

  runTriageBtn.disabled = true;
  setStatus('Running Stage 1 Triage & Stage 2 Synthesis...', 'neutral');
  try {
    const result = await runInvestigationTriageAndSynthesis({
      investigation: activeInvestigation,
      config: llmConfig,
      onProgress: (msg, progressPct) =>
        setStatus(typeof progressPct === 'number' ? `${msg} (${progressPct}%)` : msg, 'neutral'),
      onBatchComplete: async (partialInv) => {
        await persistActiveInvestigation(partialInv);
        renderHeaderAndKpis(partialInv, computeAuditAccounting(partialInv));
      }
    });
    await persistActiveInvestigation(result.investigation);
    renderAll();
    setStatus(
      `Triage & Synthesis complete: ${result.accounting.substantiveEvidenceCount} Substantive Evidence, ${result.accounting.automatedNoiseCount + result.accounting.boilerplateNoiseCount} Excluded.`,
      'ok'
    );
  } catch (err) {
    setStatus(err instanceof Error ? err.message : String(err), 'err');
  } finally {
    runTriageBtn.disabled = false;
  }
}

function attachListeners(): void {
  for (const btn of tabButtons) {
    btn.addEventListener('click', () => {
      const next = btn.dataset.tab as DashboardTab | undefined;
      if (!next) return;
      activeTab = next;
      syncTabButtons();
      renderAll();
    });
  }

  invSelect.addEventListener('change', async () => {
    const loaded = await getInvestigation(invSelect.value);
    if (loaded) {
      activeInvestigation = loaded;
      await setActiveInvestigationId(loaded.id);
      renderAll();
      setStatus('');
    }
  });

  newInvBtn.addEventListener('click', async () => {
    const fresh = createEmptyInvestigation({
      title: `Investigation ${investigations.length + 1}`
    });
    await persistActiveInvestigation(fresh);
    renderAll();
    setStatus('Created new Investigation workspace.', 'ok');
  });

  deleteInvBtn.addEventListener('click', async () => {
    if (investigations.length <= 1) return;
    const toDelete = activeInvestigation;
    await deleteInvestigation(toDelete.id);
    investigations = await listInvestigations();
    if (investigations.length === 0) {
      const fresh = createEmptyInvestigation({ title: 'Investigation 1' });
      await saveInvestigation(fresh);
      investigations = [fresh];
    }
    activeInvestigation = investigations[0];
    await setActiveInvestigationId(activeInvestigation.id);
    renderAll();
    setStatus(`Deleted "${toDelete.title}".`, 'warn');
  });

  runTriageBtn.addEventListener('click', () => {
    void handleRunTriage();
  });

  openBriefingTabBtn.addEventListener('click', () => {
    const accounting = computeAuditAccounting(activeInvestigation);
    const html = renderExecutiveBriefingHtml(
      activeInvestigation,
      accounting,
      activeInvestigation.report ?? undefined
    );
    openHtmlDocumentInNewTab(html);
  });

  openDossierTabBtn.addEventListener('click', () => {
    const accounting = computeAuditAccounting(activeInvestigation);
    const html = renderTechnicalDossierHtml(
      activeInvestigation,
      accounting,
      activeInvestigation.report ?? undefined
    );
    openHtmlDocumentInNewTab(html);
  });

  exportHtmlBtn.addEventListener('click', () => {
    const accounting = computeAuditAccounting(activeInvestigation);
    const slug = slugFileName(activeInvestigation.title);
    const isDossierView =
      activeTab === 'technical-dossier' ||
      activeTab === 'attribution-matrix' ||
      activeTab === 'exclusion-log';
    const html = isDossierView
      ? renderTechnicalDossierHtml(activeInvestigation, accounting, activeInvestigation.report ?? undefined)
      : renderExecutiveBriefingHtml(activeInvestigation, accounting, activeInvestigation.report ?? undefined);
    const suffix = isDossierView ? 'technical-dossier' : 'executive-briefing';
    downloadTextFile(`${slug}-${suffix}.html`, html, 'text/html;charset=utf-8');
    setStatus(`Exported ${slug}-${suffix}.html`, 'ok');
  });

  exportMdBtn.addEventListener('click', () => {
    const accounting = computeAuditAccounting(activeInvestigation);
    const slug = slugFileName(activeInvestigation.title);
    const md = renderTechnicalDossierMarkdown(
      activeInvestigation,
      accounting,
      activeInvestigation.report ?? undefined
    );
    downloadTextFile(`${slug}-technical-dossier.md`, md, 'text/markdown;charset=utf-8');
    setStatus(`Exported ${slug}-technical-dossier.md`, 'ok');
  });

  exportJsonBtn.addEventListener('click', () => {
    const slug = slugFileName(activeInvestigation.title);
    downloadTextFile(
      `${slug}-investigation.json`,
      JSON.stringify(activeInvestigation, null, 2),
      'application/json;charset=utf-8'
    );
    setStatus(`Exported ${slug}-investigation.json`, 'ok');
  });

  printPdfBtn.addEventListener('click', () => {
    if (
      (activeTab === 'executive-briefing' || activeTab === 'technical-dossier') &&
      activePreviewFrame?.contentWindow
    ) {
      activePreviewFrame.contentWindow.focus();
      activePreviewFrame.contentWindow.print();
      return;
    }
    window.print();
  });

  chrome.runtime.onMessage.addListener((msg: { type?: string; investigationId?: string }) => {
    if (msg && msg.type === 'INVESTIGATION_UPDATED') {
      void reloadFromStorage(msg.investigationId);
    }
  });

  window.addEventListener('focus', () => {
    void reloadFromStorage();
  });
}

async function init(): Promise<void> {
  attachListeners();

  llmConfig = await getLlmConfig();
  investigations = await listInvestigations();

  const params = new URLSearchParams(window.location.search);
  const queryId = params.get('investigationId');
  const activeId = queryId || (await getActiveInvestigationId());

  if (investigations.length === 0) {
    activeInvestigation = createEmptyInvestigation({ title: 'Investigation 1' });
    await saveInvestigation(activeInvestigation);
    await setActiveInvestigationId(activeInvestigation.id);
    investigations = [activeInvestigation];
  } else {
    const matched = activeId ? investigations.find((i) => i.id === activeId) : undefined;
    activeInvestigation = matched ?? investigations[0];
    await setActiveInvestigationId(activeInvestigation.id);
  }

  syncTabButtons();
  renderAll();
}

void init();
