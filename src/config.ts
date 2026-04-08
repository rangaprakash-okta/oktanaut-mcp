import { readFileSync } from "fs";
import { log } from "./log";
import { getOktanautConfigPath, getOktanautStatePath, resolveHomePath } from "./paths";
import { DEFAULT_ALLOWED_FETCH_DOMAINS } from "./policies";

// ============================================================================
// Types
// ============================================================================

export interface OktanautModels {
  summarize: string; // file summarization (high volume)
  extractEdges: string; // README/changelog edge extraction (per-repo)
  extractPatterns: string; // doc page pattern extraction (per-URL)
  classify: string; // query classification (per user query, hot path)
}

export interface ModelPricing {
  inputPerM: number;  // USD per 1M input tokens
  outputPerM: number; // USD per 1M output tokens
}

/**
 * Pricing table for known models (per 1M tokens).
 * Keyed by normalized model segments so both "claude-sonnet-4-6" and
 * "claude-4-6-sonnet" resolve to the same pricing entry.
 *
 * To add a new model: add an entry with any alias — the lookup normalizes
 * segments before matching, so order doesn't matter.
 */
export const MODEL_PRICING: Record<string, ModelPricing> = {
  // Haiku family
  "claude-haiku-4-5-20251001": { inputPerM: 0.80, outputPerM: 4.00 },
  "claude-3-5-haiku-20241022": { inputPerM: 0.80, outputPerM: 4.00 },
  "claude-4-5-haiku":          { inputPerM: 0.80, outputPerM: 4.00 },
  // Sonnet family
  "claude-sonnet-4-6":         { inputPerM: 3.00, outputPerM: 15.00 },
  "claude-4-6-sonnet":         { inputPerM: 3.00, outputPerM: 15.00 },
  // Opus family
  "claude-opus-4-6":           { inputPerM: 15.00, outputPerM: 75.00 },
  "claude-4-6-opus":           { inputPerM: 15.00, outputPerM: 75.00 },
};

/**
 * Look up pricing for a model. Uses exact match first, then normalized
 * segment matching to handle alias variants (e.g. claude-4-6-sonnet vs claude-sonnet-4-6).
 */
export function getModelPricing(model: string): ModelPricing | null {
  // Exact match
  if (MODEL_PRICING[model]) return MODEL_PRICING[model];

  // Normalized match
  const norm = normalizeModelSegments(model);
  for (const [key, pricing] of Object.entries(MODEL_PRICING)) {
    if (normalizeModelSegments(key) === norm) return pricing;
  }

  return null;
}

interface OpenAIModel {
  id: string;
  object: string;
  created?: number;
  owned_by?: string;
}

interface OpenAIModelsResponse {
  object: string;
  data: OpenAIModel[];
}

interface ModelDiscoveryResult {
  available: string[];
  error?: string;
}

export interface DataManagerConfig {
  refreshThresholds: {
    sdkRepos: number; // ms; 0 = disabled; default: 24h
    openapi: number; // ms; 0 = disabled; default: 7d
    webCrawl: number; // ms; 0 = disabled; default: 7d
    summaries: number; // ms; 0 = disabled; default: 1h (LLM repair, only when INDEX_MODE=semantic)
  };
  autoRepairOnStartup: boolean; // default: true
  backgroundRefreshEnabled: boolean; // default: true
  healthLogRetention: number; // max rows in health_log; default: 500
}

export type OktanautClientProfile = 'claude' | 'codex' | 'generic';
export type OktanautOutputMode = 'pretty' | 'json';

export interface OktanautConfig {
  samplesDir: string;
  dbPath: string;
  logPath: string;
  openApiSpecs: string[];
  allowedFetchDomains: string[];
  models: OktanautModels;
  dataManager: DataManagerConfig;
  clientProfile: OktanautClientProfile;
  outputMode: OktanautOutputMode;
  anthropicApiKey?: string;
  llmBaseUrl: string;          // LLM server URL for model discovery + API calls (config-driven)
  enforcerMode: "block" | "audit" | "off";
  analyticsEnabled: boolean;
}

// ============================================================================
// Constants
// ============================================================================

// ── Parsing & Indexing ──

/** Max file size to process during indexing (1 MB). Larger files are skipped. */
export const MAX_FILE_SIZE = 1024 * 1024;

/** FTS5 chunk size in characters. Sized to hold complete functions/classes for semantic search. */
export const MAX_CHUNK_SIZE = 3000;

/** HTTP fetch timeout for OpenAPI specs, crawl, etc. (15 seconds) */
export const FETCH_TIMEOUT_MS = 15_000;

/** Max characters in fetch_article response. Keeps tool response within context budget. */
export const MAX_RESPONSE_CHARS = 15_000;

/** Head chars to keep when truncating articles. Preserves title + intro. */
export const ARTICLE_HEAD_CHARS = 3_000;

/** Pattern content excerpt limit for LLM extraction. (3000 chars) */
export const PATTERN_EXCERPT_CHARS = 3_000;

/** Changelog excerpt limit in characters for breaking change detection. */
export const CHANGELOG_EXCERPT_CHARS = 4_000;

