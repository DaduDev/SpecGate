# SpecGate

**SpecGate** is a **100% Pure Forge (`Runs on Atlassian`)** Jira Issue Panel (`jira:issuePanel`, `render: native`), Rovo Agent (**SpecGate Auditor**), Forge MCP server (`rovo:mcp`), and HMAC-authenticated Bitbucket Cloud Pipelines static web trigger that turns any Jira issue into a deterministic specification-to-code verification gate.

> **SpecGate doesn't just review what developers wrote. It verifies whether what they delivered matches what the team agreed to build.**

```mermaid
flowchart LR
    subgraph Sources["Spec Sources (Zero LLM)"]
        J["Jira Issue (ADF)"]
        C["Confluence PRD / ADR (XHTML)"]
        TWG["Teamwork Graph + CQL Fallback"]
    end

    subgraph Inputs["Diff Inputs (Unified Pipeline)"]
        M["Manual Paste / Demo Scenario"]
        MCP["IDE via Forge MCP (stage-diff)"]
        BB["Bitbucket Pipelines (HMAC-SHA256)"]
    end

    subgraph Forge["100% Runs on Atlassian (Zero Egress)"]
        SC["Versioned Spec Contract"]
        WT["Static Web Trigger (v2) + KVS Secret Store"]
        DS["Sanitized Staged Diff (180 KiB cap)"]
        RV["Rovo Agent / IDE MCP Verdicts"]
        EV["Deterministic Evidence Validator"]
        SO["Human Sign-Off + SHA-256 Receipt"]
    end

    J & C & TWG --> SC
    BB --> WT --> DS
    M & MCP --> DS
    SC & DS --> RV --> EV --> SO --> J
```

---

## Live Proof: Catching a Real AI Hallucination

In a live end-to-end Rovo audit (`origin: rovo`, **15/15 items** extracted from Jira + Confluence on `KAN-4`), SpecGate didn't just summarize the diff:
- **`CON-5`** (*"Use Node built-in `node:crypto` primitives only"*): **Rovo proposed `Satisfied`** → SpecGate's deterministic backend validator checked the citation verbatim against added (`+`) diff lines and **automatically downgraded it to `Unverified Evidence (Citation Downgraded)`**.
- **`CON-6`** (*"Never log raw bearer tokens, refresh secrets, or private signing keys"*): Caught a sneaky `console.log` leaking `password` with **`Conflict (Citation Verified)`** and a backend-computed line number.
- **12 missing requirements** were flagged **`Drifted (absence, human to confirm)`** and **`OOS-1`** was marked **`Satisfied (no changes detected, human to confirm)`** — **zero false greens**.

---

## The Problem & Why SpecGate Is Different

Ordinary AI code review looks at a diff in isolation and asks: *"Does this code look clean?"* It rarely knows what the team agreed to build across Jira tickets, Confluence PRDs, and Architecture Decision Records (ADRs)—and LLMs routinely hallucinate file paths, misquote line numbers, or silently skip requirements.

SpecGate solves this differently:

| Ordinary AI Code Review | SpecGate |
| :--- | :--- |
| Reviews code style and generic bugs in isolation | Audits staged code directly against a **versioned Spec Contract** bound to the Jira issue |
| Trusts the LLM's citations and line numbers | **Never trusts AI citations**—validates every snippet deterministically against added (`+`) diff lines on the backend and computes exact line numbers |
| Silent gaps when files or requirements are skipped | Automatically surfaces missing verdicts and truncated/omitted files as **Unverified Evidence** (never falsely marked `Drifted` or green) |
| Ephemeral chat feedback disconnected from Jira | Persists **Human Sign-Off** (derived from Forge `context.accountId`), posts a **Jira REST v3 ADF traceability comment**, and flags **stale audits/approvals** whenever the contract or diff changes |

---

## How SpecGate Works

### 1. Versioned Spec Contract (Deterministic Extraction)
- Extracts `requirement`, `constraint`, `edge_case`, and `out_of_scope` items from Jira issues and linked Confluence PRDs/ADRs using **100% deterministic** ADF/XHTML heading, label, and inline-override parsing (**zero LLM calls**).
- Context discovery order:
  1. Jira issue text + explicit Confluence remote links (`P0`).
  2. **Teamwork Graph** as a single-attempt, non-blocking enrichment probe (`P2`). Note: curated Jira hierarchy queries do not independently discover arbitrary unlinked Confluence pages, so SpecGate automatically relies on explicit links and CQL fallback.
  3. **Confluence CQL search fallback** (`P1`).
