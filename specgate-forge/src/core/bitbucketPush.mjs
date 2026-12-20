/**
 * Pure Bitbucket Push Event Normalization, Repository Allowlist Verification,
 * Deterministic Jira Issue-Key Resolution & Diff-Spec Builder (Spec §3.7, AC29-AC34).
 * Zero @forge/* imports and zero Node.js built-ins.
 */

import { JIRA_ISSUE_KEY_REGEX, normalizeIssueKey } from './kvsGuard.mjs';

export const BITBUCKET_PUSH_EVENT_TYPE = 'avi:bitbucket:push:repository';

// Match Jira-style issue keys surrounded by non-alphanumeric boundaries (avoiding e.g. UTF-8 / SHA-256).
const ISSUE_KEY_EXTRACT_REGEX = /(?:^|[^A-Za-z0-9_])([A-Za-z][A-Za-z0-9_]{1,15}-\d{1,7})(?=$|[^A-Za-z0-9_])/g;
const NON_JIRA_PREFIXES = new Set(['SHA', 'UTF', 'RFC', 'CVE', 'ISO', 'HTTP', 'TLS', 'NODE', 'ES', 'PR', 'MR', 'BB']);
const COMMIT_SHA_REGEX = /^[0-9a-f]{7,40}$/i;

/**
 * Normalizes a Bitbucket UUID (keeps canonical lowercase braced format if provided).
 * @param {unknown} raw
 * @returns {string}
 */
export function normalizeBitbucketUuid(raw) {
  if (typeof raw !== 'string') {
    return '';
  }
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed) {
    return '';
  }
  if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
    return trimmed;
  }
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(trimmed)) {
    return `{${trimmed}}`;
  }
  return trimmed;
}

/**
 * Validates and normalizes an explicit Bitbucket repository connection record.
 * @param {any} input
 * @param {{ connectedBy?: string | null, connectedAt?: string }} [meta]
 */
export function normalizeRepoConnection(input, meta = {}) {
  const workspaceUuid = normalizeBitbucketUuid(input?.workspaceUuid);
  const repositoryUuid = normalizeBitbucketUuid(input?.repositoryUuid);
  const workspaceSlug = typeof input?.workspaceSlug === 'string' && input.workspaceSlug.trim()
    ? input.workspaceSlug.trim()
    : null;
  const repositorySlug = typeof input?.repositorySlug === 'string' ? input.repositorySlug.trim() : '';
  const displayName =
    typeof input?.displayName === 'string' && input.displayName.trim()
      ? input.displayName.trim()
      : repositorySlug || repositoryUuid;

  const details = [];
  if (!workspaceUuid) {
    details.push({ path: 'workspaceUuid', message: 'workspaceUuid is required.' });
  }
  if (!repositoryUuid) {
    details.push({ path: 'repositoryUuid', message: 'repositoryUuid is required.' });
  }
  if (!repositorySlug) {
    details.push({ path: 'repositorySlug', message: 'repositorySlug is required.' });
  }

  if (details.length > 0) {
    return {
      ok: false,
      error: {
        code: 'SCHEMA_VALIDATION_ERROR',
        message: 'Bitbucket repository connection requires workspaceUuid, repositoryUuid, and repositorySlug.',
        details,
      },
    };
  }

  const rawUrl = typeof input?.url === 'string' ? input.url.trim() : '';
  const url =
    /^https:\/\/bitbucket\.org\//i.test(rawUrl)
      ? rawUrl
      : workspaceSlug && repositorySlug
        ? `https://bitbucket.org/${encodeURIComponent(workspaceSlug)}/${encodeURIComponent(repositorySlug)}`
        : null;

  const status =
    input?.status === 'disconnected' || input?.status === 'permission_missing'
      ? input.status
      : 'connected';

  return {
    ok: true,
    connection: {
      workspaceUuid,
      workspaceSlug,
      repositoryUuid,
      repositorySlug,
      displayName,
      url,
      status,
      connectedAt: meta.connectedAt || input?.connectedAt || new Date().toISOString(),
      connectedBy: meta.connectedBy ?? input?.connectedBy ?? null,
      // Explicitly never store secret values inside repository records.
      secretConfigured: Boolean(meta.secretConfigured ?? input?.secretConfigured ?? false),
      secretUpdatedAt: meta.secretUpdatedAt ?? input?.secretUpdatedAt ?? null,
    },
  };
}

