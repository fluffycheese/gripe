import type {
  AuditAccounting,
  GlossaryEntry,
  Investigation,
  InvestigationBrief,
  ReportBundle,
  ThematicSection,
  ThreadCapture,
  TriageClassification,
  TriageVerdict
} from './types.js';

export const TRIAGE_JSON_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['verdicts'],
  properties: {
    verdicts: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: [
          'key',
          'classification',
          'channelGroup',
          'oneLineSummary',
          'verbatimQuote',
          'complianceTerms'
        ],
        properties: {
          key: { type: 'string' },
          classification: {
            type: 'string',
            enum: ['DIRECT_EVIDENCE', 'RELEVANT_CONTEXT', 'BOILERPLATE_NOISE']
          },
          channelGroup: { type: 'string' },
          oneLineSummary: { type: 'string' },
          verbatimQuote: { type: 'string' },
          complianceTerms: {
            type: 'array',
            items: { type: 'string' }
          }
        }
      }
    }
  }
} as const;

export interface TriageBatchPrompt {
  batchIndex: number;
  threadKeys: string[];
  prompt: string;
  systemInstruction: string;
}

const VALID_CLASSIFICATIONS = new Set<TriageClassification>([
  'DIRECT_EVIDENCE',
  'RELEVANT_CONTEXT',
  'BOILERPLATE_NOISE'
]);

const HTML_MDASH_RE = new RegExp(`&${'mdash'};`, 'gi');

function stripEmDashes(value: string): string {
  return value.replace(/\u2014/g, ' - ').replace(HTML_MDASH_RE, ' - ');
}

function formatParticipantRoster(brief: InvestigationBrief): string {
  if (!brief.participants.length) {
    return 'None explicitly configured.';
  }
  return brief.participants
    .map((p) => {
      const emailPart = p.email ? ` <${p.email}>` : '';
      const aliasPart = p.aliases.length ? ` (aliases: ${p.aliases.join(', ')})` : '';
      return `- ${p.name}${emailPart} | Role: ${p.roleLabel}${aliasPart}`;
    })
    .join('\n');
}

