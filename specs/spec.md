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
| `nextSeq` | `number` | Monotonic integer counter persisted on `contract:<issueKey>` for manual `SpecItem.id` allocation so IDs are never reused even if the highest-numbered item is deleted. |
| `updatedAt` | `string` | ISO-8601 UTC timestamp of the last update. |
| `discoveryMode` | `'teamwork_graph' \| 'fallback_cql' \| 'explicit_only' \| 'demo_scenario'` | Indicates which source path contributed linked context during generation/refresh. |
| `autoDisabledCount` | `number` | Count of extracted items automatically set to `enabled: false` due to the 15-item active cap or ADR `Consequences` default-disabled rule. |
| `sources` | `SpecSource[]` | Discovered, explicit, manual, or demo context items used to build the contract. |
| `items` | `SpecItem[]` | Ordered list of editable contract items. |
| `discoveryDiagnostics` | `DiscoveryDiagnostics \| null` *(optional)* | Persisted discovery diagnostics so reloads accurately distinguish genuinely unavailable Confluence (e.g., Jira-only `401`/`403`/`404`) from an available Confluence instance with zero matching pages. Never inferred solely from `discoveryMode === 'explicit_only'`. |

#### `DiscoveryDiagnostics` *(optional, backward-compatible)*

| Field | Type | Description |
| :--- | :--- | :--- |
| `confluenceAvailable` | `boolean` | `false` when Confluence returned an availability/auth error (`401`/`403`/`404`/network error); `true` otherwise. |
| `confluenceStatus` | `number \| null` | HTTP status code from the failing Confluence call, or `null`. |
| `confluenceBanner` | `string \| null` | Human-readable non-blocking banner explanation persisted for reloads when `confluenceAvailable === false`. |
| `twgAvailable` | `boolean \| null` | Whether the single-attempt Teamwork Graph probe succeeded. |
| `cqlExecuted` | `boolean` | Whether the Confluence CQL fallback query ran. |
| `cqlHitCount` | `number` | Number of candidate unlinked pages returned by CQL. |
| `explicitLinkCount` | `number` | Count of Confluence page IDs found in Jira remote links. |
| `checkedAt` | `string` | ISO-8601 UTC timestamp of the discovery attempt. |

#### `SpecSource`

| Field | Type | Description |
| :--- | :--- | :--- |
| `sourceId` | `string` | Stable identifier (issue key, Confluence page ID, graph node ARI/ID, or `'demo-scenario'`). |
| `sourceType` | `'jira_issue' \| 'confluence_explicit' \| 'confluence_teamwork_graph' \| 'confluence_cql' \| 'manual' \| 'demo_scenario'` | Origin of the source document. |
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
| `source` | `'manual_paste' \| 'demo_scenario' \| 'mcp_ide' \| 'bitbucket_push' \| 'bitbucket_pipeline'` | Entry source that staged this diff (`bitbucket_pipeline` = Bitbucket Pipelines CI to static Forge web trigger; `bitbucket_push` reserved for future native Bitbucket push event trigger). |
| `stagedAt` | `string` | ISO-8601 UTC timestamp when staged. |
| `stagedBy` | `string \| null` | Atlassian account ID, Bitbucket actor identifier, or IDE client label if available. |
| `diffText` | `string` | Sanitized unified diff text stored for audit and verification (max `184,320` UTF-8 bytes / 180 KiB). |
| `files` | `StagedFileSummary[]` | Parsed file paths present in `diffText`. |
| `originalBytes` | `number` | UTF-8 byte length of raw incoming diff before sanitization. |
| `storedBytes` | `number` | UTF-8 byte length of persisted `diffText` (`<= 184,320`). |
| `truncated` | `boolean` | `true` if `diffText` was truncated to fit the 180 KiB cap. |
| `strippedFiles` | `string[]` | File paths removed due to lockfile, binary, or minified-hunk filtering. |
| `bitbucketProvenance` | `BitbucketPushProvenance \| null` *(optional)* | Repository/branch/commit provenance recorded when `source === 'bitbucket_push'` or `source === 'bitbucket_pipeline'`. Informational only—never trusted as proof of implementation. |

#### `StagedFileSummary`

| Field | Type | Description |
| :--- | :--- | :--- |
| `filePath` | `string` | Repository-relative normalized path (without `a/` or `b/` git diff prefixes). |
| `addedLineCount` | `number` | Count of added lines (`+`) in non-header hunks. |
| `removedLineCount` | `number` | Count of removed lines (`-`) in non-header hunks. |

#### Agent-Facing Diff Responses (`get-staged-diff` Default vs Fallback)

- **Default (`get-staged-diff` single-shot)**: returns `issueKey`, `source`, `stagedAt`, `files` (`StagedFileSummary[]`), `diffText` (compact lockfile-stripped unified diff capped at the Spike 1.2 ~10–16 KiB payload ceiling), `truncated` (`boolean`), and `omittedFiles` (`Array<{ path: string, addedLines: number }>`, empty unless `truncated === true`).
- **Spike 1.2 Fallback (only if single-shot `get-staged-diff` fails or clips in Rovo)**:
  - `get-diff-summary`: returns `issueKey`, `source`, `stagedAt`, `truncated`, `strippedFiles`, and `files` (`StagedFileSummary[]`) without raw hunks.
  - `get-diff-file`: returns `issueKey`, `filePath`, `diffText` (sanitized hunks for that single file only, capped at **`16,384` UTF-8 bytes / 16 KiB**), `originalFileBytes`, `returnedFileBytes`, and `fileTruncated` (`boolean`).

---

### 2.3 Audit Run, Batch Submission & Verified Audit Result (`AuditReport`)

#### Raw Audit Batch Input Payload (Serialized JSON `string` passed to `submit-audit` or `submit-verification`)

