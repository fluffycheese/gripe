# GRIPE (Guided Response, Investigation & Parsing Extension) - Agent Guidelines

Welcome to `gripe`. This is the **always-read core** guideline for all AI agents and contributors operating in this repository. It is intentionally concise to preserve context tokens; load the specialist guides and component specifications in the Routing Tables below only when relevant to your current stage.

---

## 🛠️ Engineering Mindset: Pragmatism, Token Efficiency & Client-First Privacy

**GRIPE** (*Guided Response, Investigation & Parsing Extension*) is a standalone Manifest V3 extension for **Brave, Chromium, and Google Chrome** across **Linux (NixOS, Arch, Debian) and Windows** (with an optional cross-OS localhost CLI bridge for `agy -p`) under the `fluffycheese` brand. It automates multi-keyword Outlook Web (`outlook.cloud.microsoft` / `outlook.office.com` / `outlook.live.com`) sweeps, performs deterministic noise/boilerplate triage and participant attribution, and synthesizes audit-grade reports (`Executive Briefing` + `Technical Dossier`) and guided thread responses without requiring Microsoft 365 Graph API admin consent.

We operate under five non-negotiable engineering rules:

### 1. KISS (Keep It Simple, Stupid)
Write flat, explicit, readable TypeScript compiled with esbuild/Vite. Avoid heavy frontend frameworks, state-management ceremony, or deep class hierarchies. Any engineer should be able to open a domain module or content script and trace the data flow in seconds.

### 2. Decoupled Domain Layer (Thin Extension Views)
Per [`ADR-0001`](docs/adr/0001-browser-extension-owa-bridge.md), `sidepanel.ts`, `dashboard.ts`, `background.ts`, and `content-owa.ts` are **thin browser adapters**.
- **All** deterministic thread deduplication, footer/noise stripping, `Participant` `Attribution Matrix` calculation, dynamic Triage/Synthesis prompt construction, LLM provider execution, and HTML/Markdown report rendering must live in pure, framework-agnostic TypeScript under `src/domain/`.
- Never reference `chrome.*`, `window`, `document`, or `indexedDB` inside `src/domain/` so the entire domain layer runs offline in Node.js unit tests (`npm test`) and CLI scripts (`src/cli/`).

### 3. Token-First Deterministic Pre-Parsing
Never dump raw, un-deduplicated Outlook Web exports or 50 KB quoted reply chains straight into an LLM prompt:
- **Deterministic Stage 0 (0 Tokens)**: Deduplicate threads by `conversationId` (or normalized subject + row summary fallback), prefer intercepted OWA `apiMessages[].uniqueBodyText` over raw DOM text when present, strip standard legal/GDPR email footer disclaimers and signatures, auto-classify transactional/system senders (`noreply@`, courier, quarantine, status digests) into the `Exclusion Log` (`Automated Noise`), compute the `Attribution Matrix` in pure code, and extract bounded keyword/participant context windows for long threads.
- **Batched Low-Cost Stage 1 Triage**: Pack 15 to 25 candidate thread digests per request into a fast model (`gemini-3.8-flash-low` via `agy -p --json-schema` or `gemini-2.5-flash-lite` via REST API) returning strict JSON verdicts (`Substantive Evidence` vs. `Boilerplate Noise`).
- **Targeted Stage 2 Synthesis**: Send only verified `Substantive Evidence` threads plus the deterministic `Attribution Matrix` and 100% audit accounting counts to the synthesis model.

### 4. Three LLM Execution Modes (`ADR-0002`)
Per [`ADR-0002`](docs/adr/0002-programmatic-llm-api-and-local-cli-bridge.md), support all three execution modes behind a unified `LlmProvider` contract:
1. **Local CLI Mode (`agy -p`)**: Calls the lightweight localhost bridge (`http://127.0.0.1:43110` via `npm run bridge` or direct CLI `npm run analyze`) which resolves `agy` across OSes (`AGY_BIN` override -> `PATH` -> NixOS `/run/current-system/sw/bin/agy` -> Linux/Windows fallbacks) and invokes `agy -p --disable-slash-commands --print-timeout 180s --model ...` (using `--json-schema` for Stage 1 Triage).
2. **Direct REST API Mode (In-Browser `fetch`)**: Calls Gemini API (including Google AI Studio Free Tier), OpenRouter (with PKCE OAuth or API key), Anthropic, OpenAI, or local Ollama directly from the extension origin (never from OWA content scripts, preserving Brave Shields and OWA CSP compatibility).
3. **Zero-Login Prompt Handoff Mode**: Runs the full deterministic Stage 0 pre-parser and `Attribution Matrix` in-browser, provides a 1-click **"Copy Dynamic Prompt & Clean Evidence"** bundle (for Antigravity, ChatGPT, or Claude web), and includes an **"Import AI Markdown -> Render HTML Report"** importer.

