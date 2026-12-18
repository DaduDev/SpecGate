import test from 'node:test';
import assert from 'node:assert/strict';

import {
  formatAgentStagedDiff,
  parseUnifiedDiff,
  stageUnifiedDiff,
} from '../diffParser.mjs';
import {
  KVS_HARD_LIMIT_BYTES,
  KVS_SAFE_PAYLOAD_BYTES,
  assertKvsWriteSafe,
  validateKvsKey,
  validateKvsPayloadSize,
} from '../kvsGuard.mjs';
import { parseAuditBatchPayload } from '../payloadParser.mjs';
import {
  assembleAuditReport,
  validateAuditBatchSubmission,
} from '../evidenceValidator.mjs';
import {
  extractSpecContract,
  parseConfluenceStorageXhtml,
  parseJiraRemoteLinks,
} from '../contractParser.mjs';
import {
  detectStaleState,
  formatJiraTraceabilityComment,
} from '../traceabilityFormatter.mjs';

test('EDGE-DP-01: handles CRLF line endings, standalone diff -u headers with timestamps, omitted hunk counts, and ++/-- code lines', () => {
  const crlfDiff = [
    '--- a/src/counter.js\t2026-12-18 10:00:00',
    '+++ b/src/counter.js\t2026-12-18 10:05:00',
    '@@ -1 +1,2 @@',
    '-let count = 0;',
    '+let count = 1;',
    '+++count;',
    '--- a/src/utils.js\t2026-12-18 10:00:00',
    '+++ b/src/utils.js\t2026-12-18 10:05:00',
    '@@ -4,2 +4,2 @@',
    ' export function ping() {',
    '+  return "pong";',
  ].join('\r\n');

  const parsed = parseUnifiedDiff(crlfDiff);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.files.length, 2);
  assert.equal(parsed.files[0].filePath, 'src/counter.js');
  assert.deepEqual(
    parsed.files[0].hunks[0].addedLines.map((l) => l.lineNumber),
    [1, 2]
  );
  assert.equal(parsed.files[0].hunks[0].addedLines[1].content, '++count;');
  assert.equal(parsed.files[1].filePath, 'src/utils.js');
  assert.equal(parsed.files[1].hunks[0].addedLines[0].lineNumber, 5);
});

test('EDGE-DP-02: handles quoted paths with spaces, multi-hunk files, lockfile-only diff, and single huge file truncation', () => {
  const spaceAndMultiHunkDiff = `diff --git "a/src/auth dir/my token.js" "b/src/auth dir/my token.js"
index 111..222 100644
--- "a/src/auth dir/my token.js"
+++ "b/src/auth dir/my token.js"
@@ -1,2 +1,3 @@
 const a = 1;
+const b = 2;
 const c = 3;
@@ -20,2 +21,3 @@
 function end() {
+  return b + c;
 }
`;
  const parsed = parseUnifiedDiff(spaceAndMultiHunkDiff);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.files[0].filePath, 'src/auth dir/my token.js');
  assert.equal(parsed.files[0].hunks.length, 2);
  assert.equal(parsed.files[0].hunks[0].addedLines[0].lineNumber, 2);
  assert.equal(parsed.files[0].hunks[1].addedLines[0].lineNumber, 22);

  // Lockfile-only diff strips cleanly with 0 surviving files
  const lockOnly = stageUnifiedDiff({
    issueKey: 'KAN-1',
    diffText: `diff --git a/yarn.lock b/yarn.lock\n--- a/yarn.lock\n+++ b/yarn.lock\n@@ -1 +1,2 @@\n a\n+b\n`,
  });
  assert.equal(lockOnly.ok, true);
  assert.deepEqual(lockOnly.stagedDiff.files, []);
  assert.deepEqual(lockOnly.stagedDiff.strippedFiles, ['yarn.lock']);
  assert.equal(lockOnly.stagedDiff.diffText, '');

  // Single huge file with multi-byte UTF-8 chars exceeds agent cap -> slices safely without splitting UTF-8 codepoints
  const bigLines = Array.from(
    { length: 300 },
    (_, i) => `+export const msg_${i} = "こんにちは世界_${'é'.repeat(30)}";`
  ).join('\n');
  const singleHugeFile = `diff --git a/src/i18n/messages.js b/src/i18n/messages.js\n--- a/src/i18n/messages.js\n+++ b/src/i18n/messages.js\n@@ -1,1 +1,300 @@\n${bigLines}\n`;
  const stagedHuge = stageUnifiedDiff({ issueKey: 'KAN-1', diffText: singleHugeFile });
  assert.equal(stagedHuge.ok, true);

  const agentView = formatAgentStagedDiff(stagedHuge.stagedDiff, { maxBytes: 4096 });
  assert.equal(agentView.ok, true);
  assert.equal(agentView.truncated, true);
  assert.ok(agentView.diffBytes <= 4096);
  assert.equal(agentView.omittedFiles[0].path, 'src/i18n/messages.js');
  // Verify valid UTF-8 round-trip (no replacement character U+FFFD introduced)
  assert.equal(Buffer.from(agentView.diffText, 'utf8').toString('utf8').includes('\uFFFD'), false);
});

