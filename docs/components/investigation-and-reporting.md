# Component 1: Investigation, Sweep, Triage & Dual Report Engine (`docs/components/investigation-and-reporting.md`)

## 1. Overview & Domain Scope

This MVP slice delivers the end-to-end **GRIPE** workflow: configuring an **Investigation Brief** (goal, keywords/phrases, and optional tracked **Participants**), running incremental Outlook Web **Sweeps** (or importing a JSON export), executing zero-token deterministic pre-parsing and **Attribution Matrix** generation, running token-efficient **Triage** and report synthesis across any of the three LLM execution modes ([`ADR-0002`](../adr/0002-programmatic-llm-api-and-local-cli-bridge.md)), and rendering/exporting the **Executive Briefing** (A4 print-ready HTML/PDF) and **Technical Dossier** (Markdown, HTML, and JSON with a 100%-accounted **Exclusion Log**).

---

## 2. Entrypoints, Message Contracts & User Flows

### Browser Extension Views (`src/extension/` -> `dist/`)

| View / Script | Context | Purpose |
|---|---|---|
| `sidepanel.html` / `sidepanel.ts` | Extension Side Panel (Brave / Chromium / Chrome) | Live OWA tab connection badge (`Connected` vs. `Open Outlook Web ↗`), `Investigate` 4-Step Single-Accordion Wizard (`1. Brief` -> `2. Collect Emails` + inline JSON import -> `3. AI Triage & Analysis` with friendly 3-mode selector, visible Direct API Stage 1/2 native `<select>` model dropdowns, `"Test Key & Load Models"` discovery button, & live batch progress/timer -> `4. View & Share Reports` with 1-click document tab viewers), `.wiz-summary-pill` badges, smart auto-advance, collapsible `.sub-drawer` options, and reserved `Current Thread` (`B-001`) tab |
| `dashboard.html` / `dashboard.ts` | Full Extension Tab (Brave / Chromium / Chrome) | 4-card KPI accounting strip (`Raw Captures`, `Unique Threads`, `Substantive Evidence`, `Excluded Noise`), segmented view tabs (`1. Executive Briefing`, `2. Technical Dossier`, `3. Attribution Matrix`, `4. Exclusion Log`, `Setup, Import & AI` with visible Direct API Stage 1/2 native `<select>` model dropdowns & `"Test Key & Load Models"` button), inline white A4 report previews, GRIPE + legacy JSON import/export, standalone console-script generator (collapsed by default), extension-origin `fetch()` calls, and 1-click tab/PDF/file exports |
| `background.ts` | MV3 Service Worker | Opens `sidepanel.html` on action icon click, checks active OWA tabs, injects `main-world-owa-hook.js` (`world: "MAIN"`) and `content-owa.js`, and coordinates messages between OWA tab and Side Panel / Dashboard |
| `content-owa.ts` | OWA Isolated Content Script | Checks `#topSearchInput` login state, runs automated keyword search & scrolling, skips `knownConversationIds` during incremental delta sweeps, waits for Reading Pane DOM mutation on row click (falling back to `captureSource: 'list_row_only'` on `PaneLen: 0` attachment hits), expands collapsed thread items, merges `MAIN`-world API payloads, and streams live `SWEEP_PROGRESS` messages |
| `main-world-owa-hook.ts` | OWA `MAIN` World Script | Passively hooks `window.fetch` and `XMLHttpRequest.prototype.send` to capture structured OWA `ConversationNodes` JSON (`ItemId`, `Subject`, `DateTimeSent`, `From`, `ToRecipients`, `CcRecipients`, `UniqueBody`, `Body`) and posts them to `content-owa.ts` |

### Local CLI Bridge, Terminal Runner & Audit Tools (`src/cli/`, `scripts/`)

| Command | Endpoint / Args | Purpose |
|---|---|---|
| `npm run bridge` (`src/cli/bridge-server.ts`) | `GET http://127.0.0.1:43110/health`<br>`POST http://127.0.0.1:43110/api/llm` | Resolves `agy` cross-OS (`AGY_BIN` -> `PATH` -> NixOS/Arch/Debian/Windows paths) and executes `agy -p --disable-slash-commands --print-timeout 180s --model <model>` (with optional `--json-schema`) via `execFile` / `spawn` |
| `npm run analyze` (`src/cli/analyze.ts`) | `--input <file.json> [--goal "..."] [--participants "Name <email>,..."] [--mode handoff\|agy] [--out <dir>]` | Runs deterministic Stage 0 pre-parsing (GRIPE snapshots or legacy DevTools JSON exports), `Attribution Matrix`, and either outputs the Prompt Handoff bundle or invokes `agy -p` to write `executive-briefing.html` and `technical-dossier.md` |
| `npm run audit:drift` (`scripts/audit-drift.mjs`) | CLI stdout table | Checks `package.json` dependencies (`npm outdated`, `npm audit --omit=dev`) and verifies default `agy` model slugs against `agy models` |

