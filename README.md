# SpecGate

SpecGate is a **100% Pure Forge (`Runs on Atlassian`)** Jira Issue Panel app (`jira:issuePanel`, `render: native`), Rovo Agent (`SpecGate Auditor`), and Forge MCP server (`rovo:mcp`) that verifies staged code diffs against product specifications from Jira and Confluence with deterministic backend evidence checks and auditable human sign-off.

> **Project Status:** Phase 1 Platform Spikes (`1.1`–`1.8`, `1.11`) are complete and **production scopes are frozen** (`v2.0.0` deployed to `production`, `Runs on Atlassian` eligible). Phase 2–4 implementation is tracked in [specs/tasks.md](specs/tasks.md).

---

## Governing Specifications

- [specs/constitution.md](specs/constitution.md) — Immutable architecture, Forge-only execution, primitive inputs, 180 KiB diff cap, deterministic evidence verification, and `src/core/` vs `src/forge/` split
- [specs/spec.md](specs/spec.md) — Functional data contracts and acceptance criteria (`AC1`–`AC27`)
- [specs/plan.md](specs/plan.md) — Verified Atlassian platform facts, manifest architecture, KVS schema, and unit test matrix
- [specs/tasks.md](specs/tasks.md) — Phased implementation plan

---

## Installation & Site Setup Notes (Verified in Fresh-Site QA)

1. **Jira-Only vs. Jira + Confluence Sites**
   - SpecGate declares `app.compatibility` with `jira: { required: true }` and `confluence: { required: false }`.
   - When installing via the Developer Console distribution link:
     - **If your site has Jira + Confluence:** install on **Jira** first, then connect **Confluence** (or select both when both products exist on the site).
     - **If your site is Jira-only (no Confluence provisioned):** select **Jira only** on the installation screen. Attempting to add Confluence on a site without Confluence provisioned fails Atlassian's installer (`"Installation failed"`). At runtime, SpecGate detects unavailable Confluence (`HTTP 403` / `HTTP 404`) and degrades gracefully to Jira-only mode with a non-blocking banner.
2. **Enabling External MCP Tools (`rovo:mcp`)**
   - External MCP exposure is **disabled by default** on every site installation.
   - A site or org admin can enable it at:
     **Atlassian Administration (`https://admin.atlassian.com`) → Apps → Sites → `<your-site>` → Connected apps → SpecGate → `TOOLS` → `Expose tools to MCP-compatible apps` → `Enable tools`**.
   - MCP Endpoint: `https://mcp.atlassian.com/forge/843d231a-f5d4-4ee7-b358-326bf7db3d07`

---

## Frozen Production Scopes (`specgate-forge/manifest.yml`)

- `storage:app` (`@forge/kvs`)
- `read:jira-work`, `write:jira-work`, `read:jira-user`
- `read:page:confluence`, `search:confluence`
- `read:graph:issue:jira`, `read:graph:page:confluence`
- Zero external egress (`permissions.external.fetch` is omitted; `Runs on Atlassian` eligible)

---

## Local Verification Commands

```powershell
Set-Location specgate-forge
npm run lint
forge lint
```