test('EDGE-EV-01: validates multi-line consecutive snippets, rejects non-consecutive gaps, and handles Drifted with valid citation', () => {
  const diff = `diff --git a/src/auth/guard.js b/src/auth/guard.js
index 111..222 100644
--- a/src/auth/guard.js
+++ b/src/auth/guard.js
@@ -10,4 +10,7 @@
 export function verify(token) {
+  if (!token) {
+    return { ok: false, reason: 'missing' };
+  }
   const active = true;
+  const verifiedAt = Date.now();
   return { ok: active, verifiedAt };
 }
`;
  const contract = {
    issueKey: 'KAN-1',
    version: 1,
    items: [
      { id: 'REQ-1', category: 'requirement', enabled: true },
      { id: 'REQ-2', category: 'requirement', enabled: true },
      { id: 'CON-1', category: 'constraint', enabled: true },
      { id: 'OOS-1', category: 'out_of_scope', enabled: true },
    ],
  };

  const res = validateAuditBatchSubmission({
    rawPayload: JSON.stringify({
      issueKey: 'KAN-1',
      verdicts: [
        {
          itemId: 'REQ-1',
          verdict: 'Satisfied',
          filePath: 'src/auth/guard.js',
          snippet: "+  if (!token) {\n+    return { ok: false, reason: 'missing' };\n+  }",
          reason: 'Multi-line guard check.',
        },
        {
          itemId: 'REQ-2',
          verdict: 'Satisfied',
          filePath: 'src/auth/guard.js',
          // Spans across unchanged context line `const active = true;` -> MUST NOT match consecutive lines
          snippet: "}\nconst verifiedAt = Date.now();",
          reason: 'Non-consecutive gap.',
        },
        {
          itemId: 'CON-1',
          verdict: 'Drifted',
          filePath: 'src/auth/guard.js',
          snippet: 'const verifiedAt = Date.now();',
          reason: 'Uses epoch ms instead of ISO timestamp.',
        },
        {
          itemId: 'OOS-1',
          verdict: 'Satisfied',
          filePath: 'src/auth/guard.js',
          snippet: 'not_in_diff_at_all_12345',
          reason: 'Invalid optional citation on OOS Satisfied.',
        },
      ],
    }),
    origin: 'rovo',
    contract,
    stagedDiff: { diffText: diff },
  });

  assert.equal(res.ok, true);
  const [multiLine, gapped, driftedCited, oosBadCitation] = res.validatedItems;

  assert.equal(multiLine.verdict, 'Satisfied');
  assert.equal(multiLine.evidenceValid, true);
  assert.equal(multiLine.lineRange, 'L11-L13');

  assert.equal(gapped.verdict, 'Unverified Evidence');
  assert.equal(gapped.evidenceValid, false);

  assert.equal(driftedCited.verdict, 'Drifted');
  assert.equal(driftedCited.evidenceValid, true);
  assert.equal(driftedCited.confirmationRequired, false);
  assert.equal(driftedCited.displayStatus, 'Drifted');
  assert.equal(driftedCited.lineRange, 'L15');

  // Even on out_of_scope Satisfied, if an invalid citation IS provided, it must downgrade
  assert.equal(oosBadCitation.verdict, 'Unverified Evidence');
  assert.equal(oosBadCitation.evidenceValid, false);
});

