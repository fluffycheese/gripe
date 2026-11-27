<div align="center">
  <img src="./assets/img/logo-transparent1.png" alt="GRIPE logo" width="140">
</div>

> [!WARNING]
> **BETA BUILD**
> GRIPE is currently in active pre-1.0 development. Core domain schemas and extension packaging may evolve slightly before the 1.0 release.

#### **Guided Response, Investigation & Parsing Extension** · Audit-grade Outlook Web email sweeps, deterministic noise triage, and print-ready dossiers without M365 Graph API admin consent.

> [!TIP]
> **Are you an end-user?** [Jump to the Browser Installation & Directory Guide](#-browser-extension-installation--directory-guide) for Brave, Chromium, and Google Chrome setup on Linux (NixOS, Arch, Debian) and Windows.
>
> **Are you a contributor or AI agent?** Read [`AGENTS.md`](./AGENTS.md), [`CONTEXT.md`](./CONTEXT.md), and [`docs/STYLE_GUIDE.md`](./docs/STYLE_GUIDE.md) before modifying code.

---

# GRIPE - Guided Response, Investigation & Parsing Extension

---

## 📖 Why GRIPE Exists

### The Problem: Piecing Together an Email Timeline Takes Days

When an incident, dispute, compliance audit, or project review happens, the truth is almost always buried across hundreds of Outlook Web email threads. Getting a clear, defensible answer to *"what happened, and who knew what when?"* usually hits four walls:

- **Manual searching is slow and exhausting**: Running dozens of keyword searches by hand, opening hundreds of conversations one by one, and logging dates and senders into a spreadsheet takes days - and it is easy to miss critical replies.
- **Enterprise compliance tools are locked behind central IT**: Built-in Microsoft 365 eDiscovery and Graph API tools require Global Admin permissions that managers, engineers, and reviewers cannot access for everyday investigations.
- **Standard AI email plugins only read one open email at a time**: Most browser extensions only summarize the single thread on your screen. They cannot search across a whole mailbox, deduplicate overlapping results, or connect facts across 400+ conversations.
- **Pasting raw emails straight into AI hits limits and loses accuracy**: Corporate threads are packed with repeated reply chains, legal/GDPR footers, and automated noise (courier updates, calendar invites, quarantine digests). Feeding raw exports directly into an AI wastes token budgets, hits context limits, and leaves no audit trail of what was left out.

### How GRIPE Resolves It

**GRIPE turns your regular logged-in Outlook Web tab into an automated email investigation workspace - with zero IT admin setup required:**

1. **Automated Multi-Keyword Sweeps**: Define your case goals, search terms, and people of interest in an **Investigation Brief**. GRIPE's browser **Side Panel** automatically runs each search **Sweep** in Outlook Web and collects the full conversation history (**Thread Capture**), with pause/resume and incremental updates.
2. **Instant Noise Cleanup & 100% Accounting**: Before any AI touches the data, GRIPE automatically merges duplicate hits across keywords, strips repetitive legal disclaimers and signatures, logs automated system emails into a transparent **Exclusion Log**, and calculates a complete `From:` / `To:` / `Cc:` **Attribution Matrix** for every tracked **Participant**.
3. **Focused AI Triage**: Instead of overwhelming an AI with raw mailbox clutter, GRIPE runs structured **Triage** to separate routine boilerplate from **Substantive Evidence**.
4. **Two Print-Ready Reports**: GRIPE compiles the verified evidence into two formatted, A4 print-ready documents: a concise **Executive Briefing** for leadership and a comprehensive, evidence-referenced **Technical Dossier** (plus optional **Zero-Login Prompt Handoff** if you prefer to paste the cleaned evidence bundle into your own ChatGPT, Claude, or Antigravity web chat).

### How GRIPE Compares

> **Key:** 🟢 Minimal effort / full support - 🟡 Partial or manual steps - 🔴 Blocked or unsupported

| Capability | GRIPE | M365 Graph / Purview eDiscovery | Single-Email Summarizer Extensions | Raw DevTools Console Scripts |
|---|---|---|---|---|
| **M365 Admin Consent** | 🟢 None (uses your active browser session) | 🔴 Requires Global Admin / Compliance role | 🟢 None | 🟢 None |
| **Multi-Keyword & Delta Sweeps** | 🟢 Automated, pause/resume, incremental skip | 🟢 Server-side search | 🔴 Single open thread only | 🟡 Manual edit & DevTools paste per run |
| **Stale Reading-Pane Guard & API Hook** | 🟢 `world: "MAIN"` hook + DOM mutation check | 🟢 Native API payload | 🟡 Current DOM pane only | 🔴 Fixed `sleep()` risks stale pane captures |
| **Zero-Token Pre-Parser & Noise Log** | 🟢 Dedupe, disclaimer strip & 100% **Exclusion Log** | 🔴 Raw PST / EML export | 🔴 None | 🔴 Raw 1.5 MB+ text dump |
| **`From:` / `To:` / `Cc:` Attribution Matrix** | 🟢 Deterministic cross-thread table | 🔴 Manual review | 🔴 None | 🔴 Manual analysis |
| **Dual Reports & Print-Ready A4 PDF** | 🟢 **Executive Briefing** + **Technical Dossier** | 🔴 Raw exported files | 🔴 Side-panel snippet only | 🔴 Manual formatting |
| **Cross-Browser (Brave, Chromium, Chrome)** | 🟢 Manifest V3 on Linux & Windows | 🟢 Web portal | 🟡 Chrome-focused | 🟡 Manual DevTools paste |

### Deliberate Non-Goals

GRIPE stays focused on verifiable, client-first email investigation and reporting:

- **Not a full mailbox backup or IMAP sync tool**: GRIPE investigates defined keywords, topics, and tracked **Participants** rather than mirroring multi-gigabyte `.pst` archives.
- **Not an automated consumer web-chat scraper**: GRIPE never attempts to automate, spoof, or bypass anti-bot or CAPTCHA gates on third-party chat web UIs (use Direct REST API, Local CLI Mode, or Zero-Login Prompt Handoff).
- **Zero external servers or telemetry**: All captured **Thread Captures**, **Triage** verdicts, and reports remain strictly inside your local browser `IndexedDB` (`gripe_db`) or local exported files.

---

## 🤖 Three LLM Execution Modes (`ADR-0002`)

Every mode shares the identical Stage 0 deterministic pre-parser, **Attribution Matrix**, and dual report renderer:

| Mode | How It Executes | Best For | Requirements |
|---|---|---|---|
| **1. Local CLI Mode (`agy -p`)** | Extension `POST`s to `http://127.0.0.1:43110/api/llm` (`npm run bridge`), spawning `agy -p --disable-slash-commands` (with `--json-schema` for Stage 1 **Triage**) | Developers on Linux (NixOS, Arch, Debian) or Windows with `agy` authenticated locally | Node.js 20+ running `npm run bridge` locally |
| **2. Direct REST API Mode** | Extension makes direct `fetch()` calls from the extension origin to Gemini API (incl. Google AI Studio Free Tier), OpenRouter (PKCE OAuth / key), Anthropic, OpenAI, or local Ollama | Zero-daemon in-browser automation across any OS | API key or local Ollama endpoint |
| **3. Zero-Login Prompt Handoff** | Copies a self-contained dynamic prompt + Stage 0 pre-filtered evidence bundle for Antigravity, ChatGPT, or Claude web, then imports the AI Markdown response to render A4 HTML | Corporate machines without API keys or local CLI tools | Any browser + any AI chat session |

---

## 🌐 Browser Extension Installation & Directory Guide

GRIPE runs identically on **Brave**, **Chromium**, and **Google Chrome** across **Linux (NixOS, Arch, Debian)** and **Windows (10/11)** using baseline Manifest V3 APIs (`chrome.sidePanel`, `chrome.scripting`, `chrome.tabs`, `chrome.storage`, and `IndexedDB`).

> [!IMPORTANT]
> **Install from a persistent directory**: Chromium-based browsers reload unpacked extensions directly from disk on every startup. Copy the compiled `dist/` bundle to a permanent user directory before clicking **Load unpacked** so moving or cleaning a temporary folder never breaks the extension.

### 1. Recommended Extension Directories & Load URLs

| Browser | Extensions Management URL | Linux Permanent Bundle Path (NixOS / Arch / Debian) | Windows Permanent Bundle Path (10 / 11) |
|---|---|---|---|
| **Brave** | `brave://extensions` | `~/.local/share/gripe/dist` | `%LOCALAPPDATA%\GRIPE\dist` |
| **Chromium** | `chrome://extensions` | `~/.local/share/gripe/dist` | `%LOCALAPPDATA%\GRIPE\dist` |
| **Google Chrome** | `chrome://extensions` | `~/.local/share/gripe/dist` | `%LOCALAPPDATA%\GRIPE\dist` |

Install dependencies, build the extension bundle, and copy the built `dist/` folder into the permanent directory:

**Linux (NixOS, Arch, Debian):**
```bash
npm install
npm run build
mkdir -p ~/.local/share/gripe
rm -rf ~/.local/share/gripe/dist
cp -r dist ~/.local/share/gripe/dist
```

**Windows (PowerShell):**
```powershell
npm install
npm run build
$TargetDir = Join-Path $env:LOCALAPPDATA "GRIPE\dist"
New-Item -ItemType Directory -Force -Path (Split-Path $TargetDir) | Out-Null
Remove-Item -Recurse -Force -ErrorAction SilentlyContinue $TargetDir
Copy-Item -Recurse -Force .\dist $TargetDir
```

### 2. Load the Unpacked Extension

1. Open your browser's extensions page (`brave://extensions` in Brave, or `chrome://extensions` in Chromium / Google Chrome).
2. Enable **Developer mode** (top-right toggle).
3. Click **Load unpacked** and select `~/.local/share/gripe/dist` (Linux) or `%LOCALAPPDATA%\GRIPE\dist` (`C:\Users\<Username>\AppData\Local\GRIPE\dist` on Windows).
4. Pin **GRIPE** to your browser toolbar and click the icon to open the Side Panel.
5. Open Outlook Web (`https://outlook.cloud.microsoft/mail/` or `https://outlook.office.com/mail/`) and wait for the **Connected** status pill.

> [!NOTE]
> **Brave Shields Compatibility**: GRIPE executes all `http://127.0.0.1:43110` Local CLI Bridge requests and external LLM REST API requests strictly from the extension origin (`chrome-extension://<extension-id>/`), never from the injected Outlook Web page script. Brave Shields can remain enabled without blocking localhost or API calls.

### 3. Browser Profile & `IndexedDB` Storage Locations

All saved **Investigations**, **Thread Captures**, and **Triage** verdicts are stored locally inside the active browser profile's `IndexedDB` (`gripe_db`):

| Browser | Linux Profile & Extension Data Path (NixOS / Arch / Debian) | Windows Profile & Extension Data Path (10 / 11) |
|---|---|---|
| **Brave** | `~/.config/BraveSoftware/Brave-Browser/Default/` | `%LOCALAPPDATA%\BraveSoftware\Brave-Browser\User Data\Default\` |
| **Chromium** | `~/.config/chromium/Default/` | `%LOCALAPPDATA%\Chromium\User Data\Default\` |
| **Google Chrome** | `~/.config/google-chrome/Default/` | `%LOCALAPPDATA%\Google\Chrome\User Data\Default\` |

*(Note: If you use secondary browser profiles, replace `Default` with `Profile 1`, `Profile 2`, etc. Persistent `IndexedDB` files for GRIPE reside under `<Profile>/IndexedDB/chrome-extension_<extension-id>_0.indexeddb.leveldb/`.)*

---

## 💻 Local Development & CLI Bridge Setup

### Prerequisites by Operating System

| OS | Node.js 20+ Setup | Notes |
|---|---|---|
| **NixOS** | `nix-shell -p nodejs_20` (or add `pkgs.nodejs_20` to `configuration.nix` / `flake.nix`) | `agy` is auto-discovered at `/run/current-system/sw/bin/agy` or `~/.nix-profile/bin/agy` |
| **Arch Linux** | `sudo pacman -S nodejs npm` | `agy` is auto-discovered on `PATH`, `~/.local/bin/agy`, or `/usr/bin/agy` |
| **Debian / Ubuntu** | Install Node.js 20+ (`apt` / NodeSource) | `agy` is auto-discovered on `PATH`, `~/.local/bin/agy`, or `/usr/local/bin/agy` |
| **Windows (10 / 11)** | `winget install OpenJS.NodeJS.LTS` | `agy.exe` / `agy.cmd` is auto-discovered on `PATH`, `%LOCALAPPDATA%\Programs\agy\`, or `%APPDATA%\npm\` |

Override `agy` path detection on any OS by setting `AGY_BIN=/path/to/agy` before starting the bridge or CLI runner.

### Build, Test & Bridge Commands

```bash
# Install dependencies and build unpacked MV3 extension into dist/
npm install
npm run build

# Run static TypeScript typecheck, Vitest suite, and static guardrails
npm run check
npm test
npm run audit:gates
npm run audit:drift

# Start the localhost agy -p bridge on http://127.0.0.1:43110 (Local CLI Mode)
npm run bridge

# Run deterministic Stage 0 parsing + optional agy synthesis from the terminal
npm run analyze -- --input ./cases/export.json --goal "Compliance timeline" --mode handoff
```

---

## 🧭 Documentation & Staged Agent Framework

If you are an AI agent or contributor working in this repository, **read [`AGENTS.md`](./AGENTS.md) first**.

### Core & Component Specifications

| Document | Purpose |
|---|---|
| [`AGENTS.md`](./AGENTS.md) | **Always-read core**: Engineering rules, Staged Agent Pipeline, Bounded Slice Batching, `dev -> staging -> main` workflow, and anti-patterns |
| [`CONTEXT.md`](./CONTEXT.md) | Ubiquitous language & domain glossary (**Investigation**, **Investigation Brief**, **Sweep**, **Thread Capture**, **Participant**, **Attribution Matrix**, **Triage**, **Substantive Evidence**, **Exclusion Log**, **Executive Briefing**, **Technical Dossier**) |
| [`docs/STYLE_GUIDE.md`](./docs/STYLE_GUIDE.md) | `RANT` + `Modulix` dark UI tokens (`#09090b` / `#06b6d4`), `fluffycheese` assets, 6-column density, and light A4 `@media print` inversion |
| [`docs/components/investigation-and-reporting.md`](./docs/components/investigation-and-reporting.md) | Bounded specification for Component 1 (MVP Investigation, Sweep, Stage 0 Pre-Parser, Triage & Dual Reports) |
| [`docs/BACKLOG.md`](./docs/BACKLOG.md) | Deferred feature backlog (`B-001` Active-Thread Summarizer, Risk Spotter & Evidence-Backed Reply Drafter) |

### Specialist Sub-Agent Guides (`docs/agents/`)

| Stage | Specialist Guide | Responsibility |
|---|---|---|
| **Stage 0** | [`docs/agents/RESEARCHER.md`](./docs/agents/RESEARCHER.md) | Upstream MV3/OWA/LLM reconnaissance (`TypeName: "self"`) and `npm run audit:drift` dependency/model checks |
| **Stage 1** | [`docs/agents/DOCUMENTER.md`](./docs/agents/DOCUMENTER.md) | Domain glossary purity (`CONTEXT.md`), concise immutable ADRs, and bounded 6-section component specs |
| **Stage 2a** | [`docs/agents/DOMAIN-CLI.md`](./docs/agents/DOMAIN-CLI.md) | Pure TS `src/domain/`, Vitest tests, cross-OS `src/cli/` bridge & analyzer, and `scripts/audit-*.mjs` |
| **Stage 2b** | [`docs/agents/EXTENSION-UI.md`](./docs/agents/EXTENSION-UI.md) | MV3 extension (`src/extension/`), `world: "MAIN"` OWA hook, mutation-verified Sweeps, `IndexedDB`, and UI views |
| **Stage 3** | [`docs/agents/VALIDATOR.md`](./docs/agents/VALIDATOR.md) | Mandatory 5-Gate QA sign-off (`check`, `build`, `audit:gates`, `test`, architectural/security/spec audit) |

### Architectural Decision Records (`docs/adr/`)

- [`0001-browser-extension-owa-bridge.md`](./docs/adr/0001-browser-extension-owa-bridge.md)
- [`0002-programmatic-llm-api-and-local-cli-bridge.md`](./docs/adr/0002-programmatic-llm-api-and-local-cli-bridge.md)

---

## 🌿 Git Branching & Promotion Workflow (`dev` ➔ `staging` ➔ `main`)

1. **`dev`**: Active working branch. All daily engineering and sub-agent commits happen here.
2. **`staging`**: QA & pre-release branch, updated strictly via `git merge --ff-only dev` after Stage 3 (`VALIDATOR`) signs off on all 5 gates.
3. **`main`**: Verified release branch, updated strictly via `git merge --ff-only staging`.
