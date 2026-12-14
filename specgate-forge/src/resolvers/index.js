import Resolver from '@forge/resolver';
import { kvs } from '@forge/kvs';

const resolver = new Resolver();

resolver.define('getSpikeStatus', async (req) => {
  const rawIssueKey = req?.context?.extension?.issue?.key ?? 'unknown';
  const issueKey = typeof rawIssueKey === 'string' ? rawIssueKey.trim().toUpperCase() : 'UNKNOWN';
  const [savedAudit, stagedDiff] = issueKey && issueKey !== 'UNKNOWN'
    ? await Promise.all([
        kvs.get(`spike12-audit:${issueKey}`),
        kvs.get(`spike13-diff:${issueKey}`),
      ])
    : [null, null];

  return {
    ok: true,
    spike: '1.3',
    issueKey,
    timestamp: new Date().toISOString(),
    savedAudit: savedAudit ?? null,
    stagedDiff: stagedDiff ?? null,
  };
});

resolver.define('clearSpikeAudit', async (req) => {
  const rawIssueKey = req?.context?.extension?.issue?.key ?? '';
  const issueKey = typeof rawIssueKey === 'string' ? rawIssueKey.trim().toUpperCase() : '';
  if (issueKey) {
    await kvs.delete(`spike12-audit:${issueKey}`);
  }
  return {
    ok: true,
    spike: '1.2',
    issueKey: issueKey || 'UNKNOWN',
    clearedAt: new Date().toISOString(),
  };
});

export const handler = resolver.getDefinitions();
