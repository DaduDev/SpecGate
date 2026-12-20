# Bitbucket Cloud Pipelines Setup Guide (SpecGate V6 — Stage 1)

This guide configures **Stage 1** of SpecGate's automated Bitbucket push-to-verification workflow: **Bitbucket Cloud Pipelines → Static Forge Web Trigger**.

> **Scope note:** Stage 1 automatically computes the cumulative `feature/*` diff, authenticates it with HMAC-SHA256, sanitizes and stages it in Forge KVS (`source: 'bitbucket_pipeline'`), marks prior audits/sign-offs stale, and surfaces **Audit Latest Push** in the Jira Issue Panel. **Stage 2** (automatic Rovo execution via Jira Automation) is intentionally deferred until Stage 1 passes live Bitbucket Cloud verification. Native `avi:bitbucket:push:repository` triggers are **not** active on this app ID.

---

## Architecture Overview

```mermaid
sequenceDiagram
    participant Dev as Developer
    participant BB as Bitbucket Cloud Pipelines
    participant WT as Static Forge Web Trigger (v2)
    participant KVS as Forge KVS + Secret Store
    participant Jira as Jira Issue Panel + Rovo

    Dev->>BB: Push commit to feature/KAN-123-auth
    BB->>BB: Fetch base branch, compute merge-base..HEAD diff
    BB->>BB: Sign timestamp + "." + rawBody with HMAC-SHA256
    BB->>WT: POST /public/... (X-SpecGate-Timestamp, X-SpecGate-Signature)
    WT->>KVS: Verify repo UUID allowlist + kvs.getSecret()
    WT->>WT: timingSafeEqual + 5-min replay check + schema validation
    WT->>Jira: Verify issue existence + resolvePress/resolvePushIssueKey
    WT->>KVS: Stage sanitized diff (source: bitbucket_pipeline, 180 KiB cap)
    WT-->>BB: Static response (202 accepted / 401 / 400 / 413 / 409 / 500)
    Dev->>Jira: Open issue -> click "Audit Latest Push" -> Rovo + Sign-Off
```

- **Zero external backends, proxies, databases, or Forge-app egress (`permissions.external.fetch`).**
- **Static Forge Web Trigger (`urlFormat: v2`, `response.type: static`)** — keeps `Runs on Atlassian` eligibility intact.
- **No new OAuth scopes** — administrator verification reuses `read:jira-work` (`GET /rest/api/3/mypermissions`).

---

## 1. Generate a Per-Repository Webhook Secret

Generate a unique 32-byte random hex secret for **each** connected Bitbucket repository:

```bash
openssl rand -hex 32
```

- Minimum accepted length: **32 characters** (64 hex chars recommended).
- Never commit secrets to Git, logs, issues, or pull requests.

---

## 2. Deploy & Create the Development Web Trigger URL

> Keep **production** untouched while validating Stage 1 in `development`.

From `specgate-forge/`:

```bash
forge deploy -e development --non-interactive
forge install --upgrade --site <your-dev-site>.atlassian.net --product jira -e development --non-interactive
forge webtrigger create
```

When prompted by `forge webtrigger create`:
1. Select your **development** installation on `<your-dev-site>.atlassian.net`.
2. Select web trigger module **`specgate-bitbucket-pipeline`**.
3. Copy the generated HTTPS URL (`urlFormat: v2`). **Do not commit this URL to the repository.**

---

## 3. Connect the Repository in SpecGate (Jira Admin / Project Admin Only)

1. Open any Jira issue in a project where you hold **Jira Administrator** (`ADMINISTER`) or **Project Administrator** (`ADMINISTER_PROJECTS`) permissions.
2. In the **SpecGate** panel, open **Repository Activity (Bitbucket Pipelines)** → **Connect Repository**.
3. Enter:
   - **Workspace UUID** (required — e.g. `{4c16a397-...}`)
   - **Workspace Slug** (optional, enables clickable commit/repo links)
   - **Repository UUID** (required — e.g. `{15a31549-...}`)
   - **Repository Slug** (required)
   - **Display Name** (optional)
   - **Repository URL** (optional)
   - **Webhook HMAC Secret** (one-time entry — paste the output of `openssl rand -hex 32`)
4. Click **Save Repository Connection**.

The secret is stored **exclusively** in Forge's encrypted KVS Secret Store (`kvs.setSecret()`). SpecGate stores only `secretConfigured: true` in ordinary KVS and never returns the secret to the frontend.

---

## 4. Configure Secured Bitbucket Repository Variables

In Bitbucket Cloud, open **Repository settings → Pipelines → Repository variables** and add:

| Variable | Value | Secured? | Required |
| :--- | :--- | :--- | :--- |
| `SPECGATE_WEBTRIGGER_URL` | Output from `forge webtrigger create` | **Yes (Secured)** | Yes |
| `SPECGATE_WEBTRIGGER_SECRET` | Same secret entered in Step 3 (`openssl rand -hex 32`) | **Yes (Secured)** | Yes |
| `SPECGATE_BASE_BRANCH` | Target base branch (default: `main`) | No | Optional |

---

## 5. Merge the Pipeline Step & Helper Script

