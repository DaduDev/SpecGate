import test from 'node:test';
import assert from 'node:assert/strict';

import {
  BITBUCKET_PIPELINE_EVENT_TYPE,
  MAX_PIPELINE_REQUEST_BYTES,
  computePipelineHmacSignature,
} from '../../core/bitbucketPipeline.mjs';
import { kvsKeys, normalizeIssueKey } from '../../core/kvsGuard.mjs';
import { createAuditService } from '../services/auditService.js';
import { createBitbucketPipelineIngestService } from '../services/bitbucketPipelineIngestService.js';
import { createBitbucketPushService } from '../services/bitbucketPushService.js';

const WS_UUID = '{4c16a397-8e48-479c-8ca2-442e46c90570}';
const OTHER_REPO_UUID = '{99999999-8888-7777-6666-555555555555}';
const REPO_UUID = '{15a31549-1cff-45dc-9d0d-310114c5038b}';
const TEST_SECRET = 'aabbccddeeff00112233445566778899aabbccddeeff00112233445566778899';
const ROTATED_SECRET = 'ffeeddccbbaa99887766554433221100ffeeddccbbaa99887766554433221100';
const FIXED_NOW_MS = Date.parse('2026-12-19T12:00:00.000Z');
const FRESH_TS = '2026-12-19T11:59:30.000Z';

const VALID_DIFF = `diff --git a/src/auth/token.js b/src/auth/token.js
--- a/src/auth/token.js
+++ b/src/auth/token.js
@@ -1,2 +1,4 @@
 export function createToken() {
+  const expiresInSeconds = 900;
+  return { expiresInSeconds };
 }
diff --git a/package-lock.json b/package-lock.json
--- a/package-lock.json
+++ b/package-lock.json
@@ -1 +1,2 @@
+  "lockfileVersion": 3
`;

function createMemoryKvs() {
  const map = new Map();
  const secrets = new Map();
  return {
    map,
    secrets,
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
    async getBitbucketRepoSecret(ws, r) { return secrets.get(kvsKeys.bitbucketRepoSecret(ws, r)) ?? null; },
    async setBitbucketRepoSecret(ws, r, s) { secrets.set(kvsKeys.bitbucketRepoSecret(ws, r), s); },
    async deleteBitbucketRepoSecret(ws, r) { secrets.delete(kvsKeys.bitbucketRepoSecret(ws, r)); },
  };
}

function makePayload(overrides = {}) {
  const diffText = overrides.diffText ?? VALID_DIFF;
  return {
    eventType: BITBUCKET_PIPELINE_EVENT_TYPE,
    eventId: 'bbpipe-100-abc123def456',
    workspaceUuid: WS_UUID,
    repositoryUuid: REPO_UUID,
    repositorySlug: 'specgate-api',
    branch: 'feature/KAN-123-auth',
    baseSha: '1111111111111111111111111111111111111111',
    headSha: '2222222222222222222222222222222222222222',
    commitShas: ['2222222222222222222222222222222222222222'],
    commitMessages: ['KAN-123 Add token TTL'],
    commitCount: 1,
    author: 'Jane Dev',
    committedAt: '2026-12-19T11:59:00.000Z',
    pipelineBuildNumber: '100',
    diffBytes: Buffer.byteLength(diffText, 'utf8'),
    diffText,
    ...overrides,
  };
}

function signRequest(payload, { secret = TEST_SECRET, timestamp = FRESH_TS, method = 'POST', rawBodyOverride = null } = {}) {
  const body = rawBodyOverride ?? JSON.stringify(payload);
  const sig = computePipelineHmacSignature(secret, timestamp, body);
  return {
    method,
    headers: {
      'Content-Type': ['application/json'],
      'X-SpecGate-Timestamp': [timestamp],
      'X-SpecGate-Signature': [sig],
    },
    body,
    path: '/public/test',
    userPath: '',
    queryParameters: {},
  };
}

function setup({ isAdmin = true, jiraOk = true } = {}) {
  const kvsStore = createMemoryKvs();
  const jiraClient = {
    fetchJiraIssue: async (k) => (jiraOk ? { ok: true, data: { key: k } } : { ok: false, status: 404 }),
    fetchMyJiraPermissions: async () => ({
      ok: true,
      data: {
        permissions: {
          ADMINISTER: { havePermission: isAdmin },
          ADMINISTER_PROJECTS: { havePermission: isAdmin },
        },
      },
    }),
  };
  const repoSvc = createBitbucketPushService({ kvsStore, jiraClient });
  const ingestSvc = createBitbucketPipelineIngestService({
    kvsStore,
    jiraClient,
    nowFn: () => FIXED_NOW_MS,
  });
  const auditSvc = createAuditService({ kvsStore, jiraClient });
  return { kvsStore, repoSvc, ingestSvc, auditSvc };
}