function formatThreadDigest(thread: ThreadCapture): string {
  const hitsSummary = Object.entries(thread.participantHits)
    .map(([id, channels]) => `${id}:[${channels.join(',')}]`)
    .join('; ');
  const dateRange =
    thread.earliestDate && thread.latestDate
      ? thread.earliestDate === thread.latestDate
        ? thread.earliestDate
        : `${thread.earliestDate} to ${thread.latestDate}`
      : thread.latestDate || thread.earliestDate || 'Unknown';

  const snippet = (thread.snippetWindow || thread.listRowSummary || thread.subject || '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 1200);

  return [
    `THREAD_KEY: ${thread.key}`,
    `SUBJECT: ${thread.subject || '(No Subject)'}`,
    `DATES: ${dateRange}`,
    `CAPTURE_SOURCE: ${thread.captureSource}`,
    `MATCHED_KEYWORDS: ${thread.matchedKeywords.join(', ') || 'None'}`,
    `PARTICIPANT_HITS: ${hitsSummary || 'None'}`,
    `SNIPPET_WINDOW: ${snippet || '(No body text captured)'}`
  ].join('\n');
}

export function buildTriageBatchPrompts(
  brief: InvestigationBrief,
  candidateThreads: ThreadCapture[],
  batchSize = 20
): TriageBatchPrompt[] {
  const effectiveSize = Math.max(1, Math.min(25, Math.floor(batchSize) || 20));
  const systemInstruction = stripEmDashes(
    [
      'You are an audit-grade email investigation Triage classifier for GRIPE.',
      'Return ONLY valid JSON matching { "verdicts": [ ... ] } (or a JSON array of verdict objects).',
      'Classify each thread digest strictly into one of:',
      '- DIRECT_EVIDENCE: Direct warnings, escalations, admissions, risk reports, policy failures, or remediation directives tied to the investigation goal.',
      '- RELEVANT_CONTEXT: Supporting operational context, vendor/management exchanges, or corroborating timelines relevant to the goal.',
      '- BOILERPLATE_NOISE: False-positive keyword hits (such as legal disclaimers, unrelated job titles, marketing blasts, or non-substantive chatter).',
      'Rules:',
      '1. Preserve every THREAD_KEY verbatim in the output "key" field.',
      '2. Set "channelGroup" to the primary Participant role/group involved or "Operational / General".',
      '3. Copy a short, exact "verbatimQuote" from SNIPPET_WINDOW (or note "List-row hit only" if captureSource is list_row_only).',
      '4. Never use em-dashes in any output field; use colons, commas, or spaced hyphens.'
    ].join('\n')
  );

  const batches: TriageBatchPrompt[] = [];
  for (let i = 0; i < candidateThreads.length; i += effectiveSize) {
    const slice = candidateThreads.slice(i, i + effectiveSize);
    const threadKeys = slice.map((t) => t.key);
    const digests = slice.map((t, idx) => `--- ITEM ${idx + 1} ---\n${formatThreadDigest(t)}`).join('\n\n');

    const prompt = stripEmDashes(
      [
        `INVESTIGATION GOAL: ${brief.goal || 'General email evidence investigation'}`,
        `KEYWORDS: ${brief.keywords.join(', ') || 'None specified'}`,
        `TRACKED PARTICIPANTS:\n${formatParticipantRoster(brief)}`,
        '',
        `TASK: Classify all ${slice.length} candidate threads below and return JSON matching { "verdicts": [ ... ] } (or a JSON array) where each verdict object has keys: key, classification, channelGroup, oneLineSummary, verbatimQuote, complianceTerms.`,
        '',
        digests
      ].join('\n')
    );

    batches.push({
      batchIndex: batches.length,
      threadKeys,
      prompt,
      systemInstruction
    });
  }

  return batches;
}

function extractJsonArraySlice(raw: string): string {
  const trimmed = raw.trim();
  const fenceMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenceMatch ? fenceMatch[1].trim() : trimmed;

  if (candidate.startsWith('[') && candidate.endsWith(']')) {
    return candidate;
  }

  const firstBracket = candidate.indexOf('[');
  const lastBracket = candidate.lastIndexOf(']');
  if (firstBracket !== -1 && lastBracket > firstBracket) {
    return candidate.slice(firstBracket, lastBracket + 1);
  }

  return candidate;
}

function extractVerdictItems(rawResponse: string): unknown[] {
  const trimmed = rawResponse.trim();
  const fenceMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenceMatch ? fenceMatch[1].trim() : trimmed;

  const tryExtractFromParsed = (val: unknown): unknown[] | null => {
    if (Array.isArray(val)) return val;
    if (val && typeof val === 'object' && Array.isArray((val as { verdicts?: unknown }).verdicts)) {
      return (val as { verdicts: unknown[] }).verdicts;
    }
    return null;
  };

  try {
    const direct = JSON.parse(candidate) as unknown;
    const items = tryExtractFromParsed(direct);
    if (items) return items;
  } catch {
    // Fall through to object / array slice extraction
  }

  const firstBrace = candidate.indexOf('{');
  const lastBrace = candidate.lastIndexOf('}');
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    try {
      const obj = JSON.parse(candidate.slice(firstBrace, lastBrace + 1)) as unknown;
      const items = tryExtractFromParsed(obj);
      if (items) return items;
    } catch {
      // Fall through to array slice extraction
    }
  }

  const arrayText = extractJsonArraySlice(candidate);
  let parsedArray: unknown;
  try {
    parsedArray = JSON.parse(arrayText);
  } catch (err) {
    throw new Error(
      `Failed to parse Triage JSON verdicts: ${err instanceof Error ? err.message : String(err)}`
    );
  }

  if (!Array.isArray(parsedArray)) {
    throw new Error('Triage response JSON must be a verdict array or { "verdicts": [...] } object.');
  }
  return parsedArray;
}