---

## 3. Data Models & Persistence (`IndexedDB` & Export JSON)

All persistent state in the browser lives in `IndexedDB` database `gripe_db` (object store `investigations`, keyed by `id`), mirror-exportable as a self-contained JSON snapshot. JSON import natively accepts both GRIPE `Investigation` snapshots and legacy DevTools console-script exports (`{ exportedAt, keywordsSearched, totalThreads, threads }`):
- `Investigation`: `{ id, title, createdAt, updatedAt, brief: InvestigationBrief, sweeps: SweepMeta[], threads: Record<string, ThreadCapture>, triageVerdicts: Record<string, TriageVerdict>, exclusionLog: ExclusionEntry[], attributionMatrix: AttributionRow[], report: ReportBundle | null }`
- `InvestigationBrief`: `{ goal: string, keywords: string[], maxRowsPerKeyword: number, fromMeOnly: boolean, participants: Participant[], participantMode: 'spotlight' | 'strict_filter' }`
- `ThreadCapture`: `{ key: string, conversationId: string | null, captureSource: 'api' | 'reading_pane' | 'list_row_only', subject: string, listRowSummary: string, matchedKeywords: string[], readingPaneText: string, apiMessages: ApiMessage[], cleanBodyText: string, snippetWindow: string, earliestDate: string, latestDate: string, participantHits: Record<string, ('from' | 'to' | 'cc' | 'body')[]> }`

---

## 4. Domain Invariants, Token Efficiency & Security Rules

1. **100% Audit Accounting Invariant (`src/domain/pre-parser.ts`)**:
   - Every raw capture is deduplicated into a canonical `ThreadCapture` key (`conversationId || normalizedSubjectAndSummary`).
   - At all times, `totalUniqueThreads === substantiveEvidenceCount + automatedNoiseCount + boilerplateNoiseCount` (plus `unclassifiedCount` prior to Stage 1 Triage completion). Zero captured threads may be silently dropped without an `ExclusionEntry` (`category: 'AUTOMATED_NOISE' | 'BOILERPLATE_NOISE'`, `reason`).
2. **`PaneLen: 0` Non-Drop & Upgrade-on-Merge Invariant (`src/domain/pre-parser.ts`)**:
   - Threads where the Reading Pane is empty or fails to load within the timeout (`PaneLen: 0`, e.g. attachment or calendar list-row hits) are preserved with `captureSource: 'list_row_only'` using `listRowSummary`.
   - Merging an incremental **Sweep** or imported JSON unions `matchedKeywords` and automatically upgrades any existing `list_row_only` capture whenever incoming `readingPaneText` or `apiMessages` provide body content.
3. **Zero-Token Stage 0 Boilerplate & Automated Noise Stripping (`src/domain/pre-parser.ts`)**:
   - When `apiMessages` are present, construct `cleanBodyText` from deduplicated `uniqueBodyText` values (avoiding repeated quoted reply chains).
   - Strip common corporate email confidentiality/GDPR footer blocks and signature blocks via deterministic regexes before keyword snippet extraction (`±400 chars` around matched keywords and `Participants`).
   - Automatically classify obvious transactional/system threads (`noreply@`, parcel couriers, quarantine digests, automated status notices where no tracked `Participant` authored a message) as `AUTOMATED_NOISE` in the `Exclusion Log` without spending LLM tokens.
4. **Deterministic Participant Attribution (`src/domain/attribution.ts`)**:
   - Match each tracked `Participant` (case-insensitive display name, email address, or alias token) separately across `From:`, `To:`, `Cc:` (parsed from both `apiMessages` and `readingPaneText` header lines), and body mentions.
   - When `participantMode === 'strict_filter'`, only threads involving at least one tracked `Participant` proceed to Stage 1 LLM Triage (non-matching threads are logged in `Exclusion Log` with reason `'Excluded by strict Participant filter'`).
