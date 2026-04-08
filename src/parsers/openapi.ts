import type { DB, Node } from '../db';
import { FETCH_TIMEOUT_MS, errorMessage } from '../config';
import yaml from 'js-yaml';
import { dereference as openapiDereference } from '@readme/openapi-parser';
import { log } from '../log';
import { META } from '../meta';
import { deriveOpenApiFamily } from '../openapi-families';

// ============================================================================
// Types
// ============================================================================

export interface OpenApiParserResult {
  endpointsAdded: number;
  endpointsRemoved: number;
  specVersion: string;
  cached: boolean;
  graphChanged: boolean;
  endpointSetChanged: boolean;
}

// HTTP methods to extract from OpenAPI spec
const HTTP_METHODS = ['get', 'post', 'put', 'delete', 'patch'] as const;
type HttpMethod = typeof HTTP_METHODS[number];

interface OpenApiSpec {
  info?: {
    version?: string;
  };
  paths?: Record<string, Record<string, any>>;
}

interface ParsedEndpoint {
  node: Node;
  chunkText: string;
}

interface ExistingOpenApiEndpointRow {
  id: string;
  name: string;
  metadata: string | null;
  version: string | null;
}

// ============================================================================
// Parser
// ============================================================================

/**
 * Parse OpenAPI specs from URLs and index endpoint nodes into the database
 *
 * For each URL:
 * 1. Check getCached(url) - if fresh, parse cached YAML
 * 2. If not cached or stale: fetch with 15s timeout (retry once on failure)
 *    - On success: putCache then parse
 *    - On failure: log warning, try cached, continue
 * 3. Parse YAML, resolve $ref via swagger-parser, and extract endpoint nodes
 * 4. Insert nodes and FTS chunks
 */
