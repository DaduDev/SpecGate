/**
 * Thin Static Forge Web Trigger Handler for Bitbucket Cloud Pipelines Ingestion (SpecGate V6 Stage 1).
 * ALWAYS returns `{ outputKey }` matching one of the predeclared manifest outputs — never dynamic egress.
 */

import { ingestBitbucketPipelineRequest } from '../services/bitbucketPipelineIngestService.js';

export async function bitbucketPipelineIngest(request, context) {
  const result = await ingestBitbucketPipelineRequest(request, context);
  return {
    outputKey: result?.outputKey || 'failed',
  };
}
