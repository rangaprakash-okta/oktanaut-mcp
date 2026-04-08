import { Database } from 'bun:sqlite';
import { META } from './meta';
import { log } from './log';
import { PARITY_GAP_TRAVERSAL_CAP, MAX_BATCH_SIZE, errorMessage, RETENTION_STALE_EDGES_DAYS, RETENTION_UNKNOWN_QUERIES, RETENTION_SYNC_LOG, RETENTION_LLM_USAGE_DAYS } from './config';

// ============================================================================
// Types
// ============================================================================

export type NodeType =
  | 'endpoint'
  | 'sdk_method'
  | 'tf_resource'
  | 'tf_field'
  | 'sample_file'
  | 'auth_pattern'
  | 'error_code'
  | 'auth_type'
  | 'help_doc'
  | 'knowledge_article'
  | 'breaking_change';

export type RelationshipType =
  | 'IMPLEMENTED_BY'
  | 'WRAPPED_BY'
  | 'DEMONSTRATED_BY'
  | 'EXPLAINED_BY'
  | 'BREAKS'
  | 'REPLACED_BY'
  | 'INCOMPATIBLE_WITH'
  | 'REQUIRES'
  | 'ONLY_WORKS_IN'
  | 'CAUSES_ERROR'
  | 'DOCUMENTED_BY'
  | 'PARITY_GAP'
  | 'VERSION_ADDED'
  | 'VERSION_REMOVED'
  | 'UNDOCUMENTED'
  | 'UNSUPPORTED'
  | 'TRIGGERS'
  | 'CAUSES'
  | 'AFFECTS'
  | 'INCLUDES'
  | 'RECOMMENDED_FOR'
  | 'PREFERRED_OVER'
  | 'DEPRECATED'
  | 'INCLUDED_IN'
  | 'FIXES'
  | 'SUPPORTED_IN'
  | 'SAME_AS';

/**
 * Runtime set of valid relationship types — the only values allowed in the `relationship`
 * column. Extractors and upsertEdge validate against this to prevent LLM-generated
 * or otherwise untrusted edges from introducing arbitrary relationship strings that
 * escalate confidence scores or carry injection payloads.
 */
export const VALID_RELATIONSHIP_TYPES = new Set<string>([
  'IMPLEMENTED_BY', 'WRAPPED_BY', 'DEMONSTRATED_BY', 'EXPLAINED_BY', 'BREAKS',
  'REPLACED_BY', 'INCOMPATIBLE_WITH', 'REQUIRES', 'ONLY_WORKS_IN', 'CAUSES_ERROR',
  'DOCUMENTED_BY', 'PARITY_GAP', 'VERSION_ADDED', 'VERSION_REMOVED', 'UNDOCUMENTED',
  'UNSUPPORTED', 'TRIGGERS', 'CAUSES', 'AFFECTS', 'RECOMMENDED_FOR', 'PREFERRED_OVER',
  'DEPRECATED', 'INCLUDED_IN', 'INCLUDES', 'FIXES', 'SUPPORTED_IN', 'SAME_AS',
]);

export type SourceType =
  | 'sdk'
  | 'sample'
  | 'terraform'
  | 'openapi'
  | 'help-doc'
  | 'help-doc-linker'
  | 'sample-linker'
  | 'knowledge-article'
  | 'seed'
  | 'proximity-inferred'
  | 'readme-extracted'
  | 'web-extracted';

export interface Node {
  id: string;
  type: NodeType;
  name: string;
  metadata?: Record<string, unknown>;
  source: SourceType;
  url?: string;
  version?: string;
  indexed_at: string;
}

export interface Edge {
  from_id: string;
  to_id: string;
  relationship: RelationshipType;
  confidence: number;
  source: SourceType;
  metadata?: {
    version_range?: string;
    notes?: string;
    statement?: string;
    [key: string]: unknown;
  };
  detected_at: string;
}

interface SyncLogEntry {
  ran_at: string;
  type: string;
  duration_ms?: number;
  repos_processed?: number;
  nodes_added?: number;
  edges_added?: number;
  parity_gaps?: number;
  breaking_changes?: number;
  errors?: string;
}

// ============================================================================
// SQLite Row Types — typed shapes returned by bun:sqlite queries
// ============================================================================

/** Raw row from nodes table */
interface NodeRow {
  id: string;
  type: string;
  name: string;
  metadata: string | null;
  source: string;
  url: string | null;
  version: string | null;
  indexed_at: string;
}

/** Raw row from edges table */
interface EdgeRow {
  from_id: string;
  to_id: string;
  relationship: string;
  confidence: number;
  source: string;
  metadata: string | null;
  detected_at: string;
}

/** Raw row from web_cache table */
interface CacheRow {
  markdown: string;
  crawled_at: string;
  cache_policy: string;
  http_status: number;
}

/** Raw row from url_health table */
interface UrlHealthRow {
  url: string;
  last_checked_at: string;
  next_check_at: string;
  last_status: number | null;
  last_error: string | null;
  stale_confirmed_at: string | null;
}

/** Raw row from meta table */
interface MetaRow {
  value: string;
}

/** Raw row from health_log table */
interface HealthLogRow {
  source: string;
  status: string;
  nodes_added: number;
  edges_added: number;
  duration_ms: number | null;
  error: string | null;
  ran_at: string;
}

/** Raw row from sync_log table */
interface SyncLogRow {
  ran_at: string;
  type: string;
}

/** Raw row from node_summaries + FTS */
interface SummaryFTSRow {
  node_id: string;
  summary: string;
  rank: number;
}

/** Raw row from chunks_fts */
interface ChunkFTSRow {
  node_id: string;
  text: string;
  rank: number;
}

/** Raw row from sqlite_schema */
interface SchemaRow {
  sql: string;
}

/** Raw row from content_hashes */
interface HashRow {
  hash: string;
}

/** Raw row from repo_tiers table */
interface RepoTierRow {
  repo_name: string;
  tier: string;
  sync_interval_days: number;
  last_push_date: string | null;
  last_synced: string | null;
  consecutive_empty: number;
}

/** Public type for repo tier data */
export type TierLevel = 'active' | 'moderate' | 'low' | 'frozen';

export interface RepoTier {
  repoName: string;
  tier: TierLevel;
  syncIntervalDays: number;
  lastPushDate: string | null;
  lastSynced: string | null;
  consecutiveEmpty: number;
}

/** Raw row from enforcer_rules table */
interface EnforcerRuleRow {
  id: string;
  phase: string;
  name: string;
  check_type: string;
  prompt_template: string | null;
  severity: string;
  active: number;
  version: number;
  created_at: string;
  activated_at: string | null;
  activated_by: string | null;
}

/** Raw row from enforcer_failures table */
interface EnforcerFailureRow {
  id: number;
  audit_id: number;
  rule_id: string;
  severity: string;
  reason: string;
  tool: string;
  query: string;
  tool_result_snippet: string | null;
  failed_at: string;
}

