import test from 'node:test';
import assert from 'node:assert/strict';

import {
  BITBUCKET_PUSH_EVENT_TYPE,
  buildBitbucketDiffSpec,
  buildBitbucketProvenance,
  extractJiraKeysFromText,
  isPushEventOlderThanStaged,
  matchConnectedRepository,
  normalizeBitbucketPushEvent,
  normalizeRepoConnection,
  resolvePushIssueKey,
} from '../bitbucketPush.mjs';
import { stageUnifiedDiff } from '../diffParser.mjs';
import { fingerprintStagedDiff } from '../verificationReceipt.mjs';

const WS_UUID = '{4c16a397-8e48-479c-8ca2-442e46c90570}';
const REPO_UUID = '{15a31549-1cff-45dc-9d0d-310114c5038b}';

function makePushEvent(overrides = {}) {
  return {
    eventType: BITBUCKET_PUSH_EVENT_TYPE,
    timestamp: '2026-12-19T10:00:00.000Z',
    actor: {
      type: 'user',
      accountId: '5ffed3379edf280075d75b20',
      uuid: '{cc8e193d-7603-4dfd-8771-fcc8960aa0fb}',
      displayName: 'Jane Smith',
    },
    workspace: { uuid: WS_UUID, slug: 'my-team' },
    repository: { uuid: REPO_UUID, slug: 'specgate-api' },
    push: {
      ref: 'feature/KAN-123-user-auth',
      mainbranch: false,
      before: '1111111111111111111111111111111111111111',
      after: '2222222222222222222222222222222222222222',
      created: false,
      closed: false,
      forced: false,
      truncated: false,
      commits: [
        {
          hash: '2222222222222222222222222222222222222222',
          message: { value: 'KAN-123 Implement password hashing', truncated: false },
          date: '2026-12-19T09:59:00.000Z',
          author: { user: { displayName: 'Jane Smith' } },
        },
      ],
      ...(overrides.push || {}),
    },
    ...(overrides.event || {}),
  };
}

test('BB-01: validates repository allowlist strictly by UUIDs (never slug alone)', () => {
  const connRes = normalizeRepoConnection({
    workspaceUuid: WS_UUID.slice(1, -1), // without braces -> normalized
    workspaceSlug: 'my-team',
    repositoryUuid: REPO_UUID,
    repositorySlug: 'specgate-api',
    displayName: 'SpecGate API',
  });
  assert.equal(connRes.ok, true);
  assert.equal(connRes.connection.workspaceUuid, WS_UUID);
  assert.equal(connRes.connection.status, 'connected');

  assert.ok(
    matchConnectedRepository([connRes.connection], { workspaceUuid: WS_UUID, repositoryUuid: REPO_UUID })
  );
  // Same slug but different UUID -> NOT authorized
  assert.equal(
    matchConnectedRepository([connRes.connection], {
      workspaceUuid: WS_UUID,
      repositoryUuid: '{99999999-9999-9999-9999-999999999999}',
    }),
    null
  );
  // Disconnected repo -> NOT authorized
  assert.equal(
    matchConnectedRepository([{ ...connRes.connection, status: 'disconnected' }], {
      workspaceUuid: WS_UUID,
      repositoryUuid: REPO_UUID,
    }),
    null
  );
});

test('BB-02: resolves Jira keys deterministically, prefers branch, blocks mixed/ambiguous pushes, and skips non-Jira tokens', () => {
  assert.deepEqual(extractJiraKeysFromText('Fix SHA-256 and UTF-8 bug in KAN-123 / proj_2-45'), [
    'KAN-123',
    'PROJ_2-45',
  ]);

  assert.deepEqual(
    resolvePushIssueKey({
      branch: 'feature/KAN-123-user-auth',
      commitMessages: ['KAN-123 Implement password hashing'],
    }),
    { status: 'matched', issueKey: 'KAN-123', matchedBy: 'branch', candidateKeys: ['KAN-123'], reason: null }
  );

  assert.equal(
    resolvePushIssueKey({
      branch: 'main',
      commitMessages: ['KAN-456 Add rate limit'],
    }).issueKey,
    'KAN-456'
  );

  // Branch has KAN-123, commit mentions KAN-456 -> ambiguous (never copy mixed push arbitrarily)
  const mixed = resolvePushIssueKey({
    branch: 'feature/KAN-123-auth',
    commitMessages: ['KAN-123 auth', 'KAN-456 billing fix'],
  });
  assert.equal(mixed.status, 'ambiguous');
  assert.equal(mixed.issueKey, null);
  assert.deepEqual(mixed.candidateKeys, ['KAN-123', 'KAN-456']);

  // Multiple keys in branch
  assert.equal(
    resolvePushIssueKey({ branch: 'feature/KAN-1-and-KAN-2', commitMessages: [] }).status,
    'ambiguous'
  );

  // No key anywhere
  assert.equal(
    resolvePushIssueKey({ branch: 'chore/deps', commitMessages: ['bump eslint'] }).status,
    'unmatched'
  );
});