test('V6-01: admin authorization, encrypted secret storage, rotation, disconnect deletion, and zero secret exposure', async () => {
  const nonAdmin = setup({ isAdmin: false });
  const denied = await nonAdmin.repoSvc.connectRepo({
    connectionInput: {
      workspaceUuid: WS_UUID,
      repositoryUuid: REPO_UUID,
      repositorySlug: 'specgate-api',
      isAdmin: true, // client flag MUST be ignored
    },
    webhookSecret: TEST_SECRET,
    accountId: 'regular-user',
    issueKey: 'KAN-123',
  });
  assert.equal(denied.ok, false);
  assert.equal(denied.error.code, 'FORBIDDEN');
  assert.equal(nonAdmin.kvsStore.secrets.size, 0);

  const { kvsStore, repoSvc, ingestSvc, auditSvc } = setup({ isAdmin: true });
  const connected = await repoSvc.connectRepo({
    connectionInput: {
      workspaceUuid: WS_UUID,
      workspaceSlug: 'my-team',
      repositoryUuid: REPO_UUID,
      repositorySlug: 'specgate-api',
      webhookSecret: 'should-be-ignored-inside-connection',
    },
    webhookSecret: TEST_SECRET,
    accountId: 'admin-1',
    issueKey: 'KAN-123',
  });
  assert.equal(connected.ok, true);
  assert.equal(connected.connection.secretConfigured, true);
  assert.equal(JSON.stringify(kvsStore.map.get(kvsKeys.bitbucketRepoIndex())).includes(TEST_SECRET), false);
  assert.equal(kvsStore.secrets.get(kvsKeys.bitbucketRepoSecret(WS_UUID, REPO_UUID)), TEST_SECRET);

  // Panel state must NEVER contain the secret.
  const panel = await auditSvc.getIssuePanelState({ issueKey: 'KAN-123', autoBuild: false });
  assert.equal(JSON.stringify(panel).includes(TEST_SECRET), false);
  assert.equal(panel.bitbucketRepos[0].secretConfigured, true);

  // Rotate secret: old signature rejected, new signature accepted.
  const rotated = await repoSvc.rotateRepoSecret({
    workspaceUuid: WS_UUID,
    repositoryUuid: REPO_UUID,
    webhookSecret: ROTATED_SECRET,
    accountId: 'admin-1',
    issueKey: 'KAN-123',
  });
  assert.equal(rotated.ok, true);

  const oldSigRes = await ingestSvc.ingestBitbucketPipelineRequest(signRequest(makePayload(), { secret: TEST_SECRET }));
  assert.equal(oldSigRes.outputKey, 'unauthorized');

  const newSigRes = await ingestSvc.ingestBitbucketPipelineRequest(signRequest(makePayload(), { secret: ROTATED_SECRET }));
  assert.equal(newSigRes.outputKey, 'accepted');

  // Disconnect deletes secret from encrypted store.
  const disconnected = await repoSvc.disconnectRepo({
    workspaceUuid: WS_UUID,
    repositoryUuid: REPO_UUID,
    accountId: 'admin-1',
    issueKey: 'KAN-123',
  });
  assert.equal(disconnected.ok, true);
  assert.equal(kvsStore.secrets.has(kvsKeys.bitbucketRepoSecret(WS_UUID, REPO_UUID)), false);
  assert.equal(disconnected.repos[0].secretConfigured, false);
});

