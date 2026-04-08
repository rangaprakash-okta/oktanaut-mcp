import type { DB } from './db';
import { log } from './log';
import { parseOpenApiSpecs, type OpenApiParserResult } from './parsers/openapi';
import { detectEdges } from './parsers/edge-detector';
import { detectParityGaps } from './parsers/parity';

export interface OpenApiRefreshResult extends OpenApiParserResult {
  implementedByAdded: number;
  wrappedByAdded: number;
  parityGapsAdded: number;
  downstreamRefreshRan: boolean;
}

interface OpenApiRefreshOptions {
  skipParity?: boolean;
}

/**
 * Refresh the OpenAPI graph and rerun downstream derivations only when endpoint
 * IDs changed. Metadata-only endpoint updates do not invalidate edge detection
 * or parity, because those stages key off endpoint identity rather than summary text.
 */
export async function refreshOpenApiGraph(
  db: DB,
  samplesDir: string,
  specUrls: string[],
  options?: OpenApiRefreshOptions,
): Promise<OpenApiRefreshResult> {
  const openApiResult = await parseOpenApiSpecs(db, specUrls);

  let implementedByAdded = 0;
  let wrappedByAdded = 0;
  let parityGapsAdded = 0;
  let downstreamRefreshRan = false;

  if (openApiResult.endpointSetChanged) {
    downstreamRefreshRan = true;
    log.info('OpenAPI endpoint set changed; re-running edge detection globally...');

    const edgeResult = await detectEdges(db, samplesDir);
    implementedByAdded = edgeResult.implementedByAdded;
    wrappedByAdded = edgeResult.wrappedByAdded;

    if (!options?.skipParity) {
      const parityResult = await detectParityGaps(db);
      parityGapsAdded = parityResult.parityGapsAdded;
    }
  }

  return {
    ...openApiResult,
    implementedByAdded,
    wrappedByAdded,
    parityGapsAdded,
    downstreamRefreshRan,
  };
}
