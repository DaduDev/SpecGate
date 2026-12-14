# SpecGate Functional Specification

## 1. Overview

**SpecGate** is a Jira Issue Panel app (`render: native` UI Kit) paired with a Rovo Agent (**SpecGate Auditor**) and Forge MCP tools (`rovo:mcp`). It closes the loop between product specifications scattered across Jira/Confluence/Teamwork Graph and actual code changes staged from a developer's workflow or IDE—providing deterministic, backend-verified evidence checks and auditable human sign-off directly on the Jira issue.

This document specifies **only observable behavior, data contracts, and Given/When/Then acceptance criteria**.

---

## 2. Core Data Contracts

### 2.1 Spec Contract (`SpecContract`)

Represents the editable verification checklist associated with a single Jira issue.

| Field | Type | Description |
| :--- | :--- | :--- |
| `issueKey` | `string` | Target Jira issue key (e.g., `PROJ-123`). |
| `version` | `number` | Monotonically increasing integer incremented on every persisted contract save. |
| `updatedAt` | `string` | ISO-8601 UTC timestamp of the last update. |
| `discoveryMode` | `'teamwork_graph' \| 'fallback_cql' \| 'explicit_only'` | Indicates which source discovery path contributed linked context during generation/refresh. |
| `sources` | `SpecSource[]` | Discovered or explicitly linked Jira/Confluence context items used to build the contract. |
| `items` | `SpecItem[]` | Ordered list of editable contract items. |

#### `SpecSource`

| Field | Type | Description |
| :--- | :--- | :--- |
| `sourceId` | `string` | Stable identifier (issue key, Confluence page ID, or graph node ARI/ID). |
| `sourceType` | `'jira_issue' \| 'confluence_explicit' \| 'confluence_teamwork_graph' \| 'confluence_cql' \| 'manual'` | Origin of the source document. |
| `title` | `string` | Human-readable title or summary. |
| `url` | `string \| null` | Canonical link if available. |

#### `SpecItem`

| Field | Type | Description |
| :--- | :--- | :--- |
| `id` | `string` | Unique stable item ID within the contract (e.g., `REQ-1`, `CON-1`, `EDGE-1`, `OOS-1`). |
| `category` | `'requirement' \| 'constraint' \| 'edge_case' \| 'out_of_scope'` | Classification of the specification item. |
| `title` | `string` | Short summary of the expectation or boundary. |
| `description` | `string` | Detailed verifiable criteria. |
| `sourceId` | `string` | ID of the `SpecSource` from which the item was derived (or `'manual'`). |
| `enabled` | `boolean` | Whether the item is active in the contract for auditing. |

---

### 2.2 Staged Diff (`StagedDiff`)

Represents the sanitized code diff currently staged against a Jira issue.

| Field | Type | Description |
| :--- | :--- | :--- |
| `issueKey` | `string` | Target Jira issue key. |
| `source` | `'manual_paste' \| 'sample_diff' \| 'mcp_ide'` | Entry source that staged this diff. |
| `stagedAt` | `string` | ISO-8601 UTC timestamp when staged. |
| `stagedBy` | `string \| null` | Atlassian account ID or IDE client label if available. |
| `diffText` | `string` | Sanitized unified diff text stored for audit and verification (max `184,320` UTF-8 bytes / 180 KiB). |
| `files` | `StagedFileSummary[]` | Parsed file paths present in `diffText`. |
| `originalBytes` | `number` | UTF-8 byte length of raw incoming diff before sanitization. |
| `storedBytes` | `number` | UTF-8 byte length of persisted `diffText` (<= `184,320`). |
| `truncated` | `boolean` | `true` if `diffText` was truncated to fit the 180 KiB cap. |
| `strippedFiles` | `string[]` | File paths removed due to lockfile, binary, or minified-hunk filtering. |

#### `StagedFileSummary`

