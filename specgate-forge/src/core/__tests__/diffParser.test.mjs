import test from 'node:test';
import assert from 'node:assert/strict';

import {
  DEFAULT_AGENT_DIFF_CAP_BYTES,
  DEFAULT_STORAGE_DIFF_CAP_BYTES,
  formatAgentStagedDiff,
  parseUnifiedDiff,
  stageUnifiedDiff,
} from '../diffParser.mjs';

const MULTI_FILE_DIFF = `diff --git a/src/auth/tokenService.js b/src/auth/tokenService.js
index 1111111..2222222 100644
--- a/src/auth/tokenService.js
+++ b/src/auth/tokenService.js
@@ -10,2 +10,4 @@
 const existing = true;
-const TTL = 3600;
+const ACCESS_TOKEN_TTL_SECONDS = 900;
+const ISSUER = 'specgate-auth';
+return { existing, ACCESS_TOKEN_TTL_SECONDS, ISSUER };
diff --git a/src/auth/oldName.js b/src/auth/newName.js
similarity index 90%
rename from src/auth/oldName.js
rename to src/auth/newName.js
index 3333333..4444444 100644
--- a/src/auth/oldName.js
+++ b/src/auth/newName.js
@@ -1,2 +1,2 @@
-export const legacy = true;
+export const renamed = true;
\\ No newline at end of file
diff --git a/src/auth/brandNew.js b/src/auth/brandNew.js
new file mode 100644
index 0000000..5555555
--- /dev/null
+++ b/src/auth/brandNew.js
@@ -0,0 +1,2 @@
+export const created = true;
+export const version = 1;
diff --git a/src/auth/removed.js b/src/auth/removed.js
deleted file mode 100644
index 6666666..0000000
--- a/src/auth/removed.js
+++ /dev/null
@@ -1,2 +0,0 @@
-export const obsolete = true;
-export const dead = 1;
`;

test('DP-01 & DP-07: parses multi-file diff, renames, new/deleted files, no-newline-at-EOF, and exact line numbers', () => {
  const parsed = parseUnifiedDiff(MULTI_FILE_DIFF);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.files.length, 4);

  const [tokenFile, renamedFile, newFile, deletedFile] = parsed.files;

  assert.equal(tokenFile.filePath, 'src/auth/tokenService.js');
  assert.equal(tokenFile.status, 'modified');
  assert.equal(tokenFile.addedLineCount, 3);
  assert.equal(tokenFile.removedLineCount, 1);
  assert.deepEqual(
    tokenFile.hunks[0].addedLines.map((l) => l.lineNumber),
    [11, 12, 13]
  );

  assert.equal(renamedFile.filePath, 'src/auth/newName.js');
  assert.equal(renamedFile.oldPath, 'src/auth/oldName.js');
  assert.equal(renamedFile.isRenamed, true);
  assert.equal(renamedFile.status, 'renamed');
  assert.equal(renamedFile.hunks[0].noNewlineAtEof, true);
  assert.equal(renamedFile.hunks[0].addedLines[0].lineNumber, 1);

  assert.equal(newFile.filePath, 'src/auth/brandNew.js');
  assert.equal(newFile.isNewFile, true);
  assert.equal(newFile.status, 'added');
  assert.deepEqual(
    newFile.hunks[0].addedLines.map((l) => l.lineNumber),
    [1, 2]
  );

  assert.equal(deletedFile.filePath, 'src/auth/removed.js');
  assert.equal(deletedFile.isDeletedFile, true);
  assert.equal(deletedFile.status, 'deleted');
  assert.equal(deletedFile.removedLineCount, 2);
  assert.equal(deletedFile.addedLineCount, 0);
});