```json
{
  "issueKey": "PROJ-123",
  "runId": "optional-active-run-id",
  "newRun": false,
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
- `verdict` proposed by an LLM MUST be one of `'Satisfied' | 'Drifted' | 'Conflict' | 'Unverified Evidence'` (use `'Unverified Evidence'` when blocked by `omittedFiles` in a truncated `get-staged-diff` response; never `'Drifted'`).
- `filePath` and `snippet` are optional when `verdict` is `'Drifted'` or when `item.category === 'out_of_scope'` and `verdict === 'Satisfied'`.
- If a client/agent includes `lineRange`, the backend MUST ignore it; `lineRange` is computed deterministically by the backend from the matched diff hunk.
- Submissions are incremental (recommended **3–5 items** per call) targeting the active `runId` for `(issueKey, origin)`. Each validated item verdict is written to its own KVS key (`audit:<issueKey>:<runId>:<itemId>`) so parallel agent calls never lose batches.

#### Persisted & Assembled `AuditReport`

| Field | Type | Description |
| :--- | :--- | :--- |
| `auditId` | `string` | Unique `runId` for this audit run. |
| `issueKey` | `string` | Target Jira issue key. |
| `origin` | `'rovo' \| 'ide-self-audit' \| 'sample'` | Verified execution origin tagged strictly by backend entrypoint. |
| `auditedAt` | `string` | ISO-8601 UTC timestamp of run creation or latest persisted verdict update. |
| `contractVersion` | `number` | `SpecContract.version` bound to this run. |
| `diffStagedAt` | `string` | `StagedDiff.stagedAt` bound to this run. |
| `summary` | `string` | High-level audit summary. |
| `submittedItemIds` | `string[]` | Active item IDs recorded under `audit:<issueKey>:<runId>:<itemId>`. |
| `remainingItemIds` | `string[]` | Active item IDs not yet submitted (automatically surfaced as `Unverified Evidence` in `results`). |
| `results` | `VerifiedVerdictItem[]` | Deterministic validation output computed on read covering every active `SpecItem.id`. |
| `counts` | `AuditCounts` | Summary counts across `Satisfied`, `Drifted`, `Conflict`, and `Unverified Evidence`. |

#### `VerifiedVerdictItem`

| Field | Type | Description |
| :--- | :--- | :--- |
| `itemId` | `string` | Active `SpecItem.id` from the contract. |
| `category` | `'requirement' \| 'constraint' \| 'edge_case' \| 'out_of_scope'` | Category of the contract item at validation time. |
| `proposedVerdict` | `'Satisfied' \| 'Drifted' \| 'Conflict' \| 'Unverified Evidence' \| 'Missing'` | Verdict originally submitted by the agent (or `'Missing'` if not yet submitted). |
| `verdict` | `'Satisfied' \| 'Drifted' \| 'Conflict' \| 'Unverified Evidence'` | Final deterministic verdict after backend evidence validation. |
| `displayStatus` | `string` | UI/comment label (`'Satisfied'`, `'Satisfied (no changes detected, human to confirm)'`, `'Drifted (absence, human to confirm)'`, `'Drifted'`, `'Conflict'`, `'Unverified Evidence'`). |
| `confirmationRequired` | `boolean` | `true` for absence-based `Drifted` findings and no-citation `out_of_scope` `Satisfied` findings requiring human confirmation. |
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
| `unresolvedWarningsAtSignOff` | `{ conflicts: number, drifted: number, unverified: number, confirmationRequired: number } \| null` *(optional)* | Snapshot of unresolved warning counts present at the moment Human Sign-Off was recorded. |
| `verificationReceipt` | `VerificationReceipt \| null` *(optional)* | Compact canonical SHA-256 fingerprint receipt for traceability (not an immutable or tamper-proof ledger). |

---

### 2.5 Structured Schema Error (`SchemaErrorResponse`)

Returned by all Forge actions and MCP handlers on invalid primitive/JSON/schema input:

```json
{
  "ok": false,
  "error": {
    "code": "INVALID_JSON | SCHEMA_VALIDATION_ERROR | MISSING_PREREQUISITE | STALE_AUDIT | RUN_ORIGIN_MISMATCH | STORAGE_WRITE_ERROR",
    "message": "Human-readable description of the failure",
    "retryHint": "Actionable retry guidance (e.g., submit 3-5 items per call with reasons <= 160 chars and single-line snippets <= 120 chars; remaining items: [EDGE-1, OOS-1])",
    "details": [
      { "path": "verdicts[0].verdict", "message": "Expected one of Satisfied, Drifted, Conflict" }
    ]
  }
}
```

### 2.6 Verification Receipt (`VerificationReceipt`, Optional Traceability Aid)

A compact fingerprint computed deterministically via canonical JSON serialization and SHA-256 (`node:crypto`). It is a **verification fingerprint and traceability aid**—NOT an append-only ledger or tamper-proof storage claim.

| Field | Type | Description |
| :--- | :--- | :--- |
| `receiptVersion` | `'1.0'` | Schema version of the receipt. |
| `validatorVersion` | `string` | Deterministic backend validator version (e.g., `'specgate-validator-v1'`). |
| `auditId` | `string` | `AuditReport.auditId` being fingerprinted. |
| `issueKey` | `string` | Normalized Jira issue key. |
| `contractVersion` | `number` | `SpecContract.version` bound to the audit run. |
| `contractSha256` | `string` | Lowercase hex SHA-256 of canonicalized contract identity (`issueKey`, `version`, `sources`, `items`). |
| `diffSha256` | `string` | Lowercase hex SHA-256 of canonicalized staged diff identity (`issueKey`, `source`, `stagedAt`, `diffText`, `strippedFiles`, `truncated`). |
| `auditOrigin` | `'rovo' \| 'ide-self-audit' \| 'sample'` | Channel-enforced audit origin. |
| `auditedAt` | `string` | ISO-8601 UTC timestamp of the audit report. |
| `counts` | `AuditCounts` | Deterministic verdict count summary. |
| `signOff` | `{ decision: string, signedOffBy: string, signedOffByDisplayName: string \| null, signedOffAt: string, jiraCommentId: string \| null } \| null` | Sign-off decision summary if signed off. |
| `disclaimer` | `string` | Explicit note that SHA-256 fingerprints are traceability aids, not an immutable ledger. |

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
  5. **Graceful Jira-Only Degradation (P0)**: If `requestConfluence` fails (for example, a judge installed SpecGate on Jira only without connecting Confluence, or Confluence permissions are denied), SpecGate MUST NOT fail contract loading or refreshing; it MUST degrade gracefully to Jira-issue deterministic extraction + manual contract editing (`discoveryMode: 'explicit_only'`) and display a clear **non-blocking banner** in the Jira Issue Panel explaining that Confluence context could not be loaded.
  6. SpecGate runs **100% deterministic extraction** (no LLM calls) across the collected sources to produce `SpecItem[]`.
- The Jira Issue Panel displays the contract items grouped or labeled by category (`requirement`, `constraint`, `edge_case`, `out_of_scope`) and source provenance, along with a notice whenever `autoDisabledCount > 0`.
- Users can add new items, edit `title`/`description`/`category`, toggle `enabled`, or delete items, and persist changes via **Save Contract**, incrementing `SpecContract.version`.

#### 3.1.1 Deterministic Spec Extraction Rules

All collected source documents (Jira issue text/ADF and Confluence storage XHTML/text) are normalized into line/section blocks and parsed deterministically:

1. **Section Heading & Label Mapping** (case-insensitive matching on Markdown headings `# ...`, HTML headings `<h1>`-`<h6>`, bold labels `**Label:**` / `<strong>Label</strong>`, or `Label:` prefixes):
   - **Mapped to `requirement`**: `Requirements`, `Requirement`, `Acceptance Criteria`, `Functional Requirements`, `Scope`, `In Scope`.
   - **Mapped to `constraint`**: `Constraints`, `Constraint`, `Non-Functional Requirements`, `Technical Constraints`, `Security`, `Performance`, `Decision`, `Consequences` (ADR sections).
   - **Mapped to `edge_case`**: `Edge Cases`, `Edge Case`, `Error Handling`, `Failure Modes`, `Boundary Conditions`.
   - **Mapped to `out_of_scope`**: `Out of Scope`, `Non-Goals`, `Excluded`, `Not Included`.
2. **ADR `Consequences` Default-Disabled Rule**:
   - Items extracted from an ADR `Consequences` section map to `category: 'constraint'` but MUST default to **`enabled: false`** because ADR consequences are often commentary rather than enforceable implementation rules. Users may enable individual consequences manually.
3. **Inline Item Prefix Overrides**:
   - Within any section (or unheaded text), an item starting with an explicit tag such as `[Constraint]`, `Constraint:`, `[Edge Case]`, `Edge Case:`, `[Out of Scope]`, `Out of Scope:`, `[Requirement]`, `Requirement:` overrides the active section's category.
