# GRIPE · Deferred Feature Backlog & Brainstorm Log (`docs/BACKLOG.md`)

This document captures planned post-MVP features, operational improvements, and next-slice enhancements identified during design and `/grill-with-docs` sessions.

> [!IMPORTANT]
> **Purpose & `/grill-with-docs` Workflow**:
> - Our immediate MVP priority is delivering the end-to-end **Investigation, Sweep, Deterministic Triage & Dual Report Engine** (`Executive Briefing` + `Technical Dossier`) across all three LLM execution modes (`Local agy CLI`, `Direct REST API`, and `Zero-Login Prompt Handoff`).
> - At the start (and end) of every `/grill-with-docs` or `/plan` session, the agent MUST consult this file, surface any backlog items relevant to the slice being discussed, and ask whether to pull them into scope or keep them parked.

---

## 🧠 1. Active-Thread Copilot & Guided Response

### `B-001` · Active-Thread Summarizer, Risk Spotter & Evidence-Backed Reply Drafter (`Current Thread` Side Panel Tab)
- **Status**: Planned Fast-Follow Slice (UI Tab Hook Reserved in `sidepanel.html`)
- **Target Slice**: Component 2 (Guided Response & Single-Thread Triage)
- **Prior Art & Inspiration**:
  - Inspired by single-email Chrome extensions discovered during initial research (`andrea9293/outlook-email-summarizer` and `mitchellfyi/inbox-triage-extension`), which summarize or draft replies for the currently open email in Outlook Web.
- **Why It Is Low Effort in GRIPE**:
  - GRIPE's Manifest V3 content script and `world: "MAIN"` `fetch`/`XHR` interceptor already extract the currently open Outlook Web Reading Pane conversation (`uniqueBodyText`, `From:`, `To:`, `Cc:`, timestamps, and subject).
  - GRIPE's Side Panel (`sidepanel.html`) and 3-mode LLM execution engine (`Local agy -p CLI`, `Direct REST API`, and `Zero-Login Prompt Handoff`) are already wired for the Investigation pipeline.
- **Context & Design**:
  - Activate the **`Current Thread`** tab in the Side Panel whenever the user has an email open in Outlook Web:
    1. **1-Click Thread Brief**: Summarizes the open email chain into `Key Points`, `Action Items / Deadlines`, and `Compliance / Operational Risks`.
    2. **Evidence-Backed Reply Drafter**: Lets the user enter a short reply intent (e.g. *"Polite factual rebuttal citing prior dates we raised this issue"*) and optionally link an existing saved **Investigation** from `IndexedDB` so the drafted response automatically cites verified dates, subjects, and verbatim quotes from the **Technical Dossier**.
    3. **Insert / Copy Reply**: Copies the formatted reply (or inserts it into the active Outlook Web reply compose box).
