import test from 'node:test';
import assert from 'node:assert/strict';

import {
  BITBUCKET_PIPELINE_EVENT_TYPE,
  MAX_PIPELINE_REQUEST_BYTES,
  buildPipelineEventIdempotencyKey,
  computePipelineHmacSignature,
  evaluatePipelinePushOrdering,
  extractPipelineAuthHeaders,
  isValidFeatureBranch,
  parseAndValidateTimestamp,
  validatePipelinePayloadSchema,
  verifyPipelineHmacSignature,
} from '../bitbucketPipeline.mjs';
import { stageUnifiedDiff } from '../diffParser.mjs';
import { fingerprintStagedDiff } from '../verificationReceipt.mjs';

const TEST_SECRET = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
const FIXED_TIMESTAMP = '2026-12-19T12:00:00.000Z';
const FIXED_NOW_MS = Date.parse('2026-12-19T12:02:00.000Z');
const WS_UUID = '{4c16a397-8e48-479c-8ca2-442e46c90570}';
const REPO_UUID = '{15a31549-1cff-45dc-9d0d-310114c5038b}';

const SAMPLE_DIFF = `diff --git a/src/auth/jwt.js b/src/auth/jwt.js
--- a/src/auth/jwt.js
+++ b/src/auth/jwt.js
@@ -1,2 +1,4 @@
 export function verifyToken(token) {
+  const ttlSeconds = 900;
+  return Boolean(token && ttlSeconds === 900);
 }
`;

function buildPayload(overrides = {}) {
  const diffText = overrides.diffText ?? SAMPLE_DIFF;
  return {
    eventType: BITBUCKET_PIPELINE_EVENT_TYPE,
    eventId: 'bbpipe-42-abcdef1234567890',
    workspaceUuid: WS_UUID,
    repositoryUuid: REPO_UUID,
    repositorySlug: 'specgate-demo',
    branch: 'feature/KAN-123-auth-hardening',
    baseSha: '1111111111111111111111111111111111111111',
    headSha: '2222222222222222222222222222222222222222',
    commitShas: ['2222222222222222222222222222222222222222'],
    commitMessages: ['KAN-123 Implement JWT TTL validation'],
    commitCount: 1,
    author: 'Test Engineer',
    committedAt: '2026-12-19T11:59:30.000Z',
    pipelineBuildNumber: '42',
    diffBytes: Buffer.byteLength(diffText, 'utf8'),
    diffText,
    ...overrides,
  };
}

test('BP-01: deterministic HMAC-SHA256 fixture verifies exact raw body and rejects tampering / bad signatures / wrong length', () => {
  const rawBody = JSON.stringify({ eventType: BITBUCKET_PIPELINE_EVENT_TYPE, ok: true });
  const sig = computePipelineHmacSignature(TEST_SECRET, FIXED_TIMESTAMP, rawBody);

  // Pin deterministic fixture value so cross-language Node/Python HMAC format cannot silently drift.
  assert.equal(sig, 'sha256=16c55fe71494c7939aab341671c941a84c44322bdd14d5d3bf7d0c0346300154');

  assert.equal(
    verifyPipelineHmacSignature({
      secret: TEST_SECRET,
      timestamp: FIXED_TIMESTAMP,
      rawBody,
      signatureHeader: sig,
    }).ok,
    true
  );

  // Tampered body (even whitespace difference) fails verification.
  const tampered = verifyPipelineHmacSignature({
    secret: TEST_SECRET,
    timestamp: FIXED_TIMESTAMP,
    rawBody: rawBody.replace('true', 'true '),
    signatureHeader: sig,
  });
  assert.equal(tampered.ok, false);
  assert.equal(tampered.error.code, 'INVALID_SIGNATURE');

  // Wrong signature fails without leaking expected signature.
  const badHex = 'sha256=' + 'f'.repeat(64);
  const wrong = verifyPipelineHmacSignature({
    secret: TEST_SECRET,
    timestamp: FIXED_TIMESTAMP,
    rawBody,
    signatureHeader: badHex,
  });
  assert.equal(wrong.ok, false);
  assert.equal(wrong.error.message.includes(sig), false);

  // Wrong length / missing prefix rejected safely.
  assert.equal(
    verifyPipelineHmacSignature({
      secret: TEST_SECRET,
      timestamp: FIXED_TIMESTAMP,
      rawBody,
      signatureHeader: 'sha256=abcd',
    }).error.code,
    'INVALID_SIGNATURE_FORMAT'
  );
});

test('BP-02: timestamp replay window accepts ±5 minutes and normalizes Forge array headers case-insensitively', () => {
  const headers = extractPipelineAuthHeaders({
    'content-type': ['application/json; charset=utf-8'],
    'x-SPECGATE-timestamp': [FIXED_TIMESTAMP],
    'X-SpecGate-Signature': ['sha256=' + 'a'.repeat(64)],
  });
  assert.equal(headers.contentType, 'application/json; charset=utf-8');
  assert.equal(headers.timestamp, FIXED_TIMESTAMP);
  assert.equal(headers.signature.length, 71);

  assert.equal(parseAndValidateTimestamp(FIXED_TIMESTAMP, FIXED_NOW_MS).ok, true);
  assert.equal(parseAndValidateTimestamp('2026-12-19T11:50:00.000Z', FIXED_NOW_MS).ok, false);
  assert.equal(parseAndValidateTimestamp('2026-12-19T12:10:00.000Z', FIXED_NOW_MS).ok, false);
  assert.equal(parseAndValidateTimestamp('not-a-timestamp', FIXED_NOW_MS).error.code, 'INVALID_TIMESTAMP');
});