/** Changelog line limit for breaking change detection. */
export const CHANGELOG_LINE_LIMIT = 400;

/** Rate-limit delay between web fetches in ms. Prevents hammering okta.com. */
export const CRAWL_DELAY_MS = 500;

/** Max repos to tree-walk during discovery. gh CLI handles its own rate limiting;
 *  this cap exists only to bound the wall-clock time of a coverage run. Set high
 *  enough to cover the full Okta GitHub org (~200 active repos). */
export const DISCOVERY_TREE_WALK_LIMIT = 200;

/** Max concurrent batch size for summarization. Prevents API rate-limit storms. */
export const SUMMARIZE_BATCH_SIZE = 20;

/** Classifier component filter limit. Top N candidates for Haiku classification. */
export const CLASSIFIER_TOP_N = 20;

/** Sync subprocess timeout (30 seconds). */
export const SYNC_SUBPROCESS_TIMEOUT_MS = 30_000;

/** SessionStart hook timeout. Claude Code hooks use seconds, not milliseconds. */
export const HOOK_TIMEOUT_SECONDS = 30;

// ── Confidence Thresholds ──
// These define verdict boundaries. See corroboration.md for rationale.

/** Minimum confidence for CONFIRMED verdict. Asserted as fact. */
export const CONFIDENCE_CONFIRMED = 0.9;

/** Minimum confidence for PROBABLE verdict. Stated as "likely". */
export const CONFIDENCE_PROBABLE = 0.75;

/** Upper bound for PROBABLE (exclusive). Between PROBABLE and CONFIRMED. */
export const CONFIDENCE_PROBABLE_MAX = 0.89;

/** Default confidence for FTS-only results with no graph edges. Maps to PROBABLE. */
export const CONFIDENCE_FTS_ONLY = 0.8;

/** Classifier reranking threshold. Below this, skip reranking. */
export const CLASSIFIER_CONFIDENCE_THRESHOLD = 0.5;

/** Max seed-sourced results promoted to top of search results. Bounded to prevent noise. */
export const MAX_SEED_PROMOTIONS = 2;

// ── Server Startup ──

/** Freshness threshold for knowledge graph index (24 hours). Stale answers are worse than slow startup. */
export const INDEX_FRESHNESS_THRESHOLD_MS = 24 * 60 * 60 * 1000;

/** Grace period after stale index detected before accepting requests (2 seconds). Allows integrity check to start. */
export const SERVER_READY_DELAY_MS = 2_000;

/** Classifier execution timeout per query (5 seconds). Falls back gracefully on timeout — search proceeds without re-ranking. */
export const CLASSIFIER_TIMEOUT_MS = 5_000;

// ── Skill Delivery ──
// Multi-layer delivery: ~/.claude/CLAUDE.md (guaranteed injection) + MCP resources (detailed content).
// Version marker in CLAUDE.md allows auto-repair when skills change.

/** Skill delivery version. Bump when skill content or delivery mechanism changes. Triggers CLAUDE.md regeneration. */
export const SKILL_DELIVERY_VERSION = "0.7.0";

/** Path to the global CLAUDE.md file that Claude Code auto-loads in every session. */
export const GLOBAL_CLAUDE_MD_PATH = "~/.claude/CLAUDE.md";

/** Marker prefix in CLAUDE.md for version detection. Format: <!-- oktanaut:VERSION --> */
export const CLAUDE_MD_MARKER_PREFIX = "<!-- oktanaut:";

/** Git pull staleness threshold in seconds (24 hours). Used by the SessionStart hook. */
export const GIT_PULL_STALENESS_SECONDS = 86400;

/** Default number of days to analyze in `oktanaut analytics` (7 days) */
export const ANALYTICS_DEFAULT_DAYS = 7;

// ── Kaizen / Self-Healing ──

/** Age window before auto-extracted SDK edges are considered stale enough to decay. */
export const SDK_EDGE_DECAY_WINDOW_DAYS = 180;

/** Age window before auto-extracted SDK edges are considered stale enough to decay, in ms. */
export const SDK_EDGE_DECAY_WINDOW_MS = SDK_EDGE_DECAY_WINDOW_DAYS * 24 * 60 * 60 * 1000;

/** Confidence targeted by the auto-extracted SDK edge decay pass. */
export const SDK_EDGE_DECAY_TARGET_CONFIDENCE = 0.75;

/** Confidence reduction applied to stale auto-extracted SDK edges. */
export const SDK_EDGE_DECAY_STEP = 0.10;

/** Once decayed below this threshold, the edge is marked stale. */
export const SDK_EDGE_DECAY_STALE_THRESHOLD = 0.50;

/** Stale-edge reason recorded when the SDK age decay policy fires. */
export const SDK_EDGE_DECAY_REASON = 'age_180d';
// ── Fetch Article ──

/** Cache TTL for raw GitHub SDK source files. Reduced from 90d to 7d per security review. */
export const RAW_GITHUB_CACHE_TTL = '7d';

