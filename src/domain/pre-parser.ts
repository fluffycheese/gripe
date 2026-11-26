import { applyParticipantFilterMode, buildAttributionMatrix, matchParticipantsForThread } from './attribution.js';
import type {
  ApiMessage,
  AuditAccounting,
  CaptureSource,
  ExclusionEntry,
  Investigation,
  Participant,
  RawSweepThreadInput,
  SweepMeta,
  ThreadCapture
} from './types.js';
import { createEmptyInvestigation } from './types.js';

const DISCLAIMER_PATTERNS: RegExp[] = [
  /(?:^|\n)[ \t]*(?:CONFIDENTIALITY NOTICE|DISCLAIMER|IMPORTANT NOTICE|LEGAL NOTICE|PRIVACY NOTICE)\s*:?[\s\S]*$/i,
  /(?:^|\n)[ \t]*(?:This email(?:\s+and\s+any\s+attachments?)?|The information contained in this (?:email|message|communication))\s+(?:is|are)\s+(?:confidential|intended solely|privileged)[\s\S]*$/i,
  /(?:^|\n)[ \t]*(?:CAUTION|WARNING)\s*:\s*This email originated from outside[\s\S]*?(?=\n\n|$)/gi,
  /(?:^|\n)[ \t]*(?:Please consider the environment before printing|Think before you print)[^\n]*/gi,
  /(?:^|\n)[ \t]*(?:Registered (?:in England|Office)|Company Registration No\.?|VAT Registration No\.?)[^\n]*(?:\n[^\n]*){0,2}$/i,
  /(?:^|\n)[ \t]*(?:To unsubscribe|Click here to unsubscribe|Manage your email preferences)[^\n]*$/i,
  /(?:^|\n)[ \t]*Sent from (?:my )?(?:iPhone|iPad|Android|Outlook for (?:iOS|Android)|Mail for Windows)[^\n]*$/i
];