5. **Dynamic Prompts & Three LLM Execution Modes (`src/domain/prompts.ts`, `src/domain/llm-providers.ts`)**:
   - Stage 1 Triage batches 15 to 25 candidate thread digests (`key`, `subject`, `dates`, `matchedKeywords`, `participantHits`, `snippetWindow`) per call and enforces a strict JSON array response (`key`, `classification: 'DIRECT_EVIDENCE' | 'RELEVANT_CONTEXT' | 'BOILERPLATE_NOISE'`, `channelGroup`, `oneLineSummary`, `verbatimQuote`, `complianceTerms`).
   - Stage 2 Synthesis consumes only `DIRECT_EVIDENCE` and `RELEVANT_CONTEXT` items plus the deterministic `Attribution Matrix` and audit accounting totals to produce structured report sections (or parses user-imported AI Markdown in `Zero-Login Prompt Handoff Mode`).
   - **Per-Provider Default `(triageModel, synthesisModel)` Pairs (`DIRECT_API_VENDOR_MODELS`) & Automatic Remapping (`normalizeLlmConfigModels`)**:
     - `local_cli`: `gemini-3.8-flash-low` / `gemini-4-argon-high`
     - `direct_api` `gemini`: `gemini-2.5-flash-lite` / `gemini-2.5-flash-lite`
     - `direct_api` `openrouter`: `google/gemini-2.5-flash-lite` / `google/gemini-2.5-flash`
     - `direct_api` `anthropic`: `claude-3-5-haiku-latest` / `claude-sonnet-4-0`
     - `direct_api` `openai`: `gpt-4o-mini` / `gpt-4o`
     - `direct_api` `ollama`: `llama3.2` / `qwen2.5:14b`
     - Whenever `mode === 'direct_api'`, automatically remap `agy`-only slugs (e.g. `gemini-3.8-flash-low`, `gemini-4-argon-high`) to the selected vendor's defaults and strip any leading `models/` prefix for `gemini`.
   - **Live Model Discovery (`fetchAvailableProviderModels()`)**: Queries `GET /v1beta/models` for `gemini` (filtering `supportedGenerationMethods` containing `generateContent`, applying version-aware ranking `gemini-3.5-*` > `gemini-3.*` > `gemini-2.5-*` > `gemini-2.0-*` while prioritizing `-flash-lite` for Stage 1 and `-flash` / `-pro` for Stage 2, and selecting `gemini-2.5-flash-lite` as the default for both Stage 1 and Stage 2 when present in the discovered models list, falling back to the highest-ranked discovered `-flash-lite` / `-flash` models when absent; `DIRECT_API_VENDOR_MODELS.gemini.presets` includes `gemini-3.5-flash-lite` and `gemini-3.5-flash`), `GET /models` for `openrouter` / `openai` / `anthropic` (`/v1/models`), and `GET /api/tags` for `ollama`.
   - **Gemini Structured Schema, Rate-Limit Retry, HTTP 404 Fallback & Batch Checkpointing**: Enforce Gemini `generationConfig.responseSchema` via `toGeminiResponseSchema()` (stripping `additionalProperties` for OpenAPI schema compatibility and setting `temperature: 0.1`); retry `HTTP 429` / `HTTP 503` responses with backoff; on Gemini `HTTP 404` in `executeLlmPrompt()`, parse any `models/<slug>` recommendation from Google's 404 error body and fall back automatically across `gemini-3.5-flash-lite` / `gemini-3.5-flash` / `gemini-2.5-flash` / `gemini-2.5-flash-lite`; invoke `onBatchComplete` after each Stage 1 Triage batch so callers checkpoint verdicts incrementally to `IndexedDB`.
6. **Dual Report Suite & A4 Print Contract (`src/domain/reports.ts`)**:
   - `renderExecutiveBriefingHtml()` outputs a standalone A4 portrait HTML document (`@page { size: A4 portrait; margin: 14mm 15mm }`) with Executive Purpose & Accounting callout, 2-column thematic overview, Plain-English Glossary table, and chronological findings tables grouped by `Participant` channel with verbatim quotes.
   - `renderTechnicalDossierMarkdown()` and `renderTechnicalDossierHtml()` output the complete audit ledger with Executive Accounting (`Raw -> Unique = Substantive + Automated Noise + Boilerplate Noise`), full `To:`/`Cc:`/`From:` `Attribution Matrix`, thematic verbatim chains, and the `Exclusion Log`.

---

## 5. Verification & Operations Runbook

```bash
npm run check
npm test
npm run build
npm run audit:gates
npm run audit:drift
```

---

## 6. Agent Specification (`DOMAIN-CLI` Rules, `EXTENSION-UI` Rules & `VALIDATOR` Checklist)