/** Default cache TTL for fetched articles. Reduced from 30d to 3d per security review. */
export const ARTICLE_CACHE_TTL = '3d';

/** Max redirect hops when fetching articles. developer.okta.com does 2-hop canonicalization (case + trailing slash). */
export const FETCH_MAX_REDIRECTS = 3;

/** Max response size to read for fetch_article before failing closed. Prevents oversized pages from exhausting memory. */
export const FETCH_MAX_RESPONSE_BYTES = 5 * 1024 * 1024;

/** Minimum response length to accept (shorter = likely JS-rendered page). */
export const FETCH_MIN_CONTENT_LENGTH = 200;

// ── Edge Detection Confidence ──

/** Parity gap confidence for Terraform nodes (parity parser). */
export const PARITY_GAP_CONFIDENCE_TF = 0.9;

/** Parity gap confidence for SDK methods (parity parser). */
export const PARITY_GAP_CONFIDENCE_SDK = 0.85;

/** Maximum PARITY_GAP edges to include in traversal results. Prevents gap edges from consuming result limit. */
export const PARITY_GAP_TRAVERSAL_CAP = 5;

/** Changelog breaking change BREAKS/REPLACED_BY confidence. */
export const CHANGELOG_BREAKING_CONFIDENCE = 0.75;

/** Terraform WRAPPED_BY edge confidence (edge-detector). */
export const TF_WRAPPED_BY_CONFIDENCE = 0.85;

/** Prefix match confidence for IMPLEMENTED_BY edges (edge-detector). */
export const CONFIDENCE_PREFIX_MATCH = 0.65;

// ── Summarizer ──

/** Comment-to-code ratio threshold for high-doc-coverage detection. */
export const HIGH_COMMENT_RATIO = 0.5;

// ── Component Cache ──

/** TTL for cached component names in classifier (ms). */
export const COMPONENT_CACHE_TTL_MS = 5 * 60 * 1000;

// ── Pipeline Checkpoints ──

/** Checkpoint staleness threshold (24 hours in ms). Checkpoints older than this are ignored on resume. */
export const CHECKPOINT_STALENESS_MS = 24 * 60 * 60 * 1000;

// ── Process Timeouts ──

/** MCP server restart: pgrep/kill timeout (ms). */
export const MCP_RESTART_TIMEOUT_MS = 5_000;

/** Max help-doc URLs to validate per Kaizen run. Keeps incremental sync bounded. */
export const KAIZEN_URL_CHECK_BATCH_SIZE = 25;

/** Timeout for a single Kaizen help-doc URL HEAD request (ms). */
export const KAIZEN_URL_CHECK_TIMEOUT_MS = 8_000;

/** Recheck healthy help-doc URLs weekly. */
export const KAIZEN_URL_RECHECK_OK_MS = 7 * 24 * 60 * 60 * 1000;

/** Recheck confirmed 404 help-doc URLs monthly. */
export const KAIZEN_URL_RECHECK_404_MS = 30 * 24 * 60 * 60 * 1000;

/** Back off transient Kaizen URL check failures for 6 hours. */
export const KAIZEN_URL_RECHECK_ERROR_MS = 6 * 60 * 60 * 1000;

/** Confidence reduction applied once when a help-doc URL first transitions to 404. */
export const KAIZEN_URL_STALE_CONFIDENCE_DECAY = 0.15;

// ── Validation Limits ──

/** Max length for query/identifier/node_id inputs in Zod schemas. */
export const MAX_INPUT_LENGTH = 500;

/** Max IDs in a single batch SQL query. Larger arrays are chunked. Security: prevents unbounded IN clauses. */
export const MAX_BATCH_SIZE = 500;

// ── Retention Policies ──

/** Max rows in unknown_queries table. Excess pruned on sweep. */
export const RETENTION_UNKNOWN_QUERIES = 1000;

/** Max rows in sync_log table. Excess pruned on sweep. */
export const RETENTION_SYNC_LOG = 500;

/** Stale edges older than this (days) are deleted on sweep. */
export const RETENTION_STALE_EDGES_DAYS = 30;

/** LLM usage records older than this (days) are deleted on sweep. */
export const RETENTION_LLM_USAGE_DAYS = 90;

// ── Chunk Quality Filtering ──

/** Minimum chunk size in characters. Chunks smaller than this are filtered out. */
export const MIN_CHUNK_SIZE = 50;

/** Markers indicating a file is auto-generated. Detected in file header (first 500 chars). */
export const GENERATED_FILE_MARKERS = [
  'DO NOT EDIT',
  'auto-generated',
  'Code generated by',
  'THIS FILE IS GENERATED',
  'Autogenerated',
];

/** Threshold for import-heavy chunks. Chunks with >80% import lines are filtered out. */
export const IMPORT_LINE_THRESHOLD = 0.8;

/** Post-index chunk integrity thresholds. Types below these % trigger repair + warning. */
export const CHUNK_INTEGRITY_THRESHOLDS: Record<string, number> = {
  endpoint: 0.9,   // Endpoints MUST have chunks (created by openapi parser)
  help_doc: 0.5,   // Help docs may have some without chunks (e.g. index pages)
};

