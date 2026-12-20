/**
 * Bitbucket Cloud Pipelines Static Web Trigger Ingestion Service (SpecGate V6 Stage 1).
 * Spec §3.8, AC35-AC42.
 *
 * Security invariants:
 * - Accepts POST + application/json only.
 * - Verifies HMAC-SHA256 over the EXACT raw request body (`timestamp + "." + rawBody`).
 * - Bounded 5-minute replay window + constant-time signature check (`crypto.timingSafeEqual`).
 * - Zero KVS writes before authentication & repository UUID allowlist checks pass.
 * - Never logs secrets, signatures, or raw diff contents.
 * - Never trusts client-supplied Jira issueKey for routing or authorization.
 * - Reuses `resolvePushIssueKey` and `stageUnifiedDiff` (`source: 'bitbucket_pipeline'`).
 * - Always returns one of the 6 predeclared static web trigger output keys.
 */

import {
  MAX_PIPELINE_REQUEST_BYTES,
  buildPipelineEventIdempotencyKey,
  buildPipelineProvenance,
  evaluatePipelinePushOrdering,
  extractPipelineAuthHeaders,
  parseAndValidateTimestamp,
  validatePipelinePayloadSchema,
  verifyPipelineHmacSignature,
} from '../../core/bitbucketPipeline.mjs';
import {
  matchConnectedRepository,
  resolvePushIssueKey,
} from '../../core/bitbucketPush.mjs';
import { stageUnifiedDiff } from '../../core/diffParser.mjs';
import * as defaultJiraClient from '../clients/jiraClient.js';
import * as defaultKvsStore from '../storage/kvsStore.js';

export const STATIC_OUTPUT_KEYS = Object.freeze({
  ACCEPTED: 'accepted',
  UNAUTHORIZED: 'unauthorized',
  INVALID: 'invalid',
  TOO_LARGE: 'too-large',
  CONFLICT: 'conflict',
  FAILED: 'failed',
});

/**
 * Creates the Bitbucket Pipeline ingestion service with injectable dependencies for unit testing.
 * @param {{ kvsStore?: any, jiraClient?: any, nowFn?: () => number }} [deps]
 */