| Field | Type | Description |
| :--- | :--- | :--- |
| `filePath` | `string` | Repository-relative normalized path (without `a/` or `b/` git diff prefixes). |
| `addedLineCount` | `number` | Count of added lines (`+`) in non-header hunks. |
| `removedLineCount` | `number` | Count of removed lines (`-`) in non-header hunks. |

---

### 2.3 Audit Submission & Verified Audit Result (`AuditReport`)

#### Raw Audit Input Payload (Serialized JSON `string` passed to Rovo `action` or MCP `submit-verification`)

```json
{
  "issueKey": "PROJ-123",
  "summary": "Optional high-level audit note",
  "verdicts": [
    {
      "itemId": "REQ-1",
      "verdict": "Satisfied | Drifted | Conflict",
      "filePath": "src/auth/token.js",
      "lineRange": "L14-L28",
      "snippet": "const expiresIn = 900;",
      "reason": "Explanation tying the staged change to the spec item."
    }
  ]
}
```

- All action/tool input parameters MUST be primitives (`string` for JSON payloads and `issueKey`).
- `verdict` proposed by an LLM MUST be one of `'Satisfied' | 'Drifted' | 'Conflict'`.

#### Persisted & Displayed `AuditReport`

| Field | Type | Description |
| :--- | :--- | :--- |
| `auditId` | `string` | Unique identifier for this audit run. |
| `issueKey` | `string` | Target Jira issue key. |
| `origin` | `'rovo' \| 'ide-self-audit'` | Verified execution origin tagged by backend handler. |
| `auditedAt` | `string` | ISO-8601 UTC timestamp of backend validation completion. |
| `contractVersion` | `number` | `SpecContract.version` at the time of audit. |
| `diffStagedAt` | `string` | `StagedDiff.stagedAt` at the time of audit. |
| `summary` | `string` | High-level audit summary. |
| `results` | `VerifiedVerdictItem[]` | Deterministic validation output covering every active `SpecItem.id`. |
| `counts` | `AuditCounts` | Summary counts across `Satisfied`, `Drifted`, `Conflict`, and `Unverified Evidence`. |

#### `VerifiedVerdictItem`

| Field | Type | Description |
| :--- | :--- | :--- |
| `itemId` | `string` | Active `SpecItem.id` from the contract. |
| `proposedVerdict` | `'Satisfied' \| 'Drifted' \| 'Conflict' \| 'Missing'` | Verdict originally submitted by the agent (or `'Missing'` if omitted). |
| `verdict` | `'Satisfied' \| 'Drifted' \| 'Conflict' \| 'Unverified Evidence'` | Final deterministic verdict after backend evidence validation. |
| `filePath` | `string` | Normalized cited file path (empty string if missing). |
| `lineRange` | `string` | Cited line range (e.g., `L14-L28`). |
| `snippet` | `string` | Cited code snippet. |
| `reason` | `string` | Agent rationale. |
| `evidenceValid` | `boolean` | `true` only if all deterministic evidence and coverage checks pass for this item. |
| `validationError` | `string \| null` | Specific deterministic reason if downgraded to `Unverified Evidence` (e.g., file not in diff, snippet not found in added/modified hunk, missing contract item). |

---

### 2.4 Human Sign-Off (`SignOffRecord`)

| Field | Type | Description |
| :--- | :--- | :--- |
| `issueKey` | `string` | Target Jira issue key. |
| `decision` | `'approved' \| 'changes_requested'` | Human reviewer's gate decision. |
| `note` | `string` | Optional reviewer rationale or release note. |
| `signedOffBy` | `string` | Atlassian account ID of the human reviewer. |
| `signedOffByDisplayName` | `string \| null` | Reviewer display name if resolved from Jira context. |
| `signedOffAt` | `string` | ISO-8601 UTC timestamp of sign-off. |
| `auditId` | `string` | `AuditReport.auditId` being signed off. |
| `contractVersion` | `number` | `SpecContract.version` evaluated. |
| `diffStagedAt` | `string` | `StagedDiff.stagedAt` evaluated. |
| `jiraCommentId` | `string \| null` | ID of the traceability comment posted on the Jira issue. |