// ── Shared Helpers ──
// Small utilities used across multiple modules. Defined here to avoid duplication.

/** Map confidence score to verdict string. Used by search and traverse tools. */
export function verdictFromConfidence(confidence: number): string {
  if (confidence >= CONFIDENCE_CONFIRMED) return "CONFIRMED";
  if (confidence >= CONFIDENCE_PROBABLE) return "PROBABLE";
  return "UNDOCUMENTED";
}

/** Safely extract error message from unknown catch value. */
export function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

// ── Repo Tier Levels ──
// Sync frequency tiers for repository indexing. Maps directly to database tier values.

/** All valid repo tier levels. Active repos sync daily, moderate every 3 days, etc. */
export const REPO_TIERS = ["active", "moderate", "low", "frozen"] as const;

/** Sync interval in days per tier. Frozen = -1 (never syncs). */
export const TIER_SYNC_INTERVALS: Record<typeof REPO_TIERS[number], number> = {
  active: 1,
  moderate: 3,
  low: 7,
  frozen: -1,
};

/** Default refresh interval for seeded crawl targets. */
export const CRAWL_TARGET_SEED_REFRESH = '7d';

/** Max DOCUMENTED_BY edges per endpoint from the help-doc-linker. Caps noise from broad topic matches. */
export const HELP_DOC_LINKER_MAX_DOCS_PER_ENDPOINT = 10;

// ── Shared Directory Skip Lists ──
// Canonical list of directories to skip during repo traversal.
// Used by repo parser, edge detector, and summarizer.

/** Directories to skip during repo traversal (Set for O(1) lookup). */
export const SKIP_DIRS = new Set([
  "node_modules",
  ".git",
  ".github",
  "dist",
  "build",
  "__pycache__",
  ".pytest_cache",
  "vendor",
  ".gradle",
  "target",
  "coverage",
  ".nyc_output",
  "test",
  "tests",
  "__tests__",
  "testing",
  "testdata",
  "test-data",
  "fixtures",
]);

/** Path fragments to skip during summarization (substring match). */
export const SKIP_DIR_PATHS = [
  "/dist/",
  "dist/",
  "/build/",
  "build/",
  "/__pycache__/",
  "/generated/",
  "/node_modules/",
  "/tests/",
  "/test/",
  "/cypress/",
  "/fixtures/",
  "/.github/",
  "/docs/",
];

// ── Config defaults ──

/** Default LLM base URL — used in mergeWithDefaults when config has no llmBaseUrl. */
const DEFAULT_LLM_BASE_URL = "https://api.anthropic.com";

function defaultDbPath(): string {
  return getOktanautStatePath("oktanaut.db");
}

function defaultLogPath(): string {
  return getOktanautStatePath("oktanaut.log");
}

const DEFAULT_OPEN_API_SPECS = [
  "https://raw.githubusercontent.com/okta/okta-management-openapi-spec/master/dist/current/management-minimal.yaml",
  "https://raw.githubusercontent.com/okta/okta-management-openapi-spec/master/dist/current/idp-minimal.yaml",
  "https://raw.githubusercontent.com/okta/okta-management-openapi-spec/master/dist/current/oauth-minimal.yaml",
];

/**
 * Hardcoded domain superset. Config-provided allowedFetchDomains entries must match
 * one of these patterns. Prevents SSRF via malicious config overrides.
 * Security: FINDING-08 — allowedFetchDomains config override could enable SSRF.
 */
const ALLOWED_DOMAIN_SUPERSET = ['*.okta.com', 'github.com/okta/*', 'raw.githubusercontent.com/okta/*'];

/**
 * Validate that all entries in allowedFetchDomains are subsets of the hardcoded superset.
 * Rejects domains that could enable SSRF (e.g., attacker-controlled domains).
 */
function validateAllowedDomains(domains: string[]): string[] {
  const validDomains: string[] = [];
  for (const domain of domains) {
    const isAllowed = ALLOWED_DOMAIN_SUPERSET.some(supersetPattern => {
      if (supersetPattern === domain) return true;
      // *.okta.com allows any subdomain pattern matching *.okta.com or okta.com
      if (supersetPattern.startsWith('*.')) {
        const supersetDomain = supersetPattern.slice(2);
        if (domain.startsWith('*.')) {
          const candidateDomain = domain.slice(2);
          return candidateDomain === supersetDomain || candidateDomain.endsWith('.' + supersetDomain);
        }
        return domain === supersetDomain || domain.endsWith('.' + supersetDomain);
      }
      // github.com/okta/* allows any path under github.com/okta/
      if (supersetPattern.includes('/')) {
        return domain.startsWith(supersetPattern.replace(/\*$/, ''));
      }
      return false;
    });
    if (isAllowed) {
      validDomains.push(domain);
    } else {
      log.warn('Rejected disallowed fetch domain from config', `"${domain}" not in hardcoded superset`);
    }
  }
  return validDomains.length > 0 ? validDomains : [...DEFAULT_ALLOWED_FETCH_DOMAINS];
}