test('BB-03: builds correct Bitbucket REST v2 diff spec order (after..before with topic=false) and never fabricates baselines', () => {
  // Multi-commit push with before & after -> after..before, topic=false (opposite of git diff)
  const multi = buildBitbucketDiffSpec({
    beforeSha: '1111111111111111111111111111111111111111',
    afterSha: '2222222222222222222222222222222222222222',
    created: false,
    closed: false,
    forced: false,
    commitCount: 3,
  });
  assert.equal(multi.spec, '2222222222222222222222222222222222222222..1111111111111111111111111111111111111111');
  assert.deepEqual(multi.queryParams, { topic: 'false' });

  // Forced push range
  const forced = buildBitbucketDiffSpec({
    beforeSha: 'aaaaaaa',
    afterSha: 'bbbbbbb',
    forced: true,
    commitCount: 2,
  });
  assert.equal(forced.mode, 'forced_range');
  assert.equal(forced.spec, 'bbbbbbb..aaaaaaa');

  // Created branch with 1 commit -> first parent
  const createdSingle = buildBitbucketDiffSpec({
    beforeSha: null,
    afterSha: 'aaaaaaa',
    created: true,
    commitCount: 1,
    truncatedCommits: false,
  });
  assert.equal(createdSingle.spec, 'aaaaaaa');
  assert.equal(createdSingle.mode, 'single_commit_first_parent');

  // Created branch with multiple or truncated commits -> null (never fabricate baseline!)
  const createdMulti = buildBitbucketDiffSpec({
    beforeSha: null,
    afterSha: 'aaaaaaa',
    created: true,
    commitCount: 2,
    truncatedCommits: false,
  });
  assert.equal(createdMulti.spec, null);
  assert.equal(createdMulti.mode, 'branch_created_no_baseline');

  const truncated = buildBitbucketDiffSpec({
    beforeSha: null,
    afterSha: 'aaaaaaa',
    created: true,
    commitCount: 1,
    truncatedCommits: true,
  });
  assert.equal(truncated.spec, null);

  // Deleted branch -> null
  const deleted = buildBitbucketDiffSpec({
    beforeSha: 'aaaaaaa',
    afterSha: null,
    closed: true,
  });
  assert.equal(deleted.spec, null);
  assert.equal(deleted.mode, 'branch_deleted');
});

test('BB-04: normalizes push events, rejects tag/invalid/missing-branch, detects older pushes, and binds receipt hash', () => {
  assert.equal(
    normalizeBitbucketPushEvent(makePushEvent({ event: { eventType: 'avi:bitbucket:created:pullrequest' } })).ok,
    false
  );
  assert.equal(
    normalizeBitbucketPushEvent(makePushEvent({ push: { ref: '' } })).error.code,
    'MISSING_BRANCH'
  );
  assert.equal(
    normalizeBitbucketPushEvent(makePushEvent({ push: { commits: undefined } })).error.code,
    'TAG_PUSH_IGNORED'
  );

  const normalized = normalizeBitbucketPushEvent(makePushEvent());
  assert.equal(normalized.ok, true);
  assert.equal(normalized.push.branch, 'feature/KAN-123-user-auth');
  assert.ok(normalized.eventKey);

  const conn = normalizeRepoConnection({
    workspaceUuid: WS_UUID,
    workspaceSlug: 'my-team',
    repositoryUuid: REPO_UUID,
    repositorySlug: 'specgate-api',
  }).connection;
  const prov = buildBitbucketProvenance(normalized.push, conn, normalized.diffSpecInfo.spec);

  const staged = stageUnifiedDiff({
    issueKey: 'KAN-123',
    diffText: 'diff --git a/src/a.js b/src/a.js\n@@ -1 +1 @@\n+const hashRounds = 12;\n',
    source: 'bitbucket_push',
    stagedBy: prov.actor,
    stagedAt: prov.pushTimestamp,
    bitbucketProvenance: prov,
  });
  assert.equal(staged.ok, true);
  assert.equal(staged.stagedDiff.source, 'bitbucket_push');
  assert.equal(staged.stagedDiff.bitbucketProvenance.afterSha, prov.afterSha);

  // Delayed older push detected
  assert.equal(
    isPushEventOlderThanStaged(
      { ...normalized.push, pushTimestamp: '2026-12-19T09:50:00.000Z' },
      staged.stagedDiff
    ),
    true
  );
  assert.equal(
    isPushEventOlderThanStaged(
      { ...normalized.push, pushTimestamp: '2026-12-19T10:05:00.000Z' },
      staged.stagedDiff
    ),
    false
  );

  // Provenance changes fingerprintStagedDiff for bitbucket_push
  const hash1 = fingerprintStagedDiff(staged.stagedDiff);
  const hash2 = fingerprintStagedDiff({
    ...staged.stagedDiff,
    bitbucketProvenance: { ...prov, afterSha: '9999999999999999999999999999999999999999' },
  });
  assert.notEqual(hash1, hash2);
});
