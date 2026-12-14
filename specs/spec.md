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
| `storedBytes` | `number` | UTF-8 byte length of persisted `diffText` (`<= 184,320`). |
| `truncated` | `boolean` | `true` if `diffText` was truncated to fit the 180 KiB cap. |
| `strippedFiles` | `string[]` | File paths removed due to lockfile, binary, or minified-hunk filtering. |

#### `StagedFileSummary`

| Field | Type | Description |
| :--- | :--- | :--- |
| `filePath` | `string` | Repository-relative normalized path (without `a/` or `b/` git diff prefixes). |
| `addedLineCount` | `number` | Count of added lines (`+`) in non-header hunks. |
| `removedLineCount` | `number` | Count of removed lines (`-`) in non-header hunks. |

#### Agent-Facing Diff Responses (`get-diff-summary` & `get-diff-file`)

- **`get-diff-summary` response**: returns `issueKey`, `source`, `stagedAt`, `truncated`, `strippedFiles`, and `files` (`StagedFileSummary[]`) without returning raw hunks.
- **`get-diff-file` response**: returns `issueKey`, `filePath`, `diffText` (sanitized hunks for that single file only, capped at **`16,384` UTF-8 bytes / 16 KiB**), `originalFileBytes`, `returnedFileBytes`, and `fileTruncated` (`boolean`).

---

### 2.3 Audit Submission & Verified Audit Result (`AuditReport`)

#### Raw Audit Batch Input Payload (Serialized JSON `string` passed to `submit-audit` or `submit-verification`)

```json
{
  "issueKey": "PROJ-123",
  "summary": "Optional concise batch/audit note",
  "verdicts": [
    {
      "itemId": "REQ-1",
      "verdict": "Satisfied | Drifted | Conflict",
      "filePath": "src/auth/token.js",
      "snippet": "const expiresIn = 900;",
      "reason": "Sets 15m token TTL matching requirement."
    }
  ]
}
```

- All action/tool input parameters MUST be primitives (`string` for JSON payloads, `issueKey`, and `filePath`).
- `verdict` proposed by an LLM MUST be one of `'Satisfied' | 'Drifted' | 'Conflict'`.
- `filePath` and `snippet` are optional when `verdict` is `'Drifted'` or when `item.category === 'out_of_scope'` and `verdict === 'Satisfied'`.
- If a client/agent includes `lineRange`, the backend MUST ignore it; `lineRange` is computed deterministically by the backend from the matched diff hunk.
- Submissions are incremental (recommended **3–5 items** per call) and merge by `itemId` into the audit keyed by `(issueKey, contractVersion, diffStagedAt, origin)`.

#### Persisted & Displayed `AuditReport`

| Field | Type | Description |
| :--- | :--- | :--- |
| `auditId` | `string` | Unique identifier for this audit run. |
| `issueKey` | `string` | Target Jira issue key. |
| `origin` | `'rovo' \| 'ide-self-audit' \| 'sample'` | Verified execution origin tagged strictly by backend entrypoint. |
| `auditedAt` | `string` | ISO-8601 UTC timestamp of latest merged validation completion. |
| `contractVersion` | `number` | `SpecContract.version` at the time of audit. |
| `diffStagedAt` | `string` | `StagedDiff.stagedAt` at the time of audit. |
| `summary` | `string` | High-level audit summary. |
| `submittedItemIds` | `string[]` | Active item IDs submitted across batches in this run so far. |
| `remainingItemIds` | `string[]` | Active item IDs not yet submitted (automatically surfaced as `Unverified Evidence` in `results`). |
| `results` | `VerifiedVerdictItem[]` | Deterministic validation output covering every active `SpecItem.id`. |
| `counts` | `AuditCounts` | Summary counts across `Satisfied`, `Drifted`, `Conflict`, and `Unverified Evidence`. |

#### `VerifiedVerdictItem`

