# SpecGate Constitution

This document codifies the immutable architectural, platform, security, and process constraints for **SpecGate** (`specgate-forge`). Every specification, design decision, implementation file, and test suite MUST comply with these rules.

---

## 1. 100% Pure Forge & "Runs on Atlassian" Compliance

- SpecGate MUST execute exclusively within the Atlassian Forge platform (`Runs on Atlassian` eligible).
- **Zero external servers**: No self-hosted backends, proxies, webhooks to external infrastructure, or third-party databases.
- **Zero external egress**: `manifest.yml` MUST NOT declare `permissions.external.fetch` (nor any external network egress permissions).
- **Narrow Inbound CI Allowance (Bitbucket Cloud Pipelines)**: Bitbucket Cloud Pipelines may act as an Atlassian-managed inbound CI producer that computes a feature-branch Git diff and submits it directly to a **`static`** Forge Web Trigger (`urlFormat: v2`, `response.type: static`). This introduces zero external backend servers, zero self-hosted servers, zero external databases, zero proxies, and zero outbound Forge-app egress. All incoming-request authentication (HMAC-SHA256 via Forge KVS Secret Store), payload validation, repository allowlisting, Jira issue resolution, diff sanitization, persistence, deterministic audit validation, and Human Sign-Off remain exclusively inside the existing Forge app.
- **Zero Forge LLM API calls**: SpecGate MUST NOT call `@forge/llm` or invoke external model APIs from backend resolvers or functions. All AI-assisted auditing runs natively through Atlassian Rovo (`rovo:agent` / `modules.action`) or through an authenticated external IDE agent via Forge MCP (`rovo:mcp`).
- Persistence MUST use Atlassian Forge Key-Value Storage (`@forge/kvs`) and native Jira/Confluence platform APIs.
- Spec Contract extraction from Jira/Confluence sources MUST be 100% deterministic (heading/label/list parsing), requiring zero LLM calls.

---

## 2. Primitive Inputs, Incremental Run State & Defensive Parsing

- Every Forge `action` (for Rovo Agent actions and `rovo:mcp` tool inputs) MUST accept only primitive input types (`string`, `number`, `boolean`) at the manifest/interface boundary—specifically `string` for structured JSON payloads.
- Before calling `JSON.parse` on any serialized payload string, the backend MUST strip surrounding markdown code fences (e.g., ```` ```json ... ``` ```` or ```` ``` ... ``` ````) and surrounding whitespace.
- Every input payload MUST be validated against an explicit schema after parsing.
- Invalid JSON or schema violations MUST return a structured error object (containing an error code, human-readable message, field-level/schema diagnostics, and an actionable retry hint instructing the agent to submit smaller batches with terse reasons) rather than throwing an unhandled runtime exception or silently coercing malformed data.
- **Incremental, Parallel-Safe Run Persistence**:
  - Audit submissions MUST support incremental batching (recommended **3–5 items** per call) scoped to an explicit `runId` bound to `(issueKey, contractVersion, diffStagedAt, origin)`.
  - Starting a new audit from the Jira Issue Panel MUST initialize a fresh `runId` before invoking `rovo.open()` so re-audits never collide with or short-circuit against a prior completed run.
  - Because agents may invoke actions in parallel, the backend MUST NOT perform read-modify-write updates on a single shared verdict list. Each validated item verdict MUST be persisted under its own independent KVS key (`audit:<issueKey>:<runId>:<itemId>`), and the aggregate `AuditReport` MUST be computed deterministically on read.

---

## 3. Diff Storage Hygiene, Storage Cap & Agent-Facing Read Cap

- Forge Key-Value Storage enforces a strict **240 KiB** per-value limit.
- All diffs entering the unified staging pipeline MUST be sanitized before persistence:
  - Strip lockfiles (e.g., `package-lock.json`, `yarn.lock`, `pnpm-lock.yaml`, `Cargo.lock`, `poetry.lock`, `Gemfile.lock`, `composer.lock`, `go.sum`, `Pipfile.lock`, `bun.lockb`, `bun.lock`).
  - Strip binary file diff blocks and minified/generated single-line bloat hunks.
- The sanitized diff payload stored in `@forge/kvs` MUST be capped at **180 KiB** (`184,320` UTF-8 bytes) to preserve a safe margin under the 240 KiB per-value limit alongside metadata.
- Truncation MUST occur cleanly (preserving complete metadata and recording `truncated: true`, byte counts, and stripped file summaries) and MUST surface a clear truncation notice in the Jira Issue Panel UI.
- **Agent-facing diff cap**: Rovo Agent actions MUST NOT dump the full 180 KiB diff in a single response. By default, agents read one compact lockfile-stripped diff via `get-staged-diff` (capped at ~10–16 KiB, returning `truncated: true` and `omittedFiles` when exceeded); multi-call chunking (`get-diff-summary` + `get-diff-file(issueKey, filePath)`) is used only as the Spike 1.2 failure fallback if single-shot fails or truncates in Rovo.

