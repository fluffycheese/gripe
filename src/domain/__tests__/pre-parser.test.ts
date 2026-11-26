import { describe, expect, it } from 'vitest';
import { parseParticipantsInput } from '../attribution.js';
import { generateStandaloneConsoleScript } from '../console-script.js';
import {
  computeAuditAccounting,
  detectAutomatedNoise,
  extractSnippetWindow,
  parseImportedJsonPayload,
  preParseAndMergeSweep,
  stripBoilerplateAndDisclaimers
} from '../pre-parser.js';
import { createEmptyInvestigation } from '../types.js';

describe('stripBoilerplateAndDisclaimers and extractSnippetWindow', () => {
  it('strips confidentiality notices, external warnings, and signature blocks', () => {
    const raw = [
      'CAUTION: This email originated from outside of the organization.',
      '',
      'Hi Evelyn, the backup server failed again last night.',
      '',
      'Please consider the environment before printing this email.',
      '',
      '--',
      'Marcus Thorne',
      'Operations Manager',
      'Tel: 01234 567890',
      '',
      'CONFIDENTIALITY NOTICE: This email and any attachments are confidential and intended solely for the addressee.'
    ].join('\n');

    const cleaned = stripBoilerplateAndDisclaimers(raw);
    expect(cleaned).toContain('Hi Evelyn, the backup server failed again last night.');
    expect(cleaned).not.toContain('CONFIDENTIALITY NOTICE');
    expect(cleaned).not.toContain('originated from outside');
    expect(cleaned).not.toContain('environment before printing');
  });

  it('extracts bounded +/-400 char windows around keywords and participants', () => {
    const padding = 'A'.repeat(1000);
    const body = `${padding} Critical Veeam backup failure reported by Evelyn Vance on FS1. ${padding}`;
    const participants = parseParticipantsInput('Evelyn Vance <evelyn@example.com>');
    const windowText = extractSnippetWindow(body, ['veeam'], participants, 1200);

    expect(windowText.length).toBeLessThanOrEqual(1200);
    expect(windowText).toContain('Veeam backup failure');
    expect(windowText).toContain('Evelyn Vance');
  });
});

