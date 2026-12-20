# SpecGate — 3-Minute Jury-Winning Demo Script

**Target Duration:** ~2:45 – 2:55  
**Audience:** Atlassian Codegeist 2026 Judges  
**Environment:** Record on `one-atlas-toub.atlassian.net` (Rovo + Confluence enabled).  
**One Unforgettable Takeaway:** *Ordinary AI reviewers hallucinate citations. SpecGate verifies every AI claim verbatim against the real diff, catches fake citations automatically, supports zero-egress Bitbucket Pipelines ingestion, and locks down Human Sign-Off inside Jira.*

---

## 0:00 – 0:20 | Hook — The Problem (Fast & Sharp)
- **On Screen:** Jira issue **`KAN-4`** with the **SpecGate** panel open; hover briefly on the **`Runs on Atlassian`** badge.
- **Narration:**
  > "AI coding tools ship fast — and drift from Jira and Confluence specs even faster. Worse, AI reviewers hallucinate file paths and claim things pass when they don't. **SpecGate** turns every Jira issue into a zero-trust, deterministic verification gate — **100% pure Atlassian Forge, zero external servers, zero egress.**"

---

## 0:20 – 0:45 | Step 1 — Deterministic Spec Contract (Jira + Confluence)
- **On Screen:** **1. Spec Contract** showing the extracted requirements, constraints, edge cases, and out-of-scope items from Jira + Confluence.
- **Narration:**
  > "With zero LLM calls, SpecGate parses Jira descriptions, Confluence PRDs, and ADRs into a versioned **Spec Contract** — supporting explicit links, Teamwork Graph, CQL fallback, and graceful Jira-only mode."
- **Actions:** Point to the category lozenges (`Requirement`, `Constraint`, `Edge Case`, `Out of Scope`) and the version badge (`v1` / `v2`).

---

## 0:45 – 1:10 | Step 2 — Unified Diff Ingestion (Including Bitbucket Pipelines)
- **On Screen:** **2. Staged Diff** showing `package-lock.json` stripped + parsed file summary (`+added / -removed`), and scroll briefly past **Repository Activity (Bitbucket Pipelines)**.
- **Narration:**
  > "Diffs flow through one unified pipeline — via manual paste, external IDEs over **Forge MCP**, or automatically from **Bitbucket Cloud Pipelines** on `feature/*` branches using HMAC-SHA256 signing into a **static Forge Web Trigger** and **encrypted KVS Secret Store** — keeping `Runs on Atlassian` eligibility intact."
- **Actions:** Highlight `Stripped lockfiles/binaries/bloat: package-lock.json` and the `bitbucket_pipeline` badge (or `Manual Paste`).

---

## 1:10 – 1:55 | Step 3 — THE HERO MOMENT: Catching a Real AI Hallucination Live
- **On Screen:** **3. Deterministic Audit & Coverage Matrix** on **`KAN-4`** after running **SpecGate Auditor** (Rovo).
- **Actions & Narration (pause 2 seconds on each badge so judges read it!):**
  1. Show the **Overview Banner** (*not* green!) — `Complete (15/15)`, `Conflicts Found`, `1 Citation(s) Downgraded`, `Require Human Confirm`.
     > "Every Rovo verdict runs through **one deterministic backend validator**. Notice SpecGate never flashes green while conflicts, drift, or unverified claims exist."
  2. Expand **`CON-5` (`Unverified Evidence — Citation Downgraded`)**:
     > "Watch this: **Rovo claimed `CON-5` was `Satisfied`**. SpecGate checked the quoted snippet verbatim against added diff lines, saw it didn't hold up, and **automatically downgraded it to `Unverified Evidence`**."
  3. Expand **`CON-6` (`Conflict — Citation Verified`)**:
     > "Meanwhile, `CON-6` caught a real **`Conflict`** — logging a raw password — backed by the exact verbatim line and a **backend-computed line number**. We never trust line numbers guessed by the AI."
  4. Flash one **`Drifted (absence, human to confirm)`** item and **`OOS-1` (`Satisfied — no changes detected, human to confirm`)**:
     > "And absence is honestly flagged for human confirmation — never silently passed."

---

## 1:55 – 2:30 | Step 4 — Auditable Human Sign-Off, SHA-256 Receipt & Jira Comment
- **On Screen:** **4. Human Sign-Off & Jira Traceability** → **Jira Comments**.
- **Actions & Narration:**
  1. Try clicking **Approved** with no note (showing the required note gate when `Conflict > 0`).
  2. Enter a crisp review note (e.g., *"Blocked pending password logging fix; tracked in follow-up."*), submit **Changes Requested** or **Approved**, and click **View Verification Receipt**.
     > "Reviewer identity comes strictly from Forge's invocation context. Approving unresolved conflicts requires a documented rationale, and SpecGate stamps a SHA-256 verification receipt fingerprinting the exact contract, diff, and audit."
  3. Scroll to **Jira Comments** and show the posted structured ADF traceability comment.

---

## 2:30 – 2:55 | Step 5 — Stale Protection & Judge Close
- **On Screen:** Paste a slightly changed diff in **2. Staged Diff** → click **Stage Diff** → scroll down to the **`Audit report is stale`** and **`Human Sign-Off is stale`** banners.
- **Narration:**
  > "Change one line of code — or edit the spec — and prior audits and approvals **immediately go stale**. Sign-Off locks until re-audited. Judges can try this in 60 seconds on any Jira site with **Load Demo Scenario** — no setup needed. **SpecGate doesn't just review what developers wrote. It verifies whether what they delivered matches what the team agreed to build.**"
