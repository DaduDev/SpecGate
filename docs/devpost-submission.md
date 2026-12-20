# SpecGate — Devpost Submission (Atlassian Codegeist 2026)

> **Before submitting:** Replace the two remaining bracketed links (`Demo Video URL`, `Install Link`) with your live URLs. Do not commit secrets or webtrigger URLs.

- **Project Title:** SpecGate
- **Tagline:** Deterministic spec-to-code verification, HMAC-authenticated Bitbucket Pipelines ingestion, and auditable Human Sign-Off — 100% native on Atlassian Forge (`Runs on Atlassian`).
- **Repository URL:** `https://github.com/DaduDev/SpecGate`
- **Demo Video URL:** `[Add recorded 3-minute demo video URL]`
- **App Distribution Install Link:** `[Add Atlassian Developer Console sharing/install link]`

---

## Inspiration

Software specifications rarely live in one place. Requirements start in a Jira issue, constraints live in a Confluence PRD, edge cases surface in an Architecture Decision Record (ADR), and developers ship faster than ever with AI coding assistants.

When teams review the resulting diff, ordinary AI code reviewers look at the code *in isolation* — they don't know what the team agreed to build, and LLMs routinely hallucinate file paths, invent line numbers, or mark incomplete work as satisfied.

We built **SpecGate** to turn every Jira issue into a **zero-trust, deterministic verification gate** — running 100% inside Atlassian's cloud with zero external servers.

---

## What It Does

SpecGate is a **100% Pure Forge (`Runs on Atlassian` eligible)** Jira Issue Panel (`render: native`), paired with a **Rovo Agent (`SpecGate Auditor`)**, **Forge MCP tools (`rovo:mcp`)**, and an **HMAC-authenticated static Forge Web Trigger** for **Bitbucket Cloud Pipelines**:

1. **Deterministic Spec Contract Extraction (Zero LLM Calls):**
   - Builds an editable, versioned checklist (`requirement`, `constraint`, `edge_case`, `out_of_scope`) from Jira ADF (including rich-text `hardBreak` bullets and unheaded plain-text fallback) and Confluence Storage XHTML.
   - Discovers related Confluence pages via explicit remote links (`P0`), single-attempt Teamwork Graph enrichment (`P2`), and automatic CQL fallback (`P1`) — while degrading gracefully on Jira-only sites with a persistent warning banner.
   - Caps initial active items at 15, defaults ADR `Consequences` to disabled, and tracks monotonic IDs + `contractVersion`.

2. **Unified Diff Staging (4 Channels, 1 Pipeline):**
   - Accepts diffs via **Manual Paste**, one-click **Load Demo Scenario**, external IDE via **Forge MCP (`stage-diff`)**, or automated **Bitbucket Cloud Pipelines** on `feature/*` branches (`source: 'bitbucket_pipeline'`).
   - Strips lockfiles, binary patches, and minified bloat; normalizes copied formatting quirks (non-breaking spaces, markdown fences, accidental indentation); and enforces a **4 MiB** ingress cap, **180 KiB** Forge KVS cap, and **~15 KiB** single-shot agent ceiling with explicit `omittedFiles` tracking.
   - **Zero-egress CI ingestion:** The Bitbucket Pipeline computes the cumulative `merge-base..HEAD` diff using a stdlib-only Python helper, signs the exact raw body with **HMAC-SHA256**, and POSTs to SpecGate's **static Forge Web Trigger (`urlFormat: v2`)**. SpecGate enforces explicit Workspace + Repository UUID allowlisting, a **±5-minute replay window**, constant-time `timingSafeEqual` verification against the per-repository secret stored encrypted in **Forge KVS Secret Store**, ancestry-aware push ordering, and **zero KVS writes before auth passes**.

3. **Zero-Trust Deterministic Evidence Validation (Live Proven Catch):**
   - Every verdict — from **Rovo** (`origin: 'rovo'`), **IDE MCP** (`origin: 'ide-self-audit'`), or **Demo Scenario** (`origin: 'sample'`) — routes through **one shared backend validator**.
   - Rejects trivial snippets (`< 12` chars or `< 6` alphanumeric), enforces case-sensitive substring matching against **added (`+`) diff lines only**, ignores AI-guessed `lineRange` values, and computes exact new-file hunk line numbers on the backend.
   - **In a live 15/15 Rovo audit on `KAN-4`**, Rovo proposed `Satisfied` on `CON-5` (*"Use Node built-in `node:crypto` primitives only"*); SpecGate caught the invalid citation and **automatically downgraded it to `Unverified Evidence (Citation Downgraded)`**, while simultaneously verifying a real **`Conflict`** (`CON-6`) catching leaked `password` logging.