/**
 * Validate a configured LLM base URL.
 * Requires HTTPS and rejects private/loopback addresses — a compromised config
 * file with a localhost URL would redirect every LLM call (including the
 * Authorization bearer token and full prompt content) to an attacker-controlled
 * server.
 *
 * Returns the URL if valid, undefined if invalid (callers fall back to default).
 */
function validateLlmBaseUrl(url: string | undefined): string | undefined {
  if (!url) return undefined;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:') {
      log.warn('llmBaseUrl rejected — must use HTTPS to protect API credentials', url);
      return undefined;
    }
    const hostname = parsed.hostname;
    const isPrivate =
      hostname === 'localhost' ||
      hostname === '127.0.0.1' ||
      hostname === '::1' ||
      hostname === '0.0.0.0' ||
      /^10\./.test(hostname) ||
      /^192\.168\./.test(hostname) ||
      /^172\.(1[6-9]|2\d|3[0-1])\./.test(hostname) ||
      hostname.endsWith('.local') ||
      hostname.endsWith('.internal');
    if (isPrivate) {
      log.warn('llmBaseUrl rejected — private/loopback address would steal API credentials', url);
      return undefined;
    }
    return url;
  } catch {
    log.warn('llmBaseUrl rejected — invalid URL', url);
    return undefined;
  }
}

/**
 * Resolve llmBaseUrl with precedence: LLM_SERVER_URL env > config file > DEFAULT_LLM_BASE_URL.
 * Always returns a valid URL string.
 */
function resolveLlmBaseUrl(configValue: string | undefined): string {
  // Env var takes highest precedence
  if (process.env.LLM_SERVER_URL) {
    return validateLlmBaseUrl(process.env.LLM_SERVER_URL) ?? DEFAULT_LLM_BASE_URL;
  }
  // Config file value
  if (configValue) {
    return validateLlmBaseUrl(configValue) ?? DEFAULT_LLM_BASE_URL;
  }
  // Default
  return DEFAULT_LLM_BASE_URL;
}

/** Static fallback used when the LLM base URL is unreachable. Never read from env. */
export const HAIKU_FALLBACK = "claude-4-5-haiku";
export const DEFAULT_MODELS: OktanautModels = {
  summarize:       HAIKU_FALLBACK,
  extractEdges:    HAIKU_FALLBACK,
  extractPatterns: HAIKU_FALLBACK,
  classify:        HAIKU_FALLBACK,
};

const DEFAULT_DATA_MANAGER: DataManagerConfig = {
  refreshThresholds: {
    sdkRepos: 24 * 60 * 60 * 1000,
    openapi: 7 * 24 * 60 * 60 * 1000,
    webCrawl: 7 * 24 * 60 * 60 * 1000,
    summaries: 60 * 60 * 1000,
  },
  autoRepairOnStartup: process.env.OKTANAUT_AUTO_REPAIR !== "false",
  backgroundRefreshEnabled: process.env.OKTANAUT_AUTO_SYNC !== "false",
  healthLogRetention: 500,
};

const VALID_CLIENT_PROFILES = ['claude', 'codex', 'generic'] as const;
const VALID_OUTPUT_MODES = ['pretty', 'json'] as const;

function parseClientProfile(value: string | undefined): OktanautClientProfile {
  const normalized = (value ?? 'claude').toLowerCase();
  if (!VALID_CLIENT_PROFILES.includes(normalized as typeof VALID_CLIENT_PROFILES[number])) {
    throw new Error(
      `Invalid OKTANAUT_CLIENT_PROFILE: "${value}". Must be one of: ${VALID_CLIENT_PROFILES.join(', ')}`,
    );
  }
  return normalized as OktanautClientProfile;
}

function parseOutputMode(
  value: string | undefined,
  clientProfile: OktanautClientProfile,
): OktanautOutputMode {
  if (value === undefined) {
    return clientProfile === 'claude' ? 'pretty' : 'json';
  }

  const normalized = value.toLowerCase();
  if (!VALID_OUTPUT_MODES.includes(normalized as typeof VALID_OUTPUT_MODES[number])) {
    throw new Error(
      `Invalid OKTANAUT_OUTPUT_MODE: "${value}". Must be one of: ${VALID_OUTPUT_MODES.join(', ')}`,
    );
  }
  return normalized as OktanautOutputMode;
}

// ============================================================================
// LLM Server Model Discovery
// ============================================================================

/**
 * Fetch the list of available model IDs from the LLM server's /v1/models endpoint.
 * Returns an empty array on any error — callers fall back to defaults.
 */