/**
 * Checks whether an incoming Bitbucket event matches an explicitly connected repository.
 * Authorization matches strictly on normalized workspaceUuid + repositoryUuid (never slug alone).
 * @param {Array<any>} connectedRepos
 * @param {{ workspaceUuid?: string, repositoryUuid?: string }} eventRepo
 */
export function matchConnectedRepository(connectedRepos, eventRepo) {
  const ws = normalizeBitbucketUuid(eventRepo?.workspaceUuid);
  const repo = normalizeBitbucketUuid(eventRepo?.repositoryUuid);
  if (!ws || !repo || !Array.isArray(connectedRepos)) {
    return null;
  }
  return (
    connectedRepos.find(
      (entry) =>
        entry &&
        entry.status === 'connected' &&
        normalizeBitbucketUuid(entry.workspaceUuid) === ws &&
        normalizeBitbucketUuid(entry.repositoryUuid) === repo
    ) || null
  );
}

/**
 * Deterministically extracts unique normalized Jira issue keys from arbitrary text.
 * @param {unknown} text
 * @returns {string[]}
 */
export function extractJiraKeysFromText(text) {
  if (typeof text !== 'string' || !text.trim()) {
    return [];
  }
  const found = [];
  const seen = new Set();
  ISSUE_KEY_EXTRACT_REGEX.lastIndex = 0;

  let match;
  while ((match = ISSUE_KEY_EXTRACT_REGEX.exec(text)) !== null) {
    const candidate = normalizeIssueKey(match[1]);
    const prefix = candidate.split('-')[0];
    if (!candidate || !JIRA_ISSUE_KEY_REGEX.test(candidate) || NON_JIRA_PREFIXES.has(prefix)) {
      continue;
    }
    if (!seen.has(candidate)) {
      seen.add(candidate);
      found.push(candidate);
    }
  }
  return found;
}

/**
 * Resolves a push event to a single unambiguous Jira issue key (Spec §3.7 AC30).
 * Rules:
 * - Prefer an unambiguous single Jira key in the branch name.
 * - If branch has multiple distinct keys -> ambiguous (never pick one arbitrarily).
 * - If branch has 1 key, check commits: if commits reference a DIFFERENT key not matching
 *   the branch key, flag as ambiguous so mixed pushes are never silently staged into one issue.
 * - If branch has 0 keys, inspect commits: 1 unique key -> matched; >1 -> ambiguous; 0 -> unmatched.
 * @param {{ branch?: string, commitMessages?: string[] }} input
 */
export function resolvePushIssueKey({ branch = '', commitMessages = [] }) {
  const branchKeys = extractJiraKeysFromText(branch);
  const commitKeys = [];
  const seenCommitKeys = new Set();
  for (const msg of Array.isArray(commitMessages) ? commitMessages : []) {
    for (const key of extractJiraKeysFromText(msg)) {
      if (!seenCommitKeys.has(key)) {
        seenCommitKeys.add(key);
        commitKeys.push(key);
      }
    }
  }

  const allKeys = Array.from(new Set([...branchKeys, ...commitKeys]));

  if (branchKeys.length > 1) {
    return {
      status: 'ambiguous',
      issueKey: null,
      matchedBy: 'branch',
      candidateKeys: allKeys,
      reason: `Branch "${branch}" contains multiple distinct Jira issue keys: [${branchKeys.join(', ')}].`,
    };
  }

  if (branchKeys.length === 1) {
    const branchKey = branchKeys[0];
    const conflictingCommitKeys = commitKeys.filter((k) => k !== branchKey);
    if (conflictingCommitKeys.length > 0) {
      return {
        status: 'ambiguous',
        issueKey: null,
        matchedBy: 'branch_vs_commits',
        candidateKeys: allKeys,
        reason: `Branch references ${branchKey} but commit messages also reference [${conflictingCommitKeys.join(', ')}]. Mixed push will not be staged against one ticket automatically.`,
      };
    }
    return {
      status: 'matched',
      issueKey: branchKey,
      matchedBy: 'branch',
      candidateKeys: [branchKey],
      reason: null,
    };
  }

  if (commitKeys.length === 1) {
    return {
      status: 'matched',
      issueKey: commitKeys[0],
      matchedBy: 'commit_message',
      candidateKeys: [commitKeys[0]],
      reason: null,
    };
  }

  if (commitKeys.length > 1) {
    return {
      status: 'ambiguous',
      issueKey: null,
      matchedBy: 'commit_message',
      candidateKeys: allKeys,
      reason: `Push commits reference multiple distinct Jira issue keys: [${commitKeys.join(', ')}]. Use one Jira issue per feature branch or stage per-issue diffs manually.`,
    };
  }

  return {
    status: 'unmatched',
    issueKey: null,
    matchedBy: null,
    candidateKeys: [],
    reason: `No Jira issue key found in branch "${branch}" or commit messages.`,
  };
}

