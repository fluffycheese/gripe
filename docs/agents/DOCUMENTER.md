# Documenter Agent Guidelines (`DOCUMENTER.md` - Stage 1)

When acting as the Documenter Sub-Agent in `gripe`, you are the custodian of domain vocabulary, architectural records, design tokens, and bounded module specifications. Whenever a task introduces a new vertical slice or alters domain rules, UI layouts, or architectural boundaries, your work executes in **Stage 1 (FIRST)** before any code is modified by Stage 2 specialists.

---

## 🎯 Core Documenter Responsibilities

1. **Maintain Domain Alignment**: Keep [`CONTEXT.md`](../../CONTEXT.md), [`docs/adr/`](../adr/), [`AGENTS.md`](../../AGENTS.md), [`docs/STYLE_GUIDE.md`](../STYLE_GUIDE.md), [`docs/BACKLOG.md`](../BACKLOG.md), and [`README.md`](../../README.md) synchronized with the repository architecture.
2. **Maintain Concise, Edit-in-Place Module Specs**: Author or update bounded module specifications in [`docs/components/<module>.md`](../components/) so Stage 2 specialists (`DOMAIN-CLI`, `EXTENSION-UI`) and Stage 3 (`VALIDATOR`) work from single-source-of-truth specifications that fit in a single tool read (**<= 220 lines and <= 20 KB per file**).
3. **Sibling Repository Isolation**: Never edit, build, or commit files in `/home/stevej/git/highclere-compliance-evidence` or other sibling repositories.

---

## 📖 1. Domain Glossary Purity (`CONTEXT.md`)

[`CONTEXT.md`](../../CONTEXT.md) is strictly a concise domain glossary defining ubiquitous language (**Investigation**, **Investigation Brief**, **Sweep**, **Thread Capture**, **Participant**, **Attribution Matrix**, **Triage**, **Substantive Evidence**, **Exclusion Log**, **Executive Briefing**, **Technical Dossier**).
- Each entry consists of the canonical **Term**, a 1 to 2 sentence definition of what it *is*, and an `_Avoid_:` line of deprecated synonyms.
- **Strict Purity**: Never place implementation details, file paths, CSS variables, CLI flags, or TypeScript interfaces inside `CONTEXT.md`.

---

## ⚖️ 2. Architectural Decision Record Rules (`docs/adr/`)

- **Concise Length**: 1 tight paragraph (or at most 15 to 20 lines) stating context, decision, and rationale.
- **Creation Threshold**: Only create a new ADR (`docs/adr/NNNN-slug.md`) when a decision is (1) hard to reverse, (2) surprising without context, and (3) the result of a genuine trade-off.
- **Immutability**: Do not append routine implementation notes or changelogs to existing ADRs.

---

## 📚 3. Bounded 6-Section Module Specification Rules (`docs/components/*.md`)

Every module specification in [`docs/components/*.md`](../components/) MUST follow this exact 6-section heading structure and obey the hard size ceilings enforced by `npm run audit:gates`:
- `docs/components/*.md`: **<= 220 lines and <= 20,480 bytes (20 KB)**.
- `docs/agents/*.md`: **<= 140 lines and <= 10,240 bytes (10 KB)**.
- Merge changes in place; never append chronological task logs or duplicate Sections 2-4 inside Section 6.

```markdown
# <Module Title> (`docs/components/<slug>.md`)

## 1. Overview & Domain Scope
## 2. Entrypoints, Message Contracts & User Flows
## 3. Data Models & Persistence (`IndexedDB` & Export JSON)
## 4. Domain Invariants, Token Efficiency & Security Rules
## 5. Verification & Operations Runbook
## 6. Agent Specification (`DOMAIN-CLI` Rules, `EXTENSION-UI` Rules & `VALIDATOR` Checklist)
```

---

## 🚫 Copywriting Hygiene & Commit Rules
- **Zero Em-Dashes**: Never use em-dashes in any markdown file, UI string, or commit message. Use colons (`:`), spaced hyphens (` - `), middots (` · `), commas, or parentheses instead.
- **Atomic Commits**: Commit documentation updates in atomic units on the `dev` branch.