| Field | Type | Description |
| :--- | :--- | :--- |
| `itemId` | `string` | Active `SpecItem.id` from the contract. |
| `category` | `'requirement' \| 'constraint' \| 'edge_case' \| 'out_of_scope'` | Category of the contract item at validation time. |
| `proposedVerdict` | `'Satisfied' \| 'Drifted' \| 'Conflict' \| 'Missing'` | Verdict originally submitted by the agent (or `'Missing'` if not yet submitted). |
| `verdict` | `'Satisfied' \| 'Drifted' \| 'Conflict' \| 'Unverified Evidence'` | Final deterministic verdict after backend evidence validation. |
| `displayStatus` | `string` | UI/comment label (e.g., `'Satisfied'`, `'Drifted (absence, human to confirm)'`, `'Drifted'`, `'Conflict'`, `'Unverified Evidence'`). |
| `confirmationRequired` | `boolean` | `true` for absence-based `Drifted` findings requiring human confirmation. |
| `filePath` | `string` | Normalized cited file path (empty string if omitted/missing). |
| `lineRange` | `string \| null` | Backend-computed new-file hunk line range (e.g., `'L42'` or `'L42-L44'`), or `null` when no added-line snippet was matched. |
| `snippet` | `string` | Normalized/stripped cited code snippet (empty string if omitted). |
| `reason` | `string` | Concise agent rationale. |
| `evidenceValid` | `boolean` | `true` if all evidence checks required for `(category, proposedVerdict)` pass. |
| `validationError` | `string \| null` | Specific deterministic reason if downgraded to `Unverified Evidence`. |

---

### 2.4 Human Sign-Off (`SignOffRecord`)

| Field | Type | Description |
| :--- | :--- | :--- |
| `issueKey` | `string` | Target Jira issue key. |
| `decision` | `'approved' \| 'changes_requested'` | Human reviewer's gate decision. |
| `note` | `string` | Optional reviewer rationale or release note. |
| `signedOffBy` | `string` | Atlassian account ID derived strictly from Forge invocation context (`context.accountId`), never client input. |
| `signedOffByDisplayName` | `string \| null` | Reviewer display name if resolved from Jira context. |
| `signedOffAt` | `string` | ISO-8601 UTC timestamp of sign-off. |
| `auditId` | `string` | `AuditReport.auditId` being signed off. |
| `auditOrigin` | `'rovo' \| 'ide-self-audit' \| 'sample'` | Origin of the audited report. |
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
    "retryHint": "Actionable retry guidance (e.g., submit 3-5 items per call with reasons <= 160 chars and single-line snippets <= 120 chars; remaining items: [EDGE-1, OOS-1])",
    "details": [
      { "path": "verdicts[0].verdict", "message": "Expected one of Satisfied, Drifted, Conflict" }
    ]
  }
}
```

---

## 3. Feature Specifications & Acceptance Criteria

### 3.1 Editable Spec Contract, Context Discovery & Deterministic Extraction

**Observable Behavior:**
- Opening the SpecGate panel on a Jira issue loads any existing persisted `SpecContract` for that `issueKey`.
- If no contract exists yet, or when the user triggers **Refresh / Build Spec Contract**:
  1. SpecGate reads structured text from the Jira issue (summary, description, acceptance criteria fields if present).
  2. SpecGate reads explicitly linked Confluence pages from the Jira issue's remote/issue links.
  3. SpecGate queries **Teamwork Graph** for related-but-unlinked specifications (Confluence pages or linked context nodes related to the issue).
  4. If Teamwork Graph is unavailable, lacks permissions, or yields no additional spec nodes, SpecGate **automatically falls back** to explicit Confluence links combined with a **Confluence CQL** search derived from the Jira issue's key/keywords, recording `discoveryMode` accordingly (`teamwork_graph` vs `fallback_cql` vs `explicit_only`).
  5. SpecGate runs **100% deterministic extraction** (no LLM calls) across the collected sources to produce `SpecItem[]`.
- The Jira Issue Panel displays the contract items grouped or labeled by category (`requirement`, `constraint`, `edge_case`, `out_of_scope`) and source provenance.
- Users can add new items, edit `title`/`description`/`category`, toggle `enabled`, or delete items, and persist changes via **Save Contract**, incrementing `SpecContract.version`.

#### 3.1.1 Deterministic Spec Extraction Rules

All collected source documents (Jira issue text/ADF and Confluence storage XHTML/text) are normalized into line/section blocks and parsed deterministically:

1. **Section Heading & Label Mapping** (case-insensitive matching on Markdown headings `# ...`, HTML headings `<h1>`-`<h6>`, bold labels `**Label:**` / `<strong>Label</strong>`, or `Label:` prefixes):
   - **Mapped to `requirement`**: `Requirements`, `Requirement`, `Acceptance Criteria`, `Functional Requirements`, `Scope`, `In Scope`.
   - **Mapped to `constraint`**: `Constraints`, `Constraint`, `Non-Functional Requirements`, `Technical Constraints`, `Security`, `Performance`, `Decision`, `Consequences` (ADR sections).
   - **Mapped to `edge_case`**: `Edge Cases`, `Edge Case`, `Error Handling`, `Failure Modes`, `Boundary Conditions`.
   - **Mapped to `out_of_scope`**: `Out of Scope`, `Non-Goals`, `Excluded`, `Not Included`.
