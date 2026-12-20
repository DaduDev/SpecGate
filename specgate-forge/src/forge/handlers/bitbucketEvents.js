/**
 * Bitbucket Push Event Trigger Handler (SpecGate V5).
 *
 * NOTE — VERIFIED PLATFORM CONSTRAINT:
 * SpecGate's deployed app (`app.id: ari:cloud:ecosystem::app/843d231a-f5d4-4ee7-b358-326bf7db3d07`)
 * uses single-site required-app compatibility (`jira.required: true`, `confluence.required: false`),
 * which supports Jira + Confluence only. This handler is therefore NOT wired into `manifest.yml`
 * `modules.trigger` / `read:repository:bitbucket` until paired with a Bitbucket companion Forge
 * app or migrated to Forge Global Apps (EAP). See specs/plan.md §4.1.
 */

import { processBitbucketPushEvent } from '../services/bitbucketPushService.js';

export async function handleBitbucketPushEvent(event, context) {
  return processBitbucketPushEvent(event, context);
}