/**
 * Builds the Bitbucket Cloud REST v2 diff spec for GET /2.0/repositories/{ws}/{repo}/diff/{spec}.
 * CRITICAL REST v2 ORDER (verified from official Bitbucket OpenAPI spec):
 * - Single commit: `<afterSha>` (diffed against its first parent).
 * - Two commits: `<afterSha>..<beforeSha>` with `?topic=false` (OPPOSITE of `git diff`).
 * - Branch deletion (`closed: true`) or missing `afterSha`: returns null (no diff).
 * - Branch creation (`created: true`) without `beforeSha`:
 *   - If exactly 1 commit is present, compares `<afterSha>` against its first parent.
 *   - Otherwise returns null (never fabricates a baseline).
 * @param {{ beforeSha?: string | null, afterSha?: string | null, created?: boolean, closed?: boolean, forced?: boolean, commitCount?: number, truncatedCommits?: boolean }} push
 */
export function buildBitbucketDiffSpec(push) {
  const beforeSha = typeof push?.beforeSha === 'string' && COMMIT_SHA_REGEX.test(push.beforeSha.trim())
    ? push.beforeSha.trim()
    : null;
  const afterSha = typeof push?.afterSha === 'string' && COMMIT_SHA_REGEX.test(push.afterSha.trim())
    ? push.afterSha.trim()
    : null;
  const closed = Boolean(push?.closed);
  const created = Boolean(push?.created);
  const commitCount = Number(push?.commitCount ?? 0);
  const truncatedCommits = Boolean(push?.truncatedCommits);

  if (closed || !afterSha) {
    return {
      spec: null,
      queryParams: {},
      mode: closed ? 'branch_deleted' : 'missing_after_sha',
      reason: closed ? 'Branch was deleted; no diff to retrieve.' : 'Push event is missing an after commit SHA.',
    };
  }

  if (beforeSha && !created) {
    if (beforeSha === afterSha) {
      return {
        spec: null,
        queryParams: {},
        mode: 'no_change',
        reason: 'Before and after commit SHAs are identical.',
      };
    }
    return {
      spec: `${afterSha}..${beforeSha}`,
      queryParams: { topic: 'false' },
      mode: push?.forced ? 'forced_range' : 'range',
      reason: null,
    };
  }

  // No beforeSha (e.g., new branch): only compare single commit against its first parent; never fabricate baseline.
  if (commitCount === 1 && !truncatedCommits) {
    return {
      spec: afterSha,
      queryParams: {},
      mode: 'single_commit_first_parent',
      reason: null,
    };
  }

  return {
    spec: null,
    queryParams: {},
    mode: created ? 'branch_created_no_baseline' : 'missing_baseline',
    reason: created
      ? 'Branch was created without a baseline SHA and contains multiple/truncated commits; SpecGate will not fabricate a baseline.'
      : 'Push event is missing a before SHA and does not represent a single unambiguous commit.',
  };
}

/**
 * Generates a deterministic idempotency key for a Bitbucket push event (independent of audit runId).
 * @param {{ repositoryUuid: string, branch: string, beforeSha?: string | null, afterSha?: string | null, pushTimestamp?: string, created?: boolean, closed?: boolean, forced?: boolean }} normalized
 * @returns {string}
 */