export function parseTriageBatchResponse(rawResponse: string): TriageVerdict[] {
  if (!rawResponse || !rawResponse.trim()) {
    throw new Error('Empty Triage response from LLM.');
  }

  const parsed = extractVerdictItems(rawResponse);

  const verdicts: TriageVerdict[] = [];
  for (const item of parsed) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const key = typeof rec.key === 'string' ? rec.key.trim() : '';
    if (!key) continue;

    const rawClass = typeof rec.classification === 'string' ? rec.classification.trim().toUpperCase() : '';
    const classification: TriageClassification = VALID_CLASSIFICATIONS.has(
      rawClass as TriageClassification
    )
      ? (rawClass as TriageClassification)
      : 'RELEVANT_CONTEXT';

    const channelGroup = stripEmDashes(
      typeof rec.channelGroup === 'string' && rec.channelGroup.trim()
        ? rec.channelGroup.trim()
        : 'General / Operational'
    );
    const oneLineSummary = stripEmDashes(
      typeof rec.oneLineSummary === 'string' ? rec.oneLineSummary.trim() : ''
    );
    const verbatimQuote = stripEmDashes(
      typeof rec.verbatimQuote === 'string' ? rec.verbatimQuote.trim() : ''
    );
    const complianceTerms = Array.isArray(rec.complianceTerms)
      ? rec.complianceTerms
          .map((t) => stripEmDashes(String(t).trim()))
          .filter(Boolean)
      : [];

    verdicts.push({
      key,
      classification,
      channelGroup,
      oneLineSummary,
      verbatimQuote,
      complianceTerms
    });
  }

  return verdicts;
}

function formatAccountingLine(accounting: AuditAccounting): string {
  return [
    `Raw Captures: ${accounting.rawCaptureCount}`,
    `Unique Threads: ${accounting.totalUniqueThreads}`,
    `Substantive Evidence: ${accounting.substantiveEvidenceCount} (Direct: ${accounting.directEvidenceCount}, Context: ${accounting.relevantContextCount})`,
    `Automated Noise: ${accounting.automatedNoiseCount}`,
    `Boilerplate Noise: ${accounting.boilerplateNoiseCount}`,
    `Unclassified: ${accounting.unclassifiedCount}`,
    `List-Row Only (PaneLen 0): ${accounting.listRowOnlyCount}`,
    `100% Balanced: ${accounting.isBalanced ? 'YES' : 'NO'}`
  ].join(' | ');
}

function formatAttributionSummary(investigation: Investigation): string {
  if (!investigation.attributionMatrix.length) {
    return 'No tracked Participants configured.';
  }
  return investigation.attributionMatrix
    .map((row) => {
      const fromKeys = row.fromThreads.map((t) => `${t.key} (${t.date || 'n/a'})`).join(', ') || 'None';
      const toKeys = row.toThreads.map((t) => `${t.key} (${t.date || 'n/a'})`).join(', ') || 'None';
      const ccKeys = row.ccThreads.map((t) => `${t.key} (${t.date || 'n/a'})`).join(', ') || 'None';
      const bodyKeys =
        row.bodyMentionThreads.map((t) => `${t.key} (${t.date || 'n/a'})`).join(', ') || 'None';
      return [
        `- **${row.participant.name}** (${row.participant.roleLabel}${row.participant.email ? `, ${row.participant.email}` : ''}): Total=${row.totalUniqueThreads}`,
        `  - From: ${fromKeys}`,
        `  - To: ${toKeys}`,
        `  - Cc: ${ccKeys}`,
        `  - Body: ${bodyKeys}`,
        `  - Summary: ${row.summaryProblemsAndImprovements}`
      ].join('\n');
    })
    .join('\n');
}

