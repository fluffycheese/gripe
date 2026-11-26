import type {
  ApiMailbox,
  AttributionRow,
  AttributionThreadRef,
  ExclusionEntry,
  InvestigationBrief,
  Participant,
  ParticipantHitChannel,
  ThreadCapture,
  TriageVerdict
} from './types.js';

const CHANNEL_ORDER: ParticipantHitChannel[] = ['from', 'to', 'cc', 'body'];

function slugifyId(raw: string): string {
  const slug = raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return slug || 'participant';
}

function splitParticipantEntries(text: string): string[] {
  const results: string[] = [];
  const lines = text.split(/\r?\n/);

  for (const rawLine of lines) {
    const trimmedLine = rawLine.trim();
    if (!trimmedLine) continue;

    // Split by commas only outside angle brackets and when pipe-separated metadata does not span commas
    let current = '';
    let angleDepth = 0;
    for (let i = 0; i < trimmedLine.length; i++) {
      const ch = trimmedLine[i];
      if (ch === '<') angleDepth++;
      else if (ch === '>' && angleDepth > 0) angleDepth--;

      if (ch === ',' && angleDepth === 0) {
        const segment = current.trim();
        if (segment) results.push(segment);
        current = '';
      } else {
        current += ch;
      }
    }
    const tail = current.trim();
    if (tail) results.push(tail);
  }

  return results;
}