---

### 2.5 Structured Schema Error (`SchemaErrorResponse`)

Returned by all Forge actions and MCP handlers on invalid primitive/JSON/schema input:

```json
{
  "ok": false,
  "error": {
    "code": "INVALID_JSON | SCHEMA_VALIDATION_ERROR | MISSING_PREREQUISITE",
    "message": "Human-readable description of the failure",
    "details": [
      { "path": "verdicts[0].verdict", "message": "Expected one of Satisfied, Drifted, Conflict" }
    ]
  }
}
```

---

## 3. Feature Specifications & Acceptance Criteria

### 3.1 Editable Spec Contract & Context Discovery

**Observable Behavior:**
- Opening the SpecGate panel on a Jira issue loads any existing persisted `SpecContract` for that `issueKey`.
- If no contract exists yet, or when the user triggers **Refresh / Build Spec Contract**:
  1. SpecGate extracts structured specification context from the Jira issue (summary, description, acceptance criteria fields if present).
  2. SpecGate reads explicitly linked Confluence pages from the Jira issue's remote/issue links.
  3. SpecGate queries **Teamwork Graph** for related-but-unlinked specifications (Confluence pages or linked context nodes related to the issue).
  4. If Teamwork Graph is unavailable, lacks permissions, or yields no additional spec nodes, SpecGate **automatically falls back** to explicit Confluence links combined with a **Confluence CQL** search derived from the Jira issue's key/keywords, recording `discoveryMode` accordingly (`teamwork_graph` vs `fallback_cql` vs `explicit_only`).
- The Jira Issue Panel displays the contract items grouped or labeled by category (`requirement`, `constraint`, `edge_case`, `out_of_scope`) and source provenance.
- Users can add new items, edit `title`/`description`/`category`, toggle `enabled`, or delete items, and persist changes via **Save Contract**, incrementing `SpecContract.version`.

**Acceptance Criteria:**

1. **Initial Contract Build with Teamwork Graph**
   - **Given** a Jira issue `PROJ-101` with no saved `SpecContract`, one explicitly linked Confluence page, and Teamwork Graph returning an unlinked related ADR Confluence page,
   - **When** the SpecGate panel initializes or refreshes the contract for `PROJ-101`,
   - **Then** both the Jira issue, the explicit Confluence page, and the Teamwork Graph-discovered Confluence page appear in `sources`, `discoveryMode` is `'teamwork_graph'`, and generated `SpecItem` entries use only categories from `requirement`, `constraint`, `edge_case`, `out_of_scope`.

2. **Automatic Fallback to Explicit Links + CQL**
   - **Given** a Jira issue `PROJ-102` where Teamwork Graph returns an error, permission denial, or empty related-node set,
   - **When** SpecGate builds or refreshes the `SpecContract`,
   - **Then** SpecGate does not fail the build; it automatically falls back to explicit Confluence links plus Confluence CQL search, sets `discoveryMode` to `'fallback_cql'` (or `'explicit_only'` if CQL returns no hits), and returns a valid `SpecContract`.

3. **Editing and Persisting the Spec Contract**
   - **Given** an existing `SpecContract` at `version: 1` for `PROJ-101`,
   - **When** a user adds an `edge_case` item, updates a `requirement` description, disables an `out_of_scope` item, and saves the contract,
   - **Then** the persisted `SpecContract` reflects all edits, `version` increments to `2`, `updatedAt` updates, and reopening the panel loads `version: 2`.

---

### 3.2 Unified Diff Staging

