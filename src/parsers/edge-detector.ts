import { readdirSync, readFileSync, lstatSync } from 'fs';
import { join, basename, extname, sep } from 'path';
import type { DB, Edge, Node } from '../db';
import { MAX_FILE_SIZE, SKIP_DIRS, TF_WRAPPED_BY_CONFIDENCE, CONFIDENCE_PREFIX_MATCH, errorMessage } from '../config';
import { log } from '../log';

export interface EdgeDetectorResult {
  implementedByAdded: number;
  wrappedByAdded: number;
  filesProcessed: number;
  filesErrored: number;
}

/**
 * Strip comment lines to reduce false positives from commented-out code
 * Removes lines starting with //, #, or * (block comment continuation)
 */
function stripCommentLines(content: string): string {
  return content.split('\n')
    .filter(line => !line.trimStart().startsWith('//') && !line.trimStart().startsWith('#') && !line.trimStart().startsWith('*'))
    .join('\n');
}

/**
 * Per-language regex patterns for detecting HTTP call sites
 * Each pattern matches SDK source code and extracts endpoint paths
 */
const PATTERNS: Record<string, Array<{ pattern: RegExp; pathGroup: number }>> = {
  '.go': [
    // e.g. requestExecutor.Do(ctx, "GET", "/api/v1/apps", ...)
    {
      pattern:
        /requestExecutor\.Do\([^,]+,\s*"(GET|POST|PUT|DELETE|PATCH)"\s*,\s*"([^"]+)"/g,
      pathGroup: 2,
    },
    // e.g. url.Parse("/api/v1/apps/")
    { pattern: /url\.Parse\s*\(\s*"(\/api\/v1\/[^"]+)"/g, pathGroup: 1 },
    // NEW: fmt.Sprintf path construction
    { pattern: /fmt\.Sprintf\s*\(\s*"(\/api\/v1\/[^"]+)"/g, pathGroup: 1 },
    // NEW: string assignment with /api/v1/ prefix
    { pattern: /=\s*"(\/api\/v1\/[^"]+)"/g, pathGroup: 1 },
    // e.g. "/api/v1/apps" string literal near function definition
    { pattern: /"(\/api\/v1\/[^"]+)"/g, pathGroup: 1 },
  ],
  '.java': [
    {
      pattern:
        /restTemplate\.(get|post|put|delete)[A-Za-z]*\([^,]*"([^"]*\/api\/v1\/[^"]+)"/gi,
      pathGroup: 2,
    },
    // NEW: @ApiOperation and @Path annotations
    { pattern: /@(?:ApiOperation|Path)\s*\([^)]*(?:path|value)\s*=\s*"(\/api\/v1\/[^"]+)"/gi, pathGroup: 1 },
    { pattern: /"(\/api\/v1\/[^"]+)"/g, pathGroup: 1 },
  ],
  '.ts': [
    // e.g. this.http.get(`/api/v1/apps/${id}`)
    {
      pattern: /(?:fetch|http)\.[a-z]+\s*\(\s*`(\/api\/v1\/[^`]+)`/g,
      pathGroup: 1,
    },
    // NEW: path constants (const XYZPATH = '/api/v1/...')
    { pattern: /=\s*['"`](\/api\/v1\/[^'"`]+)['"`]/g, pathGroup: 1 },
    { pattern: /"(\/api\/v1\/[^"]+)"/g, pathGroup: 1 },
  ],
  '.js': [
    {
      pattern: /(?:fetch|http)\.[a-z]+\s*\(\s*`(\/api\/v1\/[^`]+)`/g,
      pathGroup: 1,
    },
    // NEW: path constants (mirror .ts additions)
    { pattern: /=\s*['"`](\/api\/v1\/[^'"`]+)['"`]/g, pathGroup: 1 },
    { pattern: /"(\/api\/v1\/[^"]+)"/g, pathGroup: 1 },
  ],
  '.py': [
    {
      pattern:
        /requests\.(get|post|put|delete)\s*\(\s*[^,]*"([^"]*\/api\/v1\/[^"]+)"/g,
      pathGroup: 2,
    },
    // NEW: f-strings and .format() paths
    { pattern: /f"(\/api\/v1\/[^"]+)"/g, pathGroup: 1 },
    { pattern: /"(\/api\/v1\/[^"]+)"\.format/g, pathGroup: 1 },
    { pattern: /"(\/api\/v1\/[^"]+)"/g, pathGroup: 1 },
  ],
};