4. **List & Paragraph Splitting**:
   - Under a mapped section, each bullet (`-`, `*`, `•`, `<li>`) or numbered list item (`1.`, `1)`) produces one `SpecItem` with `sourceId` set to that document's `sourceId`.
   - If a mapped section contains no list items, non-empty paragraphs become `SpecItem` entries.
5. **Unheaded Jira Issue Fallback**:
   - If the Jira issue description contains no recognized headings, bullet/numbered lines in the description become `requirement` items (respecting inline prefix overrides); if no bullets exist, the Jira issue `summary` (plus non-empty description body) becomes `REQ-1`.
6. **Deduplication, 15-Item Active Cap & Deterministic IDs**:
   - Duplicate normalized `(category, description)` items across sources are deduplicated (keeping the first encountered source order).
   - At most **15** extracted items default to `enabled: true` (allocated in extraction order across non-`Consequences` items: Jira issue first, then explicit/discovered Confluence pages). Any remaining items beyond the 15th active item are retained in `items` with `enabled: false`, `autoDisabledCount` records the total auto-disabled items (overflow + ADR `Consequences`), and the Jira Issue Panel informs the user.
   - IDs are assigned deterministically in order per category: `REQ-1..N`, `CON-1..N`, `EDGE-1..N`, `OOS-1..N`, initializing `nextSeq` above the highest allocated index. Subsequent manual additions allocate using monotonic `nextSeq` (`REQ-<nextSeq>`, etc.) and increment `nextSeq` so IDs are never reused even if the highest-numbered item is deleted.
7. **Required Test Fixtures**:
   - `src/core/` unit tests MUST include deterministic extraction fixtures covering:
     - Jira issue with `Acceptance Criteria` + `Out of Scope` + inline `[Edge Case]` item,
     - Confluence PRD with `Requirements`, `Constraints`, `Edge Cases`, and `Out of Scope` sections,
     - Confluence ADR with `Decision` (`enabled: true`) and `Consequences` (`enabled: false`) mapped to `constraint`,
     - Overflow Confluence page (>15 checkable bullets) capping `enabled: true` at 15 and setting `autoDisabledCount`,
     - Unheaded Jira issue fallback producing `REQ-1`.

**Acceptance Criteria:**

1. **Initial Contract Build with Teamwork Graph**
   - **Given** a Jira issue `PROJ-101` with no saved `SpecContract`, one explicitly linked Confluence page, and Teamwork Graph returning an unlinked related ADR Confluence page,
   - **When** the SpecGate panel initializes or refreshes the contract for `PROJ-101`,
   - **Then** the Jira issue, explicit Confluence page, and Teamwork Graph-discovered Confluence page appear in `sources`, `discoveryMode` is `'teamwork_graph'`, and deterministic extraction populates `SpecItem` entries using only `requirement`, `constraint`, `edge_case`, and `out_of_scope`.

2. **Automatic Fallback to Explicit Links + CQL & Graceful Jira-Only Degradation**
   - **Given** a Jira issue `PROJ-102` where Teamwork Graph returns an error, permission denial, or empty related-node set,
   - **When** SpecGate builds or refreshes the `SpecContract`,
   - **Then** SpecGate does not fail the build; it automatically falls back to explicit Confluence links plus Confluence CQL search, sets `discoveryMode` to `'fallback_cql'` (or `'explicit_only'` if CQL returns no hits), and returns a valid `SpecContract`.
   - **Given** a Jira-only installation where Confluence is not connected or `requestConfluence` returns an error/authorization failure,
   - **When** SpecGate builds or refreshes the `SpecContract`,
   - **Then** SpecGate degrades gracefully to Jira-only deterministic extraction + manual editing, returns a valid `SpecContract` (`discoveryMode: 'explicit_only'`), persists `discoveryDiagnostics` (`confluenceAvailable: false`, status, and banner message), and renders a clear non-blocking banner in the Jira Issue Panel that **persists across panel reloads** (without falsely warning when Confluence is available and simply returns zero matching pages).

3. **Deterministic Extraction, ADR `Consequences` & 15-Item Active Cap**
   - **Given** a Jira issue and linked Confluence ADR/PRD yielding 20 checkable items including 2 ADR `Consequences` bullets,
   - **When** deterministic extraction runs in `src/core/`,
   - **Then** ADR `Decision` maps to `constraint` (`enabled: true`), ADR `Consequences` map to `constraint` with `enabled: false`, at most 15 items are `enabled: true`, the overflow items remain present with `enabled: false`, `autoDisabledCount` reflects the disabled count, and the UI notifies the user.

4. **Editing and Persisting the Spec Contract**
   - **Given** an existing `SpecContract` at `version: 1` for `PROJ-101`,
   - **When** a user adds an `edge_case` item, updates a `requirement` description, enables or disables an item, and saves the contract,
   - **Then** the persisted `SpecContract` reflects all edits, `version` increments to `2`, `updatedAt` updates, and reopening the panel loads `version: 2`.

---

### 3.2 Unified Diff Staging

**Observable Behavior:**
- All diff inputs pass through **one unified staging pipeline**:
  1. **Manual Paste**: User pastes unified diff text in the Jira Issue Panel and submits (`source: 'manual_paste'`).
  2. **One-Click Demo Scenario**: User clicks **Load Demo Scenario** in the Jira Issue Panel (`source: 'demo_scenario'`), which stages a matched sample contract, realistic sample diff, and sample audit together on the active Jira issue (see Section 3.3).
  3. **External IDE Push**: An IDE agent calls the Forge MCP tool `stage-diff` with `issueKey` and raw unified diff text (`source: 'mcp_ide'`).
- Before storage, the unified pipeline:
  - Normalizes git diff headers (`a/` and `b/` prefixes) to extract `StagedFileSummary[]`.
  - Strips lockfiles, binary file diff sections, and minified/single-line bloat hunks, recording removed paths in `strippedFiles`.
  - Truncates the sanitized diff to at most **180 KiB** (`184,320` UTF-8 bytes), setting `truncated: true` if any content was trimmed.
  - Persists `StagedDiff` in `@forge/kvs` with `source` and `stagedAt` timestamp.
- In the Jira Issue Panel, the staged diff card displays `source`, `stagedAt`, file count, byte size (`storedBytes` / `originalBytes`), any `strippedFiles`, and a prominent **truncation warning notice** whenever `truncated === true`.
- For Rovo Agent inspection, the default single-shot `get-staged-diff` returns one compact lockfile-stripped response capped at ~10–16 KiB; if the ceiling is hit, it returns `truncated: true` and `omittedFiles: [{ path, addedLines }]` (no silent truncation). Multi-call `get-diff-summary` + `get-diff-file(issueKey, filePath)` is used only if Spike 1.2 proves single-shot fails or truncates in Rovo.

**Acceptance Criteria:**

5. **Manual Paste Staging**
   - **Given** a valid unified diff pasted by a user in the Jira Issue Panel for `PROJ-101`,
   - **When** the user submits the staged diff,
   - **Then** `StagedDiff` is persisted with `source: 'manual_paste'`, a valid ISO-8601 `stagedAt` timestamp, parsed `files`, and `truncated: false` (when under 180 KiB).

6. **Lockfile & Binary Stripping**
   - **Given** an incoming unified diff containing changes to `src/app.js`, `package-lock.json`, `pnpm-lock.yaml`, and a binary image (`GIT binary patch`),
   - **When** the diff enters the unified staging pipeline from any source,
   - **Then** `src/app.js` remains in `diffText` and `files`, while `package-lock.json`, `pnpm-lock.yaml`, and the binary patch are absent from `diffText` and listed in `strippedFiles`.