test('EDGE-PP-01: handles null optional fields, >=12 chars with <6 alnum, and non-string payloads cleanly', () => {
  const withNulls = parseAuditBatchPayload(
    JSON.stringify({
      issueKey: 'KAN-1',
      runId: null,
      summary: null,
      verdicts: [
        {
          itemId: 'REQ-1',
          verdict: 'Drifted',
          filePath: null,
          snippet: null,
          reason: null,
        },
      ],
    })
  );
  assert.equal(withNulls.ok, true);
  assert.equal(withNulls.batch.verdicts[0].filePath, '');
  assert.equal(withNulls.batch.verdicts[0].snippet, '');
  assert.equal(withNulls.batch.verdicts[0].reason, '');

  const nonString = parseAuditBatchPayload(12345, { remainingItemIds: ['REQ-1'] });
  assert.equal(nonString.ok, false);
  assert.equal(nonString.error.code, 'SCHEMA_VALIDATION_ERROR');
  assert.ok(nonString.error.retryHint.includes('REQ-1'));

  const punctRes = validateAuditBatchSubmission({
    rawPayload: JSON.stringify({
      issueKey: 'KAN-1',
      verdicts: [
        {
          itemId: 'REQ-1',
          verdict: 'Satisfied',
          filePath: 'src/a.js',
          snippet: '{ [ ( ) ] } ; ; ; a b', // >= 12 chars, only 2 alnum (< 6)
        },
      ],
    }),
    origin: 'rovo',
    contract: {
      issueKey: 'KAN-1',
      items: [{ id: 'REQ-1', category: 'requirement', enabled: true }],
    },
    stagedDiff: {
      diffText: 'diff --git a/src/a.js b/src/a.js\n--- a/src/a.js\n+++ b/src/a.js\n@@ -1 +1 @@\n+{ [ ( ) ] } ; ; ; a b\n',
    },
  });
  assert.equal(punctRes.ok, true);
  assert.equal(punctRes.validatedItems[0].verdict, 'Unverified Evidence');
  assert.match(punctRes.validatedItems[0].validationError, /alphanumeric/);
});

test('EDGE-CP-01: parses Confluence info-panel macros, nested lists, case-insensitive headings, and non-Confluence remotelinks', () => {
  const xhtml = `
    <ac:structured-macro ac:name="info">
      <ac:rich-text-body>
        <h2>NON-GOALS</h2>
        <ul>
          <li>Exclude legacy XML endpoints<ul><li>Specifically SOAP 1.1</li></ul></li>
        </ul>
      </ac:rich-text-body>
    </ac:structured-macro>
    <h2>Boundary Conditions</h2>
    <p>Out of Scope: Ignore healthcheck pings from load balancers.</p>
    <p>Reject payloads above 1 MiB.</p>
  `;
  const parsed = parseConfluenceStorageXhtml(xhtml);
  assert.equal(parsed.length, 3);
  assert.equal(parsed[0].category, 'out_of_scope');
  assert.match(parsed[0].description, /Exclude legacy XML endpoints/);
  assert.equal(parsed[1].category, 'out_of_scope');
  assert.equal(parsed[1].description, 'Ignore healthcheck pings from load balancers.');
  assert.equal(parsed[2].category, 'edge_case');

  const links = parseJiraRemoteLinks([
    { application: { type: 'com.github' }, object: { url: 'https://github.com/org/repo/pull/1' } },
    { object: { url: 'https://site.atlassian.net/wiki/spaces/ENG/pages/424242/Spec', title: 'Eng Spec' } },
    { globalId: 'appId=abc&pageId=424242', object: { url: 'https://site.atlassian.net/wiki/pages/viewpage.action?pageId=424242' } },
  ]);
  assert.equal(links.length, 1);
  assert.equal(links[0].pageId, '424242');

  const contract = extractSpecContract({
    issueKey: 'A1_B-7',
    jiraIssue: {
      key: 'A1_B-7',
      fields: { summary: 'Whitespace dedupe check', description: '## Requirements\n- Check   token  TTL\n' },
    },
    confluencePages: [
      { id: '424242', title: 'Spec', body: { storage: { value: '<h2>Requirements</h2><ul><li>check token ttl</li></ul>' } } },
    ],
  });
  assert.equal(contract.issueKey, 'A1_B-7');
  assert.equal(contract.items.length, 1);
});

