import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  addManualContractItem,
  deleteContractItem,
  extractSpecContract,
  parseConfluencePage,
  parseConfluenceStorageXhtml,
  parseJiraIssue,
  parseJiraRemoteLinks,
  resolveContractConfluenceDiagnostics,
  saveContractVersion,
  updateContractItem,
} from '../contractParser.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FIXTURES_DIR = path.resolve(__dirname, '../__fixtures__');

function readFixture(name) {
  return fs.readFileSync(path.join(FIXTURES_DIR, name), 'utf8');
}

test('CP-01: parses real Spike 1.8 jira-issue.json ADF fixture (Acceptance Criteria, Out of Scope, [Edge Case] override)', () => {
  const jiraIssue = JSON.parse(readFixture('jira-issue.json'));
  const parsed = parseJiraIssue(jiraIssue);

  assert.equal(parsed.source.sourceId, 'KAN-4');
  assert.equal(parsed.source.sourceType, 'jira_issue');
  assert.equal(parsed.rawItems.length, 4);

  assert.equal(parsed.rawItems[0].category, 'requirement');
  assert.match(parsed.rawItems[0].description, /ACCESS_TOKEN_TTL_SECONDS = 900/);

  assert.equal(parsed.rawItems[1].category, 'requirement');
  assert.match(parsed.rawItems[1].description, /expired_token/);

  assert.equal(parsed.rawItems[2].category, 'edge_case');
  assert.match(parsed.rawItems[2].description, /missing_subject/);
  assert.equal(parsed.rawItems[2].description.includes('[Edge Case]'), false);

  assert.equal(parsed.rawItems[3].category, 'out_of_scope');
  assert.match(parsed.rawItems[3].description, /billing webhook handlers/);
});

test('CP-01b: parses real Spike 1.8 jira-remotelinks.json fixture into Confluence page IDs', () => {
  const remoteLinks = JSON.parse(readFixture('jira-remotelinks.json'));
  const links = parseJiraRemoteLinks(remoteLinks);

  assert.equal(links.length, 2);
  assert.deepEqual(
    links.map((l) => l.pageId),
    ['2883615', '3047428']
  );
  assert.equal(links[0].sourceType, 'confluence_explicit');
  assert.match(links[0].title, /^ADR-001/);
  assert.match(links[1].title, /^PRD:/);
});

test('CP-02 & CP-03: parses real Spike 1.8 Confluence PRD & ADR storage XHTML fixtures (code-macro CDATA + ADR Consequences)', () => {
  const prdXhtml = readFixture('confluence-prd.storage.xhtml');
  const adrXhtml = readFixture('confluence-adr.storage.xhtml');

  const prdItems = parseConfluenceStorageXhtml(prdXhtml);
  assert.equal(prdItems.length, 12);
  assert.equal(prdItems.filter((i) => i.category === 'requirement').length, 5);
  assert.equal(prdItems.filter((i) => i.category === 'constraint').length, 3);
  assert.equal(prdItems.filter((i) => i.category === 'edge_case').length, 2);
  assert.equal(prdItems.filter((i) => i.category === 'out_of_scope').length, 2);

  const adrItems = parseConfluenceStorageXhtml(adrXhtml);
  // Context is unmapped and excluded; Decision -> 2 constraint (enabled); Consequences -> 2 constraint (default disabled)
  assert.equal(adrItems.length, 4);
  assert.equal(adrItems.filter((i) => i.category === 'constraint' && !i.isConsequences).length, 2);
  assert.equal(adrItems.filter((i) => i.category === 'constraint' && i.isConsequences).length, 2);
});

