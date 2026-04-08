import Anthropic from '@anthropic-ai/sdk';
import { readFileSync, existsSync, realpathSync } from 'fs';
import { join, resolve, sep } from 'path';
import { createHash } from 'crypto';
import { DB } from './db';
import { loadConfig, SKIP_DIR_PATHS, SUMMARIZE_BATCH_SIZE, HIGH_COMMENT_RATIO, errorMessage } from './config';
import { modelFor, estimateCost, logUsage } from './llm';
import { META } from './meta';
import type { OktanautConfig } from './config';
import { log } from './log';
import { cancelCheck, waitForAbortableDelay } from './cancellation';

// Lazy client — created on first use after ensureApiKey() has run
let _lazyClient: Anthropic | null = null;
function getClient(): Anthropic {
  if (!_lazyClient) _lazyClient = new Anthropic({ baseURL: process.env.ANTHROPIC_BASE_URL });
  return _lazyClient;
}

// ============================================================================
// Mock client for testing
// ============================================================================

export interface MockAnthropicClientForSummarizer {
  messages: {
    create: (params: Parameters<typeof Anthropic.prototype.messages.create>[0]) => Promise<unknown>;
  };
}

// ============================================================================
// Error classification
// ============================================================================

export type SummaryErrorType = 'rate_limit' | 'timeout' | 'context_overflow' | 'api_error' | 'file_error';

export function classifyError(err: unknown): SummaryErrorType {
  const msg = err instanceof Error ? err.message.toLowerCase() : String(err);
  if (msg.includes('rate') || msg.includes('429') || msg.includes('too many')) return 'rate_limit';
  if (msg.includes('timeout') || msg.includes('timed out')) return 'timeout';
  if (msg.includes('context') || (msg.includes('token') && msg.includes('limit'))) return 'context_overflow';
  if (msg.includes('enoent') || msg.includes('no such file')) return 'file_error';
  return 'api_error';
}

// ============================================================================
// Filter functions
// ============================================================================

/**
 * Determine if a file should be summarized based on heuristics
 */
export function shouldSummarize(filePath: string, content: string): boolean {
  return !(
    filePath.includes('dist/') || filePath.includes('/dist/') || filePath.startsWith('dist/') ||
    filePath.includes('build/') || filePath.includes('/build/') || filePath.startsWith('build/') ||
    filePath.includes('/__pycache__/') || filePath.includes('/generated/') || filePath.includes('generated/') ||
    filePath.includes('/node_modules/') ||
    isMinified(content) ||
    isTestFile(filePath) ||
    content.trim().length < 200 ||
    isHighJSDocCoverage(content)
  );
}

/**
 * Check if content is minified (very long lines, few lines)
 */
export function isMinified(content: string): boolean {
  const lines = content.split('\n');
  if (lines.length === 0) return false;
  const longestLine = Math.max(...lines.map(l => l.length));
  return longestLine > 500 && lines.length < 5; // very long lines, very few of them
}

/**
 * Check if path matches test file patterns
 */
export function isTestFile(path: string): boolean {
  return /(_test\.(go|ts|js|py)|\.test\.(ts|js|tsx|jsx)|\.spec\.(ts|js|tsx|jsx))$/.test(path);
}

/**
 * Check if file has high documentation/comment coverage (>50%)
 */
export function isHighJSDocCoverage(content: string): boolean {
  const lines = content.split('\n').filter(l => l.trim().length > 0);
  if (lines.length === 0) return false;
  const commentLines = lines.filter(l => {
    const t = l.trim();
    return t.startsWith('//') || t.startsWith('*') || t.startsWith('/*') || t.startsWith('#') || t.startsWith('"""');
  });
  return commentLines.length / lines.length > HIGH_COMMENT_RATIO;
}

// ============================================================================
// Symbol extraction helpers
// ============================================================================

/**
 * Extract key symbols (functions, classes, etc.) from code
 */