test('BP-03: schema validator enforces feature/* branches, UUIDs, SHAs, diffBytes, and 4 MiB ingress cap', () => {
  const valid = buildPayload();
  const validBytes = Buffer.byteLength(JSON.stringify(valid), 'utf8');
  assert.equal(validatePipelinePayloadSchema(valid, validBytes).ok, true);

  assert.equal(isValidFeatureBranch('feature/KAN-123-auth'), true);
  assert.equal(isValidFeatureBranch('main'), false);
  assert.equal(isValidFeatureBranch('feature/../etc/passwd'), false);
  assert.equal(isValidFeatureBranch('feature//double'), false);
  assert.equal(isValidFeatureBranch('feature/trailing/'), false);

  const badBranch = buildPayload({ branch: 'main' });
  assert.equal(validatePipelinePayloadSchema(badBranch, 500).ok, false);

  const badUuid = buildPayload({ repositoryUuid: 'not-a-uuid' });
  assert.equal(validatePipelinePayloadSchema(badUuid, 500).ok, false);

  const badDiffBytes = buildPayload({ diffBytes: 12 });
  assert.equal(validatePipelinePayloadSchema(badDiffBytes, 500).ok, false);

  const sameSha = buildPayload({
    baseSha: '1111111111111111111111111111111111111111',
    headSha: '1111111111111111111111111111111111111111',
  });
  assert.equal(validatePipelinePayloadSchema(sameSha, 500).ok, false);

  const tooLarge = validatePipelinePayloadSchema(valid, MAX_PIPELINE_REQUEST_BYTES + 1);
  assert.equal(tooLarge.ok, false);
  assert.equal(tooLarge.outputKey, 'too-large');
});

test('BP-04: ancestry-aware ordering allows descendants, blocks older pushes, and flags force pushes / uncertain history', () => {
  const currentStagedDiff = {
    source: 'bitbucket_pipeline',
    bitbucketProvenance: {
      workspaceUuid: WS_UUID,
      repositoryUuid: REPO_UUID,
      branch: 'feature/KAN-123-auth',
      afterSha: '2222222222222222222222222222222222222222',
      pushTimestamp: '2026-12-19T12:00:00.000Z',
    },
  };

  // Descendant commit includes currently staged SHA in cumulative commitShas -> allowed.
  const descendant = evaluatePipelinePushOrdering(
    buildPayload({
      branch: 'feature/KAN-123-auth',
      headSha: '3333333333333333333333333333333333333333',
      commitShas: [
        '3333333333333333333333333333333333333333',
        '2222222222222222222222222222222222222222',
      ],
      committedAt: '2026-12-19T12:05:00.000Z',
    }),
    currentStagedDiff
  );
  assert.equal(descendant.action, 'allow');

  // Older delayed push -> older_push_ignored.
  const older = evaluatePipelinePushOrdering(
    buildPayload({
      branch: 'feature/KAN-123-auth',
      headSha: '1111111111111111111111111111111111111111',
      commitShas: ['1111111111111111111111111111111111111111'],
      committedAt: '2026-12-19T11:50:00.000Z',
    }),
    currentStagedDiff
  );
  assert.equal(older.action, 'older_push_ignored');

  // Force push -> requires_human_review.
  const forced = evaluatePipelinePushOrdering(
    buildPayload({
      branch: 'feature/KAN-123-auth',
      headSha: '4444444444444444444444444444444444444444',
      commitShas: ['4444444444444444444444444444444444444444'],
      forcePush: true,
      committedAt: '2026-12-19T12:06:00.000Z',
    }),
    currentStagedDiff
  );
  assert.equal(forced.action, 'requires_human_review');

  // Divergent history (no ancestor proof) -> requires_human_review.
  const divergent = evaluatePipelinePushOrdering(
    buildPayload({
      branch: 'feature/KAN-123-auth',
      headSha: '5555555555555555555555555555555555555555',
      commitShas: ['5555555555555555555555555555555555555555'],
      committedAt: '2026-12-19T12:06:00.000Z',
    }),
    currentStagedDiff
  );
  assert.equal(divergent.action, 'requires_human_review');

  // Idempotency key is deterministic.
  assert.equal(
    buildPipelineEventIdempotencyKey(buildPayload()),
    buildPipelineEventIdempotencyKey(buildPayload())
  );
});

test('BP-05: diffParser and verificationReceipt bind bitbucket_pipeline source and provenance', () => {
  const stagedA = stageUnifiedDiff({
    issueKey: 'KAN-123',
    diffText: SAMPLE_DIFF,
    source: 'bitbucket_pipeline',
    stagedAt: FIXED_TIMESTAMP,
    bitbucketProvenance: {
      workspaceUuid: WS_UUID,
      repositoryUuid: REPO_UUID,
      branch: 'feature/KAN-123-auth',
      beforeSha: '1111111111111111111111111111111111111111',
      afterSha: '2222222222222222222222222222222222222222',
    },
  });
  const stagedB = stageUnifiedDiff({
    issueKey: 'KAN-123',
    diffText: SAMPLE_DIFF,
    source: 'bitbucket_pipeline',
    stagedAt: FIXED_TIMESTAMP,
    bitbucketProvenance: {
      workspaceUuid: WS_UUID,
      repositoryUuid: REPO_UUID,
      branch: 'feature/KAN-123-auth',
      beforeSha: '1111111111111111111111111111111111111111',
      afterSha: '3333333333333333333333333333333333333333',
    },
  });
  assert.equal(stagedA.ok, true);
  assert.equal(stagedA.stagedDiff.source, 'bitbucket_pipeline');
  assert.equal(stagedA.stagedDiff.bitbucketProvenance.afterSha, '2222222222222222222222222222222222222222');
  assert.notEqual(
    fingerprintStagedDiff(stagedA.stagedDiff),
    fingerprintStagedDiff(stagedB.stagedDiff)
  );
});