7. **180 KiB Storage Cap & UI Truncation Notice**
   - **Given** a sanitized unified diff whose UTF-8 byte size exceeds `184,320` bytes (180 KiB),
   - **When** staged via the unified pipeline,
   - **Then** `storedBytes` is `<= 184,320`, `truncated` is `true`, `originalBytes` preserves the pre-sanitization size, storage succeeds without breaching Forge KVS's 240 KiB limit, and the Jira Issue Panel renders a visible truncation notice.

8. **Agent-Facing Single-Shot Diff Cap & No Silent Truncation**
   - **Given** a `StagedDiff` whose sanitized diff exceeds the ~10–16 KiB single-shot `get-staged-diff` agent ceiling,
   - **When** `get-staged-diff` is invoked,
   - **Then** the returned `diffText` stays within the agent ceiling, `truncated` is `true`, and `omittedFiles` lists every omitted `{ path, addedLines }` entry so no file omission is silent (and if Spike 1.2 falls back to multi-call chunking, `get-diff-file` caps single-file responses at `<= 16,384` UTF-8 bytes with `fileTruncated: true`).

---

### 3.3 Rovo Agent Audit (`SpecGate Auditor`) & One-Click Demo Scenario

**Observable Behavior:**
- The Jira Issue Panel provides:
  - An **Audit with SpecGate Auditor** button (when `rovo.isEnabled()` is `true`),
  - A single **Load Demo Scenario** button replacing separate sample buttons—staging a coherent, matched sample `SpecContract`, `StagedDiff` (via the unified pipeline), and `AuditReport` (validated through the shared deterministic validator, tagged `origin: 'sample'`) on **any** Jira issue so judges can evaluate SpecGate end-to-end without seeded data or Rovo availability,
  - A **permanent "Rovo not responding?" hint** (visible even when `rovo.isEnabled()` is `true`, because tenant-level `rovo.isEnabled()` can return `true` even when Rovo is inactive in Jira), guiding the user to **Load Demo Scenario** or IDE MCP **`submit-verification`**.
- When `rovo.isEnabled()` is `false`, the panel disables/replaces the Rovo launch control with an informative notice while keeping **Load Demo Scenario**, Spec Contract editing, Diff Staging, and MCP audit display functional.
- **Fresh Run Creation on Re-Audit**:
  - When `rovo.isEnabled()` is `true` and both an active `SpecContract` and a `StagedDiff` exist, clicking **Audit with SpecGate Auditor** FIRST invokes a backend resolver (`start-audit-run`) to allocate a fresh `runId` bound to `(issueKey, contractVersion, diffStagedAt, origin: 'rovo')` and set it as the active run, BEFORE calling `rovo.open()` with `issueKey` and `runId` context.
  - Because `runId` is fresh, clicking **Audit with SpecGate Auditor** again after an earlier audit resets `remainingItemIds` to all active contract items instead of merging into the prior run.

#### 3.3.1 `SpecGate Auditor` Agent Contract (`rovo:agent` + `modules.action`)

- **Agent Name**: `SpecGate Auditor`
- **Rovo Actions** (all primitive `string` inputs):
  1. `get-spec-contract` (`issueKey: string`) — returns the active enabled `SpecItem[]` and `contractVersion`.
  2. `get-staged-diff` (`issueKey: string`) — default single-shot diff action returning compact lockfile-stripped `diffText` (~10–16 KiB cap), `files[]`, `truncated`, and `omittedFiles: [{ path, addedLines }]`. *(Only if Spike 1.2 proves single-shot fails/truncates: fall back to `get-diff-summary` + `get-diff-file(issueKey, filePath)`.)*
  3. `submit-audit` (`payload: string`) — listed **ONLY** on `SpecGate Auditor` (never on `rovo:mcp`); tags `origin: 'rovo'`, resolves the active `runId` (or creates one if none exists for the current contract/diff, snapshotting `itemIds` on `audit-meta`), writes each validated item verdict to its independent per-item key (`audit:<issueKey>:<runId>:<itemId>`), and returns the recomputed `submittedItemIds`, `remainingItemIds`, and `counts` (or `SchemaErrorResponse` with `retryHint`).
- **Prompt & Verdict Rules**:
  - `Satisfied`:
    - For `requirement` / `constraint` / `edge_case`: code implements/enforces the item; MUST cite `filePath` and a single short added line (`snippet`).
    - For `out_of_scope`: staged diff does not touch the excluded area; omit citation.
  - `Drifted`: code partially addresses, diverges from, or omits the spec item. If code evidence exists, cite one short added line; if absent, omit `filePath` and `snippet`. **Never** mark an item `Drifted` if its target file was in `omittedFiles` and could not be inspected.
  - `Conflict`: code contradicts the item or violates an `out_of_scope` item; MUST cite `filePath` and a single short added line (`snippet`).
  - `Unverified Evidence` (omitted-file block): if `get-staged-diff` returned `truncated: true` and evaluating an item depends on files listed in `omittedFiles`, mark that item as `Unverified Evidence` (never `Drifted`) with a reason noting the omitted file.
  - **Batching**: Submit **3–5 items per `submit-audit` call** and repeat until `remainingItemIds` is empty.
  - **Snippet Discipline**: Cite **one short added line (`12–120` characters, meaningful non-punctuation code)** copied verbatim (case-sensitive) from the `+` line in `get-staged-diff`, **without** leading `+` or `-` markers; do not supply guessed `lineRange`.
  - **Terse Reason Discipline**: Keep `reason` concise (**<= 160 characters**) to prevent mid-generation JSON truncation.

**Acceptance Criteria:**

9. **Rovo Availability Guard & Permanent Fallback Hint**
   - **Given** a Jira context where `rovo.isEnabled()` returns `false` OR returns `true` at the tenant level while Rovo is inactive in Jira,
   - **When** the SpecGate Jira Issue Panel renders,
   - **Then** `rovo.open()` is never called automatically when `isEnabled()` is `false`, a clear unavailable notice is shown when disabled, and a permanent `"Rovo not responding?"` hint pointing to **Load Demo Scenario** and MCP `submit-verification` is always visible.

10. **Fresh Run Allocation Before Launching SpecGate Auditor (Re-Audit Safe)**
    - **Given** `PROJ-101` already completed an earlier `rovo` audit for `(contractVersion: 1, diffStagedAt: T1)` and `rovo.isEnabled()` is `true`,
    - **When** the user clicks **Audit with SpecGate Auditor** again,
    - **Then** the panel calls the backend resolver to create a new `runId` before calling `rovo.open()`, and `remainingItemIds` for that new run contains all enabled contract items rather than returning empty from the old run.

11. **One-Click Load Demo Scenario on Any Issue**
    - **Given** any Jira issue `ANY-999` with no pre-existing contract, diff, or audit,
    - **When** the user clicks **Load Demo Scenario**,
    - **Then** SpecGate stages a matched sample `SpecContract`, processes the sample `StagedDiff` through the unified pipeline (`source: 'demo_scenario'`), validates the matched sample audit through the shared deterministic validator (`origin: 'sample'`), and displays a coherent verified report (including `Satisfied`, `Drifted`, `out_of_scope` `Satisfied`, and `Conflict` examples) ready for Human Sign-Off.

