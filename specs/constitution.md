# SpecGate Constitution

This document codifies the immutable architectural, platform, security, and process constraints for **SpecGate** (`specgate-forge`). Every specification, design decision, implementation file, and test suite MUST comply with these rules.

---

## 1. 100% Pure Forge & "Runs on Atlassian" Compliance

- SpecGate MUST execute exclusively within the Atlassian Forge platform (`Runs on Atlassian` eligible).
- **Zero external servers**: No self-hosted backends, proxies, webhooks to external infrastructure, or third-party databases.
- **Zero external egress**: `manifest.yml` MUST NOT declare `permissions.external.fetch` (nor any external network egress permissions).
- **Zero Forge LLM API calls**: SpecGate MUST NOT call `@forge/llm` or invoke external model APIs from backend resolvers or functions. All AI-assisted auditing runs natively through Atlassian Rovo (`rovo:agent` / `rovo:action`) or through an authenticated external IDE agent via Forge MCP (`rovo:mcp`).
- Persistence MUST use Atlassian Forge Key-Value Storage (`@forge/kvs`) and native Jira/Confluence platform APIs.
- Spec Contract extraction from Jira/Confluence sources MUST be 100% deterministic (heading/label/list parsing), requiring zero LLM calls.

---

## 2. Primitive Inputs, Incremental Submissions & Defensive Parsing

- Every Forge `action` (for Rovo Agent actions and `rovo:mcp` tool inputs) MUST accept only primitive input types (`string`, `number`, `boolean`) at the manifest/interface boundary—specifically `string` for structured JSON payloads.
- Before calling `JSON.parse` on any serialized payload string, the backend MUST strip surrounding markdown code fences (e.g., ```` ```json ... ``` ```` or ```` ``` ... ``` ````) and surrounding whitespace.
- Every input payload MUST be validated against an explicit schema after parsing.
- Invalid JSON or schema violations MUST return a structured error object (containing an error code, human-readable message, field-level/schema diagnostics, and an actionable retry hint instructing the agent to submit smaller batches with terse reasons) rather than throwing an unhandled runtime exception or silently coercing malformed data.
- Audit submissions MUST support incremental batching (recommended **3–5 items** per call) merged into an audit keyed by `(issueKey, contractVersion, diffStagedAt, origin)` so Rovo output-length truncation does not invalidate an entire audit.

---

## 3. Diff Storage Hygiene, Storage Cap & Agent-Facing Read Cap

- Forge Key-Value Storage enforces a strict **240 KiB** per-value limit.
- All diffs entering the unified staging pipeline MUST be sanitized before persistence:
  - Strip lockfiles (e.g., `package-lock.json`, `yarn.lock`, `pnpm-lock.yaml`, `Cargo.lock`, `poetry.lock`, `Gemfile.lock`, `composer.lock`, `go.sum`, `Pipfile.lock`, `bun.lockb`, `bun.lock`).
  - Strip binary file diff blocks and minified/generated single-line bloat hunks.
- The sanitized diff payload stored in `@forge/kvs` MUST be capped at **180 KiB** (`184,320` UTF-8 bytes) to preserve a safe margin under the 240 KiB per-value limit alongside metadata.
- Truncation MUST occur cleanly (preserving complete metadata and recording `truncated: true`, byte counts, and stripped file summaries) and MUST surface a clear truncation notice in the Jira Issue Panel UI.
- **Agent-facing diff cap**: Rovo Agent actions MUST NOT dump the full 180 KiB diff in a single response. Agents MUST inspect diffs incrementally via `get-diff-summary` (file list and line counts) and `get-diff-file(issueKey, filePath)` capped at **16 KiB** (`16,384` UTF-8 bytes) per file response.

---

## 4. Deterministic Backend Evidence Validation

- **Never trust an LLM to verify its own citations or line numbers.**
- Every audit submission—whether from the `SpecGate Auditor` Rovo Agent (`submit-audit` -> `origin: 'rovo'`), an external IDE via MCP (`submit-verification` -> `origin: 'ide-self-audit'`), or the panel's built-in sample audit (`origin: 'sample'`)—MUST route through **one shared deterministic backend validation function**.
- Channel identity MUST be enforced by separate manifest endpoints (`submit-audit` declared ONLY on `rovo:agent`; `submit-verification` declared ONLY under `rovo:mcp` tools), ignoring any client-supplied origin claim.
- **Verdict- and Category-Dependent Evidence Rules**:
  - For `requirement`, `constraint`, and `edge_case` items:
    - `Satisfied` or `Conflict`: a valid `filePath` AND a `snippet` matching an added (`+`) line in that file's staged diff are **required**. Failure downgrades the verdict to `Unverified Evidence`.
    - `Drifted`: `filePath` and `snippet` are **optional**. If provided, they MUST pass validation (otherwise downgraded to `Unverified Evidence`). If absent, preserve `Drifted` and mark it as `"Drifted (absence, human to confirm)"` (never `Unverified Evidence`).
  - For `out_of_scope` items:
    - `Satisfied`: means no staged change touched the excluded area; **no citation is required** (if a citation is provided, validate it).
    - `Conflict`: indicates an out-of-scope violation and **requires** a valid `filePath` and `snippet` in an added (`+`) line; failure downgrades to `Unverified Evidence`.
    - `Drifted`: follows the optional-citation `Drifted` rule above.
- **Line-Level Snippet Matching & Backend Line Numbers**:
  - Before matching a cited `snippet`, strip any leading `+` or `-` diff marker (per line) and normalize whitespace.
  - Match against **individual added (`+`) lines** in the cited `filePath` (and consecutive added lines for multi-line snippets).
  - Always **ignore any agent-supplied `lineRange`**; compute `lineRange` deterministically on the backend from the matched hunk's new-file line offset.
- **Coverage Check**:
  - After merging each submitted batch, evaluate every enabled item in the active `SpecContract`. Any active item not yet present in the merged audit MUST automatically be surfaced as `Unverified Evidence` (`proposedVerdict: 'Missing'`) until supplied by a subsequent batch.

---

## 5. Strict Architectural Split (`src/core/` vs `src/forge/`)

- **`src/core/` (Pure Domain Logic)**:
  - MUST contain **zero** `@forge/*` imports (no `@forge/api`, `@forge/kvs`, `@forge/resolver`, `@forge/react`, `@forge/bridge`, etc.) and no Atlassian runtime globals.
  - Houses all pure domain logic: deterministic spec contract extraction (heading/label/ADR parsing), contract merging, diff parsing/sanitization/size-capping, payload fence-stripping and schema validation, incremental audit merging, deterministic evidence & line-number verification, audit origin tagging, and Jira traceability comment formatting.
  - MUST be **100% unit-tested locally** using Node.js's built-in test runner (`node --test`).
- **`src/forge/` (Thin Runtime Glue)**:
  - Contains only Forge platform adapters and entrypoints: UI Kit (`render: native`) Jira Issue Panel components, Forge resolvers, Rovo action/MCP handlers, `@forge/kvs` storage wrappers, Forge invocation-context identity extraction (e.g., `signedOffBy` from `context.accountId`), and Jira/Confluence/Teamwork Graph API clients.
  - Delegates all business rules, validation, and formatting to `src/core/`.

---

## 6. Spec-First Change Governance

- `specs/constitution.md` and `specs/spec.md` are the single source of truth for system behavior and boundaries.
- Application code MUST NOT be written or altered in violation of these specs.
- If an Atlassian Forge, Rovo, KVS, Jira, Confluence, or Teamwork Graph platform constraint forces a design or contract change, `specs/` MUST be updated and reviewed **before** modifying application code.
