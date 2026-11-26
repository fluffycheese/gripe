# Domain & CLI Agent Guidelines (`DOMAIN-CLI.md` - Stage 2a)

> **When to read this**: Any time Stage 2a (`DOMAIN-CLI`) is invoked to build or modify pure TypeScript domain services (`src/domain/`), Vitest unit tests (`src/domain/__tests__/`), the localhost `agy -p` CLI bridge & terminal runner (`src/cli/`), or `./scripts/audit-gates.mjs`.

---

## 1. Role-Scoped Context Loading

1. Read this guide (`docs/agents/DOMAIN-CLI.md`) and **Sections 3, 4, and 6** of the targeted module specification in [`docs/components/`](../components/) (e.g. [`docs/components/investigation-and-reporting.md`](../components/investigation-and-reporting.md)).
2. Consult [`CONTEXT.md`](../../CONTEXT.md) for canonical domain type and function names.

---

## 2. Pure Domain Boundary (`src/domain/`)

1. **Zero Browser / Extension Globals**:
   - `src/domain/` must contain flat, explicit, pure TypeScript functions and types with **zero references to `chrome.*`, `window`, `document`, or `indexedDB`**.
   - Browser `fetch` may be passed as an optional dependency (`fetchImpl = globalThis.fetch`) inside `src/domain/llm-providers.ts` so both browser extension contexts and Node.js 20+ CLI/tests execute identical code.
2. **Core Domain Modules**:
   - `src/domain/types.ts`: Canonical interfaces (`Investigation`, `InvestigationBrief`, `Sweep`, `ThreadCapture`, `ApiMessage`, `Participant`, `AttributionRow`, `TriageVerdict`, `ExclusionEntry`, `ReportBundle`, `LlmExecutionConfig`).
   - `src/domain/pre-parser.ts`: Deterministic Stage 0 deduplication by `conversationId` (or normalized subject + summary hash), preference for `apiMessages[].uniqueBodyText`, regex stripping of legal/GDPR disclaimers and email signatures, automated transactional noise detection (`Automated Noise` -> `Exclusion Log`), and bounded keyword/participant snippet window extraction (`±400 chars`).
   - `src/domain/attribution.ts`: Deterministic matching of tracked `Participants` (by email, display name, or alias) across `From:`, `To:`, `Cc:`, and message body text to build the `Attribution Matrix` and support `spotlight` vs. `strict_filter` modes.
   - `src/domain/prompts.ts`: Dynamic construction of the Stage 1 batched JSON `Triage` prompt (with JSON schema) and Stage 2 `Synthesis` prompt from the `Investigation Brief`, plus the Zero-Login Prompt Handoff bundle builder and AI Markdown response parser.
   - `src/domain/llm-providers.ts`: Unified provider execution supporting (1) `local_cli` (POSTing to localhost bridge `http://127.0.0.1:43110/api/llm`), (2) `direct_api` (Gemini REST API, OpenRouter REST API, Anthropic, OpenAI, local Ollama), and (3) `prompt_handoff` (returning the ready-to-copy prompt bundle and accepting pasted Markdown).
   - `src/domain/reports.ts`: Generates both the standalone A4 print-ready `Executive Briefing` HTML and the `Technical Dossier` (Markdown + HTML + JSON) including the 100% thread accounting summary, `Attribution Matrix`, thematic findings with verbatim quotes, plain-English glossary, and expandable `Exclusion Log`.

---

## 3. Local CLI Bridge & Terminal Analyzer (`src/cli/`)

1. **Localhost `agy -p` Bridge (`src/cli/bridge-server.ts` · `npm run bridge`)**:
   - Lightweight Node.js HTTP server listening strictly on `127.0.0.1:43110` with CORS headers permitting `chrome-extension://*` and `http://localhost:*`.
   - `GET /health`: Checks `/run/current-system/sw/bin/agy` (or `agy` in `PATH`) availability and returns `{ ok: true, runner: 'agy', defaultTriageModel: 'gemini-3.8-flash-low', defaultSynthesisModel: 'gemini-4-argon-high' }`.
   - `POST /api/llm`: Spawns `agy -p --disable-slash-commands --model <model>` (passing `--json-schema <temp-schema-file>` when `jsonSchema` is supplied) via `child_process.execFile` (never raw shell string interpolation) and returns the output.
2. **Terminal CLI Analyzer (`src/cli/analyze.ts` · `npm run analyze`)**:
   - Allows running the full Stage 0 pre-parser, `Attribution Matrix`, and optional `agy -p` Triage/Synthesis from the command line against any exported OWA JSON file.

---

## 4. Testing & Copywriting Hygiene
- Write comprehensive Vitest unit tests in `src/domain/__tests__/` covering deduplication, disclaimer stripping, automated noise classification, `Attribution Matrix` accuracy, dynamic prompt generation, Markdown report import, and A4 HTML report rendering.
- Never use em-dashes in code comments, generated prompts, report templates, or commit messages.