2. **Inline Item Prefix Overrides**:
   - Within any section (or unheaded text), an item starting with an explicit tag such as `[Constraint]`, `Constraint:`, `[Edge Case]`, `Edge Case:`, `[Out of Scope]`, `Out of Scope:`, `[Requirement]`, `Requirement:` overrides the active section's category.
3. **List & Paragraph Splitting**:
   - Under a mapped section, each bullet (`-`, `*`, `•`, `<li>`) or numbered list item (`1.`, `1)`) produces one `SpecItem` with `sourceId` set to that document's `sourceId`.
   - If a mapped section contains no list items, non-empty paragraphs become `SpecItem` entries (split by sentence/line if structured, or one item per paragraph).
4. **Unheaded Jira Issue Fallback**:
   - If the Jira issue description contains no recognized headings, bullet/numbered lines in the description become `requirement` items (respecting inline prefix overrides); if no bullets exist, the Jira issue `summary` (plus non-empty description body) becomes `REQ-1`.
5. **Deduplication & Deterministic IDs**:
   - Duplicate normalized `(category, description)` items across sources are deduplicated (keeping the first encountered source order).
   - IDs are assigned deterministically in order per category: `REQ-1..N`, `CON-1..N`, `EDGE-1..N`, `OOS-1..N`.
6. **Required Test Fixtures**:
   - `src/core/` unit tests MUST include deterministic extraction fixtures covering:
     - Jira issue with `Acceptance Criteria` + `Out of Scope` + inline `[Edge Case]` item,
     - Confluence PRD with `Requirements`, `Constraints`, `Edge Cases`, and `Out of Scope` sections,
     - Confluence ADR with `Decision` and `Consequences` mapped to `constraint`,
     - Unheaded Jira issue fallback producing `REQ-1`.

**Acceptance Criteria:**

1. **Initial Contract Build with Teamwork Graph**
   - **Given** a Jira issue `PROJ-101` with no saved `SpecContract`, one explicitly linked Confluence page, and Teamwork Graph returning an unlinked related ADR Confluence page,
   - **When** the SpecGate panel initializes or refreshes the contract for `PROJ-101`,
   - **Then** the Jira issue, explicit Confluence page, and Teamwork Graph-discovered Confluence page appear in `sources`, `discoveryMode` is `'teamwork_graph'`, and deterministic extraction populates `SpecItem` entries using only `requirement`, `constraint`, `edge_case`, and `out_of_scope`.

2. **Automatic Fallback to Explicit Links + CQL**
   - **Given** a Jira issue `PROJ-102` where Teamwork Graph returns an error, permission denial, or empty related-node set,
   - **When** SpecGate builds or refreshes the `SpecContract`,
   - **Then** SpecGate does not fail the build; it automatically falls back to explicit Confluence links plus Confluence CQL search, sets `discoveryMode` to `'fallback_cql'` (or `'explicit_only'` if CQL returns no hits), and returns a valid `SpecContract`.

3. **Deterministic Heading, Label & ADR Extraction**
   - **Given** a Jira issue with an `Acceptance Criteria` bullet list and a linked Confluence ADR containing `## Decision` and `## Consequences` sections plus `## Out of Scope`,
   - **When** deterministic extraction runs in `src/core/`,
   - **Then** `Acceptance Criteria` items map to `requirement`, `Decision` and `Consequences` items map to `constraint`, `Out of Scope` items map to `out_of_scope`, and repeated runs on identical inputs yield identical IDs and items.

4. **Editing and Persisting the Spec Contract**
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
- For Rovo Agent inspection, `get-diff-summary` returns file summaries without raw hunks, and `get-diff-file(issueKey, filePath)` returns that file's sanitized hunks capped at **16 KiB** (`16,384` UTF-8 bytes).

**Acceptance Criteria:**

