# Validator & Quality Assurance Guidelines (`VALIDATOR.md` - Stage 3)

The Validator Sub-Agent acts as the mandatory final quality, security, and architectural gatekeeper in `gripe`. If any code, stylesheet, manifest, or documentation change fails any gate in this document, reject the change back to the responsible Stage 1 or Stage 2 specialist with explicit `file:line` remediation instructions.

---

## 🚦 Gate 1: Typecheck, Extension Bundle Build & Static Guardrails

Run the deterministic checks first:

```bash
npm run check
npm run build
npm run audit:gates
```

### Gate 1 Checklist:
- [ ] `npm run check` (`tsc --noEmit`) exits cleanly with code 0.
- [ ] `npm run build` compiles the unpacked Manifest V3 extension into `dist/` (including `manifest.json`, `background.js`, `content-owa.js`, `main-world-owa-hook.js`, `sidepanel.html`, `sidepanel.js`, `sidepanel.css`, `dashboard.html`, `dashboard.js`, `dashboard.css`, and `assets/img/*`) with code 0.
- [ ] `npm run audit:gates` (`node ./scripts/audit-gates.mjs`) exits with code 0 (verifying zero `.yml` files, zero em-dashes across all tracked files, zero `chrome.*`/`window`/`document`/`indexedDB` references in `src/domain/`, doc size budgets, 6-section component spec structure, required `STYLE_GUIDE.md` CSS variables, and required `dist/manifest.json` assets).

---

## 🧪 Gate 2: Automated Unit & Golden Fixture Test Suite (`vitest`)

```bash
npm test
```

### Gate 2 Checklist:
- [ ] `npm test` (`vitest run`) exits cleanly with code 0 and all tests passing.
- [ ] **Deterministic Pre-Parser & Noise Filter (`src/domain/__tests__/pre-parser.test.ts`)**: Verifies thread deduplication across multiple keywords, preference for `apiMessages[].uniqueBodyText`, legal/GDPR disclaimer stripping, automated transactional noise classification (`Exclusion Log`), and 100% thread accounting (`Unique === Candidates + AutomatedNoise`).
- [ ] **Participant Attribution Matrix (`src/domain/__tests__/attribution.test.ts`)**: Verifies `From:`, `To:`, `Cc:`, and body mention matching plus `spotlight` vs. `strict_filter` behavior.
- [ ] **Dynamic Prompts, 3-Mode LLM Engine & Report Renderer (`src/domain/__tests__/reports.test.ts`)**: Verifies dynamic Triage/Synthesis prompt generation, Zero-Login Prompt Handoff bundle creation, Markdown import parsing, and A4 `Executive Briefing` + `Technical Dossier` HTML/Markdown generation (with zero em-dashes).

---

## 🏛️ Gate 3: Architectural Boundary & Design System Audit

1. **Decoupled Domain Layer (`ADR-0001`)**: Confirm `src/domain/` contains zero DOM, `indexedDB`, or `chrome.*` calls.
2. **Main-World OWA Interception & Stale-Pane Prevention**: Confirm `main-world-owa-hook.ts` intercepts `fetch`/`XHR` in the page's main world and `content-owa.ts` verifies Reading Pane heading/content mutation rather than relying on blind fixed sleeps alone.
3. **Style Guide & A4 Print Contract (`docs/STYLE_GUIDE.md`)**: Confirm `sidepanel.css` and `dashboard.css` declare the exact `RANT` + `Modulix` dark palette variables, display `assets/img/logo-transparent1.png`, reserve the `Current Thread` (`B-001`) tab hook, and enforce light-mode A4 `@media print` inversion.

---

## 🔒 Gate 4: Security, Command Execution & Privacy Audit

1. **Safe Local CLI Subprocess Execution**: Confirm `src/cli/bridge-server.ts` binds strictly to `127.0.0.1` and invokes `agy` via `execFile` / `spawn` argument arrays (never unsanitized shell interpolation).
2. **Private Case Data Quarantine**: Confirm zero real email exports (`outlook_full_threads.json`), personal emails, or API keys are committed to Git.

---

## 📋 Gate 5: Component Specification Sign-Off (`docs/components/*.md`)

Open **Section 6 (`Agent Specification`)** in [`docs/components/investigation-and-reporting.md`](../components/investigation-and-reporting.md) and verify every checklist item.

### Remediation Protocol, Circuit Breaker & Universal Sign-Off Table

If any gate fails, return a structured rejection report (`Gate #`, `File:Line`, `Violation`, `Remediation`). If a specialist fails the same gate twice consecutively, halt immediately and escalate to the user. Conclude every Validator report with:

| Audit Gate | Status | Notes |
|---|---|---|
| Gate 1: Typecheck, Build & Hygiene | PASS / FAIL | `npm run check && npm run build && npm run audit:gates` |
| Gate 2: Automated Test Suite | PASS / FAIL | `npm test` (Pre-parser, Attribution, Prompts, Reports) |
| Gate 3: Architecture & Style Guide | PASS / FAIL | Pure `src/domain/`, OWA main-world hook, dark UI + A4 print |
| Gate 4: Security & Privacy | PASS / FAIL | `127.0.0.1` `execFile` CLI bridge, zero committed case data |
| Gate 5: Component Specification | PASS / FAIL | Section 6 of `docs/components/investigation-and-reporting.md` |
