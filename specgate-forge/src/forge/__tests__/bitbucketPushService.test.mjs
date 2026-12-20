import test from 'node:test';
import assert from 'node:assert/strict';

import { BITBUCKET_PUSH_EVENT_TYPE } from '../../core/bitbucketPush.mjs';
import { kvsKeys, normalizeIssueKey } from '../../core/kvsGuard.mjs';
import { createAuditService } from '../services/auditService.js';
import { createBitbucketPushService } from '../services/bitbucketPushService.js';

const WS_UUID = '{4c16a397-8e48-479c-8ca2-442e46c90570}';
const REPO_UUID = '{15a31549-1cff-45dc-9d0d-310114c5038b}';

function createMemoryKvs() {
  const map = new Map();
  return {
    map,
    async getContract(k) { return map.get(kvsKeys.contract(k)) ?? null; },
    async setContract(k, v) { map.set(kvsKeys.contract(k), structuredClone(v)); },
    async getStagedDiff(k) { return map.get(kvsKeys.diff(k)) ?? null; },
    async setStagedDiff(k, v) { map.set(kvsKeys.diff(k), structuredClone(v)); },
    async getActiveRun(k, o) { return map.get(kvsKeys.auditActive(k, o)) ?? null; },
    async setActiveRun(k, o, v) { map.set(kvsKeys.auditActive(k, o), structuredClone(v)); },
    async getLatestRun(k) { return map.get(kvsKeys.auditLatest(k)) ?? null; },
    async setLatestRun(k, v) { map.set(kvsKeys.auditLatest(k), structuredClone(v)); },
    async getAuditMeta(k, r) { return map.get(kvsKeys.auditMeta(k, r)) ?? null; },
    async setAuditMeta(k, r, v) { map.set(kvsKeys.auditMeta(k, r), structuredClone(v)); },
    async setAuditItem(k, r, i, v) { map.set(kvsKeys.auditItem(k, r, i), structuredClone(v)); },
    async batchGetAuditItems(rawK, r, ids) {
      const k = normalizeIssueKey(rawK);
      const out = new Map();
      for (const id of ids || []) {
        const val = map.get(kvsKeys.auditItem(k, r, id));
        if (val) out.set(id, structuredClone(val));
      }
      return out;
    },
    async getSignOff(k) { return map.get(kvsKeys.signOff(k)) ?? null; },
    async setSignOff(k, v) { map.set(kvsKeys.signOff(k), structuredClone(v)); },
    async getBitbucketRepos() { return structuredClone(map.get(kvsKeys.bitbucketRepoIndex()) ?? []); },
    async setBitbucketRepos(v) { map.set(kvsKeys.bitbucketRepoIndex(), structuredClone(v)); },
    async getBitbucketEvent(r, e) { return map.get(kvsKeys.bitbucketEvent(r, e)) ?? null; },
    async setBitbucketEvent(r, e, v) { map.set(kvsKeys.bitbucketEvent(r, e), structuredClone(v)); },
    async getBitbucketActivity(k) { return map.get(kvsKeys.bitbucketActivity(k)) ?? null; },
    async setBitbucketActivity(k, v) { map.set(kvsKeys.bitbucketActivity(k), structuredClone(v)); },
    async setBitbucketUnmatched(r, e, v) { map.set(kvsKeys.bitbucketUnmatched(r, e), structuredClone(v)); },
    async getBitbucketRepoSecret(ws, r) { return map.get(kvsKeys.bitbucketRepoSecret(ws, r)) ?? null; },
    async setBitbucketRepoSecret(ws, r, s) { map.set(kvsKeys.bitbucketRepoSecret(ws, r), s); },
    async deleteBitbucketRepoSecret(ws, r) { map.delete(kvsKeys.bitbucketRepoSecret(ws, r)); },
  };
}

const ADMIN_PERMS_OK = async () => ({
  ok: true,
  data: {
    permissions: {
      ADMINISTER: { havePermission: false },
      ADMINISTER_PROJECTS: { havePermission: true },
    },
  },
});

function makeEvent({
  repoUuid = REPO_UUID,
  branch = 'feature/KAN-123-auth',
  before = '1111111111111111111111111111111111111111',
  after = '2222222222222222222222222222222222222222',
  timestamp = '2026-12-19T10:00:00.000Z',
  commits = [
    {
      hash: '2222222222222222222222222222222222222222',
      message: { value: 'KAN-123 Add auth middleware', truncated: false },
      date: '2026-12-19T09:59:00.000Z',
      author: { user: { displayName: 'Jane Smith' } },
    },
  ],
  created = false,
  closed = false,
  forced = false,
  truncated = false,
} = {}) {
  return {
    eventType: BITBUCKET_PUSH_EVENT_TYPE,
    timestamp,
    actor: { displayName: 'Jane Smith', accountId: 'acct-jane' },
    workspace: { uuid: WS_UUID, slug: 'my-team' },
    repository: { uuid: repoUuid, slug: 'specgate-api' },
    push: { ref: branch, mainbranch: false, before, after, created, closed, forced, truncated, commits },
  };
}

