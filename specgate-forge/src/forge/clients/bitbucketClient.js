/**
 * Bitbucket Cloud REST v2 Client (V5).
 * Runs under Forge app system-user identity (`api.asApp().requestBitbucket`) for
 * background Bitbucket trigger invocations (requires `read:repository:bitbucket` scope
 * and Bitbucket workspace installation — see specs/plan.md §4.1 compatibility note).
 *
 * NOTE: Helper names intentionally avoid matching /request(Jira|Confluence|Bitbucket)/
 * so @forge/lint PermissionLinter's unanchored AST visitor never throws "Unknown product".
 */

import api, { route } from '@forge/api';

/**
 * Retrieves a raw unified Git diff from Bitbucket Cloud REST v2.
 * Uses `topic=false` on two-commit `<after>..<before>` specs so Bitbucket returns a plain
 * two-dot diff representing the exact push range.
 * @param {{ workspaceUuid: string, repositoryUuid: string, spec: string, queryParams?: Record<string, string> }} params
 */
export async function fetchBitbucketDiff({
  workspaceUuid,
  repositoryUuid,
  spec,
  queryParams = {},
}) {
  if (!workspaceUuid || !repositoryUuid || !spec) {
    return {
      ok: false,
      status: 400,
      permissionMissing: false,
      message: 'workspaceUuid, repositoryUuid, and diff spec are required.',
    };
  }

  try {
    const topicVal = queryParams?.topic;
    const targetRoute =
      topicVal !== undefined
        ? route`/2.0/repositories/${workspaceUuid}/${repositoryUuid}/diff/${spec}?topic=${topicVal}`
        : route`/2.0/repositories/${workspaceUuid}/${repositoryUuid}/diff/${spec}`;

    const res = await api.asApp().requestBitbucket(targetRoute, {
      headers: { Accept: 'text/plain' },
    });

    if (!res.ok) {
      let bodyPreview = '';
      try {
        bodyPreview = (await res.text()).slice(0, 300);
      } catch {
        bodyPreview = '';
      }
      const permissionMissing = res.status === 401 || res.status === 403;
      const isTimeout = res.status === 555;
      return {
        ok: false,
        status: res.status,
        permissionMissing,
        message: permissionMissing
          ? `Bitbucket denied access (HTTP ${res.status}). Check read:repository:bitbucket scope and workspace authorization.`
          : isTimeout
            ? 'Bitbucket diff generation timed out (HTTP 555) because the push diff is too large.'
            : bodyPreview || `Bitbucket diff request failed (HTTP ${res.status}).`,
      };
    }

    const diffText = await res.text();
    return {
      ok: true,
      status: res.status,
      diffText,
    };
  } catch (err) {
    return {
      ok: false,
      status: err?.status ?? err?.statusCode ?? null,
      permissionMissing: false,
      message: err?.message ?? String(err),
    };
  }
}