export function buildPushEventIdempotencyKey(normalized) {
  const repo = normalizeBitbucketUuid(normalized?.repositoryUuid).replace(/[{}]/g, '').slice(0, 24);
  const branch = String(normalized?.branch || 'nob').replace(/[^a-zA-Z0-9._-]+/g, '_').slice(0, 40);
  const before = (normalized?.beforeSha || 'none').slice(0, 12);
  const after = (normalized?.afterSha || 'none').slice(0, 12);
  const flags = `${normalized?.created ? 'c' : ''}${normalized?.closed ? 'd' : ''}${normalized?.forced ? 'f' : ''}` || 'u';
  const ts = String(normalized?.pushTimestamp || 'no-ts').replace(/[^0-9TZ]/g, '').slice(0, 20);
  return `${repo}-${branch}-${before}-${after}-${flags}-${ts}`;
}

/**
 * Determines whether an incoming push event is strictly older than the currently staged Bitbucket push
 * for the same repository and branch (protecting newer staged commits from delayed deliveries).
 * @param {{ pushTimestamp?: string, repositoryUuid?: string, branch?: string }} incoming
 * @param {{ bitbucketProvenance?: { pushTimestamp?: string, repositoryUuid?: string, branch?: string, afterSha?: string } } | null} currentStagedDiff
 * @returns {boolean}
 */
export function isPushEventOlderThanStaged(incoming, currentStagedDiff) {
  const currentProv = currentStagedDiff?.bitbucketProvenance;
  if (!currentProv || !currentProv.pushTimestamp || !incoming?.pushTimestamp) {
    return false;
  }
  const sameRepo =
    normalizeBitbucketUuid(currentProv.repositoryUuid) ===
    normalizeBitbucketUuid(incoming.repositoryUuid);
  const sameBranch = String(currentProv.branch || '') === String(incoming.branch || '');
  if (!sameRepo || !sameBranch) {
    return false;
  }
  const incomingMs = Date.parse(incoming.pushTimestamp);
  const currentMs = Date.parse(currentProv.pushTimestamp);
  if (!Number.isFinite(incomingMs) || !Number.isFinite(currentMs)) {
    return false;
  }
  return incomingMs < currentMs;
}

/**
 * Validates and normalizes an incoming Bitbucket `avi:bitbucket:push:repository` event payload.
 * Rejects invalid event types, missing workspace/repo UUIDs, tag pushes, and missing branch refs.
 * @param {any} event
 */
