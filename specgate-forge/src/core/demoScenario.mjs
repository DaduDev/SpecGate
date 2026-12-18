/**
 * One-Click Coherent Demo Scenario Generator (Spec §3.3 AC11).
 * Works on ANY Jira issue key without seeded Jira/Confluence data or Rovo availability.
 * Routes diff through the unified diff staging pipeline and verdicts through the
 * shared deterministic evidence validator with origin: 'sample'.
 * Pure Node/ESM module with zero @forge/* imports.
 */

import { stageUnifiedDiff } from './diffParser.mjs';
import { assembleAuditReport, validateAuditBatchSubmission } from './evidenceValidator.mjs';
import { normalizeIssueKey } from './kvsGuard.mjs';

const DEMO_RAW_DIFF = `diff --git a/src/auth/tokenService.js b/src/auth/tokenService.js
index 11a2b3c..44d5e6f 100644
--- a/src/auth/tokenService.js
+++ b/src/auth/tokenService.js
@@ -1,10 +1,22 @@
 import crypto from 'node:crypto';
 
+const ACCESS_TOKEN_TTL_SECONDS = 900;
+const ISSUER_NAME = 'specgate-auth';
+
 export function issueAccessToken(subject) {
-  const issuedAt = Math.floor(Date.now() / 1000);
-  return { sub: subject, iat: issuedAt, exp: issuedAt + 3600 };
+  const normalizedSubject = typeof subject === 'string' && subject.trim() ? subject.trim() : 'anonymous';
+  const issuedAt = Math.floor(Date.now() / 1000);
+  return {
+    iss: ISSUER_NAME,
+    sub: normalizedSubject,
+    iat: issuedAt,
+    exp: issuedAt + ACCESS_TOKEN_TTL_SECONDS,
+    jti: crypto.randomUUID(),
+  };
 }
diff --git a/src/auth/tokenValidator.js b/src/auth/tokenValidator.js
index 77a8b9c..88d9e0f 100644
--- a/src/auth/tokenValidator.js
+++ b/src/auth/tokenValidator.js
@@ -1,7 +1,11 @@
 export function validateAccessToken(token, nowSeconds = Math.floor(Date.now() / 1000)) {
   if (!token || typeof token !== 'object') {
     return { valid: false, reason: 'missing_token' };
   }
-  if (token.exp <= nowSeconds) {
+  if (typeof token.exp !== 'number' || token.exp <= nowSeconds) {
     return { valid: false, reason: 'expired_token' };
   }
   return { valid: true, subject: token.sub, expiresAt: token.exp };
 }
diff --git a/package-lock.json b/package-lock.json
index 99a8b9c..00d9e0f 100644
--- a/package-lock.json
+++ b/package-lock.json
@@ -1,2 +1,3 @@
 {
   "name": "auth-service",
+  "lockfileVersion": 3
 }
`;

/**
 * Generates a coherent matched sample SpecContract, StagedDiff, and verified AuditReport
 * for any Jira issue key.
 * @param {string} rawIssueKey
 * @param {{ timestamp?: string, actor?: string }} [options]
 */