4. **Requirement Coverage Matrix & 3-Layer Evidence Inspector:**
   - Groups findings by category with an unmistakable overview (never shows all-green when conflicts, drift, unverified findings, missing coverage, stale state, or required human confirmations exist).
   - Separates every item into **(1) AI Interpretation**, **(2) Deterministic Citation Validation**, and **(3) Human Confirmation** — explicitly stating that snippet matching verifies citation integrity only, never semantic correctness or test execution.

5. **Auditable Human Sign-Off & Stale Protection:**
   - Derives reviewer identity strictly from Forge invocation context (`context.accountId`) — never client input.
   - Enforces a mandatory reviewer note when approving unresolved `Conflict` or `Unverified Evidence` findings (`AC28`).
   - Automatically flags audits and sign-offs **Stale** whenever the contract version or staged diff changes, blocking sign-off with `STALE_AUDIT`.
   - Posts a structured **Jira REST v3 ADF traceability comment** and computes a canonical **SHA-256 Verification Receipt** fingerprinting the exact contract, diff, audit, and reviewer decision.

---

## How We Built It (100% Pure Atlassian Stack)

- **Pure Forge (`Runs on Atlassian` eligible):** Zero external servers, zero external databases, zero `permissions.external.fetch` egress, zero `@forge/llm` calls. Verified eligible in both `development` (`v4.11.0`) and `production` (`v2.2.0`).
- **UI Kit (`render: native`):** Native `@forge/react` components inside `jira:issuePanel`.
- **Atlassian Rovo (`rovo:agent` + `action`):** `SpecGate Auditor` with batched 3–5 item submissions, markdown fence stripping, and structured `retryHint` error recovery.
- **Forge MCP (`rovo:mcp`):** `get-spec-contract`, `stage-diff`, and `submit-verification` for external IDE workflows.
- **Static Forge Web Trigger (`urlFormat: v2`, `response.type: static`) + `@forge/kvs` Secret Store:** Keeps `Runs on Atlassian` eligibility intact while supporting authenticated Bitbucket Cloud Pipelines ingestion.
- **Jira REST v3 + Confluence REST v2 + Teamwork Graph:** Native ADF parsing & comment write-back, Storage XHTML extraction, CQL fallback, and non-blocking TWG enrichment.
- **Pure Core Architecture:** All domain logic lives in dependency-free ESM modules (`src/core/*.mjs`) with zero `@forge/*` imports and **`60/60` passing unit/service/security tests** + clean ESLint + clean `forge lint` + verified Python/Node HMAC-SHA256 parity.

---

## Key Differentiators

- **Verifies delivery against agreement**, not just generic code style.
- **Proves it catches AI hallucinations live** — invalid `Satisfied` claims are downgraded automatically by deterministic backend validation.
- **Automated CI/CD without losing `Runs on Atlassian`** — HMAC-SHA256 Bitbucket Pipelines ingestion via static Forge Web Trigger + encrypted KVS Secret Store + zero egress.
- **Channel-isolated origins** (`rovo`, `ide-self-audit`, `sample`) and **server-side Jira Admin checks** (`/rest/api/3/mypermissions` strictly via `api.asUser()`).
- **Honest uncertainty** — absence-based `Drifted` and no-change `out_of_scope` `Satisfied` findings require explicit human confirmation; omitted files are never mislabeled `Drifted`.

---

## Challenges We Overcame

- **Catching real-world rich-text & paste bugs during end-user testing:** Fixed Jira ADF `hardBreak` paragraphs silently dropping `Acceptance Criteria` bullets (`CP-09`) and browser/chat-copied diffs containing non-breaking spaces (`\u00a0`) or indentation gluing code files onto `package-lock.json` (`DP-09`).
- **Maintaining `Runs on Atlassian` with automated CI ingestion:** Paired a stdlib-only Python Bitbucket Pipelines producer with a `static` Forge Web Trigger (`urlFormat: v2`) and encrypted per-repository secrets in `kvs.setSecret()` — zero external middleware.
- **Conquering KVS eventual consistency:** Independent per-item verdict keys (`audit:<issueKey>:<runId>:<itemId>`) read via `kvs.batchGet` with monotonic run pointer protection and 180 KiB / 200 KiB pre-write byte guards.
- **Handling Jira-only vs. Confluence-enabled sites cleanly:** Persisted `discoveryDiagnostics` so fallback warnings survive reloads without falsely warning when Confluence simply returns zero hits.

---

## Try It in 60 Seconds (No Setup Required)

Judges can test SpecGate on **any** Jira issue — even without Confluence, Rovo, or Bitbucket configured:

1. Install SpecGate using the Distribution link above.
2. Open any Jira issue → expand **SpecGate** → click **Load Demo Scenario**.
3. Inspect the 3-layer Evidence Inspector, submit **Human Sign-Off** (try approving without a note first!), view the **Jira ADF comment** + **SHA-256 Verification Receipt**, then paste a new diff to watch **Stale Protection** trigger immediately.

> *"SpecGate doesn't just review what developers wrote. It verifies whether what they delivered matches what the team agreed to build."*
