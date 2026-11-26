import { describe, expect, it } from 'vitest';
import {
  applyParticipantFilterMode,
  buildAttributionMatrix,
  matchParticipantsForThread,
  parseParticipantsInput
} from '../attribution.js';
import type {
  ExclusionEntry,
  InvestigationBrief,
  ThreadCapture,
  TriageVerdict
} from '../types.js';

describe('parseParticipantsInput', () => {
  it('parses pipe-delimited roles, angle-bracket emails, comma-separated entries, and aliases', () => {
    const input = [
      'Arthur Pendelton <ArthurPendelton@example.com> | Estate Principal',
      'Evelyn Vance <evelyn@example.com>, Marcus Thorne <marcus@example.com> | Ops Lead | Marc; M. Thorne',
      'compliance@example.org',
      'External Auditor'
    ].join('\n');

    const participants = parseParticipantsInput(input);
    expect(participants).toHaveLength(5);

    expect(participants[0]).toEqual({
      id: 'arthur-pendelton',
      name: 'Arthur Pendelton',
      email: 'ArthurPendelton@example.com',
      roleLabel: 'Estate Principal',
      aliases: []
    });

    expect(participants[1]).toEqual({
      id: 'evelyn-vance',
      name: 'Evelyn Vance',
      email: 'evelyn@example.com',
      roleLabel: 'Participant',
      aliases: []
    });

    expect(participants[2]).toEqual({
      id: 'marcus-thorne',
      name: 'Marcus Thorne',
      email: 'marcus@example.com',
      roleLabel: 'Ops Lead',
      aliases: ['Marc', 'M. Thorne']
    });

    expect(participants[3]).toEqual({
      id: 'compliance',
      name: 'compliance',
      email: 'compliance@example.org',
      roleLabel: 'Participant',
      aliases: []
    });

    expect(participants[4]).toEqual({
      id: 'external-auditor',
      name: 'External Auditor',
      roleLabel: 'Participant',
      aliases: []
    });
  });

  it('disambiguates duplicate participant IDs deterministically', () => {
    const participants = parseParticipantsInput('Alex Smith\nAlex Smith <alex2@example.com>');
    expect(participants.map((p) => p.id)).toEqual(['alex-smith', 'alex-smith-2']);
  });
});

describe('matchParticipantsForThread', () => {
  const participants = parseParticipantsInput(
    [
      'Evelyn Vance <evelyn@example.com> | Security Lead | Evie',
      'Marcus Thorne <marcus@example.com> | Ops Lead',
      'Al <al@example.com> | Advisor'
    ].join('\n')
  );

  it('distinguishes from, to, cc, and body across apiMessages without leaking header hits into body', () => {
    const hits = matchParticipantsForThread(
      {
        subject: 'Quarterly Patch Review',
        listRowSummary: '',
        readingPaneText: '',
        cleanBodyText: 'Please confirm if Marcus Thorne reviewed the firewall rules.',
        apiMessages: [
          {
            messageId: 'm1',
            subject: 'Quarterly Patch Review',
            dateTimeSent: '2026-03-10T10:00:00Z',
            from: { Name: 'Evelyn Vance', EmailAddress: 'evelyn@example.com' },
            to: [{ Name: 'Ops Team', EmailAddress: 'ops@example.com' }],
            cc: ['Al <al@example.com>'],
            uniqueBodyText: 'Please confirm if Marcus Thorne reviewed the firewall rules.',
            bodyText: ''
          }
        ]
      },
      participants
    );

    expect(hits['evelyn-vance']).toEqual(['from']);
    expect(hits['marcus-thorne']).toEqual(['body']);
    expect(hits['al']).toEqual(['cc']);
  });

  it('parses From:, To:, Cc: header lines and wrapped recipients from readingPaneText', () => {
    const hits = matchParticipantsForThread(
      {
        subject: 'Legacy Backup Failure',
        listRowSummary: '',
        readingPaneText: [
          'From: Marcus Thorne <marcus@example.com>',
          'To: Operations <ops@example.com>;',
          '  Evelyn Vance <evelyn@example.com>',
          'Cc: Al <al@example.com>',
          '',
          'Hi team, Evie flagged that backups are failing. Also check the retention log.'
        ].join('\n'),
        apiMessages: [],
        cleanBodyText: ''
      },
      participants
    );

    expect(hits['marcus-thorne']).toEqual(['from']);
    expect(hits['evelyn-vance']).toEqual(['to', 'body']);
    expect(hits['al']).toEqual(['cc']);
  });

  it('does not trigger partial-word false positives on short names like Al', () => {
    const hits = matchParticipantsForThread(
      {
        subject: 'Annual calibration notice',
        listRowSummary: '',
        readingPaneText: '',
        apiMessages: [],
        cleanBodyText: 'Also note that all systems are normal and total capacity is fine.'
      },
      participants
    );

    expect(hits['al']).toBeUndefined();
  });
});

