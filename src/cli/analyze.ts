import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseParticipantsInput } from '../domain/attribution.js';
import { runInvestigationTriageAndSynthesis } from '../domain/llm-providers.js';
import { parseImportedJsonPayload, preParseAndMergeSweep } from '../domain/pre-parser.js';
import { buildPromptHandoffBundle } from '../domain/prompts.js';
import { buildCompleteReportBundle } from '../domain/reports.js';
import {
  DEFAULT_LLM_CONFIG,
  type Investigation,
  type LlmExecutionConfig,
  type RawSweepThreadInput,
  createEmptyInvestigation
} from '../domain/types.js';
import {
  DEFAULT_SYNTHESIS_MODEL,
  DEFAULT_TRIAGE_MODEL,
  invokeAgyCli,
  resolveAgyBinary
} from './bridge-server.js';

interface AnalyzeCliArgs {
  input: string;
  goal?: string;
  participants?: string;
  keywords?: string;
  title?: string;
  mode: 'handoff' | 'agy';
  out: string;
  triageModel: string;
  synthesisModel: string;
  strictFilter: boolean;
}

function parseCliArgs(argv: string[]): AnalyzeCliArgs {
  const args: AnalyzeCliArgs = {
    input: '',
    mode: 'handoff',
    out: './gripe-output',
    triageModel: DEFAULT_TRIAGE_MODEL,
    synthesisModel: DEFAULT_SYNTHESIS_MODEL,
    strictFilter: false
  };

  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i];
    const next = argv[i + 1];
    if (flag === '--input' && next) {
      args.input = next;
      i++;
    } else if (flag === '--goal' && next) {
      args.goal = next;
      i++;
    } else if (flag === '--participants' && next) {
      args.participants = next;
      i++;
    } else if (flag === '--keywords' && next) {
      args.keywords = next;
      i++;
    } else if (flag === '--title' && next) {
      args.title = next;
      i++;
    } else if (flag === '--mode' && next) {
      if (next !== 'handoff' && next !== 'agy') {
        throw new Error(`Invalid --mode "${next}". Expected "handoff" or "agy".`);
      }
      args.mode = next;
      i++;
    } else if (flag === '--out' && next) {
      args.out = next;
      i++;
    } else if (flag === '--triage-model' && next) {
      args.triageModel = next;
      i++;
    } else if (flag === '--synthesis-model' && next) {
      args.synthesisModel = next;
      i++;
    } else if (flag === '--strict-filter') {
      args.strictFilter = true;
    } else if (flag === '--help' || flag === '-h') {
      console.log(
        [
          'Usage: npm run analyze -- --input <export.json> [options]',
          '',
          'Options:',
          '  --input <path>            Path to GRIPE snapshot or legacy OWA JSON export (required)',
          '  --goal "<text>"           Investigation goal override',
          '  --participants "<list>"   Comma/newline Participant specs ("Name <email> | Role")',
          '  --keywords "<k1,k2>"      Comma-separated keywords override',
          '  --title "<title>"         Investigation title override',
          '  --mode handoff|agy        Execution mode (default: handoff)',
          '  --out <dir>               Output directory (default: ./gripe-output)',
          '  --strict-filter           Restrict candidates strictly to tracked Participants',
          `  --triage-model <slug>     Stage 1 model (default: ${DEFAULT_TRIAGE_MODEL})`,
          `  --synthesis-model <slug>  Stage 2 model (default: ${DEFAULT_SYNTHESIS_MODEL})`
        ].join('\n')
      );
      process.exit(0);
    }
  }

  if (!args.input) {
    throw new Error('Missing required argument: --input <file.json>');
  }

  return args;
}

function createDirectAgyFetch(agyPath: string): typeof fetch {
  return async (_url, init) => {
    const rawBody = typeof init?.body === 'string' ? init.body : '{}';
    const payload = JSON.parse(rawBody) as {
      model?: string;
      prompt?: string;
      systemInstruction?: string;
      jsonSchema?: object;
    };

    const text = await invokeAgyCli({
      agyPath,
      model: payload.model || DEFAULT_TRIAGE_MODEL,
      prompt: payload.prompt || '',
      systemInstruction: payload.systemInstruction,
      jsonSchema: payload.jsonSchema
    });

    return new Response(JSON.stringify({ ok: true, text }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' }
    });
  };
}