1. Copy [`scripts/specgate-bitbucket-pipeline.py`](../scripts/specgate-bitbucket-pipeline.py) into your repository at `scripts/specgate-bitbucket-pipeline.py`.
2. Merge the `clone` setting and `branches.'feature/*'` step from [`examples/bitbucket-pipelines.yml`](../examples/bitbucket-pipelines.yml) into your repository's existing `bitbucket-pipelines.yml`:

```yaml
clone:
  depth: full

pipelines:
  branches:
    'feature/*':
      - step:
          name: SpecGate Diff Ingestion
          image: python:3.12-slim
          script:
            - apt-get update && apt-get install -y --no-install-recommends git ca-certificates && rm -rf /var/lib/apt/lists/*
            - python3 scripts/specgate-bitbucket-pipeline.py
```

`depth: full` is required so `git merge-base origin/<base> HEAD` computes the **complete cumulative feature-branch diff** rather than just `HEAD^..HEAD`.

---

## 6. How Jira Issue Keys Are Derived

- **One Jira issue key per feature branch** is recommended (e.g., `feature/KAN-123-auth-hardening`).
- SpecGate resolves the Jira key server-side using `resolvePushIssueKey()` across the validated branch name and commit messages (ignoring any client-supplied `issueKey`).
- **Ambiguous / mixed branches** referencing multiple distinct Jira keys are rejected with HTTP `409` and logged as diagnostics (`bb-unmatched:*`) rather than being assigned to an arbitrary ticket.
- **Main/default branch** pushes are intentionally skipped in Stage 1.

---

## 7. Test Your First Push

1. Create a feature branch matching `feature/<ISSUE-KEY>-<slug>` (e.g., `feature/KAN-123-pipeline-smoke`).
2. Make a non-lockfile code change, commit, and push to Bitbucket Cloud.
3. Wait for **SpecGate Diff Ingestion** in Bitbucket Pipelines to log:
   `SpecGate responded HTTP 202 (attempt 1).`
4. Open `KAN-123` in Jira and click **Refresh** in SpecGate.
5. Verify **Repository Activity** displays the branch, commit SHA, author, commit count, changed files/lines, **New push detected**, and stale audit/sign-off status (if audited previously).
6. Click **Audit Latest Push** to launch **SpecGate Auditor** and verify evidence deterministically.

---

## 8. Authentication, Retries, Rotation & Disconnect

- **Authentication**: Every POST request sends `X-SpecGate-Timestamp` (ISO-8601 UTC, ±5-minute replay window) and `X-SpecGate-Signature` (`sha256=<hex>` over `HMAC-SHA256(secret, timestamp + "." + rawBody)`), verified via `crypto.timingSafeEqual`.
- **Retries**: `scripts/specgate-bitbucket-pipeline.py` retries HTTP `429`, `5xx`, and network errors up to 3 times with exponential backoff, regenerating the timestamp and signature each attempt while keeping `eventId` deterministic for server-side idempotency.
- **Rotate Secret**: In **Repository Activity**, click **Rotate Secret**, save the new 32+ char secret, and immediately update `SPECGATE_WEBTRIGGER_SECRET` in Bitbucket.
- **Disconnect Repository**: Click **Disconnect**. SpecGate deletes the encrypted secret via `kvs.deleteSecret()` and sets `status: 'disconnected'`.

---

## 9. Troubleshooting

| HTTP / Status | Meaning & Action |
| :--- | :--- |
| `401 unauthorized` | Missing/expired timestamp (>5 min skew), invalid HMAC signature, secret missing/mismatched, or repo `(workspaceUuid, repositoryUuid)` not connected. |
| `400 invalid` | Non-POST, wrong `Content-Type`, malformed JSON, non-`feature/*` branch, invalid UUID/SHA, or mismatched `diffBytes`. |
| `413 too-large` | Serialized payload exceeds the **4 MiB** conservative ingress cap (below Forge's 5 MB limit). Split into smaller branches/PRs. |
| `409 conflict` | Unmatched or ambiguous Jira key, missing Jira issue, lockfile-only diff, older delayed push (`older_push_ignored`), or force-push/uncertain ancestry (`requires_human_review`). |
| `500 failed` | Unexpected runtime error or Forge KVS persistence error. Retry pipeline step. |

**Force pushes / rebases:** Set `SPECGATE_FORCE_PUSH=true` (or `SPECGATE_REBASED=true`) when intentionally pushing rewritten history. SpecGate blocks silent overwrite and flags `requires_human_review` so prior staged snapshots are never replaced silently.

---

## 10. Current Security & Platform Limitations

- Forge static web trigger URLs have no platform-level auth; security relies on keeping the URL secret + HMAC-SHA256 + replay window + UUID allowlist.
- Forge invocation payloads cap at **5 MB** (SpecGate enforces **4 MiB** before sending); after ingestion, SpecGate strips lockfiles/binaries/minified blobs and caps stored diffs at **180 KiB** (and Rovo single-shot view at ~15 KiB with explicit `omittedFiles`).
- Forge KVS `audit-latest` remains an advisory UI pointer; push ordering uses commit ancestry (`commitShas`), timestamps, and explicit force-push flags—never `audit-latest`.
- **Stage 2 pending:** Automatic Rovo invocation via Jira Automation is not enabled yet.