---

## 4. Deterministic Backend Evidence Validation

- **Never trust an LLM to verify its own citations or line numbers.**
- Every audit submission—whether from the `SpecGate Auditor` Rovo Agent (`submit-audit` -> `origin: 'rovo'`), an external IDE via MCP (`submit-verification` -> `origin: 'ide-self-audit'`), or the one-click Demo Scenario (`origin: 'sample'`)—MUST route through **one shared deterministic backend validation function**.
- Channel identity MUST be enforced by separate manifest endpoints (`submit-audit` declared ONLY on `rovo:agent`; `submit-verification` declared ONLY under `rovo:mcp` tools), ignoring any client-supplied origin claim.
- **Verdict- and Category-Dependent Evidence Rules**:
  - For `requirement`, `constraint`, and `edge_case` items:
    - `Satisfied` or `Conflict`: a valid `filePath` AND a valid `snippet` matching an added (`+`) line in that file's staged diff are **required**. Failure downgrades the verdict to `Unverified Evidence`.
    - `Drifted`: `filePath` and `snippet` are **optional**. If provided, they MUST pass validation (otherwise downgraded to `Unverified Evidence`). If absent, preserve `Drifted`, set `confirmationRequired: true`, and surface `"Drifted (absence, human to confirm)"` (never `Unverified Evidence`).
  - For `out_of_scope` items:
    - `Satisfied`: means no staged change touched the excluded area; **no citation is required**. When omitted, preserve `Satisfied`, set `confirmationRequired: true`, and surface `"Satisfied (no changes detected, human to confirm)"`. If a citation IS provided, validate it (downgrade to `Unverified Evidence` if invalid).
    - `Conflict`: indicates an out-of-scope violation and **requires** a valid `filePath` and `snippet` in an added (`+`) line; failure downgrades to `Unverified Evidence`.
    - `Drifted`: follows the optional-citation `Drifted` rule above.
- **Non-Trivial Case-Sensitive Line Matching & Backend Line Numbers**:
  - Before matching a cited `snippet`, strip any leading `+` or `-` diff marker (per line) and normalize whitespace.
  - A valid `snippet` MUST be at least **12 characters** long, contain at least **6 alphanumeric characters** (`[A-Za-z0-9]`), and match as a **case-sensitive** substring against individual added (`+`) lines in the cited `filePath` (or consecutive added lines for multi-line snippets).
  - Always **ignore any agent-supplied `lineRange`**; compute `lineRange` deterministically on the backend from the matched hunk's new-file line offset.
- **Coverage Check**:
  - When assembling an `AuditReport` for a `runId`, evaluate every enabled item in the active `SpecContract`. Any active item without a persisted verdict key for that `runId` MUST automatically be surfaced as `Unverified Evidence` (`proposedVerdict: 'Missing'`).

---

## 5. Strict Architectural Split (`src/core/` vs `src/forge/`)

- **`src/core/` (Pure Domain Logic)**:
  - MUST contain **zero** `@forge/*` imports (no `@forge/api`, `@forge/kvs`, `@forge/resolver`, `@forge/react`, `@forge/bridge`, etc.) and no Atlassian runtime globals.
  - Houses all pure domain logic: deterministic spec contract extraction (heading/label/ADR parsing and enabled-item capping), contract merging, diff parsing/sanitization/size-capping, payload fence-stripping and schema validation, deterministic evidence & line-number verification, `AuditReport` assembly, audit origin tagging, and Jira traceability comment formatting.
  - MUST be **100% unit-tested locally** using Node.js's built-in test runner (`node --test`).
- **`src/forge/` (Thin Runtime Glue)**:
  - Contains only Forge platform adapters and entrypoints: UI Kit (`render: native`) Jira Issue Panel components, Forge resolvers, Rovo action/MCP handlers, per-item `@forge/kvs` storage wrappers, Forge invocation-context identity extraction (e.g., `signedOffBy` from `context.accountId`), and Jira/Confluence/Teamwork Graph API clients.
  - Delegates all business rules, validation, and formatting to `src/core/`.

---

## 6. Spec-First Change Governance

- `specs/constitution.md` and `specs/spec.md` are the single source of truth for system behavior and boundaries.
- Application code MUST NOT be written or altered in violation of these specs.
- If an Atlassian Forge, Rovo, KVS, Jira, Confluence, or Teamwork Graph platform constraint forces a design or contract change, `specs/` MUST be updated and reviewed **before** modifying application code.
