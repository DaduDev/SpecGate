# SpecGate Implementation Plan

**Created:** 2026-12-14  
**Target Submission:** 2026-12-21 (Hard Deadline: 2026-12-22 12:00 PM PT)  
**Governing Specs:** [specs/constitution.md](./constitution.md), [specs/spec.md](./spec.md)

---

## 1. Platform Research & Verified Facts

> **Tooling Note:** Verified using the connected `forge-knowledge` MCP server (`forge-development-guide`, `list-forge-modules`, `forge-app-manifest-guide`, `forge-ui-kit-developer-guide`, `search-forge-docs`, `get-api-required-scopes`), cross-checked against the locally installed Forge packages (`@forge/cli@16.1.0` / `@forge/manifest` `manifest-schema.json`, `@forge/kvs@2.1.4`, `@forge/bridge@7.5.0-next.7`, `@forge/react@12.6.1-next.2`, `.eslintrc`, and `node -v` `v26.13.1`).

### 1.1 Verified Facts Table

| Area | Verified Fact | Source |
| :--- | :--- | :--- |
| **`jira:issuePanel` (`render: native`)** | **GA.** Required properties: `key`, `title` (string or `i18n`), `icon`, `resource` + `render: "native"` (omitting `icon` fails lint). Optional: `resolver: { function }` / `{ endpoint }`, `viewportSize`, `allowMultiple`, `displayConditions`. Shown above Jira Activity panel in new issue view for users with edit-issue permission. | `forge-knowledge`: `search-forge-docs` (*Jira issue panel*), `forge-app-manifest-guide`; `manifest-schema.json` (L11928–L12100) |
| **`rovo:agent`** | **GA.** Required fields: `key`, `name` (**1–30 chars**; `"SpecGate Auditor"` = 16 chars), `prompt` (inline string or `resource:<key>;<path>`). Optional: `description` (max 255), `actions`, `skills`, `conversationStarters` (max 85 chars each), `followUpPrompt`. Can access data in installed apps (`app.compatibility` needed for Confluence). Keep manifest < ~150 KB soft budget (200 KB limit) and ~5 actions for reliability. | `forge-knowledge`: `list-forge-modules`, `search-forge-docs` (*Rovo Agent*, *Build a Rovo Agent app*); `manifest-schema.json` (L32666–L32749) |
| **Forge `action` (manifest key is `action`, not `rovo:action`)** | **GA.** Required fields: `key`, `name`, `function` (or `endpoint`), `actionVerb` (`GET \| CREATE \| UPDATE \| DELETE \| TRIGGER`), `description` (1–255 chars), `inputs` (max 10 properties). Each input takes `title`, `type` (`string \| integer \| number \| boolean` — strictly primitive), `required` (`boolean`), `description`. 5 MB per-action transfer limit. Automation-triggered agents only invoke `GET` actions. | `forge-knowledge`: `list-forge-modules`, `search-forge-docs` (*Action*, *Rovo modules*); `manifest-schema.json` (L1450–L1760, L36501–L36530) |
| **`rovo:mcp`** | **Preview.** Max 1 `rovo:mcp` module per app. Required: `key`, `name` (1–30 chars), `tools` (1–50 action keys, max 64 chars each). External MCP exposure is **disabled by default**; site/org admin must enable tools under **Atlassian Administration > Apps > Sites > [site] > Connected apps > [app] > Tools**. Endpoint: `https://mcp.atlassian.com/forge/<appId>`. Docs note `app.rovo` (`tag` <= 8 chars, `description` <= 100 chars, `keywords` combined <= 50 chars) becomes mandatory Jan 5, 2027. Known Preview caveat: third-party MCP `asUser()` calls can fail unless user has an app consent entry in Connected apps (`asApp()` works reliably). | `forge-knowledge`: `list-forge-modules`, `search-forge-docs` (*Rovo MCP (Preview)*, *Build a Rovo MCP app*, *Read Jira issues with a Rovo MCP tool*, *Configuring the manifest*); `manifest-schema.json` (L32955–L32998) |
| **`@forge/kvs`** | **GA.** **Requires `storage:app` scope in `manifest.yml`.** Exposes `get`, `set`, `delete`, `batchGet`, `batchSet`, `batchDelete`, and `query().where('key', WhereConditions.beginsWith(prefix)).limit(n).getMany()` (`WhereConditions.beginsWith` from `@forge/kvs`; `startsWith` does not exist). 240 KiB per-value limit (SpecGate caps diffs at 180 KiB). | `forge-knowledge`: `forge-app-manifest-guide`, `search-forge-docs` (*Storing unencrypted key-value pairs*, *Querying key-value pairs*, *Migrating from unsupported KVS module*); `@forge/kvs@2.1.4` `.d.ts` |
| **`rovo.isEnabled` / `rovo.open`** | `@forge/bridge` exports `rovo.isEnabled(): Promise<boolean>` and `rovo.open(payload)`. For same-app Forge agents: `{ type: 'forge', agentName, agentKey, prompt? }`. Supported in all Jira modules; can only open Forge agents in the same app. `isEnabled()` reflects tenant-level enablement. | `forge-knowledge`: `search-forge-docs` (*rovo*); `@forge/bridge@7.5.0-next.7` `rovo.d.ts`, `types.d.ts` |
| **`requestTeamworkGraph`** | **Preview.** Available on `@forge/bridge` (`requestTeamworkGraph(query, variables)`) and `@forge/api` (`api.asUser().requestTeamworkGraph(query, variables)`). **Must run `asUser()`** (cannot run `asApp()`). Scopes: `read:graph:<object>:<product>` (e.g., `read:graph:page:confluence`, `read:graph:issue:jira`). Raw `cypherQuery` is unavailable to new apps; must use **curated queries** or **persisted Cypher queries** (`customQuery(queryKey, queryParams)` registered via Query Builder / registration API). | `forge-knowledge`: `search-forge-docs` (*requestTeamworkGraph*, *Call the Teamwork Graph API*, *Curated queries*, *Teamwork Graph API reference overview*); `@forge/bridge` `.d.ts` |
| **Jira & Confluence APIs + Multi-Product Compatibility** | OpenAPI `get-api-required-scopes`: `GET /rest/api/3/issue/{issueIdOrKey}` & `/remotelink` -> `read:jira-work`; `GET /rest/api/3/myself` -> `read:jira-user`; `POST /rest/api/3/issue/{issueIdOrKey}/comment` -> `write:jira-work`; `GET /wiki/api/v2/pages/{id}` -> `read:page:confluence`; `GET /wiki/rest/api/search` (CQL) -> `search:confluence`. Calling Confluence APIs from a Jira app requires `app.compatibility` (`jira: { required: true }`, `confluence: { required: false }`, single-site Jira+Confluence only; Marketplace listings with multi-app compatibility cannot be free). | `forge-knowledge`: `get-api-required-scopes`, `search-forge-docs` (*App compatibility*); `manifest-schema.json` (L55–L112) |
| **Distribution & Runtime** | App distribution links & Marketplace publishing are configured in Atlassian Developer Console (`console/myapps` > **Distribution**); no `forge` CLI command creates distribution links. Local Node `v26.13.1` (`node --test`), Forge runtime `nodejs24.x`, `.eslintrc` `sourceType: "module"` / `ecmaVersion: 2023`. | `forge-knowledge`: `forge-development-guide` (*Production release and distribution*); `node -v`; `manifest.yml`; `.eslintrc` |

