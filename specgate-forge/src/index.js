export { handler } from './resolvers/index.js';

/**
 * Stubbed Rovo/MCP action handler for Spike 1.1 manifest verification.
 * @param {string} actionKey
 * @param {Record<string, unknown>} payload
 */
function stubActionResponse(actionKey, payload) {
  return {
    ok: false,
    stub: true,
    action: actionKey,
    receivedKeys: payload && typeof payload === 'object' ? Object.keys(payload) : [],
    message: 'Spike 1.1 stub handler: not implemented yet.',
  };
}

export async function getSpecContractAction(payload) {
  return stubActionResponse('get-spec-contract', payload);
}

export async function getStagedDiffAction(payload) {
  return stubActionResponse('get-staged-diff', payload);
}

export async function stageDiffAction(payload) {
  return stubActionResponse('stage-diff', payload);
}

export async function submitRovoAuditAction(payload) {
  return stubActionResponse('submit-audit', payload);
}

export async function submitIdeVerificationAction(payload) {
  return stubActionResponse('submit-verification', payload);
}
