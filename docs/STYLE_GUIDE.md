# GRIPE · Design System & UI/UX Style Guide (`docs/STYLE_GUIDE.md`)

> **Target Audience**: Stage 1 (`DOCUMENTER`), Stage 2 (`GENERATOR`), and Stage 3 (`VALIDATOR`) sub-agents.
> This guide establishes the mandatory visual identity, CSS design tokens, component density rules, and A4 print stylesheet contract for **GRIPE** (*Guided Response, Investigation & Parsing Extension*).

---

## 1. Brand Identity & Design Philosophy

* **Tech-Forward Dark UI (`RANT` + `Modulix` DNA)**: Deep zinc/slate surfaces (`#09090b` and `#18181b`), subtle radial cyan/indigo ambient lighting, crisp `1px solid` hairline borders, high-density tabular data, and electric cyan-to-blue gradient primary actions.
* **`fluffycheese` Open-Source Identity**: Uses the canonical `fluffycheese` brand mark (`assets/img/logo-transparent1.png`) and favicons (`assets/img/favicon/*`), paired with pragmatic, first-person engineering copy ("Zero M365 admin consent required. Client-first parsing.").
* **Dual Surface Contract (Dark Interactive App vs. Light Printable Reports)**:
  * **Interactive Extension Views (Side Panel & Dashboard Tab)**: Strictly use the dark tech-forward palette below.
  * **Printable / Exported Reports (`@media print` & Standalone A4 HTML Exports)**: Automatically render on a clean, high-contrast light A4 sheet (`#ffffff` background, `#0f172a` slate headings, `#1e293b` body text) so saved PDFs and printed dossiers never waste toner or clip dark backgrounds.

---

## 2. CSS Design Tokens (Colour Palette)

All extension stylesheets (`sidepanel.css`, `dashboard.css`) must declare and consume these exact custom properties:

| Token Category | CSS Variable | Value | Required Usage |
|---|---|---|---|
| **Surfaces** | `--bg-app` | `#09090b` | Deepest root background (with subtle top radial cyan/indigo ambient glow) |
| **Surfaces** | `--bg-panel` | `#121216` | Side Panel shell, primary cards, and table containers |
| **Surfaces** | `--bg-elevated` | `#18181b` | Input wells, hover rows, secondary summary boxes, and code blocks |
| **Surfaces** | `--bg-glass` | `rgba(24, 24, 27, 0.82)` | Sticky top navigation header with `backdrop-filter: blur(14px)` |
| **Borders** | `--border` | `#27272a` | Standard `1px solid` structural border for cards, inputs, and table cells |
| **Borders** | `--border-accent` | `rgba(6, 182, 212, 0.32)` | Active focus rings, active tab outlines, and spotlight cards |
| **Brand Accents** | `--accent-cyan` | `#06b6d4` | Eyebrow badges, active links, keyword match highlights |
| **Brand Accents** | `--accent-blue` | `#3b82f6` | Primary interactive controls, active tab indicator bar, progress bars |
| **Brand Accents** | `--accent-indigo` | `#6366f1` | Participant attribution pills, secondary gradient stop |
| **Brand Accents** | `--gradient-primary` | `linear-gradient(135deg, #06b6d4, #3b82f6)` | Primary CTA buttons (`Start Sweep`, `Run Triage`, `Generate Report`) |
| **Semantic Status** | `--emerald` / `--emerald-bg` | `#10b981` / `rgba(16, 185, 129, 0.12)` | Authenticated OWA tab connected, `Substantive Evidence` badge |
| **Semantic Status** | `--amber` / `--amber-bg` | `#f59e0b` / `rgba(245, 158, 11, 0.12)` | Sweep paused, Triage in progress, manual prompt handoff pending |
| **Semantic Status** | `--crimson` / `--crimson-bg` | `#ef4444` / `rgba(239, 68, 68, 0.12)` | OWA tab not logged in, destructive actions, error alerts |
| **Semantic Status** | `--purple` / `--purple-bg` | `#a78bfa` / `rgba(167, 139, 250, 0.12)` | Tracked `Participant` role badges (`To:`, `Cc:`, `From:`) |
| **Typography Ink** | `--text-primary` | `#f4f4f5` | Headings, active labels, verbatim quote text |
| **Typography Ink** | `--text-secondary` | `#a1a1aa` | Standard descriptions, table cells, and form labels |
| **Typography Ink** | `--text-muted` | `#64748b` | Timestamps, `conversationId` hashes, and `Exclusion Log` metadata |

---

## 3. Typography & Geometry Hierarchy

