# Domain & CLI Agent Guidelines (`DOMAIN-CLI.md` - Stage 2a)

> **When to read this**: Any time Stage 2a (`DOMAIN-CLI`) is invoked to build or modify pure TypeScript domain services (`src/domain/`), Vitest unit tests (`src/domain/__tests__/`), the cross-OS localhost `agy -p` CLI bridge & terminal runner (`src/cli/`), or `./scripts/{audit-gates,audit-drift}.mjs`. When creating > 6-8 files (e.g. initial MVP bootstrap), split execution into sequential bounded passes (`Stage 2a-1` then `Stage 2a-2`).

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
   - `src/domain/types.ts`: Canonical interfaces (`Investigation`, `InvestigationBrief`, `Sweep`, `ThreadCapture` including `captureSource: 'api' | 'reading_pane' | 'list_row_only'`, `ApiMessage`, `Participant`, `AttributionRow`, `TriageVerdict`, `ExclusionEntry`, `ReportBundle`, `LlmExecutionConfig`).
   - `src/domain/pre-parser.ts`: Deterministic Stage 0 deduplication by `conversationId` (or normalized subject + summary hash), preservation of `PaneLen: 0` (`list_row_only`) hits, smart upgrade-on-merge (unioning `matchedKeywords` and upgrading `list_row_only` when incoming `readingPaneText` or `apiMessages` arrive), dual JSON import support (native `Investigation` snapshots and legacy DevTools `{ exportedAt, keywordsSearched, threads }` exports), preference for `apiMessages[].uniqueBodyText`, regex stripping of legal/GDPR disclaimers and signatures, automated noise classification (`Automated Noise` -> `Exclusion Log`), and bounded snippet window extraction (`±400 chars`).
   - `src/domain/attribution.ts`: Deterministic matching of tracked `Participants` (by email, display name, or alias) across `From:`, `To:`, `Cc:`, and message body text to build the `Attribution Matrix` and support `spotlight` vs. `strict_filter` modes.
   - `src/domain/prompts.ts`: Dynamic construction of the Stage 1 batched JSON `Triage` prompt (with JSON schema) and Stage 2 `Synthesis` prompt from the `Investigation Brief`, plus the Zero-Login Prompt Handoff bundle builder and AI Markdown response parser.
   - `src/domain/llm-providers.ts`: Unified provider execution supporting (1) `local_cli` (POSTing to localhost bridge `http://127.0.0.1:43110/api/llm`), (2) `direct_api` (Gemini REST API, OpenRouter REST API, Anthropic, OpenAI, local Ollama), and (3) `prompt_handoff` (returning the ready-to-copy prompt bundle and accepting pasted Markdown).
   - `src/domain/reports.ts`: Generates both the standalone A4 print-ready `Executive Briefing` HTML and the `Technical Dossier` (Markdown + HTML + JSON) including the 100% thread accounting summary, `Attribution Matrix`, thematic findings with verbatim quotes, plain-English glossary, and expandable `Exclusion Log`.

---

## 3. Local CLI Bridge & Terminal Analyzer (`src/cli/`)

1. **Cross-OS `agy` Binary Resolution**:
   - Resolve `agy` in priority order: `AGY_BIN` env override -> `PATH` (`agy` / `agy.exe` / `agy.cmd`) -> NixOS (`/run/current-system/sw/bin/agy`, `~/.nix-profile/bin/agy`, `/etc/profiles/per-user/$USER/bin/agy`) -> Arch/Debian (`~/.local/bin/agy`, `/usr/local/bin/agy`, `/usr/bin/agy`) -> Windows (`%LOCALAPPDATA%\Programs\agy\agy.exe`, `%USERPROFILE%\.local\bin\agy.exe`, `%APPDATA%\npm\agy.cmd`).
2. **Localhost `agy -p` Bridge (`src/cli/bridge-server.ts` · `npm run bridge`)**:
   - Lightweight Node.js HTTP server listening strictly on `127.0.0.1:43110` with CORS headers permitting `chrome-extension://*` and `http://localhost:*`.
   - `GET /health`: Reports resolved `agy` binary path, OS platform, and `{ ok: true, runner: 'agy', defaultTriageModel: 'gemini-3.8-flash-low', defaultSynthesisModel: 'gemini-4-argon-high' }`.
   - `POST /api/llm`: Spawns resolved `agy` with `['-p', '--disable-slash-commands', '--print-timeout', '180s', '--model', model]` (plus `'--json-schema', tempSchemaFile` when `jsonSchema` is supplied) via `child_process.execFile` / `spawn` (delivering large prompts cleanly and never using raw shell string interpolation).
3. **Terminal CLI Analyzer (`src/cli/analyze.ts` · `npm run analyze`)**:
   - Runs full Stage 0 pre-parsing, `Attribution Matrix`, and optional `agy -p` Triage/Synthesis from the command line against GRIPE or legacy OWA JSON exports.

---

## 4. Testing, Guardrails & Copywriting Hygiene
- Write comprehensive Vitest unit tests in `src/domain/__tests__/` covering deduplication, `PaneLen: 0` (`list_row_only`) non-drop & upgrade-on-merge, legacy console-script JSON import, disclaimer stripping, automated noise classification, `Attribution Matrix` accuracy, dynamic prompt generation, Markdown report import, and A4 HTML report rendering.
- Maintain `./scripts/audit-gates.mjs` (`CLAUDE.md`/`GEMINI.md` symlinks, zero `.yml`, zero em-dashes, pure `src/domain/`, CSS tokens, `CONTEXT.md`/`README.md` parity) and `./scripts/audit-drift.mjs`.
- Never use em-dashes in code comments, generated prompts, report templates, or commit messages.