test('DP-02, DP-03 & DP-04: strips lockfiles, binary markers, and minified bloat files', () => {
  const noisyDiff = `diff --git a/src/app.js b/src/app.js
index 111..222 100644
--- a/src/app.js
+++ b/src/app.js
@@ -1,1 +1,2 @@
 const a = 1;
+const b = 2;
diff --git a/package-lock.json b/package-lock.json
index 111..222 100644
--- a/package-lock.json
+++ b/package-lock.json
@@ -1,1 +1,2 @@
 {}
+{"lockfileVersion":3}
diff --git a/packages/web/pnpm-lock.yaml b/packages/web/pnpm-lock.yaml
index 111..222 100644
--- a/packages/web/pnpm-lock.yaml
+++ b/packages/web/pnpm-lock.yaml
@@ -1,1 +1,2 @@
 lockfileVersion: '9.0'
+importers: {}
diff --git a/assets/logo.png b/assets/logo.png
GIT binary patch
literal 120
zcmeAS@N?(olHy\\\`uVBq!ia0vp^j3||P1|(Om

diff --git a/assets/banner.jpg b/assets/banner.jpg
Binary files a/assets/banner.jpg and b/assets/banner.jpg differ
diff --git a/dist/bundle.min.js b/dist/bundle.min.js
index 111..222 100644
--- a/dist/bundle.min.js
+++ b/dist/bundle.min.js
@@ -1,1 +1,1 @@
-console.log(1);
+${'a'.repeat(1200)}
`;

  const staged = stageUnifiedDiff({
    issueKey: 'kan-4',
    diffText: noisyDiff,
    source: 'manual_paste',
  });

  assert.equal(staged.ok, true);
  assert.equal(staged.stagedDiff.issueKey, 'KAN-4');
  assert.deepEqual(staged.stagedDiff.files, [
    { filePath: 'src/app.js', addedLineCount: 1, removedLineCount: 0 },
  ]);
  assert.deepEqual(staged.stagedDiff.strippedFiles, [
    'package-lock.json',
    'packages/web/pnpm-lock.yaml',
    'assets/logo.png',
    'assets/banner.jpg',
    'dist/bundle.min.js',
  ]);
  assert.equal(staged.stagedDiff.diffText.includes('package-lock.json'), false);
  assert.equal(staged.stagedDiff.diffText.includes('GIT binary patch'), false);
  assert.equal(staged.stagedDiff.diffText.includes('bundle.min.js'), false);
  assert.equal(staged.stagedDiff.truncated, false);
});

test('DP-05 & DP-06: deterministically truncates ~45 KiB diff for agent cap and >180 KiB diff for storage cap', () => {
  const blocks = [];
  for (let i = 1; i <= 45; i += 1) {
    const idx = String(i).padStart(2, '0');
    const bodyLines = Array.from({ length: 14 }, (_, j) => `+export const val_${idx}_${j} = "${'x'.repeat(50)}";`).join('\n');
    blocks.push(
      `diff --git a/src/mod${idx}.js b/src/mod${idx}.js\n` +
        `index 100..200 100644\n` +
        `--- a/src/mod${idx}.js\n` +
        `+++ b/src/mod${idx}.js\n` +
        `@@ -1,1 +1,14 @@\n` +
        `${bodyLines}`
    );
  }
  const diff45KiB = blocks.join('\n');
  const rawBytes = Buffer.byteLength(diff45KiB, 'utf8');
  assert.ok(rawBytes > 40000 && rawBytes < 60000, `Expected ~45 KiB diff, got ${rawBytes} bytes`);

  const staged = stageUnifiedDiff({ issueKey: 'KAN-4', diffText: diff45KiB, source: 'mcp_ide' });
  assert.equal(staged.ok, true);
  assert.equal(staged.stagedDiff.truncated, false);
  assert.equal(staged.stagedDiff.files.length, 45);

  const agentView = formatAgentStagedDiff(staged.stagedDiff);
  assert.equal(agentView.ok, true);
  assert.equal(agentView.truncated, true);
  assert.ok(agentView.diffBytes <= DEFAULT_AGENT_DIFF_CAP_BYTES);
  assert.ok(agentView.omittedFiles.length > 0);
  assert.equal(agentView.files.length + agentView.omittedFiles.length, 45);
  assert.equal(agentView.omittedFiles[0].addedLines, 14);
  assert.match(agentView.omittedFiles[0].path, /^src\/mod\d+\.js$/);

  // Now exceed 180 KiB storage cap
  const bigBlocks = [];
  for (let i = 1; i <= 210; i += 1) {
    const idx = String(i).padStart(3, '0');
    const bodyLines = Array.from({ length: 14 }, (_, j) => `+export const big_${idx}_${j} = "${'y'.repeat(55)}";`).join('\n');
    bigBlocks.push(
      `diff --git a/src/big${idx}.js b/src/big${idx}.js\n` +
        `index 100..200 100644\n` +
        `--- a/src/big${idx}.js\n` +
        `+++ b/src/big${idx}.js\n` +
        `@@ -1,1 +1,14 @@\n` +
        `${bodyLines}`
    );
  }
  const diffOver180KiB = bigBlocks.join('\n');
  assert.ok(Buffer.byteLength(diffOver180KiB, 'utf8') > DEFAULT_STORAGE_DIFF_CAP_BYTES);

  const bigStaged = stageUnifiedDiff({ issueKey: 'KAN-4', diffText: diffOver180KiB });
  assert.equal(bigStaged.ok, true);
  assert.equal(bigStaged.stagedDiff.truncated, true);
  assert.ok(bigStaged.stagedDiff.storedBytes <= DEFAULT_STORAGE_DIFF_CAP_BYTES);
  assert.ok(Buffer.byteLength(JSON.stringify(bigStaged.stagedDiff), 'utf8') <= DEFAULT_STORAGE_DIFF_CAP_BYTES);
  assert.ok(bigStaged.stagedDiff.originalBytes > DEFAULT_STORAGE_DIFF_CAP_BYTES);
  assert.ok(bigStaged.stagedDiff.omittedFiles.length > 0);
});

