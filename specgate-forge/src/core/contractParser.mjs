/**
 * Deterministic Spec Contract Extractor, Confluence XHTML / Jira ADF / RemoteLink Parser,
 * Deduplicator, 15-Item Active Cap, and Contract Edit/Merge Helpers.
 * Pure Node/ESM module with zero @forge/* imports.
 */

import { normalizeIssueKey } from './kvsGuard.mjs';

export const MAX_ACTIVE_SPEC_ITEMS = 15;

export const CATEGORY_PREFIXES = {
  requirement: 'REQ',
  constraint: 'CON',
  edge_case: 'EDGE',
  out_of_scope: 'OOS',
};

const SECTION_HEADING_MAP = new Map([
  ['requirements', 'requirement'],
  ['requirement', 'requirement'],
  ['acceptance criteria', 'requirement'],
  ['functional requirements', 'requirement'],
  ['scope', 'requirement'],
  ['in scope', 'requirement'],
  ['constraints', 'constraint'],
  ['constraint', 'constraint'],
  ['non-functional requirements', 'constraint'],
  ['technical constraints', 'constraint'],
  ['security', 'constraint'],
  ['performance', 'constraint'],
  ['decision', 'constraint'],
  ['consequences', 'constraint'],
  ['edge cases', 'edge_case'],
  ['edge case', 'edge_case'],
  ['error handling', 'edge_case'],
  ['failure modes', 'edge_case'],
  ['boundary conditions', 'edge_case'],
  ['out of scope', 'out_of_scope'],
  ['non-goals', 'out_of_scope'],
  ['excluded', 'out_of_scope'],
  ['not included', 'out_of_scope'],
]);

const INLINE_OVERRIDE_REGEX =
  /^(?:\[(requirement|constraint|edge\s*case|out\s*of\s*scope)\]|(requirement|constraint|edge\s*case|out\s*of\s*scope):)\s*/i;

/**
 * Decodes standard HTML/XML named and numeric entities.
 * @param {string} text
 * @returns {string}
 */
export function decodeHtmlEntities(text) {
  if (typeof text !== 'string' || !text) {
    return '';
  }
  const named = {
    amp: '&',
    lt: '<',
    gt: '>',
    quot: '"',
    apos: "'",
    nbsp: ' ',
    ndash: '-',
    mdash: '--',
    rsquo: "'",
    lsquo: "'",
    rdquo: '"',
    ldquo: '"',
  };

  return text.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, (full, entity) => {
    if (entity.startsWith('#x') || entity.startsWith('#X')) {
      const code = Number.parseInt(entity.slice(2), 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : full;
    }
    if (entity.startsWith('#')) {
      const code = Number.parseInt(entity.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : full;
    }
    const lower = entity.toLowerCase();
    return Object.prototype.hasOwnProperty.call(named, lower) ? named[lower] : full;
  });
}

/**
 * Strips HTML tags and normalizes inline whitespace.
 * @param {string} html
 * @returns {string}
 */
function stripHtmlToText(html) {
  if (typeof html !== 'string' || !html) {
    return '';
  }
  const withBreaks = html
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(?:p|div|li|tr)>/gi, '\n')
    .replace(/<[^>]+>/g, '');
  return decodeHtmlEntities(withBreaks)
    .split('\n')
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .join('\n')
    .trim();
}

/**
 * Normalizes a heading string and maps it to a SpecItem category + Consequences flag.
 * @param {string} rawHeading
 * @returns {{ category: 'requirement' | 'constraint' | 'edge_case' | 'out_of_scope', isConsequences: boolean } | null}
 */