test('V6-02: rejects non-POST, missing headers, expired timestamp, malformed JSON, tampered body, missing secret, and UUID mismatch with zero KVS writes', async () => {
  const { kvsStore, repoSvc, ingestSvc } = setup();
  await repoSvc.connectRepo({
    connectionInput: {
      workspaceUuid: WS_UUID,
      workspaceSlug: 'my-team',
      repositoryUuid: REPO_UUID,
      repositorySlug: 'specgate-api',
    },
    webhookSecret: TEST_SECRET,
    accountId: 'admin-1',
    issueKey: 'KAN-123',
  });

  // Non-POST
  assert.equal(
    (await ingestSvc.ingestBitbucketPipelineRequest(signRequest(makePayload(), { method: 'GET' }))).outputKey,
    'invalid'
  );

  // Missing auth headers
  assert.equal(
    (await ingestSvc.ingestBitbucketPipelineRequest({ method: 'POST', headers: { 'Content-Type': ['application/json'] }, body: JSON.stringify(makePayload()) })).outputKey,
    'unauthorized'
  );

  // Expired timestamp
  assert.equal(
    (await ingestSvc.ingestBitbucketPipelineRequest(signRequest(makePayload(), { timestamp: '2026-12-19T11:40:00.000Z' }))).outputKey,
    'unauthorized'
  );

  // Malformed JSON
  assert.equal(
    (await ingestSvc.ingestBitbucketPipelineRequest(signRequest(null, { rawBodyOverride: '{broken-json' }))).outputKey,
    'invalid'
  );

  // Tampered body after signing
  const validReq = signRequest(makePayload());
  const tamperedReq = { ...validReq, body: validReq.body.replace('KAN-123', 'KAN-999') };
  assert.equal((await ingestSvc.ingestBitbucketPipelineRequest(tamperedReq)).outputKey, 'unauthorized');

  // Same slug, DIFFERENT repository UUID
  const wrongUuidReq = signRequest(makePayload({ repositoryUuid: OTHER_REPO_UUID }));
  assert.equal((await ingestSvc.ingestBitbucketPipelineRequest(wrongUuidReq)).outputKey, 'unauthorized');

  // Oversized payload (> 4 MiB)
  const giantBody = 'x'.repeat(MAX_PIPELINE_REQUEST_BYTES + 10);
  assert.equal(
    (await ingestSvc.ingestBitbucketPipelineRequest({
      method: 'POST',
      headers: { 'Content-Type': ['application/json'], 'X-SpecGate-Timestamp': [FRESH_TS], 'X-SpecGate-Signature': ['sha256=' + '0'.repeat(64)] },
      body: giantBody,
    })).outputKey,
    'too-large'
  );

  // Ensure ZERO diffs or events were persisted by rejected requests.
  assert.equal(await kvsStore.getStagedDiff('KAN-123'), null);
  assert.equal(await kvsStore.getBitbucketActivity('KAN-123'), null);

  // Connected repo without secret fails unauthorized.
  await repoSvc.connectRepo({
    connectionInput: {
      workspaceUuid: WS_UUID,
      repositoryUuid: OTHER_REPO_UUID,
      repositorySlug: 'no-secret-repo',
    },
    accountId: 'admin-1',
    issueKey: 'KAN-123',
  });
  assert.equal(
    (await ingestSvc.ingestBitbucketPipelineRequest(signRequest(makePayload({ repositoryUuid: OTHER_REPO_UUID })))).outputKey,
    'unauthorized'
  );
});