const VALID_DIFF = `diff --git a/src/auth/middleware.js b/src/auth/middleware.js
index 1111111..2222222 100644
--- a/src/auth/middleware.js
+++ b/src/auth/middleware.js
@@ -1,2 +1,4 @@
 export function requireAuth(req) {
+  const maxAgeSeconds = 900;
+  return Boolean(req.headers.authorization && maxAgeSeconds === 900);
 }
diff --git a/package-lock.json b/package-lock.json
--- a/package-lock.json
+++ b/package-lock.json
@@ -1 +1,2 @@
+  "lockfileVersion": 3
`;

test('V5-01: valid connected push fetches diff with after..before order, strips lockfile, stages bitbucket_push, handles duplicate & older push, and marks prior audit stale', async () => {
  const kvsStore = createMemoryKvs();
  const diffCalls = [];

  const bbSvc = createBitbucketPushService({
    kvsStore,
    jiraClient: {
      fetchJiraIssue: async (k) => ({ ok: true, data: { key: k } }),
      fetchMyJiraPermissions: ADMIN_PERMS_OK,
    },
    bitbucketClient: {
      fetchBitbucketDiff: async (params) => {
        diffCalls.push(params);
        return { ok: true, status: 200, diffText: VALID_DIFF };
      },
    },
  });

  // Unconnected repo rejected before any diff fetch
  const unconn = await bbSvc.processBitbucketPushEvent(makeEvent());
  assert.equal(unconn.status, 'unconnected_repository');
  assert.equal(diffCalls.length, 0);

  // Connect repo explicitly
  const conn = await bbSvc.connectRepo({
    connectionInput: {
      workspaceUuid: WS_UUID,
      workspaceSlug: 'my-team',
      repositoryUuid: REPO_UUID,
      repositorySlug: 'specgate-api',
      displayName: 'SpecGate API',
    },
    accountId: 'admin-1',
  });
  assert.equal(conn.ok, true);

  // Seed prior audit on KAN-123 via Demo Scenario to verify stale transition
  const auditSvc = createAuditService({ kvsStore });
  await auditSvc.loadDemoScenarioForIssue({ issueKey: 'KAN-123', accountId: 'admin-1' });

  // Valid push
  const evt = makeEvent();
  const res = await bbSvc.processBitbucketPushEvent(evt);
  assert.equal(res.ok, true);
  assert.equal(res.status, 'ready_for_audit');
  assert.equal(diffCalls.length, 1);
  assert.equal(diffCalls[0].spec, '2222222222222222222222222222222222222222..1111111111111111111111111111111111111111');
  assert.deepEqual(diffCalls[0].queryParams, { topic: 'false' });
  assert.equal(res.stagedDiff.source, 'bitbucket_push');
  assert.deepEqual(res.stagedDiff.strippedFiles, ['package-lock.json']);

  // Prior demo audit is now stale (never auto-approved or overwritten with fake AI verdicts!)
  const panel = await auditSvc.getIssuePanelState({ issueKey: 'KAN-123', autoBuild: false });
  assert.equal(panel.staleStatus.auditStale, true);
  assert.equal(panel.bitbucketActivity.status, 'ready_for_audit');
  assert.equal(panel.bitbucketRepos.length, 1);

  // Duplicate event ignored idempotently (no second diff fetch)
  const dup = await bbSvc.processBitbucketPushEvent(evt);
  assert.equal(dup.ok, true);
  assert.equal(dup.status, 'duplicate_ignored');
  assert.equal(diffCalls.length, 1);

  // Older delayed push ignored without overwriting newer staged diff
  const older = await bbSvc.processBitbucketPushEvent(
    makeEvent({
      timestamp: '2026-12-19T09:00:00.000Z',
      after: '3333333333333333333333333333333333333333',
    })
  );
  assert.equal(older.ok, true);
  assert.equal(older.status, 'older_push_ignored');
  const currentDiff = await kvsStore.getStagedDiff('KAN-123');
  assert.equal(currentDiff.bitbucketProvenance.afterSha, '2222222222222222222222222222222222222222');
});