export function extractSymbols(content: string): string[] {
  const patterns = [
    /(?:export\s+)?(?:async\s+)?function\s+(\w+)/g,
    /(?:export\s+)?class\s+(\w+)/g,
    /(?:export\s+)?interface\s+(\w+)/g,
    /(?:export\s+)?const\s+(\w+)\s*=/g,
    /^func\s+(\w+)/gm,      // Go
    /^def\s+(\w+)/gm,       // Python
    /^class\s+(\w+)/gm,     // Python
  ];
  const symbols = new Set<string>();
  for (const pattern of patterns) {
    let m;
    pattern.lastIndex = 0;
    while ((m = pattern.exec(content)) !== null && symbols.size < 5) {
      symbols.add(m[1]);
    }
  }
  return Array.from(symbols).slice(0, 5);
}

/**
 * Extract non-import lines from code (skip imports, package declarations, etc.)
 */
export function extractNonImportLines(content: string, maxChars: number): string {
  const lines = content.split('\n');
  let result = '';
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('import') &&
        !trimmed.startsWith('require') &&
        !trimmed.startsWith('from ') &&
        !trimmed.startsWith('package ') &&
        !trimmed.startsWith('using ')) {
      result += line + '\n';
      if (result.length >= maxChars) break;
    }
  }
  return result.substring(0, maxChars);
}

/**
 * Map file extension to human-readable language name
 */
export function getFileLanguage(filePath: string): string {
  const ext = filePath.split('.').pop()?.toLowerCase() || '';
  const map: Record<string, string> = {
    'ts': 'TypeScript', 'tsx': 'TypeScript',
    'js': 'JavaScript', 'jsx': 'JavaScript',
    'go': 'Go', 'java': 'Java', 'py': 'Python',
    'cs': 'C#', 'rb': 'Ruby', 'kt': 'Kotlin',
    'swift': 'Swift', 'tf': 'Terraform HCL',
  };
  return map[ext] || 'Unknown';
}

// ============================================================================
// Content hashing — skip LLM when input is unchanged
// ============================================================================

/** Bump this when changing the summarization prompt to invalidate cached summaries. */
const SUMMARIZER_PROMPT_VERSION = 'v2';

/**
 * Compute a deterministic hash of the input that will be sent to the LLM.
 * Includes prompt version and model so summaries auto-invalidate on changes.
 */
export function computeSummaryInputHash(language: string, preview: string, symbols: string[], nodeId?: string, model?: string): string {
  const input = `${SUMMARIZER_PROMPT_VERSION}|${model ?? ''}|${nodeId ?? ''}|${language}|${preview}|${symbols.join(',')}`;
  return createHash('sha256').update(input).digest('hex');
}

// ============================================================================
// Summary validation — reject low-quality LLM responses
// ============================================================================

/** Too-generic summary starters that indicate the LLM didn't understand the file. */
const GENERIC_STARTERS = /^(this file|exports?\s+(a|the|some)|contains?\s+(a|the)|defines?\s+(a|the|types?)|provides?\s+(a|the|helper)|a file that)\b/i;

/**
 * Validate an LLM-generated summary. Returns { valid: true } or { valid: false, reason }.
 */
export function validateSummary(summary: string): { valid: boolean; reason?: string } {
  if (!summary || summary.trim().length === 0) return { valid: false, reason: 'empty' };
  const words = summary.trim().split(/\s+/);
  if (words.length < 5) return { valid: false, reason: 'too_short' };
  if (words.length > 80) return { valid: false, reason: 'too_long' };
  if (GENERIC_STARTERS.test(summary.trim())) return { valid: false, reason: 'too_generic' };
  return { valid: true };
}

// ============================================================================
// Circuit breaker — stop calling API after repeated failures
// ============================================================================

export class CircuitBreaker {
  private failures = 0;
  private lastFailure = 0;
  private state: 'closed' | 'open' | 'half-open' = 'closed';
  private readonly threshold: number;
  private readonly resetTimeMs: number;

  constructor(threshold = 5, resetTimeMs = 30_000) {
    this.threshold = threshold;
    this.resetTimeMs = resetTimeMs;
  }

  shouldAllow(): boolean {
    if (this.state === 'closed') return true;
    if (this.state === 'open') {
      if (Date.now() - this.lastFailure > this.resetTimeMs) {
        this.state = 'half-open';
        return true;
      }
      return false;
    }
    // half-open: allow one test call
    return true;
  }

