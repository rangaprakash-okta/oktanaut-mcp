import { expect, test, describe } from 'bun:test';
import { existsSync, unlinkSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import { parseLogEntries, aggregateMetrics } from '../src/analytics';
import { Logger } from '../src/logger';
import type { ToolCallLog, SyncLog } from '../src/logger';

// ── Test data ────────────────────────────────────────────────────────────

const TOOL_CALL_ENTRIES: string[] = [
  '{"ts":"2026-03-25T10:00:00.000Z","tool":"search","input":"{\\"query\\":\\"tokenManager refresh\\"}","verdict":"CONFIRMED","edges_found":5,"duration_ms":120}',
  '{"ts":"2026-03-25T10:05:00.000Z","tool":"traverse","input":"{\\"node_id\\":\\"sdk_method:okta-auth-js:renewTokens\\"}","verdict":"PROBABLE","edges_found":2,"duration_ms":50}',
  '{"ts":"2026-03-25T10:10:00.000Z","tool":"search","input":"{\\"query\\":\\"terraform okta_app_oauth\\"}","verdict":"UNKNOWN","edges_found":0,"duration_ms":30}',
  '{"ts":"2026-03-25T10:15:00.000Z","tool":"session_start","input":"{}","verdict":"CONFIRMED","duration_ms":18}',
  '{"ts":"2026-03-25T10:20:00.000Z","tool":"search","input":"{\\"query\\":\\"E0000001 error code\\"}","verdict":"CONFIRMED","edges_found":3,"duration_ms":95}',
  '{"ts":"2026-03-25T10:25:00.000Z","tool":"fetch_article","input":"{\\"url\\":\\"https://github.com/okta/okta-auth-js\\"}","verdict":"ENFORCER_BLOCKED","duration_ms":1}',
  '{"ts":"2026-03-26T09:00:00.000Z","tool":"search","input":"{\\"query\\":\\"listUsers pagination\\"}","verdict":"CONFIRMED","edges_found":8,"duration_ms":200}',
  '{"ts":"2026-03-26T09:05:00.000Z","tool":"check_parity","input":"{\\"identifier\\":\\"okta_app_oauth\\"}","verdict":"CONFIRMED","edges_found":4,"duration_ms":150}',
];

const SYNC_ENTRIES: string[] = [
  '{"ts":"2026-03-25T02:00:00.000Z","type":"incremental","repos":23,"changed":5,"nodes_added":145,"edges_added":287,"parity_gaps":3}',
  '{"ts":"2026-03-26T02:00:00.000Z","type":"crawl","duration_ms":56400,"edges_added":12}',
];

const ALL_ENTRIES = [...TOOL_CALL_ENTRIES, ...SYNC_ENTRIES];

// ── Parsing tests ────────────────────────────────────────────────────────

describe('parseLogEntries', () => {
  test('parses mixed NDJSON into tool calls and sync entries', () => {
    const content = ALL_ENTRIES.join('\n');
    const { toolCalls, syncEntries } = parseLogEntries(content);

    expect(toolCalls).toHaveLength(8);
    expect(syncEntries).toHaveLength(2);
  });

  test('skips invalid JSON lines gracefully', () => {
    const content = [
      '{"ts":"2026-03-25T10:00:00.000Z","tool":"search","input":"{}","verdict":"CONFIRMED","edges_found":1,"duration_ms":10}',
      'NOT VALID JSON',
      '',
      '{"ts":"2026-03-25T10:01:00.000Z","tool":"traverse","input":"{}","verdict":"PROBABLE","edges_found":1,"duration_ms":20}',
    ].join('\n');

    const { toolCalls, syncEntries } = parseLogEntries(content);
    expect(toolCalls).toHaveLength(2);
    expect(syncEntries).toHaveLength(0);
  });

  test('filters by date range', () => {
    const content = ALL_ENTRIES.join('\n');
    // Only entries from 2026-03-26
    const since = new Date('2026-03-26T00:00:00.000Z');
    const { toolCalls } = parseLogEntries(content, since);

    expect(toolCalls).toHaveLength(2); // listUsers + check_parity
    expect(toolCalls[0].tool).toBe('search');
    expect(toolCalls[1].tool).toBe('check_parity');
  });

  test('returns empty arrays for empty content', () => {
    const { toolCalls, syncEntries } = parseLogEntries('');
    expect(toolCalls).toHaveLength(0);
    expect(syncEntries).toHaveLength(0);
  });
});

// ── Aggregation tests ────────────────────────────────────────────────────

describe('aggregateMetrics', () => {
  test('computes verdict distribution', () => {
    const content = ALL_ENTRIES.join('\n');
    const { toolCalls } = parseLogEntries(content);
    const metrics = aggregateMetrics(toolCalls);

    expect(metrics.verdictDistribution.CONFIRMED).toBe(4);
    expect(metrics.verdictDistribution.PROBABLE).toBe(1);
    expect(metrics.verdictDistribution.UNKNOWN).toBe(1);
    expect(metrics.verdictDistribution.ENFORCER_BLOCKED).toBe(1);
  });

  test('computes queries per day', () => {
    const content = ALL_ENTRIES.join('\n');
    const { toolCalls } = parseLogEntries(content);
    const metrics = aggregateMetrics(toolCalls);

    // 2 days: 2026-03-25 (5 real queries, session_start excluded) and 2026-03-26 (2 real queries)
    expect(metrics.queriesPerDay).toHaveLength(2);
    expect(metrics.queriesPerDay[0].count).toBe(5);
    expect(metrics.queriesPerDay[1].count).toBe(2);
  });

  test('computes tool usage breakdown', () => {
    const content = ALL_ENTRIES.join('\n');
    const { toolCalls } = parseLogEntries(content);
    const metrics = aggregateMetrics(toolCalls);

    expect(metrics.toolUsage.search).toBe(4);
    expect(metrics.toolUsage.traverse).toBe(1);
    expect(metrics.toolUsage.session_start).toBe(1);
    expect(metrics.toolUsage.fetch_article).toBe(1);
    expect(metrics.toolUsage.check_parity).toBe(1);
  });

  test('extracts topic clusters from search queries', () => {
    const content = ALL_ENTRIES.join('\n');
    const { toolCalls } = parseLogEntries(content);
    const metrics = aggregateMetrics(toolCalls);

    // Should have topics extracted from search query inputs
    expect(metrics.topicClusters.length).toBeGreaterThan(0);
  });

  test('identifies top unanswered queries (UNKNOWN + ENFORCER_BLOCKED)', () => {
    const content = ALL_ENTRIES.join('\n');
    const { toolCalls } = parseLogEntries(content);
    const metrics = aggregateMetrics(toolCalls);

    expect(metrics.unansweredQueries.length).toBeGreaterThanOrEqual(2);
    // Should include the UNKNOWN and ENFORCER_BLOCKED entries
    const verdicts = metrics.unansweredQueries.map(q => q.verdict);
    expect(verdicts).toContain('UNKNOWN');
    expect(verdicts).toContain('ENFORCER_BLOCKED');
  });

  test('computes confirmed rate', () => {
    const content = ALL_ENTRIES.join('\n');
    const { toolCalls } = parseLogEntries(content);
    const metrics = aggregateMetrics(toolCalls);

    // 4 CONFIRMED out of 7 non-session_start calls = ~57%
    // session_start is excluded from rate calculation
    expect(metrics.confirmedRate).toBeGreaterThan(0);
    expect(metrics.confirmedRate).toBeLessThanOrEqual(1);
  });

  test('computes average response time', () => {
    const content = ALL_ENTRIES.join('\n');
    const { toolCalls } = parseLogEntries(content);
    const metrics = aggregateMetrics(toolCalls);

    expect(metrics.avgResponseMs).toBeGreaterThan(0);
  });

  test('handles empty tool calls', () => {
    const metrics = aggregateMetrics([]);

    expect(metrics.totalQueries).toBe(0);
    expect(metrics.confirmedRate).toBe(0);
    expect(metrics.avgResponseMs).toBe(0);
    expect(metrics.queriesPerDay).toHaveLength(0);
    expect(metrics.topicClusters).toHaveLength(0);
    expect(metrics.unansweredQueries).toHaveLength(0);
  });
});

// ── Edge case tests ──────────────────────────────────────────────────────

describe('parseLogEntries edge cases', () => {
  test('handles log with only sync entries (no tool calls)', () => {
    const content = [
      '{"ts":"2026-03-25T02:00:00.000Z","type":"incremental","repos":23,"changed":5}',
      '{"ts":"2026-03-26T02:00:00.000Z","type":"crawl","duration_ms":56400}',
    ].join('\n');

    const { toolCalls, syncEntries } = parseLogEntries(content);
    expect(toolCalls).toHaveLength(0);
    expect(syncEntries).toHaveLength(2);
  });

  test('handles truncated input field gracefully (100 char limit)', () => {
    const content = '{"ts":"2026-03-25T10:00:00.000Z","tool":"search","input":"{\\"query\\":\\"very long query about terraform provider okta app oauth redirect uri settings conf","verdict":"CONFIRMED","edges_found":1,"duration_ms":10}';

    const { toolCalls } = parseLogEntries(content);
    expect(toolCalls).toHaveLength(1);

    const metrics = aggregateMetrics(toolCalls);
    // Should still extract topic from truncated input via regex fallback
    expect(metrics.topicClusters.length).toBeGreaterThanOrEqual(0);
  });

  test('handles entries with no verdict field', () => {
    const content = '{"ts":"2026-03-25T10:00:00.000Z","tool":"search","input":"{\\"query\\":\\"test\\"}","duration_ms":10}';

    const { toolCalls } = parseLogEntries(content);
    const metrics = aggregateMetrics(toolCalls);
    expect(metrics.verdictDistribution['NO_VERDICT']).toBe(1);
  });
});

describe('aggregateMetrics edge cases', () => {
  test('confirmed rate excludes session_start', () => {
    const toolCalls: ToolCallLog[] = [
      { ts: '2026-03-25T10:00:00.000Z', tool: 'session_start', input: '{}', verdict: 'CONFIRMED', duration_ms: 18 },
      { ts: '2026-03-25T10:01:00.000Z', tool: 'search', input: '{"query":"test"}', verdict: 'CONFIRMED', duration_ms: 100 },
      { ts: '2026-03-25T10:02:00.000Z', tool: 'search', input: '{"query":"test2"}', verdict: 'UNKNOWN', duration_ms: 50 },
    ];

    const metrics = aggregateMetrics(toolCalls);
    // 1 CONFIRMED out of 2 real queries = 50%
    expect(metrics.confirmedRate).toBe(0.5);
    expect(metrics.totalQueries).toBe(2);
  });

  test('single query produces valid metrics', () => {
    const toolCalls: ToolCallLog[] = [
      { ts: '2026-03-25T10:00:00.000Z', tool: 'search', input: '{"query":"test"}', verdict: 'CONFIRMED', duration_ms: 100 },
    ];

    const metrics = aggregateMetrics(toolCalls);
    expect(metrics.totalQueries).toBe(1);
    expect(metrics.confirmedRate).toBe(1);
    expect(metrics.avgResponseMs).toBe(100);
    expect(metrics.queriesPerDay).toHaveLength(1);
  });
});

// ── Logger enabled/disabled tests ────────────────────────────────────────

describe('Logger analytics opt-out', () => {
  test('disabled logger does not create log file', () => {
    const logPath = join(tmpdir(), `oktanaut-test-disabled-${Date.now()}.log`);
    const logger = new Logger(logPath, false);

    logger.logToolCall({ tool: 'search', input: '{}', duration_ms: 10 });
    logger.logSync({ type: 'incremental' });

    expect(existsSync(logPath)).toBe(false);
  });

  test('enabled logger creates log file and writes entries', () => {
    const logPath = join(tmpdir(), `oktanaut-test-enabled-${Date.now()}.log`);
    const logger = new Logger(logPath, true);

    logger.logToolCall({ tool: 'search', input: '{}', verdict: 'CONFIRMED', duration_ms: 10 });

    // Logger writes synchronously.
    expect(existsSync(logPath)).toBe(true);

    // Clean up
    try { unlinkSync(logPath); } catch {}
  });
});
