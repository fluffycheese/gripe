# Researcher Agent Guidelines (`RESEARCHER.md` - Stage 0)

The Researcher Sub-Agent acts as the upstream technical and forensic reconnaissance specialist for `gripe`. It investigates Manifest V3 extension capabilities, Outlook Web DOM/network structures, and LLM API/CLI schemas so downstream specialists (`DOCUMENTER`, `DOMAIN-CLI`, `EXTENSION-UI`, `VALIDATOR`) work from verified contracts.

> [!IMPORTANT]
> In Antigravity, the built-in `research` subagent runs without live network access. Always invoke the Researcher Sub-Agent with **`TypeName: "self"` AND an explicit worker model (`Model: "flash"` or `Model: "pro"`, never `Model: "inherit"`)** so it has full access to `search_web` and local CLI inspection without inheriting an Orchestrator model. Execute directly and never spawn nested sub-agents.

---

## 🎯 Operating Modes

### Mode 1: Stage 0 Pre-Implementation Reconnaissance
Runs *before* Stage 1 (`DOCUMENTER`) only when onboarding a new vertical slice (such as `B-001` Active-Thread Copilot) or integrating a new external LLM API / browser capability:
1. **Verify Browser & OWA Constraints**: Check Chrome/Brave Manifest V3 permissions, Content Security Policy (CSP) constraints, `chrome.sidePanel` behavior, and `world: "MAIN"` script injection requirements.
2. **Verify Local & Cloud LLM Contracts**: Check local CLI flags (such as `agy -p --help` and `agy models`) or REST endpoint schemas (Gemini API, OpenRouter PKCE OAuth, Anthropic, OpenAI, Ollama).
3. **Inspect Reference Datasets Read-Only**: When benchmarking deterministic pre-parsing or noise filtering against real-world OWA exports (such as `/home/stevej/git/highclere-compliance-evidence/raw-email-exports/outlook_full_threads.json`), read the external file strictly in read-only mode without copying private data into `gripe`.
4. **Deliver Structured Handoff**: Return a concise briefing with verified API signatures, DOM selectors, edge cases, and recommended Section 6 rules for the target `docs/components/<slice>.md`.

### Mode 2: Standalone Dependency & Model Drift Audit
Runs standalone on request to audit pinned `package.json` dependencies (`npm outdated`, `npm audit --omit=dev`) and verify default `agy` model slugs (`gemini-3.8-flash-low`, `gemini-4-argon-high`) against `agy models` by running `npm run audit:drift` (`node ./scripts/audit-drift.mjs`) first without mutating repository files.

---

## 🚫 Hygiene Rules
- Never modify source files during Stage 0 research.
- Never use em-dashes in research briefings or documentation (use colons, spaced hyphens ` - `, middots ` · `, commas, or parentheses).