5. **Manual Paste Staging**
   - **Given** a valid unified diff pasted by a user in the Jira Issue Panel for `PROJ-101`,
   - **When** the user submits the staged diff,
   - **Then** `StagedDiff` is persisted with `source: 'manual_paste'`, a valid ISO-8601 `stagedAt` timestamp, parsed `files`, and `truncated: false` (when under 180 KiB).

6. **One-Click Sample Diff Staging**
   - **Given** a Jira issue `PROJ-101` open in the SpecGate panel,
   - **When** the user clicks the **Load Sample Diff** action,
   - **Then** the built-in sample diff is processed by the same unified staging pipeline and persisted with `source: 'sample_diff'` and a fresh `stagedAt` timestamp, ready for immediate auditing.

7. **Lockfile & Binary Stripping**
   - **Given** an incoming unified diff containing changes to `src/app.js`, `package-lock.json`, `pnpm-lock.yaml`, and a binary image (`GIT binary patch`),
   - **When** the diff enters the unified staging pipeline from any source,
   - **Then** `src/app.js` remains in `diffText` and `files`, while `package-lock.json`, `pnpm-lock.yaml`, and the binary patch are absent from `diffText` and listed in `strippedFiles`.

8. **180 KiB Storage Cap & UI Truncation Notice**
   - **Given** a sanitized unified diff whose UTF-8 byte size exceeds `184,320` bytes (180 KiB),
   - **When** staged via the unified pipeline,
   - **Then** `storedBytes` is `<= 184,320`, `truncated` is `true`, `originalBytes` preserves the pre-sanitization size, storage succeeds without breaching Forge KVS's 240 KiB limit, and the Jira Issue Panel renders a visible truncation notice.

9. **Agent-Facing Per-File Diff Cap**
   - **Given** a `StagedDiff` containing a single file `src/generated-bundle.js` whose diff exceeds `16,384` bytes (16 KiB),
   - **When** `get-diff-file` is invoked for `src/generated-bundle.js`,
   - **Then** the returned `diffText` is `<= 16,384` UTF-8 bytes, `fileTruncated` is `true`, and `get-diff-summary` continues to list all staged files with line counts without raw diff bloat.

---

### 3.3 Rovo Agent Audit (`SpecGate Auditor`) & Sample Audit

**Observable Behavior:**
- The Jira Issue Panel provides:
  - An **Audit with SpecGate Auditor** button (when `rovo.isEnabled()` is `true`),
  - A **Load Sample Audit** button (stages/runs a built-in realistic audit payload through the exact same deterministic validator, tagged `origin: 'sample'` and clearly labeled `Sample Audit`),
  - A **permanent "Rovo not responding?" hint** (visible even when `rovo.isEnabled()` is `true`, because tenant-level `rovo.isEnabled()` can return `true` even when Rovo is inactive in Jira), guiding the user to **Load Sample Audit** or IDE MCP **`submit-verification`**.
- When `rovo.isEnabled()` is `false`, the panel disables/replaces the Rovo launch control with an informative notice while keeping **Load Sample Audit**, Spec Contract editing, Diff Staging, and MCP audit display functional.
- When `rovo.isEnabled()` is `true` and both an active `SpecContract` and a `StagedDiff` exist, clicking **Audit with SpecGate Auditor** calls `rovo.open()` targeted at `SpecGate Auditor` with context referencing `issueKey`.

#### 3.3.1 `SpecGate Auditor` Agent Contract (`rovo:agent` + `rovo:action`)

- **Agent Name**: `SpecGate Auditor`
- **Exclusive Rovo Actions** (all primitive `string` inputs):
  1. `get-spec-contract` (`issueKey: string`) — returns the active enabled `SpecItem[]` and `contractVersion`.
  2. `get-diff-summary` (`issueKey: string`) — returns staged diff metadata and `files[]` (`filePath`, `addedLineCount`, `removedLineCount`).
  3. `get-diff-file` (`issueKey: string`, `filePath: string`) — returns sanitized hunks for one file capped at 16 KiB.
  4. `submit-audit` (`payload: string`) — listed **ONLY** on `SpecGate Auditor` (never on `rovo:mcp`); tags `origin: 'rovo'`, merges the batch into the active audit, runs deterministic evidence validation, and returns `submittedItemIds`, `remainingItemIds`, and current `counts` (or `SchemaErrorResponse` with `retryHint`).
