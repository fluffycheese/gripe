# Extension & UI Agent Guidelines (`EXTENSION-UI.md` - Stage 2b)

> **When to read this**: Any time Stage 2b (`EXTENSION-UI`) is invoked to build or modify the Manifest V3 browser extension (`src/extension/`), Outlook Web content scripts (`content-owa.ts`, `main-world-owa-hook.ts`), `IndexedDB` persistence (`storage-idb.ts`), Side Panel UI (`sidepanel.*`), Full-Tab Dashboard & Report Viewer (`dashboard.*`), or extension build tooling.

---

## 1. Role-Scoped Context Loading

1. Read this guide (`docs/agents/EXTENSION-UI.md`).
2. Read [`docs/STYLE_GUIDE.md`](../STYLE_GUIDE.md) for mandatory CSS custom properties, `RANT` + `Modulix` dark palette, `fluffycheese` brand assets, 6-column table density, and `@media print` A4 light-mode inversion rules.
3. Read **Sections 2, 3, and 6** of [`docs/components/investigation-and-reporting.md`](../components/investigation-and-reporting.md).

---

## 2. Manifest V3 & Outlook Web Harvesting Architecture (`ADR-0001`)

1. **Manifest V3 Configuration (`src/extension/manifest.json`)**:
   - Permissions: `sidePanel`, `tabs`, `scripting`, `storage`, `downloads`.
   - Host permissions: `https://outlook.cloud.microsoft/*`, `https://outlook.office.com/*`, `https://outlook.live.com/*`, `http://127.0.0.1:43110/*`, `https://generativelanguage.googleapis.com/*`, `https://openrouter.ai/*`, `https://api.anthropic.com/*`, `https://api.openai.com/*`, `http://localhost:11434/*`.
   - Configure `side_panel.default_path = "sidepanel.html"` and `background.service_worker = "background.js"` (`type: "module"`).
2. **Active Outlook Web Tab Detection & Login Check**:
   - Query open tabs across `outlook.cloud.microsoft`, `outlook.office.com`, and `outlook.live.com`.
   - Ping `content-owa.ts` to verify whether `#topSearchInput, input[aria-label*="Search"]` is mounted in the DOM (indicating an authenticated mailbox session rather than an Entra ID login redirect).
   - If missing or unauthenticated, display a clear status badge and a 1-click `Open Outlook Web ↗` button (`https://outlook.cloud.microsoft/mail/`).
3. **Main-World Passive `fetch`/`XHR` Interception (`main-world-owa-hook.ts`)**:
   - Inject `main-world-owa-hook.js` with `world: "MAIN"` so it wraps the page's actual `window.fetch` and `XMLHttpRequest.prototype.send`, parses OWA `ConversationNodes` JSON payloads (`ItemId`, `Subject`, `DateTimeSent`, `From`, `ToRecipients`, `CcRecipients`, `UniqueBody`, `Body`), and dispatches `window.postMessage({ source: 'GRIPE_OWA_MAIN', type: 'API_THREAD', ... })` to `content-owa.ts`.
4. **Mutation-Verified Reading Pane Reader & Incremental Delta Sweeps (`content-owa.ts`)**:
   - Accept a set of `knownConversationIds` from the active `Investigation` in `IndexedDB`. When scrolling search results for a keyword, if a row's `data-convid` (or key) is already in `knownConversationIds`, simply record the newly matched keyword without re-clicking or waiting on the Reading Pane.
   - When clicking a new row, poll/observe until the Reading Pane heading or content changes from the previous row's snapshot (with a bounded 2500ms timeout) before expanding collapsed message buttons and capturing `readingPaneText`, preventing the stale reading pane bug.
   - Also provide a **"Copy Standalone Console Script"** button and **"Import OWA JSON Export"** dropzone in the UI as a zero-injection fallback.

---

## 3. Thin UI & `docs/STYLE_GUIDE.md` Enforcement

1. **Thin UI Adapters (`sidepanel.ts`, `dashboard.ts`)**:
   - Call pure functions in `src/domain/` (`preParseSweep`, `buildAttributionMatrix`, `buildTriagePrompt`, `buildSynthesisPrompt`, `executeLlmPipeline`, `parseImportedMarkdownReport`, `renderExecutiveBriefingHtml`, `renderTechnicalDossierHtml`) and store `Investigation` state in `src/extension/storage-idb.ts`.
2. **Side Panel (`sidepanel.html`) & Dashboard Tab (`dashboard.html`)**:
   - Include the `Investigate` primary tab and the reserved `Current Thread` tab hook (`B-001` in `docs/BACKLOG.md`).
   - Support all 3 LLM Execution Modes (`Local agy CLI`, `Direct REST API`, and `Zero-Login Prompt Handoff` with 1-click prompt bundle copy and Markdown report import).
   - Enforce `docs/STYLE_GUIDE.md` dark tokens on screen and light-mode A4 portrait inversion under `@media print` and exported `.html` files, with zero em-dashes.
