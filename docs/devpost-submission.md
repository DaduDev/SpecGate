# SpecGate — Devpost Submission Draft (Atlassian Codegeist 2026)

> **Note:** Replace placeholders in brackets (`[...]`) with your actual URLs and credentials before submitting on Devpost. Do not commit secrets or private credentials.

- **Project Title:** SpecGate
- **Tagline:** Deterministic spec-to-code verification and auditable Human Sign-Off—100% native on Atlassian Forge.
- **Repository URL:** `[Add public GitHub repository URL]`
- **Demo Video URL:** `[Add recorded 3-minute demo video URL]`
- **App Distribution Install Link:** `[Add Atlassian Developer Console sharing/install link]`

---

## Inspiration

Software specifications rarely live in one place. Requirements start in a Jira issue, constraints live in a Confluence PRD, edge cases surface in an Architecture Decision Record (ADR), and developers iterate rapidly with AI coding assistants. When teams review the resulting diff, ordinary AI code reviewers inspect the code *in isolation*—they don't know what the team agreed to build, and LLMs frequently hallucinate file paths, invent line numbers, or quietly skip requirements.

We built **SpecGate** to turn every Jira issue into a **trustworthy, deterministic verification gate**.

## What It Does

SpecGate is a **100% Pure Forge (`Runs on Atlassian`)** Jira Issue Panel (`render: native`), paired with a **Rovo Agent (`SpecGate Auditor`)** and **Forge MCP tools (`rovo:mcp`)**:

1. **Deterministic Spec Contract Extraction:** Builds an editable, versioned checklist (`requirement`, `constraint`, `edge_case`, `out_of_scope`) from Jira ADF and Confluence Storage XHTML without LLM calls. Supports explicit remote links, non-blocking Teamwork Graph enrichment, and Confluence CQL fallback—while degrading gracefully on Jira-only sites with a persistent warning banner.
2. **Unified Diff Staging & Storage Hygiene:** Accepts diffs via manual paste, one-click **Load Demo Scenario**, or external IDE MCP (`stage-diff`). Strips lockfiles, binary patches, and minified bloat and enforces a **180 KiB** Forge KVS storage cap with a single-shot **~15 KiB** agent-facing ceiling and explicit `omittedFiles` reporting.
3. **Zero-Trust Deterministic Evidence Validation:** Every verdict from Rovo (`origin: 'rovo'`), external IDE MCP (`origin: 'ide-self-audit'`), or Demo Scenario (`origin: 'sample'`) routes through **one shared backend validator**. It rejects trivial snippets (`< 12` chars or `< 6` alphanumeric), enforces case-sensitive substring matching against added (`+`) diff lines only, ignores AI-guessed `lineRange` values, and computes exact new-file hunk line numbers on the backend. Invalid or missing citations are automatically downgraded to `Unverified Evidence`.
4. **Requirement Coverage Matrix & 3-Layer Evidence Inspector:** Groups findings by category with an unmistakable status overview (never all-green when conflicts, drift, unverified findings, missing coverage, stale state, or required human confirmations exist). Each item expands to separate: (1) AI Interpretation, (2) Deterministic Citation Validation, and (3) Human Confirmation—explicitly stating that snippet matching verifies citation integrity only, not semantic correctness or test execution.
5. **Auditable Human Sign-Off & Stale Detection:** Derives reviewer identity strictly from Forge invocation context (`context.accountId`), requires an explanatory note when approving unresolved `Conflict` or `Unverified Evidence` findings, rejects sign-off against stale audits (`STALE_AUDIT`), posts a structured Jira REST v3 ADF traceability comment, and surfaces a compact SHA-256 **Verification Receipt** as a traceability aid.

## How We Built It (Architecture & Atlassian Technologies)

- **100% Pure Forge (`Runs on Atlassian` eligible):** Zero external servers, zero third-party databases, zero `permissions.external.fetch` egress, and zero `@forge/llm` calls.
- **Atlassian Forge UI Kit (`render: native`):** Built natively with `@forge/react` design-system components inside `jira:issuePanel`.
- **Atlassian Rovo (`rovo:agent` + `action`):** `SpecGate Auditor` uses primitive-typed actions (`get-spec-contract`, `get-staged-diff`, `submit-audit`) with markdown fence stripping and structured `retryHint` error responses.
- **Forge MCP (`rovo:mcp`):** Exposes `get-spec-contract`, `stage-diff`, and `submit-verification` for external IDE workflows (disabled by default until enabled by site admin with OAuth 2.1 consent).
- **Forge KVS (`@forge/kvs`):** Parallel-safe per-item verdict keys (`audit:<issueKey>:<runId>:<itemId>`) assembled deterministically on read via `kvs.batchGet`, with monotonic run pointer protection so older runs cannot overwrite newer ones.
- **Jira & Confluence APIs + Teamwork Graph:** Native Jira REST v3 ADF extraction & comment write-back, Confluence REST v2 `body-format=storage` & CQL fallback, and single-attempt non-blocking Teamwork Graph enrichment.
- **Strict Pure Core Separation:** All domain logic lives in dependency-free ESM modules (`src/core/*.mjs`) with zero `@forge/*` imports and full local `node --test` coverage.

## Key Differentiators

- **Verifies delivery against agreement**, not just generic code style.
- **Never trusts AI citations or line numbers**—backend determinism is the final authority.
- **Channel-enforced audit origins** (`rovo`, `ide-self-audit`, `sample`) via separate manifest action endpoints.
- **Honest uncertainty:** Absence-based `Drifted` and no-change `out_of_scope` `Satisfied` findings require explicit human confirmation; omitted files are never misclassified as `Drifted`.
- **Enterprise-ready governance:** Stale audit/approval detection, mandatory reviewer rationale for unresolved conflict/unverified approvals, and Jira ADF traceability comments.

## Challenges We Overcame

- Avoiding `@forge/kvs` eventual-consistency traps by designing direct-key reads with independent per-item audit persistence and snapshotted `itemIds`.
- Handling real Confluence Storage XHTML quirks (including markdown bullets inside `<ac:structured-macro ac:name="code">` CDATA blocks).
- Supporting both Jira+Confluence and Jira-only installations cleanly by persisting `discoveryDiagnostics` on `SpecContract` so unavailability warnings survive panel reloads.
- Keeping Rovo single-shot diff retrieval within ~15 KiB without silent truncation.

## Try It in 2 Minutes

Judges can test SpecGate on **any** Jira issue—even without Confluence provisioned or Rovo enabled—by clicking **Load Demo Scenario** inside the SpecGate Issue Panel.

> "SpecGate doesn't just review what developers wrote. It verifies whether what they delivered matches what the team agreed to build."