- **Prompt & Verdict Rules**:
  - `Satisfied`:
    - For `requirement` / `constraint` / `edge_case`: code implements/enforces the item; MUST cite `filePath` and a single short added line (`snippet`).
    - For `out_of_scope`: staged diff does not touch the excluded area; omit citation.
  - `Drifted`: code partially addresses, diverges from, or omits the spec item. If code evidence exists, cite one short added line; if absent, omit `filePath` and `snippet`.
  - `Conflict`: code contradicts the item or violates an `out_of_scope` item; MUST cite `filePath` and a single short added line (`snippet`).
  - **Batching**: Submit **3–5 items per `submit-audit` call** and repeat until `remainingItemIds` is empty.
  - **Snippet Discipline**: Cite **one short added line (~120 characters or less)** verbatim without leading `+` or `-` markers; do not rely on guessed `lineRange`.
  - **Terse Reason Discipline**: Keep `reason` concise (**<= 160 characters**) to prevent mid-generation JSON truncation.

**Acceptance Criteria:**

10. **Rovo Availability Guard & Permanent Fallback Hint**
    - **Given** a Jira context where `rovo.isEnabled()` returns `false` OR returns `true` at the tenant level while Rovo is inactive in Jira,
    - **When** the SpecGate Jira Issue Panel renders,
    - **Then** `rovo.open()` is never called automatically when `isEnabled()` is `false`, a clear unavailable notice is shown when disabled, and a permanent `"Rovo not responding?"` hint pointing to **Load Sample Audit** and MCP `submit-verification` is always visible.

11. **Launching SpecGate Auditor**
    - **Given** `rovo.isEnabled()` returns `true` and `PROJ-101` has an active `SpecContract` and a `StagedDiff`,
    - **When** the user clicks **Audit with SpecGate Auditor**,
    - **Then** `rovo.open()` is invoked for `SpecGate Auditor` with context referencing `PROJ-101`.

12. **One-Click Sample Audit**
    - **Given** `PROJ-101` has an active `SpecContract` and a `StagedDiff` (such as from **Load Sample Diff**),
    - **When** the user clicks **Load Sample Audit**,
    - **Then** the canned audit payload runs through the shared deterministic evidence validator, persists an `AuditReport` with `origin: 'sample'`, and renders a clear `Sample Audit` origin label in the panel.

13. **Incremental Batch Merging & Actionable Retry Error**
    - **Given** an active `SpecContract` with 6 enabled items (`REQ-1..3`, `CON-1..2`, `EDGE-1`) and `SpecGate Auditor` calls `submit-audit` with 3 items in batch 1 and 3 items in batch 2,
    - **When** batch 1 succeeds and batch 2 arrives (or batch 2 is truncated malformed JSON),
    - **Then** batch 1 returns `submittedItemIds` of length 3 and `remainingItemIds` of length 3 while preserving batch 1 results; if batch 2 is malformed JSON, the backend returns a `SchemaErrorResponse` whose `retryHint` tells the agent which items remain and to retry in a smaller batch (1–3 items) with shorter reasons; once batch 2 succeeds, all 6 items are merged into one `AuditReport`.

14. **Primitive Action Input & Fence Stripping**
    - **Given** `submit-audit` receives a primitive `string` payload wrapped in ```` ```json ... ``` ```` markdown fences,
    - **When** the backend processes the action input,
    - **Then** the fences are stripped prior to `JSON.parse`, schema validation runs, and on valid structure the batch proceeds to deterministic evidence validation with `origin: 'rovo'`.

---

### 3.4 Deterministic Evidence Validation

**Observable Behavior:**
- Both `submit-audit` (`origin: 'rovo'`), `submit-verification` (`origin: 'ide-self-audit'`), and **Load Sample Audit** (`origin: 'sample'`) call **one shared deterministic backend validation function** against the active `SpecContract` (enabled items) and `StagedDiff`.
- **Preprocessing**:
  - Normalize `filePath` by stripping leading `a/` or `b/` git diff prefixes.
  - Strip leading `+` or `-` diff markers (per line) from `snippet` before whitespace normalization (collapsing consecutive whitespace to single spaces and trimming).
  - Ignore any client-supplied `lineRange`.
