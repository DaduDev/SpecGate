# Phase 5.2 — Fresh-Site QA Checklist (Manual Live Verification)

Use this checklist on a **clean Jira Cloud evaluation site** via the Developer Console **Sharing / Distribution** install link. Record results honestly (`PASSED`, `FAILED`, or `BLOCKED`).

## Pre-Checks
- [ ] Latest changes deployed to `production` **only when explicitly authorized** (note: production scopes remain frozen; do NOT add new scopes).
- [ ] Fresh Jira Cloud test site ready (ideally one Jira-only site and one Jira+Confluence site).

## Core Panel Flow (Required on Clean Jira Cloud Site)
- [ ] **Install app** via Developer Console sharing link.
  - On a **Jira-only site (no Confluence provisioned)**: select **Jira only** during installation.
- [ ] Open any Jira issue and verify **SpecGate** panel renders cleanly with no console/UI Kit errors.
- [ ] On a Jira-only site: verify the non-blocking **Confluence context unavailable (Jira-only mode)** banner appears, and **remains visible after a full page reload**.
- [ ] Click **Load Demo Scenario**:
  - [ ] Section 1 shows 5-item Demo Spec (`REQ-1`, `REQ-2`, `CON-1`, `EDGE-1`, `OOS-1`).
  - [ ] Section 2 shows staged diff with `package-lock.json` stripped.
  - [ ] Section 3 shows **Audit Overview** in **warning/error** state (NOT green), Coverage Progress bar (`5/5`), grouped categories (`Requirements`, `Constraints`, `Edge Cases`, `Out of Scope`).
- [ ] Click **Inspect Evidence** on `REQ-1`, `CON-1`, `EDGE-1`, and `OOS-1`:
  - [ ] Verify 3-layer separation: **1. AI Interpretation**, **2. Deterministic Citation Validation**, **3. Human Confirmation**.
  - [ ] Verify `REQ-1` and `EDGE-1` show backend-computed line numbers and snippet code blocks.
  - [ ] Verify `CON-1` shows `Drifted (absence, human to confirm)` and `OOS-1` shows `Satisfied (no changes detected, human to confirm)`.
- [ ] **Manual Diff Paste**: paste a custom unified diff in **2. Staged Diff** and submit; verify `Audit report is stale` banner appears immediately and Sign-Off is blocked (`Audit is stale`).
- [ ] **Human Sign-Off & Jira Traceability Comment**:
  - [ ] Re-click **Load Demo Scenario** to get a fresh audit.
  - [ ] Try clicking **Submit Human Sign-Off** with `Approved` and an empty note -> verify AC28 blocks submission requiring an explanatory note.
  - [ ] Enter a note and submit -> verify **Jira Comments** displays the new REST v3 ADF traceability comment with decision, reviewer name, origin, contract version, diff source/timestamp, verdict counts, and fingerprint summary.
  - [ ] Click **View Verification Receipt** and verify canonical SHA-256 fingerprints render cleanly.
- [ ] **Stale Sign-Off Detection**: edit and save the Spec Contract (`v2`) or paste a new diff -> verify both **Audit report is stale** and **Human Sign-Off is stale** banners appear.

## Optional Live Integrations (Site-Dependent)
- [ ] **Rovo Agent (`SpecGate Auditor`)** *(when Rovo is active on tenant)*: click **Audit with SpecGate Auditor**, confirm fresh `runId` is allocated, batches submit, and `origin: 'rovo'` appears.
- [ ] **External IDE MCP (`rovo:mcp`)**:
  - [ ] Enable under **Atlassian Administration -> Apps -> Sites -> `<site>` -> Connected apps -> SpecGate -> TOOLS -> Expose tools to MCP-compatible apps -> Enable tools**.
  - [ ] Complete OAuth 2.1 consent if prompted.
  - [ ] Test `get-spec-contract`, `stage-diff`, and `submit-verification` (`origin: 'ide-self-audit'`).