- **`DOMAIN-CLI`**: Keep `src/domain/*.ts` 100% free of browser/extension globals; preserve `PaneLen: 0` (`list_row_only`) hits, upgrade-on-merge, and dual JSON import (GRIPE + legacy DevTools JSON); implement `DIRECT_API_VENDOR_MODELS` (including `gemini-2.5-flash-lite` default for both Stage 1 & 2 plus `gemini-3.5-flash-lite` / `gemini-3.5-flash` presets), `normalizeLlmConfigModels`, `toGeminiResponseSchema`, `fetchAvailableProviderModels` (with version-aware Gemini ranking and `gemini-2.5-flash-lite` default selection when present), `HTTP 429/503` retry/backoff, automatic Gemini `HTTP 404` model fallback in `executeLlmPrompt()`, and Stage 1 `onBatchComplete` checkpointing in `src/domain/llm-providers.ts`; bind `src/cli/bridge-server.ts` strictly to `127.0.0.1:43110` with cross-OS `agy` discovery (`AGY_BIN` -> `PATH` -> NixOS/Arch/Debian/Windows), `--print-timeout 180s`, and `execFile`/`spawn` arrays; include `src/domain/console-script.ts`.
- **`EXTENSION-UI`**: Target Brave, Chromium, and Google Chrome identically on Linux & Windows; execute all `127.0.0.1:43110` and LLM REST `fetch()` calls strictly from the extension origin (`sidepanel.ts`, `dashboard.ts`, `background.ts`) for Brave Shields / OWA CSP compatibility; use native `<select>` dropdowns (instead of `<input list="...">` + `<datalist>`) for Stage 1 Triage Model and Stage 2 Synthesis Model in both `sidepanel.*` and `dashboard.*`, populated with discovered provider models (after `"Test Key & Load Models"`) or vendor presets (before testing) while preserving the currently selected model when it exists in the discovered model list (and otherwise falling back to discovered defaults from `fetchAvailableProviderModels()`), plus mode/vendor model normalization on change and `onBatchComplete` `IndexedDB` persistence in both `sidepanel.*` and `dashboard.*`; implement the 4-Step Single-Accordion Wizard (`sidepanel.html`/`sidepanel.css`/`sidepanel.ts`) with smart auto-advance, inline JSON import, live Triage batch progress/timer, and collapsible `.sub-drawer` panels; bundle `src/extension/*` into `dist/` via `esbuild`; declare all CSS variables from `docs/STYLE_GUIDE.md`; reserve the `Current Thread` (`B-001`) tab in `sidepanel.html`.

### `VALIDATOR` Gate Checklist (Stage 3)
- [ ] `npm run check`, `npm run build`, `npm test`, and `npm run audit:gates` all exit with code 0 (`CLAUDE.md`/`GEMINI.md` symlinks, `CONTEXT.md`/`README.md` parity, zero `.yml`, zero em-dashes).
- [ ] `src/domain/` has zero `chrome.*`, `window`, `document`, or `indexedDB` references.
- [ ] Accounting invariant `uniqueThreads === substantive + automatedNoise + boilerplateNoise + unclassified` holds across all unit tests, including `PaneLen: 0` (`list_row_only`) non-drop, upgrade-on-merge, and legacy console-script JSON import.
- [ ] `Attribution Matrix` accurately distinguishes `From:`, `To:`, `Cc:`, and body mentions across both `apiMessages` and `readingPaneText` headers.
- [ ] All 3 LLM execution modes (`local_cli` via cross-OS `127.0.0.1:43110`, `direct_api`, and `prompt_handoff` + Markdown importer) are implemented and tested, verifying per-provider model remapping (`agy` slugs never sent to `direct_api`), Gemini `responseSchema`, `ListModels` discovery (`fetchAvailableProviderModels`) with version-aware Gemini ranking, `HTTP 429` retry, automatic Gemini `HTTP 404` model fallback in `executeLlmPrompt()`, and `onBatchComplete` batch checkpointing.
- [ ] `content-owa.ts` skips `knownConversationIds` during delta sweeps, verifies Reading Pane DOM mutation on row click with `list_row_only` fallback, and never makes bridge/LLM network calls from the OWA page context.
- [ ] `main-world-owa-hook.ts` is injected in `world: "MAIN"` and relays OWA conversation JSON via `window.postMessage`.
- [ ] `sidepanel.html` and `dashboard.html` render `assets/img/logo-transparent1.png`, follow `docs/STYLE_GUIDE.md` dark tokens, reserve `Current Thread` (`B-001`), and invert cleanly to light mode under `@media print`.