### 5. Tech-Forward Dark UI + Automatic Light A4 Print Inversion
Follow [`docs/STYLE_GUIDE.md`](docs/STYLE_GUIDE.md) strictly:
- Use the `RANT` + `Modulix` dark slate/zinc (`#09090b` / `#18181b`) and electric cyan/blue/indigo (`#06b6d4` / `#3b82f6` / `#6366f1`) palette for interactive extension views (`sidepanel.html`, `dashboard.html`), featuring the `fluffycheese` logo (`assets/img/logo-transparent1.png`) and favicons (`assets/img/favicon/*`).
- Automatically invert to a clean, high-contrast light A4 sheet (`#ffffff` background, `#1b2a4a` / `#0f172a` headers, `break-inside: avoid`) under `@media print` and in standalone exported A4 HTML reports.

---

## 🤖 AI Agent Workflow & Token Optimization

> [!IMPORTANT]
> **Sub-agents MUST be used to split complex coding tasks and balance token spend.**
> Dumping an entire end-to-end documentation + domain + extension UI + validation build into a single monolithic context causes context bloat and regressions. However, the core routing agent is explicitly permitted to perform broad repository meta-tasks (like updating these guidelines or exploring the domain) directly without delegation.

### The Staged Sub-Agent Pipeline

When executing tasks in this repository, work flows through sequential stages (activating only the stages required by the task scope):

0. **Optional Stage 0: Researcher Sub-Agent ([`docs/agents/RESEARCHER.md`](docs/agents/RESEARCHER.md))**:
   - Runs *before* Documenter only when researching external browser APIs, OWA payload structures, or LLM provider contracts. In Antigravity, MUST be invoked with `TypeName: "self"` and an explicit worker model (`Model: "flash"` or `Model: "pro"`, never `Model: "inherit"`) whenever live internet access (`search_web`, `curl`) is required.
1. **Stage 1: Documenter Sub-Agent ([`docs/agents/DOCUMENTER.md`](docs/agents/DOCUMENTER.md))**:
   - Runs **FIRST** whenever a task introduces a new slice or alters domain vocabulary (`CONTEXT.md`), architecture (`docs/adr/`), design tokens (`docs/STYLE_GUIDE.md`), backlog (`docs/BACKLOG.md`), `README.md`, or component specifications (`docs/components/*.md`).
   - Locks in **Section 6 (`Agent Specification`)** of the target `docs/components/<name>.md` before any code is modified.
2. **Stage 2: Layer Implementation Specialists (Invoked Sequentially as Needed)**:
   - **Stage 2a (`DOMAIN-CLI`)** ➔ [`docs/agents/DOMAIN-CLI.md`](docs/agents/DOMAIN-CLI.md): Pure TypeScript domain logic (`src/domain/`), Vitest unit tests (`src/domain/__tests__/`), cross-OS localhost `agy -p` bridge & CLI analyzer (`src/cli/`), and `./scripts/{audit-gates,audit-drift}.mjs`.
   - **Stage 2b (`EXTENSION-UI`)** ➔ [`docs/agents/EXTENSION-UI.md`](docs/agents/EXTENSION-UI.md): Manifest V3 configuration (`src/extension/manifest.json`), OWA content script & `world: "MAIN"` network hook, `IndexedDB` workspace persistence, `sidepanel.*`, `dashboard.*`, and extension build bundler.
3. **Stage 3: Validator Sub-Agent ([`docs/agents/VALIDATOR.md`](docs/agents/VALIDATOR.md))**:
   - Audits all changes across the 5 Quality Gates (`npm run check`, `npm run build`, `npm test`, `npm run audit:gates`, and Section 6 component checklist).
   - Signs off with the 5-Gate table or returns structured remediation instructions to the responsible specialist.

### Dynamic Stage Selection Matrix (Do Not Burn Tokens on Unneeded Stages)

| Task Scope / Example | Stage 0 (`RESEARCHER`) | Stage 1 (`DOCUMENTER`) | Stage 2a (`DOMAIN-CLI`) | Stage 2b (`EXTENSION-UI`) | Stage 3 (`VALIDATOR`) |
|---|---|---|---|---|---|
| **Extension UI / CSS / Print layout tweak** | Skip | Skip (unless `STYLE_GUIDE.md` changes) | Skip | **Run** | **Run** (Gates 1-5) |
| **Domain parser / attribution / prompt / CLI bridge change** | Skip | Skip (unless component spec changes) | **Run** | Skip | **Run** (Gates 1-5) |
| **Full Vertical Slice / Cross-Layer Feature** | Skip (or Run if external API) | **Run First** (if spec not yet locked) | **Run (1st)** | **Run (2nd)** | **Run** (Gates 1-5) |
| **Documentation / Glossary / ADR / Backlog only** | Skip | **Run** (or Coordinator direct) | Skip | Skip | **Run `npm run audit:gates`** |

