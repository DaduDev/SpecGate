/**
 * Unified Diff Parser, Sanitizer, and Oversize Truncator.
 * Pure Node/ESM module with zero @forge/* imports.
 */

import { KVS_SAFE_PAYLOAD_BYTES, normalizeIssueKey } from './kvsGuard.mjs';

export const DEFAULT_STORAGE_DIFF_CAP_BYTES = 180 * 1024; // 184,320 UTF-8 bytes
export const DEFAULT_AGENT_DIFF_CAP_BYTES = 15 * 1024; // 15,360 UTF-8 bytes (~10-16 KiB Spike 1.2 ceiling)
export const MAX_NON_MINIFIED_LINE_CHARS = 1000;

export const LOCKFILE_BASENAMES = new Set([
  'package-lock.json',
  'yarn.lock',
  'pnpm-lock.yaml',
  'cargo.lock',
  'poetry.lock',
  'gemfile.lock',
  'composer.lock',
  'go.sum',
  'pipfile.lock',
  'bun.lockb',
  'bun.lock',
  'shrinkwrap.yaml',
  'npm-shrinkwrap.json',
]);

/**
 * Normalizes a diff file path by stripping surrounding quotes and leading a/ or b/ prefixes.
 * @param {string} rawPath
 * @returns {string}
 */
