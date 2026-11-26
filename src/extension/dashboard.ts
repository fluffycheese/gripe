import {
  checkLocalBridgeHealth,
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
  LlmExecutionMode,
  ReportBundle
} from '../domain/types.js';
import { DEFAULT_LLM_CONFIG, createEmptyInvestigation } from '../domain/types.js';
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

function getEffectiveReportBundle(
  inv: Investigation,
  accounting: AuditAccounting
): ReportBundle {
  return inv.report ?? buildCompleteReportBundle(inv, accounting);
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

function buildSourceTag(source: string | undefined): string {
  if (source === 'api') return 'API + Pane';
  if (source === 'list_row_only') return 'List-Row Only';
  return 'Reading Pane';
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
  const bundle = getEffectiveReportBundle(inv, accounting);

  if (!inv.report) {
    const draftNotice = h('div', 'status-banner no-print');
    draftNotice.textContent =
      'Showing deterministic Stage 0 draft Executive Briefing. Run Triage & Synthesis or import AI Markdown for full Stage 1-2 narrative.';
    stageRoot.appendChild(draftNotice);
  }

  const purposeCallout = h('div', 'callout');
  const purposeLabel = h('strong', undefined, 'Executive Purpose & 100% Audit Accounting: ');
  purposeCallout.appendChild(purposeLabel);
  purposeCallout.appendChild(document.createTextNode(bundle.executivePurpose));
  stageRoot.appendChild(purposeCallout);

  const twoCol = h('div', 'two-col');
  const buildOverviewPanel = (title: string, bullets: string[]): HTMLElement => {
    const panel = h('section', 'panel');
    const header = h('div', 'panel-header');
    header.appendChild(h('h2', 'panel-title', title));
    panel.appendChild(header);
    const ul = h('ul', 'bullet-list');
    for (const b of bullets) {
      ul.appendChild(h('li', undefined, b));
    }
    panel.appendChild(ul);
    return panel;
  };
  twoCol.appendChild(buildOverviewPanel(bundle.overviewLeftTitle, bundle.overviewLeftBullets));
  twoCol.appendChild(buildOverviewPanel(bundle.overviewRightTitle, bundle.overviewRightBullets));
  stageRoot.appendChild(twoCol);

  const glossaryPanel = h('section', 'panel');
  const glossaryHead = h('div', 'panel-header');
  glossaryHead.appendChild(h('h2', 'panel-title', 'Plain-English Glossary'));
  glossaryHead.appendChild(h('span', 'eyebrow', `${bundle.glossary.length} terms`));
  glossaryPanel.appendChild(glossaryHead);

  const glossaryRows = bundle.glossary.map((g) => {
    const termTd = h('td');
    termTd.appendChild(h('strong', undefined, g.term));
    return [termTd, h('td', undefined, g.meaning), h('td', undefined, g.whyItMatters)];
  });
  glossaryPanel.appendChild(
    buildTable(['Term', 'Plain-English Meaning', 'Why It Matters'], glossaryRows, 3)
  );
  stageRoot.appendChild(glossaryPanel);

  for (let i = 0; i < bundle.themes.length; i++) {
    const theme = bundle.themes[i];
    const themePanel = h('section', 'panel');
    const head = h('div', 'panel-header');
    head.appendChild(h('h2', 'panel-title', `Channel / Theme ${i + 1}: ${theme.title}`));
    head.appendChild(h('span', 'eyebrow', `${theme.findings.length} thread(s)`));
    themePanel.appendChild(head);

    if (theme.summary) {
      themePanel.appendChild(h('p', 'muted', theme.summary));
    }

    const sortedFindings = [...theme.findings].sort((a, b) => a.date.localeCompare(b.date));
    const rows = sortedFindings.map((f) => {
      const thread = inv.threads[f.key];
      const dateTd = h('td');
      dateTd.appendChild(h('strong', 'mono', f.date || 'Undated'));
      dateTd.appendChild(h('span', 'sub-line', buildSourceTag(thread?.captureSource)));

      const subjTd = h('td');
      subjTd.appendChild(h('strong', undefined, f.subject || '(No Subject)'));
      const keySub = h('span', 'sub-line');
      keySub.appendChild(h('span', 'mono-code', f.key));
      if (thread?.matchedKeywords.length) {
        keySub.appendChild(document.createTextNode(` · ${thread.matchedKeywords.join(', ')}`));
      }
      subjTd.appendChild(keySub);

      const partTd = h('td', undefined, f.participantsLabel);

      const summaryTd = h('td');
      summaryTd.appendChild(document.createTextNode(f.summary));
      if (f.verbatimQuote) {
        summaryTd.appendChild(h('span', 'verbatim-quote', `"${f.verbatimQuote}"`));
      }

      return [dateTd, subjTd, partTd, summaryTd];
    });

    themePanel.appendChild(
      buildTable(
        ['Date & Source', 'Thread & Key', 'Participant Channel', 'Summary & Verbatim Evidence'],
        rows,
        4,
        'No findings recorded in this section.'
      )
    );
    stageRoot.appendChild(themePanel);
  }

  if (bundle.themes.length === 0) {
    const emptyPanel = h('section', 'panel');
    emptyPanel.appendChild(h('h2', 'panel-title', 'Chronological Findings'));
    emptyPanel.appendChild(
      h(
        'p',
        'muted',
        'No candidate threads captured yet. Start a Sweep from the Side Panel or import an Outlook Web JSON export in Prompt & Import.'
      )
    );
    stageRoot.appendChild(emptyPanel);
  }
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
  const bundle = getEffectiveReportBundle(inv, accounting);

  const accPanel = h('section', 'panel');
  const accHead = h('div', 'panel-header');
  accHead.appendChild(h('h2', 'panel-title', 'Executive Accounting Ledger'));
  accHead.appendChild(
    h('span', `badge ${accounting.isBalanced ? 'badge-ok' : 'badge-warn'}`, accounting.isBalanced ? '100% Balanced' : 'Check')
  );
  accPanel.appendChild(accHead);

  const accRows: HTMLElement[][] = [
    [
      h('td', undefined, 'Raw Sweep Captures'),
      h('td', 'mono', String(accounting.rawCaptureCount)),
      h('td', undefined, `${inv.sweeps.length} sweep run(s)`)
    ],
    [
      h('td', undefined, 'Unique Deduplicated Threads'),
      h('td', 'mono', String(accounting.totalUniqueThreads)),
      h('td', undefined, `${accounting.listRowOnlyCount} preserved with PaneLen 0 (list_row_only)`)
    ],
    [
      h('td', undefined, 'Substantive Evidence'),
      h('td', 'mono', String(accounting.substantiveEvidenceCount)),
      h('td', undefined, `${accounting.directEvidenceCount} DIRECT_EVIDENCE + ${accounting.relevantContextCount} RELEVANT_CONTEXT`)
    ],
    [
      h('td', undefined, 'Automated Noise (Stage 0)'),
      h('td', 'mono', String(accounting.automatedNoiseCount)),
      h('td', undefined, 'Transactional noreply, courier, quarantine, or strict-filter exclusions')
    ],
    [
      h('td', undefined, 'Boilerplate Noise (Stage 1)'),
      h('td', 'mono', String(accounting.boilerplateNoiseCount)),
      h('td', undefined, 'Disclaimers, marketing, or non-substantive keyword hits')
    ],
    [
      h('td', undefined, 'Pending Triage (Unclassified)'),
      h('td', 'mono', String(accounting.unclassifiedCount)),
      h('td', undefined, 'Awaiting Stage 1 LLM classification')
    ]
  ];
  accPanel.appendChild(buildTable(['Accounting Bucket', 'Count', 'Audit Notes'], accRows, 3));
  stageRoot.appendChild(accPanel);

  const attrPanel = h('section', 'panel');
  const attrHead = h('div', 'panel-header');
  attrHead.appendChild(h('h2', 'panel-title', '1. Participant Attribution Matrix'));
  attrHead.appendChild(h('span', 'eyebrow', `${inv.attributionMatrix.length} participant(s)`));
  attrPanel.appendChild(attrHead);
  attrPanel.appendChild(buildAttributionTable(inv, '', 'all'));
  stageRoot.appendChild(attrPanel);

  const evPanel = h('section', 'panel');
  const evHead = h('div', 'panel-header');
  evHead.appendChild(h('h2', 'panel-title', '2. Thematic Verbatim Evidence Chains'));
  evHead.appendChild(h('span', 'eyebrow', `${bundle.themes.length} theme(s)`));
  evPanel.appendChild(evHead);

  if (bundle.themes.length === 0) {
    evPanel.appendChild(h('p', 'muted', 'No substantive or candidate evidence threads available.'));
  } else {
    for (const theme of bundle.themes) {
      evPanel.appendChild(h('h3', 'section-heading', theme.title));
      if (theme.summary) evPanel.appendChild(h('p', 'muted', theme.summary));
      for (const f of theme.findings) {
        const thread = inv.threads[f.key];
        const card = h('div', 'evidence-card');
        const top = h('div', 'row');
        top.appendChild(h('span', 'mono-code', f.key));
        top.appendChild(h('strong', undefined, f.subject || '(No Subject)'));
        top.appendChild(
          h(
            'span',
            'badge badge-cyan',
            `${f.date || 'Undated'} · ${thread?.captureSource || 'reading_pane'}`
          )
        );
        card.appendChild(top);
        card.appendChild(h('div', 'sub-line', `Participants: ${f.participantsLabel}`));
        if (f.summary) card.appendChild(h('div', undefined, f.summary));
        if (f.verbatimQuote) {
          card.appendChild(h('div', 'verbatim-quote', `"${f.verbatimQuote}"`));
        }
        const excerpt = thread?.snippetWindow || thread?.listRowSummary || '';
        if (excerpt) {
          card.appendChild(h('div', 'sub-line', `Snippet: ${excerpt.slice(0, 320)}`));
        }
        evPanel.appendChild(card);
      }
    }
  }
  stageRoot.appendChild(evPanel);

  const exclPanel = h('section', 'panel');
  const exclHead = h('div', 'panel-header');
  exclHead.appendChild(
    h('h2', 'panel-title', `3. Complete Exclusion Log (${inv.exclusionLog.length} items)`)
  );
  exclHead.appendChild(h('span', 'eyebrow', 'Zero silent drops'));
  exclPanel.appendChild(exclHead);
  exclPanel.appendChild(buildExclusionTable(inv.exclusionLog));
  stageRoot.appendChild(exclPanel);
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
  scriptRow.appendChild(
    h('span', 'field-hint', `Delta skip IDs included: ${knownIds.length}`)
  );
  importPanel.appendChild(scriptRow);

  const scriptPreview = h('pre', 'code-preview', consoleScript);
  importPanel.appendChild(scriptPreview);

  // 2. LLM Execution Mode Settings
  const llmPanel = h('section', 'panel');
  const llmHead = h('div', 'panel-header');
  llmHead.appendChild(h('h2', 'panel-title', '2. LLM Execution Mode (Extension Origin)'));
  llmHead.appendChild(h('span', 'eyebrow', llmConfig.mode));
  llmPanel.appendChild(llmHead);

  const modeField = h('div', 'field');
  modeField.appendChild(h('label', undefined, 'Execution Mode'));
  const modeSelect = h('select') as HTMLSelectElement;
  for (const [val, label] of [
    ['local_cli', 'Local agy CLI Bridge (http://127.0.0.1:43110)'],
    ['direct_api', 'Direct REST API (Extension Origin fetch)'],
    ['prompt_handoff', 'Zero-Login Prompt Handoff']
  ]) {
    const opt = h('option', undefined, label);
    opt.value = val;
    if (val === llmConfig.mode) opt.selected = true;
    modeSelect.appendChild(opt);
  }
  modeField.appendChild(modeSelect);
  llmPanel.appendChild(modeField);

  const bridgeWrap = h('div', 'field');
  bridgeWrap.appendChild(h('label', undefined, 'Local Bridge URL'));
  const bridgeRow = h('div', 'row');
  const bridgeInput = h('input', 'mono') as HTMLInputElement;
  bridgeInput.type = 'url';
  bridgeInput.value = llmConfig.bridgeUrl;
  bridgeInput.style.flex = '1';
  const checkBridgeBtn = h('button', 'btn btn-sm btn-secondary', 'Check Bridge');
  checkBridgeBtn.type = 'button';
  bridgeRow.appendChild(bridgeInput);
  bridgeRow.appendChild(checkBridgeBtn);
  bridgeWrap.appendChild(bridgeRow);
  const bridgeHint = h('span', 'field-hint', 'Start local bridge via npm run bridge');
  bridgeWrap.appendChild(bridgeHint);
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
  const endpointLabel = h('label', undefined, 'Custom Endpoint (optional)');
  const endpointInput = h('input', 'mono') as HTMLInputElement;
  endpointInput.type = 'url';
  endpointInput.placeholder = 'Default vendor endpoint';
  endpointInput.value = llmConfig.apiEndpoint || '';

  directWrap.appendChild(vendorLabel);
  directWrap.appendChild(vendorSelect);
  directWrap.appendChild(keyLabel);
  directWrap.appendChild(keyInput);
  directWrap.appendChild(endpointLabel);
  directWrap.appendChild(endpointInput);
  llmPanel.appendChild(directWrap);

  const modelsGrid = h('div', 'two-col');
  const triageField = h('div', 'field');
  triageField.appendChild(h('label', undefined, 'Stage 1 Triage Model'));
  const triageInput = h('input', 'mono') as HTMLInputElement;
  triageInput.type = 'text';
  triageInput.value = llmConfig.triageModel;
  triageField.appendChild(triageInput);

  const synthField = h('div', 'field');
  synthField.appendChild(h('label', undefined, 'Stage 2 Synthesis Model'));
  const synthInput = h('input', 'mono') as HTMLInputElement;
  synthInput.type = 'text';
  synthInput.value = llmConfig.synthesisModel;
  synthField.appendChild(synthInput);

  modelsGrid.appendChild(triageField);
  modelsGrid.appendChild(synthField);
  llmPanel.appendChild(modelsGrid);

  const syncVisibility = () => {
    bridgeWrap.classList.toggle('hidden', modeSelect.value !== 'local_cli');
    directWrap.classList.toggle('hidden', modeSelect.value !== 'direct_api');
  };
  syncVisibility();

  const persistLlmFromControls = async () => {
    const next: LlmExecutionConfig = {
      mode: modeSelect.value as LlmExecutionMode,
      bridgeUrl: bridgeInput.value.trim() || DEFAULT_LLM_CONFIG.bridgeUrl,
      triageModel: triageInput.value.trim() || DEFAULT_LLM_CONFIG.triageModel,
      synthesisModel: synthInput.value.trim() || DEFAULT_LLM_CONFIG.synthesisModel,
      vendor: vendorSelect.value as DirectApiVendor,
      apiKey: keyInput.value.trim(),
      ...(endpointInput.value.trim() ? { apiEndpoint: endpointInput.value.trim() } : {})
    };
    llmConfig = next;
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
      void persistLlmFromControls();
    });
  }

  checkBridgeBtn.addEventListener('click', async () => {
    await persistLlmFromControls();
    bridgeHint.textContent = 'Checking local bridge...';
    const res = await checkLocalBridgeHealth(llmConfig.bridgeUrl);
    bridgeHint.textContent = res.ok
      ? `Bridge online (${res.runner || 'agy'} · ${res.platform || 'local'})`
      : `Bridge offline: ${res.error || 'Run npm run bridge'}`;
  });

  const runPanelBtn = h('button', 'btn btn-primary', 'Run Triage & Synthesis');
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
    h('h2', 'panel-title', '3. Zero-Login Prompt Handoff & AI Markdown Importer')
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
    'Copy Dynamic Prompt & Clean Evidence'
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

  const promptPre = h('pre', 'code-preview', handoff.promptText);
  handoffPanel.appendChild(promptPre);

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
  llmConfig = { ...DEFAULT_LLM_CONFIG, ...storedCfg };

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
      onProgress: (msg) => setStatus(msg, 'neutral')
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