- **Line-Level Matching & Backend `lineRange` Computation**:
  - Locate the cited `filePath` in `StagedDiff`.
  - Parse each hunk's new-file start line from `@@ -oldStart,oldCount +newStart,newCount @@` and track exact new-file line numbers for every added (`+`) line.
  - Match the normalized `snippet` against **individual added (`+`) lines** in that file's hunks (and across consecutive added lines if multi-line).
  - On match, compute `lineRange` deterministically from the matched new-file line number(s) (e.g., `'L42'` for a single line or `'L42-L44'` for consecutive lines). On non-match or no-citation items, set `lineRange: null`.
- **Verdict- and Category-Dependent Validation Matrix**:
  - **Coverage check**: Any enabled `SpecItem` missing from the merged batches for `(issueKey, contractVersion, diffStagedAt, origin)` is surfaced as `proposedVerdict: 'Missing'`, `verdict: 'Unverified Evidence'`, `evidenceValid: false`, `lineRange: null`, and `validationError` noting missing coverage.
  - **`requirement` / `constraint` / `edge_case`**:
    - `Satisfied` or `Conflict`: valid `filePath` AND matching added-line `snippet` are **required**. If either fails or is empty -> downgrade to `Unverified Evidence` (`evidenceValid: false`, `lineRange: null`).
    - `Drifted`: `filePath` and `snippet` are **optional**.
      - If omitted/empty -> preserve `verdict: 'Drifted'`, `evidenceValid: true`, `confirmationRequired: true`, `displayStatus: 'Drifted (absence, human to confirm)'`, `lineRange: null`.
      - If provided -> validate `filePath` and `snippet`; if valid, preserve `Drifted` with computed `lineRange`; if invalid, downgrade to `Unverified Evidence`.
  - **`out_of_scope`**:
    - `Satisfied`: means nothing touched the excluded area -> **no citation required**. If omitted, preserve `Satisfied` (`evidenceValid: true`, `lineRange: null`). If a citation IS provided, validate it (downgrade to `Unverified Evidence` if invalid).
    - `Conflict`: violation of an out-of-scope boundary -> valid `filePath` AND matching added-line `snippet` are **required**. Failure downgrades to `Unverified Evidence`.
    - `Drifted`: follows the optional-citation `Drifted` rule above.

**Acceptance Criteria:**

15. **Valid Single-Line Citation with Stripped `+` Marker & Computed `lineRange`**
    - **Given** a `StagedDiff` with `src/auth/token.js` hunk `@@ -10,2 +10,3 @@` where line 12 is `+  const ttlSeconds = 900;`, and an audit item citing `filePath: "src/auth/token.js"`, `snippet: "+ const   ttlSeconds = 900;"`, and a hallucinated `lineRange: "L999"`,
    - **When** deterministic evidence validation runs,
    - **Then** the leading `+` is stripped, whitespace normalization matches individual added line 12, `evidenceValid` is `true`, and `lineRange` is computed as `'L12'` (ignoring `'L999'`).

16. **`Drifted` Without Citation Preserved for Human Confirmation**
    - **Given** a `requirement` item `REQ-2` submitted with `verdict: "Drifted"` and empty `filePath` and `snippet` because the feature was omitted from the diff,
    - **When** deterministic evidence validation runs,
    - **Then** `verdict` remains `'Drifted'` (NOT `'Unverified Evidence'`), `displayStatus` is `'Drifted (absence, human to confirm)'`, `confirmationRequired` is `true`, and `lineRange` is `null`.

17. **`Drifted` With Invalid Citation Downgraded**
    - **Given** a `requirement` item `REQ-2` submitted with `verdict: "Drifted"` and a non-empty `filePath: "src/missing.js"` not in `StagedDiff`,
    - **When** deterministic evidence validation runs,
    - **Then** `verdict` is downgraded to `'Unverified Evidence'`, `evidenceValid` is `false`, and `validationError` identifies the invalid citation.

18. **`out_of_scope` `Satisfied` vs `Conflict`**
    - **Given** an `out_of_scope` item `OOS-1` ("Do not modify billing webhooks"),
    - **When** an audit submits `verdict: "Satisfied"` with empty `filePath` and `snippet`, **Then** `verdict` remains `'Satisfied'` with `evidenceValid: true`;
    - **When** an audit submits `verdict: "Conflict"` without a valid added-line citation, **Then** `verdict` is downgraded to `'Unverified Evidence'`.