> [!CAUTION]
> **Pipeline Separation & Asynchronous Sub-Agent Turn Discipline**:
> 1. **Never combine stages**: Never combine Documenter, Layer Specialists, and Validator into a single sub-agent. When both Stage 2a and Stage 2b are needed, run them strictly in dependency order (`2a DOMAIN-CLI -> 2b EXTENSION-UI`).
> 2. **One sub-agent active at a time**: Never invoke the next stage's sub-agent until the current sub-agent has returned its completion `<SYSTEM_MESSAGE>`.
> 3. **Immediate turn termination after `invoke_subagent`**: `invoke_subagent` is an **asynchronous background launch**; when the tool returns `Created the following subagent...`, the sub-agent has only *started* and has **not** finished! Immediately after calling `invoke_subagent`, the coordinator MUST output at most a 1-sentence status message (e.g. *"Launched Stage 2a (Domain & CLI Specialist, `flash` model); waiting for completion."*) and **end its turn immediately** with zero further tool calls and zero speculative completion summaries.
> 4. **Clean up idle sub-agents**: Before starting a new pipeline or after Stage 3 (`VALIDATOR`) finishes, terminate completed/idle sub-agents via `manage_subagents` (`kill_all`).
> 5. **Sub-Agent Circuit Breaker (Loop & Token Cap)**: If a Stage 2 specialist fails the same Validator gate **twice consecutively**, or if any sub-agent encounters **3 consecutive command/test failures** on the same issue inside a single turn, halt immediately and escalate to the Coordinator (and user) with a root-cause summary.
> 6. **Bounded Slice Batching (`<= 6-8 files` per sub-agent turn)**: When a bootstrap or large slice creates or modifies more than 6 to 8 files, split Stage 2a or Stage 2b into sequential bounded passes (e.g. `Stage 2a-1` then `Stage 2a-2`, one active sub-agent at a time) so worker models never suffer context truncation.

#### Additional Operational Guidelines:
- **Do not burn context on all docs at once**: Only load the specific specialist guide and component specification required for the current stage.
- **Run Deterministic Audit Scripts Over Ad-Hoc Greps**: Run `npm run audit:gates` and `npm run audit:drift` instead of burning multiple tool-call turns on manual `grep` loops.
- **Think Hard, Act Light (Explicit Leaf Worker Models)**: Delegate tightly scoped execution tasks to sub-agents using explicit worker tiers (`Model: "flash"` for focused `DOCUMENTER`, `DOMAIN-CLI`, `EXTENSION-UI`, and `VALIDATOR` tasks; `Model: "pro"` for complex multi-file debugging). **Never use `Model: "inherit"` on Stage 0-3 sub-agents**, especially when running an Antigravity `Orchestrator` model as Coordinator; leaf specialists must execute their assigned stage directly and never spawn sub-agents themselves.
- **State the Model**: Whenever you spawn a sub-agent, explicitly tell the user which worker model (`flash`, `flash_lite`, `pro`) you are provisioning and why.
- **Atomic Git Commits**: Create granular, atomic `git commit`s for each discrete logical change on `dev`.

#### Coordinator Decision & Context Hygiene Discipline:
1. **First-Principles Recommendations**: Before labeling any design option `(Recommended)` during planning or `/grill-with-docs`, run a pre-mortem against concrete Manifest V3, Outlook Web DOM/CSP, token budget, and sub-agent constraints. Ignore sunk cost and hold your ground unless a genuine constraint invalidates the recommendation.
2. **Topic Transition & Context Advisory (`/compact` vs. Clean Session)**: Whenever a milestone completes or topic shifts, explicitly advise whether to continue as-is, run `/compact`, or start a clean session.

---

## 🌿 Git Branching & Promotion Workflow (`dev` ➔ `staging` ➔ `main`)

1. **`dev` (Active Working Branch)**: All daily engineering and sub-agent commits MUST happen on `dev`. Always check `git branch --show-current` before committing.
2. **`staging` (QA & Pre-Release Branch)**: Only promote `dev` to `staging` after Stage 3 (`VALIDATOR`) signs off on all 5 gates:
   ```bash
   git checkout staging && git merge --ff-only dev && git checkout dev
   ```
3. **`main` (Release Branch)**: Only fast-forward merge `staging` into `main` when promoting a verified release:
   ```bash
   git checkout main && git merge --ff-only staging && git checkout dev
   ```

---

## 🚫 Strict Anti-Patterns (Do NOT Do These - Ever)

