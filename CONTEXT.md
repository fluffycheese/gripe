# GRIPE (Guided Response, Investigation & Parsing Extension)

Discovers, triages, and synthesizes audit-grade evidence and guided responses from Outlook Web email threads around specific investigation topics, keywords, and participants.

## Language

**Investigation**:
A persistent workspace storing an Investigation Brief, one or more incremental Sweeps, cached Triage verdicts, and the resulting Executive Briefing and Technical Dossier.
_Avoid_: Project, session, case file

**Investigation Brief**:
The user-supplied search configuration (investigation goal, keywords/phrases, and optional tracked Participants) that drives both the mailbox Sweep and the dynamically generated Triage and Synthesis prompts.
_Avoid_: Search form, prompt config, query payload

**Sweep**:
A single automated search run across a mailbox for a defined set of keywords or phrases.
_Avoid_: Scrape, crawl, job

**Thread Capture**:
The raw record of an email conversation collected during a Sweep, combining visual reading-pane text with structured message metadata and matched keywords.
_Avoid_: Email dump, raw item, row

**Participant**:
A specific person, role, or external organization tracked across any involvement in a Thread Capture (`From:`, `To:`, `Cc:`, or body mention).
_Avoid_: Recipient, target, contact

**Attribution Matrix**:
A cross-reference table mapping each tracked Participant to the exact Thread Captures where they sent, received, were copied on, or were mentioned in relation to an issue.
_Avoid_: Recipient list, contact summary

**Triage**:
The classification of each Thread Capture into Substantive Evidence, Automated Noise, or Boilerplate Noise before report synthesis.
_Avoid_: Filtering, pruning, pre-processing

**Substantive Evidence**:
A Thread Capture verified during Triage to contain direct warnings, escalations, acknowledgements, or operational context relevant to the investigation topic.
_Avoid_: Good hit, valid email, match

**Exclusion Log**:
The auditable ledger of Thread Captures set aside during Triage as Automated Noise or Boilerplate Noise so total Sweep accounting remains 100% complete.
_Avoid_: Trash, ignored emails, dropped hits

**Executive Briefing**:
The print-ready A4 report view translating Substantive Evidence into a plain-English glossary and chronological findings grouped by Participant channel.
_Avoid_: Short summary, slide deck, overview page

**Technical Dossier**:
The exhaustive audit ledger pairing complete Sweep thread accounting and the Attribution Matrix with thematic verbatim citations and the Exclusion Log.
_Avoid_: Full dump, raw log, appendix