export async function runAnalyzeCli(argv: string[]): Promise<void> {
  const cli = parseCliArgs(argv);
  const inputPath = path.resolve(cli.input);
  const rawContent = fs.readFileSync(inputPath, 'utf8');
  const parsedJson = JSON.parse(rawContent) as unknown;
  const imported = parseImportedJsonPayload(parsedJson);

  let investigation: Investigation;
  let rawInputs: RawSweepThreadInput[] = [];

  if (imported.kind === 'gripe_investigation') {
    investigation = imported.investigation;
  } else {
    investigation = createEmptyInvestigation({
      title: cli.title || path.basename(inputPath, path.extname(inputPath)),
      brief: {
        goal: cli.goal || 'Email evidence investigation',
        keywords: imported.keywordsSearched
      }
    });
    rawInputs = imported.rawThreads;
  }

  if (cli.title) investigation.title = cli.title;
  if (cli.goal) investigation.brief.goal = cli.goal;
  if (cli.keywords) {
    investigation.brief.keywords = cli.keywords
      .split(',')
      .map((k) => k.trim())
      .filter(Boolean);
  }
  if (cli.participants) {
    investigation.brief.participants = parseParticipantsInput(cli.participants);
  }
  if (cli.strictFilter) {
    investigation.brief.participantMode = 'strict_filter';
  }

  const stage0 = preParseAndMergeSweep(investigation, rawInputs);
  investigation = stage0.investigation;
  let accounting = stage0.accounting;

  if (cli.mode === 'agy') {
    const agyPath = resolveAgyBinary();
    if (!agyPath) {
      throw new Error(
        'Cannot run --mode agy because the agy binary was not found. Set AGY_BIN or use --mode handoff.'
      );
    }

    const llmConfig: LlmExecutionConfig = {
      ...DEFAULT_LLM_CONFIG,
      mode: 'local_cli',
      triageModel: cli.triageModel,
      synthesisModel: cli.synthesisModel
    };

    const result = await runInvestigationTriageAndSynthesis({
      investigation,
      config: llmConfig,
      fetchImpl: createDirectAgyFetch(agyPath),
      onProgress: (msg) => console.log(`[GRIPE] ${msg}`)
    });

    investigation = result.investigation;
    accounting = result.accounting;
  } else {
    const report = buildCompleteReportBundle(investigation, accounting);
    investigation = { ...investigation, report };
  }

  const handoff = buildPromptHandoffBundle(investigation, accounting);
  const report =
    investigation.report || buildCompleteReportBundle(investigation, accounting);

  const outDir = path.resolve(cli.out);
  fs.mkdirSync(outDir, { recursive: true });

  fs.writeFileSync(
    path.join(outDir, 'executive-briefing.html'),
    report.executiveBriefingHtml,
    'utf8'
  );
  fs.writeFileSync(
    path.join(outDir, 'technical-dossier.md'),
    report.technicalDossierMarkdown,
    'utf8'
  );
  fs.writeFileSync(
    path.join(outDir, 'technical-dossier.html'),
    report.technicalDossierHtml,
    'utf8'
  );
  fs.writeFileSync(
    path.join(outDir, 'handoff-prompt.txt'),
    handoff.promptText,
    'utf8'
  );

  console.log(
    `[GRIPE] Wrote reports to ${outDir} (Raw=${accounting.rawCaptureCount}, Unique=${accounting.totalUniqueThreads}, Substantive=${accounting.substantiveEvidenceCount}, Excluded=${accounting.automatedNoiseCount + accounting.boilerplateNoiseCount}, HandoffTokens~${handoff.stats.approxTokens})`
  );
}

const isCliEntry =
  typeof process.argv[1] === 'string' &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isCliEntry) {
  runAnalyzeCli(process.argv.slice(2)).catch((err) => {
    console.error(`[GRIPE] Error: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  });
}
