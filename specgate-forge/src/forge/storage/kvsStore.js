/**
 * Forge KVS Persistence Wrapper (Task 3.1).
 * Uses direct kvs.get / kvs.set / kvs.batchGet keys (zero BEGINS_WITH queries for reads)
 * and enforces key syntax, depth <= 31, and 180 KiB / 200 KiB UTF-8 byte budgets via kvsGuard.mjs.
 */

import { kvs } from '@forge/kvs';

import { assertKvsWriteSafe, kvsKeys, normalizeIssueKey, validateKvsKey } from '../../core/kvsGuard.mjs';

const BATCH_GET_CHUNK_SIZE = 25;

/**
 * Validates key, depth, and UTF-8 byte budget before writing to Forge KVS.
 * @param {string} key
 * @param {unknown} value
 * @param {{ strictSafeTarget?: boolean }} [options]
 */
async function safeKvsSet(key, value, options = {}) {
  const check = assertKvsWriteSafe(key, value, options);
  if (!check.ok) {
    const err = new Error(check.error.message);
    err.code = check.error.code;
    err.details = check.error.details;
    throw err;
  }
  await kvs.set(check.key, value);
  return check;
}

export async function getContract(issueKey) {
  const key = kvsKeys.contract(issueKey);
  return (await kvs.get(key)) ?? null;
}

export async function setContract(issueKey, contract) {
  return safeKvsSet(kvsKeys.contract(issueKey), contract);
}

export async function getStagedDiff(issueKey) {
  const key = kvsKeys.diff(issueKey);
  return (await kvs.get(key)) ?? null;
}

export async function setStagedDiff(issueKey, stagedDiff) {
  return safeKvsSet(kvsKeys.diff(issueKey), stagedDiff, { strictSafeTarget: true });
}

export async function getActiveRun(issueKey, origin) {
  const key = kvsKeys.auditActive(issueKey, origin);
  return (await kvs.get(key)) ?? null;
}

export async function setActiveRun(issueKey, origin, pointer) {
  return safeKvsSet(kvsKeys.auditActive(issueKey, origin), pointer);
}

export async function getLatestRun(issueKey) {
  const key = kvsKeys.auditLatest(issueKey);
  return (await kvs.get(key)) ?? null;
}

export async function setLatestRun(issueKey, latestRef) {
  return safeKvsSet(kvsKeys.auditLatest(issueKey), latestRef);
}

export async function getAuditMeta(issueKey, runId) {
  const key = kvsKeys.auditMeta(issueKey, runId);
  return (await kvs.get(key)) ?? null;
}

export async function setAuditMeta(issueKey, runId, meta) {
  return safeKvsSet(kvsKeys.auditMeta(issueKey, runId), meta);
}

export async function getAuditItem(issueKey, runId, itemId) {
  const key = kvsKeys.auditItem(issueKey, runId, itemId);
  return (await kvs.get(key)) ?? null;
}

export async function setAuditItem(issueKey, runId, itemId, submission) {
  return safeKvsSet(kvsKeys.auditItem(issueKey, runId, itemId), submission);
}

/**
 * Batch-reads independent per-item audit submissions via kvs.batchGet in chunks of 25.
 * @param {string} rawIssueKey
 * @param {string} runId
 * @param {string[]} itemIds
 * @returns {Promise<Map<string, any>>}
 */
export async function batchGetAuditItems(rawIssueKey, runId, itemIds) {
  const issueKey = normalizeIssueKey(rawIssueKey);
  const submissionsByItemId = new Map();
  const keyToItemId = new Map();

  for (const itemId of itemIds || []) {
    if (typeof itemId === 'string' && itemId.trim()) {
      keyToItemId.set(kvsKeys.auditItem(issueKey, runId, itemId), itemId);
    }
  }

  const keys = Array.from(keyToItemId.keys());
  for (let i = 0; i < keys.length; i += BATCH_GET_CHUNK_SIZE) {
    const chunk = keys.slice(i, i + BATCH_GET_CHUNK_SIZE).map((key) => ({ key }));
    if (chunk.length === 0) {
      continue;
    }
    const batchRes = await kvs.batchGet(chunk);
    for (const entry of batchRes?.successfulKeys || []) {
      const itemId = keyToItemId.get(entry.key);
      if (itemId && entry.value !== undefined && entry.value !== null) {
        submissionsByItemId.set(itemId, entry.value);
      }
    }
  }

  return submissionsByItemId;
}