export function buildSynthesisPrompt(
  investigation: Investigation,
  accounting: AuditAccounting
): string {
  const substantiveEntries = Object.values(investigation.triageVerdicts)
    .filter(
      (v) => v.classification === 'DIRECT_EVIDENCE' || v.classification === 'RELEVANT_CONTEXT'
    )
    .map((verdict) => {
      const thread = investigation.threads[verdict.key];
      const dateStr = thread
        ? thread.latestDate || thread.earliestDate || 'Unknown date'
        : 'Unknown date';
      const subject = thread?.subject || '(No Subject)';
      const source = thread?.captureSource || 'reading_pane';
      const hits = thread
        ? Object.entries(thread.participantHits)
            .map(([id, ch]) => `${id}:${ch.join('/')}`)
            .join(', ')
        : '';
      return [
        `- [${verdict.key}] (${dateStr} | ${verdict.classification} | Source: ${source} | Group: ${verdict.channelGroup})`,
        `  Subject: ${subject}`,
        `  Participant Hits: ${hits || 'None'}`,
        `  Summary: ${verdict.oneLineSummary}`,
        `  Verbatim Quote: "${verdict.verbatimQuote}"`,
        `  Terms: ${verdict.complianceTerms.join(', ') || 'None'}`
      ].join('\n');
    });

  return stripEmDashes(
    [
      `# GRIPE Synthesis Request: ${investigation.title}`,
      '',
      `**Investigation Goal:** ${investigation.brief.goal || 'Not specified'}`,
      `**Audit Accounting:** ${formatAccountingLine(accounting)}`,
      '',
      '## Deterministic Attribution Matrix',
      formatAttributionSummary(investigation),
      '',
      `## Verified Substantive Evidence (${substantiveEntries.length} threads)`,
      substantiveEntries.length
        ? substantiveEntries.join('\n\n')
        : 'No verified substantive threads available yet.',
      '',
      '## Output Format Instructions',
      'Produce a clean Markdown report using ONLY the exact headings below and ZERO em-dashes (use colons, commas, or spaced hyphens):',
      '',
      '## Executive Purpose',
      '<2-4 sentence plain-English summary citing exact audit counts and key evidence channels.>',
      '',
      '## Overview: Primary Findings',
      '- **Theme / Area**: Concise bullet summarizing documented facts and dates.',
      '',
      '## Overview: Secondary & Systemic Findings',
      '- **Theme / Area**: Concise bullet summarizing operational/vendor/systemic context.',
      '',
      '## Plain-English Glossary',
      '| Term | Plain-English Meaning | Why It Matters |',
      '|---|---|---|',
      '| Example Term | Plain definition | Investigation impact |',
      '',
      '## Thematic Findings',
      '### Theme 1: <Descriptive Title>',
      'Summary paragraph of the theme.',
      '- [THREAD_KEY] | YYYY-MM-DD | Subject | Participants | Summary | "Verbatim quote"'
    ].join('\n')
  );
}

export function buildPromptHandoffBundle(
  investigation: Investigation,
  accounting: AuditAccounting
): { promptText: string; stats: { candidateCount: number; approxTokens: number } } {
  const excludedKeys = new Set(investigation.exclusionLog.map((e) => e.key));
  const candidateThreads = Object.values(investigation.threads)
    .filter((t) => !excludedKeys.has(t.key))
    .sort((a, b) => {
      const da = a.latestDate || a.earliestDate || '';
      const db = b.latestDate || b.earliestDate || '';
      return da.localeCompare(db) || a.key.localeCompare(b.key);
    });

  const evidenceBlocks = candidateThreads.map((t) => {
    const verdict = investigation.triageVerdicts[t.key];
    const base = formatThreadDigest(t);
    if (!verdict) return base;
    return `${base}\nTRIAGE_VERDICT: ${verdict.classification} (${verdict.channelGroup}) - ${verdict.oneLineSummary}`;
  });

  const promptText = stripEmDashes(
    [
      `# GRIPE Zero-Login Prompt Handoff: ${investigation.title}`,
      '',
      'You are an audit-grade investigator analyzing pre-parsed Outlook Web threads.',
      'Do NOT invent facts or citations. Every claim must cite its exact THREAD_KEY and date.',
      'CRITICAL FORMATTING RULE: Never use em-dashes anywhere in your response. Use colons, commas, or spaced hyphens (` - `).',
      '',
      `**Investigation Goal:** ${investigation.brief.goal || 'General investigation'}`,
      `**Keywords:** ${investigation.brief.keywords.join(', ') || 'None'}`,
      `**Audit Accounting:** ${formatAccountingLine(accounting)}`,
      '',
      '## Tracked Participants',
      formatParticipantRoster(investigation.brief),
      '',
      '## Deterministic Attribution Matrix',
      formatAttributionSummary(investigation),
      '',
      `## Stage 0 Pre-Filtered Evidence (${candidateThreads.length} candidate threads)`,
      evidenceBlocks.length ? evidenceBlocks.join('\n\n') : 'No candidate threads available.',
      '',
      '## Required Markdown Output Structure',
      'Respond using these exact section headings so GRIPE can import and render your A4 report:',
      '',
      '## Executive Purpose',
      '<Concise summary referencing exact audit counts>',
      '',
      '## Overview: Primary Findings',
      '- **Finding Title**: Concise bullet with key date and thread key.',
      '',
      '## Overview: Secondary & Systemic Findings',
      '- **Finding Title**: Concise bullet with key date and thread key.',
      '',
      '## Plain-English Glossary',
      '| Term | Plain-English Meaning | Why It Matters |',
      '|---|---|---|',
      '| Term | Plain explanation | Relevance to this investigation |',
      '',
      '## Thematic Findings',
      '### Theme 1: <Theme Title>',
      'Short summary of this theme.',
      '- [THREAD_KEY] | YYYY-MM-DD | Subject | Participants | Summary | "Verbatim quote"'
    ].join('\n')
  );

  return {
    promptText,
    stats: {
      candidateCount: candidateThreads.length,
      approxTokens: Math.ceil(promptText.length / 4)
    }
  };
}

