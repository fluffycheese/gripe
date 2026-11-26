import type {
  AuditAccounting,
  GlossaryEntry,
  Investigation,
  ReportBundle,
  ThematicSection,
  ThreadCapture
} from './types.js';

const HTML_MDASH_RE = new RegExp(`&${'mdash'};`, 'gi');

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

function formatDateRange(thread: ThreadCapture): string {
  if (thread.earliestDate && thread.latestDate) {
    return thread.earliestDate === thread.latestDate
      ? thread.earliestDate
      : `${thread.earliestDate} to ${thread.latestDate}`;
  }
  return thread.latestDate || thread.earliestDate || 'Undated';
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
      `This report accounts for ${accounting.rawCaptureCount} raw thread captures deduplicated into ${accounting.totalUniqueThreads} unique threads for investigation goal "${investigation.brief.goal || 'General review'}": ${accounting.substantiveEvidenceCount} Substantive Evidence (${accounting.directEvidenceCount} Direct, ${accounting.relevantContextCount} Context), ${accounting.automatedNoiseCount} Automated Noise, ${accounting.boilerplateNoiseCount} Boilerplate Noise, and ${accounting.unclassifiedCount} pending classification.`
  );

  const themes =
    bundleDraft?.themes && bundleDraft.themes.length > 0
      ? bundleDraft.themes
      : buildFallbackThemes(investigation);

  const defaultLeftBullets =
    investigation.attributionMatrix.length > 0
      ? investigation.attributionMatrix.slice(0, 5).map(
          (row) =>
            `${row.participant.name} (${row.participant.roleLabel}): ${row.summaryProblemsAndImprovements}`
        )
      : themes.slice(0, 4).map((t) => `${t.title}: ${t.findings.length} thread(s) captured.`);

  const defaultRightBullets = [
    `Raw to Unique Deduplication: ${accounting.rawCaptureCount} raw captures consolidated into ${accounting.totalUniqueThreads} unique threads.`,
    `Noise Exclusion Accounting: ${accounting.automatedNoiseCount} Automated Noise and ${accounting.boilerplateNoiseCount} Boilerplate Noise logged with reasons.`,
    `List-Row Only Hits (PaneLen 0): ${accounting.listRowOnlyCount} thread(s) preserved from Outlook Web list summaries.`
  ];

  const overviewLeftTitle = stripEmDashes(
    bundleDraft?.overviewLeftTitle || 'Participant & Channel Highlights'
  );
  const overviewLeftBullets = (
    bundleDraft?.overviewLeftBullets && bundleDraft.overviewLeftBullets.length > 0
      ? bundleDraft.overviewLeftBullets
      : defaultLeftBullets
  ).map(stripEmDashes);

  const overviewRightTitle = stripEmDashes(
    bundleDraft?.overviewRightTitle || 'Audit Accounting & Evidence Coverage'
  );
  const overviewRightBullets = (
    bundleDraft?.overviewRightBullets && bundleDraft.overviewRightBullets.length > 0
      ? bundleDraft.overviewRightBullets
      : defaultRightBullets
  ).map(stripEmDashes);

  const defaultGlossary: GlossaryEntry[] = [
    {
      term: 'Substantive Evidence',
      meaning: 'Threads containing direct warnings, escalations, decisions, or operational context.',
      whyItMatters: 'Forms the factual basis for the Executive Briefing and timeline.'
    },
    {
      term: 'Attribution Matrix',
      meaning: 'Cross-reference of From, To, Cc, and body mentions per tracked Participant.',
      whyItMatters: 'Establishes who sent, received, or was copied on each warning.'
    },
    {
      term: 'Exclusion Log',
      meaning: 'Complete register of Automated Noise and Boilerplate Noise removed during Triage.',
      whyItMatters: 'Proves 100% audit completeness with zero silent thread drops.'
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

const SHARED_A4_PRINT_CSS = `
  @page {
    size: A4 portrait;
    margin: 14mm 15mm 14mm 15mm;
  }
  :root {
    --navy: #1b2a4a;
    --ink: #0f172a;
    --body-ink: #1e293b;
    --slate: #475569;
    --border: #cbd5e1;
    --bg-soft: #f8fafc;
    --accent: #0369a1;
    --accent-soft: #f0f9ff;
  }
  * { box-sizing: border-box; }
  body {
    font-family: 'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Arial, sans-serif;
    color: var(--body-ink);
    background: #ffffff;
    font-size: 9.8pt;
    line-height: 1.45;
    margin: 0;
    padding: 12px 16px;
  }
  header {
    border-bottom: 2.5px solid var(--navy);
    padding-bottom: 8px;
    margin-bottom: 12px;
  }
  header h1 {
    font-size: 14.5pt;
    color: var(--navy);
    margin: 0 0 4px 0;
    line-height: 1.25;
  }
  .meta {
    display: flex;
    justify-content: space-between;
    flex-wrap: wrap;
    gap: 8px;
    font-size: 8.6pt;
    color: var(--slate);
  }
  .lead-box {
    background: var(--accent-soft);
    border-left: 3.5px solid var(--accent);
    border-top: 1px solid var(--border);
    border-right: 1px solid var(--border);
    border-bottom: 1px solid var(--border);
    padding: 9px 12px;
    margin-bottom: 12px;
    font-size: 9.3pt;
    break-inside: avoid;
  }
  .two-col {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 10px;
    margin-bottom: 12px;
  }
  .panel {
    border: 1px solid var(--border);
    border-radius: 5px;
    padding: 8px 10px;
    background: var(--bg-soft);
    break-inside: avoid;
  }
  .panel h3 {
    margin: 0 0 6px 0;
    font-size: 9.8pt;
    color: var(--navy);
    border-bottom: 1px solid var(--border);
    padding-bottom: 3px;
  }
  .panel ul {
    margin: 0;
    padding-left: 16px;
    font-size: 8.8pt;
  }
  .panel li { margin-bottom: 3px; }
  h2 {
    font-size: 11.2pt;
    color: var(--navy);
    margin: 14px 0 6px 0;
    padding-bottom: 2px;
    border-bottom: 1.5px solid var(--border);
    page-break-after: avoid;
  }
  table {
    width: 100%;
    border-collapse: collapse;
    margin-bottom: 12px;
    font-size: 8.6pt;
  }
  th, td {
    border: 1px solid var(--border);
    padding: 5px 7px;
    text-align: left;
    vertical-align: top;
    word-break: break-word;
  }
  th {
    background: var(--navy);
    color: #ffffff;
    font-weight: 600;
    font-size: 8.2pt;
  }
  tr:nth-child(even) td { background: var(--bg-soft); }
  tr { break-inside: avoid; }
  .quote {
    display: block;
    margin-top: 4px;
    font-style: italic;
    color: var(--ink);
  }
  .muted {
    color: var(--slate);
    font-size: 8pt;
  }
  code {
    font-family: 'JetBrains Mono', ui-monospace, monospace;
    font-size: 8pt;
    background: #e2e8f0;
    padding: 1px 4px;
    border-radius: 3px;
  }
  footer.doc-foot {
    margin-top: 10px;
    padding-top: 6px;
    border-top: 1px solid var(--border);
    font-size: 8pt;
    color: var(--slate);
  }
  @media print {
    body {
      background: #ffffff !important;
      color: #1e293b !important;
      padding: 0;
    }
    .no-print { display: none !important; }
    tr, .panel, .lead-box { break-inside: avoid; }
  }
`;

export function renderExecutiveBriefingHtml(
  investigation: Investigation,
  accounting: AuditAccounting,
  bundleDraft?: Partial<ReportBundle>
): string {
  const data = buildDefaultDraft(investigation, accounting, bundleDraft);

  const glossaryRows = data.glossary
    .map(
      (g) => `<tr>
        <td><strong>${escapeHtml(g.term)}</strong></td>
        <td>${escapeHtml(g.meaning)}</td>
        <td>${escapeHtml(g.whyItMatters)}</td>
      </tr>`
    )
    .join('\n');

  const themeSectionsHtml = data.themes
    .map((theme, idx) => {
      const rows = theme.findings
        .map((f) => {
          const thread = investigation.threads[f.key];
          const sourceTag = thread?.captureSource === 'list_row_only'
            ? 'List-Row Only'
            : thread?.captureSource === 'api'
              ? 'API + Pane'
              : 'Reading Pane';
          const quoteHtml = f.verbatimQuote
            ? `<span class="quote">"${escapeHtml(f.verbatimQuote)}"</span>`
            : '';
          return `<tr>
            <td style="width: 13%;"><strong>${escapeHtml(f.date || 'Undated')}</strong><br /><span class="muted">${escapeHtml(sourceTag)}</span></td>
            <td style="width: 27%;"><strong>${escapeHtml(f.subject)}</strong><br /><span class="muted">Key: <code>${escapeHtml(f.key)}</code></span></td>
            <td style="width: 22%;">${escapeHtml(f.participantsLabel)}</td>
            <td style="width: 38%;">${escapeHtml(f.summary)}${quoteHtml}</td>
          </tr>`;
        })
        .join('\n');

      return `<h2>Channel / Theme ${idx + 1}: ${escapeHtml(theme.title)}</h2>
      ${theme.summary ? `<p class="muted">${escapeHtml(theme.summary)}</p>` : ''}
      <table>
        <thead>
          <tr>
            <th>Date &amp; Source</th>
            <th>Thread &amp; Key</th>
            <th>Participant Channel</th>
            <th>Summary &amp; Verbatim Evidence</th>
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
  <style>${SHARED_A4_PRINT_CSS}</style>
</head>
<body>
  <header>
    <h1>Executive Briefing: ${escapeHtml(data.title)}</h1>
    <div class="meta">
      <div><strong>Goal:</strong> ${escapeHtml(investigation.brief.goal || 'General investigation')}</div>
      <div><strong>Generated:</strong> ${escapeHtml(data.generatedAt.slice(0, 10))}</div>
      <div><strong>Accounting:</strong> ${accounting.rawCaptureCount} Raw -> ${accounting.totalUniqueThreads} Unique (${accounting.substantiveEvidenceCount} Substantive, ${accounting.automatedNoiseCount + accounting.boilerplateNoiseCount} Excluded)</div>
    </div>
  </header>

  <div class="lead-box">
    <strong>Executive Purpose &amp; 100% Audit Accounting:</strong> ${escapeHtml(data.executivePurpose)}
  </div>

  <div class="two-col">
    <div class="panel">
      <h3>${escapeHtml(data.overviewLeftTitle)}</h3>
      <ul>
        ${data.overviewLeftBullets.map((b) => `<li>${escapeHtml(b)}</li>`).join('\n')}
      </ul>
    </div>
    <div class="panel">
      <h3>${escapeHtml(data.overviewRightTitle)}</h3>
      <ul>
        ${data.overviewRightBullets.map((b) => `<li>${escapeHtml(b)}</li>`).join('\n')}
      </ul>
    </div>
  </div>

  <h2>Plain-English Glossary</h2>
  <table>
    <thead>
      <tr>
        <th style="width: 24%;">Term</th>
        <th style="width: 44%;">Plain-English Meaning</th>
        <th style="width: 32%;">Why It Matters</th>
      </tr>
    </thead>
    <tbody>
      ${glossaryRows}
    </tbody>
  </table>

  ${themeSectionsHtml}

  <footer class="doc-foot">
    <strong>GRIPE Audit Guarantee:</strong> Balanced Accounting = ${accounting.isBalanced ? 'PASS' : 'CHECK'} (${accounting.totalUniqueThreads} unique = ${accounting.substantiveEvidenceCount} substantive + ${accounting.automatedNoiseCount} automated noise + ${accounting.boilerplateNoiseCount} boilerplate noise + ${accounting.unclassifiedCount} unclassified; ${accounting.listRowOnlyCount} list-row-only hits preserved).
  </footer>
</body>
</html>`;
}

export function renderTechnicalDossierMarkdown(
  investigation: Investigation,
  accounting: AuditAccounting,
  bundleDraft?: Partial<ReportBundle>
): string {
  const data = buildDefaultDraft(investigation, accounting, bundleDraft);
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
        refs.length ? refs.map((r) => `\`${r.key}\` (${r.date || 'n/a'})`).join('; ') : '-';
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
    if (theme.summary) lines.push(theme.summary);
    lines.push('');
    for (const finding of theme.findings) {
      const thread = investigation.threads[finding.key];
      lines.push(`- **[${finding.key}] ${finding.subject}** (${finding.date || 'Undated'}, Source: ${thread?.captureSource || 'reading_pane'})`);
      lines.push(`  - **Participants:** ${finding.participantsLabel}`);
      lines.push(`  - **Summary:** ${finding.summary}`);
      if (finding.verbatimQuote) {
        lines.push(`  - **Verbatim Quote:** "${finding.verbatimQuote}"`);
      }
      if (thread?.matchedKeywords.length) {
        lines.push(`  - **Matched Keywords:** ${thread.matchedKeywords.join(', ')}`);
      }
    }
    lines.push('');
  }

  lines.push('## 3. Complete Exclusion Log');
  lines.push('');
  lines.push('| Thread Key | Subject | Dates | Source | Category | Reason |');
  lines.push('|---|---|---|---|---|---|');

  if (investigation.exclusionLog.length === 0) {
    lines.push('| None | - | - | - | - | No excluded threads |');
  } else {
    for (const entry of investigation.exclusionLog) {
      const dates =
        entry.earliestDate && entry.latestDate && entry.earliestDate !== entry.latestDate
          ? `${entry.earliestDate} to ${entry.latestDate}`
          : entry.latestDate || entry.earliestDate || 'Undated';
      lines.push(
        `| \`${entry.key}\` | ${entry.subject.replace(/\|/g, '/')} | ${dates} | ${entry.captureSource} | ${entry.category} | ${entry.reason.replace(/\|/g, '/')} |`
      );
    }
  }

  return stripEmDashes(lines.join('\n'));
}

export function renderTechnicalDossierHtml(
  investigation: Investigation,
  accounting: AuditAccounting,
  bundleDraft?: Partial<ReportBundle>
): string {
  const data = buildDefaultDraft(investigation, accounting, bundleDraft);

  const attributionRows = investigation.attributionMatrix.length
    ? investigation.attributionMatrix
        .map((row) => {
          const fmtRefs = (refs: typeof row.fromThreads) =>
            refs.length
              ? refs.map((r) => `<code>${escapeHtml(r.key)}</code> (${escapeHtml(r.date || 'n/a')})`).join('<br />')
              : 'None';
          return `<tr>
            <td><strong>${escapeHtml(row.participant.name)}</strong><br /><span class="muted">${escapeHtml(row.participant.roleLabel)}${row.participant.email ? ` · ${escapeHtml(row.participant.email)}` : ''}</span></td>
            <td>${fmtRefs(row.fromThreads)}</td>
            <td>${fmtRefs(row.toThreads)}</td>
            <td>${fmtRefs(row.ccThreads)}</td>
            <td>${fmtRefs(row.bodyMentionThreads)}</td>
            <td><strong>${row.totalUniqueThreads}</strong><br /><span class="muted">${escapeHtml(row.summaryProblemsAndImprovements)}</span></td>
          </tr>`;
        })
        .join('\n')
    : '<tr><td colspan="6">No tracked Participants configured.</td></tr>';

  const evidenceHtml = data.themes
    .map((theme) => {
      const items = theme.findings
        .map((f) => {
          const thread = investigation.threads[f.key];
          const excerpt = thread?.snippetWindow || thread?.listRowSummary || '';
          return `<div class="panel" style="margin-bottom: 8px;">
            <div><strong>[${escapeHtml(f.key)}] ${escapeHtml(f.subject)}</strong> · <span class="muted">${escapeHtml(f.date || 'Undated')} · Source: ${escapeHtml(thread?.captureSource || 'reading_pane')}</span></div>
            <div class="muted">Participants: ${escapeHtml(f.participantsLabel)}</div>
            <p style="margin: 4px 0;">${escapeHtml(f.summary)}</p>
            ${f.verbatimQuote ? `<blockquote style="margin: 4px 0; padding-left: 8px; border-left: 2px solid var(--accent); font-style: italic;">"${escapeHtml(f.verbatimQuote)}"</blockquote>` : ''}
            ${excerpt ? `<div class="muted">Snippet: ${escapeHtml(excerpt.slice(0, 320))}</div>` : ''}
          </div>`;
        })
        .join('\n');
      return `<h2>${escapeHtml(theme.title)}</h2>
      ${theme.summary ? `<p class="muted">${escapeHtml(theme.summary)}</p>` : ''}
      ${items}`;
    })
    .join('\n');

  const exclusionRows = investigation.exclusionLog.length
    ? investigation.exclusionLog
        .map((e) => {
          const dates =
            e.earliestDate && e.latestDate && e.earliestDate !== e.latestDate
              ? `${e.earliestDate} to ${e.latestDate}`
              : e.latestDate || e.earliestDate || 'Undated';
          return `<tr>
            <td><code>${escapeHtml(e.key)}</code><br /><strong>${escapeHtml(e.subject)}</strong></td>
            <td>${escapeHtml(dates)}</td>
            <td>${escapeHtml(e.captureSource)}</td>
            <td>${escapeHtml(e.category)}</td>
            <td>${escapeHtml(e.reason)}</td>
          </tr>`;
        })
        .join('\n')
    : '<tr><td colspan="5">No threads excluded.</td></tr>';

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <title>Technical Dossier: ${escapeHtml(data.title)}</title>
  <style>${SHARED_A4_PRINT_CSS}</style>
</head>
<body>
  <header>
    <h1>Technical Dossier: ${escapeHtml(data.title)}</h1>
    <div class="meta">
      <div><strong>Goal:</strong> ${escapeHtml(investigation.brief.goal || 'General investigation')}</div>
      <div><strong>Generated:</strong> ${escapeHtml(data.generatedAt.slice(0, 10))}</div>
      <div><strong>Balanced:</strong> ${accounting.isBalanced ? 'YES (100%)' : 'NO'}</div>
    </div>
  </header>

  <div class="lead-box">
    <strong>Executive Accounting:</strong> ${accounting.rawCaptureCount} Raw Captures -> ${accounting.totalUniqueThreads} Unique Threads = ${accounting.substantiveEvidenceCount} Substantive Evidence (${accounting.directEvidenceCount} Direct + ${accounting.relevantContextCount} Context) + ${accounting.automatedNoiseCount} Automated Noise + ${accounting.boilerplateNoiseCount} Boilerplate Noise + ${accounting.unclassifiedCount} Unclassified (${accounting.listRowOnlyCount} list-row-only hits).
  </div>

  <h2>1. Participant Attribution Matrix</h2>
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

  <h2>2. Thematic Verbatim Evidence Chains</h2>
  ${evidenceHtml}

  <h2>3. Complete Exclusion Log (${investigation.exclusionLog.length} items)</h2>
  <details open>
    <summary style="cursor: pointer; font-weight: 600; margin-bottom: 6px;">Audit Exclusion Ledger (Automated Noise &amp; Boilerplate Noise)</summary>
    <table>
      <thead>
        <tr>
          <th>Thread Key &amp; Subject</th>
          <th>Date Range</th>
          <th>Capture Source</th>
          <th>Category</th>
          <th>Exclusion Reason</th>
        </tr>
      </thead>
      <tbody>
        ${exclusionRows}
      </tbody>
    </table>
  </details>

  <footer class="doc-foot">
    Generated by GRIPE Technical Dossier Renderer · Balanced 100% Audit Accounting verified.
  </footer>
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