test('EDGE-KV-TF-01: checks exact KVS byte boundaries, tab-only keys, changes_requested sign-off, and auditId-change staleness', () => {
  assert.equal(validateKvsKey('\t \n').ok, false);

  const exactAt180 = { pad: '' };
  const overhead = Buffer.byteLength(JSON.stringify(exactAt180), 'utf8');
  exactAt180.pad = 'a'.repeat(KVS_SAFE_PAYLOAD_BYTES - overhead);
  const res180 = validateKvsPayloadSize(exactAt180, { strictSafeTarget: true });
  assert.equal(res180.ok, true);
  assert.equal(res180.bytes, KVS_SAFE_PAYLOAD_BYTES);

  const overHard = { pad: 'a'.repeat(KVS_HARD_LIMIT_BYTES) };
  const resHard = assertKvsWriteSafe('diff:KAN-1', overHard);
  assert.equal(resHard.ok, false);
  assert.equal(resHard.error.code, 'KVS_PAYLOAD_TOO_LARGE');

  const comment = formatJiraTraceabilityComment({
    issueKey: 'KAN-1',
    signOff: {
      decision: 'changes_requested',
      note: '',
      signedOffBy: '712020:abc',
      signedOffByDisplayName: null,
      signedOffAt: '2026-12-18T17:00:00.000Z',
    },
    contract: { version: 1, sources: [] },
    stagedDiff: { source: 'manual_paste', stagedAt: 'T1', storedBytes: 500, originalBytes: 1000, truncated: true },
    auditReport: {
      auditId: 'run-2',
      origin: 'rovo',
      auditedAt: '2026-12-18T16:59:00.000Z',
      counts: { Satisfied: 1, Drifted: 0, Conflict: 1, 'Unverified Evidence': 0 },
      results: [],
    },
  });
  assert.match(comment.text, /CHANGES REQUESTED/);
  assert.match(comment.text, /712020:abc/);
  assert.match(comment.text, /truncated=YES/);

  const staleByAuditId = detectStaleState({
    contract: { version: 1 },
    stagedDiff: { stagedAt: 'T1' },
    auditReport: { auditId: 'run-2', contractVersion: 1, diffStagedAt: 'T1' },
    signOff: { auditId: 'run-1', contractVersion: 1, diffStagedAt: 'T1' },
  });
  assert.equal(staleByAuditId.auditStale, false);
  assert.equal(staleByAuditId.signOffStale, true);

  // Assemble report with missing submissions -> remainingItemIds populated cleanly
  const assembled = assembleAuditReport({
    auditId: 'run-x',
    issueKey: 'KAN-1',
    origin: 'spoofed-ignored', // falls back safely
    auditedAt: '2026-12-18T17:00:00.000Z',
    contractVersion: 1,
    diffStagedAt: 'T1',
    contractItems: [{ id: 'REQ-1', category: 'requirement', enabled: true }],
    submissionsByItemId: {},
    stagedDiff: { diffText: '' },
  });
  assert.equal(assembled.origin, 'rovo');
  assert.deepEqual(assembled.remainingItemIds, ['REQ-1']);
  assert.equal(assembled.results[0].proposedVerdict, 'Missing');
});