1. **No Browser Globals in `src/domain/`**: Never reference `chrome.*`, `window`, `document`, or `indexedDB` inside `src/domain/`. Keep `src/domain/` 100% pure TypeScript.
2. **No Blind Fixed Sleeps for OWA Reading Pane Transitions**: Never assume the Outlook Web Reading Pane has updated after a fixed `sleep(950)`. Always poll/observe for the Reading Pane heading or `data-convid` to change (with a bounded timeout) so stale reading panes are never captured.
3. **No Isolated-World `fetch`/`XHR` Interception**: In Manifest V3, content scripts run in an isolated world that cannot intercept Outlook Web's own `window.fetch` or `XMLHttpRequest`. Always inject the passive API payload interceptor in `world: "MAIN"` and relay captured conversation payloads via `window.postMessage`.
4. **No Private Case Data Committed to Git**: Never commit real email exports (`outlook_full_threads.json`), private dossiers, or `.env` API keys to the repository. Keep local case files inside gitignored `cases/`.
5. **No `.yml` Extensions**: Always use `.yaml` (never `.yml`) for any YAML configuration files.
6. **No Em-Dashes**: Never use em-dashes in UI copy, prompts, generated reports, commit messages, or documentation (use colons `:`, spaced hyphens ` - `, middots ` · `, commas, or parentheses instead).
7. **No Direct Writes to Sibling Repositories**: Never edit or commit inside `/home/stevej/git/highclere-compliance-evidence` or other sibling repositories.

---

## 📚 Domain Knowledge & Component Specifications

Consult [`CONTEXT.md`](CONTEXT.md) and stick strictly to its canonical terms (**Investigation**, **Investigation Brief**, **Sweep**, **Thread Capture**, **Participant**, **Attribution Matrix**, **Triage**, **Substantive Evidence**, **Exclusion Log**, **Executive Briefing**, **Technical Dossier**). Every component spec in `docs/components/` is bounded at **<= 220 lines / <= 20 KB**:

| Module / Slice | Codebase Scope | Module Specification |
|---|---|---|
| **Component 1: Investigation, Sweep, Triage & Dual Report Engine (MVP)** | `src/domain/*`, `src/cli/*`, `src/extension/*`, `scripts/audit-*.mjs` | [`docs/components/investigation-and-reporting.md`](docs/components/investigation-and-reporting.md) |
| **Design System & Print Identity** | `src/extension/*.css`, `src/domain/reports.ts` | [`docs/STYLE_GUIDE.md`](docs/STYLE_GUIDE.md) |
| **Deferred Feature Backlog (`B-001` Active-Thread Copilot)** | Post-MVP fast-follow slices | [`docs/BACKLOG.md`](docs/BACKLOG.md) |

---

## 🗺️ Agent Routing Table

| Pipeline Stage / Responsibility | Assigned Guide | Key Objective |
|---|---|---|
| **Stage 0: Researcher** (External browser/OWA APIs, LLM provider contracts) | [`docs/agents/RESEARCHER.md`](docs/agents/RESEARCHER.md) | Verify Manifest V3, OWA DOM/API quirks, and upstream LLM schemas via `TypeName: "self"`, and run `npm run audit:drift`. |
| **Stage 1: Documenter** (`CONTEXT.md`, `docs/adr/`, `docs/components/*.md`, `docs/STYLE_GUIDE.md`, `docs/BACKLOG.md`, `README.md`) | [`docs/agents/DOCUMENTER.md`](docs/agents/DOCUMENTER.md) | Maintain glossary purity, concise immutable ADRs, and bounded 6-section module specs (<= 220 lines / <= 20 KB). |
| **Stage 2a: Domain & CLI Specialist** (`src/domain/`, `src/cli/`, `src/domain/__tests__/`, `scripts/`) | [`docs/agents/DOMAIN-CLI.md`](docs/agents/DOMAIN-CLI.md) | Implement deterministic Stage 0 pre-parser, noise filter, `Attribution Matrix`, dynamic prompts, 3-mode LLM engine, dual report builders, cross-OS `agy -p` bridge, audit scripts, and Vitest tests. |
| **Stage 2b: Extension & UI Specialist** (`src/extension/`, bundler config) | [`docs/agents/EXTENSION-UI.md`](docs/agents/EXTENSION-UI.md) | Implement Manifest V3 `manifest.json` (Brave/Chromium/Chrome), `world: "MAIN"` OWA hook, delta-sweep DOM driver, `IndexedDB` store, `sidepanel.*`, and `dashboard.*` per `docs/STYLE_GUIDE.md`. |
| **Stage 3: Validator** (5-Gate QA, tests, boundary audit, style & print check) | [`docs/agents/VALIDATOR.md`](docs/agents/VALIDATOR.md) | Run `npm run check && npm run build && npm test && npm run audit:gates` and verify Section 6 checklist. |