19. **Hallucinated File Path or Context/Deleted Snippet Downgraded**
    - **Given** a `Satisfied` or `Conflict` submission citing a `filePath` not in `StagedDiff.files`, OR a `snippet` appearing only in deleted (`-`) or unchanged context lines rather than added (`+`) lines,
    - **When** deterministic evidence validation runs,
    - **Then** `verdict` is downgraded to `'Unverified Evidence'`, `evidenceValid` is `false`, `lineRange` is `null`, and `validationError` describes the mismatch.

20. **Channel-Enforced Origin Tagging**
    - **Given** submissions arriving via `submit-audit` (`rovo:agent`), `submit-verification` (`rovo:mcp`), and **Load Sample Audit** (UI action),
    - **When** each passes through the shared validation function,
    - **Then** the resulting `AuditReport.origin` is `'rovo'`, `'ide-self-audit'`, and `'sample'` respectively, regardless of any payload field.

---

### 3.5 Human Sign-Off & Jira Traceability Write-Back

**Observable Behavior:**
- Once an `AuditReport` exists for the issue, a human reviewer in the Jira Issue Panel can submit a **Human Sign-Off** (`approved` or `changes_requested`) with an optional `note`.
- `signedOffBy` MUST be populated strictly from the Forge backend invocation context (`context.accountId`), never from frontend/client arguments.
- `manifest.yml` MUST declare the Jira comment-write permission scope (e.g., `write:jira-work`) required to write the traceability comment on the issue.
- Submitting Sign-Off:
  1. Persists `SignOffRecord` in `@forge/kvs` linked to `issueKey`, `auditId`, `auditOrigin`, `contractVersion`, and `diffStagedAt`.
  2. Posts a formatted traceability comment onto the Jira issue containing:
     - Sign-off decision (`APPROVED` or `CHANGES REQUESTED`), reviewer, and timestamp
     - Spec Contract version and source summary
     - Staged diff source, `stagedAt`, and truncation indicator
     - Audit origin (`rovo`, `ide-self-audit`, or `sample` clearly labeled), audit timestamp, and verdict counts (`Satisfied`, `Drifted`, `Conflict`, `Unverified Evidence`)
     - Reviewer note (if provided)
  3. Stores the posted `jiraCommentId` on `SignOffRecord`.
- If `SpecContract.version` or `StagedDiff.stagedAt` changes after an audit or sign-off, the panel displays a clear **stale audit / stale sign-off** indicator prompting re-verification.

**Acceptance Criteria:**

21. **Sign-Off Persistence, Context Identity & Jira Traceability Comment**
    - **Given** `PROJ-101` has a persisted `AuditReport` and an authenticated Jira user triggers Human Sign-Off with `decision: "approved"` and `note: "Verified against staged PR diff"`,
    - **When** the backend processes Sign-Off,
    - **Then** `signedOffBy` is set from the Forge invocation context (ignoring any client-supplied user ID), `SignOffRecord` is saved in `@forge/kvs`, a formatted traceability comment is posted to `PROJ-101` containing decision, audit origin, verdict counts, contract version, and diff source/timestamp, and `jiraCommentId` is stored.

22. **Sign-Off Blocked Without an Audit**
    - **Given** `PROJ-101` has no persisted `AuditReport`,
    - **When** the panel renders or a user attempts to submit Human Sign-Off,
    - **Then** sign-off submission is disallowed with a clear message requiring an audit run first, and no Jira comment is posted.

23. **Stale State Detection**
    - **Given** `PROJ-101` has an `AuditReport` and `SignOffRecord` bound to `contractVersion: 1` and `diffStagedAt: T1`,
    - **When** a new diff is staged (`T2`) or the contract is saved (`version: 2`),
    - **Then** the Jira Issue Panel flags the existing audit and sign-off as stale relative to the current contract/diff.

---

### 3.6 Forge MCP Exposure (`rovo:mcp`)