  recordSuccess(): void {
    this.failures = 0;
    this.state = 'closed';
  }

  recordFailure(): void {
    this.failures++;
    this.lastFailure = Date.now();
    if (this.failures >= this.threshold) {
      this.state = 'open';
    }
  }

  getState(): string { return this.state; }
}

// ============================================================================
// Core summarization function
// ============================================================================

/**
 * Summarize a code file using the configured summarization model.
 * Returns exactly one sentence describing what the file does.
 */
export async function summarizeFile(
  filePath: string,
  content: string,
  repoName: string,
  config: OktanautConfig,
  db: DB,
  _client?: MockAnthropicClientForSummarizer
): Promise<string> {
  const language = getFileLanguage(filePath);
  const symbols = extractSymbols(content);
  const preview = extractNonImportLines(content, 400);

  const anthropic = _client ?? getClient();
  const model = modelFor(config, 'summarize');
  const response = await anthropic.messages.create({
    model,
    temperature: 0,  // DETERMINISM — must always be 0
    max_tokens: 150,
    tools: [{
      name: 'summarize_file',
      description: 'Summarize a code file in one sentence',
      input_schema: {
        type: 'object' as const,
        properties: {
          summary: {
            type: 'string',
            description: 'One sentence describing what this file does for a developer',
          },
        },
        required: ['summary'],
      },
    }],
    tool_choice: { type: 'tool' as const, name: 'summarize_file' },
    messages: [{
      role: 'user',
      content: `Summarize this Okta SDK/sample/doc file in one sentence for a developer.
Explain what Okta capability it implements and what API endpoints or auth flows it interacts with.

Language: ${language}
Repository: ${repoName}
File: ${filePath}
Key exports: ${symbols.join(', ') || '(none)'}
Code preview:
${preview}

One sentence, max 50 words. Name the specific Okta API or auth flow.`,
    }],
  });

  if (!response || typeof response !== 'object' || !('usage' in response) || !('content' in response)) {
    throw new Error(`summarizeFile: unexpected response shape from ${model}`);
  }
  const typedResponse = response as { usage: { input_tokens: number; output_tokens: number }; content: Array<{ type: string; input?: unknown }> };
  logUsage(db, 'summarize', model, typedResponse.usage.input_tokens, typedResponse.usage.output_tokens,
    estimateCost(typedResponse.usage.input_tokens, typedResponse.usage.output_tokens, model));

  const toolUse = typedResponse.content.find((b) => b.type === 'tool_use');
  if (!toolUse || toolUse.type !== 'tool_use') {
    throw new Error(`summarizeFile: no tool_use response from ${model}`);
  }
  return (toolUse.input as { summary: string }).summary;
}

// ============================================================================
// Metadata-based summaries for non-file nodes (no LLM cost)
// ============================================================================

/**
 * Generate a summary from node metadata for types that don't have disk files.
 * Returns null if the node should be summarized via LLM instead.
 */
export function metadataSummary(nodeId: string, name: string, metadataStr: string | null): string | null {
  if (!metadataStr) return null;

  let meta: Record<string, unknown>;
  try {
    meta = JSON.parse(metadataStr);
  } catch {
    return null;
  }

  // Endpoint nodes: metadata has operationId, summary, tags, deprecated
  if (nodeId.startsWith('endpoint:')) {
    const parts: string[] = [];
    if (meta.summary) parts.push(String(meta.summary));
    if (meta.tags) parts.push(`Tags: ${Array.isArray(meta.tags) ? meta.tags.join(', ') : meta.tags}`);
    if (meta.deprecated) parts.push('(deprecated)');
    return parts.length > 0 ? `${name} — ${parts.join('. ')}` : null;
  }

  // TF field nodes: metadata has resource, field_name, type, required
  if (nodeId.startsWith('tf_field:')) {
    const parts: string[] = [];
    if (meta.resource && meta.field_name) parts.push(`Terraform field ${meta.field_name} on resource ${meta.resource}`);
    if (meta.type) parts.push(`type: ${meta.type}`);
    if (meta.required) parts.push('required');
    return parts.length > 0 ? parts.join(', ') : null;
  }

  // Breaking change nodes: name is descriptive enough
  if (nodeId.startsWith('sdk:') && name.includes(' v')) {
    return `Breaking change in ${name}`;
  }

  // Knowledge article / PR nodes
  if (nodeId.startsWith('pr:')) {
    return `Changelog entry: ${name}`;
  }

  return null;
}

