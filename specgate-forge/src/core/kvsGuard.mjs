/**
 * Forge KVS schema, key sanitizer, and UTF-8 byte-budget guard.
 * Pure Node/ESM module with zero @forge/* imports.
 */

export const KVS_KEY_REGEX = /^(?!\s+$)[a-zA-Z0-9:._\s#-]+$/;
export const KVS_MAX_KEY_LENGTH = 500;
export const KVS_SAFE_PAYLOAD_BYTES = 180 * 1024; // 184,320 bytes (180 KiB)
export const KVS_HARD_LIMIT_BYTES = 200 * 1024; // 204,800 bytes (200 KiB)
export const KVS_PLATFORM_LIMIT_BYTES = 240 * 1024; // 245,760 bytes (240 KiB)
export const KVS_MAX_OBJECT_DEPTH = 31;

export const JIRA_ISSUE_KEY_REGEX = /^[A-Z][A-Z0-9_]*-\d+$/;

/**
 * Normalizes a Jira issue key to trimmed uppercase.
 * @param {unknown} rawIssueKey
 * @returns {string}
 */
export function normalizeIssueKey(rawIssueKey) {
  return typeof rawIssueKey === 'string' ? rawIssueKey.trim().toUpperCase() : '';
}

/**
 * Checks whether a string is a valid Jira issue key (e.g., PROJ-123).
 * @param {unknown} rawIssueKey
 * @returns {boolean}
 */
export function isValidIssueKey(rawIssueKey) {
  const normalized = normalizeIssueKey(rawIssueKey);
  return JIRA_ISSUE_KEY_REGEX.test(normalized);
}

/**
 * Replaces disallowed Forge KVS key characters with '_' and trims to a safe length.
 * @param {unknown} rawSegment
 * @param {number} [maxLength=120]
 * @returns {string}
 */
export function sanitizeKvsKeySegment(rawSegment, maxLength = 120) {
  const text = typeof rawSegment === 'string' ? rawSegment : String(rawSegment ?? '');
  const sanitized = text
    .trim()
    .replace(/[^a-zA-Z0-9:._\s#-]+/g, '_')
    .replace(/\s+/g, '_')
    .slice(0, maxLength);

  if (!sanitized || /^\s+$/.test(sanitized)) {
    return 'unknown';
  }
  return sanitized;
}

/**
 * Sanitizes a full Forge KVS key against allowed characters and 500-char limit.
 * @param {unknown} rawKey
 * @returns {string}
 */
export function sanitizeKvsKey(rawKey) {
  return sanitizeKvsKeySegment(rawKey, KVS_MAX_KEY_LENGTH);
}

/**
 * Strictly validates a Forge KVS key without silent mutation.
 * Rejects keys with disallowed characters (such as '/'), whitespace-only keys, or > 500 chars.
 * @param {unknown} key
 * @returns {{ ok: true, key: string } | { ok: false, error: { code: string, message: string, details: Array<{ path: string, message: string }> } }}
 */
export function validateKvsKey(key) {
  if (typeof key !== 'string' || key.length === 0) {
    return {
      ok: false,
      error: {
        code: 'INVALID_KVS_KEY',
        message: 'KVS key must be a non-empty string.',
        details: [{ path: 'key', message: 'Expected non-empty string.' }],
      },
    };
  }

  if (key.length > KVS_MAX_KEY_LENGTH) {
    return {
      ok: false,
      error: {
        code: 'INVALID_KVS_KEY',
        message: `KVS key exceeds ${KVS_MAX_KEY_LENGTH} characters (got ${key.length}).`,
        details: [{ path: 'key', message: `Length ${key.length} > ${KVS_MAX_KEY_LENGTH}.` }],
      },
    };
  }

  if (!KVS_KEY_REGEX.test(key)) {
    return {
      ok: false,
      error: {
        code: 'INVALID_KVS_KEY',
        message: 'KVS key contains disallowed characters or is whitespace-only.',
        details: [{ path: 'key', message: 'Key must match /^(?!\\s+$)[a-zA-Z0-9:._\\s#-]+$/ (no "/").' }],
      },
    };
  }

  return { ok: true, key };
}

/**
 * Computes maximum object/array nesting depth of a value.
 * @param {unknown} value
 * @returns {number}
 */
export function measureObjectDepth(value) {
  if (value === null || typeof value !== 'object') {
    return 0;
  }

  let maxChildDepth = 0;
  const stack = [{ node: value, depth: 1 }];
  const seen = new Set();

  while (stack.length > 0) {
    const { node, depth } = stack.pop();
    if (depth > maxChildDepth) {
      maxChildDepth = depth;
    }
    if (seen.has(node)) {
      continue;
    }
    seen.add(node);

    const children = Array.isArray(node) ? node : Object.values(node);
    for (const child of children) {
      if (child !== null && typeof child === 'object') {
        stack.push({ node: child, depth: depth + 1 });
      }
    }
  }

  return maxChildDepth;
}

/**
 * Validates JSON-serialized UTF-8 byte budget for a Forge KVS payload.
 * Enforces the 180 KiB safe target and hard rejects > 200 KiB before any KVS write.
 * @param {unknown} value
 * @param {{ safeTargetBytes?: number, hardLimitBytes?: number, strictSafeTarget?: boolean }} [options]
 * @returns {{ ok: boolean, bytes: number, json?: string, withinSafeTarget: boolean, safeTargetBytes: number, hardLimitBytes: number, warning?: string, error?: { code: string, message: string, details: Array<{ path: string, message: string }> } }}
 */
export function validateKvsPayloadSize(value, options = {}) {
  const safeTargetBytes = options.safeTargetBytes ?? KVS_SAFE_PAYLOAD_BYTES;
  const hardLimitBytes = options.hardLimitBytes ?? KVS_HARD_LIMIT_BYTES;
  const strictSafeTarget = options.strictSafeTarget === true;

  let json;
  try {
    json = JSON.stringify(value);
  } catch (err) {
    return {
      ok: false,
      bytes: 0,
      withinSafeTarget: false,
      safeTargetBytes,
      hardLimitBytes,
      error: {
        code: 'KVS_SERIALIZATION_ERROR',
        message: `Payload could not be serialized to JSON: ${err.message}`,
        details: [{ path: '$', message: err.message }],
      },
    };
  }

  if (typeof json !== 'string') {
    return {
      ok: false,
      bytes: 0,
      withinSafeTarget: false,
      safeTargetBytes,
      hardLimitBytes,
      error: {
        code: 'KVS_SERIALIZATION_ERROR',
        message: 'Payload serialized to undefined; KVS values must be JSON-serializable.',
        details: [{ path: '$', message: 'JSON.stringify returned undefined.' }],
      },
    };
  }

  const bytes = Buffer.byteLength(json, 'utf8');
  const withinSafeTarget = bytes <= safeTargetBytes;

  if (bytes > hardLimitBytes) {
    return {
      ok: false,
      bytes,
      withinSafeTarget: false,
      safeTargetBytes,
      hardLimitBytes,
      error: {
        code: 'KVS_PAYLOAD_TOO_LARGE',
        message: `KVS payload (${bytes} UTF-8 bytes) exceeds hard pre-write limit of ${hardLimitBytes} bytes (200 KiB).`,
        details: [{ path: '$', message: `${bytes} bytes > ${hardLimitBytes} bytes.` }],
      },
    };
  }

  if (strictSafeTarget && !withinSafeTarget) {
    return {
      ok: false,
      bytes,
      withinSafeTarget: false,
      safeTargetBytes,
      hardLimitBytes,
      error: {
        code: 'KVS_SAFE_BUDGET_EXCEEDED',
        message: `KVS payload (${bytes} UTF-8 bytes) exceeds safe target of ${safeTargetBytes} bytes (180 KiB).`,
        details: [{ path: '$', message: `${bytes} bytes > ${safeTargetBytes} bytes.` }],
      },
    };
  }

  return {
    ok: true,
    bytes,
    json,
    withinSafeTarget,
    safeTargetBytes,
    hardLimitBytes,
    ...(withinSafeTarget
      ? {}
      : {
          warning: `KVS payload (${bytes} UTF-8 bytes) exceeds 180 KiB safe target (${safeTargetBytes} bytes) but is below 200 KiB hard cap.`,
        }),
  };
}

/**
 * Validates key syntax, object depth (<= 31), and UTF-8 byte budget before any KVS write.
 * @param {unknown} key
 * @param {unknown} value
 * @param {{ safeTargetBytes?: number, hardLimitBytes?: number, strictSafeTarget?: boolean, maxDepth?: number }} [options]
 */
export function assertKvsWriteSafe(key, value, options = {}) {
  const keyCheck = validateKvsKey(key);
  if (!keyCheck.ok) {
    return keyCheck;
  }

  const maxDepth = options.maxDepth ?? KVS_MAX_OBJECT_DEPTH;
  const depth = measureObjectDepth(value);
  if (depth > maxDepth) {
    return {
      ok: false,
      error: {
        code: 'KVS_MAX_DEPTH_EXCEEDED',
        message: `KVS payload object depth (${depth}) exceeds Forge limit of ${maxDepth}.`,
        details: [{ path: '$', message: `Depth ${depth} > ${maxDepth}.` }],
      },
    };
  }

  const sizeCheck = validateKvsPayloadSize(value, options);
  if (!sizeCheck.ok) {
    return sizeCheck;
  }

  return {
    ok: true,
    key: keyCheck.key,
    bytes: sizeCheck.bytes,
    json: sizeCheck.json,
    withinSafeTarget: sizeCheck.withinSafeTarget,
    depth,
    ...(sizeCheck.warning ? { warning: sizeCheck.warning } : {}),
  };
}

/**
 * Canonical Forge KVS key builders (SpecGate Plan §4).
 */
export const kvsKeys = {
  /**
   * @param {string} issueKey
   * @returns {string}
   */
  contract(issueKey) {
    return `contract:${sanitizeKvsKeySegment(normalizeIssueKey(issueKey), 100)}`;
  },

  /**
   * @param {string} issueKey
   * @returns {string}
   */
  diff(issueKey) {
    return `diff:${sanitizeKvsKeySegment(normalizeIssueKey(issueKey), 100)}`;
  },

  /**
   * @param {string} issueKey
   * @param {string} origin
   * @returns {string}
   */
  auditActive(issueKey, origin) {
    return `audit-active:${sanitizeKvsKeySegment(normalizeIssueKey(issueKey), 100)}:${sanitizeKvsKeySegment(origin, 60)}`;
  },

  /**
   * @param {string} issueKey
   * @returns {string}
   */
  auditLatest(issueKey) {
    return `audit-latest:${sanitizeKvsKeySegment(normalizeIssueKey(issueKey), 100)}`;
  },

  /**
   * @param {string} issueKey
   * @param {string} runId
   * @returns {string}
   */
  auditMeta(issueKey, runId) {
    return `audit-meta:${sanitizeKvsKeySegment(normalizeIssueKey(issueKey), 100)}:${sanitizeKvsKeySegment(runId, 160)}`;
  },

  /**
   * @param {string} issueKey
   * @param {string} runId
   * @param {string} itemId
   * @returns {string}
   */
  auditItem(issueKey, runId, itemId) {
    return `audit:${sanitizeKvsKeySegment(normalizeIssueKey(issueKey), 100)}:${sanitizeKvsKeySegment(runId, 160)}:${sanitizeKvsKeySegment(itemId, 80)}`;
  },

  /**
   * @param {string} issueKey
   * @returns {string}
   */
  signOff(issueKey) {
    return `signoff:${sanitizeKvsKeySegment(normalizeIssueKey(issueKey), 100)}`;
  },

  /**
   * Authoritative allowlist of explicitly connected Bitbucket Cloud repositories.
   * @returns {string}
   */
  bitbucketRepoIndex() {
    return 'bb-repo-index';
  },

  /**
   * Event idempotency key (strictly separate from audit runId / audit-latest).
   * @param {string} repoUuid
   * @param {string} eventKey
   * @returns {string}
   */
  bitbucketEvent(repoUuid, eventKey) {
    return `bb-event:${sanitizeKvsKeySegment(repoUuid, 80)}:${sanitizeKvsKeySegment(eventKey, 160)}`;
  },

  /**
   * Per-issue Bitbucket push/staging activity state for the Jira Issue Panel.
   * @param {string} issueKey
   * @returns {string}
   */
  bitbucketActivity(issueKey) {
    return `bb-activity:${sanitizeKvsKeySegment(normalizeIssueKey(issueKey), 100)}`;
  },

  /**
   * Diagnostic record for unmatched or ambiguous Bitbucket pushes.
   * @param {string} repoUuid
   * @param {string} eventKey
   * @returns {string}
   */
  bitbucketUnmatched(repoUuid, eventKey) {
    return `bb-unmatched:${sanitizeKvsKeySegment(repoUuid, 80)}:${sanitizeKvsKeySegment(eventKey, 160)}`;
  },

  /**
   * Encrypted KVS Secret Store key for a repository's webhook HMAC secret.
   * Stored exclusively via kvs.setSecret() / getSecret() / deleteSecret().
   * @param {string} workspaceUuid
   * @param {string} repoUuid
   * @returns {string}
   */
  bitbucketRepoSecret(workspaceUuid, repoUuid) {
    return `bb-secret:${sanitizeKvsKeySegment(String(workspaceUuid || '').toLowerCase(), 60)}:${sanitizeKvsKeySegment(String(repoUuid || '').toLowerCase(), 60)}`;
  },
};