**Observable Behavior:**
- All diff inputs—regardless of channel—pass through **one unified staging pipeline**:
  1. **Manual Paste**: User pastes unified diff text in the Jira Issue Panel and submits.
  2. **One-Click Sample Diff**: User clicks **Load Sample Diff** in the Jira Issue Panel to stage a realistic built-in sample diff for testing.
  3. **External IDE Push**: An IDE agent calls the Forge MCP tool `stage-diff` with `issueKey` and raw unified diff text.
- Before storage, the unified pipeline:
  - Normalizes git diff headers (`a/` and `b/` prefixes) to extract `StagedFileSummary[]`.
  - Strips lockfiles, binary file diff sections, and minified/single-line bloat hunks, recording removed paths in `strippedFiles`.
  - Truncates the sanitized diff to at most **180 KiB** (`184,320` UTF-8 bytes), setting `truncated: true` if any content was trimmed.
  - Persists `StagedDiff` in `@forge/kvs` with `source` and `stagedAt` timestamp.
- In the Jira Issue Panel, the staged diff card displays `source`, `stagedAt`, file count, byte size (`storedBytes` / `originalBytes`), any `strippedFiles`, and a prominent **truncation warning notice** whenever `truncated === true`.

**Acceptance Criteria:**

4. **Manual Paste Staging**
   - **Given** a valid unified diff pasted by a user in the Jira Issue Panel for `PROJ-101`,
   - **When** the user submits the staged diff,
   - **Then** `StagedDiff` is persisted with `source: 'manual_paste'`, a valid ISO-8601 `stagedAt` timestamp, parsed `files`, and `truncated: false` (when under 180 KiB).

5. **One-Click Sample Diff Staging**
   - **Given** a Jira issue `PROJ-101` open in the SpecGate panel,
   - **When** the user clicks the **Load Sample Diff** action,
   - **Then** the built-in sample diff is processed by the same unified staging pipeline and persisted with `source: 'sample_diff'` and a fresh `stagedAt` timestamp, ready for immediate auditing.

6. **Lockfile & Binary Stripping**
   - **Given** an incoming unified diff containing changes to `src/app.js`, `package-lock.json`, `pnpm-lock.yaml`, and a binary image (`GIT binary patch`),
   - **When** the diff enters the unified staging pipeline from any source,
   - **Then** `src/app.js` remains in `diffText` and `files`, while `package-lock.json`, `pnpm-lock.yaml`, and the binary patch are absent from `diffText` and listed in `strippedFiles`.

7. **180 KiB Size Cap & UI Truncation Notice**
   - **Given** a sanitized unified diff whose UTF-8 byte size exceeds `184,320` bytes (180 KiB),
   - **When** staged via the unified pipeline,
   - **Then** `storedBytes` is `<= 184,320`, `truncated` is `true`, `originalBytes` preserves the pre-sanitization size, storage succeeds without breaching Forge KVS's 240 KiB limit, and the Jira Issue Panel renders a visible truncation notice.

---

### 3.3 Rovo Agent Audit (`SpecGate Auditor`)

**Observable Behavior:**
- The Jira Issue Panel provides an **Audit with SpecGate Auditor** button.
- Before rendering or invoking Rovo launch, the UI checks `rovo.isEnabled()`:
  - When `rovo.isEnabled()` is `true` and both an active `SpecContract` (at least one enabled item) and a `StagedDiff` exist, clicking the button calls `rovo.open()` targeted at the `SpecGate Auditor` agent with contextual prompt/references for the active `issueKey`.
  - When `rovo.isEnabled()` is `false`, the panel disables/replaces the launch control with an informative notice stating Rovo is not enabled on this site/user and directing the user to IDE MCP self-audit (`submit-verification`) as an alternative.
- `SpecGate Auditor` reads the issue's Spec Contract and Staged Diff via its Rovo actions, evaluates every enabled contract item, and submits its structured JSON report to the backend submission Rovo `action` as a primitive `string` payload.
- Each submitted verdict item contains `itemId`, `verdict` (`Satisfied`, `Drifted`, or `Conflict`), `filePath`, `lineRange`, `snippet`, and `reason`.
- Submitting via the Rovo `action` tags the resulting `AuditReport.origin` as `'rovo'`.