function splitMarkdownSections(markdown: string): Array<{ heading: string; level: number; body: string }> {
  const lines = markdown.replace(/\r\n/g, '\n').split('\n');
  const sections: Array<{ heading: string; level: number; body: string }> = [];
  let currentHeading = '';
  let currentLevel = 0;
  let buffer: string[] = [];

  for (const line of lines) {
    const hMatch = line.match(/^(#{1,3})\s+(.+?)\s*$/);
    if (hMatch) {
      if (currentHeading || buffer.some((l) => l.trim())) {
        sections.push({
          heading: currentHeading,
          level: currentLevel,
          body: buffer.join('\n').trim()
        });
      }
      currentLevel = hMatch[1].length;
      currentHeading = hMatch[2].trim();
      buffer = [];
    } else {
      buffer.push(line);
    }
  }

  if (currentHeading || buffer.some((l) => l.trim())) {
    sections.push({
      heading: currentHeading,
      level: currentLevel,
      body: buffer.join('\n').trim()
    });
  }

  return sections;
}

function extractBullets(body: string): string[] {
  const bullets: string[] = [];
  for (const line of body.split('\n')) {
    const m = line.match(/^\s*(?:[-*]|\d+\.)\s+(.+)$/);
    if (m) {
      bullets.push(m[1].trim());
    }
  }
  return bullets;
}

function parseGlossaryBody(body: string): GlossaryEntry[] {
  const entries: GlossaryEntry[] = [];
  const lines = body.split('\n').map((l) => l.trim()).filter(Boolean);

  for (const line of lines) {
    if (line.startsWith('|')) {
      if (/^\|[\s:-]+\|/.test(line)) continue;
      const cells = line
        .split('|')
        .slice(1, -1)
        .map((c) => c.trim());
      if (cells.length >= 2) {
        const headerCheck = cells[0].toLowerCase();
        if (headerCheck === 'term' || headerCheck === '**term**') continue;
        entries.push({
          term: cells[0].replace(/^\*\*|\*\*$/g, '').trim(),
          meaning: cells[1] || '',
          whyItMatters: cells[2] || ''
        });
      }
      continue;
    }

    const bulletMatch = line.match(/^[-*]\s+\*\*([^*]+)\*\*\s*[:\-]\s*(.+)$/);
    if (bulletMatch) {
      entries.push({
        term: bulletMatch[1].trim(),
        meaning: bulletMatch[2].trim(),
        whyItMatters: ''
      });
    }
  }

  return entries;
}

function parseFindingLine(
  line: string,
  investigation: Investigation
): ThematicSection['findings'][number] | null {
  const cleaned = line.replace(/^\s*(?:[-*]|\d+\.)\s+/, '').trim();
  if (!cleaned) return null;

  const pipeParts = cleaned.split('|').map((p) => p.trim());
  if (pipeParts.length >= 5) {
    const keyMatch = pipeParts[0].match(/\[?([^\]\s]+)\]?/);
    const key = keyMatch ? keyMatch[1] : pipeParts[0];
    const thread = investigation.threads[key];
    return {
      key,
      date: pipeParts[1] || thread?.latestDate || thread?.earliestDate || '',
      subject: pipeParts[2] || thread?.subject || '(No Subject)',
      participantsLabel: pipeParts[3] || 'Tracked Participants',
      summary: pipeParts[4] || '',
      verbatimQuote: (pipeParts[5] || '').replace(/^["']|["']$/g, '').trim()
    };
  }

  const bracketMatch = cleaned.match(/\[([^\]]+)\]/);
  const key = bracketMatch ? bracketMatch[1].trim() : '';
  const thread = key ? investigation.threads[key] : undefined;
  const dateMatch = cleaned.match(/\b20\d{2}-\d{2}-\d{2}\b/);
  const quoteMatch = cleaned.match(/"([^"]{8,})"/);

  return {
    key: key || 'note',
    date: dateMatch ? dateMatch[0] : thread?.latestDate || thread?.earliestDate || '',
    subject: thread?.subject || 'Investigation Finding',
    participantsLabel: 'See Attribution',
    summary: cleaned,
    verbatimQuote: quoteMatch ? quoteMatch[1] : ''
  };
}

export function parseImportedMarkdownReport(
  markdown: string,
  investigation: Investigation
): Partial<ReportBundle> {
  const cleanMarkdown = stripEmDashes(markdown || '').trim();
  const sections = splitMarkdownSections(cleanMarkdown);

  let title = investigation.title;
  let executivePurpose = '';
  let overviewLeftTitle = 'Primary Investigation Findings';
  let overviewLeftBullets: string[] = [];
  let overviewRightTitle = 'Secondary & Systemic Context';
  let overviewRightBullets: string[] = [];
  let glossary: GlossaryEntry[] = [];
  const themes: ThematicSection[] = [];
  let inThemesBlock = false;

  for (const sec of sections) {
    const hLower = sec.heading.toLowerCase();

    if (sec.level === 1 && sec.heading) {
      title = sec.heading.replace(/^GRIPE\s*(?:Synthesis|Report|Briefing)?\s*:\s*/i, '').trim() || title;
      continue;
    }

    if (hLower.includes('executive purpose') || hLower === 'purpose' || hLower.includes('executive summary')) {
      executivePurpose = sec.body;
      inThemesBlock = false;
      continue;
    }

    if (hLower.startsWith('overview:') || hLower.includes('overview left') || hLower.includes('primary findings')) {
      const customTitle = sec.heading.replace(/^overview\s*:\s*/i, '').trim();
      if (customTitle && !overviewLeftBullets.length) {
        overviewLeftTitle = customTitle;
        overviewLeftBullets = extractBullets(sec.body);
      } else if (!overviewRightBullets.length) {
        if (customTitle) overviewRightTitle = customTitle;
        overviewRightBullets = extractBullets(sec.body);
      }
      inThemesBlock = false;
      continue;
    }

    if (hLower.includes('overview right') || hLower.includes('secondary') || hLower.includes('systemic')) {
      const customTitle = sec.heading.replace(/^overview\s*:\s*/i, '').trim();
      if (customTitle) overviewRightTitle = customTitle;
      overviewRightBullets = extractBullets(sec.body);
      inThemesBlock = false;
      continue;
    }

    if (hLower.includes('glossary')) {
      glossary = parseGlossaryBody(sec.body);
      inThemesBlock = false;
      continue;
    }

    if (hLower.includes('thematic findings') || hLower.includes('thematic dossier')) {
      inThemesBlock = true;
      continue;
    }

    if (inThemesBlock || /^theme\s*\d*/i.test(sec.heading) || sec.level === 3) {
      if (sec.level === 3 && !inThemesBlock && overviewLeftBullets.length === 0) {
        // Handle subheadings under Overview
        overviewLeftTitle = sec.heading;
        overviewLeftBullets = extractBullets(sec.body);
        continue;
      }
      if (sec.level === 3 && !inThemesBlock && overviewRightBullets.length === 0) {
        overviewRightTitle = sec.heading;
        overviewRightBullets = extractBullets(sec.body);
        continue;
      }

      const lines = sec.body.split('\n');
      const summaryLines: string[] = [];
      const findings: ThematicSection['findings'] = [];
      const threadKeys = new Set<string>();

      for (const line of lines) {
        if (/^\s*(?:[-*]|\d+\.)\s+/.test(line)) {
          const finding = parseFindingLine(line, investigation);
          if (finding) {
            findings.push(finding);
            if (finding.key && finding.key !== 'note') {
              threadKeys.add(finding.key);
            }
          }
        } else if (line.trim() && !line.trim().startsWith('|')) {
          summaryLines.push(line.trim());
        }
      }

      if (sec.heading || findings.length > 0) {
        themes.push({
          title: sec.heading || `Theme ${themes.length + 1}`,
          summary: summaryLines.join(' ').trim(),
          threadKeys: Array.from(threadKeys),
          findings
        });
      }
    }
  }

  return {
    title,
    executivePurpose: executivePurpose || undefined,
    overviewLeftTitle,
    overviewLeftBullets,
    overviewRightTitle,
    overviewRightBullets,
    glossary,
    themes,
    technicalDossierMarkdown: cleanMarkdown
  };
}
