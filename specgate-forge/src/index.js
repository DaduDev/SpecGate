/**
 * Thin Forge Function Entrypoint (Task 3.6).
 * Exports panel-resolver handler and all 5 Rovo/MCP action handlers declared in manifest.yml.
 */

export { handler } from './forge/handlers/resolvers.js';
export {
  getSpecContractAction,
  getStagedDiffAction,
  stageDiffAction,
  submitIdeVerificationAction,
  submitRovoAuditAction,
} from './forge/handlers/rovoActions.js';