export function normalizeDiffFilePath(rawPath) {
  if (typeof rawPath !== 'string') {
    return '';
  }
  let cleaned = rawPath.trim();
  if (
    (cleaned.startsWith('"') && cleaned.endsWith('"')) ||
    (cleaned.startsWith("'") && cleaned.endsWith("'"))
  ) {
    cleaned = cleaned.slice(1, -1);
  }
  cleaned = cleaned.replace(/\\/g, '/');
  if (cleaned === '/dev/null') {
    return '/dev/null';
  }
  cleaned = cleaned.replace(/^(?:a|b)\//, '').replace(/^\.\//, '');
  return cleaned;
}

/**
 * Checks whether a file path refers to a lockfile that must be stripped.
 * @param {string} filePath
 * @returns {boolean}
 */
export function isLockfilePath(filePath) {
  const normalized = normalizeDiffFilePath(filePath);
  if (!normalized) {
    return false;
  }
  const baseName = normalized.split('/').pop()?.toLowerCase() ?? '';
  return LOCKFILE_BASENAMES.has(baseName);
}

/**
 * Checks whether a file block represents minified or generated single-line bloat.
 * @param {string} filePath
 * @param {Array<{ addedLines: Array<{ content: string }>, removedLines: Array<{ content: string }>, rawLines: string[] }>} hunks
 * @returns {boolean}
 */
export function isMinifiedOrBloatFile(filePath, hunks) {
  const normalized = normalizeDiffFilePath(filePath).toLowerCase();
  if (normalized.endsWith('.min.js') || normalized.endsWith('.min.css')) {
    return true;
  }
  for (const hunk of hunks) {
    for (const line of hunk.rawLines || []) {
      if (line.length > MAX_NON_MINIFIED_LINE_CHARS) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Parses `diff --git a/... b/...` header paths, supporting quoted and unquoted names.
 * @param {string} headerLine
 * @returns {{ oldPath: string, newPath: string } | null}
 */
function parseDiffGitHeader(headerLine) {
  const rest = headerLine.slice('diff --git '.length).trim();
  const quotedBoth = rest.match(/^"([^"]+)"\s+"([^"]+)"$/);
  if (quotedBoth) {
    return {
      oldPath: normalizeDiffFilePath(quotedBoth[1]),
      newPath: normalizeDiffFilePath(quotedBoth[2]),
    };
  }
  const abMatch = rest.match(/^a\/(.+?)\s+b\/(.+)$/);
  if (abMatch) {
    return {
      oldPath: normalizeDiffFilePath(abMatch[1]),
      newPath: normalizeDiffFilePath(abMatch[2]),
    };
  }
  const parts = rest.split(/\s+/);
  if (parts.length >= 2) {
    return {
      oldPath: normalizeDiffFilePath(parts[0]),
      newPath: normalizeDiffFilePath(parts[1]),
    };
  }
  return null;
}

/**
 * Parses a hunk header `@@ -oldStart,oldCount +newStart,newCount @@`.
 * @param {string} line
 * @returns {{ oldStart: number, oldCount: number, newStart: number, newCount: number, header: string } | null}
 */
function parseHunkHeader(line) {
  const match = line.match(/^@@\s+-(\d+)(?:,(\d+))?\s+\+(\d+)(?:,(\d+))?\s+@@(.*)$/);
  if (!match) {
    return null;
  }
  return {
    oldStart: Number(match[1]),
    oldCount: match[2] !== undefined ? Number(match[2]) : 1,
    newStart: Number(match[3]),
    newCount: match[4] !== undefined ? Number(match[4]) : 1,
    header: line,
  };
}

/**
 * Normalizes pasted diff text quirks (non-breaking spaces, CRLF, accidental markdown fences,
 * and uniform leading indentation from chat/terminal copies) without altering relative code indentation.
 * @param {string} rawDiffText
 * @returns {string}
 */
function normalizePastedDiffText(rawDiffText) {
  let normalized = rawDiffText
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .replace(/\u00a0/g, ' ');

  const trimmed = normalized.trim();
  const fenceMatch = trimmed.match(/^```(?:diff|patch)?[ \t]*\n([\s\S]*?)\n```$/i);
  if (fenceMatch) {
    normalized = fenceMatch[1];
  }

  const lines = normalized.split('\n');
  let minIndent = Infinity;
  let firstNonEmpty = '';
  for (const line of lines) {
    if (!line.trim()) {
      continue;
    }
    if (!firstNonEmpty) {
      firstNonEmpty = line;
    }
    const indentMatch = line.match(/^[ \t]*/);
    const indentLen = indentMatch ? indentMatch[0].length : 0;
    if (indentLen < minIndent) {
      minIndent = indentLen;
    }
  }

  if (Number.isFinite(minIndent) && minIndent > 0 && firstNonEmpty) {
    const dedentedFirst = firstNonEmpty.slice(minIndent);
    if (
      dedentedFirst.startsWith('diff --git ') ||
      dedentedFirst.startsWith('--- ') ||
      dedentedFirst.startsWith('+++ ') ||
      dedentedFirst.startsWith('@@ ')
    ) {
      return lines.map((line) => (line.length >= minIndent ? line.slice(minIndent) : line.trimStart())).join('\n');
    }
  }

  return normalized;
}

/**
 * Splits a unified diff string into raw file sections.
 * Supports both `diff --git ...` sections and standalone `--- ...` / `+++ ...` patches.
 * Tolerates accidental leading spaces before structural header lines from copied blocks.
 * @param {string[]} lines
 * @returns {string[][]}
 */
function splitIntoFileSections(lines) {
  const sections = [];
  let current = [];
  let inHunk = false;
  let oldRemaining = 0;
  let newRemaining = 0;
  let sectionIndent = 0;

  for (let i = 0; i < lines.length; i += 1) {
    const rawLine = lines[i];
    const trimmedLeft = rawLine.trimStart();
    const leadingSpaces = rawLine.length - trimmedLeft.length;

    if (trimmedLeft.startsWith('diff --git ')) {
      if (current.length > 0) {
        sections.push(current);
      }
      sectionIndent = leadingSpaces;
      current = [trimmedLeft];
      inHunk = false;
      oldRemaining = 0;
      newRemaining = 0;
      continue;
    }

    // Standalone patch without `diff --git`: start a new section when `--- ` is followed by `+++ ` outside a hunk.
    if (
      !inHunk &&
      trimmedLeft.startsWith('--- ') &&
      i + 1 < lines.length &&
      lines[i + 1].trimStart().startsWith('+++ ') &&
      current.some((prev) => prev.trimStart().startsWith('@@ '))
    ) {
      sections.push(current);
      sectionIndent = leadingSpaces;
      current = [trimmedLeft];
      continue;
    }

    const line =
      sectionIndent > 0 && rawLine.slice(0, sectionIndent).trim() === ''
        ? rawLine.slice(sectionIndent)
        : rawLine;
    const headerCandidate = !inHunk ? trimmedLeft : line;
    if (headerCandidate.startsWith('@@ ')) {
      const parsed = parseHunkHeader(headerCandidate);
      if (parsed) {
        inHunk = true;
        oldRemaining = parsed.oldCount;
        newRemaining = parsed.newCount;
        current.push(headerCandidate);
        continue;
      }
    } else if (inHunk) {
      if (line.startsWith('+')) {
        newRemaining = Math.max(0, newRemaining - 1);
      } else if (line.startsWith('-')) {
        oldRemaining = Math.max(0, oldRemaining - 1);
      } else if (line.startsWith('\\')) {
        // "\ No newline at end of file" does not consume old/new counts.
      } else {
        oldRemaining = Math.max(0, oldRemaining - 1);
        newRemaining = Math.max(0, newRemaining - 1);
      }
      if (oldRemaining === 0 && newRemaining === 0) {
        // Keep trailing "\ No newline at end of file" attached to the hunk if present next.
        const nextLine = lines[i + 1];
        if (!nextLine || !nextLine.trimStart().startsWith('\\')) {
          inHunk = false;
        }
      }
    }

    current.push(
      !inHunk &&
        (trimmedLeft.startsWith('--- ') ||
          trimmedLeft.startsWith('+++ ') ||
          trimmedLeft.startsWith('index ') ||
          trimmedLeft.startsWith('new file mode ') ||
          trimmedLeft.startsWith('deleted file mode ') ||
          trimmedLeft.startsWith('rename from ') ||
          trimmedLeft.startsWith('rename to ') ||
          trimmedLeft.startsWith('GIT binary patch') ||
          /^Binary files .+ differ$/.test(trimmedLeft))
        ? trimmedLeft
        : line
    );
  }

  if (current.length > 0) {
    sections.push(current);
  }

  return sections;
}

/**
 * Parses a single file section into structured metadata, hunks, and added/removed lines.
 * @param {string[]} sectionLines
 */
function parseFileSection(sectionLines) {
  let headerOldPath = '';
  let headerNewPath = '';
  let renameFrom = '';
  let renameTo = '';
  let minusPath = '';
  let plusPath = '';
  let isBinary = false;
  let isNewFile = false;
  let isDeletedFile = false;
  let isRenamed = false;

  const hunks = [];
  let currentHunk = null;
  let oldLineNum = 0;
  let newLineNum = 0;
  let oldRemaining = 0;
  let newRemaining = 0;

  for (const line of sectionLines) {
    if (line.startsWith('diff --git ')) {
      const parsedHeader = parseDiffGitHeader(line);
      if (parsedHeader) {
        headerOldPath = parsedHeader.oldPath;
        headerNewPath = parsedHeader.newPath;
      }
      continue;
    }

    if (!currentHunk) {
      if (line.startsWith('new file mode ')) {
        isNewFile = true;
        continue;
      }
      if (line.startsWith('deleted file mode ')) {
        isDeletedFile = true;
        continue;
      }
      if (line.startsWith('rename from ')) {
        isRenamed = true;
        renameFrom = normalizeDiffFilePath(line.slice('rename from '.length));
        continue;
      }
      if (line.startsWith('rename to ')) {
        isRenamed = true;
        renameTo = normalizeDiffFilePath(line.slice('rename to '.length));
        continue;
      }
      if (line === 'GIT binary patch' || /^Binary files .+ differ$/.test(line)) {
        isBinary = true;
        const binMatch = line.match(/^Binary files (.+?) and (.+?) differ$/);
        if (binMatch) {
          minusPath = normalizeDiffFilePath(binMatch[1]);
          plusPath = normalizeDiffFilePath(binMatch[2]);
        }
        continue;
      }
      if (line.startsWith('--- ')) {
        const raw = line.slice(4).split('\t')[0].trim();
        minusPath = normalizeDiffFilePath(raw);
        if (minusPath === '/dev/null') {
          isNewFile = true;
        }
        continue;
      }
      if (line.startsWith('+++ ')) {
        const raw = line.slice(4).split('\t')[0].trim();
        plusPath = normalizeDiffFilePath(raw);
        if (plusPath === '/dev/null') {
          isDeletedFile = true;
        }
        continue;
      }
    }

    if (line.startsWith('@@ ')) {
      const hunkMeta = parseHunkHeader(line);
      if (hunkMeta) {
        currentHunk = {
          ...hunkMeta,
          noNewlineAtEof: false,
          addedLines: [],
          removedLines: [],
          contextLines: [],
          rawLines: [],
        };
        hunks.push(currentHunk);
        oldLineNum = hunkMeta.oldStart;
        newLineNum = hunkMeta.newStart;
        oldRemaining = hunkMeta.oldCount;
        newRemaining = hunkMeta.newCount;
        continue;
      }
    }

    if (currentHunk) {
      if (line === 'GIT binary patch' || /^Binary files .+ differ$/.test(line)) {
        isBinary = true;
        continue;
      }

      if (line.startsWith('\\')) {
        currentHunk.noNewlineAtEof = true;
        currentHunk.rawLines.push(line);
        if (oldRemaining === 0 && newRemaining === 0) {
          currentHunk = null;
        }
        continue;
      }

      currentHunk.rawLines.push(line);

      if (line.startsWith('+')) {
        currentHunk.addedLines.push({
          lineNumber: newLineNum,
          content: line.slice(1),
        });
        newLineNum += 1;
        newRemaining = Math.max(0, newRemaining - 1);
      } else if (line.startsWith('-')) {
        currentHunk.removedLines.push({
          lineNumber: oldLineNum,
          content: line.slice(1),
        });
        oldLineNum += 1;
        oldRemaining = Math.max(0, oldRemaining - 1);
      } else {
        const contextContent = line.startsWith(' ') ? line.slice(1) : line;
        currentHunk.contextLines.push({
          oldLineNumber: oldLineNum,
          newLineNumber: newLineNum,
          content: contextContent,
        });
        oldLineNum += 1;
        newLineNum += 1;
        oldRemaining = Math.max(0, oldRemaining - 1);
        newRemaining = Math.max(0, newRemaining - 1);
      }

      if (oldRemaining === 0 && newRemaining === 0) {
        // Defer closing if the very next line is "\ No newline at end of file" (handled at top of loop).
      }
    }
  }

  const resolvedNewPath =
    (plusPath && plusPath !== '/dev/null' ? plusPath : '') ||
    renameTo ||
    (headerNewPath && headerNewPath !== '/dev/null' ? headerNewPath : '');
  const resolvedOldPath =
    (minusPath && minusPath !== '/dev/null' ? minusPath : '') ||
    renameFrom ||
    (headerOldPath && headerOldPath !== '/dev/null' ? headerOldPath : '');

  const filePath = isDeletedFile
    ? resolvedOldPath || resolvedNewPath
    : resolvedNewPath || resolvedOldPath;

  const addedLineCount = hunks.reduce((sum, h) => sum + h.addedLines.length, 0);
  const removedLineCount = hunks.reduce((sum, h) => sum + h.removedLines.length, 0);

  let status = 'modified';
  if (isBinary) {
    status = 'binary';
  } else if (isRenamed || (resolvedOldPath && resolvedNewPath && resolvedOldPath !== resolvedNewPath)) {
    status = 'renamed';
    isRenamed = true;
  } else if (isNewFile) {
    status = 'added';
  } else if (isDeletedFile) {
    status = 'deleted';
  }

  const rawText = sectionLines.join('\n');

  return {
    filePath,
    oldPath: resolvedOldPath || filePath,
    newPath: resolvedNewPath || filePath,
    status,
    isBinary,
    isNewFile,
    isDeletedFile,
    isRenamed,
    hunks,
    addedLineCount,
    removedLineCount,
    rawText,
  };
}

/**
 * Slices UTF-8 text cleanly on newline boundaries so total UTF-8 byte length <= maxBytes.
 * Never splits mid-codepoint.
 * @param {string} text
 * @param {number} maxBytes
 * @returns {string}
 */
export function sliceTextToUtf8ByteLimit(text, maxBytes) {
  if (maxBytes <= 0 || !text) {
    return '';
  }
  if (Buffer.byteLength(text, 'utf8') <= maxBytes) {
    return text;
  }

  const lines = text.split('\n');
  const kept = [];
  let runningBytes = 0;

  for (const line of lines) {
    const candidate = kept.length === 0 ? line : `\n${line}`;
    const candidateBytes = Buffer.byteLength(candidate, 'utf8');
    if (runningBytes + candidateBytes <= maxBytes) {
      kept.push(line);
      runningBytes += candidateBytes;
      continue;
    }

    if (kept.length === 0) {
      // Single line exceeds maxBytes: truncate safely by Unicode codepoints.
      let partial = '';
      for (const ch of line) {
        const chBytes = Buffer.byteLength(ch, 'utf8');
        if (Buffer.byteLength(partial, 'utf8') + chBytes > maxBytes) {
          break;
        }
        partial += ch;
      }
      return partial;
    }
    break;
  }

  return kept.join('\n');
}

/**
 * Parses a unified diff string into structured files, hunks, and exact line-number indices.
 * Returns a structured SCHEMA_VALIDATION_ERROR object on empty/malformed non-diff input.
 * @param {unknown} rawDiffText
 */
export function parseUnifiedDiff(rawDiffText) {
  if (typeof rawDiffText !== 'string' || !rawDiffText.trim()) {
    return {
      ok: false,
      error: {
        code: 'SCHEMA_VALIDATION_ERROR',
        message: 'Diff text must be a non-empty unified diff string.',
        retryHint: 'Provide a valid unified git diff containing file headers and @@ hunks.',
        details: [{ path: 'diffText', message: 'Expected non-empty unified diff string.' }],
      },
    };
  }

  const normalizedNewlines = normalizePastedDiffText(rawDiffText);
  const lines = normalizedNewlines.split('\n');

  // Drop trailing empty line caused by final newline so hunk line counts remain exact.
  if (lines.length > 0 && lines[lines.length - 1] === '') {
    lines.pop();
  }

  const sections = splitIntoFileSections(lines);
  const parsedFiles = [];

  for (const section of sections) {
    const hasDiffMarker = section.some(
      (l) =>
        l.startsWith('diff --git ') ||
        l.startsWith('--- ') ||
        l.startsWith('+++ ') ||
        l.startsWith('@@ ') ||
        l === 'GIT binary patch' ||
        /^Binary files .+ differ$/.test(l)
    );
    if (!hasDiffMarker) {
      continue;
    }
    const parsedFile = parseFileSection(section);
    if (parsedFile.filePath) {
      parsedFiles.push(parsedFile);
    }
  }

  if (parsedFiles.length === 0) {
    return {
      ok: false,
      error: {
        code: 'SCHEMA_VALIDATION_ERROR',
        message: 'Input does not appear to be a valid unified diff (no file headers or hunks detected).',
        retryHint: 'Provide output from `git diff` containing `diff --git` or `---`/`+++` and `@@` hunks.',
        details: [{ path: 'diffText', message: 'No unified diff sections parsed.' }],
      },
    };
  }

  return {
    ok: true,
    originalBytes: Buffer.byteLength(rawDiffText, 'utf8'),
    files: parsedFiles,
  };
}

/**
 * Truncates an array of sanitized parsed file blocks to fit within a UTF-8 byte ceiling.
 * Returns { diffText, files, truncated, omittedFiles, diffBytes }.
 * @param {Array<ReturnType<typeof parseFileSection>>} sanitizedFiles
 * @param {number} maxBytes
 */
export function truncateDiffFilesToByteLimit(sanitizedFiles, maxBytes) {
  const includedBlocks = [];
  const includedFiles = [];
  const omittedFiles = [];
  let runningBytes = 0;
  let truncated = false;

  for (let i = 0; i < sanitizedFiles.length; i += 1) {
    const file = sanitizedFiles[i];
    const blockText = file.rawText;
    const prefix = includedBlocks.length === 0 ? '' : '\n';
    const candidateBytes = Buffer.byteLength(prefix + blockText, 'utf8');

    if (!truncated && runningBytes + candidateBytes <= maxBytes) {
      includedBlocks.push(blockText);
      includedFiles.push(file);
      runningBytes += candidateBytes;
      continue;
    }

    truncated = true;

    // If even the very first file exceeds maxBytes, slice on line boundaries so diffText stays non-empty if possible.
    if (i === 0 && maxBytes > 0) {
      const sliced = sliceTextToUtf8ByteLimit(blockText, maxBytes);
      if (sliced) {
        const slicedParsed = parseUnifiedDiff(sliced);
        if (slicedParsed.ok && slicedParsed.files.length > 0) {
          includedBlocks.push(sliced);
          includedFiles.push(slicedParsed.files[0]);
          runningBytes = Buffer.byteLength(sliced, 'utf8');
        }
      }
    }

    omittedFiles.push({
      path: file.filePath,
      addedLines: file.addedLineCount,
    });
  }

  const diffText = includedBlocks.join('\n');
  return {
    diffText,
    files: includedFiles,
    truncated,
    omittedFiles,
    diffBytes: Buffer.byteLength(diffText, 'utf8'),
  };
}

/**
 * Converts parsed files into Spec §2.2 StagedFileSummary[] objects.
 * @param {Array<ReturnType<typeof parseFileSection>>} files
 */
export function toStagedFileSummaries(files) {
  return files.map((file) => ({
    filePath: file.filePath,
    addedLineCount: file.addedLineCount,
    removedLineCount: file.removedLineCount,
  }));
}

/**
 * Unified Diff Staging Pipeline (Spec §2.2, §3.2, Constitution §3):
 * - Parses unified diff
 * - Strips lockfiles, binary file blocks, and minified/single-line bloat hunks
 * - Caps sanitized diffText (and full StagedDiff payload) within 180 KiB (184,320 UTF-8 bytes)
 * @param {{ issueKey: string, diffText: string, source?: 'manual_paste' | 'demo_scenario' | 'mcp_ide' | 'bitbucket_push' | 'bitbucket_pipeline', stagedBy?: string | null, stagedAt?: string, maxStorageBytes?: number, bitbucketProvenance?: any | null }} input
 */
export function stageUnifiedDiff(input) {
  const issueKey = normalizeIssueKey(input?.issueKey);
  if (!issueKey) {
    return {
      ok: false,
      error: {
        code: 'SCHEMA_VALIDATION_ERROR',
        message: 'issueKey is required when staging a diff.',
        retryHint: 'Provide a valid Jira issueKey (e.g., PROJ-123).',
        details: [{ path: 'issueKey', message: 'Expected non-empty issueKey.' }],
      },
    };
  }

  const parsed = parseUnifiedDiff(input?.diffText);
  if (!parsed.ok) {
    return parsed;
  }

  const strippedFiles = [];
  const strippedSeen = new Set();
  const survivingFiles = [];

  for (const file of parsed.files) {
    const shouldStrip =
      file.isBinary ||
      isLockfilePath(file.filePath) ||
      isMinifiedOrBloatFile(file.filePath, file.hunks);

    if (shouldStrip) {
      if (file.filePath && !strippedSeen.has(file.filePath)) {
        strippedSeen.add(file.filePath);
        strippedFiles.push(file.filePath);
      }
      continue;
    }

    survivingFiles.push(file);
  }

  const maxStorageBytes = input?.maxStorageBytes ?? DEFAULT_STORAGE_DIFF_CAP_BYTES;
  const targetJsonBytes = Math.min(maxStorageBytes, KVS_SAFE_PAYLOAD_BYTES);
  const source = input?.source ?? 'manual_paste';
  const stagedAt = input?.stagedAt ?? new Date().toISOString();
  const stagedBy = input?.stagedBy ?? null;
  const bitbucketProvenance =
    (source === 'bitbucket_push' || source === 'bitbucket_pipeline') &&
    input?.bitbucketProvenance &&
    typeof input.bitbucketProvenance === 'object'
      ? input.bitbucketProvenance
      : null;

  const buildRecord = (capped) => ({
    issueKey,
    source,
    stagedAt,
    stagedBy,
    diffText: capped.diffText,
    files: toStagedFileSummaries(capped.files),
    originalBytes: parsed.originalBytes,
    storedBytes: Buffer.byteLength(capped.diffText, 'utf8'),
    truncated: capped.truncated,
    strippedFiles,
    omittedFiles: capped.omittedFiles,
    ...(bitbucketProvenance ? { bitbucketProvenance } : {}),
  });

  // Start with a conservative diffText budget and tighten if JSON escaping or omittedFiles metadata pushes the serialized JSON over targetJsonBytes.
  const emptyRecordBytes = Buffer.byteLength(
    JSON.stringify(
      buildRecord({ diffText: '', files: [], truncated: false, omittedFiles: [] })
    ),
    'utf8'
  );
  let diffBudget = Math.max(0, targetJsonBytes - emptyRecordBytes);
  let capped = truncateDiffFilesToByteLimit(survivingFiles, diffBudget);
  let stagedDiff = buildRecord(capped);

  for (let attempt = 0; attempt < 6; attempt += 1) {
    const serializedBytes = Buffer.byteLength(JSON.stringify(stagedDiff), 'utf8');
    if (serializedBytes <= targetJsonBytes || diffBudget === 0) {
      break;
    }
    const excess = serializedBytes - targetJsonBytes;
    diffBudget = Math.max(0, diffBudget - excess - 256);
    capped = truncateDiffFilesToByteLimit(survivingFiles, diffBudget);
    stagedDiff = buildRecord(capped);
  }

  return {
    ok: true,
    stagedDiff,
    parsedFiles: capped.files,
  };
}

/**
 * Formats a StagedDiff (or raw diffText) into the compact single-shot agent response (~10-16 KiB ceiling).
 * Never truncates silently: returns { truncated, omittedFiles: [{ path, addedLines }], ... }.
 * @param {{ issueKey: string, source?: string, stagedAt?: string, diffText: string, truncated?: boolean, omittedFiles?: Array<{ path: string, addedLines: number }> }} stagedDiff
 * @param {{ maxBytes?: number }} [options]
 */
export function formatAgentStagedDiff(stagedDiff, options = {}) {
  const maxBytes = options.maxBytes ?? DEFAULT_AGENT_DIFF_CAP_BYTES;
  const issueKey = normalizeIssueKey(stagedDiff?.issueKey);

  if (typeof stagedDiff?.diffText !== 'string' || !stagedDiff.diffText.trim()) {
    return {
      ok: true,
      issueKey,
      source: stagedDiff?.source ?? 'manual_paste',
      stagedAt: stagedDiff?.stagedAt ?? null,
      files: [],
      diffText: '',
      truncated: Boolean(stagedDiff?.truncated),
      omittedFiles: Array.isArray(stagedDiff?.omittedFiles) ? stagedDiff.omittedFiles : [],
      diffBytes: 0,
    };
  }

  const parsed = parseUnifiedDiff(stagedDiff.diffText);
  if (!parsed.ok) {
    return parsed;
  }

  const capped = truncateDiffFilesToByteLimit(parsed.files, maxBytes);
  const priorOmitted = Array.isArray(stagedDiff.omittedFiles) ? stagedDiff.omittedFiles : [];
  const mergedOmitted = [...capped.omittedFiles];
  const seenOmitted = new Set(mergedOmitted.map((item) => item.path));

  for (const prev of priorOmitted) {
    if (prev?.path && !seenOmitted.has(prev.path)) {
      seenOmitted.add(prev.path);
      mergedOmitted.push(prev);
    }
  }

  return {
    ok: true,
    issueKey,
    source: stagedDiff.source ?? 'manual_paste',
    stagedAt: stagedDiff.stagedAt ?? null,
    files: toStagedFileSummaries(capped.files),
    diffText: capped.diffText,
    truncated: capped.truncated || Boolean(stagedDiff.truncated),
    omittedFiles: mergedOmitted,
    diffBytes: capped.diffBytes,
  };
}
