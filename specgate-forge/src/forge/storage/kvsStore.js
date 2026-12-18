/**
 * Forge KVS Persistence Wrapper (Task 3.1).
 * Uses direct kvs.get / kvs.set / kvs.batchGet keys (zero BEGINS_WITH queries for reads)
 * and enforces key syntax, depth <= 31, and 180 KiB / 200 KiB UTF-8 byte budgets via kvsGuard.mjs.
 */

import { kvs } from '@forge/kvs';

import { assertKvsWriteSafe, kvsKeys, normalizeIssueKey } from '../../core/kvsGuard.mjs';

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