**Acceptance Criteria:**

8. **Rovo Availability Guard**
   - **Given** a Jira site or user context where `rovo.isEnabled()` returns `false`,
   - **When** the SpecGate Jira Issue Panel renders,
   - **Then** `rovo.open()` is never called, no unhandled error occurs, and the panel displays a clear notice that Rovo is unavailable while keeping Spec Contract editing, Diff Staging, and MCP audit display functional.

9. **Launching SpecGate Auditor**
   - **Given** `rovo.isEnabled()` returns `true` and `PROJ-101` has an active `SpecContract` and a `StagedDiff`,
   - **When** the user clicks **Audit with SpecGate Auditor**,
   - **Then** `rovo.open()` is invoked for `SpecGate Auditor` with context referencing `PROJ-101`.

10. **Primitive Action Input & Fence Stripping**
    - **Given** `SpecGate Auditor` invokes the backend submission `action` with a primitive `string` payload wrapped in ```` ```json ... ``` ```` markdown fences,
    - **When** the backend processes the action input,
    - **Then** the fences are stripped prior to `JSON.parse`, schema validation runs, and on valid structure the audit proceeds to deterministic evidence validation with `origin: 'rovo'`.

11. **Structured Schema Error on Malformed Action Input**
    - **Given** any Rovo `action` receives invalid JSON or a payload missing required fields (e.g., invalid `verdict` enum or missing `itemId`),
    - **When** the backend processes the action input,
    - **Then** it returns a `SchemaErrorResponse` (`ok: false` with error `code`, `message`, and `details`) without throwing an unhandled exception or overwriting prior valid audit data.

---

### 3.4 Deterministic Evidence Validation

**Observable Behavior:**
- Every audit submission (`rovo` or `ide-self-audit`) is deterministically validated in backend code against the currently persisted `SpecContract` (enabled items) and `StagedDiff`.
- For each enabled `SpecItem` in the active `SpecContract`:
  1. **Coverage check**: If the submission omitted `itemId`, the backend synthesizes a `VerifiedVerdictItem` with `proposedVerdict: 'Missing'`, `verdict: 'Unverified Evidence'`, `evidenceValid: false`, and a `validationError` stating the item was not covered.
  2. **File existence check**: The cited `filePath` (normalized without `a/` or `b/` prefixes) MUST exist in `StagedDiff.files`.
  3. **Snippet hunk check**: The cited `snippet`, after whitespace normalization (collapsing consecutive whitespace/newlines into single spaces and trimming), MUST exist as a substring of the whitespace-normalized added/modified (`+`) lines within a hunk of that `filePath` in `StagedDiff.diffText`.
  4. **Downgrade rule**: If the file existence check OR the snippet hunk check fails (including empty `filePath` or empty `snippet`), the item's final `verdict` MUST be downgraded to `'Unverified Evidence'`, `evidenceValid` set to `false`, and `validationError` populated while preserving `proposedVerdict`.
- The backend tags `AuditReport.origin` strictly by entry channel (`'rovo'` for Rovo action, `'ide-self-audit'` for MCP `submit-verification`), ignoring any client-supplied origin claim.

**Acceptance Criteria:**

12. **Valid Citation Passes Evidence Check**
    - **Given** a `StagedDiff` containing an added hunk in `src/auth/token.js` with `+  const ttlSeconds = 900;`, and an audit submission citing `filePath: "src/auth/token.js"` and `snippet: "const   ttlSeconds = 900;"` for `REQ-1`,
    - **When** deterministic evidence validation runs,
    - **Then** whitespace normalization matches the added hunk, `evidenceValid` is `true`, `validationError` is `null`, and the proposed verdict (`Satisfied`, `Drifted`, or `Conflict`) is preserved.