/**
 * Pattern for detecting Terraform resource schema field definitions
 * Matches: "field_name": { Type: schema.TypeString, ... }
 * Requires field name to start with letter, allows digits and underscores
 */
const TF_FIELD_PATTERN =
  /"([a-z][a-z0-9_]+)"\s*:\s*\{[^}]*Type\s*:\s*schema\.Type/g;

/**
 * Maps Terraform provider SDK API method names to endpoint node ID patterns
 * Used to translate SDK method calls to Okta API endpoints
 */
const TF_SDK_TO_ENDPOINT: Record<string, string> = {
  // Application API
  'CreateApplication': 'POST /api/v1/apps',
  'ReplaceApplication': 'PUT /api/v1/apps/{appId}',
  'GetApplication': 'GET /api/v1/apps/{appId}',
  'DeleteApplication': 'DELETE /api/v1/apps/{appId}',
  'ListApplications': 'GET /api/v1/apps',
  // User API
  'CreateUser': 'POST /api/v1/users',
  'UpdateUser': 'POST /api/v1/users/{userId}',
  'GetUser': 'GET /api/v1/users/{userId}',
  'DeactivateUser': 'DELETE /api/v1/users/{userId}',
  'ListUsers': 'GET /api/v1/users',
  // Group API
  'CreateGroup': 'POST /api/v1/groups',
  'UpdateGroup': 'PUT /api/v1/groups/{groupId}',
  'GetGroup': 'GET /api/v1/groups/{groupId}',
  'DeleteGroup': 'DELETE /api/v1/groups/{groupId}',
  'ListGroups': 'GET /api/v1/groups',
  // Policy API
  'CreatePolicy': 'POST /api/v1/policies',
  'UpdatePolicy': 'PUT /api/v1/policies/{policyId}',
  'GetPolicy': 'GET /api/v1/policies/{policyId}',
  'DeletePolicy': 'DELETE /api/v1/policies/{policyId}',
  // Auth Server
  'CreateAuthorizationServer': 'POST /api/v1/authorizationServers',
  'UpdateAuthorizationServer': 'PUT /api/v1/authorizationServers/{authServerId}',
  'GetAuthorizationServer': 'GET /api/v1/authorizationServers/{authServerId}',
};

// SKIP_DIRS and MAX_FILE_SIZE imported from config.ts (single source of truth)

/**
 * Normalize API paths by replacing ID-like segments with {param}
 * Examples:
 *   /api/v1/apps/00u1234abc → /api/v1/apps/{param}
 *   /api/v1/apps/${appId}/users → /api/v1/apps/{param}/users
 */