export async function parseOpenApiSpecs(
  db: DB,
  specUrls: string[]
): Promise<OpenApiParserResult> {
  let totalEndpointsAdded = 0;
  let totalEndpointsRemoved = 0;
  let specVersion = 'unknown';
  let fromCache = false;

  // Build the desired parser-owned endpoint graph in memory first, then
  // reconcile it against the current DB state. This avoids blind rewrites on
  // no-op refreshes and keeps cleanup scoped to parser-owned endpoint nodes.
  const desiredEndpoints = new Map<string, ParsedEndpoint>();
  const parsedSpecFamilies = new Set<string>();
  // If any spec URL fails to fetch or parse, skip the cleanup to avoid false deletions.
  let allSpecsParsed = true;

  for (const [specIndex, url] of specUrls.entries()) {
    try {
      let yaml_text: string;
      let useCache = false;

      // Try to get cached version
      const cached = db.getCached(url);
      if (cached && !cached.stale) {
        yaml_text = cached.markdown;
        useCache = true;
        fromCache = true;
      } else {
        // Fetch from URL with one retry on transient failure
        let fetchSuccess = false;
        let lastFetchErr: unknown;
        yaml_text = '';

        for (let attempt = 0; attempt < 2; attempt++) {
          try {
            const response = await fetch(url, {
              signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
            });

            if (!response.ok) {
              throw new Error(`HTTP ${response.status}`);
            }

            yaml_text = await response.text();
            fetchSuccess = true;

            // Cache the fetched content
            db.putCache(url, yaml_text, '30d', 'openapi-spec');
            break;
          } catch (err: unknown) {
            lastFetchErr = err;
            if (attempt === 0) {
              log.warn(`OpenAPI fetch attempt 1 failed for ${url}`, errorMessage(err));
              await new Promise(r => setTimeout(r, 3000));
            }
          }
        }

        if (!fetchSuccess) {
          const message = errorMessage(lastFetchErr);
          log.warn(`Failed to fetch OpenAPI spec from ${url} (2 attempts)`, message);

          if (cached) {
            log.warn(`Falling back to cached version from ${cached.crawled_at}`);
            yaml_text = cached.markdown;
            useCache = true;
          } else {
            log.warn(`No cached version available, skipping ${url}`);
            allSpecsParsed = false;
            continue;
          }
        }
      }

      // Parse YAML
      let rawSpec: OpenApiSpec;
      try {
        rawSpec = yaml.load(yaml_text, { json: true }) as OpenApiSpec;
      } catch (parseErr: unknown) {
        const message = parseErr instanceof Error ? parseErr.message : String(parseErr);
        log.error(`Failed to parse YAML from ${url}`, message);
        allSpecsParsed = false;
        continue;
      }

      // Verify parsed YAML is an object
      if (typeof rawSpec !== 'object' || rawSpec === null) {
        log.warn(`Invalid YAML structure at ${url}`, 'expected an object');
        allSpecsParsed = false;
        continue;
      }

      // Resolve $ref pointers via swagger-parser.
      // swagger-parser.dereference() requires a parsed object, not a raw YAML string.
      // resolve.file: false blocks local file:// $refs — a cached spec with a $ref
      // pointing at file:///etc/passwd would otherwise read and embed that file's content.
      let spec: OpenApiSpec;
      try {
        const dereferenced = await openapiDereference(rawSpec as any, { resolve: { file: false } } as any);
        spec = (typeof dereferenced === 'object' && dereferenced !== null ? dereferenced : rawSpec) as OpenApiSpec;
      } catch (derefErr: unknown) {
        const message = derefErr instanceof Error ? derefErr.message : String(derefErr);
        log.warn(`$ref dereference failed for ${url}`, `${message} — using raw YAML (paths still intact)`);
        spec = rawSpec;
      }

      // Extract version
      if (spec.info?.version) {
        specVersion = spec.info.version;
      }

      // Extract endpoints from paths — validate all properties at once
      if (!spec.paths || typeof spec.paths !== 'object' || Array.isArray(spec.paths) || Object.keys(spec.paths).length === 0) {
        allSpecsParsed = false;
        log.warn('No valid paths in OpenAPI spec', url);
        continue;
      }

      const specFamily = deriveOpenApiFamily(url, specIndex + 1);
      parsedSpecFamilies.add(specFamily);
      let endpointsAddedForUrl = 0;

      for (const [path, pathItem] of Object.entries(spec.paths)) {
        for (const method of HTTP_METHODS) {
          const operation = pathItem[method];

          if (!operation) continue;

          const nodeId = `endpoint:${method.toUpperCase()} ${path}`;
          const previous = desiredEndpoints.get(nodeId);
          const previousFamiliesValue = previous?.node.metadata?.specFamilies;
          const previousFamilies = Array.isArray(previousFamiliesValue)
            ? previousFamiliesValue.filter((family): family is string => typeof family === 'string')
            : [];
          const specFamilies = Array.from(new Set([...previousFamilies, specFamily])).sort();

          const node: Node = {
            id: nodeId,
            type: 'endpoint',
            name: `${method.toUpperCase()} ${path}`,
            metadata: {
              operationId: operation.operationId,
              summary: operation.summary,
              tags: operation.tags,
              deprecated: operation.deprecated ?? false,
              specFamilies,
            },
            source: 'openapi',
            version: spec.info?.version,
            indexed_at: new Date().toISOString(),
          };

          const chunkText = [
            method,
            path,
            operation.summary,
            operation.operationId,
          ]
            .filter(Boolean)
            .join(' ');

          desiredEndpoints.set(nodeId, { node, chunkText });

          endpointsAddedForUrl++;
        }
      }

      log.info(
        `Extracted ${endpointsAddedForUrl} endpoints from ${url}${useCache ? ' (cached)' : ''}`
      );
    } catch (err: unknown) {
      // Catch any unexpected errors and log them
      const message = errorMessage(err);
      log.error('Unexpected error processing URL', `${url} — ${message}`);
      allSpecsParsed = false;
      continue;
    }
  }

  const existingEndpoints = db.queryAll<ExistingOpenApiEndpointRow>(
    `SELECT id, name, metadata, version
     FROM nodes
     WHERE type = 'endpoint' AND source = 'openapi' AND id LIKE 'endpoint:%'`
  );
  const existingEndpointIds = existingEndpoints.map((row) => row.id);
  const existingChunks = db.getChunksForNodesBatch(existingEndpointIds);
  const existingById = new Map(existingEndpoints.map((row) => [row.id, row]));

  const changedOrNewEndpoints: ParsedEndpoint[] = [];
  let endpointSetChanged = false;

  for (const [nodeId, desired] of desiredEndpoints) {
    const existing = existingById.get(nodeId);
    const desiredMetadata = desired.node.metadata ? JSON.stringify(desired.node.metadata) : null;
    const chunkRows = existingChunks.get(nodeId) ?? [];
    const chunkMatches = chunkRows.length === 1 && chunkRows[0]?.text === desired.chunkText;

    if (!existing) {
      changedOrNewEndpoints.push(desired);
      endpointSetChanged = true;
      continue;
    }

    const nodeMatches =
      existing.name === desired.node.name
      && existing.metadata === desiredMetadata
      && (existing.version ?? null) === (desired.node.version ?? null);

    if (!nodeMatches || !chunkMatches) {
      changedOrNewEndpoints.push(desired);
    }
  }

  const removedEndpointIds =
    allSpecsParsed && desiredEndpoints.size > 0
      ? existingEndpointIds.filter((id) => !desiredEndpoints.has(id))
      : [];

  if (removedEndpointIds.length > 0) {
    endpointSetChanged = true;
  }

  const graphChanged = changedOrNewEndpoints.length > 0 || removedEndpointIds.length > 0;

  if (graphChanged) {
    db.transaction(() => {
      for (const endpoint of changedOrNewEndpoints) {
        db.upsertNode(endpoint.node);
        db.clearChunksForNode(endpoint.node.id);
        db.insertChunk(endpoint.node.id, endpoint.chunkText);
      }

      if (removedEndpointIds.length > 0) {
        db.deleteNodesCascadeBatch(removedEndpointIds);
      }
    });

    totalEndpointsAdded = changedOrNewEndpoints.length;
    totalEndpointsRemoved = removedEndpointIds.length;
  }

  if (totalEndpointsRemoved > 0) {
    log.info(`Removed ${totalEndpointsRemoved} endpoint node(s) no longer in OpenAPI spec`);
  }

  if (allSpecsParsed) {
    db.setMeta(
      META.OPENAPI_INDEXED_FAMILIES,
      JSON.stringify(Array.from(parsedSpecFamilies).sort())
    );
  }

  return {
    endpointsAdded: totalEndpointsAdded,
    endpointsRemoved: totalEndpointsRemoved,
    specVersion,
    cached: fromCache,
    graphChanged,
    endpointSetChanged,
  };
}
