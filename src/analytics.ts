import { readFileSync, existsSync, openSync, fstatSync, readSync, closeSync } from 'fs';
import type { ToolCallLog, SyncLog } from './logger';
import { loadConfig, ANALYTICS_DEFAULT_DAYS } from './config';
import { stripControlChars } from './tool-call-metadata';
import {
  c, icon, banner, sectionHeader, sectionFooter, sectionRow, verdictColor, timeAgo,
} from './ui';

// ============================================================================
// Types
// ============================================================================

export interface ParsedLog {
  toolCalls: ToolCallLog[];
  syncEntries: SyncLog[];
}

export interface TopicCluster {
  topic: string;
  count: number;
}

export interface UnansweredQuery {
  ts: string;
  tool: string;
  input: string;
  verdict: string;
}

export interface DayCount {
  date: string;  // YYYY-MM-DD
  count: number;
}

export interface AnalyticsMetrics {
  totalQueries: number;
  confirmedRate: number;        // 0-1
  avgResponseMs: number;
  verdictDistribution: Record<string, number>;
  queriesPerDay: DayCount[];
  toolUsage: Record<string, number>;
  topicClusters: TopicCluster[];
  unansweredQueries: UnansweredQuery[];
}

// ============================================================================
// Tail reader — avoids loading multi-MB logs into memory on every invocation
// ============================================================================

/**
 * Read up to maxBytes from the end of a file.
 * If the file is smaller than maxBytes, the whole file is returned.
 * Uses a single open+fstat+read+close — no streaming, no temp files.
 */
export function readLogTail(filePath: string, maxBytes: number): string {
  const fd = openSync(filePath, 'r');
  try {
    const size = fstatSync(fd).size;
    const start = Math.max(0, size - maxBytes);
    const len = size - start;
    const buf = Buffer.allocUnsafe(len);
    readSync(fd, buf, 0, len, start);
    return buf.toString('utf-8');
  } finally {
    closeSync(fd);
  }
}

// ============================================================================
// Parser — NDJSON log → typed arrays
// ============================================================================

export function parseLogEntries(content: string, since?: Date): ParsedLog {
  const toolCalls: ToolCallLog[] = [];
  const syncEntries: SyncLog[] = [];

  if (!content.trim()) return { toolCalls, syncEntries };

  const lines = content.trim().split('\n');

  for (const line of lines) {
    if (!line.trim()) continue;
    try {
      const entry = JSON.parse(line);
      if (since && new Date(entry.ts) < since) continue;

      if (entry.tool) {
        toolCalls.push(entry as ToolCallLog);
      } else if (entry.type) {
        syncEntries.push(entry as SyncLog);
      }
    } catch (err: unknown) {
      // Skip invalid JSON lines (best-effort)
    }
  }

  return { toolCalls, syncEntries };
}

// ============================================================================
// Aggregator — tool calls → exec metrics
// ============================================================================