13. **Hallucinated File Path Downgraded to Unverified Evidence**
    - **Given** an audit submission claiming `verdict: "Satisfied"` for `REQ-1` with `filePath: "src/nonexistent.js"`, which is not in `StagedDiff.files`,
    - **When** deterministic evidence validation runs,
    - **Then** `proposedVerdict` remains `'Satisfied'`, `verdict` is downgraded to `'Unverified Evidence'`, `evidenceValid` is `false`, and `validationError` identifies that `src/nonexistent.js` is not in the staged diff.

14. **Hallucinated or Context-Only Snippet Downgraded to Unverified Evidence**
    - **Given** an audit submission citing an existing `filePath` in `StagedDiff`, where the cited `snippet` either does not appear in the file's diff or appears only in deleted (`-`) / unchanged context lines rather than added/modified (`+`) hunk lines,
    - **When** deterministic evidence validation runs,
    - **Then** `verdict` is downgraded to `'Unverified Evidence'`, `evidenceValid` is `false`, and `validationError` explains that the snippet was not found in an added/modified hunk.

15. **Incomplete Contract Coverage Surfaced as Unverified Evidence**
    - **Given** an active `SpecContract` with enabled items `REQ-1`, `CON-1`, and `EDGE-1`, and an audit submission that only includes verdicts for `REQ-1` and `CON-1`,
    - **When** deterministic evidence validation runs,
    - **Then** the resulting `AuditReport.results` contains all three items, with `EDGE-1` marked `proposedVerdict: 'Missing'`, `verdict: 'Unverified Evidence'`, `evidenceValid: false`, and `validationError` stating missing coverage.

16. **Origin Tagging Integrity**
    - **Given** an audit submitted via the Rovo `action` versus an audit submitted via the MCP `submit-verification` tool,
    - **When** each is validated and persisted,
    - **Then** the Rovo submission is tagged `origin: 'rovo'` and the MCP submission is tagged `origin: 'ide-self-audit'`, regardless of any field inside the JSON payload.

---

### 3.5 Human Sign-Off & Jira Traceability Write-Back

**Observable Behavior:**
- Once an `AuditReport` exists for the issue, a human reviewer in the Jira Issue Panel can submit a **Human Sign-Off** (`approved` or `changes_requested`) with an optional `note`.
- Submitting Sign-Off:
  1. Persists `SignOffRecord` in `@forge/kvs` linked to `issueKey`, `auditId`, `contractVersion`, and `diffStagedAt`.
  2. Posts a formatted traceability comment onto the Jira issue containing:
     - Sign-off decision (`APPROVED` or `CHANGES REQUESTED`), reviewer, and timestamp
     - Spec Contract version and source summary
     - Staged diff source, `stagedAt`, and truncation indicator
     - Audit origin (`rovo` vs `ide-self-audit`), audit timestamp, and verdict counts (`Satisfied`, `Drifted`, `Conflict`, `Unverified Evidence`)
     - Reviewer note (if provided)
  3. Stores the posted `jiraCommentId` on `SignOffRecord`.
- If the `SpecContract.version` or `StagedDiff.stagedAt` changes after an audit or sign-off, the panel displays a clear **stale audit / stale sign-off** indicator prompting re-verification.

**Acceptance Criteria:**

17. **Sign-Off Persistence & Jira Traceability Comment**
    - **Given** `PROJ-101` has a persisted `AuditReport`,
    - **When** a user selects `approved`, enters `"Verified against staged PR diff"`, and submits Human Sign-Off,
    - **Then** `SignOffRecord` is saved in `@forge/kvs`, a formatted traceability comment is created on `PROJ-101` containing the decision, audit origin, verdict counts, contract version, and diff source/timestamp, and `jiraCommentId` is recorded.