describe('preParseAndMergeSweep invariants', () => {
  const participants = parseParticipantsInput(
    'Evelyn Vance <evelyn@example.com> | Security Lead\nMarcus Thorne <marcus@example.com> | Ops Lead'
  );

  it('deduplicates by conversationId and normalized subject+summary, and prefers uniqueBodyText', () => {
    const inv = createEmptyInvestigation({
      title: 'Backup Audit',
      brief: {
        goal: 'Investigate backup failures',
        keywords: ['backup', 'veeam'],
        participants
      }
    });

    const result = preParseAndMergeSweep(inv, [
      {
        conversationId: 'conv-100',
        subject: 'Backup Alert',
        listRowSummary: 'Evelyn Vance - Backup Alert',
        matchedKeywords: ['backup'],
        readingPaneText: 'Raw quoted pane text that repeats history',
        apiMessages: [
          {
            messageId: 'm1',
            subject: 'Backup Alert',
            dateTimeSent: '2026-04-01T09:00:00Z',
            from: { Name: 'Evelyn Vance', EmailAddress: 'evelyn@example.com' },
            to: [{ Name: 'Marcus Thorne', EmailAddress: 'marcus@example.com' }],
            cc: [],
            uniqueBodyText: 'Veeam backup failed on FS1.',
            bodyText: 'Veeam backup failed on FS1. > Quoted old chain'
          },
          {
            messageId: 'm2',
            subject: 'Backup Alert',
            dateTimeSent: '2026-04-01T10:00:00Z',
            from: { Name: 'Marcus Thorne', EmailAddress: 'marcus@example.com' },
            to: [{ Name: 'Evelyn Vance', EmailAddress: 'evelyn@example.com' }],
            cc: [],
            uniqueBodyText: 'Veeam backup failed on FS1.',
            bodyText: 'Duplicate body text'
          }
        ]
      },
      {
        conversationId: 'conv-100',
        subject: 'Backup Alert',
        listRowSummary: 'Evelyn Vance - Backup Alert',
        matchedKeywords: ['veeam'],
        readingPaneText: ''
      },
      {
        conversationId: null,
        subject: 'Legacy File Server',
        listRowSummary: 'Marcus Thorne - Legacy File Server',
        matchedKeywords: ['backup'],
        readingPaneText: 'From: Marcus Thorne <marcus@example.com>\n\nFS1 disk full.'
      },
      {
        conversationId: null,
        subject: 'Legacy File Server',
        listRowSummary: 'Marcus Thorne - Legacy File Server',
        matchedKeywords: ['veeam'],
        readingPaneText: 'From: Marcus Thorne <marcus@example.com>\n\nFS1 disk full.'
      }
    ]);

    expect(result.accounting.rawCaptureCount).toBe(4);
    expect(result.accounting.totalUniqueThreads).toBe(2);
    expect(result.accounting.isBalanced).toBe(true);

    const conv100 = result.investigation.threads['conv-100'];
    expect(conv100.captureSource).toBe('api');
    expect(conv100.matchedKeywords).toEqual(['backup', 'veeam']);
    // Deduplicated repeated uniqueBodyText
    expect(conv100.cleanBodyText).toBe('Veeam backup failed on FS1.');
    expect(conv100.participantHits['evelyn-vance']).toEqual(['from', 'to']);
    expect(conv100.participantHits['marcus-thorne']).toEqual(['from', 'to']);
  });

  it('preserves PaneLen: 0 (list_row_only) hits and upgrades them on merge', () => {
    const inv = createEmptyInvestigation({
      title: 'Attachment Hit Audit',
      brief: {
        goal: 'Check attachment hits',
        keywords: ['policy'],
        participants
      }
    });

    const pass1 = preParseAndMergeSweep(inv, [
      {
        conversationId: 'conv-pane-zero',
        subject: 'Security Policy.pdf',
        listRowSummary: 'Evelyn Vance | Security Policy.pdf attachment',
        matchedKeywords: ['policy'],
        readingPaneText: ''
      }
    ]);

    expect(pass1.accounting.totalUniqueThreads).toBe(1);
    expect(pass1.accounting.listRowOnlyCount).toBe(1);
    expect(pass1.accounting.isBalanced).toBe(true);
    expect(pass1.investigation.threads['conv-pane-zero'].captureSource).toBe('list_row_only');
    expect(pass1.investigation.threads['conv-pane-zero'].cleanBodyText).toBe(
      'Evelyn Vance | Security Policy.pdf attachment'
    );

    const pass2 = preParseAndMergeSweep(pass1.investigation, [
      {
        conversationId: 'conv-pane-zero',
        subject: 'Security Policy.pdf',
        listRowSummary: 'Evelyn Vance | Security Policy.pdf attachment',
        matchedKeywords: ['audit'],
        readingPaneText:
          'From: Evelyn Vance <evelyn@example.com>\nTo: Marcus Thorne <marcus@example.com>\n\nAttached the updated security policy for review.'
      }
    ]);

    expect(pass2.accounting.totalUniqueThreads).toBe(1);
    expect(pass2.accounting.listRowOnlyCount).toBe(0);
    expect(pass2.accounting.isBalanced).toBe(true);
    expect(pass2.investigation.sweeps[1].upgradedCount).toBe(1);
    expect(pass2.investigation.threads['conv-pane-zero'].captureSource).toBe('reading_pane');
    expect(pass2.investigation.threads['conv-pane-zero'].matchedKeywords).toEqual([
      'policy',
      'audit'
    ]);
    expect(pass2.investigation.threads['conv-pane-zero'].participantHits['evelyn-vance']).toEqual([
      'from'
    ]);
  });

  it('auto-classifies transactional automated noise unless authored by a tracked Participant', () => {
    const inv = createEmptyInvestigation({
      title: 'Noise Classification',
      brief: {
        goal: 'Filter noise cleanly',
        keywords: ['delivery', 'quarantine', 'backup'],
        participants
      }
    });

    const res = preParseAndMergeSweep(inv, [
      {
        conversationId: 'noise-noreply',
        subject: 'Daily Backup Status',
        listRowSummary: 'noreply@vendor.example.com Daily Backup Status',
        matchedKeywords: ['backup'],
        readingPaneText: 'From: System <noreply@vendor.example.com>\n\nAutomated nightly report.'
      },
      {
        conversationId: 'noise-courier',
        subject: 'Your DPD parcel delivery tracking',
        listRowSummary: 'DPD parcel out for delivery',
        matchedKeywords: ['delivery'],
        readingPaneText: 'Your DPD parcel shipment will arrive today.'
      },
      {
        conversationId: 'noise-quarantine',
        subject: 'Microsoft 365 Quarantine Daily Digest',
        listRowSummary: 'End user spam digest',
        matchedKeywords: ['quarantine'],
        readingPaneText: 'You have 2 held messages in quarantine.'
      },
      {
        conversationId: 'real-from-participant',
        subject: 'Quarantine alert review',
        listRowSummary: 'Evelyn Vance',
        matchedKeywords: ['quarantine'],
        readingPaneText:
          'From: Evelyn Vance <evelyn@example.com>\n\nPlease review the quarantine policy exception.'
      }
    ]);

    expect(res.accounting.totalUniqueThreads).toBe(4);
    expect(res.accounting.automatedNoiseCount).toBe(3);
    expect(res.accounting.unclassifiedCount).toBe(1);
    expect(res.accounting.isBalanced).toBe(true);
    expect(res.candidateThreads.map((t) => t.key)).toEqual(['real-from-participant']);

    const checkReal = detectAutomatedNoise(
      res.investigation.threads['real-from-participant'],
      participants
    );
    expect(checkReal.isNoise).toBe(false);
  });

  it('maintains 100% audit accounting across triage verdicts and strict participant filter', () => {
    const inv = createEmptyInvestigation({
      title: 'Full Accounting Check',
      brief: {
        goal: 'Verify balanced counts',
        keywords: ['backup'],
        participants,
        participantMode: 'strict_filter'
      }
    });

    const merged = preParseAndMergeSweep(inv, [
      {
        conversationId: 'c1',
        subject: 'Direct warning',
        matchedKeywords: ['backup'],
        readingPaneText: 'From: Evelyn Vance <evelyn@example.com>\n\nBackups failed.'
      },
      {
        conversationId: 'c2',
        subject: 'Context note',
        matchedKeywords: ['backup'],
        readingPaneText: 'To: Marcus Thorne <marcus@example.com>\n\nScheduled maintenance.'
      },
      {
        conversationId: 'c3',
        subject: 'Vendor newsletter',
        matchedKeywords: ['backup'],
        readingPaneText: 'From: news@vendor.example.org\n\nGeneral product tips.'
      },
      {
        conversationId: 'c4',
        subject: 'Automated alert',
        matchedKeywords: ['backup'],
        readingPaneText: 'From: noreply@vendor.example.org\n\nAuto ping.'
      }
    ]);

    // c4 -> AUTOMATED_NOISE; c3 -> BOILERPLATE_NOISE via strict_filter
    expect(merged.candidateThreads.map((t) => t.key)).toEqual(['c1', 'c2']);

    merged.investigation.triageVerdicts = {
      c1: {
        key: 'c1',
        classification: 'DIRECT_EVIDENCE',
        channelGroup: 'Security Lead',
        oneLineSummary: 'Backups failed',
        verbatimQuote: 'Backups failed.',
        complianceTerms: ['Backup']
      },
      c2: {
        key: 'c2',
        classification: 'RELEVANT_CONTEXT',
        channelGroup: 'Ops Lead',
        oneLineSummary: 'Maintenance window',
        verbatimQuote: 'Scheduled maintenance.',
        complianceTerms: []
      }
    };

    const accounting = computeAuditAccounting(merged.investigation);
    expect(accounting.totalUniqueThreads).toBe(4);
    expect(accounting.directEvidenceCount).toBe(1);
    expect(accounting.relevantContextCount).toBe(1);
    expect(accounting.substantiveEvidenceCount).toBe(2);
    expect(accounting.automatedNoiseCount).toBe(1);
    expect(accounting.boilerplateNoiseCount).toBe(1);
    expect(accounting.unclassifiedCount).toBe(0);
    expect(accounting.isBalanced).toBe(true);
  });
});