async function discoverAvailableModels(
  serverUrl: string,
): Promise<ModelDiscoveryResult> {
  try {
    const apiKey   = process.env.ANTHROPIC_API_KEY;
    const authTok  = process.env.ANTHROPIC_AUTH_TOKEN;
    const bearerToken = apiKey ?? authTok;
    const headers: Record<string, string> = bearerToken
      ? { Authorization: `Bearer ${bearerToken}` }
      : {};

    const response = await fetch(`${serverUrl}/v1/models`, {
      headers,
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }
    const data = (await response.json()) as OpenAIModelsResponse;

    return { available: data.data.map((m) => m.id) };
  } catch (err: unknown) {
    return {
      available: [],
      error: errorMessage(err),
    };
  }
}

export async function fetchAvailableModels(
  serverUrl: string,
): Promise<string[]> {
  const { available } = await discoverAvailableModels(serverUrl);
  return available;
}

/**
 * Normalize a model name into a canonical set of segments for fuzzy matching.
 * "claude-sonnet-4-6" and "claude-4-6-sonnet" both produce the same sorted set.
 */
function normalizeModelSegments(model: string): string {
  return model.toLowerCase().split("-").sort().join("-");
}

/**
 * Find a model in the available list by exact match first, then by alias/fuzzy match.
 * Returns the server-side model ID or null if no match.
 */
function resolveModelAlias(
  requested: string,
  available: string[],
): string | null {
  // Exact match
  if (available.includes(requested)) return requested;

  // Fuzzy match: normalize segments and compare
  const requestedNorm = normalizeModelSegments(requested);
  for (const candidate of available) {
    if (normalizeModelSegments(candidate) === requestedNorm) return candidate;
  }

  return null;
}

/**
 * Pick the best model for a task.
 * Priority: env override (exact or alias match) → first available → fallback.
 * Logs a warning when an env override is set but doesn't match any server model.
 */
function pickModel(
  envOverride: string | undefined,
  available: string[],
  fallback: string,
): string {
  // 1. Env override takes highest priority
  if (envOverride !== undefined) {
    const resolved = resolveModelAlias(envOverride, available);
    if (resolved) {
      if (resolved !== envOverride) {
        log.info(
          `Model alias resolved: ${envOverride} → ${resolved}`,
        );
      }
      return resolved;
    }
    log.warn(
      `Model override "${envOverride}" not found on server`,
      `Available: ${available.slice(0, 5).join(", ")}${available.length > 5 ? ` … +${available.length - 5} more` : ""}. Trying intended model "${fallback}".`,
    );
  }
  // 2. Try the intended model (fallback) against the available list —
  //    this is the model the task was designed for (e.g. Haiku for summarization)
  if (available.length > 0) {
    const intended = resolveModelAlias(fallback, available);
    if (intended) return intended;
    // 3. Intended model not on server — use first available
    return available[0];
  }
  // 4. Server unreachable — use fallback string as-is
  return fallback;
}

/**
 * Resolve OktanautModels by querying the LLM server for its available models.
 *
 * Resolution order per task:
 *   1. OKTANAUT_MODEL_* env var (if the model exists on the server)
 *   2. First model returned by /v1/models
 *   3. fallback (env-based defaults — safe even when the server is unreachable)
 */
export async function loadModelsFromServer(
  serverUrl: string,
  fallback: OktanautModels = DEFAULT_MODELS,
): Promise<OktanautModels> {
  const { available, error } = await discoverAvailableModels(serverUrl);
  if (available.length === 0) {
    if (error) {
      log.warn(
        "Model discovery unavailable — using defaults",
        `${serverUrl}: ${error}`,
      );
    } else {
      log.warn(
        "Model server returned no models — using defaults",
        `server: ${serverUrl}`,
      );
    }
    return fallback;
  }

  log.success(
    `Loaded ${available.length} model${available.length === 1 ? "" : "s"} from ${serverUrl}`,
    available.slice(0, 3).join(", ") + (available.length > 3 ? ` … +${available.length - 3} more` : ""),
  );

  return {
    summarize: pickModel(
      process.env.OKTANAUT_MODEL_SUMMARIZE,
      available,
      fallback.summarize,
    ),
    extractEdges: pickModel(
      process.env.OKTANAUT_MODEL_EXTRACT_EDGES,
      available,
      fallback.extractEdges,
    ),
    extractPatterns: pickModel(
      process.env.OKTANAUT_MODEL_EXTRACT_PATTERNS,
      available,
      fallback.extractPatterns,
    ),
    classify: pickModel(
      process.env.OKTANAUT_MODEL_CLASSIFY,
      available,
      fallback.classify,
    ),
  };
}

function hasConfiguredModelAccess(config: OktanautConfig): boolean {
  return Boolean(
    process.env.ANTHROPIC_API_KEY ||
    process.env.ANTHROPIC_AUTH_TOKEN ||
    config.anthropicApiKey,
  );
}

/**
 * Fetch live models from the LLM server and write them into config.models.
 * Call once at process startup, after loadConfig(). Safe to call multiple times.
 *
 * Resolution order per slot:
 *   1. First model returned by /v1/models  (live, from config.llmBaseUrl)
 *   2. Static HAIKU_FALLBACK               (if server is unreachable)
 */
export async function resolveModels(config: OktanautConfig): Promise<void> {
  if (!hasConfiguredModelAccess(config)) {
    return;
  }

  const resolved  = await loadModelsFromServer(config.llmBaseUrl, config.models);
  config.models   = resolved;
}

// ============================================================================
// Utility Functions
// ============================================================================

/**
 * Parse an environment variable as an integer with validation.
 * Throws an error if the value is not a valid integer.
 */
function parseIntEnv(name: string, value: string): number {
  const parsed = parseInt(value, 10);
  if (Number.isNaN(parsed)) {
    throw new Error(`Invalid value for ${name}: "${value}" is not a valid integer`);
  }
  return parsed;
}

/**
 * Attempt to load config from a file path
 * Returns null if file doesn't exist, throws on parse error
 */
function loadConfigFromFile(filePath: string): Record<string, unknown> | null {
  try {
    const content = readFileSync(filePath, "utf-8");
    const parsed = JSON.parse(content);
    return parsed;
  } catch (err: unknown) {
    // ENOENT means file doesn't exist, return null
    if (err instanceof Error && "code" in err && err.code === "ENOENT") {
      return null;
    }
    // SyntaxError means invalid JSON, add file path context
    if (err instanceof SyntaxError) {
      throw new Error(
        `Invalid JSON in config file ${filePath}: ${err.message}`,
      );
    }
    // Any other error is a real problem, throw it
    throw err;
  }
}

/**
 * Merge a partial config with defaults
 */
function mergeWithDefaults(partial: Record<string, unknown>): OktanautConfig {
  if (!partial || typeof partial !== "object") {
    partial = {};
  }
  // Default samplesDir to ~/.oktanaut/samples when not configured
  if (!partial.samplesDir) {
    partial.samplesDir = getOktanautStatePath("samples");
  }
  if (typeof partial.samplesDir !== "string") {
    throw new Error("samplesDir must be a string");
  }
  if (
    partial.openApiSpecs !== undefined &&
    !Array.isArray(partial.openApiSpecs)
  ) {
    throw new Error("openApiSpecs must be an array of strings");
  }
  if (
    partial.allowedFetchDomains !== undefined &&
    !Array.isArray(partial.allowedFetchDomains)
  ) {
    throw new Error("allowedFetchDomains must be an array of strings");
  }

  const partialDm =
    (partial.dataManager as Partial<DataManagerConfig> | undefined) ?? {};
  const apiKey = (partial.anthropicApiKey as string | undefined) || undefined;
  const enforcerModeStr =
    process.env.OKTANAUT_ENFORCER_MODE ||
    (partial.enforcerMode as string | undefined) ||
    "block";
  const VALID_ENFORCER_MODES = ['block', 'audit', 'off'] as const;
  if (!VALID_ENFORCER_MODES.includes(enforcerModeStr as typeof VALID_ENFORCER_MODES[number])) {
    throw new Error(`Invalid OKTANAUT_ENFORCER_MODE: "${enforcerModeStr}". Must be one of: block, audit, off`);
  }
  const enforcerMode = enforcerModeStr as "block" | "audit" | "off";
  const analyticsEnabled =
    process.env.OKTANAUT_ANALYTICS_ENABLED !== undefined
      ? process.env.OKTANAUT_ANALYTICS_ENABLED !== "false"
      : (partial.analyticsEnabled as boolean | undefined) ?? true;
  const clientProfile = parseClientProfile(
    process.env.OKTANAUT_CLIENT_PROFILE ||
    (partial.clientProfile as string | undefined),
  );
  const outputMode = parseOutputMode(
    process.env.OKTANAUT_OUTPUT_MODE ||
    (partial.outputMode as string | undefined),
    clientProfile,
  );
  return {
    samplesDir: resolveHomePath(partial.samplesDir as string),
    dbPath: resolveHomePath(
      (partial.dbPath as string | undefined) || defaultDbPath(),
    ),
    logPath: resolveHomePath(
      (partial.logPath as string | undefined) || defaultLogPath(),
    ),
    openApiSpecs:
      Array.isArray(partial.openApiSpecs) && (partial.openApiSpecs as string[]).length > 0
        ? (partial.openApiSpecs as string[])
        : DEFAULT_OPEN_API_SPECS,
    allowedFetchDomains: partial.allowedFetchDomains
      ? validateAllowedDomains(partial.allowedFetchDomains as string[])
      : [...DEFAULT_ALLOWED_FETCH_DOMAINS],
    anthropicApiKey: apiKey,
    llmBaseUrl: resolveLlmBaseUrl(partial.llmBaseUrl as string | undefined),
    // Models start as static fallbacks — resolveModels() overwrites them at
    // startup by fetching the live list from config.llmBaseUrl.
    models: { ...DEFAULT_MODELS },
    clientProfile,
    outputMode,
    enforcerMode,
    analyticsEnabled,
    dataManager: {
      refreshThresholds: {
        sdkRepos:
          process.env.OKTANAUT_REFRESH_SDK !== undefined
            ? parseIntEnv('OKTANAUT_REFRESH_SDK', process.env.OKTANAUT_REFRESH_SDK)
            : (partialDm.refreshThresholds?.sdkRepos ??
              DEFAULT_DATA_MANAGER.refreshThresholds.sdkRepos),
        openapi:
          process.env.OKTANAUT_REFRESH_OPENAPI !== undefined
            ? parseIntEnv('OKTANAUT_REFRESH_OPENAPI', process.env.OKTANAUT_REFRESH_OPENAPI)
            : (partialDm.refreshThresholds?.openapi ??
              DEFAULT_DATA_MANAGER.refreshThresholds.openapi),
        webCrawl:
          process.env.OKTANAUT_REFRESH_CRAWL !== undefined
            ? parseIntEnv('OKTANAUT_REFRESH_CRAWL', process.env.OKTANAUT_REFRESH_CRAWL)
            : (partialDm.refreshThresholds?.webCrawl ??
              DEFAULT_DATA_MANAGER.refreshThresholds.webCrawl),
        summaries:
          process.env.OKTANAUT_REFRESH_SUMMARIES !== undefined
            ? parseIntEnv('OKTANAUT_REFRESH_SUMMARIES', process.env.OKTANAUT_REFRESH_SUMMARIES)
            : (partialDm.refreshThresholds?.summaries ??
              DEFAULT_DATA_MANAGER.refreshThresholds.summaries),
      },
      autoRepairOnStartup:
        process.env.OKTANAUT_AUTO_REPAIR !== "false" &&
        (partialDm.autoRepairOnStartup ??
          DEFAULT_DATA_MANAGER.autoRepairOnStartup),
      backgroundRefreshEnabled:
        process.env.OKTANAUT_AUTO_SYNC !== "false" &&
        (partialDm.backgroundRefreshEnabled ??
          DEFAULT_DATA_MANAGER.backgroundRefreshEnabled),
      healthLogRetention:
        partialDm.healthLogRetention ?? DEFAULT_DATA_MANAGER.healthLogRetention,
    },
  };
}

// ============================================================================
// Main Config Loader
// ============================================================================

/**
 * Resolve process-level Anthropic credentials from the environment and config.
 *
 * Resolution order:
 * 1. ANTHROPIC_API_KEY already set in env — no-op
 * 2. ANTHROPIC_AUTH_TOKEN set (Claude Code proxy) — leave it as bearer auth
 * 3. anthropicApiKey in config — set ANTHROPIC_API_KEY
 *
 * This is the single place that resolves the API key for all downstream
 * consumers (readme-extractor, summarizer, classifier, pattern-extractor).
 */
function ensureApiKey(config: OktanautConfig): void {
  // ANTHROPIC_AUTH_TOKEN is handled natively by the Anthropic SDK as
  // "Authorization: Bearer <token>" — do NOT copy it to ANTHROPIC_API_KEY,
  // which would force the SDK to send "x-api-key" instead and break Bearer auth.
  if (!process.env.ANTHROPIC_API_KEY) {
    if (process.env.ANTHROPIC_AUTH_TOKEN) {
      // SDK picks this up automatically as Bearer auth — no copy needed
    } else if (config.anthropicApiKey) {
      process.env.ANTHROPIC_API_KEY = config.anthropicApiKey;
    }
  }

  // Route LLM calls through the configured base URL.
  // env var takes precedence; config file is the fallback so it works
  // without re-exporting env vars in every shell session.
  if (!process.env.ANTHROPIC_BASE_URL && config.llmBaseUrl) {
    process.env.ANTHROPIC_BASE_URL = config.llmBaseUrl;
  }
}

/**
 * Load config from (in order of precedence):
 * 1. OKTANAUT_CONFIG_PATH environment variable (full config file override — for tests)
 * 2. OKTANAUT_SAMPLES_DIR environment variable (for samplesDir only)
 * 3. Default user config file
 * 4. Bare defaults (allows MCP server to start with empty graph)
 *
 * Also resolves ANTHROPIC_API_KEY for downstream LLM callers.
 */
export function loadConfig(): OktanautConfig {
  let config: OktanautConfig;
  const configPath = getOktanautConfigPath();

  // Check 1: OKTANAUT_CONFIG_PATH — full config file override (tests use this
  // to avoid overwriting the default user config path)
  if (process.env.OKTANAUT_CONFIG_PATH) {
    const overrideConfig = loadConfigFromFile(configPath);
    if (overrideConfig) {
      config = mergeWithDefaults(overrideConfig);
    } else {
      throw new Error(
        `Config file not found at OKTANAUT_CONFIG_PATH: ${configPath}`,
      );
    }
  } else if (process.env.OKTANAUT_SAMPLES_DIR) {
    // Check 2: OKTANAUT_SAMPLES_DIR environment variable
    config = mergeWithDefaults({
      samplesDir: process.env.OKTANAUT_SAMPLES_DIR,
    });
  } else {
    // Check 3: default user config file
    const oktanautConfig = loadConfigFromFile(configPath);
    if (oktanautConfig) {
      config = mergeWithDefaults(oktanautConfig);
    } else {
      // Check 4: No config found — use bare defaults so the MCP server can
      // start with an empty graph. CLI commands that need repos will detect
      // the missing samples directory and prompt for setup.
      log.warn(
        'No config file found — starting with defaults',
        'Run `oktanaut setup` for full functionality',
      );
      config = mergeWithDefaults({});
    }
  }

  ensureApiKey(config);
  return config;
}