- Enforces a **15-active-item cap** (overflow items retained as `enabled: false`), defaults ADR `Consequences` to disabled, increments `version` on every save, and uses monotonic `nextSeq` so deleted item IDs are never reused.
- Persists `discoveryDiagnostics` on the contract so **Jira-only installations** retain a clear non-blocking warning banner across panel reloads—without falsely warning when Confluence is connected and simply has no matching pages.

### 2. Unified Diff Staging & Hygiene
- Accepts diffs from **Manual Paste**, **Load Demo Scenario**, external IDE via **Forge MCP (`stage-diff`)**, or **Bitbucket Cloud Pipelines** (Stage 1: signed `feature/*` diffs sent to SpecGate's static Forge Web Trigger, `source: 'bitbucket_pipeline'`; native Forge `avi:bitbucket:push:repository` triggers are not active on this app ID). See [docs/bitbucket-pipelines-setup.md](./docs/bitbucket-pipelines-setup.md).
- Strips lockfiles (`package-lock.json`, `yarn.lock`, `pnpm-lock.yaml`, `Cargo.lock`, `go.sum`, etc.), binary patches, and minified/single-line bloat.
- Enforces a **180 KiB** (`184,320` UTF-8 bytes) Forge KVS storage cap with a **200 KiB** pre-write guard under Forge's 240 KiB per-value limit.
- Exposes a single-shot **~15 KiB** agent-facing diff view (`get-staged-diff`) with explicit `truncated` and `omittedFiles` reporting. **Large diffs can have omitted files**; requirements depending on omitted files are surfaced as `Unverified Evidence`, never `Drifted`.

### 3. Deterministic Evidence Verification (Why AI Citations Are Not Trusted)
Every verdict—whether from **SpecGate Auditor** (`rovo:agent`, `origin: 'rovo'`), an external IDE via **Forge MCP** (`rovo:mcp`, `origin: 'ide-self-audit'`), or **Load Demo Scenario** (`origin: 'sample'`)—routes through **one shared backend validator** (`specgate-forge/src/core/evidenceValidator.mjs`):
- Rejects trivial snippets (`< 12` chars or `< 6` alphanumeric chars).
- Matches **case-sensitive** substrings exclusively against **added (`+`) lines** in the staged diff (after stripping leading `+`/`-` markers and normalizing whitespace).
- Ignores any agent-supplied `lineRange` and deterministically computes exact new-file hunk line numbers (`L42`, `L42-L44`).
- Downgrades invalid or hallucinated citations to **`Unverified Evidence`**.
- Preserves absence-based `Drifted` (`Drifted (absence, human to confirm)`) and no-change `out_of_scope` `Satisfied` (`Satisfied (no changes detected, human to confirm)`) for explicit human confirmation.
- **Important trust boundary:** A matching code snippet proves **citation integrity only**—it does **not** prove semantic correctness or successful test execution.

### 4. Requirement Coverage Matrix & Evidence Inspector
The Jira Issue Panel presents:
- **Audit Overview:** Total enabled requirements, Satisfied, Drifted, Conflicts, Unverified Evidence, completion progress bar, contract version, audit run ID, diff source/timestamp, and audit origin. Never displays an all-green success state when unresolved conflicts, drift, unverified findings, missing items, stale state, or required human confirmations exist.
- **Grouped Requirement Matrix:** Requirements, Constraints, Edge Cases, and Out of Scope, with quick triage filters (`All`, `Needs Attention`, `Verified Satisfied`) and Expand All / Collapse All.
- **Expandable Evidence Inspector:** Clearly separates:
  1. **AI Interpretation** (proposed verdict + reasoning),
  2. **Deterministic Citation Validation** (validation badge, file path, backend-computed line range, code snippet, and downgrade error),
  3. **Human Confirmation** (explicit confirmation rules + semantic/test disclaimer).

### 5. Human Sign-Off, Verification Receipt & Stale Approval Detection
- Reviewer identity (`signedOffBy`) is derived strictly from the **Forge invocation context (`context.accountId`)**, never from client input. Display name is resolved via Jira `/rest/api/3/myself`.
- **Stale Approval Protection:** If `SpecContract.version` or `StagedDiff.stagedAt` changes after an audit or sign-off, SpecGate flags both as **stale** and rejects sign-off attempts against stale audits with `STALE_AUDIT`.
- **Explanatory Note Rule (`AC28`):** Approving (`approved`) an audit with unresolved `Conflict` or `Unverified Evidence` findings requires a non-empty explanatory reviewer note (enforced on both UI and backend).
- Posts a structured **Jira REST v3 ADF traceability comment** and stores `jiraCommentId`.
- Generates a compact **Verification Receipt** (`contractSha256`, `diffSha256`, `validatorVersion`, `auditOrigin`, `auditedAt`, `counts`, `signOff`). These SHA-256 fingerprints are deterministic traceability aids comparing snapshots—**not** an immutable or tamper-proof ledger.

---

## Judge Quickstart (Demo Scenario — Any Jira Issue)

SpecGate works out-of-the-box on **any** Jira issue—even without Confluence provisioned or Rovo enabled:

1. Open any Jira issue and expand the **SpecGate** panel.
2. Click **Load Demo Scenario**.
   - Stages a matched 5-item `SpecContract` (`REQ-1`, `REQ-2`, `CON-1`, `EDGE-1`, `OOS-1`), runs a sample diff containing `package-lock.json` through the unified pipeline (`source: 'demo_scenario'`), and validates verdicts through the shared deterministic validator (`origin: 'sample'`).
   - Observe `Satisfied` citations with backend-computed line ranges, `Drifted (absence, human to confirm)`, `Conflict`, and `Satisfied (no changes detected, human to confirm)`.
3. Click **Inspect Evidence** on any item to view the 3-layer Evidence Inspector, or toggle **Needs Attention** to triage findings.
4. In **4. Human Sign-Off & Jira Traceability**, notice that approving with `EDGE-1` (`Conflict`) requires an explanatory note (`AC28`). Add a note and click **Submit Human Sign-Off**.
5. Check **Jira Comments** to inspect the posted ADF traceability comment, and click **View Verification Receipt** to see the canonical SHA-256 snapshot fingerprints.
6. Test **Stale Detection**: paste a new diff in **2. Staged Diff** or edit and save the **Spec Contract**—both the Audit Report and Sign-Off immediately display stale warnings and new sign-off is blocked until re-audited.

---

## Architecture & Pure Forge Compliance

SpecGate is **100% Forge-native (`Runs on Atlassian` eligible)**:
- Zero external backend servers, zero third-party databases, zero external proxies, and zero outbound Forge-app egress (Bitbucket Cloud Pipelines is an Atlassian-managed inbound CI producer targeting a `static` Forge Web Trigger).
- Zero `permissions.external.fetch` egress permissions.
- Zero `@forge/llm` or external LLM API calls.
- Persistence via `@forge/kvs` using direct consistent keys (`kvs.get` / `kvs.set` / `kvs.batchGet`) and independent per-item verdict keys (`audit:<issueKey>:<runId>:<itemId>`).

```text
├── README.md
├── docs/
│   ├── bitbucket-pipelines-setup.md # Stage 1 Bitbucket Pipelines -> static web trigger setup
│   ├── demo-script.md               # 3-minute hackathon demo narrative
│   ├── devpost-submission.md        # Judge-focused Devpost description draft
│   └── fresh-site-qa-checklist.md   # Manual Phase 5.2 clean-site QA runbook
├── specs/
│   ├── constitution.md              # Immutable architectural & security rules
│   ├── spec.md                      # Data contracts & acceptance criteria (AC1-AC28)
│   ├── plan.md                      # Verified platform facts, KVS schema & test matrix
│   └── tasks.md                     # Phased execution log
├── scripts/
│   └── specgate-bitbucket-pipeline.py # Zero-dep Python HMAC-SHA256 pipeline producer
├── specgate-forge/
│   ├── manifest.yml                 # Frozen scopes, panel, Rovo agent, MCP, actions & static webtrigger
│   └── src/
│       ├── index.js                 # Forge entrypoint (panel-resolver, 5 actions & bb-pipeline-ingest)
│       ├── core/                    # Pure ESM domain logic (zero @forge/* imports)
│       │   ├── auditOverview.mjs
│       │   ├── bitbucketPipeline.mjs
│       │   ├── bitbucketPush.mjs
│       │   ├── contractParser.mjs
│       │   ├── demoScenario.mjs
│       │   ├── diffParser.mjs
│       │   ├── evidenceValidator.mjs
│       │   ├── kvsGuard.mjs
│       │   ├── payloadParser.mjs
│       │   ├── traceabilityFormatter.mjs
│       │   ├── verificationReceipt.mjs
│       │   ├── __fixtures__/        # Captured Jira ADF & Confluence XHTML fixtures
│       │   └── __tests__/           # node --test unit suites (60/60 passing)
│       ├── forge/                   # Thin Forge runtime adapters
│       │   ├── clients/             # jiraClient.js, confluenceClient.js, twgClient.js, bitbucketClient.js
│       │   ├── handlers/            # resolvers.js, rovoActions.js, bitbucketPipelineWebTrigger.js
│       │   ├── services/            # auditService.js, bitbucketPipelineIngestService.js, bitbucketPushService.js
│       │   ├── storage/             # kvsStore.js (KVS + encrypted Secret Store)
│       │   └── __tests__/           # Service concurrency, security & V6 ingestion tests
│       └── frontend/                # UI Kit (render: native) Jira Issue Panel
│           ├── index.jsx            # Root panel, 5s/3m polling & manual Refresh
│           └── components/          # Contract, Diff, RepositoryActivity, Audit & SignOff sections
```

---

## Installation & Integration Setup

### Jira-Only vs. Optional Confluence Installation
- `manifest.yml` declares `app.compatibility`: `jira.required: true`, `confluence.required: false`.
- **Jira-only sites (no Confluence provisioned):** Select **Jira only** during installation. Selecting Confluence on a site without Confluence provisioned fails Atlassian's installer. At runtime, SpecGate catches HTTP `401`/`403`/`404` Confluence errors, persists `discoveryDiagnostics`, and displays a non-blocking banner that persists across reloads while keeping contract editing, diff staging, auditing, and sign-off fully functional.
- **Jira + Confluence sites:** Install on **Jira** and connect **Confluence** to unlock explicit remote-link extraction, non-blocking Teamwork Graph enrichment, and CQL fallback search.

### Rovo Agent (`SpecGate Auditor`)
- **Rovo availability depends on tenant configuration.**
- When `rovo.isEnabled()` is `true` and both a contract and staged diff exist, clicking **Audit with SpecGate Auditor** calls `startAuditRun` first to allocate a fresh `runId`, starts bounded 5s/3m polling, and opens `SpecGate Auditor`.
- The agent retrieves the compact diff (`get-staged-diff`), evaluates all enabled requirements in batches of 3–5 items, cites verbatim added lines without guessing `lineRange`, marks omitted-file requirements as `Unverified Evidence`, and handles `retryHint` responses.
- A permanent **"Rovo not responding?"** callout points reviewers to **Load Demo Scenario** or **IDE MCP (`submit-verification`)**.

### External IDE via Forge MCP (`rovo:mcp`)
- **External MCP exposure is disabled by default** on every site installation; it is NOT automatically enabled after install.
- Site/org administrators must enable it in:
  **Atlassian Administration -> Apps -> Sites -> `<your-site>` -> Connected apps -> SpecGate -> `TOOLS` -> `Expose tools to MCP-compatible apps` -> `Enable tools`**
- External MCP callers may need to complete **OAuth 2.1 consent** before user-scoped Jira/Confluence API calls succeed.
- **Exposed MCP Tools** (all primitive `string` inputs, fenced JSON stripped before parsing):
  - `get-spec-contract(issueKey)` — retrieves or builds the active `SpecContract`.
  - `stage-diff(issueKey, diffText)` — runs the unified sanitization and 180 KiB cap pipeline (`source: 'mcp_ide'`).
  - `submit-verification(payload)` — validates verdicts through the shared deterministic validator and tags `origin: 'ide-self-audit'`.

---

## Frozen Production Scopes (`specgate-forge/manifest.yml`)

- `storage:app` (`@forge/kvs`)
- `read:jira-work`, `write:jira-work`, `read:jira-user`
- `read:page:confluence`, `search:confluence`
- `read:graph:issue:jira`, `read:graph:page:confluence`
- Zero external egress (`permissions.external.fetch` omitted; `Runs on Atlassian` eligible).

---

## Verification Commands

```powershell
Set-Location specgate-forge
npm test    # 60/60 passing (core, service, concurrency & V6 pipeline suites)
npm run lint
forge lint
```

Governing specifications: [specs/constitution.md](specs/constitution.md), [specs/spec.md](specs/spec.md), [specs/plan.md](specs/plan.md), and [specs/tasks.md](specs/tasks.md).