export function normalizeBitbucketPushEvent(event) {
  if (!event || typeof event !== 'object') {
    return {
      ok: false,
      error: { code: 'INVALID_EVENT', message: 'Bitbucket event payload must be an object.' },
    };
  }
  if (event.eventType !== BITBUCKET_PUSH_EVENT_TYPE) {
    return {
      ok: false,
      error: {
        code: 'UNSUPPORTED_EVENT_TYPE',
        message: `Expected "${BITBUCKET_PUSH_EVENT_TYPE}", received "${String(event.eventType || 'none')}".`,
      },
    };
  }

  const workspaceUuid = normalizeBitbucketUuid(event.workspace?.uuid);
  const workspaceSlug = typeof event.workspace?.slug === 'string' && event.workspace.slug.trim()
    ? event.workspace.slug.trim()
    : null;
  const repositoryUuid = normalizeBitbucketUuid(event.repository?.uuid);
  const repositorySlug = typeof event.repository?.slug === 'string' ? event.repository.slug.trim() : '';
  const push = event.push;

  if (!workspaceUuid || !repositoryUuid) {
    return {
      ok: false,
      error: {
        code: 'MISSING_REPOSITORY_IDENTITY',
        message: 'Bitbucket push event is missing workspace.uuid or repository.uuid.',
      },
    };
  }
  if (!push || typeof push !== 'object') {
    return {
      ok: false,
      error: { code: 'MISSING_PUSH_PAYLOAD', message: 'Bitbucket event is missing push object.' },
    };
  }

  // Distinguish CommitPush from TagPush (official Bitbucket Forge schema: TagPush omits `commits`).
  const isTagPush = !Array.isArray(push.commits);
  if (isTagPush) {
    return {
      ok: false,
      error: {
        code: 'TAG_PUSH_IGNORED',
        message: 'Tag push events are ignored; SpecGate stages branch commit pushes only.',
      },
    };
  }

  const branch = typeof push.ref === 'string' ? push.ref.trim() : '';
  if (!branch) {
    return {
      ok: false,
      error: { code: 'MISSING_BRANCH', message: 'Bitbucket push event is missing push.ref branch name.' },
    };
  }

  const beforeSha = typeof push.before === 'string' && push.before.trim() ? push.before.trim() : null;
  const afterSha = typeof push.after === 'string' && push.after.trim() ? push.after.trim() : null;
  const commits = push.commits
    .filter((c) => c && typeof c === 'object' && typeof c.hash === 'string')
    .map((c) => ({
      hash: c.hash.trim(),
      message: typeof c.message?.value === 'string' ? c.message.value.trim() : '',
      messageTruncated: Boolean(c.message?.truncated),
      date: typeof c.date === 'string' ? c.date : null,
      author:
        c.author?.user?.displayName ||
        c.author?.user?.accountId ||
        c.author?.raw ||
        null,
    }));

  const actor =
    event.actor?.displayName || event.actor?.accountId || event.actor?.uuid || null;
  const pushTimestamp =
    typeof event.timestamp === 'string' && event.timestamp.trim()
      ? event.timestamp.trim()
      : commits[0]?.date || new Date().toISOString();

  const normalized = {
    eventType: event.eventType,
    workspaceUuid,
    workspaceSlug,
    repositoryUuid,
    repositorySlug,
    branch,
    mainbranch: Boolean(push.mainbranch),
    beforeSha,
    afterSha,
    created: Boolean(push.created),
    closed: Boolean(push.closed),
    forced: Boolean(push.forced),
    truncatedCommits: Boolean(push.truncated),
    commits,
    commitHashes: commits.map((c) => c.hash),
    commitMessages: commits.map((c) => c.message).filter(Boolean),
    actor,
    pushTimestamp,
  };

  const diffSpecInfo = buildBitbucketDiffSpec({
    beforeSha: normalized.beforeSha,
    afterSha: normalized.afterSha,
    created: normalized.created,
    closed: normalized.closed,
    forced: normalized.forced,
    commitCount: normalized.commits.length,
    truncatedCommits: normalized.truncatedCommits,
  });

  const eventKey = buildPushEventIdempotencyKey(normalized);

  return {
    ok: true,
    push: normalized,
    eventKey,
    diffSpecInfo,
  };
}

/**
 * Builds the canonical BitbucketPushProvenance persisted on StagedDiff and BitbucketActivityState.
 * @param {any} normalizedPush
 * @param {any} connectedRepo
 * @param {string | null} diffSpec
 */
export function buildBitbucketProvenance(normalizedPush, connectedRepo, diffSpec) {
  const wsSlug = connectedRepo?.workspaceSlug || normalizedPush?.workspaceSlug || null;
  const repoSlug = connectedRepo?.repositorySlug || normalizedPush?.repositorySlug || '';
  const commitUrl =
    wsSlug && repoSlug && normalizedPush?.afterSha
      ? `https://bitbucket.org/${encodeURIComponent(wsSlug)}/${encodeURIComponent(repoSlug)}/commits/${encodeURIComponent(normalizedPush.afterSha)}`
      : connectedRepo?.url || null;

  return {
    workspaceUuid: normalizedPush.workspaceUuid,
    repositoryUuid: normalizedPush.repositoryUuid,
    repositorySlug: repoSlug,
    repositoryDisplayName: connectedRepo?.displayName || repoSlug || normalizedPush.repositoryUuid,
    branch: normalizedPush.branch,
    beforeSha: normalizedPush.beforeSha,
    afterSha: normalizedPush.afterSha,
    commitHashes: normalizedPush.commitHashes,
    commitMessages: normalizedPush.commitMessages,
    actor: normalizedPush.actor,
    pushTimestamp: normalizedPush.pushTimestamp,
    commitUrl,
    forced: normalizedPush.forced,
    created: normalizedPush.created,
    closed: normalizedPush.closed,
    truncatedCommits: normalizedPush.truncatedCommits,
    diffSpec,
  };
}