describe('buildAttributionMatrix and applyParticipantFilterMode', () => {
  const participants = parseParticipantsInput(
    'Evelyn Vance <evelyn@example.com> | Security Lead\nMarcus Thorne <marcus@example.com> | Ops Lead'
  );

  const threads: Record<string, ThreadCapture> = {
    t1: {
      key: 't1',
      conversationId: 't1',
      captureSource: 'api',
      subject: 'Firewall Gap',
      listRowSummary: 'Firewall Gap',
      matchedKeywords: ['firewall'],
      readingPaneText: '',
      apiMessages: [],
      cleanBodyText: 'Evelyn escalated firewall gap to Marcus.',
      snippetWindow: 'Evelyn escalated firewall gap to Marcus.',
      earliestDate: '2026-02-01',
      latestDate: '2026-02-02',
      participantHits: {
        'evelyn-vance': ['from'],
        'marcus-thorne': ['to', 'body']
      }
    },
    t2: {
      key: 't2',
      conversationId: 't2',
      captureSource: 'reading_pane',
      subject: 'Unrelated Printer Ink',
      listRowSummary: 'Printer ink order',
      matchedKeywords: ['backup'],
      readingPaneText: 'Printer toner order.',
      apiMessages: [],
      cleanBodyText: 'Printer toner order.',
      snippetWindow: 'Printer toner order.',
      earliestDate: '2026-02-03',
      latestDate: '2026-02-03',
      participantHits: {}
    }
  };

  it('builds attribution rows with channel buckets and verdict summaries', () => {
    const verdicts: Record<string, TriageVerdict> = {
      t1: {
        key: 't1',
        classification: 'DIRECT_EVIDENCE',
        channelGroup: 'Security Lead',
        oneLineSummary: 'Escalated unpatched firewall perimeter.',
        verbatimQuote: 'firewall gap',
        complianceTerms: ['Firewall', 'Perimeter']
      }
    };

    const matrix = buildAttributionMatrix(threads, participants, verdicts);
    expect(matrix).toHaveLength(2);

    const evelyn = matrix[0];
    expect(evelyn.fromThreads).toHaveLength(1);
    expect(evelyn.toThreads).toHaveLength(0);
    expect(evelyn.totalUniqueThreads).toBe(1);
    expect(evelyn.summaryProblemsAndImprovements).toContain('Direct Evidence threads: 1');
    expect(evelyn.summaryProblemsAndImprovements).toContain('Firewall, Perimeter');

    const marcus = matrix[1];
    expect(marcus.toThreads).toHaveLength(1);
    expect(marcus.bodyMentionThreads).toHaveLength(1);
    expect(marcus.totalUniqueThreads).toBe(1);
  });

  it('enforces spotlight vs strict_filter modes and respects existing exclusions', () => {
    const baseBrief: InvestigationBrief = {
      goal: 'Audit security gaps',
      keywords: ['firewall', 'backup'],
      maxRowsPerKeyword: 50,
      fromMeOnly: false,
      participants,
      participantMode: 'spotlight'
    };

    const spotlight = applyParticipantFilterMode(threads, baseBrief);
    expect(spotlight.candidateThreads.map((t) => t.key)).toEqual(['t1', 't2']);
    expect(spotlight.strictFilterExclusions).toHaveLength(0);

    const strictBrief: InvestigationBrief = {
      ...baseBrief,
      participantMode: 'strict_filter'
    };
    const strict = applyParticipantFilterMode(threads, strictBrief);
    expect(strict.candidateThreads.map((t) => t.key)).toEqual(['t1']);
    expect(strict.strictFilterExclusions).toHaveLength(1);
    expect(strict.strictFilterExclusions[0]).toMatchObject({
      key: 't2',
      category: 'BOILERPLATE_NOISE',
      reason: 'Excluded by strict Participant filter'
    });

    const existingExclusions: ExclusionEntry[] = [
      {
        key: 't1',
        subject: 'Firewall Gap',
        earliestDate: '2026-02-01',
        latestDate: '2026-02-02',
        matchedKeywords: ['firewall'],
        category: 'AUTOMATED_NOISE',
        reason: 'Test exclusion',
        captureSource: 'api'
      }
    ];
    const withExisting = applyParticipantFilterMode(threads, baseBrief, existingExclusions);
    expect(withExisting.candidateThreads.map((t) => t.key)).toEqual(['t2']);
  });
});