**Observable Behavior:**
- SpecGate exposes three MCP tools under `rovo:mcp` in `manifest.yml` using primitive `string` inputs:
  1. **`get-spec-contract`**:
     - Input: `issueKey` (`string`).
     - Behavior: Returns the current persisted `SpecContract` for `issueKey` (or builds and persists it if none exists yet). Returns `SchemaErrorResponse` if `issueKey` is missing/invalid.
     - **MCP Identity Note**: Teamwork Graph APIs are user-scoped; the invocation identity under `rovo:mcp` MUST be verified on Jira Cloud. If Teamwork Graph is unavailable or unauthorized in the MCP context, `get-spec-contract` MUST cleanly fall back to explicit links + Confluence CQL without failing.
  2. **`stage-diff`**:
     - Input: `issueKey` (`string`), `diffText` (`string`).
     - Behavior: Runs `diffText` through the unified diff staging pipeline with `source: 'mcp_ide'`, persists `StagedDiff`, and returns summary metadata (`issueKey`, `source`, `stagedAt`, `files`, `originalBytes`, `storedBytes`, `truncated`, `strippedFiles`).
  3. **`submit-verification`**:
     - Listed **ONLY** under `rovo:mcp` tools (distinct from `SpecGate Auditor`'s `submit-audit` action).
     - Input: `payload` (`string`, JSON matching the Audit Batch Input Payload; markdown fences stripped before parsing).
     - Behavior: Validates payload schema, merges batch into the active audit, executes the shared deterministic backend evidence validation against the active `SpecContract` and `StagedDiff`, tags `origin: 'ide-self-audit'`, persists `AuditReport`, and returns progress + the verified `AuditReport` (or `SchemaErrorResponse` with `retryHint` on invalid input or missing contract/diff).

**Acceptance Criteria:**

24. **MCP `get-spec-contract` Retrieval, On-Demand Build & Fallback**
    - **Given** an authenticated IDE MCP client calls `get-spec-contract` with `issueKey: "PROJ-101"`,
    - **When** `PROJ-101` already has an edited `SpecContract` at `version: 2`,
    - **Then** it returns `version: 2`; if no contract existed yet, it builds and persists `version: 1`, automatically falling back to explicit links + CQL if Teamwork Graph is unavailable under the MCP caller identity.

25. **MCP `stage-diff` Uses Unified Pipeline**
    - **Given** an IDE MCP client calls `stage-diff` for `PROJ-101` with a raw diff containing `src/index.js` and `package-lock.json`,
    - **When** `stage-diff` executes,
    - **Then** `package-lock.json` is stripped, the 180 KiB cap is enforced, `StagedDiff` is persisted with `source: 'mcp_ide'` and `stagedAt`, and the Jira Issue Panel reflects the newly staged IDE diff on refresh/load.

26. **MCP `submit-verification` Runs Shared Validator & Tags `ide-self-audit`**
    - **Given** `PROJ-101` has an active `SpecContract` and a `StagedDiff`, and an IDE MCP client calls `submit-verification` with a fenced JSON `payload` string containing one valid citation and one hallucinated `filePath`,
    - **When** `submit-verification` executes,
    - **Then** fences are stripped, the valid citation keeps its verdict with backend-computed `lineRange`, the hallucinated citation is downgraded to `Unverified Evidence`, `AuditReport.origin` is tagged `'ide-self-audit'`, and the report is persisted and visible in the Jira Issue Panel.

27. **MCP `submit-verification` Rejects Missing Prerequisites**
    - **Given** `PROJ-101` has no `StagedDiff` or no `SpecContract`,
    - **When** an IDE MCP client calls `submit-verification`,
    - **Then** the tool returns a `SchemaErrorResponse` with `code: 'MISSING_PREREQUISITE'` without persisting a partial audit.

---

## 4. Build Priorities

| Priority | Scope | Notes |
| :--- | :--- | :--- |
| **P0** | `3.2` Diff Staging (manual paste, Load Sample Diff, 180 KiB storage cap, 16 KiB per-file agent cap)<br>`3.4` Deterministic Evidence Validation (fixes 1–4: verdict/category rules, separate action keys, backend-computed `lineRange`, single-line `+`/`-`-stripped matching, incremental batching)<br>`3.3` Rovo Agent Audit (`SpecGate Auditor` + Load Sample Audit + permanent `"Rovo not responding?"` hint)<br>`3.5` Human Sign-Off & Jira Traceability Write-Back (including AC23 stale detection and invocation-context `signedOffBy`) | Core end-to-end demo and test-first slice (`src/core/` diff parser & evidence validator first). |
| **P1** | `3.6` Forge MCP Exposure (`get-spec-contract`, `stage-diff`, `submit-verification`) + Jira Cloud MCP identity verification | Enables external IDE workflow and `ide-self-audit`. |
| **P2** | `3.1` Teamwork Graph Discovery | Build Jira + explicit Confluence links + Confluence CQL + deterministic extraction first; layer Teamwork Graph discovery on top with automatic fallback. |
