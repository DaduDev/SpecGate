/**
 * Confluence REST v2 & CQL Search Client (Task 3.3).
 * Handles P0 explicit storage-format page fetch, P1 CQL fallback search, and
 * P0 graceful Jira-only degradation on HTTP 401/403/404 or unconnected instances.
 */

import api, { route } from '@forge/api';

import { executeForgeRequest } from './jiraClient.js';

const CONFLUENCE_BLOCKED_STATUSES = new Set([401, 403, 404]);

function isConfluenceUnavailableResult(res) {
  if (!res || res.ok) {
    return false;
  }
  return res.status === null || CONFLUENCE_BLOCKED_STATUSES.has(res.status);
}

async function requestConfluenceWithFallback(label, buildRoute, { allowAppFallback = true } = {}) {
  const userRes = await executeForgeRequest(
    `${label}:asUser`,
    () => api.asUser().requestConfluence(buildRoute())
  );
  if (userRes.ok || !allowAppFallback) {
    return userRes;
  }
  // If user-scoped MCP/consent fails, try app-scoped read before declaring unavailable.
  const appRes = await executeForgeRequest(
    `${label}:asApp`,
    () => api.asApp().requestConfluence(buildRoute())
  );
  return appRes.ok ? appRes : userRes;
}

/**
 * Fetches a single Confluence page in Storage Format (`body-format=storage`) via REST v2.
 * @param {string} pageId
 * @param {{ allowAppFallback?: boolean }} [options]
 */
export async function fetchConfluencePageStorage(pageId, options = {}) {
  const id = String(pageId || '').trim();
  if (!id) {
    return {
      ok: false,
      confluenceAvailable: true,
      status: 400,
      message: 'Confluence pageId is required.',
    };
  }

  const res = await requestConfluenceWithFallback(
    `confluence-page-v2(${id})`,
    () => route`/wiki/api/v2/pages/${id}?body-format=storage`,
    options
  );

  if (!res.ok) {
    return {
      ok: false,
      confluenceAvailable: !isConfluenceUnavailableResult(res),
      status: res.status ?? null,
      errorCode: res.errorCode ?? null,
      message: res.message || 'Failed to fetch Confluence page.',
    };
  }

  return {
    ok: true,
    confluenceAvailable: true,
    page: res.data,
  };
}

/**
 * Builds a clean CQL search string from issueKey and summary keywords.
 * @param {string} issueKey
 * @param {string} [summary]
 * @returns {string}
 */
export function buildConfluenceCql(issueKey, summary = '') {
  const cleanKey = String(issueKey || '').replace(/[^A-Za-z0-9_-]/g, '');
  const stopWords = new Set(['implement', 'update', 'create', 'issue', 'with', 'from', 'that', 'this', 'into']);
  const keywords = String(summary || '')
    .replace(/[^A-Za-z0-9\s-]/g, ' ')
    .split(/\s+/)
    .map((w) => w.trim())
    .filter((w) => w.length >= 4 && !stopWords.has(w.toLowerCase()))
    .slice(0, 3);

  const terms = [];
  if (cleanKey) {
    terms.push(`text ~ "${cleanKey}"`);
  }
  if (keywords.length > 0) {
    terms.push(`text ~ "${keywords.join(' ')}"`);
  }

  if (terms.length === 0) {
    return 'type=page';
  }
  return `type=page AND (${terms.join(' OR ')})`;
}

/**
 * Executes Confluence CQL fallback search (top 3 pages, excluding already-fetched IDs).
 * Returns { ok, confluenceAvailable, pageIds, reason? }.
 * @param {{ issueKey: string, summary?: string, excludePageIds?: Set<string> | string[], limit?: number, allowAppFallback?: boolean }} params
 */
export async function searchConfluencePagesFallback({
  issueKey,
  summary = '',
  excludePageIds = [],
  limit = 3,
  allowAppFallback = true,
}) {
  const excluded = excludePageIds instanceof Set ? excludePageIds : new Set(excludePageIds.map(String));
  const cql = buildConfluenceCql(issueKey, summary);

  const res = await requestConfluenceWithFallback(
    `confluence-cql(${issueKey})`,
    () => route`/wiki/rest/api/search?cql=${cql}&limit=${limit + excluded.size}`,
    { allowAppFallback }
  );

  if (!res.ok) {
    return {
      ok: false,
      confluenceAvailable: !isConfluenceUnavailableResult(res),
      status: res.status ?? null,
      errorCode: res.errorCode ?? null,
      message: res.message || 'Confluence CQL search failed.',
      pageIds: [],
    };
  }

  const results = Array.isArray(res.data?.results) ? res.data.results : [];
  const pageIds = [];
  for (const entry of results) {
    const rawId = entry?.content?.id ?? entry?.id ?? null;
    if (rawId === null || rawId === undefined) {
      continue;
    }
    const id = String(rawId);
    if (!excluded.has(id) && !pageIds.includes(id)) {
      pageIds.push(id);
    }
    if (pageIds.length >= limit) {
      break;
    }
  }

  return {
    ok: true,
    confluenceAvailable: true,
    cql,
    pageIds,
  };
}
