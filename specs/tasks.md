# SpecGate Implementation Tasks

**Start Date:** 2026-12-14  
**Target Submission:** 2026-12-21  
**Hard Deadline:** 2026-12-22 12:00 PM PT  
**Priority Legend:** `P0` = Core demo & gate loop | `P1` = CQL fallback & MCP IDE workflow | `P2` = Teamwork Graph discovery

> **Execution Rule:** Every task is scoped to **<= 45 minutes**, maps to `specs/spec.md` / `specs/constitution.md`, and carries an explicit verification command. Do not skip Phase 1 go/no-go gates before writing dependent Phase 3/4 code.

---

## Schedule Overview

| Phase | Dates | Focus |
| :--- | :--- | :--- |
| **Phase 1: Platform Spike** | Dec 14 – Dec 15 (Time-box: 1 day) | Validate unverified Forge/Rovo/MCP/TWG/KVS behaviors on Jira Cloud dev site |
| **Phase 2: Pure Core (`src/core/`)** | Dec 15 – Dec 16 | Test-first implementation of pure domain logic + `node --test` suite |
| **Phase 3: Forge Adapters & Actions (`src/forge/`)** | Dec 17 – Dec 18 | KVS persistence, Jira/Confluence/TWG clients, resolvers, `submit-audit`, `rovo:mcp` |
| **Phase 4: UI Kit Panel, Sign-Off, Demo & README** | Dec 19 – Dec 20 | `render: native` UI Kit panel, polling, Load Demo Scenario, Sign-Off, Judge README |
| **Phase 5: Submission & Packaging** | Dec 20 – Dec 21 (Dec 22 AM buffer) | Distribution link, fresh-site install test, demo script & video, Devpost submission |

---

## Phase 1: Platform Spike (Time-box: 1 Day — Dec 14–15)

- [x] **1.1 [P0] Verify ESM (`"type": "module"` vs `.mjs`), ESLint, and `rovo:mcp` / `app.rovo` manifest lint (`<= 30m`)**
  - **Files:** `specgate-forge/package.json`, `specgate-forge/manifest.yml`
  - **Spec:** Constitution §5, §6; UNVERIFIED `U1`, `U6`
  - **Verification:** `Set-Location specgate-forge; node --test --help; npm run lint; forge lint`
  - **Go/No-Go Gate:** `forge lint` passes with `rovo:agent`, `rovo:mcp`, `action`, and `jira:issuePanel`; `node --test` and `eslint` both accept ESM `.js` files.
  - **Fallback Decision:** Keep `app.rovo` omitted unless `forge lint` explicitly requires it; if `"type": "module"` conflicts with Forge webpack or ESLint, keep `package.json` without `"type": "module"` and use `.mjs` in `src/core/`.

- [x] **1.2 [P0] Spike `rovo:agent` + `rovo.isEnabled()` / `rovo.open()` + single-shot ~10–16 KiB `get-staged-diff` response on Jira dev site (`<= 45m`)** *(Verified live on `one-atlas-toub.atlassian.net/browse/KAN-1`; U2 resolved — single-shot `14,191`-byte diff succeeded without truncation)*
  - **Files:** `specgate-forge/manifest.yml`, `specgate-forge/src/frontend/index.jsx`, `specgate-forge/src/index.js`, `specgate-forge/src/resolvers/index.js` (temporary spike probe, cleaned or kept minimal)
  - **Spec:** Spec §3.2 (`AC8`), §3.3 (`AC9`, `AC10`); UNVERIFIED `U2`
  - **Verification:** `Set-Location specgate-forge; forge deploy -e development --non-interactive; forge install --site <dev-site> --product jira -e development --non-interactive` and invoke `rovo.open()` in Jira issue view.
  - **Go/No-Go Gate:** `rovo.isEnabled()` resolves, `rovo.open({ type: 'forge', agentKey, agentName, prompt })` opens `SpecGate Auditor`, and a single-shot ~10–16 KiB `get-staged-diff` response succeeds without Rovo truncation/error.
  - **Fallback Decision:** Do NOT build multi-call diff chunking (`get-diff-summary` + `get-diff-file`) unless this spike proves single-shot ~10–16 KiB fails/truncates in Rovo; if it fails/truncates, switch to `get-diff-summary` + `get-diff-file` and update `specs/` per Constitution §6. If `rovo.open()` is inactive on the dev site, rely on **Load Demo Scenario** + IDE MCP (`submit-verification`).