test('CP-04: combines real Spike 1.8 Jira + PRD + ADR fixtures yielding 20 items, 15 active cap, and autoDisabledCount === 5', () => {
  const jiraIssue = JSON.parse(readFixture('jira-issue.json'));
  const prdJson = JSON.parse(readFixture('confluence-prd.json'));
  const adrJson = JSON.parse(readFixture('confluence-adr.json'));
  const prdXhtml = readFixture('confluence-prd.storage.xhtml');
  const adrXhtml = readFixture('confluence-adr.storage.xhtml');

  // Cross-check standalone .storage.xhtml matches .json storage body verbatim (ignoring trailing file newline)
  assert.equal(prdJson.body.storage.value.trim(), prdXhtml.trim());
  assert.equal(adrJson.body.storage.value.trim(), adrXhtml.trim());

  const contract = extractSpecContract({
    issueKey: 'kan-4',
    jiraIssue,
    confluencePages: [
      { ...prdJson, sourceType: 'confluence_explicit' },
      { ...adrJson, sourceType: 'confluence_teamwork_graph' },
    ],
    discoveryMode: 'teamwork_graph',
  });

  assert.equal(contract.issueKey, 'KAN-4');
  assert.equal(contract.discoveryMode, 'teamwork_graph');
  assert.equal(contract.sources.length, 3);
  assert.equal(contract.items.length, 20);
  assert.equal(contract.items.filter((i) => i.enabled).length, 15);
  assert.equal(contract.items.filter((i) => !i.enabled).length, 5);
  assert.equal(contract.autoDisabledCount, 5);

  // 4 Jira + 11 PRD = 15 active items; 1 PRD overflow + 2 ADR Decision overflow + 2 ADR Consequences = 5 auto-disabled
  const prdDisabled = contract.items.filter((i) => i.sourceId === '3047428' && !i.enabled);
  const adrDisabled = contract.items.filter((i) => i.sourceId === '2883615' && !i.enabled);
  assert.equal(prdDisabled.length, 1);
  assert.equal(adrDisabled.length, 4);
  assert.ok(adrDisabled.every((i) => i.category === 'constraint'));

  // Under the 15-item cap (Jira + ADR only), ADR Decision items stay enabled while Consequences default to disabled
  const jiraPlusAdr = extractSpecContract({
    issueKey: 'kan-4',
    jiraIssue,
    confluencePages: [{ ...adrJson, sourceType: 'confluence_explicit' }],
  });
  assert.equal(jiraPlusAdr.items.length, 8);
  assert.equal(jiraPlusAdr.items.filter((i) => i.enabled).length, 6);
  assert.equal(jiraPlusAdr.autoDisabledCount, 2);
  const adrOnlyItems = jiraPlusAdr.items.filter((i) => i.sourceId === '2883615');
  assert.deepEqual(
    adrOnlyItems.map((i) => i.enabled),
    [true, true, false, false]
  );
});

test('CP-04b: parses standard Confluence <ul><li>, <ol><li>, <p>, <table>, <ac:task-list>, and HTML entities', () => {
  const standardXhtml = `
    <h2>Requirements</h2>
    <ul>
      <li>Support &amp; validate <code>RS256</code> &amp; <code>HS256</code> keys &lt; 5ms.</li>
      <li>[Constraint] Do not store raw secrets in &quot;localStorage&quot;.</li>
    </ul>
    <h2>Non-Functional Requirements</h2>
    <ol>
      <li>Handle 1,000 req/sec peak burst.</li>
    </ol>
    <p><strong>Edge Cases:</strong></p>
    <ac:task-list>
      <ac:task>
        <ac:task-id>1</ac:task-id>
        <ac:task-status>incomplete</ac:task-status>
        <ac:task-body><p>Reject empty &nbsp; bearer header cleanly.</p></ac:task-body>
      </ac:task>
    </ac:task-list>
    <h2>Error Handling</h2>
    <table>
      <tr><th>Error Code</th><th>Expected Behavior</th></tr>
      <tr><td>TOKEN_EXPIRED</td><td>Return HTTP 401 with retry hint.</td></tr>
    </table>
    <h2>Security</h2>
    <p>Enforce constant-time signature comparison.</p>
  `;

  const pageParsed = parseConfluencePage({
    id: '999001',
    title: 'Standard XHTML Spec',
    body: { storage: { value: standardXhtml } },
  });

  assert.equal(pageParsed.rawItems.length, 6);
  assert.equal(pageParsed.rawItems[0].category, 'requirement');
  assert.equal(pageParsed.rawItems[0].description, 'Support & validate RS256 & HS256 keys < 5ms.');
  assert.equal(pageParsed.rawItems[1].category, 'constraint');
  assert.equal(pageParsed.rawItems[1].description, 'Do not store raw secrets in "localStorage".');
  assert.equal(pageParsed.rawItems[2].category, 'constraint');
  assert.equal(pageParsed.rawItems[3].category, 'edge_case');
  assert.match(pageParsed.rawItems[3].description, /Reject empty bearer header cleanly/);
  assert.equal(pageParsed.rawItems[4].category, 'edge_case');
  assert.equal(pageParsed.rawItems[4].description, 'TOKEN_EXPIRED: Return HTTP 401 with retry hint.');
  assert.equal(pageParsed.rawItems[5].category, 'constraint');
  assert.equal(pageParsed.rawItems[5].description, 'Enforce constant-time signature comparison.');
});

