/**
 * Bitbucket Push-to-Verification Service (SpecGate V5 — Spec §3.7, AC29-AC34).
 * Reuses the unified `stageUnifiedDiff` pipeline, never fabricates baselines, never
 * assigns mixed pushes to arbitrary tickets, never opens Rovo from background events,
 * and never auto-approves Sign-Off.
 */

import { MIN_WEBHOOK_SECRET_LENGTH } from '../../core/bitbucketPipeline.mjs';
import {
  buildBitbucketProvenance,
  isPushEventOlderThanStaged,
  matchConnectedRepository,
  normalizeBitbucketPushEvent,
  normalizeBitbucketUuid,
  normalizeRepoConnection,
  resolvePushIssueKey,
} from '../../core/bitbucketPush.mjs';
import { stageUnifiedDiff } from '../../core/diffParser.mjs';
import { normalizeIssueKey } from '../../core/kvsGuard.mjs';
import * as defaultBitbucketClient from '../clients/bitbucketClient.js';
import * as defaultJiraClient from '../clients/jiraClient.js';
import * as defaultKvsStore from '../storage/kvsStore.js';

function errorResult(code, message, details = []) {
  return {
    ok: false,
    error: {
      code,
      message,
      ...(details.length > 0 ? { details } : {}),
    },
  };
}

/**
 * Strips any unexpected sensitive fields before returning repository records to callers/UI.
 * @param {any} repo
 */
function sanitizeRepoForResponse(repo) {
  if (!repo || typeof repo !== 'object') {
    return null;
  }
  return {
    workspaceUuid: repo.workspaceUuid,
    workspaceSlug: repo.workspaceSlug ?? null,
    repositoryUuid: repo.repositoryUuid,
    repositorySlug: repo.repositorySlug,
    displayName: repo.displayName,
    url: repo.url ?? null,
    status: repo.status,
    connectedAt: repo.connectedAt,
    connectedBy: repo.connectedBy ?? null,
    secretConfigured: Boolean(repo.secretConfigured),
    secretUpdatedAt: repo.secretUpdatedAt ?? null,
  };
}

/**
 * Factory creating the V5/V6 Bitbucket repository & push orchestration service with injectable deps.
 * @param {{ kvsStore?: any, bitbucketClient?: any, jiraClient?: any }} [deps]
 */
