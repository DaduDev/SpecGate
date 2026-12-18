import test from 'node:test';
import assert from 'node:assert/strict';

import { buildDemoScenario } from '../demoScenario.mjs';

test('DS-01: builds coherent matched contract, unified-pipeline diff (lockfile stripped), and verified sample audit on any issueKey', () => {
  const scenario = buildDemoScenario('any-999', {
    timestamp: '2026-12-18T16:00:00.000Z',
    actor: 'demo-user',
  });

  assert.equal(scenario.issueKey, 'ANY-999');
  assert.equal(scenario.contract.issueKey, 'ANY-999');
  assert.equal(scenario.contract.discoveryMode, 'demo_scenario');
  assert.equal(scenario.contract.items.length, 5);

  assert.equal(scenario.stagedDiff.source, 'demo_scenario');
  assert.deepEqual(scenario.stagedDiff.strippedFiles, ['package-lock.json']);
  assert.equal(scenario.stagedDiff.truncated, false);

  const report = scenario.auditReport;
  assert.equal(report.issueKey, 'ANY-999');
  assert.equal(report.origin, 'sample');
  assert.deepEqual(report.remainingItemIds, []);
  assert.deepEqual(report.counts, {
    Satisfied: 3,
    Drifted: 1,
    Conflict: 1,
    'Unverified Evidence': 0,
  });

  const req1 = report.results.find((r) => r.itemId === 'REQ-1');
  const con1 = report.results.find((r) => r.itemId === 'CON-1');
  const edge1 = report.results.find((r) => r.itemId === 'EDGE-1');
  const oos1 = report.results.find((r) => r.itemId === 'OOS-1');

  assert.equal(req1.verdict, 'Satisfied');
  assert.equal(req1.evidenceValid, true);
  assert.match(req1.lineRange, /^L\d+$/);

  assert.equal(con1.verdict, 'Drifted');
  assert.equal(con1.confirmationRequired, true);
  assert.equal(con1.displayStatus, 'Drifted (absence, human to confirm)');

  assert.equal(edge1.verdict, 'Conflict');
  assert.equal(edge1.evidenceValid, true);
  assert.match(edge1.lineRange, /^L\d+$/);

  assert.equal(oos1.verdict, 'Satisfied');
  assert.equal(oos1.confirmationRequired, true);
  assert.equal(oos1.displayStatus, 'Satisfied (no changes detected, human to confirm)');
});