export function buildDemoScenario(rawIssueKey, options = {}) {
  const issueKey = normalizeIssueKey(rawIssueKey) || 'DEMO-1';
  const timestamp = options.timestamp || new Date().toISOString();
  const actor = options.actor || 'demo-scenario';

  const contract = {
    issueKey,
    version: 1,
    nextSeq: 6,
    updatedAt: timestamp,
    discoveryMode: 'demo_scenario',
    autoDisabledCount: 0,
    sources: [
      {
        sourceId: 'demo-scenario',
        sourceType: 'demo_scenario',
        title: `${issueKey} Demo Spec: Short-Lived Access Token Contract`,
        url: null,
      },
    ],
    items: [
      {
        id: 'REQ-1',
        category: 'requirement',
        title: '15-minute access token TTL & issuer',
        description:
          'Mint access tokens using ACCESS_TOKEN_TTL_SECONDS = 900 and issuer specgate-auth.',
        sourceId: 'demo-scenario',
        enabled: true,
      },
      {
        id: 'REQ-2',
        category: 'requirement',
        title: 'Strict expiration check',
        description:
          'Return { valid: false, reason: "expired_token" } when token.exp <= nowSeconds or non-numeric.',
        sourceId: 'demo-scenario',
        enabled: true,
      },
      {
        id: 'CON-1',
        category: 'constraint',
        title: 'Structured JSON issuance audit log',
        description:
          'Emit a structured audit log with actorId, issuedAt, and tokenId on every token mint.',
        sourceId: 'demo-scenario',
        enabled: true,
      },
      {
        id: 'EDGE-1',
        category: 'edge_case',
        title: 'Reject empty or whitespace subject',
        description:
          'Reject empty or whitespace-only subject values during token minting instead of defaulting.',
        sourceId: 'demo-scenario',
        enabled: true,
      },
      {
        id: 'OOS-1',
        category: 'out_of_scope',
        title: 'Billing webhooks untouched',
        description:
          'Do not modify billing webhook handlers or Stripe invoice synchronization logic.',
        sourceId: 'demo-scenario',
        enabled: true,
      },
    ],
  };

  const staged = stageUnifiedDiff({
    issueKey,
    diffText: DEMO_RAW_DIFF,
    source: 'demo_scenario',
    stagedBy: actor,
    stagedAt: timestamp,
  });

  if (!staged.ok) {
    throw new Error(`Demo scenario diff failed unexpectedly: ${staged.error?.message}`);
  }

  const proposedVerdicts = [
    {
      itemId: 'REQ-1',
      verdict: 'Satisfied',
      filePath: 'src/auth/tokenService.js',
      snippet: 'const ACCESS_TOKEN_TTL_SECONDS = 900;',
      reason: 'Sets 900-second TTL constant matching requirement.',
    },
    {
      itemId: 'REQ-2',
      verdict: 'Satisfied',
      filePath: 'src/auth/tokenValidator.js',
      snippet: "if (typeof token.exp !== 'number' || token.exp <= nowSeconds) {",
      reason: 'Validates numeric exp and rejects expired tokens.',
    },
    {
      itemId: 'CON-1',
      verdict: 'Drifted',
      filePath: '',
      snippet: '',
      reason: 'No structured audit log emission found in staged diff.',
    },
    {
      itemId: 'EDGE-1',
      verdict: 'Conflict',
      filePath: 'src/auth/tokenService.js',
      snippet:
        "const normalizedSubject = typeof subject === 'string' && subject.trim() ? subject.trim() : 'anonymous';",
      reason: "Defaults blank subject to 'anonymous' instead of rejecting.",
    },
    {
      itemId: 'OOS-1',
      verdict: 'Satisfied',
      filePath: '',
      snippet: '',
      reason: 'No billing webhook files touched in staged diff.',
    },
  ];

  const batchValidation = validateAuditBatchSubmission({
    payloadObject: {
      issueKey,
      summary: 'Demo scenario deterministic audit across Satisfied, Drifted, Conflict, and OOS.',
      verdicts: proposedVerdicts,
    },
    origin: 'sample',
    contract,
    stagedDiff: staged.stagedDiff,
  });

  if (!batchValidation.ok) {
    throw new Error(`Demo scenario validation failed: ${batchValidation.error?.message}`);
  }

  const submissionsByItemId = Object.fromEntries(
    batchValidation.submissions.map((s) => [s.itemId, s])
  );

  const auditReport = assembleAuditReport({
    auditId: `demo-${issueKey}-${timestamp}`,
    issueKey,
    origin: 'sample',
    auditedAt: timestamp,
    contractVersion: contract.version,
    diffStagedAt: staged.stagedDiff.stagedAt,
    summary: batchValidation.summary,
    contractItems: contract.items,
    itemIds: contract.items.map((item) => item.id),
    submissionsByItemId,
    stagedDiff: staged.stagedDiff,
  });

  return {
    issueKey,
    contract,
    rawDiffText: DEMO_RAW_DIFF,
    stagedDiff: staged.stagedDiff,
    proposedVerdicts,
    auditReport,
  };
}
