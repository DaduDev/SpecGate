/**
 * Jira REST v3 Platform Client (Task 3.2).
 * Reads issue details, remoteLinks, current user (/myself), and posts ADF traceability comments.
 */

import api, { route } from '@forge/api';

import { normalizeIssueKey } from '../../core/kvsGuard.mjs';

/**
 * Executes a Forge product API request and normalizes OK/error responses.
 * @param {string} label
 * @param {() => Promise<Response>} requestFn
 */
export async function executeForgeRequest(label, requestFn) {
  try {
    const res = await requestFn();
    if (!res.ok) {
      let bodyPreview = '';
      let errorCode = null;
      try {
        bodyPreview = (await res.text()).slice(0, 300);
        const parsed = JSON.parse(bodyPreview);
        errorCode = parsed?.code ?? parsed?.errorCode ?? parsed?.errorMessages?.[0] ?? null;
      } catch {
        errorCode = null;
      }
      return {
        ok: false,
        status: res.status,
        statusText: res.statusText || '',
        errorCode,
        message: bodyPreview || `${res.status} ${res.statusText || 'HTTP error'}`.trim(),
        label,
      };
    }

    const data = await res.json();
    return {
      ok: true,
      status: res.status,
      data,
    };
  } catch (err) {
    return {
      ok: false,
      status: err?.status ?? err?.statusCode ?? null,
      statusText: '',
      errorCode: err?.code ?? err?.name ?? 'REQUEST_ERROR',
      message: err?.message ?? String(err),
      label,
    };
  }
}

async function requestJiraWithFallback(label, buildRoute, { allowAppFallback = true } = {}) {
  const userRes = await executeForgeRequest(
    `${label}:asUser`,
    () => api.asUser().requestJira(buildRoute())
  );
  if (userRes.ok || !allowAppFallback) {
    return userRes;
  }
  return executeForgeRequest(
    `${label}:asApp`,
    () => api.asApp().requestJira(buildRoute())
  );
}

/**
 * Fetches Jira issue summary, description (ADF), status, and issuetype.
 * @param {string} rawIssueKey
 * @param {{ allowAppFallback?: boolean }} [options]
 */
export async function fetchJiraIssue(rawIssueKey, options = {}) {
  const issueKey = normalizeIssueKey(rawIssueKey);
  return requestJiraWithFallback(
    `jira-issue(${issueKey})`,
    () => route`/rest/api/3/issue/${issueKey}?fields=summary,description,status,issuetype`,
    options
  );
}

/**
 * Fetches Jira remote links for Confluence explicit-link extraction.
 * @param {string} rawIssueKey
 * @param {{ allowAppFallback?: boolean }} [options]
 */
export async function fetchJiraRemoteLinks(rawIssueKey, options = {}) {
  const issueKey = normalizeIssueKey(rawIssueKey);
  return requestJiraWithFallback(
    `jira-remotelink(${issueKey})`,
    () => route`/rest/api/3/issue/${issueKey}/remotelink`,
    options
  );
}

/**
 * Resolves the authenticated Jira caller's accountId and displayName via /rest/api/3/myself.
 */
export async function fetchCurrentJiraUser() {
  return executeForgeRequest('jira-myself', () =>
    api.asUser().requestJira(route`/rest/api/3/myself`, {
      headers: { Accept: 'application/json' },
    })
  );
}

/**
 * Posts a Jira REST v3 ADF comment onto the target issue strictly as the authenticated user.
 * @param {string} rawIssueKey
 * @param {{ version: 1, type: 'doc', content: Array<any> }} adfBody
 */
export async function postJiraIssueComment(rawIssueKey, adfBody) {
  const issueKey = normalizeIssueKey(rawIssueKey);
  return executeForgeRequest(`jira-comment(${issueKey})`, () =>
    api.asUser().requestJira(route`/rest/api/3/issue/${issueKey}/comment`, {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ body: adfBody }),
    })
  );
}