export function stripBoilerplateAndDisclaimers(text: string): string {
  if (!text) return '';
  let result = text.replace(/\r\n/g, '\n');

  for (const pattern of DISCLAIMER_PATTERNS) {
    result = result.replace(pattern, '');
  }

  // Strip trailing standard sign-off blocks if followed solely by short contact lines (<= 5 lines)
  result = result.replace(
    /\n[ \t]*--\s*\n(?:[^\n]{0,90}\n?){1,6}$/,
    ''
  );

  return result
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function extractSnippetWindow(
  cleanBodyText: string,
  keywords: string[],
  participants: Participant[],
  maxChars = 1600
): string {
  const clean = (cleanBodyText || '').trim();
  if (!clean) return '';
  if (clean.length <= maxChars) return clean;

  const terms = new Set<string>();
  for (const kw of keywords) {
    if (kw && kw.trim()) terms.add(kw.trim());
  }
  for (const p of participants) {
    if (p.name && p.name.trim()) terms.add(p.name.trim());
    if (p.email && p.email.trim()) terms.add(p.email.trim());
    for (const alias of p.aliases || []) {
      if (alias && alias.trim()) terms.add(alias.trim());
    }
  }

  const intervals: Array<[number, number]> = [];
  const radius = 400;

  for (const term of terms) {
    const re = new RegExp(escapeRegExp(term), 'gi');
    let match: RegExpExecArray | null;
    let hitsForTerm = 0;
    while ((match = re.exec(clean)) !== null && hitsForTerm < 4) {
      const start = Math.max(0, match.index - radius);
      const end = Math.min(clean.length, match.index + match[0].length + radius);
      intervals.push([start, end]);
      hitsForTerm++;
      if (match.index === re.lastIndex) re.lastIndex++;
    }
  }

  if (intervals.length === 0) {
    return `${clean.slice(0, Math.min(maxChars, 800)).trim()}...`;
  }

  intervals.sort((a, b) => a[0] - b[0]);
  const merged: Array<[number, number]> = [intervals[0]];
  for (let i = 1; i < intervals.length; i++) {
    const prev = merged[merged.length - 1];
    const curr = intervals[i];
    if (curr[0] <= prev[1] + 40) {
      prev[1] = Math.max(prev[1], curr[1]);
    } else {
      merged.push(curr);
    }
  }

  const chunks: string[] = [];
  let totalLen = 0;
  for (const [start, end] of merged) {
    const prefix = start > 0 ? '...' : '';
    const suffix = end < clean.length ? '...' : '';
    const chunk = `${prefix}${clean.slice(start, end).trim()}${suffix}`;
    if (totalLen + chunk.length + 5 > maxChars && chunks.length > 0) {
      const remaining = maxChars - totalLen - 5;
      if (remaining > 80) {
        chunks.push(`${chunk.slice(0, remaining).trim()}...`);
      }
      break;
    }
    chunks.push(chunk);
    totalLen += chunk.length + 5;
  }

  return chunks.join('\n...\n').slice(0, maxChars).trim();
}

export function detectAutomatedNoise(
  thread: ThreadCapture,
  participants: Participant[]
): { isNoise: boolean; reason: string } {
  const hits = Object.keys(thread.participantHits).length > 0
    ? thread.participantHits
    : matchParticipantsForThread(thread, participants);

  for (const channels of Object.values(hits)) {
    if (channels.includes('from')) {
      return { isNoise: false, reason: '' };
    }
  }

  const fromAddresses: string[] = [];
  for (const msg of thread.apiMessages || []) {
    if (typeof msg.from === 'string') fromAddresses.push(msg.from);
    else if (msg.from) {
      if (msg.from.EmailAddress) fromAddresses.push(msg.from.EmailAddress);
      if (msg.from.Name) fromAddresses.push(msg.from.Name);
    }
  }

  const headerAndSubject = [
    thread.subject,
    thread.listRowSummary,
    fromAddresses.join(' '),
    thread.readingPaneText.slice(0, 600)
  ].join('\n');

  if (/\b(no-?reply|do-?not-?reply|mailer-daemon|postmaster|notifications?)@/i.test(headerAndSubject)) {
    return {
      isNoise: true,
      reason: 'Automated Noise: transactional noreply or system notification sender'
    };
  }

  if (
    /\b(dpd|ups|fedex|dhl|royal mail|evri|hermes|parcelforce)\b/i.test(headerAndSubject) &&
    /\b(parcel|delivery|tracking|dispatched|out for delivery|shipment|consignment)\b/i.test(headerAndSubject)
  ) {
    return {
      isNoise: true,
      reason: 'Automated Noise: courier or parcel delivery notification'
    };
  }

  if (
    /\b(quarantine|spam digest|daily digest|end user digest|held messages)\b/i.test(headerAndSubject)
  ) {
    return {
      isNoise: true,
      reason: 'Automated Noise: quarantine or email security digest'
    };
  }

  if (
    /\b(automatic reply|auto-reply|out of office|undeliverable|delivery status notification|mail delivery failed)\b/i.test(
      thread.subject + '\n' + thread.listRowSummary
    )
  ) {
    return {
      isNoise: true,
      reason: 'Automated Noise: automated out-of-office or delivery status notice'
    };
  }

  return { isNoise: false, reason: '' };
}

export function computeAuditAccounting(investigation: Investigation): AuditAccounting {
  const threads = Object.values(investigation.threads);
  const exclusionByKey = new Map<string, ExclusionEntry>();
  for (const entry of investigation.exclusionLog) {
    exclusionByKey.set(entry.key, entry);
  }

  let directEvidenceCount = 0;
  let relevantContextCount = 0;
  let automatedNoiseCount = 0;
  let boilerplateNoiseCount = 0;
  let unclassifiedCount = 0;
  let listRowOnlyCount = 0;

  for (const thread of threads) {
    if (thread.captureSource === 'list_row_only') listRowOnlyCount++;

    const verdict = investigation.triageVerdicts[thread.key];
    if (verdict) {
      if (verdict.classification === 'DIRECT_EVIDENCE') directEvidenceCount++;
      else if (verdict.classification === 'RELEVANT_CONTEXT') relevantContextCount++;
      else boilerplateNoiseCount++;
      continue;
    }

    const excl = exclusionByKey.get(thread.key);
    if (excl) {
      if (excl.category === 'AUTOMATED_NOISE') automatedNoiseCount++;
      else boilerplateNoiseCount++;
      continue;
    }

    unclassifiedCount++;
  }

  const substantiveEvidenceCount = directEvidenceCount + relevantContextCount;
  const totalUniqueThreads = threads.length;
  const isBalanced =
    totalUniqueThreads ===
    substantiveEvidenceCount +
      automatedNoiseCount +
      boilerplateNoiseCount +
      unclassifiedCount;

  return {
    rawCaptureCount: investigation.rawCaptureCount,
    totalUniqueThreads,
    substantiveEvidenceCount,
    directEvidenceCount,
    relevantContextCount,
    automatedNoiseCount,
    boilerplateNoiseCount,
    unclassifiedCount,
    listRowOnlyCount,
    isBalanced
  };
}

function normalizeForKey(value: string | undefined): string {
  return (value || '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

function computeCanonicalKey(
  raw: RawSweepThreadInput,
  existingThreads: Record<string, ThreadCapture>
): string {
  const cid = raw.conversationId?.trim();
  if (cid) return cid;

  if (raw.key && existingThreads[raw.key]) {
    return raw.key;
  }

  const normSubj = normalizeForKey(raw.subject);
  const normSummary = normalizeForKey(raw.listRowSummary).slice(0, 120);

  if (normSubj || normSummary) {
    const composite = `subj:${normSubj}|${normSummary}`;
    if (existingThreads[composite]) return composite;

    // Also check if an existing list_row_only thread with matching listRowSummary and empty subject can upgrade
    if (normSummary) {
      for (const existing of Object.values(existingThreads)) {
        if (
          !existing.conversationId &&
          normalizeForKey(existing.listRowSummary).slice(0, 120) === normSummary &&
          (!existing.subject || existing.subject === raw.subject)
        ) {
          return existing.key;
        }
      }
    }
    return composite;
  }

  return raw.key?.trim() || `thread_${Math.random().toString(36).slice(2, 10)}`;
}

function mergeApiMessages(existing: ApiMessage[], incoming: ApiMessage[]): ApiMessage[] {
  const byId = new Map<string, ApiMessage>();
  for (const msg of [...existing, ...incoming]) {
    const id =
      msg.messageId?.trim() ||
      `${msg.dateTimeSent}|${msg.subject}|${(msg.uniqueBodyText || msg.bodyText || '').slice(0, 80)}`;
    const prev = byId.get(id);
    if (!prev) {
      byId.set(id, msg);
    } else {
      byId.set(id, {
        ...prev,
        ...msg,
        uniqueBodyText: msg.uniqueBodyText || prev.uniqueBodyText,
        bodyText: msg.bodyText || prev.bodyText
      });
    }
  }
  return Array.from(byId.values()).sort((a, b) =>
    (a.dateTimeSent || '').localeCompare(b.dateTimeSent || '')
  );
}

const MONTH_NAME_MAP: Record<string, number> = {
  jan: 1,
  january: 1,
  feb: 2,
  february: 2,
  mar: 3,
  march: 3,
  apr: 4,
  april: 4,
  may: 5,
  jun: 6,
  june: 6,
  jul: 7,
  july: 7,
  aug: 8,
  august: 8,
  sep: 9,
  sept: 9,
  september: 9,
  oct: 10,
  october: 10,
  nov: 11,
  november: 11,
  dec: 12,
  december: 12
};

export function extractDatesFromText(text: string): string[] {
  const dates: string[] = [];
  if (!text) return dates;

  const isoMatches = text.match(/\b20\d{2}-\d{2}-\d{2}\b/g) || [];
  dates.push(...isoMatches);

  const slashMatches = text.match(/\b(\d{1,2})\/(\d{1,2})\/(20\d{2})\b/g) || [];
  for (const m of slashMatches) {
    const parts = m.split('/');
    const d = Number(parts[0]);
    const mo = Number(parts[1]);
    const y = Number(parts[2]);
    if (mo >= 1 && mo <= 12 && d >= 1 && d <= 31) {
      dates.push(`${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`);
    }
  }

  const dmyRe =
    /\b(\d{1,2})(?:st|nd|rd|th)?\s+(Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\s+(20\d{2})\b/gi;
  let m: RegExpExecArray | null;
  while ((m = dmyRe.exec(text)) !== null) {
    const d = Number(m[1]);
    const mo = MONTH_NAME_MAP[m[2].toLowerCase()];
    const y = Number(m[3]);
    if (mo && d >= 1 && d <= 31) {
      dates.push(`${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`);
    }
  }

  const mdyRe =
    /\b(Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(20\d{2})\b/gi;
  while ((m = mdyRe.exec(text)) !== null) {
    const mo = MONTH_NAME_MAP[m[1].toLowerCase()];
    const d = Number(m[2]);
    const y = Number(m[3]);
    if (mo && d >= 1 && d <= 31) {
      dates.push(`${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`);
    }
  }

  return dates;
}

function computeDateBounds(
  apiMessages: ApiMessage[],
  readingPaneText: string,
  listRowSummary: string
): { earliestDate: string; latestDate: string } {
  const allDates: string[] = [];

  for (const msg of apiMessages) {
    if (msg.dateTimeSent) {
      const iso = msg.dateTimeSent.slice(0, 10);
      if (/^\d{4}-\d{2}-\d{2}$/.test(iso)) allDates.push(iso);
    }
  }

  if (allDates.length === 0) {
    allDates.push(...extractDatesFromText(readingPaneText));
    allDates.push(...extractDatesFromText(listRowSummary));
  }

  if (allDates.length === 0) return { earliestDate: '', latestDate: '' };

  allDates.sort();
  return {
    earliestDate: allDates[0],
    latestDate: allDates[allDates.length - 1]
  };
}

function resolveCaptureSource(
  apiMessages: ApiMessage[],
  readingPaneText: string
): CaptureSource {
  const hasApiBody = apiMessages.some(
    (m) => Boolean((m.uniqueBodyText || m.bodyText || '').trim())
  );
  if (hasApiBody) return 'api';
  if (readingPaneText.trim().length > 0) return 'reading_pane';
  if (apiMessages.length > 0) return 'api';
  return 'list_row_only';
}

function buildCleanBodyText(
  apiMessages: ApiMessage[],
  readingPaneText: string,
  listRowSummary: string
): string {
  if (apiMessages.length > 0) {
    const seen = new Set<string>();
    const parts: string[] = [];
    for (const msg of apiMessages) {
      const rawBody = (msg.uniqueBodyText || msg.bodyText || '').trim();
      const cleaned = stripBoilerplateAndDisclaimers(rawBody);
      if (!cleaned) continue;
      const dedupeKey = cleaned.toLowerCase();
      if (seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);
      parts.push(cleaned);
    }
    if (parts.length > 0) return parts.join('\n\n');
  }

  if (readingPaneText.trim()) {
    return stripBoilerplateAndDisclaimers(readingPaneText);
  }

  return listRowSummary.trim();
}

export function preParseAndMergeSweep(
  investigation: Investigation,
  rawThreads: RawSweepThreadInput[],
  sweepMeta?: Partial<SweepMeta>
): {
  investigation: Investigation;
  candidateThreads: ThreadCapture[];
  accounting: AuditAccounting;
} {
  const nextThreads: Record<string, ThreadCapture> = { ...investigation.threads };
  let newUniqueCount = 0;
  let upgradedCount = 0;

  for (const raw of rawThreads) {
    const key = computeCanonicalKey(raw, nextThreads);
    const existing = nextThreads[key];

    const incomingKeywords = (raw.matchedKeywords || []).map((k) => k.trim()).filter(Boolean);
    const incomingApi = raw.apiMessages || [];
    const incomingPane = (raw.readingPaneText || '').trim();
    const incomingSubject = (raw.subject || '').trim();
    const incomingSummary = (raw.listRowSummary || '').trim();

    if (!existing) {
      newUniqueCount++;
    }

    const mergedKeywords = Array.from(
      new Set([...(existing?.matchedKeywords || []), ...incomingKeywords])
    );
    const mergedApi = mergeApiMessages(existing?.apiMessages || [], incomingApi);
    const mergedPane =
      incomingPane.length >= (existing?.readingPaneText || '').length
        ? incomingPane
        : existing?.readingPaneText || '';
    const mergedSubject = incomingSubject || existing?.subject || '';
    const mergedSummary = incomingSummary || existing?.listRowSummary || '';
    const mergedCid = raw.conversationId?.trim() || existing?.conversationId || null;

    const captureSource = resolveCaptureSource(mergedApi, mergedPane);
    if (existing && existing.captureSource === 'list_row_only' && captureSource !== 'list_row_only') {
      upgradedCount++;
    }

    const cleanBodyText = buildCleanBodyText(mergedApi, mergedPane, mergedSummary);
    const { earliestDate, latestDate } = computeDateBounds(mergedApi, mergedPane, mergedSummary);

    const draftThread: ThreadCapture = {
      key,
      conversationId: mergedCid,
      captureSource,
      subject: mergedSubject,
      listRowSummary: mergedSummary,
      matchedKeywords: mergedKeywords,
      readingPaneText: mergedPane,
      apiMessages: mergedApi,
      cleanBodyText,
      snippetWindow: '',
      earliestDate,
      latestDate,
      participantHits: {}
    };

    draftThread.participantHits = matchParticipantsForThread(
      draftThread,
      investigation.brief.participants
    );
    draftThread.snippetWindow = extractSnippetWindow(
      cleanBodyText,
      investigation.brief.keywords,
      investigation.brief.participants
    );

    nextThreads[key] = draftThread;
  }

  const now = new Date().toISOString();
  const nextSweep: SweepMeta = {
    id: sweepMeta?.id || `sweep_${Date.now().toString(36)}`,
    startedAt: sweepMeta?.startedAt || now,
    completedAt: sweepMeta?.completedAt || now,
    keywordsSearched: sweepMeta?.keywordsSearched || [...investigation.brief.keywords],
    rawCaptureCount: sweepMeta?.rawCaptureCount ?? rawThreads.length,
    newUniqueCount: sweepMeta?.newUniqueCount ?? newUniqueCount,
    upgradedCount: sweepMeta?.upgradedCount ?? upgradedCount
  };

  // Re-evaluate automated noise across all threads
  const automatedExclusions: ExclusionEntry[] = [];
  for (const thread of Object.values(nextThreads)) {
    const noiseCheck = detectAutomatedNoise(thread, investigation.brief.participants);
    if (noiseCheck.isNoise) {
      automatedExclusions.push({
        key: thread.key,
        subject: thread.subject || '(No Subject)',
        earliestDate: thread.earliestDate,
        latestDate: thread.latestDate,
        matchedKeywords: [...thread.matchedKeywords],
        category: 'AUTOMATED_NOISE',
        reason: noiseCheck.reason,
        captureSource: thread.captureSource
      });
    }
  }

  const { candidateThreads, strictFilterExclusions } = applyParticipantFilterMode(
    nextThreads,
    investigation.brief,
    automatedExclusions
  );

  // Preserve Stage 1 BOILERPLATE_NOISE triage verdicts in the exclusionLog
  const boilerplateFromTriage: ExclusionEntry[] = [];
  const alreadyExcluded = new Set([
    ...automatedExclusions.map((e) => e.key),
    ...strictFilterExclusions.map((e) => e.key)
  ]);
  for (const verdict of Object.values(investigation.triageVerdicts)) {
    if (
      verdict.classification === 'BOILERPLATE_NOISE' &&
      !alreadyExcluded.has(verdict.key) &&
      nextThreads[verdict.key]
    ) {
      const t = nextThreads[verdict.key];
      boilerplateFromTriage.push({
        key: t.key,
        subject: t.subject || '(No Subject)',
        earliestDate: t.earliestDate,
        latestDate: t.latestDate,
        matchedKeywords: [...t.matchedKeywords],
        category: 'BOILERPLATE_NOISE',
        reason: verdict.oneLineSummary || 'Classified as Boilerplate Noise during Triage',
        captureSource: t.captureSource
      });
    }
  }

  const exclusionLog = [
    ...automatedExclusions,
    ...strictFilterExclusions,
    ...boilerplateFromTriage
  ];

  const attributionMatrix = buildAttributionMatrix(
    nextThreads,
    investigation.brief.participants,
    investigation.triageVerdicts
  );

  const updatedInvestigation: Investigation = {
    ...investigation,
    updatedAt: now,
    rawCaptureCount: investigation.rawCaptureCount + rawThreads.length,
    sweeps: [...investigation.sweeps, nextSweep],
    threads: nextThreads,
    exclusionLog,
    attributionMatrix
  };

  const accounting = computeAuditAccounting(updatedInvestigation);
  return {
    investigation: updatedInvestigation,
    candidateThreads,
    accounting
  };
}

export function parseImportedJsonPayload(
  rawJson: unknown
):
  | { kind: 'gripe_investigation'; investigation: Investigation }
  | {
      kind: 'legacy_console_export';
      keywordsSearched: string[];
      rawThreads: RawSweepThreadInput[];
    } {
  if (!rawJson || typeof rawJson !== 'object' || Array.isArray(rawJson)) {
    throw new Error('Invalid JSON import: expected an object payload.');
  }

  const obj = rawJson as Record<string, unknown>;

  // Native GRIPE Investigation snapshot
  if (obj.brief && typeof obj.brief === 'object' && obj.threads && !Array.isArray(obj.threads)) {
    const base = createEmptyInvestigation({
      id: typeof obj.id === 'string' ? obj.id : undefined,
      title: typeof obj.title === 'string' ? obj.title : undefined,
      brief: obj.brief as Investigation['brief']
    });
    const inv: Investigation = {
      ...base,
      createdAt: typeof obj.createdAt === 'string' ? obj.createdAt : base.createdAt,
      updatedAt: typeof obj.updatedAt === 'string' ? obj.updatedAt : base.updatedAt,
      sweeps: Array.isArray(obj.sweeps) ? (obj.sweeps as SweepMeta[]) : [],
      rawCaptureCount:
        typeof obj.rawCaptureCount === 'number'
          ? obj.rawCaptureCount
          : Object.keys(obj.threads as Record<string, unknown>).length,
      threads: obj.threads as Record<string, ThreadCapture>,
      triageVerdicts:
        obj.triageVerdicts && typeof obj.triageVerdicts === 'object'
          ? (obj.triageVerdicts as Investigation['triageVerdicts'])
          : {},
      exclusionLog: Array.isArray(obj.exclusionLog)
        ? (obj.exclusionLog as ExclusionEntry[])
        : [],
      attributionMatrix: Array.isArray(obj.attributionMatrix)
        ? (obj.attributionMatrix as Investigation['attributionMatrix'])
        : [],
      report: (obj.report as Investigation['report']) ?? null
    };
    return { kind: 'gripe_investigation', investigation: inv };
  }

  // Legacy DevTools console-script export: { exportedAt, keywordsSearched, threads: [...] }
  if (Array.isArray(obj.threads)) {
    const keywordsSearched = Array.isArray(obj.keywordsSearched)
      ? obj.keywordsSearched.map((k) => String(k))
      : [];

    const rawThreads: RawSweepThreadInput[] = obj.threads.map((item) => {
      const row = (item && typeof item === 'object' ? item : {}) as Record<string, unknown>;
      return {
        key: typeof row.key === 'string' ? row.key : undefined,
        conversationId:
          typeof row.conversationId === 'string' ? row.conversationId : null,
        subject: typeof row.subject === 'string' ? row.subject : '',
        listRowSummary:
          typeof row.listRowSummary === 'string' ? row.listRowSummary : '',
        matchedKeywords: Array.isArray(row.matchedKeywords)
          ? row.matchedKeywords.map((k) => String(k))
          : [],
        readingPaneText:
          typeof row.readingPaneText === 'string' ? row.readingPaneText : '',
        apiMessages: Array.isArray(row.apiMessages)
          ? (row.apiMessages as ApiMessage[])
          : []
      };
    });

    return {
      kind: 'legacy_console_export',
      keywordsSearched,
      rawThreads
    };
  }

  throw new Error(
    'Unrecognized JSON format: expected a GRIPE Investigation snapshot or legacy console-script threads export.'
  );
}