test('V5-02: handles ambiguous/unmatched pushes, missing Jira issue, 403 permission revocation, empty/oversized/lockfile-only diffs, and KVS write failure', async () => {
  const kvsStore = createMemoryKvs();
  let jiraOk = true;
  let bbResponse = { ok: true, status: 200, diffText: VALID_DIFF };

  const bbSvc = createBitbucketPushService({
    kvsStore,
    jiraClient: {
      fetchJiraIssue: async (k) => (jiraOk ? { ok: true, data: { key: k } } : { ok: false, status: 404, message: 'Issue not found' }),
      fetchMyJiraPermissions: ADMIN_PERMS_OK,
    },
    bitbucketClient: { fetchBitbucketDiff: async () => bbResponse },
  });

  await bbSvc.connectRepo({
    connectionInput: { workspaceUuid: WS_UUID, workspaceSlug: 'my-team', repositoryUuid: REPO_UUID, repositorySlug: 'specgate-api' },
    accountId: 'admin-1',
  });

  // Unmatched (no Jira key)
  const unmatched = await bbSvc.processBitbucketPushEvent(
    makeEvent({
      branch: 'chore/cleanup',
      timestamp: '2026-12-19T10:01:00.000Z',
      commits: [{ hash: 'aaaaaaa', message: { value: 'clean up logs', truncated: false } }],
    })
  );
  assert.equal(unmatched.status, 'unmatched_issue');
  assert.equal(await kvsStore.getStagedDiff('KAN-123'), null);

  // Ambiguous (multiple distinct Jira keys)
  const ambig = await bbSvc.processBitbucketPushEvent(
    makeEvent({
      branch: 'feature/KAN-1-auth',
      timestamp: '2026-12-19T10:02:00.000Z',
      commits: [{ hash: 'bbbbbbb', message: { value: 'KAN-2 fix billing', truncated: false } }],
    })
  );
  assert.equal(ambig.status, 'ambiguous_issue');
  assert.equal(await kvsStore.getStagedDiff('KAN-1'), null);
  assert.equal(await kvsStore.getStagedDiff('KAN-2'), null);

  // Missing Jira issue
  jiraOk = false;
  const missingIssue = await bbSvc.processBitbucketPushEvent(
    makeEvent({
      branch: 'feature/KAN-999-missing',
      timestamp: '2026-12-19T10:03:00.000Z',
      commits: [{ hash: 'ccccccc', message: { value: 'KAN-999 missing ticket', truncated: false } }],
    })
  );
  assert.equal(missingIssue.status, 'missing_jira_issue');
  jiraOk = true;

  // Empty diff
  bbResponse = { ok: true, status: 200, diffText: '   ' };
  const emptyRes = await bbSvc.processBitbucketPushEvent(
    makeEvent({
      branch: 'feature/KAN-10-empty',
      timestamp: '2026-12-19T10:04:00.000Z',
      commits: [{ hash: 'ddddddd', message: { value: 'KAN-10 empty push', truncated: false } }],
    })
  );
  assert.equal(emptyRes.status, 'empty_diff');

  // Lockfile-only diff
  bbResponse = {
    ok: true,
    status: 200,
    diffText: 'diff --git a/package-lock.json b/package-lock.json\n--- a/package-lock.json\n+++ b/package-lock.json\n@@ -1 +1 @@\n+{"lock":true}\n',
  };
  const lockOnly = await bbSvc.processBitbucketPushEvent(
    makeEvent({
      branch: 'feature/KAN-11-lock',
      timestamp: '2026-12-19T10:05:00.000Z',
      commits: [{ hash: 'eeeeeee', message: { value: 'KAN-11 lockfile only', truncated: false } }],
    })
  );
  assert.equal(lockOnly.status, 'lockfile_only_diff');
  assert.equal(await kvsStore.getStagedDiff('KAN-11'), null);

  // Oversized diff (>180 KiB) -> files_omitted
  const hugeLine = '+const valueLine = "abcdefghijklmnopqrstuvwxyz0123456789";\n'.repeat(4500);
  bbResponse = {
    ok: true,
    status: 200,
    diffText: `diff --git a/src/huge.js b/src/huge.js\n--- a/src/huge.js\n+++ b/src/huge.js\n@@ -1 +1,4500 @@\n${hugeLine}`,
  };
  const hugeRes = await bbSvc.processBitbucketPushEvent(
    makeEvent({
      branch: 'feature/KAN-12-huge',
      timestamp: '2026-12-19T10:06:00.000Z',
      commits: [{ hash: 'fffffff', message: { value: 'KAN-12 huge diff', truncated: false } }],
    })
  );
  assert.equal(hugeRes.ok, true);
  assert.equal(hugeRes.status, 'files_omitted');
  assert.equal(hugeRes.stagedDiff.truncated, true);

  // Partial KVS persistence failure
  const origSetDiff = kvsStore.setStagedDiff.bind(kvsStore);
  kvsStore.setStagedDiff = async () => { throw new Error('KVS write rejected'); };
  bbResponse = { ok: true, status: 200, diffText: VALID_DIFF };
  const writeErr = await bbSvc.processBitbucketPushEvent(
    makeEvent({
      branch: 'feature/KAN-13-err',
      timestamp: '2026-12-19T10:07:00.000Z',
      commits: [{ hash: '1234567', message: { value: 'KAN-13 write failure', truncated: false } }],
    })
  );
  assert.equal(writeErr.status, 'storage_write_error');
  kvsStore.setStagedDiff = origSetDiff;

  // Bitbucket 403 permission revoked -> marks connected repo permission_missing
  bbResponse = { ok: false, status: 403, permissionMissing: true, message: 'Forbidden' };
  const permRes = await bbSvc.processBitbucketPushEvent(
    makeEvent({
      branch: 'feature/KAN-14-perm',
      timestamp: '2026-12-19T10:08:00.000Z',
      commits: [{ hash: '7654321', message: { value: 'KAN-14 permission revoked', truncated: false } }],
    })
  );
  assert.equal(permRes.status, 'permission_missing');
  const reposAfter = await kvsStore.getBitbucketRepos();
  assert.equal(reposAfter[0].status, 'permission_missing');
});