- [x] **1.3 [P0/P1] Spike `action` payload `context` fields (`issueKey`, `accountId`) in Rovo Agent vs `rovo:mcp` (`<= 45m`)** *(Verified live via external MCP on `KAN-1`; U3 resolved — `fnContext.principal.accountId` carries identity, `payload.context.accountId` is `null` with `hasJiraContext: false`, `asUser().requestJira` returned HTTP 200 after OAuth 2.1 consent, `stage-diff` persisted to `@forge/kvs` with `source: 'mcp_ide'`)*
  - **Files:** `specgate-forge/src/index.js`, `specgate-forge/src/resolvers/index.js`, `specgate-forge/src/frontend/index.jsx`, `specgate-forge/package.json`
  - **Spec:** Spec §3.3.1, §3.6; UNVERIFIED `U3`
  - **Verification:** Trigger spike `action` from Rovo Agent chat and via `https://mcp.atlassian.com/forge/<appId>` (after toggling tools in **Atlassian Admin > Apps > Connected apps**), inspect `forge logs -e development`.
  - **Go/No-Go Gate:** Confirm whether `payload.context.issueKey` and `payload.context.accountId` are present in both channels.
  - **Fallback Decision:** Always declare `issueKey` as an explicit primitive `string` input on actions (never depend solely on `context.issueKey`), and handle missing `accountId` in MCP gracefully by falling back to CQL/explicit links.

- [x] **1.4 [P0/P1] Spike `app.compatibility` (`jira` + `confluence`), Confluence REST v2 (`?body-format=storage`) + CQL, and Developer Console distribution link (`<= 45m`)** *(Verified live on `one-atlas-toub.atlassian.net/browse/KAN-1`; U4 resolved — before Confluence install returned HTTP 403 caught cleanly as `confluenceAvailable: false`, `jiraOnlyFallback: true`; after Confluence install, CQL `type=page` returned HTTP 200 with 3 hits, `remotelink` extracted page ID `753961`, and REST v2 `body-format=storage` returned HTTP 200 with `3984` chars)*
  - **Files:** `specgate-forge/manifest.yml`, `specgate-forge/src/resolvers/index.js`
  - **Spec:** Spec §3.1 (`AC2`), §3.5; UNVERIFIED `U4`
  - **Verification:** `Set-Location specgate-forge; forge lint; forge deploy -e development --non-interactive; forge install --upgrade --site <dev-site> --product jira -e development --non-interactive` (and connect Confluence); test `GET /wiki/api/v2/pages/{id}?body-format=storage` (`read:page:confluence`) verifying non-empty storage body, test `GET /wiki/rest/api/search?cql=...` (`search:confluence`), test Jira-only failure path, and verify Developer Console distribution link (noting paid-only applies to Marketplace only, while `compatibility` cannot be removed post-deploy and requires judges to connect Confluence).
  - **Go/No-Go Gate:** `GET /wiki/api/v2/pages/{id}?body-format=storage` returns non-empty storage body with `read:page:confluence`, `search:confluence` CQL succeeds, distribution link works, and `requestConfluence` failure degrades cleanly to Jira-only mode.
  - **Fallback Decision:** Because `compatibility` cannot be removed after deploy, confirm compatibility posture before `production` deploy; if Confluence cannot be connected or fails at runtime on a judge's Jira-only site, the P0 graceful Jira-only degradation + non-blocking banner keeps full contract editing, diff staging, audit, and sign-off working.

- [x] **1.5 [P2] Spike `api.asUser().requestTeamworkGraph` single-attempt availability probe (`<= 30m`)** *(Verified live on `KAN-1` (`v4.1.0`); U5 resolved — `specgate_twgEcho` returned `Echo OK: true` and `specgate_jiraHierarchy` returned HTTP 200 with 0 GraphQL errors; confirmed `[company]_[operation]` naming and `JiraWorkItem` fields `id`/`key`/`summary`/`webUrl`; keep TWG as P2 non-blocking enricher)*
  - **Files:** `specgate-forge/manifest.yml`, `specgate-forge/src/resolvers/index.js`
  - **Spec:** Spec §3.1 (`AC1`, `AC2`), §3.6 (`AC24`); UNVERIFIED `U5`
  - **Verification:** Run one `api.asUser().requestTeamworkGraph(...)` probe in dev resolver and inspect `forge logs -e development`.
  - **Go/No-Go Gate:** Confirm on a single attempt whether TWG returns Jira-to-Confluence edges on the dev site.
  - **Fallback Decision:** Strict single-attempt gate: if empty or unavailable on the dev site, lock the explicit-links + CQL fallback and move on immediately without debugging TWG further.

