import Resolver from '@forge/resolver';
import { kvs } from '@forge/kvs';

const resolver = new Resolver();

resolver.define('getSpikeStatus', async (req) => {
  const rawIssueKey = req?.context?.extension?.issue?.key ?? 'unknown';
  const issueKey = typeof rawIssueKey === 'string' ? rawIssueKey.trim().toUpperCase() : 'UNKNOWN';
  const savedAudit = issueKey && issueKey !== 'UNKNOWN'
    ? await kvs.get(`spike12-audit:${issueKey}`)
    : null;

  return {
    ok: true,
    spike: '1.2',
    issueKey,
    timestamp: new Date().toISOString(),
    savedAudit: savedAudit ?? null,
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
