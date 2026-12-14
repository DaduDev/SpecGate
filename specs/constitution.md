# SpecGate Constitution

This document codifies the immutable architectural, platform, security, and process constraints for **SpecGate** (`specgate-forge`). Every specification, design decision, implementation file, and test suite MUST comply with these rules.

---

## 1. 100% Pure Forge & "Runs on Atlassian" Compliance

- SpecGate MUST execute exclusively within the Atlassian Forge platform (`Runs on Atlassian` eligible).
- **Zero external servers**: No self-hosted backends, proxies, webhooks to external infrastructure, or third-party databases.
- **Zero external egress**: `manifest.yml` MUST NOT declare `permissions.external.fetch` (nor any external network egress permissions).
- **Zero Forge LLM API calls**: SpecGate MUST NOT call `@forge/llm` or invoke external model APIs from backend resolvers or functions. All AI-assisted auditing runs natively through Atlassian Rovo (`rovo:agent` / `rovo:action`) or through an authenticated external IDE agent via Forge MCP (`rovo:mcp`).
- Persistence MUST use Atlassian Forge Key-Value Storage (`@forge/kvs`) and native Jira/Confluence platform APIs.

---

## 2. Primitive Inputs & Defensive Parsing for Forge Actions

- Every Forge `action` (for Rovo Agent actions and `rovo:mcp` tool inputs) MUST accept only primitive input types (`string`, `number`, `boolean`) at the manifest/interface boundary—specifically `string` for structured JSON payloads.
- Before calling `JSON.parse` on any serialized payload string, the backend MUST strip surrounding markdown code fences (e.g., ```` ```json ... ``` ```` or ```` ``` ... ``` ````) and surrounding whitespace.
- Every input payload MUST be validated against an explicit schema after parsing.
- Invalid JSON or schema violations MUST return a structured error object (containing an error code, human-readable message, and field-level/schema diagnostics) rather than throwing an unhandled runtime exception or silently coercing malformed data.

---

## 3. Diff Storage Hygiene & KVS Size Guardrail

- Forge Key-Value Storage enforces a strict **240 KiB** per-value limit.
- All diffs entering the unified staging pipeline MUST be sanitized before persistence:
  - Strip lockfiles (e.g., `package-lock.json`, `yarn.lock`, `pnpm-lock.yaml`, `Cargo.lock`, `poetry.lock`, `Gemfile.lock`, `composer.lock`, `go.sum`, `Pipfile.lock`, `bun.lockb`, `bun.lock`).
  - Strip binary file diff blocks and minified/generated single-line bloat hunks.
- The sanitized diff payload stored in `@forge/kvs` MUST be capped at **180 KiB** (`184,320` UTF-8 bytes) to preserve a safe margin under the 240 KiB per-value limit alongside metadata.
- Truncation MUST occur cleanly (preserving complete metadata and recording `truncated: true`, byte counts, and stripped file summaries) and MUST surface a clear truncation notice in the Jira Issue Panel UI.

---

## 4. Deterministic Backend Evidence Validation

- **Never trust an LLM to verify its own citations.**
- Every audit submission—whether originating from the `SpecGate Auditor` Rovo Agent (`rovo`) or an external IDE client via MCP (`ide-self-audit`)—MUST pass through deterministic backend validation before storage or presentation.
- Backend validation MUST independently verify against the currently staged diff and active Spec Contract:
  1. Every cited `filePath` exists in the staged diff.
  2. Every cited `snippet`, after whitespace normalization, appears within an added or modified hunk of that `filePath` in the staged diff.
  3. Every active item ID in the Spec Contract is covered by the audit submission.
- Any verdict item failing evidence or coverage validation MUST be deterministically downgraded to `Unverified Evidence`, preserving diagnostic details explaining the validation failure.
- Every stored and displayed audit result MUST carry its verified origin tag (`rovo` or `ide-self-audit`).

---

## 5. Strict Architectural Split (`src/core/` vs `src/forge/`)

- **`src/core/` (Pure Domain Logic)**:
  - MUST contain **zero** `@forge/*` imports (no `@forge/api`, `@forge/kvs`, `@forge/resolver`, `@forge/react`, `@forge/bridge`, etc.) and no Atlassian runtime globals.
  - Houses all pure domain logic: spec contract normalization/merging, diff parsing/sanitization/size-capping, payload fence-stripping and schema validation, deterministic evidence verification, audit origin tagging, and Jira traceability comment formatting.
  - MUST be **100% unit-tested locally** using Node.js's built-in test runner (`node --test`).
- **`src/forge/` (Thin Runtime Glue)**:
  - Contains only Forge platform adapters and entrypoints: UI Kit (`render: native`) Jira Issue Panel components, Forge resolvers, Rovo action/MCP handlers, `@forge/kvs` storage wrappers, and Jira/Confluence/Teamwork Graph API clients.
  - Delegates all business rules, validation, and formatting to `src/core/`.

---

## 6. Spec-First Change Governance

- `specs/constitution.md` and `specs/spec.md` are the single source of truth for system behavior and boundaries.
- Application code MUST NOT be written or altered in violation of these specs.
- If an Atlassian Forge, Rovo, KVS, Jira, Confluence, or Teamwork Graph platform constraint forces a design or contract change, `specs/` MUST be updated and reviewed **before** modifying application code.