12. **Incremental Parallel-Safe Batch Merging & Actionable Retry Error**
    - **Given** an active `SpecContract` with 6 enabled items (`REQ-1..3`, `CON-1..2`, `EDGE-1`) and `SpecGate Auditor` issues two parallel `submit-audit` calls carrying 3 items each for the active `runId`,
    - **When** each call writes its verdicts to independent `audit:<issueKey>:<runId>:<itemId>` keys,
    - **Then** neither batch overwrites the other, reading the `AuditReport` assembles all 6 items with `remainingItemIds: []`; if a batch payload is malformed JSON, the backend returns a `SchemaErrorResponse` whose `retryHint` lists `remainingItemIds` and instructs retrying with 1–3 items and shorter reasons.

13. **Primitive Action Input & Fence Stripping**
    - **Given** `submit-audit` receives a primitive `string` payload wrapped in ```` ```json ... ``` ```` markdown fences,
    - **When** the backend processes the action input,
    - **Then** the fences are stripped prior to `JSON.parse`, schema validation runs, and on valid structure the batch proceeds to deterministic evidence validation with `origin: 'rovo'`.

---

### 3.4 Deterministic Evidence Validation

**Observable Behavior:**
- `submit-audit` (`origin: 'rovo'`), `submit-verification` (`origin: 'ide-self-audit'`), and **Load Demo Scenario** (`origin: 'sample'`) all call **one shared deterministic backend validation function** against the active `SpecContract` (enabled items) and `StagedDiff`.
- **Preprocessing**:
  - Normalize `filePath` by stripping leading `a/` or `b/` git diff prefixes.
  - Strip leading `+` or `-` diff markers (per line) from `snippet` before whitespace normalization (collapsing consecutive whitespace to single spaces and trimming).
  - Ignore any client-supplied `lineRange`.
- **Non-Trivial Case-Sensitive Line Matching & Backend `lineRange` Computation**:
  - A non-empty `snippet` MUST have length **>= 12 characters** and contain at least **6 alphanumeric characters** (`[A-Za-z0-9]`). Trivial snippets (e.g., `"}"`, `"return;"`, `"true"`) fail validation even if found in a hunk.
  - Locate the cited `filePath` in `StagedDiff`.
  - Parse each hunk's new-file start line from `@@ -oldStart,oldCount +newStart,newCount @@` and track exact new-file line numbers for every added (`+`) line.
  - Match the normalized `snippet` as a **case-sensitive** substring against **individual added (`+`) lines** in that file's hunks (and across consecutive added lines if multi-line).
  - On match, compute `lineRange` deterministically from the matched new-file line number(s) (e.g., `'L42'` or `'L42-L44'`). On non-match or no-citation items, set `lineRange: null`.
- **Verdict- and Category-Dependent Validation Matrix**:
  - **Coverage & Omitted-File Check**: On `AuditReport` read, evaluate every item ID from the run's snapshotted `itemIds` (or active `SpecItem`s). Any item missing a verdict key under `audit:<issueKey>:<runId>:<itemId>` is surfaced as `proposedVerdict: 'Missing'`, `verdict: 'Unverified Evidence'`, `evidenceValid: false`, `confirmationRequired: false`, `lineRange: null`, and `validationError` noting missing coverage. Any item submitted with `proposedVerdict: 'Unverified Evidence'` (such as an item blocked by `omittedFiles` in a truncated `get-staged-diff` response) is preserved deterministically as `verdict: 'Unverified Evidence'`, `evidenceValid: false`, `lineRange: null`.
  - **`requirement` / `constraint` / `edge_case`**:
    - `Satisfied` or `Conflict`: valid `filePath` AND non-trivial case-sensitive added-line `snippet` are **required**. If either fails or is empty -> downgrade to `Unverified Evidence` (`evidenceValid: false`, `lineRange: null`).
    - `Drifted`: `filePath` and `snippet` are **optional**.
      - If omitted/empty -> preserve `verdict: 'Drifted'`, `evidenceValid: true`, `confirmationRequired: true`, `displayStatus: 'Drifted (absence, human to confirm)'`, `lineRange: null`.
      - If provided -> validate `filePath` and `snippet`; if valid, preserve `Drifted` with computed `lineRange` and `confirmationRequired: false`; if invalid, downgrade to `Unverified Evidence`.
  - **`out_of_scope`**:
    - `Satisfied`: means nothing touched the excluded area -> **no citation required**.
      - If omitted/empty -> preserve `verdict: 'Satisfied'`, `evidenceValid: true`, `confirmationRequired: true`, `displayStatus: 'Satisfied (no changes detected, human to confirm)'`, `lineRange: null`.
      - If a citation IS provided -> validate it (downgrade to `Unverified Evidence` if invalid).
    - `Conflict`: violation of an out-of-scope boundary -> valid `filePath` AND non-trivial added-line `snippet` are **required**. Failure downgrades to `Unverified Evidence`.
    - `Drifted`: follows the optional-citation `Drifted` rule above.

**Acceptance Criteria:**

14. **Valid Single-Line Citation with Stripped `+` Marker & Computed `lineRange`**
    - **Given** a `StagedDiff` with `src/auth/token.js` hunk `@@ -10,2 +10,3 @@` where line 12 is `+  const ttlSeconds = 900;`, and an audit item citing `filePath: "src/auth/token.js"`, `snippet: "+ const   ttlSeconds = 900;"`, and a hallucinated `lineRange: "L999"`,
    - **When** deterministic evidence validation runs,
    - **Then** the leading `+` is stripped, whitespace normalization matches individual added line 12 (length >= 12, >= 6 alphanumeric, case-sensitive), `evidenceValid` is `true`, and `lineRange` is computed as `'L12'` (ignoring `'L999'`).

15. **Trivial or Case-Mismatched Snippets Rejected**
    - **Given** a `Satisfied` submission citing `snippet: "return;"` (too short / < 6 alphanumeric) OR `snippet: "const TTLSECONDS = 900;"` (case mismatch against `const ttlSeconds = 900;`),
    - **When** deterministic evidence validation runs,
    - **Then** validation fails and downgrades `verdict` to `'Unverified Evidence'` with a `validationError` stating the length/alphanumeric or case-sensitive mismatch.

16. **`Drifted` Without Citation Preserved for Human Confirmation**
    - **Given** a `requirement` item `REQ-2` submitted with `verdict: "Drifted"` and empty `filePath` and `snippet` because the feature was omitted from the diff,
    - **When** deterministic evidence validation runs,
    - **Then** `verdict` remains `'Drifted'` (NOT `'Unverified Evidence'`), `displayStatus` is `'Drifted (absence, human to confirm)'`, `confirmationRequired` is `true`, and `lineRange` is `null`.

17. **`Drifted` With Invalid Citation Downgraded**
    - **Given** a `requirement` item `REQ-2` submitted with `verdict: "Drifted"` and a non-empty `filePath: "src/missing.js"` not in `StagedDiff`,
    - **When** deterministic evidence validation runs,
    - **Then** `verdict` is downgraded to `'Unverified Evidence'`, `evidenceValid` is `false`, and `validationError` identifies the invalid citation.