export async function getSignOff(issueKey) {
  const key = kvsKeys.signOff(issueKey);
  return (await kvs.get(key)) ?? null;
}

export async function setSignOff(issueKey, signOffRecord) {
  return safeKvsSet(kvsKeys.signOff(issueKey), signOffRecord);
}

export async function getBitbucketRepos() {
  const val = await kvs.get(kvsKeys.bitbucketRepoIndex());
  return Array.isArray(val) ? val : [];
}

export async function setBitbucketRepos(repos) {
  return safeKvsSet(kvsKeys.bitbucketRepoIndex(), Array.isArray(repos) ? repos : []);
}

export async function getBitbucketEvent(repoUuid, eventKey) {
  return (await kvs.get(kvsKeys.bitbucketEvent(repoUuid, eventKey))) ?? null;
}

export async function setBitbucketEvent(repoUuid, eventKey, record) {
  return safeKvsSet(kvsKeys.bitbucketEvent(repoUuid, eventKey), record);
}

export async function getBitbucketActivity(issueKey) {
  return (await kvs.get(kvsKeys.bitbucketActivity(issueKey))) ?? null;
}

export async function setBitbucketActivity(issueKey, state) {
  return safeKvsSet(kvsKeys.bitbucketActivity(issueKey), state);
}

export async function setBitbucketUnmatched(repoUuid, eventKey, record) {
  return safeKvsSet(kvsKeys.bitbucketUnmatched(repoUuid, eventKey), record);
}

/**
 * Retrieves an encrypted repository webhook HMAC secret from Forge KVS Secret Store.
 * Never log the returned value.
 * @param {string} workspaceUuid
 * @param {string} repoUuid
 * @returns {Promise<string | null>}
 */
export async function getBitbucketRepoSecret(workspaceUuid, repoUuid) {
  const key = kvsKeys.bitbucketRepoSecret(workspaceUuid, repoUuid);
  const check = validateKvsKey(key);
  if (!check.ok) {
    return null;
  }
  const secret = await kvs.getSecret(check.key);
  return typeof secret === 'string' && secret.length > 0 ? secret : null;
}

/**
 * Stores an encrypted repository webhook HMAC secret in Forge KVS Secret Store.
 * Never stores secrets in ordinary KVS and never logs or echoes the secret value.
 * @param {string} workspaceUuid
 * @param {string} repoUuid
 * @param {string} secret
 */
export async function setBitbucketRepoSecret(workspaceUuid, repoUuid, secret) {
  const key = kvsKeys.bitbucketRepoSecret(workspaceUuid, repoUuid);
  const check = validateKvsKey(key);
  if (!check.ok) {
    const err = new Error(check.error.message);
    err.code = check.error.code;
    throw err;
  }
  if (typeof secret !== 'string' || !secret.trim()) {
    const err = new Error('Webhook secret must be a non-empty string.');
    err.code = 'SCHEMA_VALIDATION_ERROR';
    throw err;
  }
  await kvs.setSecret(check.key, secret);
}

/**
 * Deletes an encrypted repository webhook HMAC secret from Forge KVS Secret Store.
 * @param {string} workspaceUuid
 * @param {string} repoUuid
 */
export async function deleteBitbucketRepoSecret(workspaceUuid, repoUuid) {
  const key = kvsKeys.bitbucketRepoSecret(workspaceUuid, repoUuid);
  const check = validateKvsKey(key);
  if (!check.ok) {
    return;
  }
  await kvs.deleteSecret(check.key);
}
