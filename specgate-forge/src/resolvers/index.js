import Resolver from '@forge/resolver';

const resolver = new Resolver();

resolver.define('getSpikeStatus', (req) => {
  const issueKey = req?.context?.extension?.issue?.key ?? 'unknown';
  return {
    ok: true,
    spike: '1.1',
    issueKey,
    timestamp: new Date().toISOString(),
  };
});

export const handler = resolver.getDefinitions();