// ============================================================================
// Database Schema
// ============================================================================

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS meta (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS nodes (
  id         TEXT PRIMARY KEY,
  type       TEXT NOT NULL,
  name       TEXT NOT NULL,
  metadata   TEXT,
  source     TEXT NOT NULL,
  url        TEXT,
  version    TEXT,
  indexed_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS edges (
  from_id      TEXT NOT NULL REFERENCES nodes(id),
  to_id        TEXT NOT NULL REFERENCES nodes(id),
  relationship TEXT NOT NULL,
  confidence   REAL NOT NULL DEFAULT 1.0,
  source       TEXT NOT NULL,
  metadata     TEXT,
  detected_at  TEXT NOT NULL,
  PRIMARY KEY (from_id, to_id, relationship)
);


CREATE VIRTUAL TABLE IF NOT EXISTS chunks_fts USING fts5(
  node_id UNINDEXED,
  text,
  tokenize = 'unicode61'
);

CREATE TABLE IF NOT EXISTS web_cache (
  url          TEXT PRIMARY KEY,
  markdown     TEXT NOT NULL,
  crawled_at   TEXT NOT NULL,
  cache_policy TEXT NOT NULL DEFAULT '30d',
  topic        TEXT,
  http_status  INTEGER NOT NULL DEFAULT 200
);

CREATE TABLE IF NOT EXISTS url_health (
  url                TEXT PRIMARY KEY,
  last_checked_at    TEXT NOT NULL,
  next_check_at      TEXT NOT NULL,
  last_status        INTEGER,
  last_error         TEXT,
  stale_confirmed_at TEXT
);

CREATE TABLE IF NOT EXISTS crawl_targets (
  url      TEXT PRIMARY KEY,
  policy   TEXT NOT NULL DEFAULT '7d',
  source   TEXT NOT NULL DEFAULT 'user',
  added_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS unknown_queries (
  query      TEXT NOT NULL,
  tool       TEXT NOT NULL,
  asked_at   TEXT NOT NULL,
  session_id TEXT
);

CREATE TABLE IF NOT EXISTS crawl_candidates (
  url             TEXT PRIMARY KEY,
  first_seen      TEXT NOT NULL,
  times_requested INTEGER NOT NULL DEFAULT 1,
  promoted        INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS stale_edges (
  from_id      TEXT NOT NULL,
  to_id        TEXT NOT NULL,
  relationship TEXT NOT NULL,
  reason       TEXT NOT NULL,
  flagged_at   TEXT NOT NULL,
  PRIMARY KEY (from_id, to_id, relationship)
);

CREATE TABLE IF NOT EXISTS sync_log (
  ran_at           TEXT NOT NULL,
  type             TEXT NOT NULL,
  duration_ms      INTEGER,
  repos_processed  INTEGER,
  nodes_added      INTEGER,
  edges_added      INTEGER,
  parity_gaps      INTEGER,
  breaking_changes INTEGER,
  errors           TEXT
);

CREATE TABLE IF NOT EXISTS node_summaries (
  node_id      TEXT PRIMARY KEY REFERENCES nodes(id) ON DELETE CASCADE,
  summary      TEXT NOT NULL,
  model        TEXT NOT NULL,
  sdk_version  TEXT,
  generated_at TEXT NOT NULL,
  synced       INTEGER NOT NULL DEFAULT 0
);

CREATE VIRTUAL TABLE IF NOT EXISTS summaries_fts USING fts5(
  node_id UNINDEXED,
  summary,
  tokenize = 'unicode61'
);

CREATE TABLE IF NOT EXISTS content_hashes (
  repo_name   TEXT NOT NULL,
  source_type TEXT NOT NULL,
  hash        TEXT NOT NULL,
  hashed_at   TEXT NOT NULL,
  PRIMARY KEY (repo_name, source_type)
);

CREATE TABLE IF NOT EXISTS llm_usage (
  ran_at     TEXT NOT NULL,
  task       TEXT NOT NULL,
  model      TEXT NOT NULL,
  input_tok  INTEGER,
  output_tok INTEGER,
  cost_usd   REAL,
  sync_type  TEXT
);

CREATE TABLE IF NOT EXISTS repo_tiers (
  repo_name          TEXT PRIMARY KEY,
  tier               TEXT NOT NULL DEFAULT 'active' CHECK(tier IN ('active', 'moderate', 'low', 'frozen')),
  sync_interval_days INTEGER NOT NULL DEFAULT 1,
  last_push_date     TEXT,
  last_synced        TEXT,
  consecutive_empty  INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_repo_tiers_sync_due
  ON repo_tiers(sync_interval_days, last_synced) WHERE sync_interval_days > 0;
CREATE INDEX IF NOT EXISTS idx_repo_tiers_tier_consecutive
  ON repo_tiers(tier, consecutive_empty);

CREATE TABLE IF NOT EXISTS health_log (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  source      TEXT NOT NULL,
  status      TEXT NOT NULL,
  nodes_added INTEGER DEFAULT 0,
  edges_added INTEGER DEFAULT 0,
  duration_ms INTEGER,
  error       TEXT,
  ran_at      TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_health_log_ran_at ON health_log(ran_at DESC);
CREATE INDEX IF NOT EXISTS idx_node_summaries_synced ON node_summaries(synced);
CREATE INDEX IF NOT EXISTS idx_edges_from_id ON edges(from_id);
CREATE INDEX IF NOT EXISTS idx_edges_to_id ON edges(to_id);
CREATE INDEX IF NOT EXISTS idx_edges_relationship ON edges(relationship);
CREATE INDEX IF NOT EXISTS idx_edges_from_relationship ON edges(from_id, relationship);
CREATE INDEX IF NOT EXISTS idx_nodes_type ON nodes(type);
CREATE INDEX IF NOT EXISTS idx_nodes_source ON nodes(source);
CREATE INDEX IF NOT EXISTS idx_edges_to_relationship ON edges(to_id, relationship);
CREATE INDEX IF NOT EXISTS idx_url_health_next_check ON url_health(next_check_at);

CREATE TABLE IF NOT EXISTS enforcer_rules (
  id TEXT PRIMARY KEY,
  phase TEXT NOT NULL,
  name TEXT NOT NULL,
  check_type TEXT NOT NULL,
  prompt_template TEXT,
  severity TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1,
  version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  activated_at TEXT,
  activated_by TEXT
);

CREATE TABLE IF NOT EXISTS enforcer_audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tool TEXT NOT NULL,
  query TEXT NOT NULL,
  enforcer_verdict TEXT NOT NULL,
  risk_level TEXT NOT NULL,
  structural_pass INTEGER NOT NULL,
  sonnet_pass INTEGER NOT NULL,
  failure_category TEXT,
  failures_json TEXT,
  caveats_json TEXT,
  sonnet_input_tok INTEGER,
  sonnet_output_tok INTEGER,
  sonnet_cost_usd REAL,
  rules_version INTEGER NOT NULL,
  duration_ms INTEGER NOT NULL,
  audited_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS enforcer_failures (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  audit_id INTEGER NOT NULL REFERENCES enforcer_audit(id) ON DELETE CASCADE,
  rule_id TEXT NOT NULL,
  severity TEXT NOT NULL,
  reason TEXT NOT NULL,
  tool TEXT NOT NULL,
  query TEXT NOT NULL,
  tool_result_snippet TEXT,
  failed_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_enforcer_audit_tool ON enforcer_audit(tool);
CREATE INDEX IF NOT EXISTS idx_enforcer_audit_verdict ON enforcer_audit(enforcer_verdict);
CREATE INDEX IF NOT EXISTS idx_enforcer_audit_at ON enforcer_audit(audited_at);
CREATE INDEX IF NOT EXISTS idx_enforcer_audit_risk ON enforcer_audit(risk_level);
CREATE INDEX IF NOT EXISTS idx_enforcer_failures_rule ON enforcer_failures(rule_id);
CREATE INDEX IF NOT EXISTS idx_enforcer_failures_tool ON enforcer_failures(tool);
CREATE INDEX IF NOT EXISTS idx_enforcer_failures_at ON enforcer_failures(failed_at);

CREATE TABLE IF NOT EXISTS manifest_repos (
  repo_name     TEXT PRIMARY KEY,
  description   TEXT,
  language      TEXT,
  topics        TEXT,
  archived      INTEGER NOT NULL DEFAULT 0,
  pushed_at     TEXT,
  stars         INTEGER NOT NULL DEFAULT 0,
  has_openapi   INTEGER NOT NULL DEFAULT 0,
  has_docs      INTEGER NOT NULL DEFAULT 0,
  has_samples   INTEGER NOT NULL DEFAULT 0,
  has_changelog INTEGER NOT NULL DEFAULT 0,
  latest_release TEXT,
  is_indexed    INTEGER NOT NULL DEFAULT 0,
  discovered_at TEXT NOT NULL,
  updated_at    TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS manifest_specs (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  repo_name     TEXT NOT NULL,
  spec_path     TEXT NOT NULL,
  spec_format   TEXT,
  endpoint_count INTEGER,
  discovered_at TEXT NOT NULL,
  UNIQUE(repo_name, spec_path)
);

CREATE TABLE IF NOT EXISTS manifest_gaps (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  gap_type      TEXT NOT NULL,
  entity_name   TEXT NOT NULL,
  description   TEXT,
  severity      TEXT NOT NULL,
  discovered_at TEXT NOT NULL,
  resolved_at   TEXT
);

CREATE INDEX IF NOT EXISTS idx_manifest_gaps_type ON manifest_gaps(gap_type);
CREATE INDEX IF NOT EXISTS idx_manifest_gaps_severity ON manifest_gaps(severity);
CREATE INDEX IF NOT EXISTS idx_manifest_repos_indexed ON manifest_repos(is_indexed);
`;

const SCHEMA_VERSION = '6';

// ============================================================================
// Utility Functions
// ============================================================================

function parseCachePolicyDays(policy: string): number {
  const match = policy.match(/^(\d+)([dwm]?)$/);
  if (!match) return 30;
  const num = parseInt(match[1], 10);
  const unit = match[2];
  if (unit === 'w') return num * 7;
  if (unit === 'm') return num * 30;
  return num; // 'd' or no unit
}

/**
 * Parse JSON safely with logging context. Distinguishes between "no data" (null/undefined)
 * and "corrupt data" (parse error), enabling operators to investigate corrupt metadata.
 */
function safeParseJson<T>(json: string | null | undefined, fallback: T, context: string): T {
  if (!json) return fallback;
  try {
    return JSON.parse(json) as T;
  } catch {
    // Log corrupt JSON with context so operators can investigate
    log.warn(`Corrupt JSON in ${context}: ${json.slice(0, 80)}`);
    return fallback;
  }
}

// ============================================================================
// DB Class
// ============================================================================

export class DB {
  private db: Database;
  private stmtCache = new Map<string, ReturnType<Database['prepare']>>();

  constructor(dbPath: string) {
    this.db = new Database(dbPath);
    this.db.exec('PRAGMA journal_mode = WAL');
    this.db.exec('PRAGMA foreign_keys = ON');
    this.db.exec('PRAGMA cache_size = -200000'); // 200MB cache (negative = KB)
    this.db.exec('PRAGMA synchronous = NORMAL'); // safe with WAL, faster writes
    this.db.exec('PRAGMA temp_store = MEMORY');  // use RAM for temp tables
    this.db.exec('PRAGMA mmap_size = 30000000'); // 30MB memory-mapped I/O
    this.db.exec('PRAGMA busy_timeout = 5000'); // Wait up to 5s for locks
  }

  /**
   * Lazy-cache prepared statements. Each SQL string is compiled once and reused.
   * Eliminates recompilation overhead on hot paths. Uses LRU eviction: recently used
   * statements are moved to the end of the Map (which preserves insertion order).
   */
  private getStmt(sql: string): ReturnType<Database['prepare']> {
    let stmt = this.stmtCache.get(sql);
    if (stmt) {
      // LRU: move to end by re-inserting
      this.stmtCache.delete(sql);
      this.stmtCache.set(sql, stmt);
      return stmt;
    }
    // Cache miss: evict least recently used if at capacity
    // Cap cache at 200 entries to prevent unbounded growth from dynamic batch queries.
    // Security: FINDING-06 — prepared statement cache grows without limit for dynamic IN clauses.
    if (this.stmtCache.size >= 200) {
      const firstKey = this.stmtCache.keys().next().value;
      if (firstKey !== undefined) this.stmtCache.delete(firstKey);
    }
    stmt = this.db.prepare(sql);
    this.stmtCache.set(sql, stmt);
    return stmt;
  }

  /**
   * Execute a batch query in chunks of MAX_BATCH_SIZE to prevent
   * unbounded IN clauses. Security: FINDING-05.
   */
  private batchQuery<T>(
    ids: string[],
    queryFn: (chunk: string[]) => T[],
    paramsPerItem: number = 1,
  ): T[] {
    const chunkSize = Math.max(1, Math.floor(MAX_BATCH_SIZE / Math.max(paramsPerItem, 1)));
    if (ids.length <= chunkSize) return queryFn(ids);
    const results: T[] = [];
    for (let i = 0; i < ids.length; i += chunkSize) {
      const chunk = ids.slice(i, i + chunkSize);
      results.push(...queryFn(chunk));
    }
    return results;
  }

  /**
   * Execute a batched mutation where each input item can expand to multiple bind params.
   */
  private batchExecute(
    ids: string[],
    executeChunk: (chunk: string[]) => number,
    paramsPerItem: number = 1,
  ): number {
    const chunkSize = Math.max(1, Math.floor(MAX_BATCH_SIZE / Math.max(paramsPerItem, 1)));
    if (ids.length <= chunkSize) return executeChunk(ids);

    let totalChanged = 0;
    for (let i = 0; i < ids.length; i += chunkSize) {
      const chunk = ids.slice(i, i + chunkSize);
      totalChanged += executeChunk(chunk);
    }
    return totalChanged;
  }

  /**
   * Run schema migrations and set schema version in meta table
   */
  migrate(): void {
    const statements = SCHEMA_SQL.split(';').filter((s) => s.trim());
    for (const stmt of statements) {
      if (stmt.trim()) {
        this.db.exec(stmt);
      }
    }
    const prevSchemaVersion = parseInt(this.getMeta(META.SCHEMA_VERSION) ?? '0', 10);
    this.setMeta(META.SCHEMA_VERSION, SCHEMA_VERSION);
    this.recoverFTSSync();

    // Tokenizer migration: trigram → unicode61 for code-aware search
    const chunksFtsSQL = (this.db.prepare(
      "SELECT sql FROM sqlite_schema WHERE name = 'chunks_fts'"
    ).get() as SchemaRow | null)?.sql ?? '';

    if (chunksFtsSQL.includes('trigram')) {
      // Drop and recreate with correct tokenizer
      this.db.exec('DROP TABLE IF EXISTS chunks_fts');
      this.db.exec(`CREATE VIRTUAL TABLE IF NOT EXISTS chunks_fts USING fts5(
        node_id UNINDEXED,
        text,
        tokenize = 'unicode61'
      )`);
      // Mark that chunks need rebuilding on next index run
      this.setMeta('chunks_needs_rebuild', '1');
      log.info('Migrated chunks_fts tokenizer: trigram → unicode61 (run bun run index to rebuild)');
    }

    // Migration: rename last_remote_commit → last_push_date in repo_tiers
    try {
      this.db.exec('ALTER TABLE repo_tiers RENAME COLUMN last_remote_commit TO last_push_date');
    } catch (err: unknown) {
      // Column already renamed or table uses new name — expected on subsequent runs
      if (process.env.DEBUG) log.info('Migration: rename column already done', errorMessage(err));
    }

    // Migration: add content_hash column to node_summaries if missing
    try {
      this.db.exec('ALTER TABLE node_summaries ADD COLUMN content_hash TEXT');
    } catch (err: unknown) {
      // Column already exists — expected on subsequent runs
      if (process.env.DEBUG) log.info('Migration: add column already done', errorMessage(err));
    }

    // Tokenizer migration: trigram → unicode61 for summaries_fts (consistent with chunks_fts)
    const summariesFtsSQL = (this.db.prepare(
      "SELECT sql FROM sqlite_schema WHERE name = 'summaries_fts'"
    ).get() as SchemaRow | null)?.sql ?? '';

    if (summariesFtsSQL.includes('trigram')) {
      this.db.exec('DROP TABLE IF EXISTS summaries_fts');
      this.db.exec(`CREATE VIRTUAL TABLE IF NOT EXISTS summaries_fts USING fts5(
        node_id UNINDEXED,
        summary,
        tokenize = 'unicode61'
      )`);
      // Re-sync all summaries to rebuild FTS with new tokenizer
      this.db.prepare('UPDATE node_summaries SET synced = 0').run();
      log.info('Migrated summaries_fts tokenizer: trigram → unicode61 (summaries will re-sync)');
    }

    // Migration v6: recreate enforcer_failures with ON DELETE CASCADE FK.
    if (prevSchemaVersion < 6) {
      try {
        this.db.exec(`
          CREATE TABLE IF NOT EXISTS enforcer_failures_new (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            audit_id INTEGER NOT NULL REFERENCES enforcer_audit(id) ON DELETE CASCADE,
            rule_id TEXT NOT NULL,
            severity TEXT NOT NULL,
            reason TEXT NOT NULL,
            tool TEXT NOT NULL,
            query TEXT NOT NULL,
            tool_result_snippet TEXT,
            failed_at TEXT NOT NULL DEFAULT (datetime('now'))
          );
          INSERT OR IGNORE INTO enforcer_failures_new SELECT * FROM enforcer_failures;
          DROP TABLE enforcer_failures;
          ALTER TABLE enforcer_failures_new RENAME TO enforcer_failures;
          CREATE INDEX IF NOT EXISTS idx_enforcer_failures_rule ON enforcer_failures(rule_id);
          CREATE INDEX IF NOT EXISTS idx_enforcer_failures_tool ON enforcer_failures(tool);
          CREATE INDEX IF NOT EXISTS idx_enforcer_failures_at ON enforcer_failures(failed_at);
        `);
      } catch (err: unknown) {
        if (process.env.DEBUG) log.info('Migration v6: enforcer_failures cascade already applied', errorMessage(err));
      }
    }

    // Migration v4: drop+recreate stale_edges with PK, drop dead rule_suggestions.
    // Guarded by schema version — only runs once on upgrade from < 4.
    // Without the guard, every server restart wipes stale-edge evidence produced by Kaizen.
    if (prevSchemaVersion < 4) {
      this.db.exec('DROP TABLE IF EXISTS stale_edges');
      this.db.exec(`CREATE TABLE IF NOT EXISTS stale_edges (
        from_id TEXT NOT NULL, to_id TEXT NOT NULL, relationship TEXT NOT NULL,
        reason TEXT NOT NULL, flagged_at TEXT NOT NULL,
        PRIMARY KEY (from_id, to_id, relationship)
      )`);
      this.db.exec('DROP TABLE IF EXISTS rule_suggestions');
    }
  }

  /**
   * Drop all graph data and rebuild schema from scratch.
   * Preserves: repo_tiers (sync scheduling), llm_usage (cost tracking), meta (schema version).
   * Clears: nodes, edges, FTS, summaries, hashes, enforcer audit, sync_log, health_log, web_cache, crawl state.
   */
  resetAll(): void {
    this.db.exec('PRAGMA foreign_keys = OFF');
    try {
      this.db.transaction(() => {
        this.db.exec('DELETE FROM edges');
        this.db.exec('DELETE FROM nodes');
        this.db.exec('DELETE FROM chunks_fts');
        this.db.exec('DELETE FROM summaries_fts');
        this.db.exec('DELETE FROM node_summaries');
        this.db.exec('DELETE FROM content_hashes');
        this.db.exec('DELETE FROM stale_edges');
        this.db.exec('DELETE FROM sync_log');
        this.db.exec('DELETE FROM health_log');
        this.db.exec('DELETE FROM web_cache');
        this.db.exec('DELETE FROM url_health');
        this.db.exec('DELETE FROM crawl_targets');
        this.db.exec('DELETE FROM crawl_candidates');
        this.db.exec('DELETE FROM unknown_queries');
        this.db.exec('DELETE FROM enforcer_audit');
        this.db.exec('DELETE FROM enforcer_failures');
        this.db.exec('DELETE FROM manifest_repos');
        this.db.exec('DELETE FROM manifest_specs');
        this.db.exec('DELETE FROM manifest_gaps');
      })();
    } finally {
      this.db.exec('PRAGMA foreign_keys = ON');
    }
    this.stmtCache.clear();
    this.chunkDedup.clear();
    log.info('Reset complete — all graph data cleared');
  }

  /**
   * Convert a row to a Node object
   */
  private rowToNode(row: NodeRow): Node {
    const metadata = safeParseJson<Record<string, unknown> | undefined>(
      row.metadata, undefined, `node ${row.id} metadata`
    );
    return {
      id: row.id,
      type: row.type as NodeType,
      name: row.name,
      metadata,
      source: row.source as SourceType,
      url: row.url || undefined,
      version: row.version || undefined,
      indexed_at: row.indexed_at,
    };
  }

  /**
   * Convert a row to an Edge object
   */
  private rowToEdge(row: EdgeRow): Edge {
    const metadata = safeParseJson<Edge['metadata']>(
      row.metadata, undefined, `edge ${row.from_id}→${row.to_id} metadata`
    );
    return {
      from_id: row.from_id,
      to_id: row.to_id,
      relationship: row.relationship as RelationshipType,
      confidence: row.confidence,
      source: row.source as SourceType,
      metadata,
      detected_at: row.detected_at,
    };
  }

  /**
   * Insert or update a node
   */
  upsertNode(node: Node): void {
    const sql = `
      INSERT INTO nodes (id, type, name, metadata, source, url, version, indexed_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        type = excluded.type,
        name = excluded.name,
        metadata = excluded.metadata,
        source = excluded.source,
        url = excluded.url,
        version = excluded.version,
        indexed_at = excluded.indexed_at
    `;

    this.getStmt(sql).run(
      node.id,
      node.type,
      node.name,
      node.metadata ? JSON.stringify(node.metadata) : null,
      node.source,
      node.url || null,
      node.version || null,
      node.indexed_at
    );
  }

  /**
   * Get a node by ID
   */
  getNode(id: string): Node | null {
    const sql = 'SELECT id, type, name, metadata, source, url, version, indexed_at FROM nodes WHERE id = ?';
    const row = this.getStmt(sql).get(id) as NodeRow | null;
    if (!row) return null;
    return this.rowToNode(row);
  }

  /**
   * Get multiple nodes by ID in a single query — replaces N getNode calls in loops.
   */
  getNodesBatch(ids: string[]): Map<string, Node> {
    if (ids.length === 0) return new Map();
    const map = new Map<string, Node>();
    const fetchChunk = (chunk: string[]): NodeRow[] => {
      const placeholders = chunk.map(() => '?').join(', ');
      const sql = `SELECT id, type, name, metadata, source, url, version, indexed_at FROM nodes WHERE id IN (${placeholders})`;
      return this.getStmt(sql).all(...chunk) as NodeRow[];
    };
    const rows = this.batchQuery(ids, fetchChunk);
    for (const row of rows) {
      map.set(row.id, this.rowToNode(row));
    }
    return map;
  }

  /**
   * Find a node by name (three-step: exact id → exact name → prefix LIKE)
   * Avoids leading-wildcard LIKE '%name%' which requires full table scan.
   */
  findNodeByName(name: string): Node | null {
    // Try exact ID match first (indexed)
    const sqlId = 'SELECT id, type, name, metadata, source, url, version, indexed_at FROM nodes WHERE id = ? LIMIT 1';
    const idRow = this.getStmt(sqlId).get(name) as NodeRow | null;
    if (idRow) return this.rowToNode(idRow);

    // Try exact name match (indexed)
    const sqlName = 'SELECT id, type, name, metadata, source, url, version, indexed_at FROM nodes WHERE name = ? LIMIT 1';
    const nameRow = this.getStmt(sqlName).get(name) as NodeRow | null;
    if (nameRow) return this.rowToNode(nameRow);

    // Fuzzy: prefix match — escape % and _ so user input cannot steer the wildcard
    const sqlPrefix = "SELECT id, type, name, metadata, source, url, version, indexed_at FROM nodes WHERE name LIKE ? ESCAPE '\\' LIMIT 1";
    const prefixRow = this.getStmt(sqlPrefix).get(`${DB.escapeForLike(name)}%`) as NodeRow | null;
    return prefixRow ? this.rowToNode(prefixRow) : null;
  }

  /**
   * Insert or update an edge
   */
  upsertEdge(edge: Edge): void {
    // Validate relationship type — reject unknown types to prevent LLM-generated or
    // otherwise untrusted edges from introducing fake relationships that escalate
    // confidence scores or carry prompt injection payloads.
    if (!VALID_RELATIONSHIP_TYPES.has(edge.relationship)) {
      log.warn(`Edge rejected — unknown relationship type: "${edge.relationship}" (${edge.from_id}→${edge.to_id})`);
      return;
    }

    // Validate confidence range — schema comment defers this to application layer
    // Clamp to [0.0, 1.0] instead of throwing to allow LLM responses with invalid values
    const confidence = Math.max(0.0, Math.min(1.0, edge.confidence));
    if (confidence !== edge.confidence) {
      log.warn(`Edge confidence clamped: ${edge.from_id}→${edge.to_id} was ${edge.confidence}, clamped to ${confidence}`);
    }

    const sql = `
      INSERT INTO edges (from_id, to_id, relationship, confidence, source, metadata, detected_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(from_id, to_id, relationship) DO UPDATE SET
        confidence = excluded.confidence,
        source = excluded.source,
        metadata = excluded.metadata,
        detected_at = excluded.detected_at
    `;

    this.getStmt(sql).run(
      edge.from_id,
      edge.to_id,
      edge.relationship,
      confidence,
      edge.source,
      edge.metadata ? JSON.stringify(edge.metadata) : null,
      edge.detected_at
    );
  }

  /**
   * Get edges from a given node, optionally filtered by relationship type
   */
  getEdgesFrom(fromId: string, relationship?: RelationshipType): Edge[] {
    let sql = `
      SELECT from_id, to_id, relationship, confidence, source, metadata, detected_at
      FROM edges
      WHERE from_id = ?
    `;
    const params: (string | number)[] = [fromId];

    if (relationship) {
      sql += ' AND relationship = ?';
      params.push(relationship);
    }

    const rows = this.getStmt(sql).all(...params) as EdgeRow[];

    return rows.map((row) => this.rowToEdge(row));
  }

  /**
   * Get edges to a given node, optionally filtered by relationship type
   */
  getEdgesTo(toId: string, relationship?: RelationshipType): Edge[] {
    let sql = `
      SELECT from_id, to_id, relationship, confidence, source, metadata, detected_at
      FROM edges
      WHERE to_id = ?
    `;
    const params: (string | number)[] = [toId];

    if (relationship) {
      sql += ' AND relationship = ?';
      params.push(relationship);
    }

    const rows = this.getStmt(sql).all(...params) as EdgeRow[];

    return rows.map((row) => this.rowToEdge(row));
  }

  /**
   * Get edge identifiers for all edges emitted by a specific source.
   */
  getEdgeRefsBySource(
    source: SourceType,
    relationships?: readonly RelationshipType[],
  ): Array<{
    from_id: string;
    to_id: string;
    relationship: RelationshipType;
  }> {
    if (relationships && relationships.length === 0) return [];

    let sql = `
      SELECT from_id, to_id, relationship
      FROM edges
      WHERE source = ?
    `;
    const params: (string | RelationshipType)[] = [source];

    if (relationships) {
      const placeholders = relationships.map(() => '?').join(', ');
      sql += ` AND relationship IN (${placeholders})`;
      params.push(...relationships);
    }

    const rows = this.getStmt(sql).all(...params) as Array<{
      from_id: string;
      to_id: string;
      relationship: string;
    }>;

    return rows.map((row) => ({
      from_id: row.from_id,
      to_id: row.to_id,
      relationship: row.relationship as RelationshipType,
    }));
  }

  /**
   * Get edge identifiers for edges emitted by the given sources and tied to any
   * of the provided metadata.file values.
   */
  getEdgeRefsBySourcesAndFiles(
    sources: readonly SourceType[],
    filePaths: readonly string[],
    relationships?: readonly RelationshipType[],
  ): Array<{
    from_id: string;
    to_id: string;
    relationship: RelationshipType;
    file: string;
  }> {
    if (sources.length === 0 || filePaths.length === 0) return [];
    if (relationships && relationships.length === 0) return [];

    const sourcePlaceholders = sources.map(() => '?').join(', ');
    const relationshipClause = relationships
      ? ` AND relationship IN (${relationships.map(() => '?').join(', ')})`
      : '';
    const sharedParams: Array<string | RelationshipType> = [...sources];
    if (relationships) sharedParams.push(...relationships);

    const fetchChunk = (chunk: string[]) => {
      const filePlaceholders = chunk.map(() => '?').join(', ');
      const sql = `
        SELECT from_id, to_id, relationship, json_extract(metadata, '$.file') as file
        FROM edges
        WHERE source IN (${sourcePlaceholders})
          ${relationshipClause}
          AND json_extract(metadata, '$.file') IN (${filePlaceholders})
      `;
      return this.getStmt(sql).all(...sharedParams, ...chunk) as Array<{
        from_id: string;
        to_id: string;
        relationship: string;
        file: string;
      }>;
    };

    const rows = this.batchQuery([...filePaths], fetchChunk);
    return rows.map((row) => ({
      from_id: row.from_id,
      to_id: row.to_id,
      relationship: row.relationship as RelationshipType,
      file: row.file,
    }));
  }

  /**
   * Get edge identifiers for edges emitted by the given sources and tied to a
   * metadata.file path prefix.
   */
  getEdgeRefsBySourcesAndFilePrefix(
    sources: readonly SourceType[],
    filePrefix: string,
    relationships?: readonly RelationshipType[],
  ): Array<{
    from_id: string;
    to_id: string;
    relationship: RelationshipType;
    file: string;
  }> {
    if (sources.length === 0) return [];
    if (relationships && relationships.length === 0) return [];

    const sourcePlaceholders = sources.map(() => '?').join(', ');
    const params: Array<string | RelationshipType> = [...sources];
    let sql = `
      SELECT from_id, to_id, relationship, json_extract(metadata, '$.file') as file
      FROM edges
      WHERE source IN (${sourcePlaceholders})
    `;

    if (relationships) {
      sql += ` AND relationship IN (${relationships.map(() => '?').join(', ')})`;
      params.push(...relationships);
    }

    sql += ` AND json_extract(metadata, '$.file') LIKE ? ESCAPE '\\'`;
    params.push(`${DB.escapeForLike(filePrefix)}%`);

    const rows = this.getStmt(sql).all(...params) as Array<{
      from_id: string;
      to_id: string;
      relationship: string;
      file: string;
    }>;

    return rows.map((row) => ({
      from_id: row.from_id,
      to_id: row.to_id,
      relationship: row.relationship as RelationshipType,
      file: row.file,
    }));
  }

  /**
   * Get node identifiers for nodes emitted by the given sources/types and tied to
   * any of the provided metadata.file values.
   */
  getNodeRefsBySourcesAndFiles(
    sources: readonly SourceType[],
    types: readonly NodeType[],
    filePaths: readonly string[],
  ): Array<{
    id: string;
    file: string;
  }> {
    if (sources.length === 0 || types.length === 0 || filePaths.length === 0) return [];

    const sourcePlaceholders = sources.map(() => '?').join(', ');
    const typePlaceholders = types.map(() => '?').join(', ');
    const sharedParams: string[] = [...sources, ...types];

    const fetchChunk = (chunk: string[]) => {
      const filePlaceholders = chunk.map(() => '?').join(', ');
      const sql = `
        SELECT id, json_extract(metadata, '$.file') as file
        FROM nodes
        WHERE source IN (${sourcePlaceholders})
          AND type IN (${typePlaceholders})
          AND json_extract(metadata, '$.file') IN (${filePlaceholders})
      `;
      return this.getStmt(sql).all(...sharedParams, ...chunk) as Array<{
        id: string;
        file: string;
      }>;
    };

    const rows = this.batchQuery([...filePaths], fetchChunk);
    return rows.map((row) => ({
      id: row.id,
      file: row.file,
    }));
  }

  /**
   * Get node identifiers for nodes emitted by the given sources/types and tied to
   * a metadata.file path prefix.
   */
  getNodeRefsBySourcesAndFilePrefix(
    sources: readonly SourceType[],
    types: readonly NodeType[],
    filePrefix: string,
  ): Array<{
    id: string;
    file: string;
  }> {
    if (sources.length === 0 || types.length === 0) return [];

    const sourcePlaceholders = sources.map(() => '?').join(', ');
    const typePlaceholders = types.map(() => '?').join(', ');
    const params: string[] = [...sources, ...types];
    let sql = `
      SELECT id, json_extract(metadata, '$.file') as file
      FROM nodes
      WHERE source IN (${sourcePlaceholders})
        AND type IN (${typePlaceholders})
        AND json_extract(metadata, '$.file') LIKE ? ESCAPE '\\'
    `;
    params.push(`${DB.escapeForLike(filePrefix)}%`);

    const rows = this.getStmt(sql).all(...params) as Array<{
      id: string;
      file: string;
    }>;

    return rows.map((row) => ({
      id: row.id,
      file: row.file,
    }));
  }

  /**
   * Delete specific edges and any stale-edge evidence attached to them.
   * IMPORTANT: Call inside db.transaction() when deleting multiple edges.
   */
  deleteEdgeRefs(edgeRefs: Array<{
    from_id: string;
    to_id: string;
    relationship: RelationshipType;
  }>): number {
    if (edgeRefs.length === 0) return 0;

    const deleteEdgeStmt = this.getStmt(
      'DELETE FROM edges WHERE from_id = ? AND to_id = ? AND relationship = ?'
    );
    const deleteStaleStmt = this.getStmt(
      'DELETE FROM stale_edges WHERE from_id = ? AND to_id = ? AND relationship = ?'
    );

    let deleted = 0;
    for (const edgeRef of edgeRefs) {
      const result = deleteEdgeStmt.run(edgeRef.from_id, edgeRef.to_id, edgeRef.relationship);
      deleteStaleStmt.run(edgeRef.from_id, edgeRef.to_id, edgeRef.relationship);
      deleted += result.changes;
    }

    return deleted;
  }

  /**
   * Query nodes of a given type.
   *
   * No implicit cap is applied by default. Callers that need sampling or UI
   * truncation must pass an explicit limit.
   */
  queryNodesByType(type: NodeType, limit?: number): Array<{ id: string; name: string }> {
    if (limit === undefined) {
      return this.getStmt(
        'SELECT id, name FROM nodes WHERE type = ? ORDER BY id'
      ).all(type) as Array<{ id: string; name: string }>;
    }

    return this.getStmt(
      'SELECT id, name FROM nodes WHERE type = ? ORDER BY id LIMIT ?'
    ).all(type, limit) as Array<{ id: string; name: string }>;
  }

  /**
   * Get node counts grouped by type in a single query (replaces N queryNodesByType calls)
   */
  getNodeTypeCounts(types: readonly string[]): Map<string, number> {
    if (types.length === 0) return new Map();
    const placeholders = types.map(() => '?').join(', ');
    const sql = `SELECT type, COUNT(*) as count FROM nodes WHERE type IN (${placeholders}) GROUP BY type`;
    const rows = this.getStmt(sql).all(...types) as Array<{ type: string; count: number }>;
    const result = new Map<string, number>();
    for (const t of types) result.set(t, 0);
    for (const row of rows) result.set(row.type, row.count);
    return result;
  }

  /**
   * Get edges to multiple nodes in a single query — use instead of getEdgesTo in loops
   */
  getEdgesToBatch(nodeIds: string[], relationship?: RelationshipType): Map<string, Edge[]> {
    if (nodeIds.length === 0) return new Map();
    const result = new Map<string, Edge[]>();
    for (const nodeId of nodeIds) result.set(nodeId, []);
    const fetchChunk = (chunk: string[]): EdgeRow[] => {
      const placeholders = chunk.map(() => '?').join(', ');
      const params: (string | RelationshipType)[] = [...chunk];
      let sql = `SELECT from_id, to_id, relationship, confidence, source, metadata, detected_at
        FROM edges WHERE to_id IN (${placeholders})`;
      if (relationship) {
        sql += ' AND relationship = ?';
        params.push(relationship);
      }
      return this.getStmt(sql).all(...params) as EdgeRow[];
    };
    const rows = this.batchQuery(nodeIds, fetchChunk);
    for (const row of rows) {
      result.get(row.to_id)?.push(this.rowToEdge(row));
    }
    return result;
  }

  /**
   * Get edges from multiple nodes in a single query — use instead of getEdgesFrom in loops
   */
  getEdgesFromBatch(nodeIds: string[], relationship?: RelationshipType): Map<string, Edge[]> {
    if (nodeIds.length === 0) return new Map();
    const result = new Map<string, Edge[]>();
    for (const nodeId of nodeIds) result.set(nodeId, []);
    const fetchChunk = (chunk: string[]): EdgeRow[] => {
      const placeholders = chunk.map(() => '?').join(', ');
      const params: (string | RelationshipType)[] = [...chunk];
      let sql = `SELECT from_id, to_id, relationship, confidence, source, metadata, detected_at
        FROM edges WHERE from_id IN (${placeholders})`;
      if (relationship) {
        sql += ' AND relationship = ?';
        params.push(relationship);
      }
      return this.getStmt(sql).all(...params) as EdgeRow[];
    };
    const rows = this.batchQuery(nodeIds, fetchChunk);
    for (const row of rows) {
      result.get(row.from_id)?.push(this.rowToEdge(row));
    }
    return result;
  }

  /**
   * Escape a string for safe use in a SQLite LIKE pattern with ESCAPE '\'.
   * Escapes backslash, percent, and underscore so they are treated as literals.
   * Use this on all user/DB-controlled values before embedding in LIKE patterns.
   */
  static escapeForLike(str: string): string {
    return str.replace(/\\/g, '\\\\').replace(/%/g, '\\%').replace(/_/g, '\\_');
  }

  /**
   * Clear chunks whose node_id starts with the given prefix.
   * Each parser calls this with its own prefix before inserting new chunks.
   *
   * Accepts literal prefixes WITHOUT a trailing wildcard — the wildcard is
   * appended internally after escaping. This prevents a repo named 'okta%'
   * from matching unrelated repos.
   *
   * Pattern safety: separators (/ and :) after the repo name act as hard
   * boundaries, e.g. 'file:okta/' cannot match 'file:okta-auth-js/...'.
   */
  clearChunksByPrefix(...prefixes: string[]): number {
    let total = 0;
    for (const prefix of prefixes) {
      const escaped = DB.escapeForLike(prefix);
      const result = this.getStmt(
        "DELETE FROM chunks_fts WHERE node_id LIKE ? ESCAPE '\\'"
      ).run(escaped + '%');
      total += result.changes;
      // Clear dedup entries for this prefix so re-inserted chunks aren't skipped
      for (const key of this.chunkDedup) {
        if (key.startsWith(prefix)) this.chunkDedup.delete(key);
      }
    }
    return total;
  }

  /**
   * Delete all chunks for a specific node ID (exact match, not prefix).
   * Call this before insertChunk() on a recrawl or re-index to prevent stale
   * page text from accumulating in FTS and remaining searchable after updates.
   */
  clearChunksForNode(nodeId: string): void {
    this.getStmt('DELETE FROM chunks_fts WHERE node_id = ?').run(nodeId);
    // Clear dedup entries for this node so re-inserted chunks aren't skipped
    for (const key of this.chunkDedup) {
      if (key.startsWith(`${nodeId}\0`)) this.chunkDedup.delete(key);
    }
  }

  // In-memory dedup for chunk inserts within the same indexing pass.
  // Cleared per-node on clearChunksForNode/clearChunksByPrefix, and globally on resetAll.
  private chunkDedup = new Set<string>();

  /**
   * Insert a chunk into the FTS5 table. Skips duplicate (node_id, text) within the same pass.
   */
  insertChunk(nodeId: string, text: string): void {
    const key = `${nodeId}\0${text}`;
    if (this.chunkDedup.has(key)) return;
    this.chunkDedup.add(key);
    this.getStmt('INSERT INTO chunks_fts (node_id, text) VALUES (?, ?)').run(nodeId, text);
  }

  /**
   * Retrieve all chunks for a given node ID (for content-aware linking)
   */
  getChunksForNode(nodeId: string): Array<{ text: string }> {
    return this.getStmt('SELECT text FROM chunks_fts WHERE node_id = ?')
      .all(nodeId) as Array<{ text: string }>;
  }

  /**
   * Retrieve chunks for multiple node IDs in batched queries.
   * Returns an entry for every requested ID, including empty arrays.
   */
  getChunksForNodesBatch(nodeIds: string[]): Map<string, Array<{ text: string }>> {
    if (nodeIds.length === 0) return new Map();

    const result = new Map<string, Array<{ text: string }>>();
    for (const nodeId of nodeIds) result.set(nodeId, []);

    const fetchChunk = (chunk: string[]): Array<{ node_id: string; text: string }> => {
      const placeholders = chunk.map(() => '?').join(', ');
      const sql = `
        SELECT node_id, text
        FROM chunks_fts
        WHERE node_id IN (${placeholders})
        ORDER BY node_id, rowid
      `;
      return this.getStmt(sql).all(...chunk) as Array<{ node_id: string; text: string }>;
    };

    const rows = this.batchQuery(nodeIds, fetchChunk);
    for (const row of rows) {
      result.get(row.node_id)?.push({ text: row.text });
    }

    return result;
  }

  /**
   * Sanitize a user query before passing to FTS5 MATCH.
   *
   * FTS5 special characters that cause syntax errors:
   * - Commas, colons, slashes: FTS5 syntax separators / column qualifiers
   * - Parentheses, quotes, asterisks: FTS5 operators
   * - Apostrophes, dots: break tokenizer in real developer questions
   *
   * Strategy:
   * - Preserve hyphens to keep hyphenated SDK names intact (e.g., okta-auth-js, terraform-provider-okta).
   *   When quoted as "okta-auth-js", FTS5 matches this as a phrase query: the tokens [okta, auth, js]
   *   in sequence. This distinguishes okta-auth-js from okta-sdk-java correctly.
   * - Strip other problematic operators.
   * - Quote all terms (including hyphenated ones) to ensure exact literal phrase matching
   *   and prevent unintended FTS5 operator interpretation.
   * Discovered via cognitive eval: 65 search errors on 3,707 real forum questions.
   * Fixed: Hyphenated SDK names now match correctly. Previously stripped hyphens, breaking searches.
   */
  private sanitizeFTSQuery(query: string): string {
    // Strip problematic FTS5 special characters, but preserve hyphens
    const cleaned = query
      .replace(/[,;:\/\\()"'`*^~{}[\]<>|!@#$%&+=?.]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();

    if (!cleaned) return '""';

    // Split on spaces to get individual terms (hyphens stay inside terms)
    const terms = cleaned.split(' ')
      .filter(t => t.length > 0)
      // Strip any remaining double-quote characters to prevent FTS5 syntax injection
      // (Security: FINDING-04 — post-sanitization integrity check)
      .map(t => t.replace(/"/g, ''));

    if (terms.length === 0) return '""';

    // Quote each term to create FTS5 phrase queries. Hyphens are preserved within quoted terms,
    // so "okta-auth-js" matches the phrase sequence [okta, auth, js] exactly.
    // This prevents false matches with okta-sdk-java or other similar SDK names.
    return terms.map(t => `"${t}"`).join(' ');
  }

  /**
   * Search FTS5 table with unicode61 tokenizer, return results sorted by rank (ascending)
   * BM25 scores are negative; ASC = best match first
   */
  searchFTS(query: string, limit: number = 10): Array<{ node_id: string; text: string; rank: number }> {
    const sql = `
      SELECT node_id, text, rank
      FROM chunks_fts
      WHERE chunks_fts MATCH ?
      ORDER BY rank ASC
      LIMIT ?
    `;
    const rows = this.getStmt(sql).all(this.sanitizeFTSQuery(query), limit) as ChunkFTSRow[];

    return rows.map((row) => ({
      node_id: row.node_id,
      text: row.text,
      rank: row.rank,
    }));
  }

  /**
   * Graph traversal using BFS with visited set
   */
  traverse(
    nodeId: string,
    opts?: {
      relationship?: RelationshipType;
      direction?: 'out' | 'in' | 'both';
      maxDepth?: number;
      limit?: number;
      filterMetadata?: Record<string, string>;
    }
  ): Array<{ node: Node; edge: Edge; depth: number }> {
    const results: Array<{ node: Node; edge: Edge; depth: number }> = [];
    const visited = new Set<string>();
    const queue: Array<{ id: string; depth: number; fromEdge?: Edge }> = [{ id: nodeId, depth: 0 }];

    const direction = opts?.direction ?? 'both';
    const maxDepth = opts?.maxDepth ?? 3;
    const limit = opts?.limit ?? 20;
    const relationship = opts?.relationship;
    const filterMetadata = opts?.filterMetadata;

    // Complexity budget: cap total edges examined to prevent DoS on highly-connected nodes
    const MAX_EDGES_EXAMINED = 10_000;
    let edgesExamined = 0;

    // Track PARITY_GAP results separately to deprioritize them
    let parityGapCount = 0;

    // Node cache for metadata filtering — batch-populated per level
    const nodeCache = new Map<string, Node | null>();

    // Process BFS level-by-level with batched edge fetches
    while (queue.length > 0 && results.length < limit && edgesExamined < MAX_EDGES_EXAMINED) {
      // Collect all unvisited nodes at current front of queue
      const levelItems: Array<{ id: string; depth: number; fromEdge?: Edge }> = [];
      while (queue.length > 0) {
        const item = queue[0];
        // Stop collecting if we hit a deeper level (next BFS layer)
        if (levelItems.length > 0 && item.depth > levelItems[0].depth) break;
        queue.shift();
        if (visited.has(item.id) || item.depth > maxDepth) continue;
        levelItems.push(item);
      }

      if (levelItems.length === 0) continue;

      // Batch-fetch nodes for this level
      const levelIds = levelItems.map(item => item.id);
      const nodesMap = this.getNodesBatch(levelIds);

      // Process each node in this level — add to results
      const expandIds: string[] = [];
      for (const item of levelItems) {
        if (visited.has(item.id)) continue;
        visited.add(item.id);

        const currentNode = nodesMap.get(item.id) ?? null;
        nodeCache.set(item.id, currentNode);
        if (!currentNode) continue;

        // Add to results if not the root node
        if (item.fromEdge && results.length < limit) {
          if (item.fromEdge.relationship === 'PARITY_GAP') {
            if (parityGapCount < PARITY_GAP_TRAVERSAL_CAP) {
              results.push({ node: currentNode, edge: item.fromEdge, depth: item.depth });
              parityGapCount++;
            }
          } else {
            results.push({ node: currentNode, edge: item.fromEdge, depth: item.depth });
          }
        }

        // Collect IDs to expand (fetch edges for) if within depth and result limits
        if (results.length < limit && item.depth < maxDepth) {
          expandIds.push(item.id);
        }
      }

      if (expandIds.length === 0 || results.length >= limit) break;

      // Batch-fetch edges for all nodes to expand — 1-2 queries instead of N
      let allEdges: Array<{ ownerId: string; edge: Edge }> = [];

      if (direction === 'out' || direction === 'both') {
        const fromBatch = this.getEdgesFromBatch(expandIds, relationship);
        for (const [ownerId, edges] of fromBatch) {
          for (const edge of edges) allEdges.push({ ownerId, edge });
        }
      }

      if (direction === 'in' || direction === 'both') {
        const toBatch = this.getEdgesToBatch(expandIds, relationship);
        for (const [ownerId, edges] of toBatch) {
          for (const edge of edges) allEdges.push({ ownerId, edge });
        }
      }

      edgesExamined += allEdges.length;

      // Batch-fetch target nodes for metadata filtering if needed
      if (filterMetadata) {
        const targetIds = [...new Set(allEdges.map(({ ownerId, edge }) => {
          return edge.from_id === ownerId ? edge.to_id : edge.from_id;
        }).filter(id => !nodeCache.has(id) && !visited.has(id)))];
        if (targetIds.length > 0) {
          const targetNodes = this.getNodesBatch(targetIds);
          for (const [id, node] of targetNodes) nodeCache.set(id, node);
        }
      }

      // Pre-build depth map for O(1) lookup instead of O(n) .find() per edge
      const depthMap = new Map(levelItems.map(item => [item.id, item.depth]));

      // Enqueue next level
      for (const { ownerId, edge } of allEdges) {
        const targetId = edge.from_id === ownerId ? edge.to_id : edge.from_id;
        if (visited.has(targetId)) continue;

        if (filterMetadata) {
          const targetNode = nodeCache.get(targetId) ?? this.getNode(targetId);
          if (!targetNode) continue;
          nodeCache.set(targetId, targetNode);

          let matches = true;
          for (const [key, value] of Object.entries(filterMetadata)) {
            if (targetNode.metadata?.[key] !== value) { matches = false; break; }
          }
          if (!matches) continue;
        }

        const currentDepth = depthMap.get(ownerId) ?? 0;
        queue.push({ id: targetId, depth: currentDepth + 1, fromEdge: edge });
      }
    }

    return results.slice(0, limit);
  }

  /**
   * Execute raw SQL query and return all results
   */
  public queryAll<T = Record<string, unknown>>(sql: string, params?: (string | number | bigint | boolean | null | Uint8Array)[]): T[] {
    const stmt = this.getStmt(sql);
    return (params ? stmt.all(...params) : stmt.all()) as T[];
  }

  /**
   * Execute a mutation (INSERT/UPDATE/DELETE) without fetching rows.
   * Returns the number of affected rows.
   */
  public execute(sql: string, params?: (string | number | bigint | boolean | null | Uint8Array)[]): number {
    const stmt = this.getStmt(sql);
    const result = params ? stmt.run(...params) : stmt.run();
    return result.changes;
  }

  /**
   * Batch-reset synced flag on node_summaries for re-summarization.
   * Chunks at MAX_BATCH_SIZE to prevent unbounded IN clauses.
   */
  public batchResetSummariesSynced(nodeIds: string[]): void {
    if (nodeIds.length === 0) return;
    for (let i = 0; i < nodeIds.length; i += MAX_BATCH_SIZE) {
      const chunk = nodeIds.slice(i, i + MAX_BATCH_SIZE);
      const placeholders = chunk.map(() => '?').join(', ');
      this.getStmt(`UPDATE node_summaries SET synced = 0 WHERE node_id IN (${placeholders})`).run(...chunk);
    }
  }

  /**
   * Get cached web content, returns null if not found or stale
   */
  getCached(url: string): { markdown: string; crawled_at: string; stale: boolean; http_status: number } | null {
    const row = this.getStmt('SELECT markdown, crawled_at, cache_policy, http_status FROM web_cache WHERE url = ?').get(url) as CacheRow | null;
    if (!row) return null;

    // Simple stale check: if cache_policy is "30d" and crawled_at is older than 30 days
    const crawledAt = new Date(row.crawled_at);
    const now = new Date();
    const daysOld = (now.getTime() - crawledAt.getTime()) / (1000 * 60 * 60 * 24);

    const policyDays = parseCachePolicyDays(row.cache_policy);
    const stale = daysOld > policyDays;

    return {
      markdown: row.markdown,
      crawled_at: row.crawled_at,
      stale,
      http_status: row.http_status,
    };
  }

  /**
   * Store cached web content
   */
  putCache(
    url: string,
    markdown: string,
    policy: string = '30d',
    topic?: string,
    httpStatus: number = 200
  ): void {
    const stmt = this.getStmt(`
      INSERT INTO web_cache (url, markdown, crawled_at, cache_policy, topic, http_status)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(url) DO UPDATE SET
        markdown = excluded.markdown,
        crawled_at = excluded.crawled_at,
        cache_policy = excluded.cache_policy,
        topic = excluded.topic,
        http_status = excluded.http_status
    `);

    stmt.run(url, markdown, new Date().toISOString(), policy, topic || null, httpStatus);
  }

  /**
   * Get a crawl target by URL
   */
  getCrawlTarget(url: string): { url: string; policy: string } | null {
    return this.getStmt('SELECT url, policy FROM crawl_targets WHERE url = ?').get(url) as { url: string; policy: string } | null;
  }

  /**
   * Add a crawl target if it doesn't already exist
   */
  addCrawlTarget(url: string, policy: string, source: string): void {
    this.getStmt(
      'INSERT OR IGNORE INTO crawl_targets (url, policy, source, added_at) VALUES (?, ?, ?, ?)'
    ).run(url, policy, source, new Date().toISOString());
  }

  /**
   * Atomically rename a crawl target from oldUrl to newUrl.
   * Updates crawl_targets, web_cache key, and web: node ID.
   * Used when a 301 redirect reveals the canonical URL.
   */
  renameCrawlTarget(oldUrl: string, newUrl: string): void {
    this.transaction(() => {
      // Insert canonical URL (preserving original policy/source)
      const existing = this.getStmt(
        'SELECT policy, source FROM crawl_targets WHERE url = ?'
      ).get(oldUrl) as { policy: string; source: string } | undefined;
      if (existing) {
        this.getStmt(
          'INSERT OR IGNORE INTO crawl_targets (url, policy, source, added_at) VALUES (?, ?, ?, ?)'
        ).run(newUrl, existing.policy, existing.source, new Date().toISOString());
      }
      // Remove old target
      this.getStmt('DELETE FROM crawl_targets WHERE url = ?').run(oldUrl);
      // Update web_cache key
      this.getStmt('UPDATE OR IGNORE web_cache SET url = ? WHERE url = ?').run(newUrl, oldUrl);
      // Rename the web: node and its edges (from prior crawls; fresh crawls
      // create the node under the new URL via indexCrawledPage).
      const oldNodeId = `web:${oldUrl}`;
      const newNodeId = `web:${newUrl}`;
      this.getStmt('UPDATE OR IGNORE nodes SET id = ?, url = ? WHERE id = ?').run(newNodeId, newUrl, oldNodeId);
      this.getStmt('UPDATE edges SET from_id = ? WHERE from_id = ?').run(newNodeId, oldNodeId);
      this.getStmt('UPDATE edges SET to_id = ? WHERE to_id = ?').run(newNodeId, oldNodeId);
      // chunks_fts is an FTS5 virtual table (no UPDATE on rowid); old chunks
      // are cleared by indexCrawledPage → clearChunksForNode before reinserting.
    });
  }

  /**
   * Remove a crawl target by URL.
   */
  removeCrawlTarget(url: string): void {
    this.getStmt('DELETE FROM crawl_targets WHERE url = ?').run(url);
  }

  /**
   * Get help-doc URLs that are due for Kaizen validation.
   * Dedupe by URL so shared docs are checked once per run.
   */
  getDueHelpDocUrls(
    limit: number,
    dueBefore: string,
  ): Array<{
    url: string;
    last_checked_at: string | null;
    next_check_at: string | null;
    last_status: number | null;
    last_error: string | null;
    stale_confirmed_at: string | null;
  }> {
    if (limit <= 0) return [];

    const rows = this.getStmt(`
      SELECT u.url, h.last_checked_at, h.next_check_at, h.last_status, h.last_error, h.stale_confirmed_at
      FROM (
        SELECT DISTINCT url
        FROM nodes
        WHERE type = 'help_doc' AND url IS NOT NULL
      ) u
      LEFT JOIN url_health h ON h.url = u.url
      WHERE h.next_check_at IS NULL OR h.next_check_at <= ?
      ORDER BY COALESCE(h.next_check_at, ''), u.url
      LIMIT ?
    `).all(dueBefore, limit) as Array<{
      url: string;
      last_checked_at: string | null;
      next_check_at: string | null;
      last_status: number | null;
      last_error: string | null;
      stale_confirmed_at: string | null;
    }>;

    return rows;
  }

  /**
   * Get all help_doc node IDs that reference a specific URL.
   */
  getHelpDocIdsByUrl(url: string): string[] {
    const rows = this.getStmt(`
      SELECT id
      FROM nodes
      WHERE type = 'help_doc' AND url = ?
      ORDER BY id
    `).all(url) as Array<{ id: string }>;
    return rows.map(row => row.id);
  }

  /**
   * Persist a successful Kaizen URL health check.
   */
  recordUrlHealthSuccess(
    url: string,
    status: number,
    checkedAt: string,
    nextCheckAt: string,
    staleConfirmedAt: string | null,
  ): void {
    this.getStmt(`
      INSERT INTO url_health (url, last_checked_at, next_check_at, last_status, last_error, stale_confirmed_at)
      VALUES (?, ?, ?, ?, NULL, ?)
      ON CONFLICT(url) DO UPDATE SET
        last_checked_at = excluded.last_checked_at,
        next_check_at = excluded.next_check_at,
        last_status = excluded.last_status,
        last_error = NULL,
        stale_confirmed_at = excluded.stale_confirmed_at
    `).run(url, checkedAt, nextCheckAt, status, staleConfirmedAt);
  }

  /**
   * Persist a transient Kaizen URL health check failure while preserving the last known status.
   */
  recordUrlHealthError(
    url: string,
    error: string,
    checkedAt: string,
    nextCheckAt: string,
  ): void {
    this.getStmt(`
      INSERT INTO url_health (url, last_checked_at, next_check_at, last_status, last_error, stale_confirmed_at)
      VALUES (?, ?, ?, NULL, ?, NULL)
      ON CONFLICT(url) DO UPDATE SET
        last_checked_at = excluded.last_checked_at,
        next_check_at = excluded.next_check_at,
        last_error = excluded.last_error
    `).run(url, checkedAt, nextCheckAt, error);
  }

  /**
   * Read persisted Kaizen URL health state.
   */
  getUrlHealth(url: string): {
    last_checked_at: string;
    next_check_at: string;
    last_status: number | null;
    last_error: string | null;
    stale_confirmed_at: string | null;
  } | null {
    const row = this.getStmt(`
      SELECT last_checked_at, next_check_at, last_status, last_error, stale_confirmed_at
      FROM url_health
      WHERE url = ?
    `).get(url) as Omit<UrlHealthRow, 'url'> | null;
    return row;
  }

  /**
   * Write a sync log entry
   */
  writeSyncLog(entry: Omit<SyncLogEntry, 'ran_at'>): void {
    const stmt = this.getStmt(`
      INSERT INTO sync_log (ran_at, type, duration_ms, repos_processed, nodes_added, edges_added, parity_gaps, breaking_changes, errors)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    stmt.run(
      new Date().toISOString(),
      entry.type,
      entry.duration_ms || null,
      entry.repos_processed || null,
      entry.nodes_added || null,
      entry.edges_added || null,
      entry.parity_gaps || null,
      entry.breaking_changes || null,
      entry.errors || null
    );
  }

  /**
   * Get the most recent sync log entry
   */
  getLastSync(): { ran_at: string; type: string } | null {
    const stmt = this.getStmt(
      'SELECT ran_at, type FROM sync_log ORDER BY ran_at DESC LIMIT 1'
    );
    const row = stmt.get() as SyncLogRow | null;
    return row ? { ran_at: row.ran_at, type: row.type } : null;
  }

  /**
   * Log an unknown query for Kaizen analysis
   */
  logUnknownQuery(query: string, tool: string, sessionId?: string): void {
    // Strip control characters before persisting — \u001b stored here would be
    // decoded by JSON.parse and replayed as ESC bytes in oktanaut status/analytics.
    // eslint-disable-next-line no-control-regex
    const safeQuery = query.replace(/[\x00-\x1F\x7F-\x9F]/g, '');
    this.getStmt('INSERT INTO unknown_queries (query, tool, asked_at, session_id) VALUES (?, ?, ?, ?)').run(safeQuery, tool, new Date().toISOString(), sessionId || null);
  }

  /**
   * Get top unknown queries by frequency
   */
  getTopUnknownQueries(limit: number = 10): Array<{ query: string; count: number }> {
    const stmt = this.getStmt(`
      SELECT query, COUNT(*) as count
      FROM unknown_queries
      GROUP BY query
      ORDER BY count DESC
      LIMIT ?
    `);
    const rows = stmt.all(limit) as Array<{ query: string; count: number }>;

    return rows.map((row) => ({
      query: row.query,
      count: row.count,
    }));
  }

  /**
   * Get edge identifiers touching any of the given node IDs.
   */
  getEdgeRefsForNodeIds(nodeIds: string[]): Array<{
    from_id: string;
    to_id: string;
    relationship: RelationshipType;
  }> {
    if (nodeIds.length === 0) return [];

    const fetchChunk = (chunk: string[]): Array<{ from_id: string; to_id: string; relationship: string }> => {
      const placeholders = chunk.map(() => '?').join(', ');
      const sql = `
        SELECT from_id, to_id, relationship
        FROM edges
        WHERE from_id IN (${placeholders}) OR to_id IN (${placeholders})
      `;
      return this.getStmt(sql).all(...chunk, ...chunk) as Array<{ from_id: string; to_id: string; relationship: string }>;
    };

    const rows = this.batchQuery(nodeIds, fetchChunk);
    const deduped = new Map<string, { from_id: string; to_id: string; relationship: RelationshipType }>();
    for (const row of rows) {
      const key = `${row.from_id}\u0000${row.to_id}\u0000${row.relationship}`;
      if (!deduped.has(key)) {
        deduped.set(key, {
          from_id: row.from_id,
          to_id: row.to_id,
          relationship: row.relationship as RelationshipType,
        });
      }
    }
    return [...deduped.values()];
  }

  /**
   * Clear stale edge evidence for the given reason touching any of the node IDs.
   */
  clearStaleEdgesForNodeIds(nodeIds: string[], reason: string): number {
    if (nodeIds.length === 0) return 0;

    let deleted = 0;
    this.batchQuery(nodeIds, (chunk) => {
      const placeholders = chunk.map(() => '?').join(', ');
      const sql = `
        DELETE FROM stale_edges
        WHERE reason = ?
        AND (from_id IN (${placeholders}) OR to_id IN (${placeholders}))
      `;
      const result = this.getStmt(sql).run(reason, ...chunk, ...chunk);
      deleted += result.changes;
      return [];
    });
    return deleted;
  }

  /**
   * Flag an edge as stale
   */
  flagStaleEdge(
    fromId: string,
    toId: string,
    relationship: RelationshipType,
    reason: string
  ): void {
    const stmt = this.getStmt(`
      INSERT OR REPLACE INTO stale_edges (from_id, to_id, relationship, reason, flagged_at)
      VALUES (?, ?, ?, ?, ?)
    `);

    stmt.run(fromId, toId, relationship, reason, new Date().toISOString());
  }

  /**
   * Get count of stale edges
   */
  getStaleEdgesCount(): number {
    const stmt = this.getStmt('SELECT COUNT(*) as count FROM stale_edges');
    const row = stmt.get() as { count: number } | null;
    return row?.count ?? 0;
  }

  // ====== Tier 2: Behavioral Summaries ======

  /**
   * Insert or update a summary for a node
   */
  upsertSummary(nodeId: string, summary: string, model: string, sdkVersion: string | null, synced: boolean): void {
    const stmt = this.getStmt(`
      INSERT INTO node_summaries (node_id, summary, model, sdk_version, generated_at, synced)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(node_id) DO UPDATE SET
        summary = excluded.summary,
        model = excluded.model,
        sdk_version = excluded.sdk_version,
        generated_at = excluded.generated_at,
        synced = excluded.synced
    `);
    stmt.run(nodeId, summary, model, sdkVersion, new Date().toISOString(), synced ? 1 : 0);
  }

  /**
   * Insert a summary into the FTS5 table
   * IMPORTANT: Call inside db.transaction() only — caller ensures atomicity
   * FTS5 BM25: ORDER BY rank ASC gives best matches first (scores are negative)
   */
  insertSummaryFTS(nodeId: string, summary: string): void {
    this.getStmt('DELETE FROM summaries_fts WHERE node_id = ?').run(nodeId);
    this.getStmt('INSERT INTO summaries_fts (node_id, summary) VALUES (?, ?)').run(nodeId, summary);
  }

  /**
   * Mark a summary as synced (committed to FTS)
   */
  markSummarySynced(nodeId: string): void {
    this.getStmt('UPDATE node_summaries SET synced = 1 WHERE node_id = ?').run(nodeId);
  }

  /**
   * Search summaries using FTS5 with BM25 ranking
   * ORDER BY rank ASC: FTS5 BM25 returns negative scores, lower (more negative) = better match
   */
  searchSummariesFTS(query: string, limit: number = 10): Array<{ node_id: string; summary: string; rank: number }> {
    const sql = `
      SELECT node_id, summary, rank
      FROM summaries_fts
      WHERE summaries_fts MATCH ?
      ORDER BY rank ASC
      LIMIT ?
    `;
    return this.getStmt(sql).all(this.sanitizeFTSQuery(query), limit) as SummaryFTSRow[];
  }

  /**
   * Get nodes that don't have a synced summary
   */
  getUnsummarisedNodes(): Array<{ id: string; name: string; metadata: string | null; version: string | null }> {
    return this.getStmt(`
      SELECT n.id, n.name, n.metadata, n.version
      FROM nodes n
      WHERE n.type IN ('sdk_method', 'sample_file', 'help_doc', 'tf_resource',
                       'endpoint', 'breaking_change', 'knowledge_article', 'tf_field')
      AND NOT EXISTS (
        SELECT 1 FROM node_summaries ns
        WHERE ns.node_id = n.id AND ns.synced = 1
      )
    `).all() as Array<{ id: string; name: string; metadata: string | null; version: string | null }>;
  }

  /**
   * Delete stale edges by source and repo name prefix patterns
   */
  deleteStaleEdges(source: string, repoName: string): number {
    // Escape repoName so % and _ in the name are treated as literals, not LIKE wildcards
    const r = DB.escapeForLike(repoName);
    const stmt = this.getStmt(`
      DELETE FROM edges
      WHERE source = ?
      AND from_id IN (
        SELECT id FROM nodes
        WHERE id LIKE ? ESCAPE '\\'
           OR id = ?
           OR id LIKE ? ESCAPE '\\'
           OR id LIKE ? ESCAPE '\\'
           OR id LIKE ? ESCAPE '\\'
      )
    `);
    // Separator rules prevent false matches on sibling repos:
    //   file:repoName/%       — slash boundary
    //   sdk:repoName          — exact match for the root SDK node (no method suffix)
    //   sdk:repoName:%        — colon boundary
    //   widget:repoName/%     — slash boundary
    //   sdk_method:repoName:% — colon boundary (edge-detector IMPLEMENTED_BY nodes)
    const result = stmt.run(
      source,
      `file:${r}/%`,
      `sdk:${repoName}`,
      `sdk:${r}:%`,
      `widget:${r}/%`,
      `sdk_method:${r}:%`,
    );
    return result.changes;
  }

  /**
   * Delete all edges with the given source that were extracted from a specific URL.
   * Used by the web pattern extractor to retract stale web-derived edges before
   * inserting fresh ones — without this, edges for relationships that disappeared
   * from a page survive indefinitely (add-only accumulation).
   *
   * Uses json_extract() on the metadata column (available since SQLite 3.9.0).
   */
  deleteEdgesBySourceUrl(source: string, url: string): number {
    const result = this.getStmt(
      `DELETE FROM edges WHERE source = ? AND json_extract(metadata, '$.url') = ?`
    ).run(source, url);
    return result.changes;
  }

  /**
   * Recover FTS sync state after crash
   * Rebuild summaries_fts entries for any node_summaries rows with synced=0
   * Called on startup to recover from crashes between upsertSummary and insertSummaryFTS
   */
  recoverFTSSync(): void {
    // 1. Remove FTS entries that have no synced summary (standard recovery)
    this.getStmt(`
      DELETE FROM summaries_fts
      WHERE node_id NOT IN (SELECT node_id FROM node_summaries WHERE synced = 1)
    `).run();

    // 2. Reset summaries stuck with synced=0 and no FTS entry.
    //    This can happen when a summarizer transaction partially fails:
    //    upsertSummary succeeds but insertSummaryFTS crashes, leaving the
    //    summary row orphaned. Without this, the content hash matches on
    //    next run and the node is silently skipped forever.
    const stuckCount = (this.getStmt(`
      SELECT COUNT(*) as c FROM node_summaries
      WHERE synced = 0
        AND node_id NOT IN (SELECT node_id FROM summaries_fts)
    `).get() as { c: number }).c;

    if (stuckCount > 0) {
      // Delete the stuck summaries so the summarizer re-processes them
      this.getStmt(`
        DELETE FROM node_summaries
        WHERE synced = 0
          AND node_id NOT IN (SELECT node_id FROM summaries_fts)
      `).run();
      log.warn(`Recovered ${stuckCount} stuck summaries (synced=0, no FTS entry)`);
    }
  }

  /**
   * Get meta value by key
   */
  getMeta(key: string): string | null {
    const row = this.getStmt('SELECT value FROM meta WHERE key = ?').get(key) as MetaRow | null;
    return row?.value ?? null;
  }

  /**
   * Set meta key-value pair
   */
  setMeta(key: string, value: string): void {
    this.getStmt('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, value);
  }

  deleteMeta(key: string): void {
    this.getStmt('DELETE FROM meta WHERE key = ?').run(key);
  }

  /**
   * Get overall database statistics
   */
  getStats(): { nodes: number; edges: number; lastSync: string | null; lastCrawl: string | null } {
    const row = this.getStmt(`
      SELECT
        (SELECT COUNT(*) FROM nodes) as nodes,
        (SELECT COUNT(*) FROM edges) as edges,
        (SELECT ran_at FROM sync_log ORDER BY ran_at DESC LIMIT 1) as lastSync,
        (SELECT crawled_at FROM web_cache ORDER BY crawled_at DESC LIMIT 1) as lastCrawl
    `).get() as { nodes: number; edges: number; lastSync: string | null; lastCrawl: string | null } | null;

    return {
      nodes: row?.nodes || 0,
      edges: row?.edges || 0,
      lastSync: row?.lastSync || null,
      lastCrawl: row?.lastCrawl || null,
    };
  }

  /**
   * Execute a function within a transaction
   */
  transaction<T>(fn: () => T): T {
    const txn = this.db.transaction(fn);
    return txn();
  }

  /**
   * Delete nodes and all node-owned side tables in set-based batches.
   * Caller owns the surrounding transaction.
   */
  private deleteNodesCascadeInternal(nodeIds: readonly string[]): number {
    const uniqueNodeIds = [...new Set(nodeIds)];
    if (uniqueNodeIds.length === 0) return 0;

    return this.batchExecute(uniqueNodeIds, (chunk) => {
      const placeholders = chunk.map(() => '?').join(', ');
      const existingCount = (
        this.getStmt(`SELECT COUNT(*) as c FROM nodes WHERE id IN (${placeholders})`)
          .get(...chunk) as { c: number }
      ).c;

      this.getStmt(`DELETE FROM edges WHERE from_id IN (${placeholders}) OR to_id IN (${placeholders})`)
        .run(...chunk, ...chunk);
      this.getStmt(`DELETE FROM chunks_fts WHERE node_id IN (${placeholders})`)
        .run(...chunk);
      this.getStmt(`DELETE FROM stale_edges WHERE from_id IN (${placeholders}) OR to_id IN (${placeholders})`)
        .run(...chunk, ...chunk);
      this.getStmt(`DELETE FROM summaries_fts WHERE node_id IN (${placeholders})`)
        .run(...chunk);
      this.getStmt(`DELETE FROM node_summaries WHERE node_id IN (${placeholders})`)
        .run(...chunk);

      this.getStmt(`DELETE FROM nodes WHERE id IN (${placeholders})`)
        .run(...chunk);

      return existingCount;
    }, 2);
  }

  /**
   * Get all unique component names from the database
   */
  getComponentNames(): string[] {
    const rows = this.getStmt(`
      SELECT DISTINCT
        CASE
          WHEN id LIKE 'file:%' THEN SUBSTR(id, 6, CASE WHEN INSTR(SUBSTR(id, 6), '/') > 0 THEN INSTR(SUBSTR(id, 6), '/') - 1 ELSE LENGTH(SUBSTR(id, 6)) END)
          WHEN id LIKE 'sdk:%' THEN SUBSTR(id, 5, CASE WHEN INSTR(SUBSTR(id, 5), ':') > 0 THEN INSTR(SUBSTR(id, 5), ':') - 1 ELSE LENGTH(SUBSTR(id, 5)) END)
          ELSE NULL
        END as component_name
      FROM nodes
      WHERE type IN ('sdk_method', 'sample_file', 'help_doc')
      AND id NOT LIKE 'file:%/%/%/%/%/%'
      ORDER BY component_name
    `).all() as Array<{ component_name: string | null }>;
    return rows.map(r => r.component_name).filter((c): c is string => c !== null && c !== undefined && c.length > 3);
  }

  /**
   * Get stored content hash for a repo/source combination
   */
  getHash(repoName: string, sourceType: string): string | null {
    const stmt = this.getStmt(
      'SELECT hash FROM content_hashes WHERE repo_name = ? AND source_type = ?'
    );
    const row = stmt.get(repoName, sourceType) as HashRow | null;
    return row?.hash ?? null;
  }

  /**
   * Store content hash for a repo/source combination
   */
  putHash(repoName: string, sourceType: string, hash: string): void {
    const stmt = this.getStmt(`
      INSERT INTO content_hashes (repo_name, source_type, hash, hashed_at)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(repo_name, source_type) DO UPDATE SET
        hash = excluded.hash,
        hashed_at = excluded.hashed_at
    `);
    stmt.run(repoName, sourceType, hash, new Date().toISOString());
  }

  /**
   * Log LLM API usage for cost tracking
   */
  logLLMUsage(task: string, model: string, inputTok: number, outputTok: number, costUsd: number, syncType?: string): void {
    const stmt = this.getStmt(`
      INSERT INTO llm_usage (ran_at, task, model, input_tok, output_tok, cost_usd, sync_type)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `);
    stmt.run(new Date().toISOString(), task, model, inputTok, outputTok, costUsd, syncType ?? null);
  }

  /**
   * Get LLM cost summary for the last N days, grouped by task
   */
  getLLMCostSummary(days: number = 7): Array<{ task: string; input_tok: number; output_tok: number; cost_usd: number }> {
    const cutoff = new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();
    const stmt = this.getStmt(`
      SELECT task,
             SUM(input_tok)  as input_tok,
             SUM(output_tok) as output_tok,
             SUM(cost_usd)   as cost_usd
      FROM llm_usage
      WHERE ran_at >= ?
      GROUP BY task
      ORDER BY cost_usd DESC
    `);
    return stmt.all(cutoff) as Array<{ task: string; input_tok: number; output_tok: number; cost_usd: number }>;
  }

  /**
   * Remove nodes (and their edges) whose repo prefix is not in validRepoNames.
   * Wrapped in a single transaction — all-or-nothing.
   * Returns total nodes deleted.
   */
  removeGhostNodes(validRepoNames: Set<string>): number {
    // Collect all unique repo name prefixes present in nodes across all node-ID schemes.
    // sdk_method: nodes are produced by edge-detector and changelog parsers and must be
    // included here — previously only file:, sdk:, widget: were enumerated, so
    // sdk_method:ghost-repo:... nodes survived ghost cleanup.
    const prefixRows = this.getStmt(`
      SELECT DISTINCT
        CASE
          WHEN id LIKE 'file:%'       THEN SUBSTR(id, 6, CASE WHEN INSTR(SUBSTR(id, 6), '/') > 0 THEN INSTR(SUBSTR(id, 6), '/') - 1 ELSE LENGTH(SUBSTR(id, 6)) END)
          WHEN id LIKE 'sdk:%'        THEN SUBSTR(id, 5, CASE WHEN INSTR(SUBSTR(id, 5), ':') > 0 THEN INSTR(SUBSTR(id, 5), ':') - 1 ELSE LENGTH(SUBSTR(id, 5)) END)
          WHEN id LIKE 'widget:%'     THEN SUBSTR(id, 8, CASE WHEN INSTR(SUBSTR(id, 8), '/') > 0 THEN INSTR(SUBSTR(id, 8), '/') - 1 ELSE LENGTH(SUBSTR(id, 8)) END)
          WHEN id LIKE 'sdk_method:%' THEN SUBSTR(id, 12, CASE WHEN INSTR(SUBSTR(id, 12), ':') > 0 THEN INSTR(SUBSTR(id, 12), ':') - 1 ELSE LENGTH(SUBSTR(id, 12)) END)
          ELSE NULL
        END as prefix
      FROM nodes
      WHERE id LIKE 'file:%' OR id LIKE 'sdk:%' OR id LIKE 'widget:%' OR id LIKE 'sdk_method:%'
    `).all() as Array<{ prefix: string | null }>;

    // Safety guard: never delete everything if the caller passes an empty set
    // (e.g. samplesDir failed to read). Caller is responsible for not calling
    // with an empty set, but this is belt-and-suspenders protection.
    if (validRepoNames.size === 0) return 0;

    const ghostPrefixes = prefixRows
      .map(r => r.prefix)
      .filter((p): p is string => p !== null && p !== undefined && !validRepoNames.has(p));

    if (ghostPrefixes.length === 0) return 0;

    const selectGhostNodeIds = this.getStmt(`
      SELECT id
      FROM nodes
      WHERE id LIKE ? ESCAPE '\\'
         OR id LIKE ? ESCAPE '\\'
         OR id LIKE ? ESCAPE '\\'
         OR id LIKE ? ESCAPE '\\'
         OR id LIKE ? ESCAPE '\\'
    `);

    const ghostNodeIds = new Set<string>();
    for (const prefix of ghostPrefixes) {
      // Escape prefix so % and _ from a malicious node ID (e.g. file:%/evil.ts → prefix='%')
      // cannot expand the LIKE pattern to select unrelated rows.
      const r = DB.escapeForLike(prefix);
      const patterns = [
        `file:${r}/%`,
        `sdk:${r}:%`,
        `sdk:${r}`,
        `widget:${r}/%`,
        `sdk_method:${r}:%`,
      ];
      const rows = selectGhostNodeIds.all(...patterns) as Array<{ id: string }>;
      for (const row of rows) ghostNodeIds.add(row.id);
    }

    if (ghostNodeIds.size === 0) return 0;

    return this.transaction(() => this.deleteNodesCascadeInternal([...ghostNodeIds]));
  }

  /**
   * Atomically delete a node and ALL related data: edges, chunks, summaries, stale_edges.
   * This is the ONLY correct way to delete nodes — direct DELETE FROM nodes will leave orphans.
   */
  deleteNodeCascade(nodeId: string): void {
    this.deleteNodesCascadeBatch([nodeId]);
  }

  /**
   * Batch variant of deleteNodeCascade. Deletes multiple nodes in a single transaction.
   */
  deleteNodesCascadeBatch(nodeIds: string[]): void {
    if (nodeIds.length === 0) return;
    this.transaction(() => {
      this.deleteNodesCascadeInternal(nodeIds);
    });
  }

  /**
   * Detect and clean orphaned data across all tables.
   * Returns counts of cleaned items for logging.
   */
  sweepOrphans(): {
    orphanedChunks: number;
    orphanedSummaryFTS: number;
    orphanedEdges: number;
    orphanedUrlHealth: number;
    expiredStaleEdges: number;
    prunedUnknownQueries: number;
    prunedSyncLog: number;
    prunedLLMUsage: number;
  } {
    let orphanedChunks = 0;
    let orphanedSummaryFTS = 0;
    let orphanedEdges = 0;
    let orphanedUrlHealth = 0;
    let expiredStaleEdges = 0;
    let prunedUnknownQueries = 0;
    let prunedSyncLog = 0;
    let prunedLLMUsage = 0;

    this.transaction(() => {
      // 1. Orphaned chunks: chunks pointing to non-existent nodes
      const chunkResult = this.getStmt(`
        DELETE FROM chunks_fts WHERE node_id NOT IN (SELECT id FROM nodes)
      `).run();
      orphanedChunks = chunkResult.changes;

      // 2. Orphaned summaries_fts: FTS entries with no matching node_summaries
      const summaryResult = this.getStmt(`
        DELETE FROM summaries_fts WHERE node_id NOT IN (SELECT node_id FROM node_summaries)
      `).run();
      orphanedSummaryFTS = summaryResult.changes;

      // 2a. Orphaned edges: edges referencing non-existent nodes
      const edgeResult = this.getStmt(`
        DELETE FROM edges
        WHERE from_id NOT IN (SELECT id FROM nodes)
           OR to_id NOT IN (SELECT id FROM nodes)
      `).run();
      orphanedEdges = edgeResult.changes;

      // 3. URL health rows with no remaining help_doc URL
      const urlHealthResult = this.getStmt(`
        DELETE FROM url_health
        WHERE url NOT IN (
          SELECT DISTINCT url FROM nodes WHERE type = 'help_doc' AND url IS NOT NULL
        )
      `).run();
      orphanedUrlHealth = urlHealthResult.changes;

      // 4. Expired stale_edges
      const staleResult = this.getStmt(`
        DELETE FROM stale_edges WHERE flagged_at < datetime('now', ?)
      `).run(`-${RETENTION_STALE_EDGES_DAYS} days`);
      expiredStaleEdges = staleResult.changes;

      // 5. Prune unknown_queries to retention limit
      const uqCount = (this.getStmt('SELECT COUNT(*) as count FROM unknown_queries').get() as { count: number }).count;
      if (uqCount > RETENTION_UNKNOWN_QUERIES) {
        const excess = uqCount - RETENTION_UNKNOWN_QUERIES;
        const uqResult = this.getStmt(`
          DELETE FROM unknown_queries WHERE rowid IN (
            SELECT rowid FROM unknown_queries ORDER BY asked_at ASC LIMIT ?
          )
        `).run(excess);
        prunedUnknownQueries = uqResult.changes;
      }

      // 6. Prune sync_log to retention limit
      const slCount = (this.getStmt('SELECT COUNT(*) as count FROM sync_log').get() as { count: number }).count;
      if (slCount > RETENTION_SYNC_LOG) {
        const excess = slCount - RETENTION_SYNC_LOG;
        const slResult = this.getStmt(`
          DELETE FROM sync_log WHERE rowid IN (
            SELECT rowid FROM sync_log ORDER BY ran_at ASC LIMIT ?
          )
        `).run(excess);
        prunedSyncLog = slResult.changes;
      }

      // 7. Prune old LLM usage records
      const llmResult = this.getStmt(`
        DELETE FROM llm_usage WHERE ran_at < datetime('now', ?)
      `).run(`-${RETENTION_LLM_USAGE_DAYS} days`);
      prunedLLMUsage = llmResult.changes;
    });

    if (orphanedChunks > 0 || orphanedSummaryFTS > 0 || orphanedEdges > 0 || orphanedUrlHealth > 0 || expiredStaleEdges > 0) {
      log.info(`sweepOrphans: chunks=${orphanedChunks}, summaryFTS=${orphanedSummaryFTS}, edges=${orphanedEdges}, urlHealth=${orphanedUrlHealth}, staleEdges=${expiredStaleEdges}, uq=${prunedUnknownQueries}, syncLog=${prunedSyncLog}, llm=${prunedLLMUsage}`);
    }

    return { orphanedChunks, orphanedSummaryFTS, orphanedEdges, orphanedUrlHealth, expiredStaleEdges, prunedUnknownQueries, prunedSyncLog, prunedLLMUsage };
  }

  /**
   * Write a health log row, then prune to keep at most `retention` rows.
   */
  writeHealthLog(entry: {
    source: string;
    status: string;
    nodesAdded?: number;
    edgesAdded?: number;
    durationMs?: number;
    error?: string;
  }, retention: number = 500): void {
    this.getStmt(`
      INSERT INTO health_log (source, status, nodes_added, edges_added, duration_ms, error, ran_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(
      entry.source,
      entry.status,
      entry.nodesAdded ?? 0,
      entry.edgesAdded ?? 0,
      entry.durationMs ?? null,
      entry.error ?? null,
      new Date().toISOString()
    );

    // Prune old rows
    this.getStmt(`
      DELETE FROM health_log
      WHERE id NOT IN (SELECT id FROM health_log ORDER BY ran_at DESC LIMIT ?)
    `).run(retention);
  }

  /**
   * Get the most recent health log entries
   */
  getHealthLog(limit: number = 5): Array<{
    source: string;
    status: string;
    nodes_added: number;
    edges_added: number;
    duration_ms: number | null;
    error: string | null;
    ran_at: string;
  }> {
    return this.getStmt(`
      SELECT source, status, nodes_added, edges_added, duration_ms, error, ran_at
      FROM health_log
      ORDER BY ran_at DESC
      LIMIT ?
    `).all(limit) as HealthLogRow[];
  }

  // ====== Coverage Manifest ======

  /**
   * Upsert a discovered repo into the manifest.
   */
  upsertManifestRepo(repo: {
    repoName: string;
    description?: string;
    language?: string;
    topics?: string[];
    archived?: boolean;
    pushedAt?: string;
    stars?: number;
    hasOpenapi?: boolean;
    hasDocs?: boolean;
    hasSamples?: boolean;
    hasChangelog?: boolean;
    latestRelease?: string;
    isIndexed?: boolean;
  }): void {
    const now = new Date().toISOString();
    this.getStmt(`
      INSERT INTO manifest_repos (repo_name, description, language, topics, archived, pushed_at, stars, has_openapi, has_docs, has_samples, has_changelog, latest_release, is_indexed, discovered_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(repo_name) DO UPDATE SET
        description = excluded.description,
        language = excluded.language,
        topics = excluded.topics,
        archived = excluded.archived,
        pushed_at = excluded.pushed_at,
        stars = excluded.stars,
        has_openapi = excluded.has_openapi,
        has_docs = excluded.has_docs,
        has_samples = excluded.has_samples,
        has_changelog = excluded.has_changelog,
        latest_release = excluded.latest_release,
        is_indexed = CASE WHEN ? THEN excluded.is_indexed ELSE manifest_repos.is_indexed END,
        updated_at = excluded.updated_at
    `).run(
      repo.repoName,
      repo.description ?? null,
      repo.language ?? null,
      repo.topics ? JSON.stringify(repo.topics) : null,
      repo.archived ? 1 : 0,
      repo.pushedAt ?? null,
      repo.stars ?? 0,
      repo.hasOpenapi ? 1 : 0,
      repo.hasDocs ? 1 : 0,
      repo.hasSamples ? 1 : 0,
      repo.hasChangelog ? 1 : 0,
      repo.latestRelease ?? null,
      repo.isIndexed ? 1 : 0,
      now, now,
      repo.isIndexed !== undefined ? 1 : 0,
    );
  }

  /**
   * Get all manifest repos.
   */
  getManifestRepos(): Array<{
    repoName: string; description: string | null; language: string | null;
    topics: string[]; archived: boolean; pushedAt: string | null;
    stars: number; hasOpenapi: boolean; hasDocs: boolean;
    hasSamples: boolean; hasChangelog: boolean; latestRelease: string | null;
    isIndexed: boolean; discoveredAt: string; updatedAt: string;
  }> {
    const rows = this.getStmt('SELECT * FROM manifest_repos ORDER BY repo_name').all() as Array<Record<string, unknown>>;
    return rows.map(r => ({
      repoName: r.repo_name as string,
      description: r.description as string | null,
      language: r.language as string | null,
      topics: safeParseJson<string[]>(r.topics as string | undefined, [], `manifest_repos topics for ${r.repo_name}`),
      archived: r.archived === 1,
      pushedAt: r.pushed_at as string | null,
      stars: r.stars as number,
      hasOpenapi: r.has_openapi === 1,
      hasDocs: r.has_docs === 1,
      hasSamples: r.has_samples === 1,
      hasChangelog: r.has_changelog === 1,
      latestRelease: r.latest_release as string | null,
      isIndexed: r.is_indexed === 1,
      discoveredAt: r.discovered_at as string,
      updatedAt: r.updated_at as string,
    }));
  }

  /**
   * Insert a discovered spec into the manifest.
   */
  upsertManifestSpec(repoName: string, specPath: string, format?: string, endpointCount?: number): void {
    this.getStmt(`
      INSERT INTO manifest_specs (repo_name, spec_path, spec_format, endpoint_count, discovered_at)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(repo_name, spec_path) DO UPDATE SET
        spec_format = excluded.spec_format,
        endpoint_count = excluded.endpoint_count,
        discovered_at = excluded.discovered_at
    `).run(repoName, specPath, format ?? null, endpointCount ?? null, new Date().toISOString());
  }

  /**
   * Get all manifest specs.
   */
  getManifestSpecs(): Array<{ repoName: string; specPath: string; specFormat: string | null; endpointCount: number | null }> {
    const rows = this.getStmt('SELECT repo_name, spec_path, spec_format, endpoint_count FROM manifest_specs ORDER BY repo_name')
      .all() as Array<{ repo_name: string; spec_path: string; spec_format: string | null; endpoint_count: number | null }>;
    return rows.map(r => ({ repoName: r.repo_name, specPath: r.spec_path, specFormat: r.spec_format, endpointCount: r.endpoint_count }));
  }

  /**
   * Insert a coverage gap.
   */
  insertManifestGap(gapType: string, entityName: string, description: string, severity: string): void {
    this.getStmt(`
      INSERT INTO manifest_gaps (gap_type, entity_name, description, severity, discovered_at)
      VALUES (?, ?, ?, ?, ?)
    `).run(gapType, entityName, description, severity, new Date().toISOString());
  }

  /**
   * Get all unresolved coverage gaps.
   */
  getManifestGaps(): Array<{ id: number; gapType: string; entityName: string; description: string; severity: string; discoveredAt: string }> {
    const rows = this.getStmt('SELECT id, gap_type, entity_name, description, severity, discovered_at FROM manifest_gaps WHERE resolved_at IS NULL ORDER BY severity, gap_type')
      .all() as Array<Record<string, unknown>>;
    return rows.map(r => ({
      id: r.id as number,
      gapType: r.gap_type as string,
      entityName: r.entity_name as string,
      description: r.description as string,
      severity: r.severity as string,
      discoveredAt: r.discovered_at as string,
    }));
  }

  /**
   * Clear all manifest data (for full re-discovery).
   */
  clearManifest(): void {
    this.transaction(() => {
      this.getStmt('DELETE FROM manifest_gaps').run();
      this.getStmt('DELETE FROM manifest_specs').run();
      this.getStmt('DELETE FROM manifest_repos').run();
    });
  }

  /**
   * Compute coverage scores from manifest + indexed data.
   */
  getCoverageScores(): {
    repos: { indexed: number; total: number; pct: number };
    endpoints: { withChunks: number; total: number; pct: number };
    sdkMethods: { withEdges: number; total: number; pct: number };
    docs: { linked: number; total: number; pct: number };
    freshness: { fresh: number; total: number; pct: number };
    gaps: Array<{ gapType: string; entityName: string; severity: string }>;
  } {
    // Single aggregated query for all coverage counts (8 subqueries in 1 round-trip)
    const counts = this.getStmt(`
      SELECT
        (SELECT COUNT(*) FROM manifest_repos WHERE archived = 0) as total_repos,
        (SELECT COUNT(*) FROM manifest_repos WHERE is_indexed = 1 AND archived = 0) as indexed_repos,
        (SELECT COUNT(*) FROM nodes WHERE type = 'endpoint' AND id LIKE 'endpoint:%') as total_endpoints,
        (SELECT COUNT(DISTINCT node_id) FROM chunks_fts WHERE node_id LIKE 'endpoint:%') as endpoints_with_chunks,
        (SELECT COUNT(*) FROM nodes
          WHERE (id LIKE 'sdk_method:%' OR id LIKE 'sdk:%')
            AND type = 'sdk_method'
            AND id NOT LIKE 'sdk_method:terraform-provider-okta:%'
            AND id NOT LIKE 'sdk_method:samples-%') as total_sdk_methods,
        (SELECT COUNT(DISTINCT from_id) FROM edges
          WHERE relationship = 'IMPLEMENTED_BY'
            AND (from_id LIKE 'sdk_method:%' OR from_id LIKE 'sdk:%')
            AND from_id NOT LIKE 'sdk_method:terraform-provider-okta:%'
            AND from_id NOT LIKE 'sdk_method:samples-%') as sdk_with_edges,
        (SELECT COUNT(DISTINCT from_id) FROM edges
          WHERE relationship = 'DOCUMENTED_BY'
            AND from_id LIKE 'endpoint:%') as endpoints_with_docs,
        (SELECT COUNT(*) FROM repo_tiers WHERE tier != 'frozen') as total_active,
        (SELECT COUNT(*) FROM repo_tiers
          WHERE tier != 'frozen' AND last_synced IS NOT NULL
            AND julianday('now') - julianday(last_synced) <= sync_interval_days) as fresh_repos
    `).get() as {
      total_repos: number; indexed_repos: number;
      total_endpoints: number; endpoints_with_chunks: number;
      total_sdk_methods: number; sdk_with_edges: number;
      endpoints_with_docs: number;
      total_active: number; fresh_repos: number;
    };
    const { total_repos: totalRepos, indexed_repos: indexedRepos,
      total_endpoints: totalEndpoints, endpoints_with_chunks: endpointsWithChunks,
      total_sdk_methods: totalSdkMethods, sdk_with_edges: sdkWithEdges,
      endpoints_with_docs: endpointsWithDocs,
      total_active: totalActive, fresh_repos: freshRepos } = counts;

    // Gaps
    const gaps = this.getStmt('SELECT gap_type, entity_name, severity FROM manifest_gaps WHERE resolved_at IS NULL ORDER BY severity LIMIT 50')
      .all() as Array<{ gap_type: string; entity_name: string; severity: string }>;

    const pct = (n: number, d: number) => d > 0 ? Math.round((n / d) * 100) : 0;

    return {
      repos: { indexed: indexedRepos, total: totalRepos, pct: pct(indexedRepos, totalRepos) },
      endpoints: { withChunks: endpointsWithChunks, total: totalEndpoints, pct: pct(endpointsWithChunks, totalEndpoints) },
      sdkMethods: { withEdges: sdkWithEdges, total: totalSdkMethods, pct: pct(sdkWithEdges, totalSdkMethods) },
      docs: { linked: endpointsWithDocs, total: totalEndpoints, pct: pct(endpointsWithDocs, totalEndpoints) },
      freshness: { fresh: freshRepos, total: totalActive, pct: pct(freshRepos, totalActive) },
      gaps: gaps.map(g => ({ gapType: g.gap_type, entityName: g.entity_name, severity: g.severity })),
    };
  }

  /**
   * Build the product-facing coverage summary shared by status/session_start.
   *
   * This intentionally avoids legacy file-backed sdk_method rows and instead
   * reports canonical SDK method/widget IDs plus live gap counts.
   */
  getCoverageSummary(): {
    sdkFamilies: Array<{ repoName: string; methodCount: number }>;
    canonicalSdkMethodCount: number;
    endpointCoverage: { withChunks: number; total: number; pct: number };
    indexedSpecFamilies: string[];
    indexedSpecFamilyCount: number;
    repoSpecs: string[];
    repoSpecCount: number;
    parityGapCount: number;
    manifestGapCount: number;
  } {
    const sdkFamilyRows = this.getStmt(`
      WITH canonical_sdk_methods AS (
        SELECT
          CASE
            WHEN id LIKE 'sdk_method:%' THEN SUBSTR(id, 12, CASE
              WHEN INSTR(SUBSTR(id, 12), ':') > 0 THEN INSTR(SUBSTR(id, 12), ':') - 1
              ELSE LENGTH(SUBSTR(id, 12))
            END)
            WHEN id LIKE 'sdk:%' THEN SUBSTR(id, 5, CASE
              WHEN INSTR(SUBSTR(id, 5), ':') > 0 THEN INSTR(SUBSTR(id, 5), ':') - 1
              ELSE LENGTH(SUBSTR(id, 5))
            END)
          END AS repo_name
        FROM nodes
        WHERE id LIKE 'sdk_method:%' OR id LIKE 'sdk:%'
      )
      SELECT repo_name, COUNT(*) as method_count
      FROM canonical_sdk_methods
      WHERE repo_name IS NOT NULL
        AND repo_name != ''
        AND repo_name NOT LIKE 'samples-%'
        AND repo_name NOT LIKE '%terraform%'
      GROUP BY repo_name
      ORDER BY method_count DESC, repo_name ASC
    `).all() as Array<{ repo_name: string; method_count: number }>;

    const aggregate = this.getStmt(`
      SELECT
        (SELECT COUNT(*) FROM nodes WHERE type = 'endpoint' AND id LIKE 'endpoint:%') as endpoint_total,
        (SELECT COUNT(DISTINCT node_id) FROM chunks_fts WHERE node_id LIKE 'endpoint:%') as endpoint_chunked,
        (SELECT COUNT(*) FROM edges WHERE relationship = 'PARITY_GAP') as parity_gap_count,
        (SELECT COUNT(*) FROM manifest_gaps WHERE resolved_at IS NULL) as manifest_gap_count,
        (SELECT COUNT(DISTINCT repo_name) FROM manifest_specs) as repo_spec_count
    `).get() as {
      endpoint_total: number;
      endpoint_chunked: number;
      parity_gap_count: number;
      manifest_gap_count: number;
      repo_spec_count: number;
    };

    const repoSpecs = this.getStmt(`
      SELECT DISTINCT repo_name
      FROM manifest_specs
      ORDER BY repo_name
    `).all() as Array<{ repo_name: string }>;

    const endpointMetadataRows = this.getStmt(`
      SELECT metadata
      FROM nodes
      WHERE type = 'endpoint'
        AND source = 'openapi'
        AND id LIKE 'endpoint:%'
        AND metadata IS NOT NULL
    `).all() as Array<{ metadata: string | null }>;

    const indexedSpecFamilies = new Set<string>();

    for (const row of endpointMetadataRows) {
      if (!row.metadata) continue;
      try {
        const metadata = JSON.parse(row.metadata) as {
          specFamilies?: unknown;
          spec_family?: unknown;
        };
        const specFamilies = Array.isArray(metadata.specFamilies)
          ? metadata.specFamilies
          : (typeof metadata.spec_family === 'string' ? [metadata.spec_family] : []);

        for (const family of specFamilies) {
          if (typeof family === 'string' && family.trim()) {
            indexedSpecFamilies.add(family.trim());
          }
        }
      } catch {
        // Best-effort summary only; ignore malformed metadata rows.
      }
    }

    const indexedFamiliesMeta = this.getMeta(META.OPENAPI_INDEXED_FAMILIES);
    if (indexedFamiliesMeta) {
      try {
        const metaFamilies = JSON.parse(indexedFamiliesMeta) as unknown;
        if (Array.isArray(metaFamilies)) {
          for (const family of metaFamilies) {
            if (typeof family === 'string' && family.trim()) {
              indexedSpecFamilies.add(family.trim());
            }
          }
        }
      } catch {
        // Ignore malformed meta values and fall back to live endpoint metadata.
      }
    }

    const canonicalSdkMethodCount = sdkFamilyRows.reduce((sum, row) => sum + row.method_count, 0);
    const endpointPct = aggregate.endpoint_total > 0
      ? Math.round((aggregate.endpoint_chunked / aggregate.endpoint_total) * 100)
      : 0;
    const indexedSpecFamilyList = Array.from(indexedSpecFamilies).sort();

    return {
      sdkFamilies: sdkFamilyRows.map(row => ({
        repoName: row.repo_name,
        methodCount: row.method_count,
      })),
      canonicalSdkMethodCount,
      endpointCoverage: {
        total: aggregate.endpoint_total,
        withChunks: aggregate.endpoint_chunked,
        pct: endpointPct,
      },
      indexedSpecFamilies: indexedSpecFamilyList,
      indexedSpecFamilyCount: indexedSpecFamilyList.length,
      repoSpecs: repoSpecs.map(row => row.repo_name),
      repoSpecCount: aggregate.repo_spec_count,
      parityGapCount: aggregate.parity_gap_count,
      manifestGapCount: aggregate.manifest_gap_count,
    };
  }

  // ====== Repo Tiering ======

  /**
   * Convert a RepoTierRow to a RepoTier
   */
  private rowToRepoTier(row: RepoTierRow): RepoTier {
    return {
      repoName: row.repo_name,
      tier: row.tier as TierLevel,
      syncIntervalDays: row.sync_interval_days,
      lastPushDate: row.last_push_date,
      lastSynced: row.last_synced,
      consecutiveEmpty: row.consecutive_empty,
    };
  }

  /**
   * Get all repo tiers
   */
  getAllTiers(): RepoTier[] {
    const rows = this.getStmt(
      'SELECT repo_name, tier, sync_interval_days, last_push_date, last_synced, consecutive_empty FROM repo_tiers ORDER BY repo_name'
    ).all() as RepoTierRow[];
    return rows.map(r => this.rowToRepoTier(r));
  }

  /**
   * Get repos that are due for sync based on their tier interval.
   * Returns repo names where: last_synced is NULL, OR last_synced + interval <= now.
   * Frozen repos (sync_interval_days = -1) are never returned.
   */
  getReposDueForSync(): string[] {
    const rows = this.getStmt(`
      SELECT repo_name FROM repo_tiers
      WHERE sync_interval_days > 0
        AND (last_synced IS NULL
             OR julianday('now') - julianday(last_synced) >= sync_interval_days)
      ORDER BY repo_name
    `).all() as Array<{ repo_name: string }>;
    return rows.map(r => r.repo_name);
  }

  /**
   * Record the result of a sync for a repo.
   * Updates last_synced timestamp and increments/resets consecutive_empty counter.
   */
  recordSyncResult(repoName: string, hadChanges: boolean): void {
    const now = new Date().toISOString();
    if (hadChanges) {
      this.getStmt(
        'UPDATE repo_tiers SET last_synced = ?, consecutive_empty = 0 WHERE repo_name = ?'
      ).run(now, repoName);
    } else {
      this.getStmt(
        'UPDATE repo_tiers SET last_synced = ?, consecutive_empty = consecutive_empty + 1 WHERE repo_name = ?'
      ).run(now, repoName);
    }
  }

  /**
   * Auto-promote/demote repos based on sync history.
   * - Demote: if consecutive_empty >= 5, move down one tier (active→moderate→low)
   * - Promote: done via recordSyncResult — when hadChanges=true, caller can promote
   * Returns count of repos that changed tier.
   */
  autoPromoteDemote(): number {
    return this.transaction(() => {
      let changed = 0;

      // Demote repos with 5+ consecutive empty syncs.
      // Reset consecutive_empty to 1 (not 0) to prevent:
      //   - promotion logic re-promoting immediately (checks consecutive_empty = 0)
      //   - double-demotion in same call (checks consecutive_empty >= 5)
      changed += this.getStmt(`
        UPDATE repo_tiers
        SET tier = 'moderate', sync_interval_days = 3, consecutive_empty = 1
        WHERE tier = 'active' AND consecutive_empty >= 5
      `).run().changes;

      changed += this.getStmt(`
        UPDATE repo_tiers
        SET tier = 'low', sync_interval_days = 7, consecutive_empty = 1
        WHERE tier = 'moderate' AND consecutive_empty >= 5
      `).run().changes;

      // Promote repos that had changes — step up one tier, not jump to active
      // low → moderate, moderate → active. Only if recently synced with changes.
      changed += this.getStmt(`
        UPDATE repo_tiers
        SET tier = 'moderate', sync_interval_days = 3
        WHERE tier = 'low'
          AND consecutive_empty = 0
          AND last_synced IS NOT NULL
          AND julianday('now') - julianday(last_synced) < 1
      `).run().changes;

      changed += this.getStmt(`
        UPDATE repo_tiers
        SET tier = 'active', sync_interval_days = 1
        WHERE tier = 'moderate'
          AND consecutive_empty = 0
          AND last_synced IS NOT NULL
          AND julianday('now') - julianday(last_synced) < 1
      `).run().changes;

      return changed;
    });
  }

  /**
   * Set a specific repo's tier (manual override)
   */
  setTier(repoName: string, tier: TierLevel): void {
    const intervalMap: Record<TierLevel, number> = {
      active: 1,
      moderate: 3,
      low: 7,
      frozen: -1,
    };
    this.getStmt(`
      INSERT INTO repo_tiers (repo_name, tier, sync_interval_days)
      VALUES (?, ?, ?)
      ON CONFLICT(repo_name) DO UPDATE SET
        tier = excluded.tier,
        sync_interval_days = excluded.sync_interval_days
    `).run(repoName, tier, intervalMap[tier]);
  }

  /**
   * Get a single repo's tier info
   */
  getRepoTier(repoName: string): RepoTier | null {
    const row = this.getStmt(
      'SELECT repo_name, tier, sync_interval_days, last_push_date, last_synced, consecutive_empty FROM repo_tiers WHERE repo_name = ?'
    ).get(repoName) as RepoTierRow | null;
    return row ? this.rowToRepoTier(row) : null;
  }

  /**
   * Bulk upsert repo tiers (used by seed)
   */
  upsertRepoTier(repoName: string, tier: TierLevel, syncIntervalDays: number, lastPushDate?: string): void {
    this.getStmt(`
      INSERT INTO repo_tiers (repo_name, tier, sync_interval_days, last_push_date)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(repo_name) DO UPDATE SET
        tier = excluded.tier,
        sync_interval_days = excluded.sync_interval_days,
        last_push_date = excluded.last_push_date
    `).run(repoName, tier, syncIntervalDays, lastPushDate ?? null);
  }

  /**
   * Get tier summary counts
   */
  getTierSummary(): Array<{ tier: string; count: number; last_synced: string | null }> {
    return this.getStmt(`
      SELECT tier, COUNT(*) as count, MAX(last_synced) as last_synced
      FROM repo_tiers
      GROUP BY tier
      ORDER BY
        CASE tier WHEN 'active' THEN 1 WHEN 'moderate' THEN 2 WHEN 'low' THEN 3 WHEN 'frozen' THEN 4 END
    `).all() as Array<{ tier: string; count: number; last_synced: string | null }>;
  }

  // ====== Summarizer Content Hashing ======

  /**
   * Get stored content hash for a node summary
   */
  getSummaryHash(nodeId: string): string | null {
    const row = this.getStmt(
      'SELECT content_hash FROM node_summaries WHERE node_id = ? AND content_hash IS NOT NULL'
    ).get(nodeId) as { content_hash: string } | null;
    return row?.content_hash ?? null;
  }

  /**
   * Update content hash for a node summary
   */
  putSummaryHash(nodeId: string, contentHash: string): void {
    this.getStmt(
      'UPDATE node_summaries SET content_hash = ? WHERE node_id = ?'
    ).run(contentHash, nodeId);
  }

  // ========================================================================
  // Enforcer Tables
  // ========================================================================

  /**
   * Insert or update an enforcer rule
   */
  upsertEnforcerRule(rule: {
    id: string;
    phase: string;
    name: string;
    check_type: string;
    severity: string;
    prompt_template?: string;
    active?: number;
    activated_by?: string;
  }): void {
    const sql = `
      INSERT INTO enforcer_rules (id, phase, name, check_type, severity, prompt_template, active, activated_by)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        phase = excluded.phase,
        name = excluded.name,
        check_type = excluded.check_type,
        severity = excluded.severity,
        prompt_template = excluded.prompt_template,
        active = excluded.active,
        activated_by = excluded.activated_by
    `;

    this.getStmt(sql).run(
      rule.id,
      rule.phase,
      rule.name,
      rule.check_type,
      rule.severity,
      rule.prompt_template || null,
      rule.active ?? 1,
      rule.activated_by || null
    );
  }

  /**
   * Get an enforcer rule by id
   */
  getEnforcerRule(id: string): EnforcerRuleRow | null {
    const sql = `
      SELECT id, phase, name, check_type, prompt_template, severity, active, version, created_at, activated_at, activated_by
      FROM enforcer_rules
      WHERE id = ?
    `;
    const row = this.getStmt(sql).get(id) as EnforcerRuleRow | null;
    return row || null;
  }

  /**
   * Get all active enforcer rules (active = 1)
   */
  getActiveEnforcerRules(): EnforcerRuleRow[] {
    const sql = `
      SELECT id, phase, name, check_type, prompt_template, severity, active, version, created_at, activated_at, activated_by
      FROM enforcer_rules
      WHERE active = 1
      ORDER BY phase, name
    `;
    const rows = this.getStmt(sql).all() as EnforcerRuleRow[];
    return rows;
  }

  /**
   * Seed enforcer rules from a list (idempotent via upsert)
   */
  seedEnforcerRules(rules: Array<{
    id: string;
    phase: string;
    name: string;
    check_type: string;
    severity: string;
    prompt_template?: string;
    activated_by?: string;
  }>): void {
    this.transaction(() => {
      for (const rule of rules) {
        this.upsertEnforcerRule({
          ...rule,
          active: 1,
        });
      }
    });
  }

  /**
   * Insert an enforcer audit entry and return its auto-increment id
   */
  insertEnforcerAudit(audit: {
    tool: string;
    query: string;
    enforcer_verdict: string;
    risk_level: string;
    structural_pass: number;
    sonnet_pass: number;
    failure_category?: string | null;
    failures_json?: string;
    caveats_json?: string;
    rules_version: number;
    duration_ms: number;
  }): number {
    const sql = `
      INSERT INTO enforcer_audit (
        tool, query, enforcer_verdict, risk_level, structural_pass, sonnet_pass,
        failure_category, failures_json, caveats_json,
        sonnet_input_tok, sonnet_output_tok, sonnet_cost_usd, rules_version, duration_ms
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `;

    const result = this.getStmt(sql).run(
      audit.tool,
      audit.query,
      audit.enforcer_verdict,
      audit.risk_level,
      audit.structural_pass,
      audit.sonnet_pass,
      audit.failure_category || null,
      audit.failures_json || null,
      audit.caveats_json || null,
      null, // sonnet_input_tok (unused — Sonnet layer removed)
      null, // sonnet_output_tok
      null, // sonnet_cost_usd
      audit.rules_version,
      audit.duration_ms
    );

    return Number(result.lastInsertRowid) || 0;
  }

  /**
   * Insert an enforcer failure
   */
  insertEnforcerFailure(failure: {
    audit_id: number;
    rule_id: string;
    severity: string;
    reason: string;
    tool: string;
    query: string;
    tool_result_snippet?: string;
  }): void {
    const sql = `
      INSERT INTO enforcer_failures (audit_id, rule_id, severity, reason, tool, query, tool_result_snippet)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `;

    this.getStmt(sql).run(
      failure.audit_id,
      failure.rule_id,
      failure.severity,
      failure.reason,
      failure.tool,
      failure.query,
      failure.tool_result_snippet || null
    );
  }

  /**
   * Get enforcer failures for a given audit_id
   */
  getEnforcerFailures(auditId: number): EnforcerFailureRow[] {
    const sql = `
      SELECT id, audit_id, rule_id, severity, reason, tool, query, tool_result_snippet, failed_at
      FROM enforcer_failures
      WHERE audit_id = ?
      ORDER BY failed_at DESC
    `;
    const rows = this.getStmt(sql).all(auditId) as EnforcerFailureRow[];
    return rows;
  }

  /**
   * Close the database connection
   */
  close(): void {
    this.db.close();
  }
}
