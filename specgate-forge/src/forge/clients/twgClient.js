/**
 * Teamwork Graph Discovery Client (Task 3.4 — P2).
 * Single-attempt api.asUser().requestTeamworkGraph probe with automatic fallback
 * to Confluence CQL whenever TWG is unavailable or yields no unlinked Confluence pages.
 */

import api from '@forge/api';

const TWG_JIRA_HIERARCHY_QUERY = `
  query specgate_jiraHierarchy($workItemAri: ID!) {
    jiraWorkItemHierarchy(
      id: $workItemAri
      kinds: [PARENT, CHILD, BLOCKS, BLOCKED_BY, LINKED]
      first: 10
    ) {
      edges {
        node {
          __typename
          ... on JiraWorkItem {
            id
            key
            summary
            webUrl
          }
        }
      }
    }
  }
`;

/**
 * Extracts a numeric Confluence pageId from any URL string if present.
 * @param {unknown} rawUrl
 * @returns {string | null}
 */
function extractPageIdFromUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl) {
    return null;
  }
  const queryMatch = rawUrl.match(/(?:^|[?&])pageId=(\d+)/i);
  const pathMatch = rawUrl.match(/\/pages\/(\d+)(?:[/?#]|$)/i);
  return queryMatch?.[1] || pathMatch?.[1] || null;
}

/**
 * Runs a single-attempt Teamwork Graph query as the authenticated user.
 * Never throws; locks fallback cleanly if unavailable, unconsented, or empty.
 * @param {{ issueId?: string | null, cloudId?: string | null, excludePageIds?: Set<string> | string[] }} params
 */
export async function discoverRelatedViaTeamworkGraph({
  issueId = null,
  cloudId = null,
  excludePageIds = [],
}) {
  if (!issueId) {
    return {
      twgAvailable: false,
      fallbackLocked: true,
      pageIds: [],
      relatedIssueKeys: [],
      reason: 'Missing Jira numeric issue ID for Teamwork Graph ARI.',
    };
  }

  const excluded = excludePageIds instanceof Set ? excludePageIds : new Set(excludePageIds.map(String));
  const workItemAri = cloudId
    ? `ari:cloud:jira:${cloudId}:issue/${issueId}`
    : `ari:cloud:jira::issue/${issueId}`;

  try {
    const res = await api.asUser().requestTeamworkGraph(TWG_JIRA_HIERARCHY_QUERY, {
      workItemAri,
    });
    const rawText = await res.text();
    let parsed = null;
    try {
      parsed = rawText ? JSON.parse(rawText) : null;
    } catch {
      parsed = null;
    }

    const errors = Array.isArray(parsed?.errors) ? parsed.errors : [];
    const ok = res.ok && errors.length === 0 && parsed?.data != null;
    if (!ok) {
      return {
        twgAvailable: false,
        fallbackLocked: true,
        pageIds: [],
        relatedIssueKeys: [],
        reason: errors[0]?.message || `HTTP ${res.status}`,
      };
    }

    const edges = Array.isArray(parsed.data?.jiraWorkItemHierarchy?.edges)
      ? parsed.data.jiraWorkItemHierarchy.edges
      : [];

    const pageIds = [];
    const relatedIssueKeys = [];
    for (const edge of edges) {
      const node = edge?.node;
      if (!node) {
        continue;
      }
      if (typeof node.key === 'string' && !relatedIssueKeys.includes(node.key)) {
        relatedIssueKeys.push(node.key);
      }
      const pageId = extractPageIdFromUrl(node.webUrl);
      if (pageId && !excluded.has(pageId) && !pageIds.includes(pageId)) {
        pageIds.push(pageId);
      }
    }

    return {
      twgAvailable: true,
      fallbackLocked: pageIds.length === 0,
      pageIds,
      relatedIssueKeys,
      reason: null,
    };
  } catch (err) {
    return {
      twgAvailable: false,
      fallbackLocked: true,
      pageIds: [],
      relatedIssueKeys: [],
      reason: err?.message ?? String(err),
    };
  }
}