test('CP-05: handles empty/missing Jira description and unheaded Jira issue fallback producing REQ-1', () => {
  const emptyDescContract = extractSpecContract({
    issueKey: 'PROJ-10',
    jiraIssue: {
      key: 'PROJ-10',
      fields: {
        summary: 'Add rate limiting middleware to login endpoint',
        description: null,
      },
    },
  });
  assert.equal(emptyDescContract.items.length, 1);
  assert.equal(emptyDescContract.items[0].id, 'REQ-1');
  assert.equal(emptyDescContract.items[0].category, 'requirement');
  assert.match(emptyDescContract.items[0].description, /rate limiting middleware/);

  const unheadedParagraphContract = extractSpecContract({
    issueKey: 'PROJ-11',
    jiraIssue: {
      key: 'PROJ-11',
      fields: {
        summary: 'Normalize user emails',
        description: {
          type: 'doc',
          version: 1,
          content: [
            {
              type: 'paragraph',
              content: [{ type: 'text', text: 'Lowercase and trim email before lookup.' }],
            },
          ],
        },
      },
    },
  });
  assert.equal(unheadedParagraphContract.items.length, 1);
  assert.equal(unheadedParagraphContract.items[0].id, 'REQ-1');
  assert.match(unheadedParagraphContract.items[0].description, /Normalize user emails/);
  assert.match(unheadedParagraphContract.items[0].description, /Lowercase and trim/);
});

test('CP-06 & CP-07: deduplicates across sources and enforces monotonic nextSeq & version increment on edits', () => {
  const contract = extractSpecContract({
    issueKey: 'KAN-4',
    jiraIssue: {
      key: 'KAN-4',
      fields: {
        summary: 'Token checks',
        description: {
          type: 'doc',
          version: 1,
          content: [
            { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'Requirements' }] },
            {
              type: 'bulletList',
              content: [
                {
                  type: 'listItem',
                  content: [{ type: 'paragraph', content: [{ type: 'text', text: 'First unique rule' }] }],
                },
                {
                  type: 'listItem',
                  content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Second unique rule' }] }],
                },
              ],
            },
          ],
        },
      },
    },
    confluencePages: [
      {
        id: '101',
        title: 'PRD',
        body: {
          storage: {
            value: '<h2>Requirements</h2><ul><li>First unique rule</li><li>Third unique rule</li></ul>',
          },
        },
      },
    ],
  });

  assert.equal(contract.items.length, 3);
  assert.deepEqual(
    contract.items.map((i) => i.id),
    ['REQ-1', 'REQ-2', 'REQ-3']
  );
  assert.equal(contract.items[0].sourceId, 'KAN-4');
  assert.equal(contract.nextSeq, 4);

  // Delete highest-numbered item (REQ-3) and add manual item -> must allocate REQ-4, never reuse REQ-3
  const afterDelete = deleteContractItem(contract, 'REQ-3');
  assert.equal(afterDelete.items.length, 2);
  assert.equal(afterDelete.nextSeq, 4);

  const afterAdd = addManualContractItem(afterDelete, {
    category: 'requirement',
    description: 'Manually added fourth rule',
  });
  assert.equal(afterAdd.items[2].id, 'REQ-4');
  assert.equal(afterAdd.nextSeq, 5);

  const afterUpdate = updateContractItem(afterAdd, 'REQ-1', { enabled: false });
  assert.equal(afterUpdate.items[0].enabled, false);

  const saved = saveContractVersion(afterUpdate);
  assert.equal(saved.version, 2);
  assert.equal(saved.nextSeq, 5);
});