18. **`out_of_scope` Absence `Satisfied` vs `Conflict`**
    - **Given** an `out_of_scope` item `OOS-1` ("Do not modify billing webhooks"),
    - **When** an audit submits `verdict: "Satisfied"` with empty `filePath` and `snippet`, **Then** `verdict` remains `'Satisfied'`, `confirmationRequired` is `true`, `displayStatus` is `'Satisfied (no changes detected, human to confirm)'`, and `lineRange` is `null`;
    - **When** an audit submits `verdict: "Conflict"` without a valid non-trivial added-line citation, **Then** `verdict` is downgraded to `'Unverified Evidence'`.

19. **Hallucinated File Path or Context/Deleted Snippet Downgraded**
    - **Given** a `Satisfied` or `Conflict` submission citing a `filePath` not in `StagedDiff.files`, OR a `snippet` appearing only in deleted (`-`) or unchanged context lines rather than added (`+`) lines,
    - **When** deterministic evidence validation runs,
    - **Then** `verdict` is downgraded to `'Unverified Evidence'`, `evidenceValid` is `false`, `lineRange` is `null`, and `validationError` describes the mismatch.

20. **Channel-Enforced Origin Tagging**
    - **Given** submissions arriving via `submit-audit` (`rovo:agent`), `submit-verification` (`rovo:mcp`), and **Load Demo Scenario** (UI action),
    - **When** each passes through the shared validation function,
    - **Then** the resulting `AuditReport.origin` is `'rovo'`, `'ide-self-audit'`, and `'sample'` respectively, regardless of any payload field.

---

### 3.5 Human Sign-Off & Jira Traceability Write-Back

**Observable Behavior:**
- Once an `AuditReport` exists for the issue, a human reviewer in the Jira Issue Panel can submit a **Human Sign-Off** (`approved` or `changes_requested`) with a reviewer `note`.
- `signedOffBy` MUST be populated strictly from the Forge backend invocation context (`context.accountId`), never from frontend/client arguments.
- `manifest.yml` MUST declare the Jira comment-write permission scope (e.g., `write:jira-work`) required to write the traceability comment on the issue.
- **Unresolved Warning Note Requirement**: When `decision === 'approved'` and the evaluated `AuditReport` contains any unresolved `Conflict` (`counts.Conflict > 0`) or `Unverified Evidence` (`counts['Unverified Evidence'] > 0`, including missing coverage), the reviewer MUST provide a non-empty explanatory `note` (rejecting empty/whitespace-only notes with `SCHEMA_VALIDATION_ERROR`). Approving with zero conflicts/unverified items or submitting `changes_requested` accepts an optional note.
- **Stale Audit Rejection**: Sign-Off MUST bind strictly to `auditReport.contractVersion` and `auditReport.diffStagedAt` (never silently stamping current `contract.version` / `stagedDiff.stagedAt` onto an older audit). If the latest `AuditReport` is stale relative to the current `SpecContract.version` or `StagedDiff.stagedAt`, the backend rejects sign-off with `STALE_AUDIT` and instructs re-running the audit first.
- Submitting Sign-Off:
  1. Persists `SignOffRecord` in `@forge/kvs` linked to `issueKey`, `auditId`, `auditOrigin`, `auditReport.contractVersion`, and `auditReport.diffStagedAt`.
  2. Computes an optional compact `verificationReceipt` (canonical SHA-256 fingerprints of contract and staged diff) as a traceability aid.
  3. Posts a formatted traceability comment onto the Jira issue containing:
     - Sign-off decision (`APPROVED` or `CHANGES REQUESTED`), reviewer, and timestamp
     - Spec Contract version and source summary
     - Staged diff source, `stagedAt`, and truncation indicator
     - Audit origin (`rovo`, `ide-self-audit`, or `sample` clearly labeled), audit timestamp, and verdict counts (`Satisfied`, `Drifted`, `Conflict`, `Unverified Evidence`)
     - Reviewer note (if provided) and verification fingerprint summary (when present)
  4. Stores the posted `jiraCommentId` on `SignOffRecord`.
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

23. **Stale State Detection & Stale Sign-Off Rejection**
    - **Given** `PROJ-101` has an `AuditReport` and `SignOffRecord` bound to `contractVersion: 1` and `diffStagedAt: T1`,
    - **When** a new diff is staged (`T2`) or the contract is saved (`version: 2`),
    - **Then** the Jira Issue Panel flags the existing audit and sign-off as stale relative to the current contract/diff, and any attempt to submit a new Human Sign-Off against the stale audit is rejected with `code: 'STALE_AUDIT'` without posting a Jira comment.

28. **Explanatory Reviewer Note Required When Approving Unresolved Conflicts or Unverified Evidence**
    - **Given** `PROJ-101` has a current `AuditReport` with `counts.Conflict > 0` OR `counts['Unverified Evidence'] > 0`,
    - **When** a reviewer submits Human Sign-Off with `decision: "approved"` and an empty/whitespace-only `note`,
    - **Then** the backend rejects the request with `code: 'SCHEMA_VALIDATION_ERROR'` and posts no Jira comment; when the reviewer supplies a non-empty explanatory `note` (or selects `decision: "changes_requested"`), Sign-Off proceeds normally and records `unresolvedWarningsAtSignOff`.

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
     - Behavior: Validates payload schema, starts a fresh `runId` if `newRun: true` (or no active run matches the current contract/diff), persists each validated item verdict to `audit:<issueKey>:<runId>:<itemId>`, tags `origin: 'ide-self-audit'`, and returns the assembled `AuditReport` (or `SchemaErrorResponse` with `retryHint` on invalid input or missing contract/diff).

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

### 3.7 Bitbucket Push-to-Verification Integration (V5 — Compatibility-Gated)

> **Verified Platform Constraint:** SpecGate's deployed app (`app.id: ari:cloud:ecosystem::app/843d231a-f5d4-4ee7-b358-326bf7db3d07`) uses **single-site required-app compatibility** (`jira.required: true`, `confluence.required: false`). Per official Atlassian Forge docs, single-site multi-app compatibility supports **only Jira and Confluence**; subscribing to `avi:bitbucket:push:repository` and calling `api.asApp().requestBitbucket(...)` requires installing onto a **Bitbucket shared team workspace**, which requires either a separate Bitbucket-compatible Forge app or **Forge Global Apps (EAP)** (optional-only links — irreversible once deployed). Per V5 §1–§2, SpecGate does **not** migrate compatibility or alter production scopes/manifest for this app ID. Pure domain logic, Forge client/service/handler modules, explicit repository connection management, `bitbucket_push` provenance, and the Jira Issue Panel **Repository Activity** experience are implemented cleanly without enabling the live trigger in `manifest.yml`.

#### `BitbucketRepoConnection` (`bb-repo-index` / `bb-repo:<workspaceUuid>:<repoUuid>`)
| Field | Type | Description |
| :--- | :--- | :--- |
| `workspaceUuid` | `string` | Bitbucket workspace UUID (e.g., `{4c16a397-...}`). |
| `workspaceSlug` | `string \| null` | Workspace slug where available. |
| `repositoryUuid` | `string` | Bitbucket repository UUID (e.g., `{15a31549-...}`). |
| `repositorySlug` | `string` | Repository slug. |
| `displayName` | `string` | Human-readable repository display name. |
| `url` | `string \| null` | Canonical Bitbucket repository URL. |
| `status` | `'connected' \| 'disconnected' \| 'permission_missing'` | Explicit connection status. |
| `connectedAt` | `string` | ISO-8601 UTC timestamp. |
| `connectedBy` | `string \| null` | Atlassian account ID of the Jira user who configured the connection. |