// ============================================================================
// Main runner function
// ============================================================================

export interface SummarizerResult {
  summarised: number;
  skipped: number;
  errors: string[];
  errorCounts: Record<SummaryErrorType, number>;
}

export interface SummarizerOptions {
  signal?: AbortSignal;
  retryDelayMs?: number;
}

/**
 * Read a file only if it is safely confined under resolvedSamplesDir.
 * Blocks path traversal (../secret.txt) and symlink-based exfiltration.
 * Returns empty string if the path escapes the boundary, is a symlink, or is unreadable.
 */
function readConfinedFile(diskPath: string, resolvedSamplesDir: string): string {
  try {
    // realpathSync follows ALL symlinks (including intermediate dirs), unlike resolve().
    // This closes the symlink-escape attack where a symlink inside samplesDir points outside.
    const canonicalPath = realpathSync(diskPath);
    const canonicalSamplesDir = realpathSync(resolvedSamplesDir);
    if (!(canonicalPath.startsWith(canonicalSamplesDir + sep) || canonicalPath === canonicalSamplesDir)) {
      return '';
    }
    return readFileSync(diskPath, 'utf-8');
  } catch {
    return '';
  }
}

/**
 * Main runner: summarize all unsummarised nodes in the database
 */
export async function runSummarizer(
  db: DB,
  maxFiles: number = 500,
  _client?: MockAnthropicClientForSummarizer,
  options: SummarizerOptions = {},
): Promise<SummarizerResult> {
  const { signal, retryDelayMs = 2000 } = options;
  const result: SummarizerResult = {
    summarised: 0,
    skipped: 0,
    errors: [],
    errorCounts: { rate_limit: 0, timeout: 0, context_overflow: 0, api_error: 0, file_error: 0 }
  };

  if (cancelCheck(signal)) return result;

  // Check API availability first — ANTHROPIC_AUTH_TOKEN (bearer) is also valid
  if (!process.env.ANTHROPIC_API_KEY && !process.env.ANTHROPIC_AUTH_TOKEN) {
    const msg = 'Neither ANTHROPIC_API_KEY nor ANTHROPIC_AUTH_TOKEN set — skipping Tier 2 summarization';
    log.warn(msg);
    db.setMeta(META.LAST_SUMMARIZER_STATUS, 'skipped_no_api_key');
    return result;
  }

  const nodes = db.getUnsummarisedNodes();
  if (cancelCheck(signal)) return result;

  if (nodes.length === 0) {
    db.setMeta(META.LAST_SUMMARIZER_STATUS, 'completed_nothing_to_do');
    return result;
  }

  // Phase 0: Generate metadata-based summaries for non-file nodes ($0 cost)
  // Endpoints, tf_fields, breaking_changes, and knowledge_articles have rich metadata
  // that can be turned into summaries without LLM calls.
  const fileNodes: typeof nodes = [];
  let metadataSummariesAdded = 0;
  for (const node of nodes) {
    if (cancelCheck(signal)) return result;
    const summary = metadataSummary(node.id, node.name, node.metadata);
    if (summary) {
      try {
        if (cancelCheck(signal)) return result;
        db.transaction(() => {
          db.upsertSummary(node.id, summary, 'metadata', node.version ?? null, false);
          db.insertSummaryFTS(node.id, summary);
          db.markSummarySynced(node.id);
        });
        metadataSummariesAdded++;
        result.summarised++;
      } catch (err: unknown) {
        result.errors.push(`metadata summary failed for ${node.id}: ${errorMessage(err)}`);
      }
    } else {
      fileNodes.push(node);
    }
  }
  if (metadataSummariesAdded > 0) {
    log.info(`Generated ${metadataSummariesAdded} metadata-based summaries (no LLM cost)`);
  }

  const config = loadConfig();
  // Resolve once for path-confinement checks — all disk reads must stay under this prefix
  const resolvedSamplesDir = resolve(config.samplesDir);

  // Filter using path-only checks — skip known noise directories (from config.ts)
  // Use fileNodes (metadata-based nodes already handled above)
  const nodesToSummarise = fileNodes.filter(n => {
    const p = n.name;
    if (SKIP_DIR_PATHS.some(d => p.includes(d))) return false;
    if (isTestFile(p)) return false;
    return true;
  });
  // Prioritize SDK source files (sdk_method type) over docs/samples
  nodesToSummarise.sort((a, b) => {
    const score = (n: typeof a) =>
      n.id.startsWith('sdk_method:') ? 0 :
      n.id.startsWith('file:') && !n.name.includes('docs') ? 1 : 2;
    return score(a) - score(b);
  });

  // Cap for first run — rest picked up on daily sync (at 2s/call, 500 = ~50 sec at 20 concurrent)
  const capped = nodesToSummarise.slice(0, maxFiles);
  result.skipped = fileNodes.length - capped.length;

  // Process in batches
  const BATCH_SIZE = SUMMARIZE_BATCH_SIZE;
  const batches: typeof capped[] = [];
  for (let i = 0; i < capped.length; i += BATCH_SIZE) {
    batches.push(capped.slice(i, i + BATCH_SIZE));
  }
  log.info(`Summarising ${capped.length} files (${nodes.length - capped.length} skipped/deferred to sync)...`);

  // Circuit breaker: stop calling API after repeated failures
  const breaker = new CircuitBreaker(5, 30_000);
  let consecutiveRateLimits = 0;

  for (const batch of batches) {
    if (cancelCheck(signal)) return result;

    // Circuit breaker check: skip batch if API is down
    if (!breaker.shouldAllow()) {
      log.warn(`Circuit breaker open — skipping batch of ${batch.length} files`);
      result.skipped += batch.length;
      continue;
    }

    // Exponential backoff between batches on rate limits
    if (consecutiveRateLimits > 0) {
      const batchDelay = Math.min(1000 * Math.pow(2, consecutiveRateLimits), 30_000);
      log.info(`Rate limit backoff: waiting ${Math.round(batchDelay / 1000)}s before next batch...`);
      const completed = await waitForAbortableDelay(batchDelay, signal);
      if (!completed || cancelCheck(signal)) return result;
    }

    let batchHadRateLimit = false;
    const batchPromises = batch.map(async (node) => {
      const summarizeWithRetry = async () => {
        if (cancelCheck(signal)) return;
        try {
          // node.name format: "repoName/path/to/file.ts"
          const slashIdx = node.name.indexOf('/');
          const repoName = slashIdx > 0 ? node.name.substring(0, slashIdx) : node.name;
          const filePath = slashIdx > 0 ? node.name.substring(slashIdx + 1) : node.name;

          // Read actual file content from disk via the confinement helper — blocks
          // path traversal (../secret.txt) and symlink-based exfiltration.
          const diskPath = join(config.samplesDir, node.name);
          const content = readConfinedFile(diskPath, resolvedSamplesDir);
          if (cancelCheck(signal)) return;

          // Skip content-based filters if file unreadable, or apply full check
          if (content && !shouldSummarize(node.name, content)) {
            result.skipped++;
            return;
          }

          // Content hash check — skip LLM if input is unchanged
          if (content) {
            const language = getFileLanguage(filePath);
            const symbols = extractSymbols(content);
            const preview = extractNonImportLines(content, 400);
            const model = modelFor(config, 'summarize');
            const contentHash = computeSummaryInputHash(language, preview, symbols, node.id, model);
            const storedHash = db.getSummaryHash(node.id);
            if (storedHash === contentHash) {
              db.markSummarySynced(node.id);
              result.skipped++;
              return;
            }
            // Hash differs or no stored hash — proceed with LLM
            if (cancelCheck(signal)) return;
            const summary = await summarizeFile(filePath, content, repoName, config, db, _client);
            if (cancelCheck(signal)) return;

            // Validate before storing — hash is stored only on success.
            // If validation fails we do NOT store the hash so the next run retries.
            // Previously the hash was stored pre-validation, causing markSummarySynced()
            // to label the old stale summary as current on the next run (hash match → skip).
            if (summary) {
              const validation = validateSummary(summary);
              if (!validation.valid) {
                log.warn(`Summary rejected [${validation.reason}]: ${node.id}`);
                result.errors.push(`Summary rejected [${validation.reason}]: ${node.id}`);
                result.errorCounts.api_error++;
                return;
              }
              // Hash stored only after a validated summary — marks this content as processed
              db.putSummaryHash(node.id, contentHash);
            }
            return summary;
          }

          if (cancelCheck(signal)) return;
          return await summarizeFile(filePath, content || node.name, repoName, config, db, _client);
        } catch (err: unknown) {
          if (classifyError(err) === 'rate_limit') {
            if (cancelCheck(signal)) return;
            const delayCompleted = await waitForAbortableDelay(retryDelayMs, signal);
            if (!delayCompleted || cancelCheck(signal)) return;
            const slashIdx2 = node.name.indexOf('/');
            const repoName2 = slashIdx2 > 0 ? node.name.substring(0, slashIdx2) : node.name;
            const filePath2 = slashIdx2 > 0 ? node.name.substring(slashIdx2 + 1) : node.name;

            // Same confinement guard as the primary path — retry must not bypass it
            const diskPath2 = join(config.samplesDir, node.name);
            const content2 = readConfinedFile(diskPath2, resolvedSamplesDir);
            if (cancelCheck(signal)) return;

            if (content2 && !shouldSummarize(node.name, content2)) {
              result.skipped++;
              return;
            }

            if (cancelCheck(signal)) return;
            return await summarizeFile(filePath2, content2 || node.name, repoName2, config, db, _client);
          }
          throw err;
        }
      };

      try {
        const summary = await summarizeWithRetry();
        if (cancelCheck(signal)) return;

        // Only proceed if we got a summary (skip returns undefined)
        if (summary) {
          const sdkVersion = node.version ?? null;

          // Transaction-safe write: upsert to real table, then FTS, then mark synced
          // Note: db.transaction(fn) executes fn immediately inside a SQLite transaction
          if (cancelCheck(signal)) return;
          db.transaction(() => {
            db.upsertSummary(node.id, summary, modelFor(config, 'summarize'), sdkVersion, false);
            db.insertSummaryFTS(node.id, summary);
            db.markSummarySynced(node.id);
          });

          result.summarised++;
          breaker.recordSuccess();
        }
      } catch (err: unknown) {
        const errType = classifyError(err);
        result.errorCounts[errType]++;
        const errMsg = errorMessage(err);
        const msg = `Failed to summarise ${node.id} [${errType}]: ${errMsg}`;
        result.errors.push(msg);
        breaker.recordFailure();
        if (errType === 'rate_limit') batchHadRateLimit = true;
      }
    });

    await Promise.all(batchPromises);
    if (cancelCheck(signal)) return result;

    // Track consecutive rate-limited batches for backoff
    if (batchHadRateLimit) {
      consecutiveRateLimits++;
    } else {
      consecutiveRateLimits = 0;
    }
  }

  if (cancelCheck(signal)) return result;

  if (result.errors.length > 0) {
    const errorSummary = Object.entries(result.errorCounts)
      .filter(([, count]) => count > 0)
      .map(([type, count]) => `${type}: ${count}`)
      .join(', ');
    log.warn(`${result.errors.length} summarization failures`, errorSummary);
    if (result.errorCounts.rate_limit > 0) {
      log.warn(`${result.errorCounts.rate_limit} rate-limit errors (retried once each)`);
    }
  }

  const status = result.errors.length === 0 ? 'completed' :
                 result.summarised > 0 ? 'partial' : 'failed';
  db.setMeta(META.LAST_SUMMARIZER_STATUS, status);

  return result;
}