test('V6-03: end-to-end multi-commit staging, stale transition, duplicate/older/descendant/force-push ordering, issue ambiguity, lockfile-only, and partial KVS failure', async () => {
  const { kvsStore, repoSvc, ingestSvc, auditSvc } = setup();
  await repoSvc.connectRepo({
    connectionInput: {
      workspaceUuid: WS_UUID,
      workspaceSlug: 'my-team',
      repositoryUuid: REPO_UUID,
      repositorySlug: 'specgate-api',
    },
    webhookSecret: TEST_SECRET,
    accountId: 'admin-1',
    issueKey: 'KAN-123',
  });

  // Seed existing Demo audit on KAN-123 to prove stale detection after pipeline staging.
  await auditSvc.loadDemoScenarioForIssue({ issueKey: 'KAN-123', accountId: 'admin-1' });

  // Multi-commit feature branch diff (with decoy client-supplied issueKey: KAN-999 that must be ignored).
  const firstPayload = makePayload({
    eventId: 'bbpipe-101-first',
    issueKey: 'KAN-999',
    commitCount: 2,
    commitShas: ['2222222222222222222222222222222222222222', '1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a'],
    commitMessages: ['KAN-123 Add TTL check', 'KAN-123 Add unit helper'],
  });
  const firstRes = await ingestSvc.ingestBitbucketPipelineRequest(signRequest(firstPayload));
  assert.equal(firstRes.outputKey, 'accepted');
  assert.equal(firstRes.issueKey, 'KAN-123');
  assert.equal(firstRes.stagedDiff.source, 'bitbucket_pipeline');
  assert.deepEqual(firstRes.stagedDiff.strippedFiles, ['package-lock.json']);

  const panelAfter = await auditSvc.getIssuePanelState({ issueKey: 'KAN-123', autoBuild: false });
  assert.equal(panelAfter.staleStatus.auditStale, true);
  assert.equal(panelAfter.bitbucketActivity.status, 'ready_for_audit');
  assert.equal(panelAfter.bitbucketActivity.newPushDetected, true);

  // Duplicate event ignored idempotently.
  const dupRes = await ingestSvc.ingestBitbucketPipelineRequest(signRequest(firstPayload));
  assert.equal(dupRes.outputKey, 'accepted');
  assert.equal(dupRes.internalStatus, 'duplicate_ignored');

  // Older delayed push ignored without overwriting.
  const olderRes = await ingestSvc.ingestBitbucketPipelineRequest(
    signRequest(makePayload({
      eventId: 'bbpipe-099-old',
      headSha: '0000000000000000000000000000000000000001',
      commitShas: ['0000000000000000000000000000000000000001'],
      committedAt: '2026-12-19T11:30:00.000Z',
    }))
  );
  assert.equal(olderRes.outputKey, 'conflict');
  assert.equal(olderRes.internalStatus, 'older_push_ignored');

  // Newer descendant push promoted safely.
  const newerRes = await ingestSvc.ingestBitbucketPipelineRequest(
    signRequest(makePayload({
      eventId: 'bbpipe-102-next',
      headSha: '3333333333333333333333333333333333333333',
      commitShas: ['3333333333333333333333333333333333333333', '2222222222222222222222222222222222222222'],
      committedAt: '2026-12-19T11:59:50.000Z',
    }))
  );
  assert.equal(newerRes.outputKey, 'accepted');
  assert.equal((await kvsStore.getStagedDiff('KAN-123')).bitbucketProvenance.afterSha, '3333333333333333333333333333333333333333');

  // Force push flagged for human review (does not overwrite).
  const forcedRes = await ingestSvc.ingestBitbucketPipelineRequest(
    signRequest(makePayload({
      eventId: 'bbpipe-103-force',
      headSha: '4444444444444444444444444444444444444444',
      commitShas: ['4444444444444444444444444444444444444444'],
      forcePush: true,
      committedAt: '2026-12-19T11:59:55.000Z',
    }))
  );
  assert.equal(forcedRes.outputKey, 'conflict');
  assert.equal(forcedRes.internalStatus, 'requires_human_review');
  assert.equal((await kvsStore.getStagedDiff('KAN-123')).bitbucketProvenance.afterSha, '3333333333333333333333333333333333333333');

  // Ambiguous & unmatched branches return conflict without staging.
  const ambigRes = await ingestSvc.ingestBitbucketPipelineRequest(
    signRequest(makePayload({
      eventId: 'bbpipe-104-ambig',
      branch: 'feature/KAN-1-auth',
      commitMessages: ['KAN-2 unrelated billing change'],
    }))
  );
  assert.equal(ambigRes.outputKey, 'conflict');
  assert.equal(ambigRes.internalStatus, 'ambiguous_issue');

  const unmatchedRes = await ingestSvc.ingestBitbucketPipelineRequest(
    signRequest(makePayload({
      eventId: 'bbpipe-105-unmatched',
      branch: 'feature/cleanup-logs',
      commitMessages: ['tidy up debug output'],
    }))
  );
  assert.equal(unmatchedRes.outputKey, 'conflict');
  assert.equal(unmatchedRes.internalStatus, 'unmatched_issue');

  // Lockfile-only diff does not wipe staged code.
  const lockOnlyRes = await ingestSvc.ingestBitbucketPipelineRequest(
    signRequest(makePayload({
      eventId: 'bbpipe-106-lock',
      branch: 'feature/KAN-77-lock',
      commitMessages: ['KAN-77 bump lockfile'],
      diffText: 'diff --git a/package-lock.json b/package-lock.json\n--- a/package-lock.json\n+++ b/package-lock.json\n@@ -1 +1 @@\n+{"lock":true}\n',
    }))
  );
  assert.equal(lockOnlyRes.outputKey, 'conflict');
  assert.equal(lockOnlyRes.internalStatus, 'lockfile_only_diff');
  assert.equal(await kvsStore.getStagedDiff('KAN-77'), null);

  // Partial KVS write failure returns failed (500) cleanly.
  const origSetDiff = kvsStore.setStagedDiff;
  kvsStore.setStagedDiff = async () => { throw new Error('KVS outage'); };
  const writeFailRes = await ingestSvc.ingestBitbucketPipelineRequest(
    signRequest(makePayload({
      eventId: 'bbpipe-107-fail',
      branch: 'feature/KAN-88-fail',
      commitMessages: ['KAN-88 test outage'],
    }))
  );
  assert.equal(writeFailRes.outputKey, 'failed');
  assert.equal(writeFailRes.internalStatus, 'storage_write_error');
  kvsStore.setStagedDiff = origSetDiff;
});