#### `BitbucketPushProvenance`
| Field | Type | Description |
| :--- | :--- | :--- |
| `workspaceUuid` | `string` | Workspace UUID from verified connected repo. |
| `repositoryUuid` | `string` | Repository UUID from verified connected repo. |
| `repositorySlug` | `string` | Repository slug. |
| `branch` | `string` | Git branch ref name. |
| `beforeSha` | `string \| null` | Push `before` SHA (null when branch created or omitted). |
| `afterSha` | `string \| null` | Push `after` SHA (null on deletion). |
| `commitHashes` | `string[]` | Ordered commit SHAs in the push. |
| `commitMessages` | `string[]` | Commit messages (truncated flag respected). |
| `actor` | `string \| null` | Bitbucket actor display name or account ID. |
| `pushTimestamp` | `string` | ISO-8601 event timestamp. |
| `commitUrl` | `string \| null` | Link to view the commit/push in Bitbucket. |
| `forced` | `boolean` | Whether push was forced. |
| `created` | `boolean` | Whether branch was newly created. |
| `closed` | `boolean` | Whether branch was deleted. |
| `truncatedCommits` | `boolean` | Whether the event commit list was truncated. |
| `diffSpec` | `string \| null` | Bitbucket REST v2 diff spec used (`after` for single commit vs `${after}..${before}` with `topic=false` for multi-commit). |

#### `BitbucketActivityState` (`bb-activity:<issueKey>`)
Tracks `status` across: `'waiting'`, `'push_detected'`, `'fetching_diff'`, `'sanitizing_diff'`, `'diff_staged'`, `'ready_for_audit'`, `'audit_running'`, `'audit_complete'`, `'audit_attention_required'`, `'unmatched_issue'`, `'permission_missing'`, `'diff_unavailable'`, `'older_push_ignored'`, `'files_omitted'`, plus latest push provenance, diff summary, error explanation, and `updatedAt`.

#### Bitbucket Push Acceptance Criteria (`AC29`–`AC34`)

29. **Explicit Repository Authorization**
    - **Given** a `avi:bitbucket:push:repository` event arrives for a repository UUID not present in connected repositories (`status === 'connected'`),
    - **When** push processing runs,
    - **Then** the push is rejected without fetching a diff or staging anything against any Jira issue.

30. **Deterministic Issue Resolution (Branch Preferred, Ambiguity Blocked)**
    - **Given** a valid push event on branch `feature/KAN-123-user-auth` with commits referencing `KAN-123`,
    - **When** issue resolution runs,
    - **Then** it resolves unambiguously to `KAN-123` (verifying issue existence via Jira API); if multiple distinct Jira keys appear in a push (e.g., `KAN-123` and `KAN-456` with no unambiguous branch key, or conflicting keys across commits), the push is recorded as **ambiguous** and **never** stages a mixed push against an arbitrary issue; if no key is found, an unmatched diagnostic is recorded.

31. **Bitbucket Diff Spec Direction & Special Push Events**
    - **Given** a single-commit push (`commits.length === 1`) or missing `before`,
    - **When** the diff spec is constructed,
    - **Then** single-commit `spec` is `<afterSha>` (compared against first parent); multi-commit push with `before` and `after` uses **`<afterSha>..<beforeSha>` with `topic=false`** (Bitbucket REST v2 order, opposite of `git diff`); branch creation with no baseline (`created: true`, no `before`, >1 or unknown baseline) does NOT fabricate a baseline; branch deletion (`closed: true`) does NOT fetch a diff or overwrite staged code; forced pushes are recorded cleanly.

32. **Event Idempotency & Delayed-Push Protection**
    - **Given** a push event is delivered twice (same event fingerprint) OR an older event timestamp arrives after a newer staged Bitbucket push on the same repository/branch,
    - **When** push processing runs,
    - **Then** duplicate events are ignored idempotently, older events record status `'older_push_ignored'` without overwriting the newer `StagedDiff`, and event idempotency remains completely independent of audit `runId` / `audit-latest`.

33. **Unified Staging, Auto-Stage Only & No Automatic Approvals**
    - **Given** a valid push diff is retrieved for an existing Jira issue `KAN-123`,
    - **When** push processing stages the diff,
    - **Then** the raw diff passes through `stageUnifiedDiff` (`source: 'bitbucket_push'`, lockfile/binary stripping, 180 KiB cap, `bitbucketProvenance`), updates `bb-activity:KAN-123` to `'ready_for_audit'` (or `'files_omitted'` when truncated), marks prior audit/sign-off stale, and **never** creates AI verdicts, opens Rovo from the background, or auto-approves Sign-Off.

#### Verification Receipt (`bitbucket_push` / `bitbucket_pipeline` Provenance)

34. **Verification Receipt Binds `bitbucket_push` Provenance & Snapshot**
    - **Given** a `StagedDiff` with `source: 'bitbucket_push'` (or `'bitbucket_pipeline'`) and `bitbucketProvenance`,
    - **When** `fingerprintStagedDiff` / `buildVerificationReceipt` runs,
    - **Then** the receipt hashes the exact staged diff snapshot and records `source`, returning `null` hashes if contract/diff does not match the audited snapshot.

---

### 3.8 Bitbucket Cloud Pipelines Ingestion (V6 — Stage 1)

> **Architecture Boundary:** Bitbucket Cloud Pipelines acts as an Atlassian-managed inbound CI producer sending cumulative feature-branch diffs over HTTPS to a **`static`** Forge Web Trigger (`urlFormat: v2`, `response.type: static`). Zero `permissions.external.fetch`, zero dynamic web triggers, zero external servers/proxies/databases, zero Bitbucket product compatibility changes, and zero new manifest scopes are introduced. Stage 2 (automatic Rovo execution via Jira Automation) is explicitly out of scope until Stage 1 passes live Bitbucket Cloud verification.

#### Connection Secret Storage (`@forge/kvs` Secret Store)
- Per-repository webhook HMAC secrets are stored strictly via `kvs.setSecret()` / `kvs.getSecret()` / `kvs.deleteSecret()` under `bb-secret:<workspaceUuid>:<repositoryUuid>` (tenant-isolated to the Forge app installation).
- Repository connection records (`bb-repo-index`) persist **only** `secretConfigured: boolean` and `secretUpdatedAt: string | null`—never the secret value.
- Connecting, rotating, or disconnecting a repository requires server-side verification via `GET /rest/api/3/mypermissions` (`api.asUser().requestJira`, NO `asApp()` fallback, using existing `read:jira-work` scope) confirming Jira global `ADMINISTER` or project-level `ADMINISTER_PROJECTS`. Client-supplied admin flags are never trusted.
- Disconnecting a repository deletes its encrypted secret from the KVS Secret Store.