export function normalizeApiPath(path: string): string {
  return path
    .replace(/\/[0-9a-f]{20,}/gi, '/{param}') // long hex IDs
    .replace(/\/00[a-z0-9]{10,}/gi, '/{param}') // Okta-style IDs (00u..., 0oa...)
    .replace(/\/\$\{[^}]+\}/g, '/{param}') // template literals ${...}
    .replace(/\/[A-Z_]+$/g, '/{param}') // UPPERCASE constant IDs at end
    .replace(/\$\{[^}]+\}/g, '{param}') // template variables in middle
    .replace(/`[^`]*`/g, ''); // remove template literal artifacts
}

/** Cached endpoint lookup maps — built once per detectEdges() call, reused across all files */
interface EndpointCache {
  byRawPath: Map<string, string>;         // raw path → node id
  byNormalizedPath: Map<string, string>;   // normalized path → node id
}

interface FileScanResult {
  implementedByEdges: Edge[];
  wrappedByEdges: Edge[];
  sdkMethodNodes: Map<string, Node>;
  filesProcessed: number;
  filesErrored: number;
  processedFiles: Set<string>;
  presentEligibleFiles: Set<string>;
}

const EDGE_DETECTOR_SOURCES = ['sdk', 'terraform'] as const;
const EDGE_DETECTOR_RELATIONSHIPS = ['IMPLEMENTED_BY', 'WRAPPED_BY'] as const;

function buildEndpointCache(db: DB): EndpointCache {
  const rows = db.queryNodesByType('endpoint');
  const byRawPath = new Map<string, string>();
  const byNormalizedPath = new Map<string, string>();
  for (const row of rows) {
    const pathPart = row.name.replace(/^[A-Z]+ /, '');
    byRawPath.set(pathPart, row.id);
    const normalized = normalizeApiPath(pathPart);
    if (normalized) byNormalizedPath.set(normalized, row.id);
  }
  return { byRawPath, byNormalizedPath };
}

/**
 * Find endpoint node using pre-built cache (O(1) lookup instead of O(n) scan)
 * Tier 1: Exact match (0.95)
 * Tier 2: Normalized match (0.75)
 * Tier 3: Prefix match (0.65) — fallback for longer paths with missing segments
 */
function findEndpointNode(cache: EndpointCache, rawPath: string): { id: string; confidence: number } | null {
  // Tier 1: Exact match
  const exactId = cache.byRawPath.get(rawPath);
  if (exactId) return { id: exactId, confidence: 0.95 };

  const normalized = normalizeApiPath(rawPath);
  if (!normalized) return null;

  // Tier 2: Normalized match
  const normId = cache.byNormalizedPath.get(normalized);
  if (normId) return { id: normId, confidence: 0.75 };

  // Tier 3: Prefix match — strip path segments from right until match found
  // E.g. /api/v1/apps/{id}/users matches /api/v1/apps when no exact match exists
  const segments = normalized.split('/').filter(Boolean);
  for (let len = segments.length - 1; len >= 3; len--) {
    const prefix = '/' + segments.slice(0, len).join('/');
    const prefixId = cache.byNormalizedPath.get(prefix);
    if (prefixId) return { id: prefixId, confidence: CONFIDENCE_PREFIX_MATCH };
  }

  return null;
}

/**
 * Extract method name from file path and line context
 * Simple heuristic: look for function/method definition near the path
 */
function extractMethodName(
  filePath: string,
  lines: string[],
  lineNumber: number
): string {
  // Look backwards from the current line to find the nearest function definition.
  for (let i = lineNumber; i >= Math.max(0, lineNumber - 20); i--) {
    const line = lines[i] || '';
    // Match function/method definitions (Go, Java, TS, JS, Python)
    const match =
      line.match(/(?:func|def|function|method)\s+\(?\w+\)?\s+(\w+)\s*\(/) ||
      line.match(/(?:func)\s+\(\w+\s+\*?\w+\)\s+(\w+)\s*\(/) ||
      line.match(/public\s+(?:static\s+)?(?:\w+\s+)?(\w+)\s*\(/);
    if (match) {
      return match[1];
    }
  }
  return basename(filePath).replace(/\.[^.]+$/, '');
}

function buildLineOffsets(content: string): number[] {
  const offsets = [0];
  for (let i = 0; i < content.length; i++) {
    if (content.charCodeAt(i) === 10) offsets.push(i + 1);
  }
  return offsets;
}

function lineNumberForOffset(lineOffsets: number[], offset: number): number {
  let low = 0;
  let high = lineOffsets.length - 1;

  while (low <= high) {
    const mid = Math.floor((low + high) / 2);
    if (lineOffsets[mid] <= offset) {
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }

  return Math.max(high, 0);
}

/**
 * Process Terraform resource file to detect WRAPPED_BY edges via SDK method calls
 * Extracts schema fields and maps SDK method calls to Okta API endpoints
 */
function processTerraformFile(
  filePath: string,
  content: string,
  repoName: string,
  db: DB,
  result: { implementedByEdges: Edge[]; wrappedByEdges: Edge[] },
  endpointCache?: EndpointCache
): void {
  const now = new Date().toISOString();

  // Step 1: Extract schema field names from this resource file
  const fields: string[] = [];
  let m: RegExpExecArray | null;
  while ((m = TF_FIELD_PATTERN.exec(content)) !== null) {
    if (m[1].length > 2) fields.push(m[1]); // skip noise like "id"
  }
  if (fields.length === 0) return;

  // Step 2: Find SDK method calls in Update/Create functions
  // Pattern: client.SomethingAPI.MethodName(
  const sdkCallPattern = /client\.\w+API\.(\w+)\(/g;
  const sdkMethods: string[] = [];
  while ((m = sdkCallPattern.exec(content)) !== null) {
    sdkMethods.push(m[1]);
  }

  // Step 3: Find matching endpoint for this resource
  // Prefer Update/Replace methods first, then Create
  const priority = ['Replace', 'Update', 'Create', 'Get', 'List'];
  let endpointPath: string | null = null;
  for (const prefix of priority) {
    const match = sdkMethods.find(method => method.startsWith(prefix));
    if (match && TF_SDK_TO_ENDPOINT[match]) {
      endpointPath = TF_SDK_TO_ENDPOINT[match];
      break;
    }
  }
  if (!endpointPath) return;

  // Step 4: Find the endpoint node — prefer cache (O(1)), fallback to direct DB lookup
  const endpointNode = endpointCache
    ? findEndpointNode(endpointCache, endpointPath)
    : (() => { const n = db.getNode(`endpoint:${endpointPath}`); return n ? { id: n.id, confidence: 0.9 } : null; })();
  if (!endpointNode) return;

  // Step 5: Get resource name from file path
  // e.g. resource_okta_app_oauth.go → okta_app_oauth
  const fileName = basename(filePath, '.go');
  const resourceName = fileName.replace(/^resource_/, '').replace(/^data_source_/, '');

  // Step 6: Create WRAPPED_BY edges for each field
  for (const field of fields) {
    const tfFieldId = `tf_field:${repoName}:${resourceName}:${field}`;

    // Upsert the tf_field node
    db.upsertNode({
      id: tfFieldId,
      type: 'tf_field',
      name: `${resourceName}.${field}`,
      source: 'terraform',
      metadata: { resource: resourceName, field, file: filePath },
      indexed_at: now,
    });
    db.insertChunk(tfFieldId, `${resourceName} ${field} terraform provider field`);

    // Create WRAPPED_BY edge
    const edge: Edge = {
      from_id: tfFieldId,
      to_id: endpointNode.id,
      relationship: 'WRAPPED_BY',
      confidence: TF_WRAPPED_BY_CONFIDENCE,
      source: 'terraform',
      metadata: {
        file: filePath,
        resource: resourceName,
        field,
        api_path: endpointPath,
        statement: `${resourceName}.${field} in terraform-provider-okta wraps the ${endpointPath} Okta API endpoint.`,
      },
      detected_at: now,
    };

    result.wrappedByEdges.push(edge);
  }
}

/**
 * Process IMPLEMENTED_BY edges for one SDK source file.
 */
function processSdkFile(
  filePath: string,
  repoName: string,
  content: string,
  result: { implementedByEdges: Edge[]; wrappedByEdges: Edge[]; sdkMethodNodes: Map<string, Node> },
  endpointCache?: EndpointCache
): void {
  const strippedContent = stripCommentLines(content);
  const lines = strippedContent.split('\n');
  const lineOffsets = buildLineOffsets(strippedContent);
  const now = new Date().toISOString();

  const ext = extname(filePath).toLowerCase();
  const patterns = PATTERNS[ext];
  if (!patterns) return;

  for (const patternObj of patterns) {
    const pattern = patternObj.pattern;
    const pathGroup = patternObj.pathGroup;
    let match;

    // Reset regex state for global patterns
    pattern.lastIndex = 0;

    while ((match = pattern.exec(strippedContent)) !== null) {
      const apiPath = match[pathGroup];
      if (!apiPath || !apiPath.includes('/api/v1/')) continue;

      const endpoint = endpointCache ? findEndpointNode(endpointCache, apiPath) : null;
      if (!endpoint) continue;

      const lineNumber = lineNumberForOffset(lineOffsets, match.index);
      const methodName = extractMethodName(filePath, lines, lineNumber);
      const sdkMethodId = `sdk_method:${repoName}:${methodName}:${apiPath}`;
      const endpointNodeId = endpoint.id;
      const edge: Edge = {
        from_id: sdkMethodId,
        to_id: endpoint.id,
        relationship: 'IMPLEMENTED_BY',
        confidence: endpoint.confidence,
        source: 'sdk',
        metadata: {
          owner: 'edge-detector',
          file: filePath,
          line: lineNumber + 1,
          method: methodName,
          api_path: apiPath,
          statement: `${methodName} implements the ${endpointNodeId.replace('endpoint:', '')} API endpoint.`,
        },
        detected_at: now,
      };

      result.sdkMethodNodes.set(sdkMethodId, {
        id: sdkMethodId,
        type: 'sdk_method',
        name: `${methodName} (${apiPath})`,
        source: 'sdk',
        metadata: {
          owner: 'edge-detector',
          file: filePath,
          method: methodName,
          api_path: apiPath,
        },
        indexed_at: now,
      });

      result.implementedByEdges.push(edge);
    }
  }
}

function emptyFileScanResult(): FileScanResult {
  return {
    implementedByEdges: [],
    wrappedByEdges: [],
    sdkMethodNodes: new Map(),
    filesProcessed: 0,
    filesErrored: 0,
    processedFiles: new Set(),
    presentEligibleFiles: new Set(),
  };
}

function mergeFileScanResult(target: FileScanResult, incoming: FileScanResult): void {
  target.implementedByEdges.push(...incoming.implementedByEdges);
  target.wrappedByEdges.push(...incoming.wrappedByEdges);
  for (const [nodeId, node] of incoming.sdkMethodNodes) target.sdkMethodNodes.set(nodeId, node);
  target.filesProcessed += incoming.filesProcessed;
  target.filesErrored += incoming.filesErrored;
  for (const filePath of incoming.processedFiles) target.processedFiles.add(filePath);
  for (const filePath of incoming.presentEligibleFiles) target.presentEligibleFiles.add(filePath);
}

function hasSkippedDir(filePath: string): boolean {
  return filePath.split(/[\\/]/).some(segment => SKIP_DIRS.has(segment));
}

function analyzeFileCandidate(
  filePath: string,
  repoName: string,
  db: DB,
  isTerriformRepo: boolean,
  endpointCache?: EndpointCache,
): FileScanResult {
  const result = emptyFileScanResult();

  if (hasSkippedDir(filePath)) return result;

  let stat: ReturnType<typeof lstatSync>;
  try {
    stat = lstatSync(filePath);
  } catch {
    return result;
  }

  if (stat.isSymbolicLink() || stat.size > MAX_FILE_SIZE) {
    return result;
  }

  const ext = extname(filePath).toLowerCase();
  const isSdkFile = Boolean(PATTERNS[ext]);
  const isTerraformFile = isTerriformRepo && ext === '.go' && !filePath.includes('_test.go');
  if (!isSdkFile && !isTerraformFile) {
    return result;
  }

  result.presentEligibleFiles.add(filePath);

  let content: string;
  try {
    content = readFileSync(filePath, 'utf-8');
  } catch (err: unknown) {
    result.filesErrored++;
    const message = errorMessage(err);
    log.warn('Edge detection: failed to read file', `${filePath} — ${message}`);
    return result;
  }

  try {
    if (isSdkFile) {
      processSdkFile(filePath, repoName, content, result, endpointCache);
    }
    if (isTerraformFile) {
      processTerraformFile(filePath, content, repoName, db, result, endpointCache);
    }
    result.filesProcessed++;
    result.processedFiles.add(filePath);
  } catch (err: unknown) {
    result.filesErrored++;
    const message = errorMessage(err);
    log.warn('Edge detection: failed to process file', `${filePath} — ${message}`);
  }

  return result;
}

/**
 * Walk directory tree and detect API call patterns.
 */
async function walkDirectory(
  dirPath: string,
  repoName: string,
  db: DB,
  isTerriformRepo: boolean,
  endpointCache?: EndpointCache
): Promise<FileScanResult> {
  const result = emptyFileScanResult();

  try {
    const entries = readdirSync(dirPath, { withFileTypes: true });

    for (const entry of entries) {
      const fullPath = join(dirPath, entry.name);

      // Skip certain directories
      if (entry.isDirectory() && SKIP_DIRS.has(entry.name)) {
        continue;
      }

      // Recursively walk subdirectories
      if (entry.isDirectory()) {
        const nested = await walkDirectory(fullPath, repoName, db, isTerriformRepo, endpointCache);
        mergeFileScanResult(result, nested);
        continue;
      }

      const fileResult = analyzeFileCandidate(fullPath, repoName, db, isTerriformRepo, endpointCache);
      mergeFileScanResult(result, fileResult);
    }
  } catch (err: unknown) {
    const message = errorMessage(err);
    log.warn('Error walking directory', `${dirPath} — ${message}`);
  }

  return result;
}

async function processChangedFiles(
  repoPath: string,
  repoName: string,
  db: DB,
  isTerriformRepo: boolean,
  changedFiles: readonly string[],
  endpointCache?: EndpointCache,
): Promise<FileScanResult> {
  const result = emptyFileScanResult();
  const uniqueFiles = [...new Set(changedFiles)];

  for (const relativePath of uniqueFiles) {
    const fullPath = join(repoPath, relativePath);
    const fileResult = analyzeFileCandidate(fullPath, repoName, db, isTerriformRepo, endpointCache);
    mergeFileScanResult(result, fileResult);
  }

  return result;
}

function edgeKey(edge: Pick<Edge, 'from_id' | 'to_id' | 'relationship'>): string {
  return `${edge.from_id}\u0000${edge.to_id}\u0000${edge.relationship}`;
}

function withTrailingSeparator(dirPath: string): string {
  return dirPath.endsWith('/') || dirPath.endsWith('\\') ? dirPath : `${dirPath}${sep}`;
}

/**
 * Main edge detector function
 * Walks samplesDir (or any directory), detects API patterns, creates IMPLEMENTED_BY and WRAPPED_BY edges
 */
export async function detectEdges(
  db: DB,
  samplesDir: string,
  repoNameFilter?: string[],
  changedFilesByRepo?: ReadonlyMap<string, readonly string[]>,
): Promise<EdgeDetectorResult> {
  let implementedByAdded = 0;
  let wrappedByAdded = 0;
  let totalFilesProcessed = 0;
  let totalFilesErrored = 0;
  const repoNames = repoNameFilter ? new Set(repoNameFilter) : null;

  // Build endpoint cache once — reused across all repos/files (eliminates N+1 queryNodesByType calls)
  const endpointCache = buildEndpointCache(db);

  // Walk each top-level repo directory separately so we can detect
  // per-repo whether it's a terraform provider (isTerriformRepo)
  let repoDirs: string[] = [];
  try {
    const entries = readdirSync(samplesDir, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      if (repoNames && !repoNames.has(entry.name)) continue;
      repoDirs.push(join(samplesDir, entry.name));
    }
  } catch {
    // samplesDir doesn't exist or isn't readable — treat as single dir
    if (!repoNames || repoNames.has(basename(samplesDir))) {
      repoDirs = [samplesDir];
    }
  }

  for (const repoPath of repoDirs) {
    const repoName = basename(repoPath);
    const isTerriformRepo = repoName.includes('terraform') && repoName.includes('okta');
    const changedFiles = changedFilesByRepo?.get(repoName);
    const result = changedFiles
      ? await processChangedFiles(repoPath, repoName, db, isTerriformRepo, changedFiles, endpointCache)
      : await walkDirectory(repoPath, repoName, db, isTerriformRepo, endpointCache);
    totalFilesProcessed += result.filesProcessed;
    totalFilesErrored += result.filesErrored;

    const existingEdgeRefs = changedFiles
      ? db.getEdgeRefsBySourcesAndFiles(
          EDGE_DETECTOR_SOURCES,
          [...new Set(changedFiles.map(filePath => join(repoPath, filePath)))],
          EDGE_DETECTOR_RELATIONSHIPS,
        )
      : db.getEdgeRefsBySourcesAndFilePrefix(
          EDGE_DETECTOR_SOURCES,
          withTrailingSeparator(repoPath),
          EDGE_DETECTOR_RELATIONSHIPS,
        );
    const existingSdkMethodNodeRefs = changedFiles
      ? db.getNodeRefsBySourcesAndFiles(
          ['sdk'],
          ['sdk_method'],
          [...new Set(changedFiles.map(filePath => join(repoPath, filePath)))],
        )
      : db.getNodeRefsBySourcesAndFilePrefix(
          ['sdk'],
          ['sdk_method'],
          withTrailingSeparator(repoPath),
        );

    const desiredEdges = [...result.implementedByEdges, ...result.wrappedByEdges];
    const desiredEdgeKeys = new Set(desiredEdges.map(edgeKey));
    const desiredSdkMethodNodeIds = new Set(result.sdkMethodNodes.keys());
    const existingFiles = new Set(existingEdgeRefs.map(edgeRef => edgeRef.file));
    for (const nodeRef of existingSdkMethodNodeRefs) {
      existingFiles.add(nodeRef.file);
    }
    const filesToReconcile = new Set(result.processedFiles);
    for (const filePath of existingFiles) {
      if (!result.presentEligibleFiles.has(filePath)) {
        filesToReconcile.add(filePath);
      }
    }
    const staleEdgeRefs = existingEdgeRefs.filter(
      edgeRef => filesToReconcile.has(edgeRef.file) && !desiredEdgeKeys.has(edgeKey(edgeRef)),
    );
    const staleSdkMethodNodeIds = [...new Set(
      existingSdkMethodNodeRefs
        .filter(nodeRef => filesToReconcile.has(nodeRef.file) && !desiredSdkMethodNodeIds.has(nodeRef.id))
        .map(nodeRef => nodeRef.id),
    )];

    db.transaction(() => {
      for (const node of result.sdkMethodNodes.values()) {
        db.upsertNode(node);
      }

      if (staleEdgeRefs.length > 0) {
        db.deleteEdgeRefs(staleEdgeRefs);
      }
      if (staleSdkMethodNodeIds.length > 0) {
        db.deleteNodesCascadeBatch(staleSdkMethodNodeIds);
      }

      for (const edge of result.implementedByEdges) {
        db.upsertEdge(edge);
        implementedByAdded++;
      }
      for (const edge of result.wrappedByEdges) {
        db.upsertEdge(edge);
        wrappedByAdded++;
      }
    });
  }

  if (totalFilesErrored > 0) {
    log.warn(`Edge detection: ${totalFilesErrored} files failed to process out of ${totalFilesProcessed + totalFilesErrored}`);
  }

  return {
    implementedByAdded,
    wrappedByAdded,
    filesProcessed: totalFilesProcessed,
    filesErrored: totalFilesErrored,
  };
}