| Role | CSS Variable / Font Stack | Weight & Styling Rules |
|---|---|---|
| **Headings & Brand** | `--font-display: 'Outfit', 'Inter', system-ui, sans-serif` | `font-weight: 600` to `800`; `letter-spacing: -0.03em`; used for `h1`-`h3`, brand wordmark (`GRIPE`), badges, and buttons |
| **Body & Dense UI** | `--font-sans: 'Inter', system-ui, -apple-system, sans-serif` | `font-weight: 400` to `600`; `font-size: 0.875rem` (Side Panel) and `0.95rem` (Dashboard Tab) |
| **Monospace / Metrics** | `--font-mono: 'JetBrains Mono', ui-monospace, monospace` | `font-variant-numeric: tabular-nums`; used for thread counts, token estimates, timestamps, and CLI commands |
| **Card & Control Radius** | `--radius-card: 12px` · `--radius-control: 6px` · `--radius-pill: 999px` | Tight, utilitarian radii appropriate for dense developer/investigation tooling |

---

## 4. Layout Architecture (Side Panel vs. Dashboard Tab)

1. **Browser Side Panel (`sidepanel.html` · 360px - 420px viewport)**:
   - **Sticky Brand & Connection Header**: Displays `logo-transparent1.png` (28px), `GRIPE` title, and a live **Outlook Web Status Pill**:
     - Green (`Connected: outlook.cloud.microsoft`) when an authenticated OWA tab with `#topSearchInput` is detected.
     - Amber/Red (`Not detected` / `Sign in required`) with a 1-click `Open Outlook Web ↗` button when missing.
   - **Top Mode Switcher Tabs**:
     - `Investigate` (MVP: 4-Step Single-Accordion Wizard with `Open Full Dashboard ↗`).
     - `Current Thread` (Reserved hook for `B-001` Single-Email Summarizer & Reply Drafter).
   - **4-Step Single-Accordion Wizard**:
     - Presents four sequential `.wiz-step-card` panels (`Step 1: Investigation Brief`, `Step 2: Collect Emails`, `Step 3: AI Triage & Analysis`, `Step 4: View & Share Reports`) where only one step is expanded at a time, collapsed steps show live `.wiz-summary-pill` status badges (`is-done`, `is-active`, `is-pending`), and each step includes `.wiz-step-footer` `Back` / `Next` navigation plus smart auto-advance on Sweep or Triage completion.
     - **Progressive Disclosure Sub-Drawers (`.sub-drawer`)**: Secondary configuration (`+ Optional: Tracked People`, `+ Optional: Search Depth & Filters`, `+ Alternative: Import Saved JSON File`, `+ Advanced: Model Slugs, Bridge URL & Prompt Preview`, and `+ Save Files Locally`) stays collapsed inside `<details class="sub-drawer">` elements with summary badges.
2. **Full-Tab Investigation Dashboard & Report Viewer (`dashboard.html` · `min-width: 1024px`)**:
   - **Sticky Top Bar**: Brand group (`logo-transparent1.png` + `GRIPE` + active `Investigation` selector), segmented view switcher (`1. Executive Briefing` · `2. Technical Dossier` · `3. Attribution Matrix` · `4. Exclusion Log` · `Setup, Import & AI`), and right-aligned action buttons (`Open Briefing Doc ↗`, `Open Dossier Doc ↗`, `Save HTML`, `Save Markdown`, `Save JSON`, `Print / Save PDF`).
   - **4-Card KPI Accounting Strip**: Displays `Raw Captures`, `Unique Threads`, `Substantive Evidence`, and `Excluded Noise (Automated + Boilerplate)` so the 100% audit equation is visible at a glance.
   - **6-Column Max Table Density**: All tables (`Attribution Matrix`, chronological findings, and `Exclusion Log`) cap at `<= 6` columns with zero horizontal scrollbars on desktop viewports, stacking secondary metadata (`conversationId`, matched keywords) on a muted sub-line.

---

## 5. A4 Print & Standalone HTML Export Contract (`@media print`)

1. **Print Page Geometry**:
   - `@page { size: A4 portrait; margin: 14mm 15mm 14mm 15mm; }`
2. **Automatic Light-Mode Print Inversion**:
   - Under `@media print` (and inside exported standalone report `.html` files), force `body { background: #ffffff !important; color: #1e293b !important; }`, table headers to `#1b2a4a` with `#ffffff` text, and callout boxes to `#f8fafc` with `#cbd5e1` borders.
   - Hide all `.no-print` chrome (navigation bars, mode tabs, export buttons, LLM settings) and apply `break-inside: avoid` on table rows and `.panel` summary cards.

---

## 6. Copywriting Hygiene

1. **Zero Em-Dashes**: Never use em-dashes in UI copy, prompts, generated reports, commit messages, or documentation. Use colons (`:`), spaced hyphens (` - `), middots (` · `), commas, or parentheses instead.
2. **Canonical Glossary Enforcement**: Strictly use the domain terms defined in [`CONTEXT.md`](../CONTEXT.md) (`Investigation`, `Investigation Brief`, `Sweep`, `Thread Capture`, `Participant`, `Attribution Matrix`, `Triage`, `Substantive Evidence`, `Exclusion Log`, `Executive Briefing`, `Technical Dossier`).