export function aggregateMetrics(toolCalls: ToolCallLog[]): AnalyticsMetrics {
  if (toolCalls.length === 0) {
    return {
      totalQueries: 0,
      confirmedRate: 0,
      avgResponseMs: 0,
      verdictDistribution: {},
      queriesPerDay: [],
      toolUsage: {},
      topicClusters: [],
      unansweredQueries: [],
    };
  }

  // Filter out session_start for rate calculations (it's housekeeping, not a real query)
  const realQueries = toolCalls.filter(tc => tc.tool !== 'session_start');
  const totalQueries = realQueries.length;

  // ── Verdict distribution ──
  const verdictDistribution: Record<string, number> = {};
  for (const tc of realQueries) {
    const v = tc.verdict ?? 'NO_VERDICT';
    verdictDistribution[v] = (verdictDistribution[v] ?? 0) + 1;
  }

  // ── Confirmed rate ──
  const confirmedCount = verdictDistribution['CONFIRMED'] ?? 0;
  const confirmedRate = totalQueries > 0 ? confirmedCount / totalQueries : 0;

  // ── Average response time ──
  const totalMs = realQueries.reduce((sum, tc) => sum + tc.duration_ms, 0);
  const avgResponseMs = totalQueries > 0 ? Math.round(totalMs / totalQueries) : 0;

  // ── Queries per day (excludes session_start to match totalQueries) ──
  const dayMap = new Map<string, number>();
  for (const tc of realQueries) {
    const day = tc.ts.slice(0, 10); // YYYY-MM-DD
    dayMap.set(day, (dayMap.get(day) ?? 0) + 1);
  }
  const queriesPerDay = Array.from(dayMap.entries())
    .map(([date, count]) => ({ date, count }))
    .sort((a, b) => a.date.localeCompare(b.date));

  // ── Tool usage breakdown ──
  const toolUsage: Record<string, number> = {};
  for (const tc of toolCalls) {
    toolUsage[tc.tool] = (toolUsage[tc.tool] ?? 0) + 1;
  }

  // ── Topic clusters (from search query inputs) ──
  const topicMap = new Map<string, number>();
  for (const tc of realQueries) {
    if (tc.tool !== 'search') continue;
    try {
      const args = JSON.parse(tc.input);
      // Strip control chars: JSON.parse decodes \u001b back to the ESC byte, which
      // would replay ANSI sequences to the terminal if printed.
      // eslint-disable-next-line no-control-regex
      const query = typeof args.query === 'string' ? args.query.replace(/[\x00-\x1F\x7F-\x9F]/g, '') : null;
      if (!query) continue;
      const words = query.toLowerCase().split(/\s+/).filter((w: string) => w.length > 2).slice(0, 3);
      const topic = words.join(' ');
      if (topic) topicMap.set(topic, (topicMap.get(topic) ?? 0) + 1);
    } catch (err: unknown) {
      // Truncated input — extract query with regex fallback
      const match = tc.input.match(/"query"\s*:\s*"([^"]+)/);
      if (match) {
        const words = match[1].toLowerCase().split(/\s+/).filter((w: string) => w.length > 2).slice(0, 3);
        const topic = words.join(' ');
        if (topic) topicMap.set(topic, (topicMap.get(topic) ?? 0) + 1);
      }
    }
  }
  const topicClusters = Array.from(topicMap.entries())
    .map(([topic, count]) => ({ topic, count }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 10);

  // ── Unanswered queries (UNKNOWN, ENFORCER_BLOCKED, NO_VERDICT) ──
  const unansweredQueries = realQueries
    .filter(tc => tc.verdict === 'UNKNOWN' || tc.verdict === 'ENFORCER_BLOCKED' || !tc.verdict)
    .map(tc => ({
      ts: tc.ts,
      tool: tc.tool,
      input: tc.input,
      verdict: tc.verdict ?? 'NO_VERDICT',
    }))
    .slice(-10); // Last 10

  return {
    totalQueries,
    confirmedRate,
    avgResponseMs,
    verdictDistribution,
    queriesPerDay,
    toolUsage,
    topicClusters,
    unansweredQueries,
  };
}

// ============================================================================
// Renderer — metrics → ANSI terminal output
// ============================================================================