export function createBitbucketPushService(deps = {}) {
  const kvsStore = deps.kvsStore || defaultKvsStore;
  const bitbucketClient = deps.bitbucketClient || defaultBitbucketClient;
  const jiraClient = deps.jiraClient || defaultJiraClient;

  /**
   * Server-side administrator check via Jira REST v3 `/rest/api/3/mypermissions` (read:jira-work).
   * Requires global `ADMINISTER` OR project-level `ADMINISTER_PROJECTS` strictly under `asUser()`.
   * Never trusts any client-supplied admin flag.
   */
  async function requireJiraAdmin({ accountId, issueKey = '' }) {
    if (typeof accountId !== 'string' || !accountId.trim()) {
      return errorResult('UNAUTHORIZED', 'Authenticated Jira session is required.');
    }
    if (typeof jiraClient.fetchMyJiraPermissions !== 'function') {
      return errorResult(
        'AUTHORIZATION_UNAVAILABLE',
        'Server-side Jira administrator verification is unavailable.'
      );
    }

    const normalizedIssue = normalizeIssueKey(issueKey);
    const projectKey = normalizedIssue.includes('-') ? normalizedIssue.split('-')[0] : null;
    const permRes = await jiraClient.fetchMyJiraPermissions({
      projectKey,
      permissions: ['ADMINISTER', 'ADMINISTER_PROJECTS'],
    });

    if (!permRes?.ok) {
      return errorResult(
        'FORBIDDEN',
        'Could not verify Jira administrator permissions. Only Jira or project administrators may manage Bitbucket repository connections.'
      );
    }

    const perms = permRes.data?.permissions || {};
    const isGlobalAdmin = perms.ADMINISTER?.havePermission === true;
    const isProjectAdmin = perms.ADMINISTER_PROJECTS?.havePermission === true;

    if (!isGlobalAdmin && !isProjectAdmin) {
      return errorResult(
        'FORBIDDEN',
        'Only a Jira administrator or project administrator may connect, rotate secrets for, or disconnect a Bitbucket repository.'
      );
    }

    return { ok: true, isGlobalAdmin, isProjectAdmin };
  }

  async function listConnectedRepos() {
    const repos = await kvsStore.getBitbucketRepos();
    return {
      ok: true,
      repos: repos.map(sanitizeRepoForResponse).filter(Boolean),
    };
  }

  async function connectRepo({ connectionInput, webhookSecret = '', accountId, issueKey = '' }) {
    const auth = await requireJiraAdmin({ accountId, issueKey });
    if (!auth.ok) {
      return auth;
    }

    // Never accept secret fields nested inside connectionInput; accept only dedicated webhookSecret parameter.
    const rawSecret = typeof webhookSecret === 'string' ? webhookSecret.trim() : '';
    if (rawSecret && rawSecret.length < MIN_WEBHOOK_SECRET_LENGTH) {
      return errorResult(
        'SCHEMA_VALIDATION_ERROR',
        `Webhook HMAC secret must be at least ${MIN_WEBHOOK_SECRET_LENGTH} characters (e.g., openssl rand -hex 32).`,
        [{ path: 'webhookSecret', message: `Minimum length is ${MIN_WEBHOOK_SECRET_LENGTH} characters.` }]
      );
    }

    const existing = await kvsStore.getBitbucketRepos();
    const candidateWs = normalizeBitbucketUuid(connectionInput?.workspaceUuid);
    const candidateRepo = normalizeBitbucketUuid(connectionInput?.repositoryUuid);
    const priorEntry = existing.find(
      (entry) =>
        normalizeBitbucketUuid(entry.workspaceUuid) === candidateWs &&
        normalizeBitbucketUuid(entry.repositoryUuid) === candidateRepo
    );

    const nowIso = new Date().toISOString();
    const secretConfigured = rawSecret ? true : Boolean(priorEntry?.secretConfigured);
    const secretUpdatedAt = rawSecret ? nowIso : (priorEntry?.secretUpdatedAt ?? null);

    const normalized = normalizeRepoConnection(
      {
        workspaceUuid: connectionInput?.workspaceUuid,
        workspaceSlug: connectionInput?.workspaceSlug,
        repositoryUuid: connectionInput?.repositoryUuid,
        repositorySlug: connectionInput?.repositorySlug,
        displayName: connectionInput?.displayName,
        url: connectionInput?.url,
        status: 'connected',
      },
      {
        connectedBy: accountId.trim(),
        connectedAt: nowIso,
        secretConfigured,
        secretUpdatedAt,
      }
    );
    if (!normalized.ok) {
      return normalized;
    }

    // Persist encrypted HMAC secret FIRST via KVS Secret Store; never store in bb-repo-index.
    if (rawSecret) {
      if (typeof kvsStore.setBitbucketRepoSecret !== 'function') {
        return errorResult('STORAGE_WRITE_ERROR', 'Encrypted KVS Secret Store is unavailable.');
      }
      try {
        await kvsStore.setBitbucketRepoSecret(
          normalized.connection.workspaceUuid,
          normalized.connection.repositoryUuid,
          rawSecret
        );
      } catch {
        return errorResult(
          'STORAGE_WRITE_ERROR',
          'Failed to store encrypted webhook secret in Forge KVS Secret Store.'
        );
      }
    }

    const filtered = existing.filter(
      (entry) =>
        !(
          normalizeBitbucketUuid(entry.workspaceUuid) === normalized.connection.workspaceUuid &&
          normalizeBitbucketUuid(entry.repositoryUuid) === normalized.connection.repositoryUuid
        )
    );
    const updated = [...filtered, normalized.connection];
    await kvsStore.setBitbucketRepos(updated);

    return {
      ok: true,
      connection: sanitizeRepoForResponse(normalized.connection),
      repos: updated.map(sanitizeRepoForResponse).filter(Boolean),
    };
  }

  async function rotateRepoSecret({ workspaceUuid, repositoryUuid, webhookSecret, accountId, issueKey = '' }) {
    const auth = await requireJiraAdmin({ accountId, issueKey });
    if (!auth.ok) {
      return auth;
    }

    const ws = normalizeBitbucketUuid(workspaceUuid);
    const repo = normalizeBitbucketUuid(repositoryUuid);
    const rawSecret = typeof webhookSecret === 'string' ? webhookSecret.trim() : '';

    if (!ws || !repo) {
      return errorResult('SCHEMA_VALIDATION_ERROR', 'workspaceUuid and repositoryUuid are required.');
    }
    if (rawSecret.length < MIN_WEBHOOK_SECRET_LENGTH) {
      return errorResult(
        'SCHEMA_VALIDATION_ERROR',
        `New webhook HMAC secret must be at least ${MIN_WEBHOOK_SECRET_LENGTH} characters (e.g., openssl rand -hex 32).`
      );
    }

    const existing = await kvsStore.getBitbucketRepos();
    const match = existing.find(
      (entry) =>
        normalizeBitbucketUuid(entry.workspaceUuid) === ws &&
        normalizeBitbucketUuid(entry.repositoryUuid) === repo &&
        entry.status === 'connected'
    );
    if (!match) {
      return errorResult('NOT_FOUND', 'Connected Bitbucket repository not found.');
    }

    try {
      await kvsStore.setBitbucketRepoSecret(ws, repo, rawSecret);
    } catch {
      return errorResult(
        'STORAGE_WRITE_ERROR',
        'Failed to rotate encrypted webhook secret in Forge KVS Secret Store.'
      );
    }

    const nowIso = new Date().toISOString();
    const updated = existing.map((entry) =>
      normalizeBitbucketUuid(entry.workspaceUuid) === ws &&
      normalizeBitbucketUuid(entry.repositoryUuid) === repo
        ? { ...entry, secretConfigured: true, secretUpdatedAt: nowIso }
        : entry
    );
    await kvsStore.setBitbucketRepos(updated);

    return {
      ok: true,
      secretConfigured: true,
      secretUpdatedAt: nowIso,
      repos: updated.map(sanitizeRepoForResponse).filter(Boolean),
    };
  }

  async function disconnectRepo({ workspaceUuid, repositoryUuid, accountId, issueKey = '' }) {
    const auth = await requireJiraAdmin({ accountId, issueKey });
    if (!auth.ok) {
      return auth;
    }

    const ws = normalizeBitbucketUuid(workspaceUuid);
    const repo = normalizeBitbucketUuid(repositoryUuid);
    if (!ws || !repo) {
      return errorResult('SCHEMA_VALIDATION_ERROR', 'workspaceUuid and repositoryUuid are required.');
    }

    // Delete encrypted webhook secret from Forge KVS Secret Store on disconnect.
    if (typeof kvsStore.deleteBitbucketRepoSecret === 'function') {
      await kvsStore.deleteBitbucketRepoSecret(ws, repo);
    }

    const existing = await kvsStore.getBitbucketRepos();
    const updated = existing.map((entry) =>
      normalizeBitbucketUuid(entry.workspaceUuid) === ws &&
      normalizeBitbucketUuid(entry.repositoryUuid) === repo
        ? { ...entry, status: 'disconnected', secretConfigured: false, secretUpdatedAt: null }
        : entry
    );
    await kvsStore.setBitbucketRepos(updated);

    return {
      ok: true,
      repos: updated.map(sanitizeRepoForResponse).filter(Boolean),
    };
  }

  async function writeActivity(issueKey, patch) {
    const record = {
      issueKey,
      ...patch,
      updatedAt: new Date().toISOString(),
    };
    await kvsStore.setBitbucketActivity(issueKey, record);
    return record;
  }

  /**
   * Processes a Bitbucket `avi:bitbucket:push:repository` event through the 12-step pipeline.
   * @param {any} event
   * @param {any} [_context]
   */
  async function processBitbucketPushEvent(event, _context = {}) {
    // 1. Validate event type, repo UUIDs, branch, commit shape.
    const parsed = normalizeBitbucketPushEvent(event);
    if (!parsed.ok) {
      return { ok: false, status: 'ignored', reason: parsed.error.message, code: parsed.error.code };
    }

    const { push, eventKey, diffSpecInfo } = parsed;

    // 2. Validate explicit repository allowlist (never authorize by slug alone).
    const connectedRepos = await kvsStore.getBitbucketRepos();
    const matchedRepo = matchConnectedRepository(connectedRepos, {
      workspaceUuid: push.workspaceUuid,
      repositoryUuid: push.repositoryUuid,
    });
    if (!matchedRepo) {
      return {
        ok: false,
        status: 'unconnected_repository',
        eventKey,
        reason: `Repository ${push.repositoryUuid} in workspace ${push.workspaceUuid} is not explicitly connected to SpecGate.`,
      };
    }

    // 3. Duplicate event detection (independent of audit runId / audit-latest).
    const seenEvent = await kvsStore.getBitbucketEvent(push.repositoryUuid, eventKey);
    if (seenEvent) {
      return {
        ok: true,
        status: 'duplicate_ignored',
        eventKey,
        issueKey: seenEvent.issueKey ?? null,
        reason: 'Duplicate push event already processed.',
      };
    }

    // 4. Deterministic Jira issue resolution (never stage mixed pushes arbitrarily).
    const resolution = resolvePushIssueKey({
      branch: push.branch,
      commitMessages: push.commitMessages,
    });
    if (resolution.status !== 'matched' || !resolution.issueKey) {
      await Promise.all([
        kvsStore.setBitbucketUnmatched(push.repositoryUuid, eventKey, {
          eventKey,
          repositoryUuid: push.repositoryUuid,
          branch: push.branch,
          status: resolution.status,
          candidateKeys: resolution.candidateKeys,
          reason: resolution.reason,
          pushTimestamp: push.pushTimestamp,
          recordedAt: new Date().toISOString(),
        }),
        kvsStore.setBitbucketEvent(push.repositoryUuid, eventKey, {
          status: resolution.status,
          issueKey: null,
          timestamp: push.pushTimestamp,
          recordedAt: new Date().toISOString(),
        }),
      ]);
      return {
        ok: false,
        status: resolution.status === 'ambiguous' ? 'ambiguous_issue' : 'unmatched_issue',
        eventKey,
        candidateKeys: resolution.candidateKeys,
        reason: resolution.reason,
      };
    }

    const issueKey = resolution.issueKey;
    const provenance = buildBitbucketProvenance(push, matchedRepo, diffSpecInfo.spec);

    // 5. Verify target Jira issue actually exists.
    const issueCheck = await jiraClient.fetchJiraIssue(issueKey, { allowAppFallback: true });
    if (!issueCheck.ok) {
      await kvsStore.setBitbucketEvent(push.repositoryUuid, eventKey, {
        status: 'missing_jira_issue',
        issueKey,
        timestamp: push.pushTimestamp,
        recordedAt: new Date().toISOString(),
      });
      return {
        ok: false,
        status: 'missing_jira_issue',
        eventKey,
        issueKey,
        reason: issueCheck.message || `Jira issue ${issueKey} could not be verified.`,
      };
    }

    // 6. Delayed/out-of-order push protection (do not overwrite newer staged commits).
    const currentStagedDiff = await kvsStore.getStagedDiff(issueKey);
    if (isPushEventOlderThanStaged(push, currentStagedDiff)) {
      await Promise.all([
        writeActivity(issueKey, {
          status: 'older_push_ignored',
          provenance,
          message: `Ignored older push ${push.afterSha?.slice(0, 7) || ''} (${push.pushTimestamp}); newer commit ${currentStagedDiff.bitbucketProvenance?.afterSha?.slice(0, 7) || ''} remains staged.`,
        }),
        kvsStore.setBitbucketEvent(push.repositoryUuid, eventKey, {
          status: 'older_push_ignored',
          issueKey,
          timestamp: push.pushTimestamp,
          recordedAt: new Date().toISOString(),
        }),
      ]);
      return {
        ok: true,
        status: 'older_push_ignored',
        eventKey,
        issueKey,
      };
    }

    // 7. Special push cases with no diffable range (branch deletion, created w/o baseline).
    if (!diffSpecInfo.spec) {
      const activityStatus = push.closed ? 'push_detected' : 'diff_unavailable';
      await Promise.all([
        writeActivity(issueKey, {
          status: activityStatus,
          provenance,
          message: diffSpecInfo.reason || 'No diff range available for this push event.',
        }),
        kvsStore.setBitbucketEvent(push.repositoryUuid, eventKey, {
          status: diffSpecInfo.mode,
          issueKey,
          timestamp: push.pushTimestamp,
          recordedAt: new Date().toISOString(),
        }),
      ]);
      return {
        ok: true,
        status: diffSpecInfo.mode,
        eventKey,
        issueKey,
        reason: diffSpecInfo.reason,
      };
    }

    // 8. Fetch raw Git diff from Bitbucket REST v2.
    await writeActivity(issueKey, {
      status: 'fetching_diff',
      provenance,
      message: `Fetching diff (${diffSpecInfo.spec}) from Bitbucket...`,
    });

    const diffRes = await bitbucketClient.fetchBitbucketDiff({
      workspaceUuid: push.workspaceUuid,
      repositoryUuid: push.repositoryUuid,
      spec: diffSpecInfo.spec,
      queryParams: diffSpecInfo.queryParams,
    });

    if (!diffRes.ok) {
      const isPermMissing = Boolean(diffRes.permissionMissing);
      if (isPermMissing) {
        const updatedRepos = connectedRepos.map((entry) =>
          normalizeBitbucketUuid(entry.workspaceUuid) === push.workspaceUuid &&
          normalizeBitbucketUuid(entry.repositoryUuid) === push.repositoryUuid
            ? { ...entry, status: 'permission_missing' }
            : entry
        );
        await kvsStore.setBitbucketRepos(updatedRepos);
      }

      await Promise.all([
        writeActivity(issueKey, {
          status: isPermMissing ? 'permission_missing' : 'diff_unavailable',
          provenance,
          message: diffRes.message || 'Unable to retrieve diff from Bitbucket.',
        }),
        kvsStore.setBitbucketEvent(push.repositoryUuid, eventKey, {
          status: isPermMissing ? 'permission_missing' : 'diff_unavailable',
          issueKey,
          timestamp: push.pushTimestamp,
          recordedAt: new Date().toISOString(),
        }),
      ]);
      return {
        ok: false,
        status: isPermMissing ? 'permission_missing' : 'diff_unavailable',
        eventKey,
        issueKey,
        reason: diffRes.message,
      };
    }

    if (typeof diffRes.diffText !== 'string' || !diffRes.diffText.trim()) {
      await Promise.all([
        writeActivity(issueKey, {
          status: 'diff_unavailable',
          provenance,
          message: 'Bitbucket returned an empty diff for this push.',
        }),
        kvsStore.setBitbucketEvent(push.repositoryUuid, eventKey, {
          status: 'empty_diff',
          issueKey,
          timestamp: push.pushTimestamp,
          recordedAt: new Date().toISOString(),
        }),
      ]);
      return {
        ok: false,
        status: 'empty_diff',
        eventKey,
        issueKey,
        reason: 'Bitbucket returned an empty diff for this push.',
      };
    }

    // 9. Sanitize & stage through the unified pipeline (source: 'bitbucket_push').
    await writeActivity(issueKey, {
      status: 'sanitizing_diff',
      provenance,
      message: 'Sanitizing diff and applying KVS storage caps...',
    });

    const staged = stageUnifiedDiff({
      issueKey,
      diffText: diffRes.diffText,
      source: 'bitbucket_push',
      stagedBy: push.actor || 'bitbucket-trigger',
      stagedAt: push.pushTimestamp,
      bitbucketProvenance: provenance,
    });

    if (!staged.ok) {
      await Promise.all([
        writeActivity(issueKey, {
          status: 'diff_unavailable',
          provenance,
          message: staged.error?.message || 'Diff could not be parsed as a unified git diff.',
        }),
        kvsStore.setBitbucketEvent(push.repositoryUuid, eventKey, {
          status: 'invalid_diff',
          issueKey,
          timestamp: push.pushTimestamp,
          recordedAt: new Date().toISOString(),
        }),
      ]);
      return {
        ok: false,
        status: 'invalid_diff',
        eventKey,
        issueKey,
        reason: staged.error?.message,
      };
    }

    // Handle lockfile-only / binary-only diffs without replacing prior code with an empty diffText.
    if (staged.stagedDiff.files.length === 0) {
      await Promise.all([
        writeActivity(issueKey, {
          status: 'diff_unavailable',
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
        kvsStore.setBitbucketEvent(push.repositoryUuid, eventKey, {
          status: 'lockfile_only_diff',
          issueKey,
          timestamp: push.pushTimestamp,
          recordedAt: new Date().toISOString(),
        }),
      ]);
      return {
        ok: true,
        status: 'lockfile_only_diff',
        eventKey,
        issueKey,
      };
    }

    // 10. Persist StagedDiff, activity state, and idempotency key with explicit partial failure handling.
    const addedLines = staged.stagedDiff.files.reduce((sum, f) => sum + (f.addedLineCount || 0), 0);
    const removedLines = staged.stagedDiff.files.reduce((sum, f) => sum + (f.removedLineCount || 0), 0);
    const finalStatus = staged.stagedDiff.truncated ? 'files_omitted' : 'ready_for_audit';

    try {
      await kvsStore.setStagedDiff(issueKey, staged.stagedDiff);
    } catch (err) {
      await writeActivity(issueKey, {
        status: 'diff_unavailable',
        provenance,
        message: `Failed to persist staged diff in KVS: ${err?.message ?? String(err)}`,
      });
      return {
        ok: false,
        status: 'storage_write_error',
        eventKey,
        issueKey,
        reason: err?.message ?? String(err),
      };
    }

    const activityState = await writeActivity(issueKey, {
      status: finalStatus,
      provenance,
      message: staged.stagedDiff.truncated
        ? `Diff staged with truncation (${staged.stagedDiff.storedBytes} / ${staged.stagedDiff.originalBytes} B); some files were omitted.`
        : `Diff staged (${staged.stagedDiff.files.length} file(s), +${addedLines}/-${removedLines}) and ready for audit.`,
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

    await kvsStore.setBitbucketEvent(push.repositoryUuid, eventKey, {
      status: finalStatus,
      issueKey,
      timestamp: push.pushTimestamp,
      recordedAt: new Date().toISOString(),
    });

    return {
      ok: true,
      status: finalStatus,
      eventKey,
      issueKey,
      stagedDiff: staged.stagedDiff,
      activityState,
    };
  }

  return {
    listConnectedRepos,
    connectRepo,
    rotateRepoSecret,
    disconnectRepo,
    processBitbucketPushEvent,
  };
}

const defaultService = createBitbucketPushService();

export const listConnectedRepos = defaultService.listConnectedRepos;
export const connectRepo = defaultService.connectRepo;
export const rotateRepoSecret = defaultService.rotateRepoSecret;
export const disconnectRepo = defaultService.disconnectRepo;
export const processBitbucketPushEvent = defaultService.processBitbucketPushEvent;