18. **Sign-Off Blocked Without an Audit**
    - **Given** `PROJ-101` has no persisted `AuditReport`,
    - **When** the panel renders or a user attempts to submit Human Sign-Off,
    - **Then** sign-off submission is disallowed with a clear message requiring an audit run first, and no Jira comment is posted.

19. **Stale State Detection**
    - **Given** `PROJ-101` has an `AuditReport` and `SignOffRecord` bound to `contractVersion: 1` and `diffStagedAt: T1`,
    - **When** a new diff is staged (`T2`) or the contract is saved (`version: 2`),
    - **Then** the Jira Issue Panel flags the existing audit and sign-off as stale relative to the current contract/diff.

---

### 3.6 Forge MCP Exposure (`rovo:mcp`)

**Observable Behavior:**
- SpecGate exposes three MCP tools under `rovo:mcp` in `manifest.yml` using primitive `string` inputs:
  1. **`get-spec-contract`**:
     - Input: `issueKey` (`string`).
     - Behavior: Returns the current persisted `SpecContract` for `issueKey` (or builds and persists it using the Jira/Confluence/Teamwork Graph discovery flow if none exists yet). Returns `SchemaErrorResponse` if `issueKey` is missing/invalid.
  2. **`stage-diff`**:
     - Input: `issueKey` (`string`), `diffText` (`string`).
     - Behavior: Runs `diffText` through the unified diff staging pipeline with `source: 'mcp_ide'`, persists `StagedDiff`, and returns summary metadata (`issueKey`, `source`, `stagedAt`, `files`, `originalBytes`, `storedBytes`, `truncated`, `strippedFiles`).
  3. **`submit-verification`**:
     - Input: `payload` (`string`, JSON matching the Audit Input Payload; markdown fences stripped before parsing).
     - Behavior: Validates payload schema, executes deterministic backend evidence validation against the active `SpecContract` and `StagedDiff`, tags `origin: 'ide-self-audit'`, persists `AuditReport`, and returns the verified `AuditReport` (or `SchemaErrorResponse` on invalid input or missing contract/diff).

**Acceptance Criteria:**

20. **MCP `get-spec-contract` Retrieval & On-Demand Build**
    - **Given** an authenticated IDE MCP client calls `get-spec-contract` with `issueKey: "PROJ-101"`,
    - **When** `PROJ-101` already has an edited `SpecContract` at `version: 2`,
    - **Then** the tool returns the `version: 2` `SpecContract` including all user edits and active items; if no contract existed yet, it builds, persists, and returns `version: 1`.

21. **MCP `stage-diff` Uses Unified Pipeline**
    - **Given** an IDE MCP client calls `stage-diff` for `PROJ-101` with a raw diff containing `src/index.js` and `package-lock.json`,
    - **When** `stage-diff` executes,
    - **Then** `package-lock.json` is stripped, the 180 KiB cap is enforced, `StagedDiff` is persisted with `source: 'mcp_ide'` and `stagedAt`, and the Jira Issue Panel reflects the newly staged IDE diff on refresh/load.

22. **MCP `submit-verification` Runs Deterministic Validation & Tags Origin**
    - **Given** `PROJ-101` has an active `SpecContract` and a `StagedDiff`, and an IDE MCP client calls `submit-verification` with a fenced JSON `payload` string containing one valid citation and one hallucinated `filePath`,
    - **When** `submit-verification` executes,
    - **Then** fences are stripped, the valid citation keeps its verdict, the hallucinated citation is downgraded to `Unverified Evidence`, `AuditReport.origin` is tagged `'ide-self-audit'`, and the report is persisted and visible in the Jira Issue Panel.

23. **MCP `submit-verification` Rejects Missing Prerequisites**
    - **Given** `PROJ-101` has no `StagedDiff` or no `SpecContract`,
    - **When** an IDE MCP client calls `submit-verification`,
    - **Then** the tool returns a `SchemaErrorResponse` with `code: 'MISSING_PREREQUISITE'` without persisting a partial audit.
