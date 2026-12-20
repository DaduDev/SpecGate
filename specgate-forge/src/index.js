/**
 * Thin Forge Function Entrypoint (Task 3.6 + V6 Stage 1).
 * Exports panel-resolver handler, all 5 Rovo/MCP action handlers, and static pipeline web trigger handler.
 */

export { handler } from './forge/handlers/resolvers.js';
export {
  getSpecContractAction,
  getStagedDiffAction,
  stageDiffAction,
  submitIdeVerificationAction,
  submitRovoAuditAction,
} from './forge/handlers/rovoActions.js';
export { bitbucketPipelineIngest } from './forge/handlers/bitbucketPipelineWebTrigger.js';