#### Static Web Trigger & Inbound Payload Contract
- **Endpoint**: `modules.webtrigger` (`key: specgate-bitbucket-pipeline`, `urlFormat: v2`, `response.type: static`, predeclared outputs: `accepted` 202, `unauthorized` 401, `invalid` 400, `too-large` 413, `conflict` 409, `failed` 500).
- **Method & Content-Type**: `POST` with `Content-Type: application/json` only.
- **Ingress Size Cap**: Serialized raw request body `<= 4,194,304` UTF-8 bytes (4 MiB, safely under Forge's 5 MB platform limit).
- **Headers** (matched case-insensitively across Forge header string arrays):
  - `X-SpecGate-Timestamp`: ISO-8601 UTC or Unix epoch timestamp within a bounded **5-minute** window.
  - `X-SpecGate-Signature`: `sha256=<64-hex>` computed as `HMAC-SHA256(secret, timestamp + "." + rawRequestBody)` and verified with `crypto.timingSafeEqual`.
- **Payload Fields**: `eventType` (`"bitbucket.pipeline.push"`), `eventId`, `workspaceUuid`, `repositoryUuid`, `repositorySlug`, `branch` (`feature/*`), `baseSha`, `headSha`, `commitShas`, `commitMessages`, `commitCount`, `author`, `committedAt`, `pipelineBuildNumber`, `diffBytes`, `diffText`, plus optional `forcePush` / `rebased` flags. Client-supplied `issueKey` values are never trusted for routing or authorization.

#### Bitbucket Pipeline Ingestion Acceptance Criteria (`AC35`–`AC42`)

35. **Static Web Trigger & `Runs on Atlassian` Preservation**
    - **Given** the SpecGate manifest declares the inbound pipeline web trigger,
    - **When** `forge lint` and `forge eligibility` run,
    - **Then** the trigger uses `urlFormat: v2` and `response.type: static` with predeclared outputs only, zero `permissions.external.fetch`, zero Bitbucket compatibility changes, zero `read:repository:bitbucket` scope, and the app remains `Runs on Atlassian` eligible.

36. **Encrypted Secret Store & Server-Side Admin Enforcement**
    - **Given** an authenticated user invokes `connectBitbucketRepo`, `rotateBitbucketRepoSecret`, or `disconnectBitbucketRepo`,
    - **When** the resolver runs,
    - **Then** Jira permissions (`ADMINISTER` or project `ADMINISTER_PROJECTS`) are verified server-side via `api.asUser().requestJira` (never trusting client flags); secrets are written exclusively via `kvs.setSecret()`, deleted on disconnect via `kvs.deleteSecret()`, never persisted in ordinary KVS, never logged, never placed in errors, and never returned in panel state (only `secretConfigured` boolean is exposed).

37. **HMAC-SHA256 Authentication & Replay Protection Before Any Persistence**
    - **Given** an incoming web trigger request is non-POST, wrong content-type, missing auth headers, expired outside ±5 minutes, tampered after signing, signed with an invalid/wrong-length signature, or targeting an unconnected/missing-secret repository,
    - **When** the handler processes the request,
    - **Then** verification computes HMAC over the exact **raw** request body (`timestamp + "." + rawBody`) using `crypto.timingSafeEqual`, rejects immediately with `unauthorized` (401) or `invalid` (400), logs neither secrets nor signatures nor raw diffs, and performs **zero** KVS writes.

38. **Strict Pipeline Payload Schema & Repository UUID Allowlisting**
    - **Given** an authenticated request carries an unsupported `eventType`, invalid UUIDs, slug-only match with mismatched UUID, non-feature branch (e.g., `main`), invalid SHAs, empty metadata, mismatched/invalid diff, or exceeds 4 MiB,
    - **When** schema validation runs,
    - **Then** the request is rejected with `invalid` (400) or `too-large` (413) before any diff is staged.

39. **Cumulative Feature-Branch Diff & Unambiguous Issue Resolution**
    - **Given** a multi-commit `feature/*` branch payload computed from merge-base against the target base branch,
    - **When** `resolvePushIssueKey` runs using validated branch and commit metadata (ignoring any client-supplied `issueKey`),
    - **Then** an unambiguous key is verified against Jira and staged; unmatched or multi-key ambiguous pushes are logged as diagnostics (`bb-unmatched:*`) and return `conflict` (409) without staging against any unrelated or arbitrary ticket.

40. **Pipeline Idempotency, Ancestry-Aware Ordering & Force-Push Handling**
    - **Given** a duplicate `eventId`, a delayed older snapshot, a concurrent/out-of-order push with unprovable ordering, or a force push/rebase (`forcePush: true` / `rebased: true`),
    - **When** ingestion checks ordering independently of `audit-latest`,
    - **Then** duplicates return `accepted` (202) idempotently without restaging; strictly older snapshots are recorded as `older_push_ignored` (`conflict`, 409) without overwriting newer staged state; descendant snapshots whose `commitShas` include the currently staged `afterSha` are promoted; force pushes/rebases or uncertain ordering do **not** silently overwrite staged state and surface `requires_human_review` (`conflict`, 409).

41. **Unified Diff Staging with `bitbucket_pipeline` Provenance & Stale Transition**
    - **Given** an accepted pipeline push for `KAN-123`,
    - **When** `stageUnifiedDiff` executes,
    - **Then** lockfiles/binaries/minified blobs are stripped, the 180 KiB cap & 200 KiB guard apply, `StagedDiff.source` is set to `'bitbucket_pipeline'` (keeping `'bitbucket_push'` reserved for native Bitbucket events), `bitbucketProvenance` is persisted, `bb-activity:KAN-123` updates to `'ready_for_audit'` (or `'files_omitted'` when truncated), prior audits and sign-offs become stale, and **no** AI verdicts or automatic approvals are created.

42. **Jira Repository Activity UI & Audit Latest Push Flow**
    - **Given** a `bitbucket_pipeline` push is staged for `KAN-123`,
    - **When** the developer opens the Jira Issue Panel,
    - **Then** Repository Activity displays connection/secret status, branch, SHA, commit count, author, timestamp, changed files/lines, staging/truncation/audit/sign-off status, honest activity states without misleading green success states, safe Bitbucket links, and an **Audit Latest Push** button that reuses `startAuditRun()` + `rovo.open()`.

---

## 4. Build Priorities

| Priority | Scope | Notes |
| :--- | :--- | :--- |
| **P0** | `3.1` Jira-issue deterministic extraction, manual add/edit/save (AC3, AC4, monotonic `nextSeq`), ADR `Consequences` & 15-item cap, explicit Confluence links, and graceful Jira-only degradation with non-blocking banner when `requestConfluence` fails<br>`3.2` Diff Staging (manual paste, 180 KiB storage cap, single-shot `get-staged-diff` ~10–16 KiB agent cap with `omittedFiles`)<br>`3.4` Deterministic Evidence Validation (verdict/category rules, separate action keys, backend-computed `lineRange`, non-trivial case-sensitive line matching, per-item KVS storage `audit:<issue>:<run>:<itemId>` + `itemIds` snapshot)<br>`3.3` Rovo Agent Audit (`SpecGate Auditor`, `start-audit-run` fresh `runId`, **Load Demo Scenario**, permanent `"Rovo not responding?"` hint)<br>`3.5` Human Sign-Off & Jira Traceability Write-Back (AC23 stale detection, invocation-context `signedOffBy`, comment-write scope) | Core end-to-end demo and test-first slice (`src/core/` diff parser & evidence validator first). |
| **P1** | `3.1` Confluence CQL fallback discovery<br>`3.6` Forge MCP Exposure (`get-spec-contract`, `stage-diff`, `submit-verification`) + Jira Cloud MCP identity verification | Enables CQL discovery fallback and external IDE workflow (`ide-self-audit`). |
| **P2** | `3.1` Teamwork Graph discovery for related-but-unlinked specs | Layers Teamwork Graph discovery on top of P0/P1 extraction and fallback. |