function renderMetrics(metrics: AnalyticsMetrics, days: number): void {
  console.log(banner('Oktanaut Analytics', `Last ${days} days`));
  console.log();

  // ── Summary ──
  console.log(sectionHeader('Summary'));
  console.log(sectionRow(`Total queries:    ${c.bold}${metrics.totalQueries}${c.reset}`));
  console.log(sectionRow(`CONFIRMED rate:   ${c.bold}${(metrics.confirmedRate * 100).toFixed(1)}%${c.reset}`));
  console.log(sectionRow(`Avg response:     ${c.bold}${metrics.avgResponseMs}ms${c.reset}`));
  console.log(sectionFooter());
  console.log();

  // ── Verdict Distribution ──
  if (Object.keys(metrics.verdictDistribution).length > 0) {
    console.log(sectionHeader('Verdict Distribution'));
    const sortedVerdicts = Object.entries(metrics.verdictDistribution)
      .sort((a, b) => b[1] - a[1]);
    for (const [verdict, count] of sortedVerdicts) {
      const pct = metrics.totalQueries > 0 ? ((count / metrics.totalQueries) * 100).toFixed(1) : '0';
      const bar = '#'.repeat(Math.round((count / metrics.totalQueries) * 20));
      console.log(sectionRow(
        `${verdictColor(verdict)}${verdict.padEnd(18)}${c.reset}${String(count).padStart(4)}  ${c.dim}${pct.padStart(5)}%  ${bar}${c.reset}`
      ));
    }
    console.log(sectionFooter());
    console.log();
  }

  // ── Queries Per Day ──
  if (metrics.queriesPerDay.length > 0) {
    console.log(sectionHeader('Queries Per Day'));
    for (const { date, count } of metrics.queriesPerDay) {
      const bar = '#'.repeat(Math.min(count, 30));
      console.log(sectionRow(`${date}  ${String(count).padStart(4)}  ${c.dim}${bar}${c.reset}`));
    }
    console.log(sectionFooter());
    console.log();
  }

  // ── Tool Usage ──
  if (Object.keys(metrics.toolUsage).length > 0) {
    console.log(sectionHeader('Tool Usage'));
    const sortedTools = Object.entries(metrics.toolUsage)
      .sort((a, b) => b[1] - a[1]);
    for (const [tool, count] of sortedTools) {
      console.log(sectionRow(`${tool.padEnd(22)}${String(count).padStart(4)}`));
    }
    console.log(sectionFooter());
    console.log();
  }

  // ── Topic Clusters ──
  if (metrics.topicClusters.length > 0) {
    console.log(sectionHeader('Top Topics (search queries)'));
    for (const { topic, count } of metrics.topicClusters) {
      console.log(sectionRow(`${topic.padEnd(30)}${String(count).padStart(4)}`));
    }
    console.log(sectionFooter());
    console.log();
  }

  // ── Unanswered Queries ──
  if (metrics.unansweredQueries.length > 0) {
    console.log(sectionHeader('Unanswered Queries'));
    for (const q of metrics.unansweredQueries) {
      const queryMatch = q.input.match(/"query"\s*:\s*"([^"]+)/);
      // Strip control chars: q.input after JSON.parse may contain real ESC bytes
      const display = stripControlChars(queryMatch ? queryMatch[1] : q.input.slice(0, 60));
      console.log(sectionRow(
        `${verdictColor(q.verdict)}${q.verdict.padEnd(18)}${c.reset}${c.dim}${timeAgo(q.ts).padEnd(8)}${c.reset} ${display}`
      ));
    }
    console.log(sectionFooter());
    console.log();
  }

  // ── Exec one-liner ──
  console.log(
    `${c.dim}Exec summary: ${metrics.totalQueries} queries, ` +
    `${(metrics.confirmedRate * 100).toFixed(0)}% confirmed, ` +
    `${metrics.avgResponseMs}ms avg, ` +
    `${metrics.unansweredQueries.length} unanswered${c.reset}`
  );
}

// ============================================================================
// CLI entry point
// ============================================================================

export async function runAnalytics(opts: { days?: number; json?: boolean }): Promise<void> {
  const config = loadConfig();
  const days = opts.days ?? ANALYTICS_DEFAULT_DAYS;

  if (!existsSync(config.logPath)) {
    console.log(`${icon.warn} No log file found at ${config.logPath}`);
    console.log('  Run some queries through Oktanaut first, then check back.');
    return;
  }

  // 2 MB tail — covers several days of typical query volume without loading
  // the entire log into memory on every invocation.
  const content = readLogTail(config.logPath, 2 * 1024 * 1024);
  const since = new Date(Date.now() - days * 86_400_000);
  const { toolCalls } = parseLogEntries(content, since);
  const metrics = aggregateMetrics(toolCalls);

  if (opts.json) {
    console.log(JSON.stringify(metrics, null, 2));
    return;
  }

  renderMetrics(metrics, days);
}