export function mapHeadingToCategory(rawHeading) {
  if (typeof rawHeading !== 'string') {
    return null;
  }
  const cleaned = rawHeading
    .replace(/^#{1,6}\s+/, '')
    .replace(/^\*{1,2}|\*{1,2}$/g, '')
    .replace(/^_{1,2}|_{1,2}$/g, '')
    .replace(/:\s*$/, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();

  const category = SECTION_HEADING_MAP.get(cleaned);
  if (!category) {
    return null;
  }
  return {
    category,
    isConsequences: cleaned === 'consequences',
  };
}

/**
 * Applies inline category prefix overrides (e.g. `[Edge Case] ...`, `Constraint: ...`).
 * @param {string} rawText
 * @param {'requirement' | 'constraint' | 'edge_case' | 'out_of_scope' | null} fallbackCategory
 * @returns {{ category: 'requirement' | 'constraint' | 'edge_case' | 'out_of_scope', text: string, hasOverride: boolean } | null}
 */
export function applyInlineCategoryOverride(rawText, fallbackCategory) {
  const trimmed = typeof rawText === 'string' ? rawText.trim() : '';
  if (!trimmed) {
    return null;
  }

  const match = trimmed.match(INLINE_OVERRIDE_REGEX);
  if (match) {
    const tag = (match[1] || match[2] || '').toLowerCase().replace(/\s+/g, ' ').trim();
    const mapped =
      tag === 'constraint'
        ? 'constraint'
        : tag === 'edge case'
          ? 'edge_case'
          : tag === 'out of scope'
            ? 'out_of_scope'
            : 'requirement';
    const text = trimmed.slice(match[0].length).trim();
    if (!text) {
      return null;
    }
    return { category: mapped, text, hasOverride: true };
  }

  if (!fallbackCategory) {
    return null;
  }
  return { category: fallbackCategory, text: trimmed, hasOverride: false };
}

/**
 * Generates a concise item title from a full description.
 * @param {string} description
 * @returns {string}
 */
export function buildItemTitle(description) {
  const firstLine = (description || '').split('\n')[0].replace(/`/g, '').replace(/\s+/g, ' ').trim();
  if (firstLine.length <= 72) {
    return firstLine.replace(/[.:;]+$/, '');
  }
  const sentenceEnd = firstLine.search(/[.;](\s|$)/);
  if (sentenceEnd > 12 && sentenceEnd <= 72) {
    return firstLine.slice(0, sentenceEnd).trim();
  }
  return `${firstLine.slice(0, 69).trim()}...`;
}

/**
 * Parses markdown/plain-text lines within an optional active section context.
 * @param {string} rawText
 * @param {{ initialSection?: { category: string, isConsequences: boolean } | null, allowHeadings?: boolean }} [options]
 */
function parseStructuredPlainText(rawText, options = {}) {
  const allowHeadings = options.allowHeadings !== false;
  let activeSection = options.initialSection ?? null;
  let sawRecognizedHeading = Boolean(activeSection);
  const extracted = [];

  const flushSectionBlock = (section, listItems, paragraphs) => {
    const itemsToEmit = listItems.length > 0 ? listItems : paragraphs;
    for (const rawItem of itemsToEmit) {
      const resolved = applyInlineCategoryOverride(rawItem, section ? section.category : null);
      if (!resolved) {
        continue;
      }
      extracted.push({
        category: resolved.category,
        description: resolved.text,
        isConsequences: Boolean(section?.isConsequences && !resolved.hasOverride),
        fromList: listItems.length > 0,
      });
    }
  };

  let currentListItems = [];
  let currentParagraphs = [];

  const lines = String(rawText || '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .split('\n');

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) {
      continue;
    }

    if (allowHeadings) {
      const mdHeadingMatch = line.match(/^#{1,6}\s+(.+)$/);
      const boldLabelMatch = line.match(/^(?:\*\*|__)([^*_]+?):?(?:\*\*|__):?\s*$/);
      const colonLabelMatch = line.match(/^([A-Za-z][A-Za-z\s-]{2,32}):\s*$/);

      const candidateHeading =
        mdHeadingMatch?.[1] || boldLabelMatch?.[1] || colonLabelMatch?.[1] || null;
      if (candidateHeading) {
        flushSectionBlock(activeSection, currentListItems, currentParagraphs);
        currentListItems = [];
        currentParagraphs = [];
        const mapped = mapHeadingToCategory(candidateHeading);
        activeSection = mapped;
        if (mapped) {
          sawRecognizedHeading = true;
        }
        continue;
      }
    }

    const bulletMatch = line.match(/^(?:[-*•]|\d+[.)]|\[\s?[xX ]?\])\s+(.+)$/);
    if (bulletMatch) {
      currentListItems.push(bulletMatch[1].trim());
      continue;
    }

    currentParagraphs.push(line);
  }

  flushSectionBlock(activeSection, currentListItems, currentParagraphs);

  return {
    items: extracted,
    sawRecognizedHeading,
  };
}

/**
 * Extracts text from a Jira ADF node tree cleanly.
 * @param {any} node
 * @returns {string}
 */
function extractTextFromAdfNode(node) {
  if (!node || typeof node !== 'object') {
    return '';
  }
  if (node.type === 'text') {
    return typeof node.text === 'string' ? node.text : '';
  }
  if (node.type === 'hardBreak') {
    return '\n';
  }
  if (node.type === 'inlineCard' || node.type === 'blockCard') {
    return node.attrs?.url || '';
  }
  if (node.type === 'mention' || node.type === 'status') {
    return node.attrs?.text || '';
  }
  if (!Array.isArray(node.content)) {
    return '';
  }

  if (node.type === 'paragraph' || node.type === 'heading') {
    return node.content
      .map((child) => extractTextFromAdfNode(child))
      .join('')
      .replace(/[ \t]+\n/g, '\n')
      .trim();
  }

  return node.content
    .map((child) => extractTextFromAdfNode(child))
    .filter((text) => text.length > 0)
    .join('\n')
    .trim();
}

/**
 * Checks whether an ADF paragraph is purely a bold/colon section label.
 * @param {any} node
 * @returns {string | null}
 */
function extractAdfLabelHeading(node) {
  if (!node || node.type !== 'paragraph' || !Array.isArray(node.content)) {
    return null;
  }
  const nonEmptyChildren = node.content.filter(
    (c) => !(c.type === 'text' && (!c.text || !c.text.trim()))
  );
  if (nonEmptyChildren.length === 1 && nonEmptyChildren[0].type === 'text') {
    const child = nonEmptyChildren[0];
    const hasStrong = Array.isArray(child.marks) && child.marks.some((m) => m.type === 'strong');
    const text = (child.text || '').trim();
    if (hasStrong || /^[A-Za-z][A-Za-z\s-]{2,32}:$/.test(text)) {
      return text;
    }
  }
  return null;
}

/**
 * Parses a Jira issue (REST v3 ADF description or string description) into raw extracted items.
 * Implements §3.1.1 rules including unheaded Jira issue fallback.
 * @param {any} jiraIssue
 * @returns {{ source: { sourceId: string, sourceType: 'jira_issue', title: string, url: string | null }, rawItems: Array<{ category: string, description: string, isConsequences: boolean }> }}
 */
export function parseJiraIssue(jiraIssue) {
  const issueKey = normalizeIssueKey(jiraIssue?.key ?? jiraIssue?.issueKey ?? 'ISSUE');
  const summary =
    typeof jiraIssue?.fields?.summary === 'string'
      ? jiraIssue.fields.summary.trim()
      : typeof jiraIssue?.summary === 'string'
        ? jiraIssue.summary.trim()
        : '';
  const description = jiraIssue?.fields?.description ?? jiraIssue?.description ?? null;

  const browseUrl =
    typeof jiraIssue?.self === 'string' && /^https?:\/\/[^/]+\/rest\/api\/\d+\/issue\//i.test(jiraIssue.self)
      ? `${jiraIssue.self.replace(/\/rest\/api\/\d+\/issue\/.*$/i, '')}/browse/${issueKey}`
      : typeof jiraIssue?.self === 'string'
        ? jiraIssue.self
        : null;

  const source = {
    sourceId: issueKey || 'JIRA-ISSUE',
    sourceType: 'jira_issue',
    title: summary ? `${issueKey}: ${summary}` : issueKey,
    url: browseUrl,
  };

  if (typeof description === 'string') {
    const trimmedDesc = description.trim();
    if (!trimmedDesc) {
      return {
        source,
        rawItems: summary
          ? [{ category: 'requirement', description: summary, isConsequences: false }]
          : [],
      };
    }

    const parsed = parseStructuredPlainText(trimmedDesc);
    if (parsed.sawRecognizedHeading && parsed.items.length > 0) {
      return { source, rawItems: parsed.items };
    }

    // Unheaded Jira issue fallback
    const unheaded = parseStructuredPlainText(trimmedDesc, {
      initialSection: { category: 'requirement', isConsequences: false },
      allowHeadings: false,
    });
    if (unheaded.items.some((item) => item.fromList)) {
      return {
        source,
        rawItems: unheaded.items.filter((item) => item.fromList),
      };
    }
    const combinedFallback = summary ? `${summary} — ${trimmedDesc}` : trimmedDesc;
    return {
      source,
      rawItems: [{ category: 'requirement', description: combinedFallback, isConsequences: false }],
    };
  }

  if (!description || description.type !== 'doc' || !Array.isArray(description.content)) {
    return {
      source,
      rawItems: summary
        ? [{ category: 'requirement', description: summary, isConsequences: false }]
        : [],
    };
  }

  let activeSection = null;
  let sawRecognizedHeading = false;
  let sectionListItems = [];
  let sectionParagraphs = [];
  const headedItems = [];
  const unheadedListItems = [];
  const unheadedParagraphs = [];

  const flushAdfSection = () => {
    if (!activeSection) {
      // Capture items with explicit inline overrides even outside mapped headings.
      const candidates = sectionListItems.length > 0 ? sectionListItems : sectionParagraphs;
      for (const candidate of candidates) {
        const override = applyInlineCategoryOverride(candidate, null);
        if (override) {
          headedItems.push({
            category: override.category,
            description: override.text,
            isConsequences: false,
          });
        }
      }
    } else {
      const candidates = sectionListItems.length > 0 ? sectionListItems : sectionParagraphs;
      for (const candidate of candidates) {
        const resolved = applyInlineCategoryOverride(candidate, activeSection.category);
        if (resolved) {
          headedItems.push({
            category: resolved.category,
            description: resolved.text,
            isConsequences: Boolean(activeSection.isConsequences && !resolved.hasOverride),
          });
        }
      }
    }
    sectionListItems = [];
    sectionParagraphs = [];
  };

  for (const node of description.content) {
    if (!node || typeof node !== 'object') {
      continue;
    }

    if (node.type === 'heading') {
      flushAdfSection();
      const headingText = extractTextFromAdfNode(node);
      const mapped = mapHeadingToCategory(headingText);
      activeSection = mapped;
      if (mapped) {
        sawRecognizedHeading = true;
      }
      continue;
    }

    if (node.type === 'paragraph') {
      const labelCandidate = extractAdfLabelHeading(node);
      const mappedLabel = labelCandidate ? mapHeadingToCategory(labelCandidate) : null;
      if (mappedLabel) {
        flushAdfSection();
        activeSection = mappedLabel;
        sawRecognizedHeading = true;
        continue;
      }

      const text = extractTextFromAdfNode(node);
      if (!text) {
        continue;
      }

      // Handle plain-text labels/bullets packed into a single ADF paragraph via hardBreak (`\n`).
      if (text.includes('\n')) {
        const subLines = text.split('\n');
        for (const rawSubLine of subLines) {
          const line = rawSubLine.trim();
          if (!line) {
            continue;
          }

          const mdHeadingMatch = line.match(/^#{1,6}\s+(.+)$/);
          const boldLabelMatch = line.match(/^(?:\*\*|__)([^*_]+?):?(?:\*\*|__):?\s*$/);
          const colonLabelMatch = line.match(/^([A-Za-z][A-Za-z\s-]{2,32}):\s*$/);
          const candidateHeading =
            mdHeadingMatch?.[1] || boldLabelMatch?.[1] || colonLabelMatch?.[1] || null;
          if (candidateHeading) {
            const mappedSub = mapHeadingToCategory(candidateHeading);
            if (mappedSub) {
              flushAdfSection();
              activeSection = mappedSub;
              sawRecognizedHeading = true;
              continue;
            }
          }

          const bulletMatch = line.match(/^(?:[-*•]|\d+[.)]|\[\s?[xX ]?\])\s+(.+)$/);
          if (bulletMatch) {
            const itemText = bulletMatch[1].trim();
            if (itemText) {
              sectionListItems.push(itemText);
              if (!sawRecognizedHeading) {
                unheadedListItems.push(itemText);
              }
            }
            continue;
          }

          sectionParagraphs.push(line);
          if (!sawRecognizedHeading) {
            unheadedParagraphs.push(line);
          }
        }
        continue;
      }

      sectionParagraphs.push(text);
      if (!sawRecognizedHeading) {
        unheadedParagraphs.push(text);
      }
      continue;
    }

    if (node.type === 'bulletList' || node.type === 'orderedList' || node.type === 'taskList') {
      const children = Array.isArray(node.content) ? node.content : [];
      for (const itemNode of children) {
        const text = extractTextFromAdfNode(itemNode);
        if (text) {
          sectionListItems.push(text);
          if (!sawRecognizedHeading) {
            unheadedListItems.push(text);
          }
        }
      }
      continue;
    }

    if (node.type === 'codeBlock') {
      const codeText = extractTextFromAdfNode(node);
      if (codeText) {
        const parsedCode = parseStructuredPlainText(codeText, {
          initialSection: activeSection,
          allowHeadings: false,
        });
        for (const item of parsedCode.items) {
          sectionListItems.push(item.description);
        }
      }
      continue;
    }

    if (node.type === 'table' && Array.isArray(node.content)) {
      for (const row of node.content) {
        if (!row || !Array.isArray(row.content)) {
          continue;
        }
        const hasDataCell = row.content.some((cell) => cell.type === 'tableCell');
        if (!hasDataCell) {
          continue;
        }
        const cells = row.content
          .map((cell) => extractTextFromAdfNode(cell))
          .filter(Boolean);
        if (cells.length > 0) {
          const rowText = cells.join(': ');
          sectionListItems.push(rowText);
          if (!sawRecognizedHeading) {
            unheadedListItems.push(rowText);
          }
        }
      }
      continue;
    }

    if (node.type === 'blockquote' || node.type === 'panel') {
      const innerText = extractTextFromAdfNode(node);
      if (innerText) {
        sectionParagraphs.push(innerText);
        if (!sawRecognizedHeading) {
          unheadedParagraphs.push(innerText);
        }
      }
    }
  }

  flushAdfSection();

  if (sawRecognizedHeading) {
    return { source, rawItems: headedItems };
  }

  // Unheaded Jira issue fallback (§3.1.1 Rule 5)
  if (unheadedListItems.length > 0) {
    const rawItems = unheadedListItems
      .map((line) => applyInlineCategoryOverride(line, 'requirement'))
      .filter(Boolean)
      .map((resolved) => ({
        category: resolved.category,
        description: resolved.text,
        isConsequences: false,
      }));
    return { source, rawItems };
  }

  const bodyText = unheadedParagraphs.join(' ').trim();
  const fallbackDescription =
    summary && bodyText ? `${summary} — ${bodyText}` : summary || bodyText;

  return {
    source,
    rawItems: fallbackDescription
      ? [{ category: 'requirement', description: fallbackDescription, isConsequences: false }]
      : [],
  };
}

/**
 * Extracts explicit Confluence page references from Jira `/remotelink` payloads.
 * @param {unknown} remoteLinks
 * @returns {Array<{ pageId: string, title: string, url: string | null, globalId: string | null, relationship: string | null, sourceType: 'confluence_explicit' }>}
 */
export function parseJiraRemoteLinks(remoteLinks) {
  const results = [];
  const seen = new Set();

  for (const link of Array.isArray(remoteLinks) ? remoteLinks : []) {
    if (!link || typeof link !== 'object') {
      continue;
    }
    const globalId = typeof link.globalId === 'string' ? link.globalId : '';
    const url = typeof link.object?.url === 'string' ? link.object.url : '';
    const appType = typeof link.application?.type === 'string' ? link.application.type : '';

    const candidates = [globalId, url];
    let pageId = null;
    for (const raw of candidates) {
      if (!raw) {
        continue;
      }
      const queryMatch = raw.match(/(?:^|[?&])pageId=(\d+)/i);
      const pathMatch = raw.match(/\/pages\/(\d+)(?:[/?#]|$)/i);
      pageId = queryMatch?.[1] || pathMatch?.[1] || null;
      if (pageId) {
        break;
      }
    }

    if (!pageId) {
      continue;
    }
    if (appType && !appType.includes('confluence') && !url.includes('/wiki')) {
      continue;
    }
    if (seen.has(pageId)) {
      continue;
    }
    seen.add(pageId);

    results.push({
      pageId,
      title: typeof link.object?.title === 'string' ? link.object.title.trim() : `Confluence Page ${pageId}`,
      url: url || null,
      globalId: globalId || null,
      relationship: typeof link.relationship === 'string' ? link.relationship : null,
      sourceType: 'confluence_explicit',
    });
  }

  return results;
}

/**
 * Finds the matching closing tag index, handling nested tags of the same name.
 * @param {string} xml
 * @param {number} afterOpenIndex
 * @param {string} tagName
 * @returns {{ innerHtml: string, endIndex: number } | null}
 */
function findBalancedTagContent(xml, afterOpenIndex, tagName) {
  const escaped = tagName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const tokenRegex = new RegExp(`<(\/?)${escaped}(?:\\s[^>]*?)?(\/?)>`, 'gi');
  tokenRegex.lastIndex = afterOpenIndex;

  let depth = 1;
  let match;
  while ((match = tokenRegex.exec(xml)) !== null) {
    const isClosing = match[1] === '/';
    const isSelfClosing = match[2] === '/';
    if (isSelfClosing) {
      continue;
    }
    if (isClosing) {
      depth -= 1;
      if (depth === 0) {
        return {
          innerHtml: xml.slice(afterOpenIndex, match.index),
          endIndex: tokenRegex.lastIndex,
        };
      }
    } else {
      depth += 1;
    }
  }

  return null;
}

/**
 * Extracts all direct/nested list items from <ul>/<ol> or <ac:task-list> HTML fragments.
 * @param {string} fragment
 * @param {'li' | 'task'} mode
 * @returns {string[]}
 */
function extractListFragmentItems(fragment, mode) {
  const items = [];
  if (mode === 'li') {
    const liRegex = /<li(?:\s[^>]*)?>/gi;
    let match;
    while ((match = liRegex.exec(fragment)) !== null) {
      const closed = findBalancedTagContent(fragment, liRegex.lastIndex, 'li');
      if (closed) {
        const text = stripHtmlToText(closed.innerHtml);
        if (text) {
          items.push(text);
        }
        liRegex.lastIndex = closed.endIndex;
      }
    }
    return items;
  }

  // Confluence <ac:task-list> -> <ac:task> -> <ac:task-body>
  const taskRegex = /<ac:task(?:\s[^>]*)?>/gi;
  let taskMatch;
  while ((taskMatch = taskRegex.exec(fragment)) !== null) {
    const closed = findBalancedTagContent(fragment, taskRegex.lastIndex, 'ac:task');
    if (closed) {
      const bodyMatch = closed.innerHtml.match(/<ac:task-body(?:\s[^>]*)?>([\s\S]*?)<\/ac:task-body>/i);
      const rawBody = bodyMatch ? bodyMatch[1] : closed.innerHtml;
      const text = stripHtmlToText(rawBody);
      if (text) {
        items.push(text);
      }
      taskRegex.lastIndex = closed.endIndex;
    }
  }
  return items;
}

/**
 * Extracts requirement rows from a Confluence <table> fragment.
 * Skips pure header rows (<th> only).
 * @param {string} tableInnerHtml
 * @returns {string[]}
 */
function extractTableFragmentRows(tableInnerHtml) {
  const rows = [];
  const trRegex = /<tr(?:\s[^>]*)?>/gi;
  let trMatch;
  while ((trMatch = trRegex.exec(tableInnerHtml)) !== null) {
    const closedTr = findBalancedTagContent(tableInnerHtml, trRegex.lastIndex, 'tr');
    if (!closedTr) {
      continue;
    }
    trRegex.lastIndex = closedTr.endIndex;

    const hasTd = /<td(?:\s|>)/i.test(closedTr.innerHtml);
    if (!hasTd) {
      continue;
    }

    const cellTexts = [];
    const cellRegex = /<(td|th)(?:\s[^>]*)?>/gi;
    let cellMatch;
    while ((cellMatch = cellRegex.exec(closedTr.innerHtml)) !== null) {
      const tag = cellMatch[1];
      const closedCell = findBalancedTagContent(closedTr.innerHtml, cellRegex.lastIndex, tag);
      if (closedCell) {
        const text = stripHtmlToText(closedCell.innerHtml);
        if (text) {
          cellTexts.push(text);
        }
        cellRegex.lastIndex = closedCell.endIndex;
      }
    }

    if (cellTexts.length > 0) {
      rows.push(cellTexts.join(': '));
    }
  }
  return rows;
}

/**
 * Extracts plain text from `<ac:structured-macro ac:name="code">` bodies (handling CDATA).
 * @param {string} macroInnerHtml
 * @returns {string}
 */
function extractCodeMacroPlainText(macroInnerHtml) {
  const bodyMatch = macroInnerHtml.match(
    /<ac:plain-text-body(?:\s[^>]*)?>([\s\S]*?)<\/ac:plain-text-body>/i
  );
  if (!bodyMatch) {
    return '';
  }
  let inner = bodyMatch[1].trim();
  const cdataMatch = inner.match(/^<!\[CDATA\[([\s\S]*?)\]\]>$/);
  if (cdataMatch) {
    inner = cdataMatch[1];
  } else {
    inner = decodeHtmlEntities(inner);
  }
  return inner.trim();
}

/**
 * Parses Confluence Storage Format XHTML into raw categorized items.
 * Handles BOTH Spike 1.8 code-macro CDATA blocks following `<h2>` AND standard
 * `<ul><li>`, `<ol><li>`, `<p>`, `<table>`, and `<ac:task-list>` tags.
 * @param {string} xhtml
 * @returns {Array<{ category: string, description: string, isConsequences: boolean }>}
 */
export function parseConfluenceStorageXhtml(xhtml) {
  if (typeof xhtml !== 'string' || !xhtml.trim()) {
    return [];
  }

  let activeSection = null;
  let sectionListItems = [];
  let sectionParagraphs = [];
  const extracted = [];

  const flushSection = () => {
    const candidates = sectionListItems.length > 0 ? sectionListItems : sectionParagraphs;
    for (const candidate of candidates) {
      const fallback = activeSection ? activeSection.category : null;
      const resolved = applyInlineCategoryOverride(candidate, fallback);
      if (!resolved) {
        continue;
      }
      extracted.push({
        category: resolved.category,
        description: resolved.text,
        isConsequences: Boolean(activeSection?.isConsequences && !resolved.hasOverride),
      });
    }
    sectionListItems = [];
    sectionParagraphs = [];
  };

  const blockStartRegex =
    /<(h[1-6]|ac:structured-macro|ul|ol|ac:task-list|table|p)(\s[^>]*?)?(\/?)>/gi;

  let pos = 0;
  while (pos < xhtml.length) {
    blockStartRegex.lastIndex = pos;
    const match = blockStartRegex.exec(xhtml);
    if (!match) {
      break;
    }

    const tagName = match[1].toLowerCase();
    const attrs = match[2] || '';
    const isSelfClosing = match[3] === '/';
    const afterOpen = blockStartRegex.lastIndex;

    if (isSelfClosing) {
      pos = afterOpen;
      continue;
    }

    if (/^h[1-6]$/.test(tagName)) {
      const closed = findBalancedTagContent(xhtml, afterOpen, tagName);
      if (!closed) {
        pos = afterOpen;
        continue;
      }
      flushSection();
      const headingText = stripHtmlToText(closed.innerHtml);
      activeSection = mapHeadingToCategory(headingText);
      pos = closed.endIndex;
      continue;
    }

    if (tagName === 'ac:structured-macro') {
      const closed = findBalancedTagContent(xhtml, afterOpen, 'ac:structured-macro');
      if (!closed) {
        pos = afterOpen;
        continue;
      }
      const isCodeMacro = /ac:name\s*=\s*["']code["']/i.test(attrs);
      if (isCodeMacro) {
        const plainText = extractCodeMacroPlainText(closed.innerHtml);
        if (plainText) {
          const parsedBlock = parseStructuredPlainText(plainText, {
            initialSection: activeSection,
            allowHeadings: true,
          });
          for (const item of parsedBlock.items) {
            if (item.fromList) {
              sectionListItems.push(item.description);
              // Preserve item category if inline override changed it.
              if (activeSection && item.category !== activeSection.category) {
                sectionListItems.pop();
                extracted.push({
                  category: item.category,
                  description: item.description,
                  isConsequences: item.isConsequences,
                });
              }
            } else {
              sectionParagraphs.push(item.description);
            }
          }
        }
        pos = closed.endIndex;
      } else {
        // Non-code macro (e.g. info/panel with rich-text-body): scan inside it!
        pos = afterOpen;
      }
      continue;
    }

    if (tagName === 'ul' || tagName === 'ol') {
      const closed = findBalancedTagContent(xhtml, afterOpen, tagName);
      if (!closed) {
        pos = afterOpen;
        continue;
      }
      const listItems = extractListFragmentItems(closed.innerHtml, 'li');
      sectionListItems.push(...listItems);
      pos = closed.endIndex;
      continue;
    }

    if (tagName === 'ac:task-list') {
      const closed = findBalancedTagContent(xhtml, afterOpen, 'ac:task-list');
      if (!closed) {
        pos = afterOpen;
        continue;
      }
      const taskItems = extractListFragmentItems(closed.innerHtml, 'task');
      sectionListItems.push(...taskItems);
      pos = closed.endIndex;
      continue;
    }

    if (tagName === 'table') {
      const closed = findBalancedTagContent(xhtml, afterOpen, 'table');
      if (!closed) {
        pos = afterOpen;
        continue;
      }
      const rows = extractTableFragmentRows(closed.innerHtml);
      sectionListItems.push(...rows);
      pos = closed.endIndex;
      continue;
    }

    if (tagName === 'p') {
      const closed = findBalancedTagContent(xhtml, afterOpen, 'p');
      if (!closed) {
        pos = afterOpen;
        continue;
      }
      const trimmedInner = closed.innerHtml.trim();
      const boldOnlyMatch = trimmedInner.match(/^<(?:strong|b)>([\s\S]*?)<\/(?:strong|b)>:?\s*$/i);
      const paragraphText = stripHtmlToText(trimmedInner);
      const labelMapped = boldOnlyMatch
        ? mapHeadingToCategory(stripHtmlToText(boldOnlyMatch[1]))
        : /^[A-Za-z][A-Za-z\s-]{2,32}:$/.test(paragraphText)
          ? mapHeadingToCategory(paragraphText)
          : null;

      if (labelMapped) {
        flushSection();
        activeSection = labelMapped;
      } else if (paragraphText) {
        sectionParagraphs.push(paragraphText);
      }
      pos = closed.endIndex;
      continue;
    }

    pos = afterOpen;
  }

  flushSection();
  return extracted;
}

/**
 * Extracts raw items and SpecSource metadata from a Confluence REST v2 page JSON or storage XHTML payload.
 * @param {any} pageInput
 * @returns {{ source: { sourceId: string, sourceType: string, title: string, url: string | null }, rawItems: Array<{ category: string, description: string, isConsequences: boolean }> }}
 */
export function parseConfluencePage(pageInput) {
  const sourceId = String(pageInput?.id ?? pageInput?.sourceId ?? 'confluence-page');
  const sourceType = pageInput?.sourceType || 'confluence_explicit';
  const title =
    typeof pageInput?.title === 'string' && pageInput.title.trim()
      ? pageInput.title.trim()
      : `Confluence Page ${sourceId}`;

  const base = pageInput?._links?.base || '';
  const webui = pageInput?._links?.webui || '';
  const url =
    typeof pageInput?.url === 'string'
      ? pageInput.url
      : base && webui
        ? `${base}${webui}`
        : null;

  const storageXhtml =
    pageInput?.body?.storage?.value ??
    pageInput?.storageXhtml ??
    pageInput?.xhtml ??
    '';

  const rawItems = parseConfluenceStorageXhtml(storageXhtml);
  return {
    source: { sourceId, sourceType, title, url },
    rawItems,
  };
}

/**
 * Builds a deterministic SpecContract from Jira issue + Confluence sources,
 * applying §3.1.1 deduplication, ADR Consequences default-disabled rule,
 * 15-item active cap, and monotonic nextSeq initialization.
 * @param {{ issueKey: string, jiraIssue?: any, confluencePages?: Array<any>, sources?: Array<any>, discoveryMode?: 'teamwork_graph' | 'fallback_cql' | 'explicit_only' | 'demo_scenario', discoveryDiagnostics?: any, updatedAt?: string, version?: number }} input
 */
export function extractSpecContract(input) {
  const issueKey = normalizeIssueKey(
    input?.issueKey ?? input?.jiraIssue?.key ?? input?.jiraIssue?.fields?.key ?? ''
  );
  const discoveryMode = input?.discoveryMode ?? 'explicit_only';
  const updatedAt = input?.updatedAt ?? new Date().toISOString();
  const version = typeof input?.version === 'number' && input.version >= 1 ? input.version : 1;

  const parsedSources = [];

  if (input?.jiraIssue) {
    parsedSources.push(parseJiraIssue(input.jiraIssue));
  }

  for (const page of Array.isArray(input?.confluencePages) ? input.confluencePages : []) {
    parsedSources.push(parseConfluencePage(page));
  }

  for (const src of Array.isArray(input?.sources) ? input.sources : []) {
    if (!src || typeof src !== 'object') {
      continue;
    }
    if (src.jiraIssue) {
      parsedSources.push(parseJiraIssue(src.jiraIssue));
    } else if (src.storageXhtml || src.xhtml || src.body?.storage?.value) {
      parsedSources.push(parseConfluencePage(src));
    } else if (typeof src.markdownText === 'string') {
      const parsedMd = parseStructuredPlainText(src.markdownText);
      parsedSources.push({
        source: {
          sourceId: String(src.sourceId || 'manual'),
          sourceType: src.sourceType || 'manual',
          title: src.title || String(src.sourceId || 'Manual Source'),
          url: src.url ?? null,
        },
        rawItems: parsedMd.items,
      });
    }
  }

  const sources = [];
  const seenSourceIds = new Set();
  const seenItemKeys = new Set();
  const rawCollected = [];

  for (const entry of parsedSources) {
    if (!seenSourceIds.has(entry.source.sourceId)) {
      seenSourceIds.add(entry.source.sourceId);
      sources.push(entry.source);
    }

    for (const raw of entry.rawItems) {
      const normDesc = raw.description.replace(/\s+/g, ' ').trim();
      if (!normDesc) {
        continue;
      }
      const dedupeKey = `${raw.category}::${normDesc.toLowerCase()}`;
      if (seenItemKeys.has(dedupeKey)) {
        continue;
      }
      seenItemKeys.add(dedupeKey);
      rawCollected.push({
        category: raw.category,
        description: normDesc,
        isConsequences: Boolean(raw.isConsequences),
        sourceId: entry.source.sourceId,
      });
    }
  }

  let activeCount = 0;
  let autoDisabledCount = 0;
  const categoryCounters = {
    requirement: 0,
    constraint: 0,
    edge_case: 0,
    out_of_scope: 0,
  };

  const items = rawCollected.map((entry) => {
    categoryCounters[entry.category] = (categoryCounters[entry.category] || 0) + 1;
    const prefix = CATEGORY_PREFIXES[entry.category] || 'REQ';
    const id = `${prefix}-${categoryCounters[entry.category]}`;

    let enabled = true;
    if (entry.isConsequences) {
      enabled = false;
      autoDisabledCount += 1;
    } else if (activeCount >= MAX_ACTIVE_SPEC_ITEMS) {
      enabled = false;
      autoDisabledCount += 1;
    } else {
      activeCount += 1;
    }

    return {
      id,
      category: entry.category,
      title: buildItemTitle(entry.description),
      description: entry.description,
      sourceId: entry.sourceId,
      enabled,
    };
  });

  const maxIndex = Math.max(
    categoryCounters.requirement,
    categoryCounters.constraint,
    categoryCounters.edge_case,
    categoryCounters.out_of_scope,
    0
  );

  const discoveryDiagnostics =
    input?.discoveryDiagnostics && typeof input.discoveryDiagnostics === 'object'
      ? input.discoveryDiagnostics
      : null;

  return {
    issueKey,
    version,
    nextSeq: maxIndex + 1,
    updatedAt,
    discoveryMode,
    autoDisabledCount,
    sources,
    items,
    ...(discoveryDiagnostics ? { discoveryDiagnostics } : {}),
  };
}

/**
 * Resolves Confluence availability and persistent non-blocking banner from saved SpecContract
 * discoveryDiagnostics. Never infers unavailability solely from discoveryMode === 'explicit_only'.
 * @param {any} contract
 * @returns {{ confluenceAvailable: boolean, jiraOnlyFallback: boolean, confluenceBanner: string | null }}
 */
export function resolveContractConfluenceDiagnostics(contract) {
  const diag = contract?.discoveryDiagnostics;
  if (diag && typeof diag === 'object' && typeof diag.confluenceAvailable === 'boolean') {
    if (diag.confluenceAvailable === false) {
      return {
        confluenceAvailable: false,
        jiraOnlyFallback: true,
        confluenceBanner:
          diag.confluenceBanner ||
          'Confluence context could not be loaded (Jira-only fallback active).',
      };
    }
    return {
      confluenceAvailable: true,
      jiraOnlyFallback: false,
      confluenceBanner: null,
    };
  }

  return {
    confluenceAvailable: true,
    jiraOnlyFallback: false,
    confluenceBanner: null,
  };
}

/**
 * Adds a manual SpecItem to an existing contract using monotonic nextSeq (never reuses deleted IDs).
 * @param {any} contract
 * @param {{ category: 'requirement' | 'constraint' | 'edge_case' | 'out_of_scope', title?: string, description: string, enabled?: boolean, sourceId?: string }} itemInput
 * @param {string} [updatedAt]
 */
export function addManualContractItem(contract, itemInput, updatedAt = new Date().toISOString()) {
  const category = CATEGORY_PREFIXES[itemInput?.category] ? itemInput.category : 'requirement';
  const seq = typeof contract?.nextSeq === 'number' && contract.nextSeq >= 1 ? contract.nextSeq : 1;
  const id = `${CATEGORY_PREFIXES[category]}-${seq}`;
  const description = String(itemInput?.description || '').trim();
  const title =
    typeof itemInput?.title === 'string' && itemInput.title.trim()
      ? itemInput.title.trim()
      : buildItemTitle(description);

  const newItem = {
    id,
    category,
    title,
    description,
    sourceId: itemInput?.sourceId || 'manual',
    enabled: itemInput?.enabled !== false,
  };

  return {
    ...contract,
    nextSeq: seq + 1,
    updatedAt,
    items: [...(contract.items || []), newItem],
  };
}

/**
 * Updates an existing SpecItem in place without modifying nextSeq.
 * @param {any} contract
 * @param {string} itemId
 * @param {{ category?: string, title?: string, description?: string, enabled?: boolean }} patch
 * @param {string} [updatedAt]
 */
export function updateContractItem(contract, itemId, patch, updatedAt = new Date().toISOString()) {
  const items = (contract.items || []).map((item) => {
    if (item.id !== itemId) {
      return item;
    }
    return {
      ...item,
      ...(patch.category && CATEGORY_PREFIXES[patch.category] ? { category: patch.category } : {}),
      ...(typeof patch.title === 'string' ? { title: patch.title.trim() } : {}),
      ...(typeof patch.description === 'string' ? { description: patch.description.trim() } : {}),
      ...(typeof patch.enabled === 'boolean' ? { enabled: patch.enabled } : {}),
    };
  });

  return {
    ...contract,
    updatedAt,
    items,
  };
}

/**
 * Deletes a SpecItem from a contract without decrementing nextSeq (IDs are never reused).
 * @param {any} contract
 * @param {string} itemId
 * @param {string} [updatedAt]
 */
export function deleteContractItem(contract, itemId, updatedAt = new Date().toISOString()) {
  return {
    ...contract,
    updatedAt,
    items: (contract.items || []).filter((item) => item.id !== itemId),
  };
}

/**
 * Persists edited contract items by incrementing version and preserving monotonic nextSeq.
 * @param {any} contract
 * @param {Array<any>} [editedItems]
 * @param {string} [updatedAt]
 */
export function saveContractVersion(contract, editedItems, updatedAt = new Date().toISOString()) {
  const items = Array.isArray(editedItems) ? editedItems : contract.items || [];
  const currentVersion = typeof contract?.version === 'number' ? contract.version : 1;
  const highestSuffix = items.reduce((max, item) => {
    const match = typeof item?.id === 'string' ? item.id.match(/-(\d+)$/) : null;
    const num = match ? Number(match[1]) : 0;
    return Math.max(max, num);
  }, 0);
  const nextSeq = Math.max(
    typeof contract?.nextSeq === 'number' ? contract.nextSeq : 1,
    highestSuffix + 1
  );

  return {
    ...contract,
    version: currentVersion + 1,
    nextSeq,
    updatedAt,
    items,
  };
}