- [x] **1.6 [P0] Spike direct `@forge/kvs` `get`/`set`/`batchGet` & 180 KiB serialized JSON cap (`<= 30m`)** *(Verified live on `KAN-1`; U6 resolved — key `spike16:margin:KAN-1` wrote & read back `182,752` UTF-8 bytes (`141,172` chars) with `readBackMatches: true`, `prefixQueryMatched: true`, `cleanedUp: true`; pre-write oversize guard blocked `212,729` B (`KVS_PAYLOAD_TOO_LARGE`))*
  - **Files:** `specgate-forge/src/resolvers/index.js`
  - **Spec:** Constitution §2, §3; UNVERIFIED `U6`
  - **Verification:** Write `audit-meta` + 3 `audit:<issue>:<run>:<itemId>` keys via `kvs.set`, read via `kvs.batchGet`, and write a `StagedDiff` payload where `Buffer.byteLength(JSON.stringify(value), 'utf8') <= 184320`; verify in `forge logs -e development`.
  - **Go/No-Go Gate:** Direct `kvs.get`/`kvs.set`/`kvs.batchGet` and 180 KiB JSON write succeed under the 240 KiB KVS limit without `BEGINS_WITH` queries.
  - **Fallback Decision:** If 180 KiB JSON approaches 240 KiB, lower the `StagedDiff` JSON cap to 160 KiB in `specs/constitution.md` and `specs/spec.md` before Phase 2.

- [x] **1.7 [P0] Spike Jira REST v3 comment ADF write-back (`write:jira-work`) & `/rest/api/3/myself` (`read:jira-user`) on `KAN-1` (`<= 30m`)** *(Verified live on `KAN-1` (`v4.3.0`); `/rest/api/3/myself` returned HTTP `200` with `displayName: "Shaik Dadapeer"` (`accountId: 712020:494db325-5992-4da1-a40d-6b921f7255e4`), and `POST /rest/api/3/issue/KAN-1/comment` with ADF `version: 1, type: "doc"` returned HTTP `201` with `commentId: "10000"`)*
  - **Files:** `specgate-forge/src/resolvers/index.js`, `specgate-forge/src/frontend/index.jsx`
  - **Spec:** Spec §3.5 (`AC21`); Plan §1.1, §2
  - **Verification:** Call `GET /rest/api/3/myself` (`read:jira-user`) and `POST /rest/api/3/issue/KAN-1/comment` (`write:jira-work`) with an ADF `body` (`version: 1, type: 'doc'`) via `api.asUser().requestJira`; verify `201 Created`, `jiraCommentId`, and `displayName` in `forge logs -e development`.
  - **Go/No-Go Gate:** Confirm exact Jira REST v3 ADF comment payload accepted by Jira Cloud and `signedOffByDisplayName` resolution before writing `traceabilityFormatter.mjs` in Phase 2 Task 2.5.

- [x] **1.8 [P0] Capture real Jira ADF, remotelink, and Confluence Storage XHTML fixtures from `one-atlas-toub.atlassian.net` (`<= 30m`)** *(Captured from `KAN-4`, PRD `3047428`, ADR `2883615` under `specgate-forge/src/core/__fixtures__/`; verified §3.1.1 headings: Jira `Acceptance Criteria` + `Out of Scope` + `[Edge Case]` + `code` marks, PRD `Requirements`/`Constraints`/`Edge Cases`/`Out of Scope`, ADR `Context`/`Decision`/`Consequences`; revealed real Confluence paste wraps markdown bullets in `<ac:structured-macro ac:name="code"><ac:plain-text-body><![CDATA[...]]></ac:plain-text-body></ac:structured-macro>`)*
  - **Files:** `specgate-forge/src/core/__fixtures__/jira-issue.json`, `specgate-forge/src/core/__fixtures__/jira-remotelinks.json`, `specgate-forge/src/core/__fixtures__/confluence-prd.json`, `specgate-forge/src/core/__fixtures__/confluence-prd.storage.xhtml`, `specgate-forge/src/core/__fixtures__/confluence-adr.json`, `specgate-forge/src/core/__fixtures__/confluence-adr.storage.xhtml`
  - **Spec:** Spec §3.1.1 (`AC1`–`AC3`)
  - **Verification:** Save genuine REST responses from `one-atlas-toub.atlassian.net` into `specgate-forge/src/core/__fixtures__/`, extract/normalize `.json` and `.xhtml` fixtures preserving authentic Atlassian payloads, and verify every required heading/structure in §3.1.1 is present before starting Phase 2.