### 1.2 UNVERIFIED Items (Resolved in Phase 1 Platform Spike)

| ID | Unverified Item | Why It Matters | Phase 1 Spike Task |
| :--- | :--- | :--- | :--- |
| **U1** | **`app.rovo` metadata vs `@forge/cli@16.1.0` schema (Resolved in Spike 1.1)** | Docs state `app.rovo` (`tag`, `description`, `keywords`) is required for `rovo:mcp` starting Jan 5, 2027. Spike 1.1 `forge lint` warned when `app.rovo` was omitted and **accepted** `app.rovo` with 0 errors and 0 warnings (`tag <= 8`, `description <= 100`, `keywords` combined `<= 50`). | **Spike 1.1 (Resolved)**: Include `app.rovo` in `manifest.yml` (`forge lint` passes cleanly with 0 issues). |
| **U2** | **Rovo `action` payload & single-shot diff cap + `rovo.open` on dev site (`VERIFIED` in Spike 1.2)** | Confirm `rovo.isEnabled()` & `rovo.open()` trigger `SpecGate Auditor` in Jira on the dev site, and verify a single-shot ~10–16 KiB `get-staged-diff` response works without Rovo truncation. **VERIFIED:** Verified live on `one-atlas-toub.atlassian.net/browse/KAN-1`: `rovo.isEnabled()` + `rovo.open()` launched `SpecGate Auditor`, `get-staged-diff` returned `14,191` diff bytes (`15,964` JSON bytes across 15 files, ending at `src/auth/module13.js` = file #15) in a single shot with zero truncation, and `submit-audit` persisted 4 verdicts to `@forge/kvs` displayed in the panel. **Locked decision:** Single-shot `get-staged-diff` (~10–16 KiB cap) confirmed; no multi-call diff chunking (`get-diff-summary` + `get-diff-file`) needed. | **Spike 1.2 (VERIFIED)**: Live browser + `forge logs` verification completed on `KAN-1`. |
| **U3** | **`context.issueKey`, `context.accountId` & `asUser()` consent in `rovo:mcp` (`VERIFIED` in Spike 1.3)** | Verified live via external MCP (`rovo:mcp`) on `KAN-1`: (1) External MCP passes caller identity at `fnContext.principal.accountId` (NOT `payload.context.accountId`, which is `null`, with `hasJiraContext: false`). (2) `api.asUser().requestJira(...)` succeeded with HTTP 200 on `KAN-1` after OAuth 2.1 consent (keep `asApp()` fallback for unconsented callers). (3) `stage-diff` persisted to `@forge/kvs` with `source: 'mcp_ide'`. **Locked guardrail:** Always declare `issueKey` as an explicit `required: true` string input on all actions, resolve identity from `fnContext?.principal?.accountId` with safe fallback (`'mcp-client'`), and retain `asApp()` read fallback. | **Spike 1.3 (VERIFIED)**: Live external MCP + `forge logs` verification completed on `KAN-1`. |
| **U4** | **Multi-product `app.compatibility`, Confluence v2 body & Developer Console sharing (`VERIFIED` in Spike 1.4)** | Verified live on `one-atlas-toub.atlassian.net/browse/KAN-1` (`v3.0.0`, `Runs on Atlassian` eligible): (1) Manifest `app.compatibility` (`jira.required: true`, `confluence.required: false`), `read:page:confluence`, and `search:confluence` passed `forge lint` (`0 errors, 0 warnings, 1 approval` for `MAJOR_VERSION_RULE`) and deployed with `--approve MAJOR_VERSION_RULE`. (2) **Before Confluence install**: `requestConfluence` returned HTTP 403 (`"The app is not installed on this instance"`), caught cleanly as `confluenceAvailable: false`, `jiraOnlyFallback: true` with non-blocking panel banner. (3) **After `forge install -p Confluence`**: CQL `type=page` returned HTTP 200 (`3` hits), Jira `remotelink` extracted page ID `753961`, and REST v2 `GET /wiki/api/v2/pages/753961?body-format=storage` returned HTTP 200 (`3984` chars). | **Spike 1.4 (VERIFIED)**: Live Jira-only fallback + Confluence `body-format=storage` & CQL verified on `KAN-1`. |
| **U5** | **`requestTeamworkGraph` single-attempt availability gate (`VERIFIED` in Spike 1.5)** | Verified live via `api.asUser().requestTeamworkGraph(...)` in the Jira panel resolver on `KAN-1` (`v4.1.0`): `specgate_twgEcho` returned `Echo OK: true` (HTTP 200) and `specgate_jiraHierarchy` (`jiraWorkItemHierarchy` on `ari:cloud:jira:<cloudId>:issue/10000`) returned HTTP 200 with zero GraphQL errors. Confirmed runtime constraints: (1) every TWG GraphQL query must declare an operation name matching `[company]_[operation]` (`company >= 3`, `operation >= 4`), (2) `JiraWorkItem` inline fragments use `id`, `key`, `summary`, `webUrl` (not `title`), and (3) curated queries do not include a direct `JiraWorkItem -> ConfluencePage` field. **Locked decision:** Keep TWG strictly as a P2 non-blocking enricher behind explicit Confluence links + CQL fallback. | **Spike 1.5 (VERIFIED)**: Live `KAN-1` UI resolver probe passed (`Echo OK: true`, `jiraWorkItemHierarchy` HTTP 200, 0 errors). |
| **U6** | **Module format (`package.json`) & direct `kvs.get`/`set` + 180 KiB JSON byte check (`VERIFIED` in Spike 1.1 & 1.6)** | **Guardrails:** (1) Spike 1.1 runtime testing on Jira Cloud proved `"type": "module"` in `package.json` breaks Forge Webpack's `@forge/resolver` CJS/ESM interop (`TypeError: out_namespaceObject is not a constructor` at runtime even though `forge lint` & `forge deploy` succeed). **Resolution:** Keep `package.json` WITHOUT `"type": "module"` and use `.mjs` in `src/core/` (`node --test`, `npm run lint`, `forge lint`, and `forge deploy` all work cleanly). (2) Spike 1.6 verified live on `KAN-1`: key `spike16:margin:KAN-1` wrote & read back `182,752` UTF-8 bytes (`141,172` chars) with `readBackMatches: true`, `prefixQueryMatched: true`, `cleanedUp: true`, and the pre-write oversize guard blocked `212,729` B (`KVS_PAYLOAD_TOO_LARGE`). (3) Keep direct per-issue `kvs.get`/`kvs.set`/`kvs.batchGet` keys in production (`kvs.get` is strictly consistent while `kvs.query` is eventually consistent), enforce key regex `/^(?!\s+$)[a-zA-Z0-9:._\s-#]+$/` (<= 500 chars, max depth 31), and keep the `184,320`-byte (180 KiB) `StagedDiff` JSON cap with a 200 KiB pre-write guard under Forge's 240 KiB limit. | **Spike 1.1 (Module resolved) & 1.6 (VERIFIED)**: Live `KAN-1` KVS probe passed (`182,752` UTF-8 B round-trip, `212,729` B guard blocked). |
| **U7** | **Jira REST v3 ADF comment write-back & `/rest/api/3/myself` (`VERIFIED` in Spike 1.7)** | Verified live on `one-atlas-toub.atlassian.net/browse/KAN-1` (`v4.3.0`): `GET /rest/api/3/myself` (`read:jira-user`) returned HTTP `200` with `displayName: "Shaik Dadapeer"` (`accountId: 712020:494db325-5992-4da1-a40d-6b921f7255e4`), and `POST /rest/api/3/issue/KAN-1/comment` (`write:jira-work`) with ADF `body: { version: 1, type: 'doc', content: [...] }` returned HTTP `201` with `commentId: "10000"`. | **Spike 1.7 (VERIFIED)**: Live `KAN-1` `/myself` + ADF comment write-back passed. |
| **U8** | **Production deploy, scope freeze & fresh-site distribution link QA (`VERIFIED` in Task 1.11)** | Deployed `v2.0.0` to `production` (`Runs on Atlassian` eligible, **SCOPES FROZEN**). Fresh-site install via Developer Console **Sharing** link on `shaik407.atlassian.net` (`KAN-1`, second Atlassian account) verified: (1) Jira-only install works (`jira.required: true`, `confluence.required: false`), panel renders, `rovo.isEnabled()` returns `false` cleanly, and TWG returns HTTP `200`; (2) on a Jira-only site without Confluence provisioned, `requestConfluence` returns `HTTP 404` (`/ex/confluence/...`), degrading cleanly (`jiraOnlyFallback: true`)—while attempting to install Confluence onto a site without Confluence provisioned fails Atlassian's installer (`"Installation failed"`), so docs must instruct Jira-only admins to select **Jira only**; (3) **Atlassian Admin → Apps → Sites → `<site>` → Connected apps → SpecGate** shows **`TOOLS` → `Expose tools to MCP-compatible apps` (`Disabled` by default) → `Enable tools`** even when Rovo is disabled in Jira. | **Task 1.11 (VERIFIED & SCOPES FROZEN)**: Production `v2.0.0` + fresh-site `shaik407.atlassian.net` QA passed. |

---

## 2. Draft `manifest.yml` (Minimal Scopes, Pure Forge)

> **Constitution Check:** Zero `permissions.external.fetch`, zero `@forge/llm`, zero external servers.  
> **Note on `app.rovo` & Function Keys:** Spike 1.1 confirmed `@forge/cli@16.1.0` `forge lint` accepts `app.rovo` (and warns if omitted with `rovo:mcp`), and enforces a **<= 23 character** limit on `modules.function[].key` (so `action-submit-audit` and `action-submit-verify` are used instead of longer keys).  
> **Note on Diff Retrieval (`U2` Guardrail):** Default to a single-shot `get-staged-diff` action returning one compact lockfile-stripped diff capped at ~10–16 KiB (returning `truncated: true` and `omittedFiles: [{ path, addedLines }]` when exceeded). Do NOT implement multi-call diff chunking (`get-diff-summary` + `get-diff-file`) unless Spike 1.2 proves single-shot `get-staged-diff` fails or truncates in Rovo.  
> **Note on Action Inputs (`U3` Guardrail):** All actions declare `issueKey` explicitly as a `required: true` primitive `string` input (never relying on `payload.context.issueKey`), and default safely when `context.accountId` is undefined under MCP.  
> **Note on `compatibility` & P0 Graceful Degradation:** `app.compatibility` (`jira.required: true`, `confluence.required: false`) paid-only restriction applies only to Marketplace listings, not Developer Console sharing. **Commitment:** App ID `ari:cloud:ecosystem::app/843d231a-f5d4-4ee7-b358-326bf7db3d07` will commit to `app.compatibility` (`jira.required: true`, `confluence.required: false`) in Spike 1.4 (acknowledging `compatibility` cannot be removed after deploy and requires judges to connect Confluence in addition to Jira), backed by the **P0 Jira-only graceful degradation rule**: if `requestConfluence` fails (e.g., judge installed Jira-only without connecting Confluence), the backend and UI panel degrade gracefully to Jira-only extraction + manual editing with a clear non-blocking banner.

```yaml
modules:
  jira:issuePanel:
    - key: specgate-issue-panel
      resource: main
      resolver:
        function: panel-resolver
      render: native
      title: SpecGate
      icon: https://developer.atlassian.com/platform/forge/images/icons/issue-panel-icon.svg

  rovo:agent:
    - key: specgate-auditor
      name: SpecGate Auditor
      description: Audits staged code diffs against the Jira issue Spec Contract and submits cited verdicts.
      prompt: |
        You are SpecGate Auditor. Audit the staged code diff against the active Spec Contract for the Jira issue.
        Workflow:
        1. Call get-spec-contract with the issueKey to retrieve enabled contract items and contractVersion.
        2. Call get-staged-diff with the issueKey to inspect the compact lockfile-stripped diff (only use get-diff-summary + get-diff-file if Spike 1.2 required multi-call chunking).
        3. Submit verdicts incrementally via submit-audit in batches of 3 to 5 items until remainingItemIds is empty.
        Verdict rules:
        - Satisfied (requirement/constraint/edge_case): code implements the item; MUST cite filePath and one short added line (12-120 chars, verbatim, no leading + or -).
        - Satisfied (out_of_scope): no staged change touches the excluded area; omit filePath and snippet.
        - Drifted: code diverges from or omits the item; cite an added line if present, or omit filePath and snippet if absent. NEVER mark Drifted if the file is in omittedFiles.
        - Conflict: code contradicts an item or violates an out_of_scope item; MUST cite filePath and one short added line (12-120 chars).
        - Unverified Evidence: if get-staged-diff returns truncated: true and an item depends on files in omittedFiles, mark it Unverified Evidence (never Drifted).
        Constraints:
        - Do NOT guess lineRange (backend computes line numbers).
        - Keep each reason concise (<= 160 chars).
        - Pass valid raw JSON string to submit-audit. On error, follow retryHint with smaller batches (1-3 items).
      conversationStarters:
        - Audit the staged diff for this issue
        - Re-check remaining Spec Contract items
      actions:
        - get-spec-contract
        - get-staged-diff
        - submit-audit

  rovo:mcp:
    - key: specgate-mcp
      name: SpecGate MCP
      tools:
        - get-spec-contract
        - stage-diff
        - submit-verification

  action:
    - key: get-spec-contract
      name: Get Spec Contract
      function: action-get-contract
      actionVerb: GET
      description: Retrieve or initialize the active Spec Contract items for a Jira issue key.
      inputs:
        issueKey:
          title: Issue Key
          description: Jira issue key (e.g., PROJ-123)
          type: string
          required: true

    - key: get-staged-diff
      name: Get Staged Diff
      function: action-get-staged-diff
      actionVerb: GET
      description: Retrieve the compact lockfile-stripped staged diff (~10-16 KiB cap), returning truncated and omittedFiles ([{ path, addedLines }]) when exceeded.
      inputs:
        issueKey:
          title: Issue Key
          description: Jira issue key (e.g., PROJ-123)
          type: string
          required: true

    - key: stage-diff
      name: Stage Diff
      function: action-stage-diff
      actionVerb: UPDATE
      description: Stage a unified git diff for a Jira issue from an external IDE via MCP.
      inputs:
        issueKey:
          title: Issue Key
          description: Jira issue key (e.g., PROJ-123)
          type: string
          required: true
        diffText:
          title: Diff Text
          description: Raw unified git diff string
          type: string
          required: true

    - key: submit-audit
      name: Submit Rovo Audit Batch
      function: action-submit-audit
      actionVerb: CREATE
      description: Submit a batch of 3-5 Rovo audit verdicts as a JSON string for deterministic backend validation.
      inputs:
        payload:
          title: Audit Payload JSON
          description: JSON string with issueKey, optional summary, and 3-5 verdict objects
          type: string
          required: true

    - key: submit-verification
      name: Submit IDE Verification Batch
      function: action-submit-verify
      actionVerb: CREATE
      description: Submit a batch of 3-5 IDE self-audit verdicts as a JSON string via MCP for deterministic validation.
      inputs:
        payload:
          title: Verification Payload JSON
          description: JSON string with issueKey, optional newRun/runId/summary, and 3-5 verdict objects
          type: string
          required: true

  function:
    - key: panel-resolver
      handler: index.handler
    - key: action-get-contract
      handler: index.getSpecContractAction
    - key: action-get-staged-diff
      handler: index.getStagedDiffAction
    - key: action-stage-diff
      handler: index.stageDiffAction
    - key: action-submit-audit
      handler: index.submitRovoAuditAction
    - key: action-submit-verify
      handler: index.submitIdeVerificationAction

resources:
  - key: main
    path: src/frontend/index.jsx

app:
  runtime:
    name: nodejs24.x
    memoryMB: 256
    architecture: arm64
  rovo:
    tag: specgate
    description: Deterministic spec contract audit and verification for Jira diffs
    keywords:
      - specgate
      - audit
      - verification
      - diff
  compatibility:
    jira:
      required: true
    confluence:
      required: false
  id: ari:cloud:ecosystem::app/843d231a-f5d4-4ee7-b358-326bf7db3d07

permissions:
  scopes:
    # Required by @forge/kvs
    - storage:app
    # P0: Jira issue reading, remote links, Human Sign-Off display name (/rest/api/3/myself), and comment write-back (classic scopes per get-api-required-scopes)
    - read:jira-work
    - write:jira-work
    - read:jira-user
    # P0/P1: Explicit Confluence page fetch (GET /wiki/api/v2/pages/{id}) + CQL search fallback (GET /wiki/rest/api/search)
    - read:page:confluence
    - search:confluence
    # P2: Teamwork Graph related-spec discovery (optional/graceful fallback if denied)
    - read:graph:page:confluence
    - read:graph:issue:jira
```

---

## 3. Directory Layout & Architectural Boundaries

```text
specgate-forge/
├── manifest.yml
├── package.json                       # No "type": "module" (preserves Forge Webpack CJS/ESM interop); test script ("node --test")
├── .eslintrc
├── src/
│   ├── index.js                       # Thin export entrypoint for Forge resolver & action handlers
│   ├── core/                          # PURE DOMAIN LOGIC — ZERO @forge/* IMPORTS (.mjs ESM)
│   │   ├── kvsGuard.mjs               # Forge KVS key sanitizer/regex guard, depth <= 31, 180 KiB safe / 200 KiB hard UTF-8 byte budget
│   │   ├── diffParser.mjs             # Parse unified diffs, strip lockfiles/binary/minified, 180 KiB & 15 KiB caps, added-line index
│   │   ├── contractParser.mjs         # Deterministic heading/label/ADR extraction, inline overrides, 15-item cap, merge & ID assignment
│   │   ├── payloadParser.mjs          # Strip markdown fences, JSON.parse, schema validation, retryHint builder
│   │   ├── evidenceValidator.mjs      # Shared deterministic validator (verdict/category rules, >=12 char / >=6 alnum, case-sensitive line match, backend lineRange, AuditReport assembly)
│   │   ├── auditOverview.mjs          # Browser-safe pure overview status calculator (zero Node built-ins; imported by UI Kit & traceabilityFormatter)
│   │   ├── traceabilityFormatter.mjs  # Formatted Jira traceability comment builder, AC28 sign-off guard & stale state check (re-exports auditOverview)
│   │   ├── verificationReceipt.mjs    # Canonical JSON SHA-256 verification fingerprint receipt (traceability aid, node:crypto only)
│   │   ├── demoScenario.mjs           # Coherent matched sample contract + diff + audit generator for any issue
│   │   └── __tests__/
│   │       ├── kvsGuard.test.mjs
│   │       ├── diffParser.test.mjs
│   │       ├── contractParser.test.mjs
│   │       ├── payloadParser.test.mjs
│   │       ├── evidenceValidator.test.mjs
│   │       ├── traceabilityFormatter.test.mjs
│   │       ├── verificationReceipt.test.mjs
│   │       ├── demoScenario.test.mjs
│   │       └── edgeCases.test.mjs
│   ├── forge/                         # THIN RUNTIME GLUE — Forge APIs, KVS, Resolvers, Actions
│   │   ├── storage/
│   │   │   └── kvsStore.js            # @forge/kvs wrapper using direct kvs.get/set/batchGet keys (no BEGINS_WITH queries) & Buffer.byteLength JSON cap check
│   │   ├── clients/
│   │   │   ├── jiraClient.js          # api.asUser().requestJira (issue details, remoteLinks, comment write)
│   │   │   ├── confluenceClient.js    # api.asUser().requestConfluence (explicit page read, P1 CQL search)
│   │   │   └── twgClient.js           # P2: api.asUser().requestTeamworkGraph with graceful fallback
│   │   ├── services/
│   │   │   └── auditService.js        # Shared orchestration for contract build, unified diff staging, run init, batch submit, sign-off
│   │   └── handlers/
│   │       ├── resolvers.js           # UI Kit @forge/resolver endpoints (incl. start-audit-run, load-demo-scenario, submit-signoff using context.accountId)
│   │       └── rovoActions.js         # Forge action handlers (submit-audit -> 'rovo', submit-verification -> 'ide-self-audit')
│   └── frontend/
│       ├── index.jsx                  # UI Kit (render: native) root panel, polling loop & manual refresh
│       └── components/
│           ├── ContractSection.jsx    # Editable contract list, category tags, autoDisabled notice, add/edit/save
│           ├── DiffSection.jsx        # Manual paste form, staged diff summary, stripped/truncation notice
│           ├── AuditSection.jsx       # Requirement Coverage Matrix, 3-layer Evidence Inspector, Rovo guard, Load Demo Scenario, omitted-file warnings
│           └── SignOffSection.jsx     # Approved / Changes Requested form, AC28 warning note guard, stale block, Verification Receipt & traceability status
```

---

## 4. Forge KVS Key Schema

All keys are scoped by Jira `issueKey` (normalized uppercase) to prevent cross-issue collisions and stay well below the `@forge/kvs` limits (max key length `500`, regex `/^(?!\s+$)[a-zA-Z0-9:._\s-#]+$/` — only `:`, `-`, `_`, `#`, `.`, alphanumerics, never `/`; max value size `240 KiB`; max object depth `31`; `kvs.get` is strictly consistent while `kvs.query` with `WhereConditions.beginsWith` is eventually consistent).

| Key Pattern | Value Shape | Notes |
| :--- | :--- | :--- |
| `contract:<issueKey>` | `SpecContract` | Persisted editable contract (`version` starts at `1`, incremented on save; includes monotonic `nextSeq` so manual `SpecItem.id`s are never reused even if the highest-numbered item is deleted; optional `discoveryDiagnostics` persists Confluence availability across reloads). |
| `diff:<issueKey>` | `StagedDiff` | Sanitized unified diff whose full serialized KVS value satisfies `Buffer.byteLength(JSON.stringify(value), 'utf8') <= 184320` (180 KiB) + `files[]`, `strippedFiles[]`, `truncated`, `source`, `stagedAt`. |
| `audit-active:<issueKey>:<origin>` | `{ runId, contractVersion, diffStagedAt, startedAt }` | Active run pointer per `(issueKey, origin)` (`'rovo' \| 'ide-self-audit' \| 'sample'`). Updated directly via `kvs.set` when starting a fresh run. |
| `audit-latest:<issueKey>` | `{ runId, origin, startedAt }` | **Advisory UI pointer** for the most recent audit run (best-effort display/navigation). No evidence validation or Sign-Off correctness relies on its concurrency guarantee: per-item verdicts live under `audit:<issueKey>:<runId>:<itemId>`, metadata under `audit-meta:<issueKey>:<runId>`, and Sign-Off binds to the exact `auditId`/`contractVersion`/`diffStagedAt` snapshot. (Plain KVS `kvs.transact()` has no CAS conditions, and `keyPolicy: 'FAIL_IF_EXISTS'` TTL locks are unsafe because @forge/kvs TTL deletion is asynchronous up to 48 hours.) |
| `audit-meta:<issueKey>:<runId>` | `{ auditId, issueKey, origin, contractVersion, diffStagedAt, itemIds, startedAt, updatedAt, summary }` | Immutable-header metadata for one audit run (`runId`), storing the snapshotted `itemIds` list so reads stay drift-free if `contract:<issueKey>` is edited later. |
| `audit:<issueKey>:<runId>:<itemId>` | `PersistedItemSubmission` | Kept per item because Constitution §2 and Spec AC12 explicitly require parallel-safe batch writes without read-modify-write overwrites. Written independently via `kvs.set` and assembled on read via direct `kvs.batchGet`/`kvs.get` using `audit-meta.itemIds` (zero `BEGINS_WITH` scan). |
| `signoff:<issueKey>` | `SignOffRecord` | Latest human sign-off (`decision`, `signedOffBy` from `context.accountId`, `auditId`, `contractVersion`, `diffStagedAt`, `jiraCommentId`). |
| `bb-repo-index` | `BitbucketRepoConnection[]` | Explicitly connected Bitbucket Cloud repositories (authoritative allowlist; events from unconnected repos are rejected). Persists `secretConfigured` boolean and `secretUpdatedAt` only—never raw secrets. |
| `bb-secret:<wsUuid>:<repoUuid>` | Encrypted `string` *(KVS Secret Store)* | Per-repository webhook HMAC secret stored exclusively via `kvs.setSecret()` / `kvs.getSecret()` / `kvs.deleteSecret()`. Tenant-isolated per installation; deleted on repository disconnect. |
| `bb-event:<repoUuid>:<eventKey>` | `{ status, issueKey, timestamp, recordedAt }` | Event idempotency record (separate from audit `runId` / `audit-latest`). |
| `bb-activity:<issueKey>` | `BitbucketActivityState` | Latest Bitbucket push/staging status, provenance, diff summary, and diagnostic message displayed in the Jira Issue Panel. |
| `bb-unmatched:<repoUuid>:<eventKey>` | `{ eventKey, repositoryUuid, branch, status, candidateKeys, reason, pushTimestamp, recordedAt }` | Unmatched or ambiguous push diagnostic (never staged against an unrelated Jira issue). |

---

## 4.1 V5 Bitbucket Push-Event Proposed Scope & Compatibility Constraint

- **Proposed scope (NOT added to `manifest.yml` on this app ID):** `read:repository:bitbucket` (required for `avi:bitbucket:push:repository` triggers and `GET /2.0/repositories/{workspace}/{repo_slug}/diff/{spec}`).
- **Approval implication:** Adding `read:repository:bitbucket` to a deployed app triggers a **MAJOR version upgrade** requiring admin re-approval on every installed site.
- **Verified Forge compatibility constraint:** SpecGate (`app.id: ari:cloud:ecosystem::app/843d231a-f5d4-4ee7-b358-326bf7db3d07`) is deployed with single-site required-app compatibility (`jira.required: true`, `confluence.required: false`), which supports **only Jira and Confluence**. Subscribing to `avi:bitbucket:push:repository` and invoking `api.asApp().requestBitbucket(...)` requires installing onto a **Bitbucket shared team workspace** (`forge install -p bitbucket`), which requires either a separate Bitbucket companion Forge app or **Forge Global Apps (EAP)** (optional-only compatibility — irreversible after deploy). Per V5 §1–§2, `manifest.yml` compatibility and production scopes remain unchanged.

---

## 4.2 V6 Bitbucket Cloud Pipelines Ingestion (Stage 1)

- **Pattern**: Bitbucket Cloud Pipelines (Atlassian-managed CI) computes the cumulative `merge-base..HEAD` feature-branch diff and POSTs a signed JSON payload directly to a **static** Forge Web Trigger (`specgate-bitbucket-pipeline`, `urlFormat: v2`, `response.type: static`).
- **Platform Impact**: Zero `permissions.external.fetch`, zero dynamic web triggers, zero new OAuth scopes (server-side admin check reuses existing `read:jira-work` via `GET /rest/api/3/mypermissions`), zero Bitbucket compatibility migration, `Runs on Atlassian` preserved.
- **Security**: Per-repo HMAC-SHA256 secret stored in `@forge/kvs` Secret Store (`kvs.setSecret` / `getSecret` / `deleteSecret`), 5-minute replay window, `crypto.timingSafeEqual` over exact raw body, UUID allowlist check before diff staging, 4 MiB ingress cap below Forge's 5 MB invocation ceiling.
- **Stage 2 (Pending)**: Automatic Rovo invocation through Jira Automation is intentionally deferred until Stage 1 passes live Bitbucket Cloud testing.

---

## 5. Context Discovery Flow (P0 Explicit -> P2 TWG -> P1 CQL Fallback)

```text
buildOrRefreshContract(issueKey)
  │
  ├─► [P0] Jira Client: fetch issue summary, description, acceptance criteria, remoteLinks
  │         (sourceType: 'jira_issue')
  │
  ├─► [P0] Extract explicit Confluence page IDs from Jira remoteLinks
  │         └─► Confluence Client: GET /wiki/api/v2/pages/{id}?body-format=storage (sourceType: 'confluence_explicit')
  │               └─► If requestConfluence fails (e.g., Jira-only install / Confluence unconnected):
  │                     degrade gracefully to Jira-only + manual edit, set non-blocking UI banner, discoveryMode = 'explicit_only'
  │
  ├─► [P2] Teamwork Graph Client (api.asUser().requestTeamworkGraph — single-attempt probe)
  │         ├─► Success & non-empty related Confluence pages not in explicit list:
  │         │     fetch page bodies via ?body-format=storage (sourceType: 'confluence_teamwork_graph')
  │         │     discoveryMode = 'teamwork_graph'
  │         └─► Empty, error, or unavailable (lock fallback without further TWG debugging):
  │               │
  │               ▼
  │         [P1] Confluence CQL Fallback (/wiki/rest/api/search?cql=...)
  │               ├─► Hits found (deduped against explicit IDs, top 3 pages):
  │               │     fetch page bodies via ?body-format=storage (sourceType: 'confluence_cql')
  │               │     discoveryMode = 'fallback_cql'
  │               └─► Zero hits / Confluence unavailable:
  │                     discoveryMode = 'explicit_only' (with non-blocking banner if requestConfluence failed)
  │
  └─► [P0] src/core/contractParser.extractContract(sources)
            (headings/labels/ADR mapping, ADR Consequences enabled=false, 15-item active cap)
```

---

## 6. UI Refresh Strategy (UI Kit `render: native`)

Because Rovo Agent execution (`rovo.open()`) and external MCP client calls (`stage-diff`, `submit-verification`) mutate KVS asynchronously outside the panel's direct React state:

1. **Initial Load**: On mount, `useEffect` invokes `getIssuePanelState` resolver to load `{ contract, stagedDiff, auditReport, signOff, staleStatus }` and checks `rovo.isEnabled()`.
2. **Active Audit Polling**:
   - When the user clicks **Audit with SpecGate Auditor**, the panel awaits `invoke('startAuditRun', { issueKey })` (allocating the fresh `runId`), sets `isPolling = true` (`pollStartedAt = Date.now()`), and calls `rovo.open(...)`.
   - While `isPolling === true`, a `setInterval` ticks every **`5,000 ms` (~5s)** calling `getIssuePanelState`:
     - Stops automatically as soon as `auditReport.remainingItemIds.length === 0` (full contract coverage reached), OR
     - Stops automatically after **`180,000 ms` (~3 minutes)** max elapsed polling time, surfacing a subtle notice alongside the permanent `"Rovo not responding?"` hint.
   - Cleanup clears the interval on unmount or issue change.
3. **Manual Refresh**: A **Refresh** button is always enabled in the panel header so users can immediately pull diffs/audits pushed from an external IDE via MCP (`stage-diff`, `submit-verification`) or manually inspect partial batch progress without waiting for a poll tick.

---

## 7. Test Runner Choice (`node --test` + Plain ESM JS & JSDoc)

- **Observed Environment**: Local `node -v` is `v26.13.1`; Forge runtime in `specgate-forge/manifest.yml` is `nodejs24.x`; `specgate-forge/.eslintrc` configures `sourceType: "module"` and `ecmaVersion: 2023` with no TypeScript parser.
- **Decision**: Keep `specgate-forge/package.json` **without** `"type": "module"`, use **Plain ESM `.mjs` JavaScript + JSDoc** in `src/core/`, and keep `.js`/`.jsx` in `src/forge/` & `src/frontend/`, tested locally with Node's built-in **`node --test`** runner (`node --test`).
- **Rationale**:
  1. Zero transpilation or extra TypeScript dependencies (`tsconfig.json`, `@typescript-eslint/*`, build step eliminated).
  2. Spike 1.1 live Jira testing proved `"type": "module"` in `package.json` breaks Forge Webpack's `@forge/resolver` runtime interop (`TypeError: out_namespaceObject is not a constructor`). Keeping `package.json` without `"type": "module"` and using `.mjs` in `src/core/` lets `node --test`, `npm run lint`, `forge lint`, `forge deploy`, and Forge runtime all work cleanly together.
  3. JSDoc `@typedef` / `@param` / `@returns` annotations give strong editor IntelliSense for every data contract (`SpecContract`, `StagedDiff`, `AuditReport`, `VerifiedVerdictItem`, `SignOffRecord`) while keeping `src/core/` 100% dependency-free.

---

## 8. Unit Test Matrix (`src/core/`)

All tests run locally with zero mocks of Forge SDKs (`node --test`).

### 8.1 `diffParser.test.js`

| Test Case | Input / Scenario | Expected Output & Spec Link |
| :--- | :--- | :--- |
| `DP-01` | Standard multi-file git diff (`a/src/a.js`, `b/src/a.js`) | Normalizes `filePath` to `src/a.js`, extracts `addedLineCount` & `removedLineCount` (`AC5`). |
| `DP-02` | Diff with `package-lock.json`, `yarn.lock`, `pnpm-lock.yaml`, `Cargo.lock`, `go.sum` | Lockfiles omitted from `diffText` and `files`; all listed in `strippedFiles` (`AC6`, Const §3). |
| `DP-03` | Diff with `GIT binary patch` and `Binary files ... differ` blocks | Binary sections stripped from `diffText` and recorded in `strippedFiles` (`AC6`, Const §3). |
| `DP-04` | Diff with minified/single-line bloat hunk (e.g., line > 1,000 chars in `dist/bundle.min.js`) | Minified block stripped and recorded in `strippedFiles` (Const §3). |
| `DP-05` | Sanitized diff exceeding `184,320` UTF-8 bytes (180 KiB) | `storedBytes <= 184,320`, `truncated === true`, `originalBytes > 184,320`, clean boundary cut (`AC7`, Const §3). |
| `DP-06` | Single-shot `get-staged-diff` cap (~10–16 KiB) with overflow files | Returns `truncated === true`, `diffText` within cap, and `omittedFiles` listing `{ path, addedLines }` (`AC8`). |
| `DP-07` | Hunk line-number indexing (`@@ -10,2 +25,4 @@`) across multiple hunks | Maps every `+` line to its exact 1-based new-file line number (`L25`, `L26`, ...) (`AC14`). |
| `DP-08` | Empty / whitespace-only / non-diff input | Returns structured validation error (`SCHEMA_VALIDATION_ERROR`) cleanly without throwing (Const §2). |

### 8.2 `contractParser.test.js`

| Test Case | Input / Scenario | Expected Output & Spec Link |
| :--- | :--- | :--- |
| `CP-01` | Jira issue fixture with `## Acceptance Criteria`, `## Out of Scope`, and inline `[Edge Case]` item | Maps AC bullets to `requirement`, Out of Scope to `out_of_scope`, inline override to `edge_case` (`AC3`, §3.1.1). |
| `CP-02` | Confluence PRD fixture (`Requirements`, `Constraints`, `Edge Cases`, `Out of Scope` headings/bold labels) | Maps all 4 categories accurately with `sourceId` provenance (`AC1`, `AC3`, §3.1.1). |
| `CP-03` | Confluence ADR fixture with `## Decision` and `## Consequences` | `Decision` -> `constraint` (`enabled: true`); `Consequences` -> `constraint` (`enabled: false`, increments `autoDisabledCount`) (`AC3`, §3.1.1). |
| `CP-04` | Overflow fixture with 20 checkable bullets across Jira + Confluence | First 15 non-Consequences items get `enabled: true`; items 16–20 retained with `enabled: false`; `autoDisabledCount === 5` (`AC3`, §3.1.1). |
| `CP-05` | Unheaded Jira issue fallback (no recognized headings, summary + paragraph) | Produces `REQ-1` from summary/description (`§3.1.1`). |
| `CP-06` | Duplicate bullets across Jira issue and Confluence page | Deduplicates normalized `(category, description)`, preserving first source order (`§3.1.1`). |
| `CP-07` | Deterministic re-run, manual edit merge & `nextSeq` deletion safety | Identical inputs yield identical IDs; deleting highest-numbered item (`REQ-3`) and adding a new item allocates `REQ-4` via `nextSeq` (never reuses `REQ-3`); saving increments `version` (`AC4`). |

### 8.3 `evidenceValidator.test.js` (and `payloadParser.test.js`)

| Test Case | Input / Scenario | Expected Output & Spec Link |
| :--- | :--- | :--- |
| `EV-01` | Valid single-line citation with leading `+` marker, extra spaces, and fake `lineRange: "L999"` | Strips `+`, normalizes spaces, matches exact hunk line, ignores `"L999"`, outputs computed `'L12'` (`AC14`). |
| `EV-02` | Trivial snippet (`"}"`, `"return;"`, 10 chars, or < 6 alphanumeric chars) | Downgraded to `Unverified Evidence`, `evidenceValid: false`, descriptive `validationError` (`AC15`, Const §4). |
| `EV-03` | Case mismatch on snippet (`const TTLSECONDS = 900;` vs `const ttlSeconds = 900;`) | Downgraded to `Unverified Evidence` (`AC15`, Const §4). |
| `EV-04` | `Satisfied` or `Conflict` citing missing `filePath` or context/deleted (`-`) line | Downgraded to `Unverified Evidence`, `lineRange: null` (`AC19`). |
| `EV-05` | `Drifted` on `requirement`/`constraint`/`edge_case` with NO citation | Preserved as `Drifted`, `displayStatus: 'Drifted (absence, human to confirm)'`, `confirmationRequired: true`, `lineRange: null` (`AC16`). |
| `EV-06` | `Drifted` with non-empty invalid `filePath` or non-matching `snippet` | Downgraded to `Unverified Evidence` (`AC17`). |
| `EV-07` | `out_of_scope` `Satisfied` with NO citation vs `out_of_scope` `Conflict` without valid citation | `Satisfied` -> `confirmationRequired: true`, `'Satisfied (no changes detected, human to confirm)'`; `Conflict` without valid citation -> `Unverified Evidence` (`AC18`). |
| `EV-08` | Multi-batch merge + missing coverage assembly | Merging two independent per-item batches yields full coverage; missing item renders as `proposedVerdict: 'Missing'`, `verdict: 'Unverified Evidence'` (`AC12`). |
| `EV-09` | Origin enforcement across channels | `submit-audit` -> `'rovo'`, `submit-verification` -> `'ide-self-audit'`, demo -> `'sample'`, ignoring any client `origin` field (`AC20`). |
| `EV-10` | `payloadParser`: fenced JSON (```` ```json ... ``` ````), `Unverified Evidence` omitted-file verdict & truncated JSON | Strips fences cleanly; preserves submitted `Unverified Evidence` (`evidenceValid: false`); malformed/truncated JSON returns `SchemaErrorResponse` with `retryHint` (`AC12`, `AC13`, Const §2). |
