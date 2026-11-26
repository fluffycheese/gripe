import { extractDatesFromText } from './pre-parser.js';
import type {
  AuditAccounting,
  GlossaryEntry,
  Investigation,
  ReportBundle,
  ThematicSection,
  ThreadCapture
} from './types.js';

const HTML_MDASH_RE = new RegExp(`&${'mdash'};`, 'gi');
const OWA_LONG_KEY_RE = /`?(AAQk[A-Za-z0-9+/=_-]{20,}=*)`?/g;
const PAREN_KEY_GROUP_RE = /\(\s*`?[A-Za-z0-9+/=_-]{28,}=*`?(?:\s*[,;]\s*`?[A-Za-z0-9+/=_-]{28,}=*`?)*\s*\)/g;
const COMPACT_MONTH_RE =
  /\b(\d{1,2})\s*(JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|SEPT|OCT|NOV|DEC)(?:UARY|RUARY|CH|IL|E|Y|UST|TEMBER|OBER|EMBER)?\b/i;

function stripEmDashes(value: string): string {
  return value.replace(/\u2014/g, ' - ').replace(HTML_MDASH_RE, ' - ');
}

function escapeHtml(value: string): string {
  return stripEmDashes(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatInlineMarkdownHtml(rawValue: string): string {
  const escaped = escapeHtml(rawValue);
  return escaped
    .replace(/`([^`\n]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^*])\*([^*\n]{2,})\*(?!\*)/g, '$1<em>$2</em>');
}

function compactKeyLabel(key: string): string {
  const clean = key.trim();
  if (clean.length <= 22) return clean;
  return `${clean.slice(0, 8)}..${clean.slice(-6)}`;
}

interface RefIndexMaps {
  evidenceRefByKey: Map<string, string>;
  exclusionRefByKey: Map<string, string>;
  orderedEvidenceEntries: Array<{ ref: string; key: string; thread?: ThreadCapture }>;
  orderedExclusionEntries: Array<{ ref: string; key: string; subject: string }>;
}

function buildRefIndexMaps(
  investigation: Investigation,
  themes: ThematicSection[]
): RefIndexMaps {
  const evidenceRefByKey = new Map<string, string>();
  const exclusionRefByKey = new Map<string, string>();
  const orderedEvidenceEntries: RefIndexMaps['orderedEvidenceEntries'] = [];
  const orderedExclusionEntries: RefIndexMaps['orderedExclusionEntries'] = [];

  const registerEvidence = (key: string) => {
    const clean = key.trim();
    if (!clean || evidenceRefByKey.has(clean)) return;
    const ref = `#${String(orderedEvidenceEntries.length + 1).padStart(3, '0')}`;
    evidenceRefByKey.set(clean, ref);
    orderedEvidenceEntries.push({ ref, key: clean, thread: investigation.threads[clean] });
  };

  for (const theme of themes) {
    for (const finding of theme.findings) {
      registerEvidence(finding.key);
    }
  }

  const excludedSet = new Set(investigation.exclusionLog.map((e) => e.key));
  const remainingThreads = Object.values(investigation.threads)
    .filter((t) => !excludedSet.has(t.key) && !evidenceRefByKey.has(t.key))
    .sort((a, b) => {
      const da = a.latestDate || a.earliestDate || '';
      const db = b.latestDate || b.earliestDate || '';
      return da.localeCompare(db) || a.key.localeCompare(b.key);
    });
  for (const thread of remainingThreads) {
    registerEvidence(thread.key);
  }

  for (const entry of investigation.exclusionLog) {
    if (exclusionRefByKey.has(entry.key)) continue;
    const ref = `#E${String(orderedExclusionEntries.length + 1).padStart(3, '0')}`;
    exclusionRefByKey.set(entry.key, ref);
    orderedExclusionEntries.push({
      ref,
      key: entry.key,
      subject: entry.subject || '(No Subject)'
    });
  }

  return {
    evidenceRefByKey,
    exclusionRefByKey,
    orderedEvidenceEntries,
    orderedExclusionEntries
  };
}

function resolveRefLabel(key: string, maps: RefIndexMaps): string {
  return (
    maps.evidenceRefByKey.get(key) ||
    maps.exclusionRefByKey.get(key) ||
    compactKeyLabel(key)
  );
}