export function createBitbucketPipelineIngestService(deps = {}) {
  const kvsStore = deps.kvsStore || defaultKvsStore;
  const jiraClient = deps.jiraClient || defaultJiraClient;
  const nowFn = deps.nowFn || (() => Date.now());

  async function writeActivity(issueKey, patch) {
    const record = {
      issueKey,
      ...patch,
      updatedAt: new Date(nowFn()).toISOString(),
    };
    await kvsStore.setBitbucketActivity(issueKey, record);
    return record;
  }

  /**
   * Processes an inbound Forge static Web Trigger request.
   * Returns `{ outputKey, internalStatus, ... }` — the web trigger handler MUST send ONLY `{ outputKey }`.
   * @param {any} request
   * @param {any} [_context]
   */
  async function ingestBitbucketPipelineRequest(request, _context = {}) {
    try {
      // 1. Method check: POST only.
      const method = typeof request?.method === 'string' ? request.method.toUpperCase() : '';
      if (method !== 'POST') {
        return {
          outputKey: STATIC_OUTPUT_KEYS.INVALID,
          internalStatus: 'method_not_allowed',
        };
      }

      // 2. Headers check: Content-Type application/json + required HMAC headers.
      const { contentType, timestamp, signature } = extractPipelineAuthHeaders(request?.headers);
      if (!contentType.toLowerCase().includes('application/json')) {
        return {
          outputKey: STATIC_OUTPUT_KEYS.INVALID,
          internalStatus: 'unsupported_content_type',
        };
      }

      // 3. Raw body presence & conservative 4 MiB ingress size cap.
      const rawBody = typeof request?.body === 'string' ? request.body : '';
      if (!rawBody) {
        return {
          outputKey: STATIC_OUTPUT_KEYS.INVALID,
          internalStatus: 'empty_body',
        };
      }

      const rawBodyBytes = Buffer.byteLength(rawBody, 'utf8');
      if (rawBodyBytes > MAX_PIPELINE_REQUEST_BYTES) {
        return {
          outputKey: STATIC_OUTPUT_KEYS.TOO_LARGE,
          internalStatus: 'payload_too_large',
        };
      }

      if (!timestamp || !signature) {
        return {
          outputKey: STATIC_OUTPUT_KEYS.UNAUTHORIZED,
          internalStatus: 'missing_auth_headers',
        };
      }

      // 4. Timestamp replay-window validation (±5 minutes).
      const tsCheck = parseAndValidateTimestamp(timestamp, nowFn());
      if (!tsCheck.ok) {
        return {
          outputKey: STATIC_OUTPUT_KEYS.UNAUTHORIZED,
          internalStatus: tsCheck.error.code.toLowerCase(),
        };
      }

      // 5. Parse JSON strictly to locate repository UUIDs (do NOT reserialize for HMAC).
      let parsedBody;
      try {
        parsedBody = JSON.parse(rawBody);
      } catch {
        return {
          outputKey: STATIC_OUTPUT_KEYS.INVALID,
          internalStatus: 'invalid_json',
        };
      }

      // 6. Verify explicit connected repository allowlist (workspaceUuid + repositoryUuid).
      const connectedRepos = await kvsStore.getBitbucketRepos();
      const matchedRepo = matchConnectedRepository(connectedRepos, {
        workspaceUuid: parsedBody?.workspaceUuid,
        repositoryUuid: parsedBody?.repositoryUuid,
      });
      if (!matchedRepo) {
        return {
          outputKey: STATIC_OUTPUT_KEYS.UNAUTHORIZED,
          internalStatus: 'unconnected_repository',
        };
      }

      // 7. Retrieve encrypted per-repository HMAC secret from Forge KVS Secret Store.
      const secret =
        typeof kvsStore.getBitbucketRepoSecret === 'function'
          ? await kvsStore.getBitbucketRepoSecret(
              matchedRepo.workspaceUuid,
              matchedRepo.repositoryUuid
            )
          : null;
      if (!secret) {
        return {
          outputKey: STATIC_OUTPUT_KEYS.UNAUTHORIZED,
          internalStatus: 'missing_secret',
        };
      }

      // 8. Constant-time HMAC-SHA256 verification over exact `timestamp + "." + rawBody`.
      const hmacCheck = verifyPipelineHmacSignature({
        secret,
        timestamp,
        rawBody,
        signatureHeader: signature,
      });
      if (!hmacCheck.ok) {
        return {
          outputKey: STATIC_OUTPUT_KEYS.UNAUTHORIZED,
          internalStatus: hmacCheck.error.code.toLowerCase(),
        };
      }

      // 9. Validate complete payload schema (never trusts client-supplied issueKey).
      const schema = validatePipelinePayloadSchema(parsedBody, rawBodyBytes);
      if (!schema.ok) {
        return {
          outputKey:
            schema.outputKey === 'too-large'
              ? STATIC_OUTPUT_KEYS.TOO_LARGE
              : STATIC_OUTPUT_KEYS.INVALID,
          internalStatus: schema.error.code.toLowerCase(),
          details: schema.error.details || [],
        };
      }

      const payload = schema.payload;
      const eventKey = buildPipelineEventIdempotencyKey(payload);
      const provenance = buildPipelineProvenance(payload, matchedRepo);

      // 10. Idempotency check (independent of audit runId / audit-latest).
      const existingEvent = await kvsStore.getBitbucketEvent(payload.repositoryUuid, eventKey);
      if (existingEvent) {
        return {
          outputKey: STATIC_OUTPUT_KEYS.ACCEPTED,
          internalStatus: 'duplicate_ignored',
          eventKey,
          issueKey: existingEvent.issueKey ?? null,
        };
      }

      // 11. Deterministic Jira issue resolution (ignores any client-supplied issueKey).
      const resolution = resolvePushIssueKey({
        branch: payload.branch,
        commitMessages: payload.commitMessages,
      });
      if (resolution.status !== 'matched' || !resolution.issueKey) {
        await Promise.all([
          kvsStore.setBitbucketUnmatched(payload.repositoryUuid, eventKey, {
            eventKey,
            repositoryUuid: payload.repositoryUuid,
            branch: payload.branch,
            status: resolution.status,
            candidateKeys: resolution.candidateKeys,
            reason: resolution.reason,
            pushTimestamp: payload.committedAt,
            deliverySource: 'bitbucket_pipeline',
            recordedAt: new Date(nowFn()).toISOString(),
          }),
          kvsStore.setBitbucketEvent(payload.repositoryUuid, eventKey, {
            status: resolution.status,
            issueKey: null,
            timestamp: payload.committedAt,
            recordedAt: new Date(nowFn()).toISOString(),
          }),
        ]);
        return {
          outputKey: STATIC_OUTPUT_KEYS.CONFLICT,
          internalStatus: resolution.status === 'ambiguous' ? 'ambiguous_issue' : 'unmatched_issue',
          eventKey,
          candidateKeys: resolution.candidateKeys,
        };
      }

      const issueKey = resolution.issueKey;

      // 12. Verify Jira issue exists.
      const issueCheck = await jiraClient.fetchJiraIssue(issueKey, { allowAppFallback: true });
      if (!issueCheck.ok) {
        await kvsStore.setBitbucketEvent(payload.repositoryUuid, eventKey, {
          status: 'missing_jira_issue',
          issueKey,
          timestamp: payload.committedAt,
          recordedAt: new Date(nowFn()).toISOString(),
        });
        return {
          outputKey: STATIC_OUTPUT_KEYS.CONFLICT,
          internalStatus: 'missing_jira_issue',
          eventKey,
          issueKey,
        };
      }

      // 13. Ancestry-aware ordering & force-push/rebase protection.
      const currentStagedDiff = await kvsStore.getStagedDiff(issueKey);
      const ordering = evaluatePipelinePushOrdering(payload, currentStagedDiff);
      if (ordering.action !== 'allow') {
        await Promise.all([
          writeActivity(issueKey, {
            status: ordering.action,
            source: 'bitbucket_pipeline',
            provenance,
            message: ordering.reason,
          }),
          kvsStore.setBitbucketEvent(payload.repositoryUuid, eventKey, {
            status: ordering.action,
            issueKey,
            timestamp: payload.committedAt,
            recordedAt: new Date(nowFn()).toISOString(),
          }),
        ]);
        return {
          outputKey: STATIC_OUTPUT_KEYS.CONFLICT,
          internalStatus: ordering.action,
          eventKey,
          issueKey,
        };
      }

      // 14. Stage diff through the EXISTING unified pipeline with explicit source: 'bitbucket_pipeline'.
      const staged = stageUnifiedDiff({
        issueKey,
        diffText: payload.diffText,
        source: 'bitbucket_pipeline',
        stagedBy: payload.author,
        stagedAt: payload.committedAt,
        bitbucketProvenance: provenance,
      });

      if (!staged.ok) {
        await Promise.all([
          writeActivity(issueKey, {
            status: 'diff_unavailable',
            source: 'bitbucket_pipeline',
            provenance,
            message: staged.error?.message || 'Diff could not be parsed as a unified Git diff.',
          }),
          kvsStore.setBitbucketEvent(payload.repositoryUuid, eventKey, {
            status: 'invalid_diff',
            issueKey,
            timestamp: payload.committedAt,
            recordedAt: new Date(nowFn()).toISOString(),
          }),
        ]);
        return {
          outputKey: STATIC_OUTPUT_KEYS.INVALID,
          internalStatus: 'invalid_diff',
          eventKey,
          issueKey,
        };
      }

      // Do not replace prior staged code with an empty lockfile-only diff.
      if (staged.stagedDiff.files.length === 0) {
        await Promise.all([
          writeActivity(issueKey, {
            status: 'diff_unavailable',
            source: 'bitbucket_pipeline',
            provenance,
            message: `All ${staged.stagedDiff.strippedFiles.length} changed file(s) were stripped (lockfiles/binaries/minified bloat).`,
            diffSummary: {
              filesCount: 0,
              addedLines: 0,
              removedLines: 0,
              strippedFiles: staged.stagedDiff.strippedFiles,
              truncated: false,
            },
          }),
          kvsStore.setBitbucketEvent(payload.repositoryUuid, eventKey, {
            status: 'lockfile_only_diff',
            issueKey,
            timestamp: payload.committedAt,
            recordedAt: new Date(nowFn()).toISOString(),
          }),
        ]);
        return {
          outputKey: STATIC_OUTPUT_KEYS.CONFLICT,
          internalStatus: 'lockfile_only_diff',
          eventKey,
          issueKey,
        };
      }

      // 15. Persist StagedDiff, activity state, and idempotency record with partial-failure protection.
      const addedLines = staged.stagedDiff.files.reduce((sum, f) => sum + (f.addedLineCount || 0), 0);
      const removedLines = staged.stagedDiff.files.reduce((sum, f) => sum + (f.removedLineCount || 0), 0);
      const finalStatus = staged.stagedDiff.truncated ? 'files_omitted' : 'ready_for_audit';

      try {
        await kvsStore.setStagedDiff(issueKey, staged.stagedDiff);
      } catch {
        await writeActivity(issueKey, {
          status: 'pipeline_failed',
          source: 'bitbucket_pipeline',
          provenance,
          message: 'Failed to persist staged diff in Forge KVS.',
        });
        return {
          outputKey: STATIC_OUTPUT_KEYS.FAILED,
          internalStatus: 'storage_write_error',
          eventKey,
          issueKey,
        };
      }

      const activityState = await writeActivity(issueKey, {
        status: finalStatus,
        source: 'bitbucket_pipeline',
        newPushDetected: true,
        provenance,
        message: staged.stagedDiff.truncated
          ? `New push detected via Bitbucket Pipelines (#${payload.pipelineBuildNumber}): staged with truncation (${staged.stagedDiff.storedBytes} / ${staged.stagedDiff.originalBytes} B); some files were omitted.`
          : `New push detected via Bitbucket Pipelines (#${payload.pipelineBuildNumber}): ${staged.stagedDiff.files.length} file(s), +${addedLines}/-${removedLines}, ready for audit.`,
        diffSummary: {
          filesCount: staged.stagedDiff.files.length,
          addedLines,
          removedLines,
          strippedFiles: staged.stagedDiff.strippedFiles,
          truncated: staged.stagedDiff.truncated,
          storedBytes: staged.stagedDiff.storedBytes,
          originalBytes: staged.stagedDiff.originalBytes,
        },
      });

      await kvsStore.setBitbucketEvent(payload.repositoryUuid, eventKey, {
        status: finalStatus,
        issueKey,
        timestamp: payload.committedAt,
        recordedAt: new Date(nowFn()).toISOString(),
      });

      return {
        outputKey: STATIC_OUTPUT_KEYS.ACCEPTED,
        internalStatus: finalStatus,
        eventKey,
        issueKey,
        stagedDiff: staged.stagedDiff,
        activityState,
      };
    } catch {
      return {
        outputKey: STATIC_OUTPUT_KEYS.FAILED,
        internalStatus: 'unexpected_error',
      };
    }
  }

  return {
    ingestBitbucketPipelineRequest,
  };
}

const defaultService = createBitbucketPipelineIngestService();

export const ingestBitbucketPipelineRequest = defaultService.ingestBitbucketPipelineRequest;