export function parseParticipantsInput(text: string): Participant[] {
  if (!text || !text.trim()) return [];

  const entries = splitParticipantEntries(text);
  const participants: Participant[] = [];
  const usedIds = new Map<string, number>();

  for (const entry of entries) {
    const parts = entry.split('|').map((p) => p.trim());
    const identityPart = parts[0] ?? '';
    const roleLabel = parts[1] || 'Participant';
    const aliasesPart = parts[2] || '';

    if (!identityPart) continue;

    let name = '';
    let email: string | undefined;

    const angleMatch = identityPart.match(/^(.+?)\s*<([^>]+)>$/);
    if (angleMatch) {
      name = angleMatch[1].replace(/^["']|["']$/g, '').trim();
      email = angleMatch[2].trim();
    } else if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(identityPart)) {
      email = identityPart;
      name = identityPart.split('@')[0];
    } else {
      name = identityPart.replace(/^["']|["']$/g, '').trim();
    }

    if (!name && !email) continue;
    if (!name && email) name = email;

    const aliases = aliasesPart
      ? aliasesPart
          .split(/[;]/)
          .map((a) => a.trim())
          .filter(Boolean)
      : [];

    const baseId = slugifyId(name || email || 'participant');
    const seenCount = usedIds.get(baseId) ?? 0;
    usedIds.set(baseId, seenCount + 1);
    const id = seenCount === 0 ? baseId : `${baseId}-${seenCount + 1}`;

    participants.push({
      id,
      name,
      ...(email ? { email } : {}),
      roleLabel,
      aliases
    });
  }

  return participants;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function matchesToken(haystack: string, token: string, isEmail: boolean): boolean {
  const clean = token.trim();
  if (!clean || !haystack) return false;

  if (isEmail) {
    const escaped = escapeRegExp(clean.toLowerCase());
    const re = new RegExp(`(^|[^a-z0-9._+-])${escaped}([^a-z0-9._+-]|$)`, 'i');
    return re.test(haystack);
  }

  const escaped = escapeRegExp(clean);
  const startsAlnum = /^[a-z0-9]/i.test(clean);
  const endsAlnum = /[a-z0-9]$/i.test(clean);
  const prefix = startsAlnum ? '\\b' : '';
  const suffix = endsAlnum ? '\\b' : '';
  const re = new RegExp(`${prefix}${escaped}${suffix}`, 'i');
  return re.test(haystack);
}

function participantMatchesText(text: string, participant: Participant): boolean {
  if (!text) return false;
  if (participant.email && matchesToken(text, participant.email, true)) return true;
  if (participant.name && matchesToken(text, participant.name, false)) return true;
  for (const alias of participant.aliases) {
    if (alias && matchesToken(text, alias, alias.includes('@'))) return true;
  }
  return false;
}

function mailboxToString(mb: ApiMailbox | string | null | undefined): string {
  if (!mb) return '';
  if (typeof mb === 'string') return mb;
  const parts: string[] = [];
  if (mb.Name) parts.push(mb.Name);
  if (mb.EmailAddress) parts.push(`<${mb.EmailAddress}>`);
  return parts.join(' ').trim();
}

interface ParsedHeaderSegments {
  fromLines: string[];
  toLines: string[];
  ccLines: string[];
  nonHeaderLines: string[];
}

const OWA_TIMESTAMP_LINE_RE =
  /^(?:(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)\s+)?(?:\d{4}-\d{2}-\d{2}|\d{1,2}\/\d{1,2}\/20\d{2}|(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\s+\d{1,2})/i;
const OWA_ACTION_OR_GREETING_RE =
  /^(?:Reply(?:\s+all)?|Forward|High importance|Low importance|Show more|View more|Dear\b|Hi\b|Hello\b)/i;
const OWA_GLYPH_ONLY_RE = /^[\uE000-\uF8FF\s;•·]+$/;

function extractHeaderSegments(text: string): ParsedHeaderSegments {
  const fromLines: string[] = [];
  const toLines: string[] = [];
  const ccLines: string[] = [];
  const nonHeaderLines: string[] = [];

  if (!text) {
    return { fromLines, toLines, ccLines, nonHeaderLines };
  }

  const lines = text.split(/\r?\n/);
  let activeHeader: 'from' | 'to' | 'cc' | 'other' | null = null;
  let hasCapturedForHeader = false;
  let blankLinesSinceHeader = 0;
  let headerContinuationCount = 0;

  // Detect OWA DOM header pattern: <Initials>\n<Sender Name>\n...\nReply\n...\nTo:
  const replyIdx = lines.findIndex((l, idx) => idx > 0 && idx < 18 && /^Reply(?:\s+all)?$/i.test(l.trim()));
  if (replyIdx > 1) {
    for (let j = replyIdx - 1; j >= 1; j--) {
      const candidate = lines[j].trim();
      if (!candidate || OWA_GLYPH_ONLY_RE.test(candidate)) continue;
      if (/^[A-Z]{1,3}$/.test(candidate)) continue;
      if (candidate.length <= 70 && !OWA_ACTION_OR_GREETING_RE.test(candidate)) {
        fromLines.push(candidate);
      }
      break;
    }
  }

  for (const line of lines) {
    const trimmed = line.trim();
    const headerMatch = trimmed.match(/^(From|Sender|To|Cc|CC|Bcc|Sent|Date|Subject)\s*:\s*(.*)$/i);
    if (headerMatch) {
      const label = headerMatch[1].toLowerCase();
      const value = headerMatch[2].trim();
      hasCapturedForHeader = Boolean(value);
      blankLinesSinceHeader = 0;
      headerContinuationCount = 0;
      if (label === 'from' || label === 'sender') {
        activeHeader = 'from';
        if (value) fromLines.push(value);
      } else if (label === 'to') {
        activeHeader = 'to';
        if (value) toLines.push(value);
      } else if (label === 'cc') {
        activeHeader = 'cc';
        if (value) ccLines.push(value);
      } else {
        activeHeader = 'other';
      }
      continue;
    }

    if (!trimmed) {
      if (activeHeader && activeHeader !== 'other' && !hasCapturedForHeader && blankLinesSinceHeader === 0) {
        blankLinesSinceHeader++;
        continue;
      }
      activeHeader = null;
      nonHeaderLines.push(line);
      continue;
    }

    if (activeHeader && activeHeader !== 'other') {
      if (OWA_GLYPH_ONLY_RE.test(trimmed)) {
        continue;
      }
      if (OWA_TIMESTAMP_LINE_RE.test(trimmed) || OWA_ACTION_OR_GREETING_RE.test(trimmed)) {
        activeHeader = null;
        nonHeaderLines.push(line);
        continue;
      }

      const looksLikeWrappedRecipient =
        /^\s+/.test(line) ||
        /<[^>]+@[^>]+>/.test(trimmed) ||
        (headerContinuationCount < 10 &&
          trimmed.length <= 90 &&
          !/[.!?]$/.test(trimmed));

      if (looksLikeWrappedRecipient) {
        if (activeHeader === 'from') fromLines.push(trimmed);
        else if (activeHeader === 'to') toLines.push(trimmed);
        else if (activeHeader === 'cc') ccLines.push(trimmed);
        hasCapturedForHeader = true;
        headerContinuationCount++;
        continue;
      }
    }

    activeHeader = null;
    nonHeaderLines.push(line);
  }

  return { fromLines, toLines, ccLines, nonHeaderLines };
}

export function matchParticipantsForThread(
  thread: Pick<
    ThreadCapture,
    'subject' | 'listRowSummary' | 'readingPaneText' | 'apiMessages' | 'cleanBodyText'
  >,
  participants: Participant[]
): Record<string, ParticipantHitChannel[]> {
  const hits: Record<string, ParticipantHitChannel[]> = {};
  if (!participants.length) return hits;

  const fromTexts: string[] = [];
  const toTexts: string[] = [];
  const ccTexts: string[] = [];
  const bodyTexts: string[] = [];

  if (thread.subject) bodyTexts.push(thread.subject);

  for (const msg of thread.apiMessages || []) {
    const fromStr = mailboxToString(msg.from);
    if (fromStr) fromTexts.push(fromStr);
    for (const r of msg.to || []) {
      const s = mailboxToString(r);
      if (s) toTexts.push(s);
    }
    for (const r of msg.cc || []) {
      const s = mailboxToString(r);
      if (s) ccTexts.push(s);
    }
    if (msg.uniqueBodyText || msg.bodyText) {
      const segs = extractHeaderSegments(msg.uniqueBodyText || msg.bodyText);
      fromTexts.push(...segs.fromLines);
      toTexts.push(...segs.toLines);
      ccTexts.push(...segs.ccLines);
      bodyTexts.push(segs.nonHeaderLines.join('\n'));
    }
  }

  if (thread.readingPaneText) {
    const paneSegs = extractHeaderSegments(thread.readingPaneText);
    fromTexts.push(...paneSegs.fromLines);
    toTexts.push(...paneSegs.toLines);
    ccTexts.push(...paneSegs.ccLines);
    if (!thread.cleanBodyText) {
      bodyTexts.push(paneSegs.nonHeaderLines.join('\n'));
    }
  }

  if (thread.cleanBodyText) {
    const cleanSegs = extractHeaderSegments(thread.cleanBodyText);
    fromTexts.push(...cleanSegs.fromLines);
    toTexts.push(...cleanSegs.toLines);
    ccTexts.push(...cleanSegs.ccLines);
    bodyTexts.push(cleanSegs.nonHeaderLines.join('\n'));
  } else if (!thread.readingPaneText && !(thread.apiMessages && thread.apiMessages.length) && thread.listRowSummary) {
    // Only use listRowSummary for body mention fallback when no full message/pane text exists
    bodyTexts.push(thread.listRowSummary);
  }

  const fromCombined = fromTexts.join('\n');
  const toCombined = toTexts.join('\n');
  const ccCombined = ccTexts.join('\n');
  const bodyCombined = bodyTexts.join('\n');

  for (const participant of participants) {
    const matched = new Set<ParticipantHitChannel>();
    if (participantMatchesText(fromCombined, participant)) matched.add('from');
    if (participantMatchesText(toCombined, participant)) matched.add('to');
    if (participantMatchesText(ccCombined, participant)) matched.add('cc');
    if (participantMatchesText(bodyCombined, participant)) matched.add('body');

    // Fallback: credit listRowSummary if no header/body channel matched yet
    if (matched.size === 0 && thread.listRowSummary && participantMatchesText(thread.listRowSummary, participant)) {
      matched.add('body');
    }

    if (matched.size > 0) {
      hits[participant.id] = CHANNEL_ORDER.filter((ch) => matched.has(ch));
    }
  }

  return hits;
}

export function buildAttributionMatrix(
  threads: Record<string, ThreadCapture>,
  participants: Participant[],
  verdicts?: Record<string, TriageVerdict>
): AttributionRow[] {
  const allThreads = Object.values(threads).sort((a, b) => {
    const da = a.latestDate || a.earliestDate || '';
    const db = b.latestDate || b.earliestDate || '';
    return da.localeCompare(db) || a.key.localeCompare(b.key);
  });

  return participants.map((participant) => {
    const fromThreads: AttributionThreadRef[] = [];
    const toThreads: AttributionThreadRef[] = [];
    const ccThreads: AttributionThreadRef[] = [];
    const bodyMentionThreads: AttributionThreadRef[] = [];
    const uniqueKeys = new Set<string>();
    let directEvidenceCount = 0;
    const complianceTerms = new Set<string>();

    for (const thread of allThreads) {
      const channels = thread.participantHits[participant.id];
      if (!channels || channels.length === 0) continue;

      uniqueKeys.add(thread.key);
      const verdict = verdicts?.[thread.key];
      if (verdict) {
        if (verdict.classification === 'DIRECT_EVIDENCE') directEvidenceCount++;
        for (const term of verdict.complianceTerms || []) {
          complianceTerms.add(term);
        }
      }

      const summary =
        verdict?.oneLineSummary ||
        (thread.snippetWindow ? thread.snippetWindow.slice(0, 160).replace(/\s+/g, ' ').trim() : undefined);

      const ref: AttributionThreadRef = {
        key: thread.key,
        subject: thread.subject || '(No Subject)',
        date: thread.latestDate || thread.earliestDate || '',
        channels: [...channels],
        ...(summary ? { summary } : {})
      };

      if (channels.includes('from')) fromThreads.push(ref);
      if (channels.includes('to')) toThreads.push(ref);
      if (channels.includes('cc')) ccThreads.push(ref);
      if (channels.includes('body')) bodyMentionThreads.push(ref);
    }

    const totalUniqueThreads = uniqueKeys.size;
    let summaryProblemsAndImprovements =
      totalUniqueThreads === 0
        ? 'No tracked thread involvement recorded.'
        : `Involved in ${totalUniqueThreads} thread(s) (From: ${fromThreads.length}, To: ${toThreads.length}, Cc: ${ccThreads.length}, Body: ${bodyMentionThreads.length}).`;

    if (directEvidenceCount > 0) {
      summaryProblemsAndImprovements += ` Direct Evidence threads: ${directEvidenceCount}.`;
    }
    if (complianceTerms.size > 0) {
      summaryProblemsAndImprovements += ` Key themes: ${Array.from(complianceTerms).slice(0, 5).join(', ')}.`;
    }

    return {
      participant,
      fromThreads,
      toThreads,
      ccThreads,
      bodyMentionThreads,
      totalUniqueThreads,
      summaryProblemsAndImprovements
    };
  });
}

export function applyParticipantFilterMode(
  threads: Record<string, ThreadCapture>,
  brief: InvestigationBrief,
  existingExclusions: ExclusionEntry[] = []
): {
  candidateThreads: ThreadCapture[];
  strictFilterExclusions: ExclusionEntry[];
} {
  const excludedKeys = new Set(existingExclusions.map((e) => e.key));
  const candidateThreads: ThreadCapture[] = [];
  const strictFilterExclusions: ExclusionEntry[] = [];

  const enforceStrict =
    brief.participantMode === 'strict_filter' && brief.participants.length > 0;

  for (const thread of Object.values(threads)) {
    if (excludedKeys.has(thread.key)) continue;

    const hasParticipantHit = Object.keys(thread.participantHits).length > 0;
    if (enforceStrict && !hasParticipantHit) {
      strictFilterExclusions.push({
        key: thread.key,
        subject: thread.subject || '(No Subject)',
        earliestDate: thread.earliestDate,
        latestDate: thread.latestDate,
        matchedKeywords: [...thread.matchedKeywords],
        category: 'BOILERPLATE_NOISE',
        reason: 'Excluded by strict Participant filter',
        captureSource: thread.captureSource
      });
      continue;
    }

    candidateThreads.push(thread);
  }

  return { candidateThreads, strictFilterExclusions };
}