test('DP-08: returns structured SCHEMA_VALIDATION_ERROR on empty or malformed diffs', () => {
  const emptyRes = parseUnifiedDiff('   \n  ');
  assert.equal(emptyRes.ok, false);
  assert.equal(emptyRes.error.code, 'SCHEMA_VALIDATION_ERROR');

  const garbageRes = parseUnifiedDiff('hello world this is not a diff');
  assert.equal(garbageRes.ok, false);
  assert.equal(garbageRes.error.code, 'SCHEMA_VALIDATION_ERROR');
  assert.ok(garbageRes.error.retryHint);

  const nullRes = stageUnifiedDiff({ issueKey: 'KAN-4', diffText: null });
  assert.equal(nullRes.ok, false);
  assert.equal(nullRes.error.code, 'SCHEMA_VALIDATION_ERROR');
});

test('DP-09: handles copied diffs with non-breaking spaces, leading indentation, and markdown fences', () => {
  const baseDiff = [
    'diff --git a/package-lock.json b/package-lock.json',
    'index 1111111..2222222 100644',
    '--- a/package-lock.json',
    '+++ b/package-lock.json',
    '@@ -1,2 +1,3 @@',
    ' {',
    '+  "lockfileVersion": 3,',
    ' }',
    'diff --git a/src/auth/login.js b/src/auth/login.js',
    'index aaa1111..bbb2222 100644',
    '--- a/src/auth/login.js',
    '+++ b/src/auth/login.js',
    '@@ -1,2 +1,4 @@',
    ' export function login() {',
    '+  const maxAttempts = 5;',
    '+  return maxAttempts;',
    ' }',
  ].join('\n');

  // 1. Indented second file after lockfile must NOT be swallowed into package-lock.json
  const indentedSecond = baseDiff
    .split('\n')
    .map((line, i) => (i >= 8 ? `    ${line}` : line))
    .join('\n');
  const res1 = stageUnifiedDiff({ issueKey: 'KAN-5', diffText: indentedSecond });
  assert.equal(res1.ok, true);
  assert.equal(res1.stagedDiff.files.length, 1);
  assert.equal(res1.stagedDiff.files[0].filePath, 'src/auth/login.js');
  assert.equal(res1.stagedDiff.files[0].addedLineCount, 2);
  assert.deepEqual(res1.stagedDiff.strippedFiles, ['package-lock.json']);

  // 2. Non-breaking spaces (`\u00a0`) from browser/chat copy
  const nbspDiff = baseDiff.replace(/ /g, '\u00a0');
  const res2 = stageUnifiedDiff({ issueKey: 'KAN-5', diffText: nbspDiff });
  assert.equal(res2.ok, true);
  assert.equal(res2.stagedDiff.files.length, 1);
  assert.equal(res2.stagedDiff.files[0].filePath, 'src/auth/login.js');
  assert.deepEqual(res2.stagedDiff.strippedFiles, ['package-lock.json']);

  // 3. Uniformly indented diff
  const uniformIndent = baseDiff
    .split('\n')
    .map((line) => `  ${line}`)
    .join('\n');
  const res3 = stageUnifiedDiff({ issueKey: 'KAN-5', diffText: uniformIndent });
  assert.equal(res3.ok, true);
  assert.equal(res3.stagedDiff.files.length, 1);
  assert.equal(res3.stagedDiff.files[0].filePath, 'src/auth/login.js');

  // 4. Wrapped in markdown ```diff fences
  const fenced = `\`\`\`diff\n${baseDiff}\n\`\`\``;
  const res4 = stageUnifiedDiff({ issueKey: 'KAN-5', diffText: fenced });
  assert.equal(res4.ok, true);
  assert.equal(res4.stagedDiff.files.length, 1);
  assert.equal(res4.stagedDiff.files[0].filePath, 'src/auth/login.js');
});