test('CP-08: persists discoveryDiagnostics across saves, never infers unavailability from explicit_only, and builds Jira browse URL', () => {
  const unavailableContract = extractSpecContract({
    issueKey: 'KAN-4',
    jiraIssue: {
      key: 'KAN-4',
      self: 'https://example.atlassian.net/rest/api/3/issue/10004',
      fields: { summary: 'Auth hardening', description: 'Require 15m TTL.' },
    },
    discoveryMode: 'explicit_only',
    discoveryDiagnostics: {
      confluenceAvailable: false,
      confluenceStatus: 404,
      confluenceBanner: 'Confluence is not provisioned on this site.',
      twgAvailable: false,
      cqlExecuted: true,
      cqlHitCount: 0,
      explicitLinkCount: 0,
      checkedAt: '2026-12-19T10:00:00.000Z',
    },
  });

  assert.equal(unavailableContract.sources[0].url, 'https://example.atlassian.net/browse/KAN-4');

  // Survives manual edits and saveContractVersion
  const edited = saveContractVersion(
    addManualContractItem(unavailableContract, {
      category: 'constraint',
      description: 'Keep Jira-only mode working after reload.',
    })
  );
  const diagAfterSave = resolveContractConfluenceDiagnostics(edited);
  assert.equal(diagAfterSave.confluenceAvailable, false);
  assert.equal(diagAfterSave.jiraOnlyFallback, true);
  assert.equal(diagAfterSave.confluenceBanner, 'Confluence is not provisioned on this site.');

  // explicit_only with available Confluence (0 matching pages) MUST NOT show unavailable banner
  const emptyCqlContract = extractSpecContract({
    issueKey: 'KAN-5',
    jiraIssue: { key: 'KAN-5', fields: { summary: 'Minor UI fix', description: 'Update label.' } },
    discoveryMode: 'explicit_only',
    discoveryDiagnostics: {
      confluenceAvailable: true,
      confluenceStatus: null,
      confluenceBanner: null,
      twgAvailable: true,
      cqlExecuted: true,
      cqlHitCount: 0,
      explicitLinkCount: 0,
      checkedAt: '2026-12-19T10:00:00.000Z',
    },
  });
  const emptyCqlDiag = resolveContractConfluenceDiagnostics(emptyCqlContract);
  assert.equal(emptyCqlDiag.confluenceAvailable, true);
  assert.equal(emptyCqlDiag.jiraOnlyFallback, false);
  assert.equal(emptyCqlDiag.confluenceBanner, null);

  // Legacy contract with no discoveryDiagnostics and explicit_only MUST NOT falsely warn
  const legacyContract = { issueKey: 'KAN-6', version: 1, discoveryMode: 'explicit_only', items: [] };
  const legacyDiag = resolveContractConfluenceDiagnostics(legacyContract);
  assert.equal(legacyDiag.confluenceAvailable, true);
  assert.equal(legacyDiag.confluenceBanner, null);
});

test('CP-09: parses Jira ADF paragraphs containing hardBreak headings and bullets', () => {
  const mixedAdf = {
    key: 'KAN-5',
    fields: {
      summary: 'Add rate limiting to login endpoint',
      description: {
        type: 'doc',
        version: 1,
        content: [
          {
            type: 'paragraph',
            content: [
              { type: 'text', text: 'Acceptance Criteria:' },
              { type: 'hardBreak' },
              { type: 'text', text: '- Reject login requests after 5 failed attempts with HTTP 429.' },
              { type: 'hardBreak' },
              { type: 'text', text: '- Reset the failed-attempt counter after a successful login.' },
              { type: 'hardBreak' },
              { type: 'text', text: '- Log failed attempts without logging passwords.' },
            ],
          },
          {
            type: 'paragraph',
            content: [{ type: 'text', text: 'Edge Cases:' }],
          },
          {
            type: 'bulletList',
            content: [
              {
                type: 'listItem',
                content: [
                  {
                    type: 'paragraph',
                    content: [{ type: 'text', text: '[Edge Case] Missing X-Forwarded-For falls back to remoteAddress.' }],
                  },
                ],
              },
            ],
          },
          {
            type: 'paragraph',
            content: [
              { type: 'text', text: 'Out of Scope:' },
              { type: 'hardBreak' },
              { type: 'text', text: '- Do not modify registration endpoints.' },
            ],
          },
        ],
      },
    },
  };

  const parsed = parseJiraIssue(mixedAdf);
  assert.equal(parsed.rawItems.length, 5);
  assert.deepEqual(
    parsed.rawItems.map((item) => item.category),
    ['requirement', 'requirement', 'requirement', 'edge_case', 'out_of_scope']
  );

  // Unheaded Jira issue with hardBreak bullets falls back cleanly to requirement items
  const unheadedHardBreak = {
    key: 'KAN-9',
    fields: {
      summary: 'Quick polish',
      description: {
        type: 'doc',
        version: 1,
        content: [
          {
            type: 'paragraph',
            content: [
              { type: 'text', text: '- Trim trailing whitespace from emails.' },
              { type: 'hardBreak' },
              { type: 'text', text: '- Reject empty display names.' },
            ],
          },
        ],
      },
    },
  };
  const unheaded = parseJiraIssue(unheadedHardBreak);
  assert.equal(unheaded.rawItems.length, 2);
  assert.deepEqual(
    unheaded.rawItems.map((item) => item.category),
    ['requirement', 'requirement']
  );
});