describe('parseImportedJsonPayload and generateStandaloneConsoleScript', () => {
  it('imports both legacy DevTools console-script JSON and native GRIPE Investigation snapshots', () => {
    const legacy = {
      exportedAt: '2026-04-01T12:00:00Z',
      keywordsSearched: ['backup', 'firewall'],
      totalThreads: 1,
      threads: [
        {
          key: 'conv-legacy-1',
          conversationId: 'conv-legacy-1',
          subject: 'Legacy Backup',
          listRowSummary: 'Evelyn Vance - Legacy Backup',
          matchedKeywords: ['backup'],
          readingPaneText: 'Legacy pane text',
          apiMessages: []
        }
      ]
    };

    const parsedLegacy = parseImportedJsonPayload(legacy);
    expect(parsedLegacy.kind).toBe('legacy_console_export');
    if (parsedLegacy.kind === 'legacy_console_export') {
      expect(parsedLegacy.keywordsSearched).toEqual(['backup', 'firewall']);
      expect(parsedLegacy.rawThreads).toHaveLength(1);
      expect(parsedLegacy.rawThreads[0].conversationId).toBe('conv-legacy-1');
    }

    const inv = createEmptyInvestigation({ id: 'inv-snap-1', title: 'Snapshot' });
    const parsedSnap = parseImportedJsonPayload(inv);
    expect(parsedSnap.kind).toBe('gripe_investigation');
    if (parsedSnap.kind === 'gripe_investigation') {
      expect(parsedSnap.investigation.id).toBe('inv-snap-1');
    }

    expect(() => parseImportedJsonPayload({ unexpected: true })).toThrow();
  });

  it('generates a TrustedHTML-safe console script with delta skip and from:me support', () => {
    const script = generateStandaloneConsoleScript(
      {
        goal: 'Audit legacy servers',
        keywords: ['fs1', 'veeam'],
        maxRowsPerKeyword: 75,
        fromMeOnly: true,
        participants: [],
        participantMode: 'spotlight'
      },
      ['conv-known-1']
    );

    expect(script).toContain('"fs1"');
    expect(script).toContain('"veeam"');
    expect(script).toContain('conv-known-1');
    expect(script).toContain('const MAX_DOM_ROWS_PER_KW = 75;');
    expect(script).toContain('const USE_FROM_ME_PREFIX = true;');
    expect(script).not.toContain('innerHTML');
  });
});