function replaceRawKeysInText(
  text: string,
  mode: 'strip' | 'short_ref',
  maps: RefIndexMaps
): string {
  if (!text) return '';
  let out = stripEmDashes(text);

  // Handle parenthetical lists of long Base64 OWA keys first
  out = out.replace(PAREN_KEY_GROUP_RE, (fullMatch) => {
    const tokens = fullMatch
      .slice(1, -1)
      .split(/[,;]/)
      .map((s) => s.replace(/`/g, '').trim())
      .filter(Boolean);
    const hasOwaOrKnownKey = tokens.some(
      (tok) => tok.startsWith('AAQk') || maps.evidenceRefByKey.has(tok) || maps.exclusionRefByKey.has(tok)
    );
    if (!hasOwaOrKnownKey) return fullMatch;
    if (mode === 'strip') return '';
    return `(${tokens.map((tok) => resolveRefLabel(tok, maps)).join(', ')})`;
  });

  // Handle any remaining standalone Base64 OWA conversation IDs
  out = out.replace(OWA_LONG_KEY_RE, (_m, keyPart: string) => {
    if (mode === 'strip') return '';
    return resolveRefLabel(keyPart, maps);
  });

  if (mode === 'strip') {
    out = out
      .replace(/\s+([.,;:!?])/g, '$1')
      .replace(/\(\s*\)/g, '')
      .replace(/[ \t]{2,}/g, ' ')
      .trim();
  }

  return out;
}

function cleanSubjectForBriefing(subject: string): string {
  const raw = stripEmDashes(subject || '(No Subject)').trim();
  const collapsed = raw.replace(
    /^(?:\[External\]\s*(?:Re|Fw|Fwd)\s*:\s*)+/i,
    'Re: '
  );
  return collapsed.replace(/^\[External\]\s*/i, '').trim() || raw;
}

function normalizeForCompare(value: string): string {
  return (value || '')
    .toLowerCase()
    .replace(/^["'\s]+|["'\s]+$/g, '')
    .replace(/\[external\]/gi, '')
    .replace(/\b(?:re|fw|fwd)\s*:/gi, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function titleCaseMonth(abbrev: string): string {
  const clean = abbrev.slice(0, 3).toLowerCase();
  return clean.charAt(0).toUpperCase() + clean.slice(1);
}

function inferReadableDate(
  findingDate: string,
  subject: string,
  thread?: ThreadCapture
): string {
  const raw = (findingDate || '').trim();
  if (raw && !/^(?:unknown(?:\s+date)?|undated|n\/a|-)$/i.test(raw)) {
    return raw;
  }

  const stored = (thread?.latestDate || thread?.earliestDate || '').trim();
  if (stored) return stored;

  const searchBlob = [
    subject || '',
    thread?.listRowSummary || '',
    (thread?.readingPaneText || '').slice(0, 600)
  ].join('\n');

  const parsedDates = extractDatesFromText(searchBlob);
  if (parsedDates.length > 0) {
    parsedDates.sort();
    return parsedDates[parsedDates.length - 1];
  }

  const compactMatch = `${subject}\n${thread?.listRowSummary || ''}`.match(COMPACT_MONTH_RE);
  if (compactMatch) {
    const day = String(Number(compactMatch[1])).padStart(2, '0');
    return `${day} ${titleCaseMonth(compactMatch[2])}`;
  }

  return 'Undated';
}

function cleanVerbatimQuote(
  quote: string,
  subject: string,
  thread?: ThreadCapture
): string {
  const rawQuote = stripEmDashes((quote || '').trim());
  const normSubj = normalizeForCompare(subject);
  const normQuote = normalizeForCompare(rawQuote);

  if (rawQuote && normQuote && normQuote !== normSubj) {
    return rawQuote;
  }

  const bodyLines = (thread?.cleanBodyText || '').split(/\r?\n/);
  for (const line of bodyLines) {
    const clean = line.trim();
    if (clean.length < 24) continue;
    if (/^(?:from|sender|to|cc|bcc|sent|date|subject)\s*:/i.test(clean)) continue;
    if (/^(?:reply|reply all|forward|high importance|low importance|collapsed|has attachments)/i.test(clean)) continue;
    const normLine = normalizeForCompare(clean);
    if (!normLine || normLine === normSubj) continue;
    return clean.length > 220 ? `${clean.slice(0, 217).trim()}...` : clean;
  }

  return '';
}

function extractReadableActors(
  thread: ThreadCapture | undefined,
  participantsLabel: string,
  investigation: Investigation
): string {
  const rawLabel = (participantsLabel || '').trim();
  if (rawLabel && !/^(?:none|n\/a|unknown|general \/ operational|general \/ unattributed)$/i.test(rawLabel)) {
    return rawLabel;
  }

  const attributed = thread ? formatParticipantLabels(thread, investigation) : '';
  if (attributed !== 'General / Unattributed') {
    return attributed;
  }

  const text = thread?.readingPaneText || thread?.listRowSummary || '';
  const toMatch = text.match(/\bTo:\s*([^\n\r]{2,60})/i);
  const ccMatch = text.match(/\bCc:\s*([^\n\r]{2,60})/i);
  const parts: string[] = [];
  if (toMatch?.[1] && !/^[\uE000-\uF8FF]+$/.test(toMatch[1].trim())) {
    parts.push(`To: ${toMatch[1].trim().slice(0, 45)}`);
  }
  if (ccMatch?.[1] && !/^[\uE000-\uF8FF]+$/.test(ccMatch[1].trim())) {
    parts.push(`Cc: ${ccMatch[1].trim().slice(0, 45)}`);
  }

  if (parts.length > 0) return parts.join(' | ');
  if (thread?.subject?.startsWith('[External]')) return 'External & Internal Correspondents';
  return 'Operational / IT Correspondents';
}

function formatDateRange(thread: ThreadCapture): string {
  if (thread.earliestDate && thread.latestDate) {
    return thread.earliestDate === thread.latestDate
      ? thread.earliestDate
      : `${thread.earliestDate} to ${thread.latestDate}`;
  }
  return thread.latestDate || thread.earliestDate || inferReadableDate('', thread.subject, thread);
}

function formatParticipantLabels(
  thread: ThreadCapture,
  investigation: Investigation
): string {
  const byId = new Map(investigation.brief.participants.map((p) => [p.id, p]));
  const parts: string[] = [];
  for (const [id, channels] of Object.entries(thread.participantHits)) {
    const name = byId.get(id)?.name || id;
    parts.push(`${name} (${channels.join('/')})`);
  }
  return parts.join(', ') || 'General / Unattributed';
}

function buildFallbackThemes(investigation: Investigation): ThematicSection[] {
  const substantiveVerdicts = Object.values(investigation.triageVerdicts).filter(
    (v) => v.classification === 'DIRECT_EVIDENCE' || v.classification === 'RELEVANT_CONTEXT'
  );

  const excludedKeys = new Set(investigation.exclusionLog.map((e) => e.key));
  const candidateThreads = Object.values(investigation.threads)
    .filter((t) => !excludedKeys.has(t.key))
    .sort((a, b) => {
      const da = a.latestDate || a.earliestDate || '';
      const db = b.latestDate || b.earliestDate || '';
      return da.localeCompare(db) || a.key.localeCompare(b.key);
    });

  const groups = new Map<string, ThematicSection['findings']>();

  if (substantiveVerdicts.length > 0) {
    for (const verdict of substantiveVerdicts) {
      const thread = investigation.threads[verdict.key];
      const groupName = verdict.channelGroup || 'General / Operational';
      const list = groups.get(groupName) || [];
      list.push({
        key: verdict.key,
        date: thread ? formatDateRange(thread) : 'Undated',
        subject: thread?.subject || '(No Subject)',
        participantsLabel: thread ? formatParticipantLabels(thread, investigation) : groupName,
        summary: verdict.oneLineSummary || thread?.snippetWindow.slice(0, 180) || '',
        verbatimQuote: verdict.verbatimQuote || ''
      });
      groups.set(groupName, list);
    }
  } else {
    for (const thread of candidateThreads) {
      const firstHitId = Object.keys(thread.participantHits)[0];
      const participant = investigation.brief.participants.find((p) => p.id === firstHitId);
      const groupName = participant ? `${participant.name} (${participant.roleLabel})` : 'Unassigned / General';
      const list = groups.get(groupName) || [];
      list.push({
        key: thread.key,
        date: formatDateRange(thread),
        subject: thread.subject || '(No Subject)',
        participantsLabel: formatParticipantLabels(thread, investigation),
        summary: (thread.snippetWindow || thread.listRowSummary || thread.subject || '').slice(0, 220),
        verbatimQuote: ''
      });
      groups.set(groupName, list);
    }
  }

  return Array.from(groups.entries()).map(([title, findings]) => ({
    title,
    summary: `Chronological findings grouped under ${title} (${findings.length} thread(s)).`,
    threadKeys: findings.map((f) => f.key),
    findings: findings.sort((a, b) => a.date.localeCompare(b.date))
  }));
}

function buildDefaultDraft(
  investigation: Investigation,
  accounting: AuditAccounting,
  bundleDraft?: Partial<ReportBundle>
): Omit<
  ReportBundle,
  'executiveBriefingHtml' | 'technicalDossierMarkdown' | 'technicalDossierHtml'
> {
  const title = stripEmDashes(bundleDraft?.title || investigation.title || 'GRIPE Investigation Report');
  const generatedAt = bundleDraft?.generatedAt || new Date().toISOString();

  const executivePurpose = stripEmDashes(
    bundleDraft?.executivePurpose ||
      `This report reviews ${accounting.totalUniqueThreads} unique email threads captured across ${accounting.rawCaptureCount} search matches for "${investigation.brief.goal || 'General review'}". It isolates ${accounting.substantiveEvidenceCount} substantive items (${accounting.directEvidenceCount} Priority Warnings and ${accounting.relevantContextCount} Supporting Context records) while filtering out ${accounting.automatedNoiseCount + accounting.boilerplateNoiseCount} automated or non-substantive messages.`
  );

  const themes =
    bundleDraft?.themes && bundleDraft.themes.length > 0
      ? bundleDraft.themes
      : buildFallbackThemes(investigation);

  const defaultLeftBullets =
    investigation.attributionMatrix.some((r) => r.totalUniqueThreads > 0)
      ? investigation.attributionMatrix
          .filter((r) => r.totalUniqueThreads > 0)
          .slice(0, 5)
          .map(
            (row) =>
              `**${row.participant.name}** (${row.participant.roleLabel}): ${row.summaryProblemsAndImprovements}`
          )
      : themes.slice(0, 5).map((t) => `**${t.title}**: ${t.findings.length} documented thread(s).`);

  const defaultRightBullets = [
    `**Deduplication & Scope**: ${accounting.rawCaptureCount} raw search results consolidated into ${accounting.totalUniqueThreads} unique email threads.`,
    `**Noise Filtering**: ${accounting.automatedNoiseCount} Automated System Alerts and ${accounting.boilerplateNoiseCount} Non-Substantive Emails separated into the audit log.`,
    `**Evidence Coverage**: ${accounting.substantiveEvidenceCount} relevant records verified with ${accounting.unclassifiedCount} unclassified.`
  ];

  const overviewLeftTitle = stripEmDashes(
    bundleDraft?.overviewLeftTitle || 'Key Findings & Escalations'
  );
  const overviewLeftBullets = (
    bundleDraft?.overviewLeftBullets && bundleDraft.overviewLeftBullets.length > 0
      ? bundleDraft.overviewLeftBullets
      : defaultLeftBullets
  ).map(stripEmDashes);

  const overviewRightTitle = stripEmDashes(
    bundleDraft?.overviewRightTitle || 'Operational Context & Review Scope'
  );
  const overviewRightBullets = (
    bundleDraft?.overviewRightBullets && bundleDraft.overviewRightBullets.length > 0
      ? bundleDraft.overviewRightBullets
      : defaultRightBullets
  ).map(stripEmDashes);

  const defaultGlossary: GlossaryEntry[] = [
    {
      term: 'Priority Warning (Direct Evidence)',
      meaning: 'Emails documenting direct security warnings, active attacks, audit logs, or compliance failures.',
      whyItMatters: 'Highlights issues requiring immediate attention or formal management review.'
    },
    {
      term: 'Supporting Context',
      meaning: 'Corroborating operational correspondence, vendor updates, and system alerts.',
      whyItMatters: 'Shows timeline, remediation steps, and organizational environment around each risk.'
    },
    {
      term: 'Audit Exclusion Log',
      meaning: 'Routine vendor newsletters, parcel alerts, and automated notifications set aside cleanly.',
      whyItMatters: 'Ensures 100% of searched emails are accounted for with nothing silently ignored.'
    }
  ];

  const glossary =
    bundleDraft?.glossary && bundleDraft.glossary.length > 0
      ? bundleDraft.glossary
      : defaultGlossary;

  return {
    generatedAt,
    title,
    executivePurpose,
    overviewLeftTitle,
    overviewLeftBullets,
    overviewRightTitle,
    overviewRightBullets,
    glossary,
    themes
  };
}

const DOCUMENT_PAPER_CSS = `
  @page {
    size: A4 portrait;
    margin: 14mm 15mm 14mm 15mm;
  }
  :root {
    --navy: #1b2a4a;
    --ink: #0f172a;
    --body-ink: #1e293b;
    --slate: #334155;
    --muted: #64748b;
    --border: #cbd5e1;
    --bg-soft: #f8fafc;
    --bg-quote: #f1f5f9;
    --accent: #8b1e3f;
    --accent-soft: #fdf2f4;
    --blue: #1d4ed8;
    --blue-soft: #eff6ff;
    --amber: #b45309;
    --amber-soft: #fffbeb;
    --green: #15803d;
    --green-soft: #f0fdf4;
    --purple: #6b21a8;
    --purple-soft: #faf5ff;
  }
  * { box-sizing: border-box; }
  body {
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
    color: var(--body-ink);
    background: #e2e8f0;
    font-size: 13.5px;
    line-height: 1.52;
    margin: 0;
    padding: 20px 16px 32px;
  }
  .doc-toolbar {
    max-width: 1080px;
    margin: 0 auto 12px auto;
    padding: 8px 14px;
    background: #0f172a;
    color: #e2e8f0;
    border-radius: 6px;
    font-size: 12px;
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 10px;
    flex-wrap: wrap;
  }
  .doc-toolbar strong { color: #38bdf8; }
  .doc-page {
    max-width: 1080px;
    margin: 0 auto;
    background: #ffffff;
    padding: 28px 34px;
    border-radius: 6px;
    box-shadow: 0 6px 24px rgba(15, 23, 42, 0.12);
  }
  header.doc-header {
    border-bottom: 3px solid var(--navy);
    padding-bottom: 12px;
    margin-bottom: 16px;
  }
  header.doc-header h1 {
    font-size: 20px;
    color: var(--navy);
    margin: 0 0 8px 0;
    line-height: 1.25;
  }
  .meta-grid {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
    gap: 6px 16px;
    font-size: 12.2px;
    color: var(--slate);
  }
  .callout, .lead-box {
    background: var(--accent-soft);
    border-left: 4px solid var(--accent);
    border-top: 1px solid #f5d0da;
    border-right: 1px solid #f5d0da;
    border-bottom: 1px solid #f5d0da;
    padding: 11px 14px;
    margin: 12px 0 16px 0;
    border-radius: 0 6px 6px 0;
    font-size: 13px;
    break-inside: avoid;
  }
  .callout.note {
    background: var(--blue-soft);
    border-left-color: var(--blue);
    border-top-color: #bfdbfe;
    border-right-color: #bfdbfe;
    border-bottom-color: #bfdbfe;
  }
  .two-col {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 12px;
    margin: 12px 0 16px 0;
  }
  .summary-cards {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
    gap: 11px;
    margin: 12px 0 18px 0;
  }
  .panel, .card {
    border: 1px solid var(--border);
    border-radius: 6px;
    padding: 11px 13px;
    background: var(--bg-soft);
    break-inside: avoid;
  }
  .panel h3, .card h3 {
    margin: 0 0 7px 0;
    font-size: 13.5px;
    color: var(--navy);
    border-bottom: 1px solid var(--border);
    padding-bottom: 4px;
  }
  .panel ul {
    margin: 0;
    padding-left: 18px;
    font-size: 12.4px;
  }
  .panel li { margin-bottom: 5px; }
  .card p {
    margin: 0;
    font-size: 12.2px;
    color: var(--slate);
  }
  h2 {
    font-size: 16px;
    color: var(--navy);
    margin: 22px 0 8px 0;
    padding-bottom: 4px;
    border-bottom: 2px solid var(--border);
    page-break-after: avoid;
  }
  p.theme-intro {
    margin: 0 0 9px 0;
    font-size: 12.8px;
    color: var(--slate);
  }
  table {
    width: 100%;
    border-collapse: collapse;
    margin: 8px 0 16px 0;
    font-size: 12.2px;
  }
  th, td {
    border: 1px solid var(--border);
    padding: 7px 9px;
    text-align: left;
    vertical-align: top;
    word-break: break-word;
  }
  th {
    background: var(--navy);
    color: #ffffff;
    font-weight: 600;
    font-size: 11.6px;
  }
  tr:nth-child(even) td { background: #f8fafc; }
  tr { break-inside: avoid; }
  blockquote.verbatim {
    margin: 6px 0 2px 0;
    padding: 5px 9px;
    background: var(--bg-quote);
    border-left: 3px solid var(--navy);
    font-style: italic;
    color: var(--ink);
    font-size: 11.8px;
  }
  .tag, .badge {
    display: inline-block;
    padding: 2px 7px;
    border-radius: 4px;
    font-size: 10.5px;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.02em;
    white-space: nowrap;
  }
  .tag-website, .badge-owner { background: var(--accent-soft); color: var(--accent); border: 1px solid #f5c2cd; }
  .tag-internal, .badge-mgmt { background: var(--blue-soft); color: var(--blue); border: 1px solid #bfdbfe; }
  .badge-vendor { background: var(--amber-soft); color: var(--amber); border: 1px solid #fde68a; }
  .badge-reply { background: var(--green-soft); color: var(--green); border: 1px solid #bbf7d0; }
  .badge-audit { background: var(--purple-soft); color: var(--purple); border: 1px solid #e9d5ff; }
  .sub-meta {
    display: block;
    margin-top: 3px;
    font-size: 11px;
    color: var(--muted);
  }
  code {
    font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    font-size: 0.88em;
    background: #eef2f7;
    color: #0f172a;
    padding: 1px 4px;
    border-radius: 3px;
  }
  details.excerpt {
    margin-top: 6px;
    font-size: 11.5px;
    color: var(--slate);
  }
  details.excerpt summary {
    cursor: pointer;
    font-weight: 600;
    color: var(--blue);
  }
  details.excerpt pre {
    margin: 5px 0 0 0;
    padding: 7px 9px;
    background: #f8fafc;
    border: 1px solid var(--border);
    border-radius: 4px;
    white-space: pre-wrap;
    font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    font-size: 11px;
    line-height: 1.4;
    color: var(--ink);
  }
  footer.doc-foot {
    margin-top: 16px;
    padding-top: 8px;
    border-top: 1px solid var(--border);
    font-size: 11.2px;
    color: var(--muted);
  }
  @media (max-width: 820px) {
    .two-col { grid-template-columns: 1fr; }
    .doc-page { padding: 18px 16px; }
  }
  @media print {
    body {
      background: #ffffff !important;
      padding: 0 !important;
      font-size: 9.8pt;
      line-height: 1.4;
    }
    .no-print { display: none !important; }
    .doc-page {
      max-width: none !important;
      box-shadow: none !important;
      padding: 0 !important;
      border-radius: 0 !important;
    }
    table { font-size: 8.6pt; }
    th, td { padding: 4px 6px; }
    tr, .panel, .card, .callout, .lead-box { break-inside: avoid; }
  }
`;

/**
 * Renders the non-technical, plain-English Executive Briefing HTML report for management/stakeholders.
 */
export function renderExecutiveBriefingHtml(
  investigation: Investigation,
  accounting: AuditAccounting,
  bundleDraft?: Partial<ReportBundle>
): string {
  const data = buildDefaultDraft(investigation, accounting, bundleDraft);
  const maps = buildRefIndexMaps(investigation, data.themes);

  const cleanPurpose = replaceRawKeysInText(data.executivePurpose, 'strip', maps);
  const cleanLeftBullets = data.overviewLeftBullets.map((b) =>
    replaceRawKeysInText(b, 'strip', maps)
  );
  const cleanRightBullets = data.overviewRightBullets.map((b) =>
    replaceRawKeysInText(b, 'strip', maps)
  );

  const glossaryRows = data.glossary
    .map(
      (g) => `<tr>
        <td><strong>${formatInlineMarkdownHtml(g.term)}</strong></td>
        <td>${formatInlineMarkdownHtml(replaceRawKeysInText(g.meaning, 'strip', maps))}</td>
        <td>${formatInlineMarkdownHtml(replaceRawKeysInText(g.whyItMatters, 'strip', maps))}</td>
      </tr>`
    )
    .join('\n');

  const themeSectionsHtml = data.themes
    .map((theme, idx) => {
      const sortedFindings = [...theme.findings].sort((a, b) => {
        const da = inferReadableDate(a.date, a.subject, investigation.threads[a.key]);
        const db = inferReadableDate(b.date, b.subject, investigation.threads[b.key]);
        return da.localeCompare(db);
      });

      const rows = sortedFindings
        .map((f) => {
          const thread = investigation.threads[f.key];
          const verdict = investigation.triageVerdicts[f.key];
          const isDirect = verdict?.classification === 'DIRECT_EVIDENCE';
          const priorityBadge = isDirect
            ? '<span class="tag tag-website">Direct Warning</span>'
            : '<span class="tag tag-internal">Context</span>';
          const displayDate = inferReadableDate(f.date, f.subject, thread);
          const displaySubject = cleanSubjectForBriefing(f.subject);
          const displayActors = extractReadableActors(thread, f.participantsLabel, investigation);
          const displaySummary = replaceRawKeysInText(f.summary, 'strip', maps);
          const distinctQuote = cleanVerbatimQuote(f.verbatimQuote, f.subject, thread);

          return `<tr>
            <td style="width: 13%;"><strong>${escapeHtml(displayDate)}</strong></td>
            <td style="width: 13%;">${priorityBadge}</td>
            <td style="width: 31%;"><strong>${escapeHtml(displaySubject)}</strong><span class="sub-meta">${escapeHtml(displayActors)}</span></td>
            <td style="width: 43%;">${formatInlineMarkdownHtml(displaySummary)}${
              distinctQuote
                ? `<blockquote class="verbatim">"${escapeHtml(distinctQuote)}"</blockquote>`
                : ''
            }</td>
          </tr>`;
        })
        .join('\n');

      const themeIntro = replaceRawKeysInText(theme.summary || '', 'strip', maps);
      return `<h2>Part ${idx + 1}: ${escapeHtml(theme.title)}</h2>
      ${themeIntro ? `<p class="theme-intro">${formatInlineMarkdownHtml(themeIntro)}</p>` : ''}
      <table>
        <thead>
          <tr>
            <th>Date</th>
            <th>Priority</th>
            <th>Email Subject &amp; People Involved</th>
            <th>Plain-English Summary &amp; Key Evidence</th>
          </tr>
        </thead>
        <tbody>
          ${rows || '<tr><td colspan="4">No findings recorded in this section.</td></tr>'}
        </tbody>
      </table>`;
    })
    .join('\n');

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <title>Executive Briefing: ${escapeHtml(data.title)}</title>
  <style>${DOCUMENT_PAPER_CSS}</style>
</head>
<body>
  <div class="doc-toolbar no-print">
    <div><strong>Executive Briefing (Non-Technical Summary)</strong> · Ready for management review</div>
    <div>Press <strong>Ctrl+P</strong> (or <strong>Cmd+P</strong>) to Print or Save as PDF</div>
  </div>

  <div class="doc-page">
    <header class="doc-header">
      <h1>Executive Briefing: ${escapeHtml(data.title)}</h1>
      <div class="meta-grid">
        <div><strong>Investigation Focus:</strong> ${escapeHtml(investigation.brief.goal || 'General review')}</div>
        <div><strong>Date Prepared:</strong> ${escapeHtml(data.generatedAt.slice(0, 10))}</div>
        <div><strong>Review Scope:</strong> ${accounting.substantiveEvidenceCount} Key Findings (${accounting.directEvidenceCount} Priority Warnings, ${accounting.relevantContextCount} Context) from ${accounting.totalUniqueThreads} Emails Reviewed</div>
      </div>
    </header>

    <div class="lead-box">
      <strong>Purpose of This Briefing:</strong> ${formatInlineMarkdownHtml(cleanPurpose)}
    </div>

    <div class="two-col">
      <div class="panel">
        <h3>${escapeHtml(data.overviewLeftTitle)}</h3>
        <ul>
          ${cleanLeftBullets.map((b) => `<li>${formatInlineMarkdownHtml(b)}</li>`).join('\n')}
        </ul>
      </div>
      <div class="panel">
        <h3>${escapeHtml(data.overviewRightTitle)}</h3>
        <ul>
          ${cleanRightBullets.map((b) => `<li>${formatInlineMarkdownHtml(b)}</li>`).join('\n')}
        </ul>
      </div>
    </div>

    <h2>Plain-English Glossary</h2>
    <table>
      <thead>
        <tr>
          <th style="width: 24%;">Term Used</th>
          <th style="width: 42%;">Plain-English Meaning</th>
          <th style="width: 34%;">Why It Matters</th>
        </tr>
      </thead>
      <tbody>
        ${glossaryRows}
      </tbody>
    </table>

    ${themeSectionsHtml}

    <footer class="doc-foot">
      <strong>Completeness Summary:</strong> ${accounting.totalUniqueThreads} unique emails reviewed across this investigation (${accounting.substantiveEvidenceCount} substantive items highlighted above; ${accounting.automatedNoiseCount + accounting.boilerplateNoiseCount} automated alerts and unrelated correspondence set aside). Full thread keys and attribution tables appear in the companion <em>Technical Dossier</em>.
    </footer>
  </div>
</body>
</html>`;
}

/**
 * Renders the forensic Technical Dossier in Markdown with short #001 references plus a full key appendix.
 */
export function renderTechnicalDossierMarkdown(
  investigation: Investigation,
  accounting: AuditAccounting,
  bundleDraft?: Partial<ReportBundle>
): string {
  const data = buildDefaultDraft(investigation, accounting, bundleDraft);
  const maps = buildRefIndexMaps(investigation, data.themes);
  const lines: string[] = [];

  lines.push(`# Technical Dossier: ${data.title}`);
  lines.push('');
  lines.push(`- **Generated:** ${data.generatedAt}`);
  lines.push(`- **Investigation Goal:** ${investigation.brief.goal || 'General investigation'}`);
  lines.push(`- **Keywords Swept:** ${investigation.brief.keywords.join(', ') || 'None'}`);
  lines.push('');
  lines.push('## Executive Accounting');
  lines.push('');
  lines.push(
    `**${accounting.rawCaptureCount} Raw Captures -> ${accounting.totalUniqueThreads} Unique Threads = ${accounting.substantiveEvidenceCount} Substantive (${accounting.directEvidenceCount} Direct + ${accounting.relevantContextCount} Context) + ${accounting.automatedNoiseCount} Automated Noise + ${accounting.boilerplateNoiseCount} Boilerplate Noise + ${accounting.unclassifiedCount} Unclassified**`
  );
  lines.push('');
  lines.push(`- **List-Row Only (PaneLen 0):** ${accounting.listRowOnlyCount}`);
  lines.push(`- **Audit Equation Balanced:** ${accounting.isBalanced ? 'YES' : 'NO'}`);
  lines.push('');
  lines.push('## 1. Participant Attribution Matrix (From / To / Cc / Body)');
  lines.push('');
  lines.push('| Participant & Role | From: | To: | Cc: | Body Mentions | Total & Summary |');
  lines.push('|---|---|---|---|---|---|');

  if (investigation.attributionMatrix.length === 0) {
    lines.push('| None configured | - | - | - | - | 0 |');
  } else {
    for (const row of investigation.attributionMatrix) {
      const fmtRefs = (refs: typeof row.fromThreads) =>
        refs.length
          ? refs
              .map((r) => `${resolveRefLabel(r.key, maps)} (${inferReadableDate(r.date, r.subject, investigation.threads[r.key])})`)
              .join('; ')
          : '-';
      const who = `**${row.participant.name}** (${row.participant.roleLabel}${row.participant.email ? `, ${row.participant.email}` : ''})`;
      lines.push(
        `| ${who} | ${fmtRefs(row.fromThreads)} | ${fmtRefs(row.toThreads)} | ${fmtRefs(row.ccThreads)} | ${fmtRefs(row.bodyMentionThreads)} | ${row.totalUniqueThreads} thread(s): ${row.summaryProblemsAndImprovements} |`
      );
    }
  }

  lines.push('');
  lines.push('## 2. Thematic Verbatim Evidence Chains');
  lines.push('');

  for (const theme of data.themes) {
    lines.push(`### ${theme.title}`);
    if (theme.summary) {
      lines.push(replaceRawKeysInText(theme.summary, 'short_ref', maps));
    }
    lines.push('');
    for (const finding of theme.findings) {
      const thread = investigation.threads[finding.key];
      const ref = resolveRefLabel(finding.key, maps);
      const displayDate = inferReadableDate(finding.date, finding.subject, thread);
      const cleanSummary = replaceRawKeysInText(finding.summary, 'short_ref', maps);
      const quote = cleanVerbatimQuote(finding.verbatimQuote, finding.subject, thread);
      lines.push(
        `- **${ref} ${finding.subject}** (${displayDate}, Source: ${thread?.captureSource || 'reading_pane'})`
      );
      lines.push(`  - **Participants:** ${extractReadableActors(thread, finding.participantsLabel, investigation)}`);
      lines.push(`  - **Summary:** ${cleanSummary}`);
      if (quote) {
        lines.push(`  - **Verbatim Quote:** "${quote}"`);
      }
      if (thread?.matchedKeywords.length) {
        lines.push(`  - **Matched Keywords:** ${thread.matchedKeywords.join(', ')}`);
      }
    }
    lines.push('');
  }

  lines.push('## 3. Complete Exclusion Log');
  lines.push('');
  lines.push('| Ref | Subject | Dates | Source | Category | Reason |');
  lines.push('|---|---|---|---|---|---|');

  if (investigation.exclusionLog.length === 0) {
    lines.push('| - | None | - | - | - | No excluded threads |');
  } else {
    for (const entry of investigation.exclusionLog) {
      const ref = maps.exclusionRefByKey.get(entry.key) || compactKeyLabel(entry.key);
      const dates =
        entry.earliestDate && entry.latestDate && entry.earliestDate !== entry.latestDate
          ? `${entry.earliestDate} to ${entry.latestDate}`
          : entry.latestDate ||
            entry.earliestDate ||
            inferReadableDate('', entry.subject, investigation.threads[entry.key]);
      lines.push(
        `| ${ref} | ${entry.subject.replace(/\|/g, '/')} | ${dates} | ${entry.captureSource} | ${entry.category} | ${entry.reason.replace(/\|/g, '/')} |`
      );
    }
  }

  lines.push('');
  lines.push('## 4. Thread Reference Provenance Index');
  lines.push('');
  lines.push('| Ref | Verbatim Thread Key | Subject |');
  lines.push('|---|---|---|');
  for (const item of maps.orderedEvidenceEntries) {
    const subj = (item.thread?.subject || '(No Subject)').replace(/\|/g, '/');
    lines.push(`| ${item.ref} | \`${item.key}\` | ${subj} |`);
  }
  for (const item of maps.orderedExclusionEntries) {
    lines.push(`| ${item.ref} | \`${item.key}\` | ${item.subject.replace(/\|/g, '/')} |`);
  }

  return stripEmDashes(lines.join('\n'));
}

/**
 * Renders the forensic Technical Dossier HTML report with short #001 refs, attribution, body excerpts, and audit ledger.
 */
export function renderTechnicalDossierHtml(
  investigation: Investigation,
  accounting: AuditAccounting,
  bundleDraft?: Partial<ReportBundle>
): string {
  const data = buildDefaultDraft(investigation, accounting, bundleDraft);
  const maps = buildRefIndexMaps(investigation, data.themes);

  const captureSourceBadge = (source: string | undefined): string => {
    if (source === 'api') return '<span class="badge badge-reply">API + Pane</span>';
    if (source === 'list_row_only') return '<span class="badge badge-vendor">List-Row Only</span>';
    return '<span class="badge badge-audit">Reading Pane</span>';
  };

  const attributionRows = investigation.attributionMatrix.length
    ? investigation.attributionMatrix
        .map((row) => {
          const fmtRefs = (refs: typeof row.fromThreads) =>
            refs.length
              ? refs
                  .map((r) => {
                    const ref = resolveRefLabel(r.key, maps);
                    const date = inferReadableDate(r.date, r.subject, investigation.threads[r.key]);
                    return `<div><code>${escapeHtml(ref)}</code> (${escapeHtml(date)})<span class="sub-meta">${escapeHtml(r.subject)}</span></div>`;
                  })
                  .join('')
              : '<span class="sub-meta">None</span>';
          return `<tr>
            <td><strong>${escapeHtml(row.participant.name)}</strong><span class="sub-meta">${escapeHtml(row.participant.roleLabel)}${row.participant.email ? ` · ${escapeHtml(row.participant.email)}` : ''}</span></td>
            <td>${fmtRefs(row.fromThreads)}</td>
            <td>${fmtRefs(row.toThreads)}</td>
            <td>${fmtRefs(row.ccThreads)}</td>
            <td>${fmtRefs(row.bodyMentionThreads)}</td>
            <td><strong>${row.totalUniqueThreads}</strong><span class="sub-meta">${escapeHtml(row.summaryProblemsAndImprovements)}</span></td>
          </tr>`;
        })
        .join('\n')
    : '<tr><td colspan="6">No tracked Participants configured in Investigation Brief.</td></tr>';

  const glossaryRows = data.glossary
    .map(
      (g) => `<tr>
        <td><strong>${formatInlineMarkdownHtml(g.term)}</strong></td>
        <td>${formatInlineMarkdownHtml(replaceRawKeysInText(g.meaning, 'short_ref', maps))}</td>
        <td>${formatInlineMarkdownHtml(replaceRawKeysInText(g.whyItMatters, 'short_ref', maps))}</td>
      </tr>`
    )
    .join('\n');

  const themesHtml = data.themes
    .map((theme, idx) => {
      const sorted = [...theme.findings].sort((a, b) => {
        const da = inferReadableDate(a.date, a.subject, investigation.threads[a.key]);
        const db = inferReadableDate(b.date, b.subject, investigation.threads[b.key]);
        return da.localeCompare(db);
      });

      const rows = sorted
        .map((f) => {
          const thread = investigation.threads[f.key];
          const verdict = investigation.triageVerdicts[f.key];
          const ref = resolveRefLabel(f.key, maps);
          const date = inferReadableDate(f.date, f.subject, thread);
          const isDirect = verdict?.classification === 'DIRECT_EVIDENCE';
          const classBadge = isDirect
            ? '<span class="badge badge-owner">DIRECT_EVIDENCE</span>'
            : '<span class="badge badge-mgmt">RELEVANT_CONTEXT</span>';
          const keywords = thread?.matchedKeywords.length
            ? `<span class="sub-meta">Keywords: <code>${escapeHtml(thread.matchedKeywords.join(', '))}</code></span>`
            : '';
          const actors = extractReadableActors(thread, f.participantsLabel, investigation);
          const cleanSummary = replaceRawKeysInText(f.summary, 'short_ref', maps);
          const quote = cleanVerbatimQuote(f.verbatimQuote, f.subject, thread);
          const excerptRaw = stripEmDashes(
            (thread?.cleanBodyText || thread?.snippetWindow || thread?.listRowSummary || '').trim()
          );
          const showExcerpt =
            excerptRaw && normalizeForCompare(excerptRaw) !== normalizeForCompare(f.subject);
          const termsHtml = verdict?.complianceTerms.length
            ? `<span class="sub-meta">Terms: ${escapeHtml(verdict.complianceTerms.join(', '))}</span>`
            : '';

          return `<tr>
            <td style="width: 14%;"><strong>${escapeHtml(ref)}</strong><br /><strong>${escapeHtml(date)}</strong><div style="margin-top:4px;">${captureSourceBadge(thread?.captureSource)}</div></td>
            <td style="width: 28%;"><strong>${escapeHtml(f.subject || '(No Subject)')}</strong><span class="sub-meta">Actors: ${escapeHtml(actors)}</span>${keywords}<span class="sub-meta">ID: <code>${escapeHtml(compactKeyLabel(f.key))}</code></span></td>
            <td style="width: 42%;">${formatInlineMarkdownHtml(cleanSummary)}${
              quote ? `<blockquote class="verbatim">"${escapeHtml(quote)}"</blockquote>` : ''
            }${
              showExcerpt
                ? `<details class="excerpt"><summary>Captured Body / List Excerpt</summary><pre>${escapeHtml(excerptRaw.slice(0, 750))}</pre></details>`
                : ''
            }</td>
            <td style="width: 16%;">${classBadge}${termsHtml}</td>
          </tr>`;
        })
        .join('\n');

      const themeIntro = replaceRawKeysInText(theme.summary || '', 'short_ref', maps);
      return `<h2>3.${idx + 1} ${escapeHtml(theme.title)} (${sorted.length})</h2>
      ${themeIntro ? `<p class="theme-intro">${formatInlineMarkdownHtml(themeIntro)}</p>` : ''}
      <table>
        <thead>
          <tr>
            <th>Ref, Date &amp; Source</th>
            <th>Subject, Actors &amp; Keywords</th>
            <th>Technical Analysis &amp; Verbatim Evidence</th>
            <th>Triage Verdict</th>
          </tr>
        </thead>
        <tbody>
          ${rows || '<tr><td colspan="4">No findings recorded in this theme.</td></tr>'}
        </tbody>
      </table>`;
    })
    .join('\n');

  const exclusionRows = investigation.exclusionLog.length
    ? investigation.exclusionLog
        .map((e) => {
          const ref = maps.exclusionRefByKey.get(e.key) || compactKeyLabel(e.key);
          const dates =
            e.earliestDate && e.latestDate && e.earliestDate !== e.latestDate
              ? `${e.earliestDate} to ${e.latestDate}`
              : e.latestDate ||
                e.earliestDate ||
                inferReadableDate('', e.subject, investigation.threads[e.key]);
          const catBadge =
            e.category === 'AUTOMATED_NOISE'
              ? '<span class="badge badge-vendor">AUTOMATED_NOISE</span>'
              : '<span class="badge badge-audit">BOILERPLATE_NOISE</span>';
          return `<tr>
            <td><strong>${escapeHtml(ref)}</strong><span class="sub-meta"><code>${escapeHtml(compactKeyLabel(e.key))}</code></span></td>
            <td><strong>${escapeHtml(e.subject)}</strong><span class="sub-meta">kw: ${escapeHtml(e.matchedKeywords.join(', ') || 'none')}</span></td>
            <td>${escapeHtml(dates)}</td>
            <td>${captureSourceBadge(e.captureSource)}</td>
            <td>${catBadge}<span class="sub-meta">${escapeHtml(e.reason)}</span></td>
          </tr>`;
        })
        .join('\n')
    : '<tr><td colspan="5">No threads excluded.</td></tr>';

  const keyIndexRows = [
    ...maps.orderedEvidenceEntries.map((item) => ({
      ref: item.ref,
      key: item.key,
      subject: item.thread?.subject || '(No Subject)'
    })),
    ...maps.orderedExclusionEntries.map((item) => ({
      ref: item.ref,
      key: item.key,
      subject: item.subject
    }))
  ]
    .map(
      (r) => `<tr>
        <td><strong>${escapeHtml(r.ref)}</strong></td>
        <td><code>${escapeHtml(r.key)}</code></td>
        <td>${escapeHtml(r.subject)}</td>
      </tr>`
    )
    .join('\n');

  const activeAttributionCount = investigation.attributionMatrix.filter(
    (r) => r.totalUniqueThreads > 0
  ).length;
  const openExclusionsAttr = investigation.exclusionLog.length <= 20 ? ' open' : '';

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <title>Technical Dossier: ${escapeHtml(data.title)}</title>
  <style>${DOCUMENT_PAPER_CSS}</style>
</head>
<body>
  <div class="doc-toolbar no-print">
    <div><strong>Technical Dossier (Forensic &amp; Engineering Audit)</strong> · Full citation &amp; exclusion provenance</div>
    <div>Press <strong>Ctrl+P</strong> (or <strong>Cmd+P</strong>) to Print or Save as PDF</div>
  </div>

  <div class="doc-page">
    <header class="doc-header">
      <h1>Technical Dossier: ${escapeHtml(data.title)}</h1>
      <div class="meta-grid">
        <div><strong>Investigation Goal:</strong> ${escapeHtml(investigation.brief.goal || 'General investigation')}</div>
        <div><strong>Generated:</strong> ${escapeHtml(data.generatedAt.slice(0, 19).replace('T', ' '))} UTC</div>
        <div><strong>Keywords Swept:</strong> ${escapeHtml(investigation.brief.keywords.join(', ') || 'None')}</div>
        <div><strong>Audit Accounting:</strong> ${accounting.isBalanced ? '100% Balanced (Zero Silent Drops)' : 'Check Accounting'}</div>
      </div>
    </header>

    <div class="callout">
      <strong>Audit Scope &amp; Purpose:</strong> ${formatInlineMarkdownHtml(replaceRawKeysInText(data.executivePurpose, 'short_ref', maps))}
    </div>

    <div class="callout note">
      <strong>Deduplication &amp; Capture Accounting:</strong> Swept ${accounting.rawCaptureCount} raw DOM/API matches consolidated into <strong>${accounting.totalUniqueThreads}</strong> unique threads (${accounting.listRowOnlyCount} preserved via list-row fallback at <code>PaneLen: 0</code>). Tracked Participant mode: <code>${escapeHtml(investigation.brief.participantMode)}</code>.
    </div>

    <div class="summary-cards">
      <div class="card">
        <h3>1. Raw -> Unique Deduplication</h3>
        <p><strong>${accounting.rawCaptureCount}</strong> raw hits -> <strong>${accounting.totalUniqueThreads}</strong> unique conversations across ${investigation.sweeps.length} sweep(s).</p>
      </div>
      <div class="card">
        <h3>2. Verified Evidence Pool</h3>
        <p><strong>${accounting.substantiveEvidenceCount}</strong> substantive items: <strong>${accounting.directEvidenceCount}</strong> Direct Evidence + <strong>${accounting.relevantContextCount}</strong> Relevant Context.</p>
      </div>
      <div class="card">
        <h3>3. Participant Attribution</h3>
        <p><strong>${investigation.attributionMatrix.length}</strong> tracked participant(s) audited (${activeAttributionCount} matched across From/To/Cc/Body).</p>
      </div>
      <div class="card">
        <h3>4. Exclusion Audit Balance</h3>
        <p><strong>${accounting.automatedNoiseCount}</strong> Automated + <strong>${accounting.boilerplateNoiseCount}</strong> Boilerplate logged (<strong>${accounting.unclassifiedCount}</strong> unclassified).</p>
      </div>
    </div>

    <h2>1. Participant Attribution Matrix (From / To / Cc / Body)</h2>
    <table>
      <thead>
        <tr>
          <th>Participant &amp; Role</th>
          <th>From:</th>
          <th>To:</th>
          <th>Cc:</th>
          <th>Body Mentions</th>
          <th>Total &amp; Summary</th>
        </tr>
      </thead>
      <tbody>
        ${attributionRows}
      </tbody>
    </table>

    <h2>2. Technical &amp; Regulatory Glossary</h2>
    <table>
      <thead>
        <tr>
          <th style="width: 24%;">Term</th>
          <th style="width: 42%;">Meaning</th>
          <th style="width: 34%;">Operational / Audit Impact</th>
        </tr>
      </thead>
      <tbody>
        ${glossaryRows}
      </tbody>
    </table>

    ${themesHtml}

    <h2>4. Complete Audit Exclusion Log (${investigation.exclusionLog.length} items)</h2>
    <details class="excerpt"${openExclusionsAttr}>
      <summary>Expand Exclusion Ledger (${accounting.automatedNoiseCount} Automated Noise + ${accounting.boilerplateNoiseCount} Boilerplate Noise)</summary>
      <table>
        <thead>
          <tr>
            <th style="width: 12%;">Ref &amp; ID</th>
            <th style="width: 30%;">Subject &amp; Keywords</th>
            <th style="width: 14%;">Dates</th>
            <th style="width: 14%;">Source</th>
            <th style="width: 30%;">Category &amp; Exclusion Reason</th>
          </tr>
        </thead>
        <tbody>
          ${exclusionRows}
        </tbody>
      </table>
    </details>

    <h2>5. Thread Reference Provenance Index</h2>
    <details class="excerpt">
      <summary>Show Full OWA Conversation IDs for All ${maps.orderedEvidenceEntries.length + maps.orderedExclusionEntries.length} Threads</summary>
      <table>
        <thead>
          <tr>
            <th style="width: 10%;">Ref</th>
            <th style="width: 48%;">Verbatim OWA Thread Key</th>
            <th style="width: 42%;">Subject</th>
          </tr>
        </thead>
        <tbody>
          ${keyIndexRows || '<tr><td colspan="3">No threads indexed.</td></tr>'}
        </tbody>
      </table>
    </details>

    <footer class="doc-foot">
      Generated by GRIPE Technical Dossier Renderer · ${accounting.totalUniqueThreads} unique threads verified (${accounting.isBalanced ? '100% balanced' : 'unbalanced'}).
    </footer>
  </div>
</body>
</html>`;
}

export function buildCompleteReportBundle(
  investigation: Investigation,
  accounting: AuditAccounting,
  bundleDraft?: Partial<ReportBundle>
): ReportBundle {
  const base = buildDefaultDraft(investigation, accounting, bundleDraft);
  const executiveBriefingHtml = renderExecutiveBriefingHtml(investigation, accounting, base);
  const technicalDossierMarkdown =
    bundleDraft?.technicalDossierMarkdown &&
    bundleDraft.technicalDossierMarkdown.includes('## Executive Accounting')
      ? stripEmDashes(bundleDraft.technicalDossierMarkdown)
      : renderTechnicalDossierMarkdown(investigation, accounting, base);
  const technicalDossierHtml = renderTechnicalDossierHtml(investigation, accounting, base);

  return {
    ...base,
    executiveBriefingHtml,
    technicalDossierMarkdown,
    technicalDossierHtml
  };
}