- [x] **1.11 [P0] Early Production Deploy, Scope Freeze & Fresh-Site Distribution Link Check (`<= 45m`)** *(SCOPES FROZEN — deployed `v2.0.0` to `production`, `Runs on Atlassian` eligible. Fresh-site test via **Sharing** link on `shaik407.atlassian.net` (`KAN-1`, second Atlassian account) verified: Jira-only install & panel render, `rovo.isEnabled() === false` guard, TWG HTTP `200`, `HTTP 404` Confluence-not-provisioned graceful fallback (`jiraOnlyFallback: true`), and `Atlassian Admin -> Apps -> Sites -> <site> -> Connected apps -> SpecGate -> TOOLS -> Expose tools to MCP-compatible apps (Disabled by default) -> Enable tools`. Confirmed selecting Confluence during install on a Jira-only site without Confluence provisioned fails Atlassian's installer, so README must instruct Jira-only sites to select Jira only. Final full-feature production release & QA remain in Tasks `5.1`–`5.2`.)*
  - **Files:** `specgate-forge/manifest.yml` (scope freeze check), `specs/plan.md` (record production deployment & scope freeze)
  - **Spec:** Constitution §1; Plan §1.1, §2
  - **Verification:** Confirm Spike `1.7` passed in `development`, run `npm run lint` and `forge lint`, run `forge deploy -e production --non-interactive` (with `--approve MAJOR_VERSION_RULE` if prompted), enable **Sharing** in Developer Console, and verify install + panel render on a fresh Jira Cloud site.
  - **Go/No-Go Gate:** Scopes frozen in `production` with `Runs on Atlassian` eligibility and working distribution link before full Phase 2–4 buildout.

---

## Phase 2: Pure Core (`src/core/` + `node --test`) — Dec 15–16

- [x] **2.1 [P0] Implement `src/core/diffParser.mjs` & `diffParser.test.mjs` (Test-First Slice) (`<= 45m`)** *(Also includes `src/core/kvsGuard.mjs` & `kvsGuard.test.mjs` for Forge KVS key regex, depth, and 180 KiB / 200 KiB UTF-8 byte-budget validation)*
  - **Files:** `specgate-forge/src/core/diffParser.mjs`, `specgate-forge/src/core/__tests__/diffParser.test.mjs`
  - **Spec:** Constitution §3, §5; Spec §2.2, §3.2 (`AC5`–`AC8`), §3.4 (`AC14`)
  - **Verification:** `Set-Location specgate-forge; node --test src/core/__tests__/diffParser.test.mjs`

- [x] **2.2 [P0] Implement `src/core/payloadParser.mjs` & `payloadParser.test.mjs` (`<= 30m`)**
  - **Files:** `specgate-forge/src/core/payloadParser.mjs`, `specgate-forge/src/core/__tests__/payloadParser.test.mjs`
  - **Spec:** Constitution §2, §5; Spec §2.3, §2.5, §3.3 (`AC12`, `AC13`)
  - **Verification:** `Set-Location specgate-forge; node --test src/core/__tests__/payloadParser.test.mjs`

- [x] **2.3 [P0] Implement `src/core/evidenceValidator.mjs` & `evidenceValidator.test.mjs` (`<= 45m`)**
  - **Files:** `specgate-forge/src/core/evidenceValidator.mjs`, `specgate-forge/src/core/__tests__/evidenceValidator.test.mjs`
  - **Spec:** Constitution §4, §5; Spec §2.3, §3.4 (`AC14`–`AC20`)
  - **Verification:** `Set-Location specgate-forge; node --test src/core/__tests__/evidenceValidator.test.mjs`

- [x] **1.9 [P0] Spike Rovo `SpecGate Auditor` truncated `get-staged-diff` (`omittedFiles`) & multi-batch `submit-audit` with `evidenceValidator` (`<= 30m`)** *(Verified live on `KAN-1` (`v4.4.0`): 2x 12-item runs completed with 100% `parseOk`, `remainingCount: 0`, 90.9%–100% citation validity, deterministic downgrade catching 1 miss)*
  - **Files:** `specgate-forge/src/index.js`, `specgate-forge/src/core/diffParser.mjs`, `specgate-forge/src/core/payloadParser.mjs`, `specgate-forge/src/core/evidenceValidator.mjs`
  - **Spec:** Constitution §2–§4; Spec §3.2 (`AC8`), §3.3 (`AC12`, `AC13`), §3.4 (`AC14`–`AC20`)
  - **Verification:** Feed a >16 KiB diff through `diffParser` so `get-staged-diff` returns `truncated: true` and `omittedFiles`; run `SpecGate Auditor` on `KAN-1` and inspect `forge logs -e development` to verify omitted-file items are marked `Unverified Evidence` (never `Drifted`), batches stay 3–5 items, and `evidenceValidator` computes `lineRange` cleanly.

- [x] **1.10 [P0/P1] Spike 180 KiB diff truncator + lockfile/binary strip & `rovo:mcp` `submit-verification` + per-item `kvs.batchGet` round-trip (`<= 30m`)** *(Verified live on `KAN-1` (`v4.4.0`): 46,771 B -> 46,562 B stripped `package-lock.json`, `get-staged-diff` capped at 15,153 B with `truncated: true` and 38 `omittedFiles`, both `REQ-3` & `REQ-4` marked `Unverified Evidence` with `omittedFileDriftedFlagged: false`)*
  - **Files:** `specgate-forge/src/index.js`, `specgate-forge/src/resolvers/index.js`, `specgate-forge/src/core/diffParser.mjs`, `specgate-forge/src/core/evidenceValidator.mjs`
  - **Spec:** Constitution §2–§4; Spec §3.2 (`AC6`, `AC7`), §3.6 (`AC25`–`AC27`)
  - **Verification:** Stage a >180 KiB diff containing lockfiles/binaries via `stage-diff` (`diffParser` 180 KiB cap), call `submit-verification` via MCP with fenced JSON, and confirm `kvs.batchGet` assembles per-item `audit:<issueKey>:<runId>:<itemId>` verdicts with `origin: 'ide-self-audit'` and `storedBytes <= 184,320`.

- [x] **2.4 [P0] Implement `src/core/contractParser.mjs` & `contractParser.test.mjs` (headings, ADR `Consequences`, 15-item cap) (`<= 45m`)**
  - **Files:** `specgate-forge/src/core/contractParser.mjs`, `specgate-forge/src/core/__tests__/contractParser.test.mjs`
  - **Spec:** Constitution §1, §5; Spec §2.1, §3.1, §3.1.1 (`AC1`–`AC4`)
  - **Verification:** `Set-Location specgate-forge; node --test src/core/__tests__/contractParser.test.mjs`

- [x] **2.5 [P0] Implement `src/core/traceabilityFormatter.mjs`, `src/core/demoScenario.mjs` & unit tests (`<= 45m`)**
  - **Files:** `specgate-forge/src/core/traceabilityFormatter.mjs`, `specgate-forge/src/core/demoScenario.mjs`, `specgate-forge/src/core/__tests__/traceabilityFormatter.test.mjs`, `specgate-forge/src/core/__tests__/demoScenario.test.mjs`
  - **Spec:** Constitution §5; Spec §2.4, §3.3 (`AC11`), §3.5 (`AC21`, `AC23`)
  - **Verification:** `Set-Location specgate-forge; node --test src/core/__tests__/*.test.mjs; npm run lint`

---

## Phase 3: Forge Adapters, Resolvers, Rovo Actions & MCP (`src/forge/`) — Dec 17–18

- [x] **3.1 [P0] Implement `src/forge/storage/kvsStore.js` (KVS schema & per-item parallel-safe audit assembly) (`<= 45m`)**
  - **Files:** `specgate-forge/src/forge/storage/kvsStore.js`
  - **Spec:** Constitution §2, §3, §5; Spec §2.1–§2.4, §3.3 (`AC10`, `AC12`)
  - **Verification:** `Set-Location specgate-forge; npm run lint`

- [x] **3.2 [P0] Implement `src/forge/clients/jiraClient.js` (issue details, remote links, comment write-back) (`<= 45m`)**
  - **Files:** `specgate-forge/src/forge/clients/jiraClient.js`
  - **Spec:** Spec §3.1, §3.5 (`AC21`)
  - **Verification:** `Set-Location specgate-forge; npm run lint`

- [x] **3.3 [P0/P1] Implement `src/forge/clients/confluenceClient.js` (P0 explicit `GET /wiki/api/v2/pages/{id}?body-format=storage` + P1 CQL fallback + graceful error return for Jira-only installs handling HTTP `401`/`403`/`404`) (`<= 45m`)**
  - **Files:** `specgate-forge/src/forge/clients/confluenceClient.js`
  - **Spec:** Spec §3.1 (`AC1`, `AC2`), §4
  - **Verification:** `Set-Location specgate-forge; npm run lint`

- [x] **3.4 [P2] Implement `src/forge/clients/twgClient.js` (Teamwork Graph discovery with automatic fallback) (`<= 45m`)**
  - **Files:** `specgate-forge/src/forge/clients/twgClient.js`
  - **Spec:** Spec §3.1 (`AC1`, `AC2`), §3.6 (`AC24`), §4
  - **Verification:** `Set-Location specgate-forge; npm run lint`

- [x] **3.5 [P0] Implement `src/forge/services/auditService.js` (unified diff staging, contract build/save, fresh run init, shared batch validate, sign-off with `context.accountId`, demo scenario) (`<= 45m`)**
  - **Files:** `specgate-forge/src/forge/services/auditService.js`
  - **Spec:** Constitution §2–§5; Spec §3.1–§3.5 (`AC1`–`AC23`)
  - **Verification:** `Set-Location specgate-forge; npm run lint`

- [x] **3.6 [P0/P1] Wire `src/forge/handlers/resolvers.js`, `src/forge/handlers/rovoActions.js`, `src/index.js`, and final `manifest.yml` (`<= 45m`)** *(Deployed `v4.5.0` to `development`, `Runs on Atlassian` eligible)*
  - **Files:** `specgate-forge/src/forge/handlers/resolvers.js`, `specgate-forge/src/forge/handlers/rovoActions.js`, `specgate-forge/src/index.js`, `specgate-forge/manifest.yml`
  - **Spec:** Constitution §1, §2, §4; Spec §3.3 (`AC10`–`AC13`), §3.5 (`AC21`), §3.6 (`AC24`–`AC27`)
  - **Verification:** `Set-Location specgate-forge; npm run lint; forge lint; forge deploy -e development --non-interactive`

- [x] **3.7 [P1] Verify MCP tools (`get-spec-contract`, `stage-diff`, `submit-verification`) end-to-end on Jira Cloud (`<= 45m`)** *(Verified live via `specgate-mcp` on `KAN-4` & `KAN-999` (`v4.5.0`): `get-spec-contract` built 15 active items from Jira + ADR + PRD, `stage-diff` stripped `package-lock.json` (`source: 'mcp_ide'`), `submit-verification` stripped fences, enforced `origin: 'ide-self-audit'`, computed `L4`/`L8`/`L1`, downgraded hallucinated `filePath` to `Unverified Evidence`, merged multi-batch `run-ide-self-audit-1797613972186-eqh8yc`, returned `INVALID_JSON` + `retryHint`, and rejected `KAN-999` with `MISSING_PREREQUISITE`)*
  - **Files:** `specgate-forge/manifest.yml` (admin toggle verification; no code edits unless bug found)
  - **Spec:** Spec §3.6 (`AC24`–`AC27`)
  - **Verification:** Enable tools in Atlassian Admin > Connected apps; call `get-spec-contract`, `stage-diff`, `submit-verification` via MCP client and verify `forge logs -e development` shows `origin: 'ide-self-audit'`.

---

## Phase 4: UI Kit Panel, Human Sign-Off, Demo Scenario & Judge README — Dec 19–20

- [x] **4.1 [P0] Build `ContractSection.jsx` & `DiffSection.jsx` (`render: native` UI Kit, including non-blocking Confluence degradation banner) (`<= 45m`)**
  - **Files:** `specgate-forge/src/frontend/components/ContractSection.jsx`, `specgate-forge/src/frontend/components/DiffSection.jsx`
  - **Spec:** Spec §3.1 (`AC3`, `AC4` + `autoDisabledCount` notice), §3.2 (`AC5`–`AC7` + truncation notice)
  - **Verification:** `Set-Location specgate-forge; npm run lint; forge lint`

- [x] **4.2 [P0] Build `AuditSection.jsx` & `SignOffSection.jsx` (Rovo guard, `startAuditRun` + `rovo.open()`, `Load Demo Scenario`, permanent `"Rovo not responding?"` hint, Sign-Off & stale banner) (`<= 45m`)**
  - **Files:** `specgate-forge/src/frontend/components/AuditSection.jsx`, `specgate-forge/src/frontend/components/SignOffSection.jsx`
  - **Spec:** Spec §3.3 (`AC9`–`AC11`), §3.4 (`AC14`–`AC20`), §3.5 (`AC21`–`AC23`)
  - **Verification:** `Set-Location specgate-forge; npm run lint; forge lint`

- [x] **4.3 [P0] Wire `src/frontend/index.jsx` with 5s/3m bounded active-run polling + manual Refresh and deploy (`<= 45m`)** *(Deployed `v4.6.0` to `development`, `Runs on Atlassian` eligible)*
  - **Files:** `specgate-forge/src/frontend/index.jsx`
  - **Spec:** Spec §3.1–§3.5; Plan §6
  - **Verification:** `Set-Location specgate-forge; npm run lint; forge lint; forge deploy -e development --non-interactive`; verify all workflows in Jira issue panel.

- [x] **4.4 [P0] Write Judge-focused `README.md` (architecture, Constitution invariants, `Load Demo Scenario` quickstart, Rovo & MCP setup) (`<= 45m`)**
  - **Files:** `README.md` (root) and/or `specgate-forge/README.md`
  - **Spec:** Constitution §1–§6; Spec §1–§4
  - **Verification:** `git status --short`; verify all commands (`node --test`, `npm run lint`, `forge lint`) listed in README execute accurately.

---

## Phase 5: Submission & Final Verification — Dec 20–21 (Dec 22 AM Buffer)

- [x] **5.1 [P0] Deploy to `production` environment, verify `Runs on Atlassian` eligibility, and generate Developer Console distribution link (`<= 45m`)** *(Deployed `v2.1.0` to `production`, `Runs on Atlassian` eligible — note: finalization changes below are local and have NOT been auto-deployed to production)*
  - **Files:** `specgate-forge/manifest.yml` (read-only check)
  - **Spec:** Constitution §1
  - **Verification:** `Set-Location specgate-forge; node --test src/core/__tests__/*.test.mjs; npm run lint; forge lint; forge deploy -e production --non-interactive` and copy distribution link from Atlassian Developer Console.

- [x] **4.5 [P0] Hackathon Finalization: Requirement Coverage Matrix, 3-Layer Evidence Inspector, Verification Receipt, Persistent Jira-Only Diagnostics, Backend Concurrency Hardening & AC28 Sign-Off Guard (`<= 45m`)** *(Local code + unit tests + ESLint + Forge lint verified; NOT yet deployed to production)*
  - **Files:** `specs/spec.md`, `specgate-forge/src/core/contractParser.mjs`, `specgate-forge/src/core/traceabilityFormatter.mjs`, `specgate-forge/src/core/verificationReceipt.mjs`, `specgate-forge/src/forge/services/auditService.js`, `specgate-forge/src/frontend/components/AuditSection.jsx`, `specgate-forge/src/frontend/components/SignOffSection.jsx`, `specgate-forge/src/frontend/components/ContractSection.jsx`, `specgate-forge/src/frontend/index.jsx`, `specgate-forge/src/core/__tests__/*.test.mjs`, `specgate-forge/src/forge/__tests__/auditService.test.mjs`, `README.md`
  - **Spec:** Constitution §1–§6; Spec `AC1`–`AC28`
  - **Verification:** `Set-Location specgate-forge; node --test src/core/__tests__/*.test.mjs src/forge/__tests__/*.test.mjs; npm run lint; forge lint`

- [ ] **5.2 [P0] Fresh-site install test on clean Jira Cloud site (verify `Load Demo Scenario`, manual paste, Sign-Off comment, and MCP tools if enabled) (`<= 45m`)** *(BLOCKED locally — requires authorized production deploy of latest local changes + manual clean-site QA; checklist ready at `docs/fresh-site-qa-checklist.md`)*
  - **Files:** `docs/fresh-site-qa-checklist.md`
  - **Spec:** Spec `AC1`–`AC28`
  - **Verification:** Install via distribution link onto a clean Jira Cloud test site and complete every item in `docs/fresh-site-qa-checklist.md`.

- [ ] **5.3 [P0] Write 3-minute demo script and record demo video (`<= 45m`)** *(Script complete at `docs/demo-script.md`; video recording pending manual capture)*
  - **Files:** `docs/demo-script.md`
  - **Spec:** Spec §3.1–§3.6
  - **Verification:** Video clearly demonstrates: (1) Spec Contract build + edit, (2) Diff staging + lockfile strip, (3) Requirement Coverage Matrix & 3-layer Evidence Inspector (`Satisfied`, `Conflict`, absence/unverified), (4) Human Sign-Off AC28 note + Verification Receipt + Jira traceability comment + stale detection.

- [ ] **5.4 [P0] Prepare & submit Devpost entry (Target: Dec 21 EOD; Hard Deadline: Dec 22 12:00 PM PT) (`<= 45m`)** *(Submission draft complete at `docs/devpost-submission.md`; final URLs & Devpost portal submission pending manual action)*
  - **Files:** `docs/devpost-submission.md`
  - **Spec:** All project deliverables
  - **Verification:** Confirm public GitHub repo URL, distribution install link, video URL, and `Runs on Atlassian` / Forge MCP details are submitted before Dec 21 EOD.

---

## Phase 6: SpecGate V5 — Bitbucket Push-to-Verification (Compatibility-Gated)

- [x] **6.1 [P0] Verify Forge Bitbucket trigger, `read:repository:bitbucket`, `requestBitbucket`, REST v2 diff order, and `app.compatibility` constraint** *(STOP-GATE confirmed from official docs: single-site required-app compatibility supports Jira+Confluence only; live Bitbucket triggers require separate Bitbucket companion app or Global Apps EAP; production scopes & manifest compatibility preserved)*
- [x] **6.2 [P0] Implement `src/core/bitbucketPush.mjs` + unit tests (`AC29`–`AC34`)** *(50/50 tests passing across `src/core/` and `src/forge/`)*
- [x] **6.3 [P0] Implement `src/forge/clients/bitbucketClient.js`, `src/forge/services/bitbucketPushService.js`, `src/forge/handlers/bitbucketEvents.js`, and KVS/resolver wiring** *(Handler intentionally NOT wired into `manifest.yml` `trigger:` / `read:repository:bitbucket` due to verified compatibility constraint)*
- [x] **6.4 [P0] Add `RepositoryActivitySection.jsx` to Jira Issue Panel with explicit connection management, all activity states, and honest compatibility notice**
- [ ] **6.5 [P0] Run full test suite, `npm run lint`, `forge lint`, static compliance checks, and `development`-only deploy** *(50/50 tests, ESLint, `forge lint` zero warnings, static checks, and `development` deploy `v4.9.0` all passed; live Bitbucket push event remains BLOCKED by Forge compatibility model until paired with a Bitbucket companion app or Global Apps EAP)*

---

## Phase 7: SpecGate V6 — Automated Bitbucket Pipelines Ingestion (Stage 1)

- [x] **7.1 [P0] Update `specs/constitution.md`, `specs/spec.md` (`AC35`–`AC42`), `specs/plan.md`, and `specs/tasks.md` first**
- [x] **7.2 [P0] Implement `src/core/bitbucketPipeline.mjs` and update `diffParser.mjs`, `kvsGuard.mjs`, `verificationReceipt.mjs` for `bitbucket_pipeline`**
- [x] **7.3 [P0] Implement KVS Secret Store helpers, server-side Jira admin check (`mypermissions`), `bitbucketPipelineIngestService.js`, `bitbucketPipelineWebTrigger.js`, and static `webtrigger` in `manifest.yml`**
- [x] **7.4 [P0] Create `examples/bitbucket-pipelines.yml` and `scripts/specgate-bitbucket-pipeline.py`**
- [x] **7.5 [P0] Enhance `RepositoryActivitySection.jsx`, `DiffSection.jsx`, and `index.jsx` for secret configuration/rotation and `bitbucket_pipeline` activity states**
- [x] **7.6 [P0] Add comprehensive V6 core + Forge regression tests, run full test suite, `npm run lint`, `forge lint`, and cross-language HMAC parity check** *(58/58 tests passing, ESLint clean, `forge lint` zero issues, Node/Python HMAC vector match)*
- [x] **7.7 [P0] Deploy to `development` only, check `forge eligibility -e development`, document `forge webtrigger create` + `docs/bitbucket-pipelines-setup.md`, and update `README.md`** *(Deployed `v4.10.0` to `development` — `Runs on Atlassian` eligible; production untouched; `forge webtrigger create` interactive step documented for user)*
- [ ] **7.8 [P0] Stage 1 Live Bitbucket Cloud Verification (Manual — requires real repo variables, `forge webtrigger create`, and a live `feature/*` push)**
- [ ] **7.9 [Stage 2 — Pending] Automatic Rovo Execution via Jira Automation (Deferred until Stage 1 passes real Bitbucket Cloud testing)**
