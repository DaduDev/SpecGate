# SpecGate — 3-Minute Hackathon Demo Script

**Target Duration:** ~2:45 – 3:00  
**Audience:** Atlassian Codegeist 2026 Judges  
**Core Message:** Deterministic specification-to-code verification built 100% natively on Atlassian Forge (`Runs on Atlassian`).

---

## 0:00 – 0:25 | 1. Realistic Jira Specification

- **On Screen:** Open a Jira issue (e.g., `KAN-4` with a linked Confluence PRD/ADR, or a clean Jira issue) and open the **SpecGate** Issue Panel.
- **Narration:**
  > "Engineering requirements live across Jira issues, Confluence PRDs, and ADRs. When AI tools write code, they often hallucinate file paths, misquote line numbers, or silently skip constraints. **SpecGate** turns any Jira issue into a deterministic, Forge-native verification gate."
- **Actions:** Point out the Jira specification and the `Runs on Atlassian` badge in the SpecGate header.

---

## 0:25 – 0:50 | 2. Generate & Edit the Deterministic Contract

- **On Screen:** **1. Spec Contract**.
- **Narration:**
  > "SpecGate builds a versioned Spec Contract using 100% deterministic parsing—zero LLM calls. It pulls Jira text, explicit Confluence links, non-blocking Teamwork Graph enrichment, and CQL fallback, caps initial active items at 15, and defaults ADR Consequences to disabled."
- **Actions:**
  1. Show `Sources`, category lozenges (`Requirement`, `Constraint`, `Edge Case`, `Out of Scope`), and any auto-disabled notice.
  2. Toggle one item or click **Add Item** -> save -> highlight the version incrementing from `v1` to `v2`.

---

## 0:50 – 1:10 | 3. Stage a Realistic Implementation Diff

- **On Screen:** **2. Staged Diff** (use **Load Demo Scenario** on a clean issue, or paste a diff containing `package-lock.json`).
- **Narration:**
  > "Next, developers stage a diff by pasting here, pushing directly from their IDE through Forge MCP (`stage-diff`), or clicking **Load Demo Scenario**. One unified pipeline strips lockfiles like `package-lock.json`, binaries, and bloat while enforcing a 180 KiB KVS cap."
- **Actions:** Point out `Stripped lockfiles/binaries/bloat: package-lock.json` and the parsed file summary table (`+added` / `-removed`).

---

## 1:10 – 1:25 | 4. Launch SpecGate Auditor

- **On Screen:** **3. Deterministic Audit & Coverage Matrix**.
- **Narration:**
  > "Now we run **SpecGate Auditor** in Rovo—or submit verdicts from an external IDE via Forge MCP—which batches 3–5 requirements at a time against the compact diff. Even if Rovo isn't enabled on a judge's site, **Load Demo Scenario** runs the exact same deterministic backend validator."
- **Actions:** Click **Audit with SpecGate Auditor** (or highlight the loaded Demo Scenario report + origin badge).

---

## 1:25 – 2:10 | 5–8. Coverage Matrix & 3-Layer Evidence Inspector

- **On Screen:** **Audit Overview** + **Requirement Coverage Matrix** grouped into `Requirements`, `Constraints`, `Edge Cases`, and `Out of Scope`.
- **Actions & Narration:**
  1. **Overview (no false green):** Point out the overall warning/error banner, completion progress bar, and metric badges (`Total Enabled`, `Satisfied`, `Drifted`, `Conflicts`, `Unverified Evidence`).
     > "Notice SpecGate never shows an all-green banner while conflicts, drift, unverified findings, or required human confirmations remain."
  2. **Satisfied Requirement (`REQ-1`):** Click **Inspect Evidence**.
     > "`REQ-1` is **Satisfied** with a verbatim added-line snippet and a backend-computed line number—we always ignore any line range guessed by the AI."
  3. **Actual Conflict (`EDGE-1`):** Click **Inspect Evidence**.
     > "`EDGE-1` catches a real **Conflict**: instead of rejecting blank subjects, the code defaults them to `'anonymous'`, backed by the exact added line."
  4. **Missing / Unverified or Absence Example (`CON-1`):** Click **Inspect Evidence**.
     > "When evidence is missing—either because a requirement wasn't implemented (`Drifted (absence, human to confirm)`) or because a file was omitted or a citation failed verification (`Unverified Evidence`)—SpecGate separates **AI Interpretation**, **Deterministic Citation Validation**, and **Human Confirmation**. A matching snippet proves citation integrity only, never semantic correctness or passing tests."
  5. *(Optional 5s)* Mention `OOS-1` (`Satisfied (no changes detected, human to confirm)`).

---

## 2:10 – 2:40 | 9–10. Human Sign-Off, Receipt & Jira Traceability Comment

- **On Screen:** **4. Human Sign-Off & Jira Traceability** -> **Jira Comments**.
- **Narration:**
  > "Next, a human reviewer signs off. Identity comes strictly from Forge's invocation context—never client input. Because there's an unresolved Conflict, SpecGate requires an explanatory note before approving."
- **Actions:**
  1. Show the required reviewer note prompt for `Approved` when `Conflict > 0`.
  2. Enter a note (e.g., *"Accepted for demo; blank-subject fix tracked in follow-up ticket."*) and click **Submit Human Sign-Off**.
  3. Click **View Verification Receipt** to flash the canonical SHA-256 contract and diff fingerprints (noting they are traceability aids).
  4. Scroll to **Jira Comments** and show the posted ADF traceability comment (`APPROVED`, reviewer, contract version, diff source, audit origin, verdict counts, and fingerprint summary).

---

## 2:40 – 3:00 | 11. Stale Approval Detection & Close

- **On Screen:** **2. Staged Diff** -> paste a modified diff -> scroll down to **Audit** & **Sign-Off**.
- **Actions:** Paste a newer diff and submit, immediately revealing the **`Audit report is stale`** and **`Human Sign-Off is stale`** warning banners and the disabled Sign-Off button (`STALE_AUDIT` protection).
- **Closing Line:**
  > "SpecGate doesn't just review what developers wrote. It verifies whether what they delivered matches what the team agreed to build."
