import { DB } from './db';
import { loadConfig, errorMessage, INDEX_FRESHNESS_THRESHOLD_MS } from './config';
import { META } from './meta';
import { log } from './log';
import { statSync, existsSync } from 'fs';
import { homedir } from 'os';
import chalk from 'chalk';
import { banner, sectionHeader, sectionFooter, sectionRow, summaryBox, timeAgo } from './ui';
import { stripControlChars } from './tool-call-metadata';
import { readLogTail } from './analytics';
import { deriveOpenApiFamilies } from './openapi-families';

// ============================================================================
// Coverage formatting
// ============================================================================

function formatSdkCoverage(coverage: ReturnType<DB['getCoverageSummary']>): string {
  if (coverage.sdkFamilies.length === 0 || coverage.canonicalSdkMethodCount === 0) {
    return chalk.dim('(none)');
  }

  return `${coverage.sdkFamilies.length} families · ${coverage.canonicalSdkMethodCount.toLocaleString()} methods`;
}

function formatOpenApiCoverage(
  coverage: ReturnType<DB['getCoverageSummary']>,
  configuredSpecFamilyCount?: number
): string {
  const parts: string[] = [];
  const indexedSpecFamilyCount =
    coverage.indexedSpecFamilyCount > 0
      ? coverage.indexedSpecFamilyCount
      : (coverage.endpointCoverage.total > 0 ? configuredSpecFamilyCount ?? 0 : 0);

  if (indexedSpecFamilyCount > 0) {
    parts.push(`${indexedSpecFamilyCount} spec ${indexedSpecFamilyCount === 1 ? 'family' : 'families'}`);
  }
  if (coverage.endpointCoverage.total > 0) {
    parts.push(`${coverage.endpointCoverage.total.toLocaleString()} endpoints`);
    parts.push(`${coverage.endpointCoverage.pct}% chunked`);
  }

  return parts.length > 0 ? parts.join(' · ') : chalk.dim('(none)');
}

function formatGapCoverage(coverage: ReturnType<DB['getCoverageSummary']>): string {
  const parts: string[] = [];
  if (coverage.parityGapCount > 0) {
    parts.push(`${coverage.parityGapCount.toLocaleString()} parity`);
  }
  if (coverage.manifestGapCount > 0) {
    parts.push(`${coverage.manifestGapCount} manifest`);
  }

  return parts.length > 0 ? parts.join(' · ') : chalk.dim('(none)');
}

function metricColor(pct: number): (text: string) => string {
  if (pct >= 85) return chalk.green;
  if (pct >= 60) return chalk.cyan;
  if (pct >= 35) return chalk.yellow;
  return chalk.red;
}

function asciiBar(pct: number, width = 18): string {
  const clamped = Math.max(0, Math.min(100, pct));
  const filled = Math.round((clamped / 100) * width);
  return `[${'#'.repeat(filled)}${'-'.repeat(width - filled)}]`;
}

function formatGaugeRow(
  label: string,
  pct: number,
  current: number,
  total: number,
  note?: string
): string {
  const color = metricColor(pct);
  const pctLabel = `${pct.toString().padStart(3)}%`;
  const ratio = `${current.toLocaleString()}/${total.toLocaleString()}`;
  const suffix = note ? `${chalk.dim(' · ')}${chalk.dim(note)}` : '';
  return `${chalk.cyan(label.padEnd(12))} ${color(asciiBar(pct))} ${color(pctLabel)} ${chalk.dim(ratio)}${suffix}`;
}

function formatTierBarRow(
  tier: string,
  count: number,
  maxCount: number,
  intervalLabel: string,
  ago: string
): string {
  const tierColorMap: Record<string, (text: string) => string> = {
    active: chalk.green,
    moderate: chalk.cyan,
    low: chalk.yellow,
    frozen: chalk.dim,
  };
  const colorFn = tierColorMap[tier] ?? ((t: string) => t);
  const relativePct = maxCount > 0 ? Math.round((count / maxCount) * 100) : 0;
  return `${colorFn(tier.padEnd(10))} ${chalk.dim(asciiBar(relativePct, 14))} ${chalk.bold(String(count).padStart(2))} ${chalk.dim(intervalLabel.padEnd(6))}${chalk.dim(' · ')}${ago}`;
}

function formatFamilyPreview(families: string[]): string {
  if (families.length === 0) return chalk.dim('(none)');
  const preview = families.slice(0, 3);
  const suffix = families.length > 3 ? [`+${families.length - 3} more`] : [];
  return `[${[...preview, ...suffix].join(' | ')}]`;
}

// ============================================================================
// Get recent queries from log file
// ============================================================================

interface ToolCallLog {
  ts: string;
  tool: string;
  input: string;
  edges_found?: number;
  verdict?: string;
  duration_ms: number;
}

function getRecentQueries(logPath: string): ToolCallLog[] {
  if (!existsSync(logPath)) {
    return [];
  }

  try {
    // 16 KB tail covers the last ~40 NDJSON entries; avoids reading multi-MB logs
    const content = readLogTail(logPath, 16 * 1024);
    const lines = content.trim().split('\n').slice(-20);

    const toolCalls: ToolCallLog[] = [];
    let skipped = 0;
    for (const line of lines) {
      try {
        const parsed = JSON.parse(line) as ToolCallLog;
        if (parsed.tool) {
          toolCalls.push(parsed);
        }
      } catch (err: unknown) {
        // Skip invalid JSON lines (best-effort parsing)
        skipped++;
        if (process.env.DEBUG) log.info('Log line parse error', errorMessage(err));
      }
    }

    if (skipped > 0) log.warn(`getRecentQueries: skipped ${skipped} rows with corrupt metadata`);

    return toolCalls.slice(-5);
  } catch {
    return [];
  }
}

// ============================================================================
// Format query line
// ============================================================================

function formatQueryLine(query: ToolCallLog): string {
  // Strip control chars: JSON.parse of the NDJSON log restores \u001b to real ESC bytes
  const safeInput = stripControlChars(query.input);
  const input = safeInput.length > 30 ? safeInput.substring(0, 27) + '...' : safeInput;
  const paddedInput = input.padEnd(30);

  const verdictMap: Record<string, (t: string) => string> = {
    'CONFIRMED': chalk.green,
    'GROUNDED': chalk.green,
    'UNKNOWN': chalk.yellow,
    'UNGROUNDED': chalk.yellow,
    'ERROR': chalk.red,
  };

  let details = '';
  if (query.edges_found !== undefined && query.verdict) {
    const vc = verdictMap[query.verdict] ?? ((t: string) => t);
    details = ` ${chalk.dim('·')} ${query.edges_found} edges ${chalk.dim('·')} ${vc(query.verdict)}`;
  } else if (query.verdict) {
    const vc = verdictMap[query.verdict] ?? ((t: string) => t);
    details = ` ${chalk.dim('·')} ${vc(query.verdict)} detected`;
  }

  return `  ${paddedInput}${details} ${chalk.dim('·')} ${chalk.dim(`${query.duration_ms}ms`)}`;
}

// ============================================================================
// Get crawl candidates
// ============================================================================

interface CrawlCandidate {
  url: string;
  times_requested: number;
}

function getCrawlCandidates(db: DB): CrawlCandidate[] {
  return db.queryAll<CrawlCandidate>(
    `SELECT url, times_requested FROM crawl_candidates WHERE promoted = 0 AND times_requested >= 3 ORDER BY times_requested DESC LIMIT 5`
  );
}

// ============================================================================
// Format cost row
// ============================================================================

function formatCostRow(label: string, inputTok: number, outputTok: number, costUsd: number): string {
  const totalTok = (inputTok + outputTok).toLocaleString().padStart(10);
  const cost = `${chalk.yellow(`$${costUsd.toFixed(3)}`)}`;
  return `  ${chalk.cyan(label.padEnd(20))} ${totalTok} tok   ${cost}`;
}

// ============================================================================
// Main status command
// ============================================================================

export async function runStatus(): Promise<void> {
  const config = loadConfig();
  const db = new DB(config.dbPath);

  try {
    // Get basic stats
    const stats = db.getStats();
    const lastSync = db.getLastSync();
    const staleEdgesCount = db.getStaleEdgesCount();
    const unknownQueries = db.getTopUnknownQueries(5);
    const coverage = db.getCoverageSummary();
    const coverageScores = db.getCoverageScores();
    const configuredOpenApiFamilyCount = deriveOpenApiFamilies(config.openApiSpecs).length;
    const openApiFamilies =
      coverage.indexedSpecFamilies.length > 0
        ? coverage.indexedSpecFamilies
        : (coverage.endpointCoverage.total > 0 ? deriveOpenApiFamilies(config.openApiSpecs) : []);
    const indexedSpecFamilyCount =
      coverage.indexedSpecFamilyCount > 0
        ? coverage.indexedSpecFamilyCount
        : (coverage.endpointCoverage.total > 0 ? configuredOpenApiFamilyCount : 0);

    // Get DB file size
    const dbStat = statSync(config.dbPath);
    const sizeMB = (dbStat.size / 1024 / 1024).toFixed(0) + 'MB';

    // Format node and edge counts with commas
    const nodeCount = stats.nodes.toLocaleString();
    const edgeCount = stats.edges.toLocaleString();

    // Verdict summary — single line telling operator whether action is needed
    const issues: string[] = [];

    if (!lastSync) {
      issues.push('index not built — run: oktanaut index');
    } else {
      const syncAge = (Date.now() - new Date(lastSync.ran_at).getTime()) / 3600000;
      if (syncAge > INDEX_FRESHNESS_THRESHOLD_MS / 3600000) issues.push('sync is stale (>24h)');
    }
    if (staleEdgesCount > 0) issues.push(`${staleEdgesCount} stale edges`);
    if (unknownQueries.length > 0) issues.push(`${unknownQueries.length} unanswered quer${unknownQueries.length === 1 ? 'y' : 'ies'}`);

    // Header
    console.log(banner('Oktanaut', 'v0.1.0'));
    console.log(summaryBox('At a Glance', [
      ['Status', issues.length === 0 ? chalk.green('Fresh') : chalk.yellow('Attention needed')],
      ['Sync', lastSync ? `${timeAgo(lastSync.ran_at)} ${chalk.dim(`(${lastSync.type})`)}` : chalk.dim('never')],
      ['Graph', `${nodeCount} nodes ${chalk.dim('·')} ${edgeCount} edges`],
      ['Coverage', `${coverage.sdkFamilies.length} SDK families ${chalk.dim('·')} ${coverage.endpointCoverage.total.toLocaleString()} endpoints`],
      ['Debt', `${(coverage.parityGapCount + coverage.manifestGapCount).toLocaleString()} open items`],
    ]));
    console.log(`  ${chalk.cyan('DB:')} ${config.dbPath} ${chalk.dim(`(${sizeMB})`)}`);
    console.log(`  ${chalk.cyan('Crawl:')} ${stats.lastCrawl ? timeAgo(stats.lastCrawl) : chalk.dim('never')}`);

    const summarizerStatus = db.getMeta(META.LAST_SUMMARIZER_STATUS);
    if (summarizerStatus) {
      console.log(`  ${chalk.cyan('AI:')} ${summarizerStatus}`);
    }

    // Stale warning
    if (lastSync) {
      const lastSyncTime = new Date(lastSync.ran_at).getTime();
      const now = Date.now();
      const hoursSinceSync = (now - lastSyncTime) / 3600000;
      if (hoursSinceSync > INDEX_FRESHNESS_THRESHOLD_MS / 3600000) {
        log.warn('Stale: sync recommended (>24h)');
      }
    }

    if (issues.length === 0) {
      console.log(`\n${chalk.bold(chalk.green('✅ Index is fresh'))}`);
    } else {
      log.warn(`${issues.length} thing${issues.length > 1 ? 's' : ''} need attention`);
      for (const issue of issues) {
        console.log(`   ${chalk.dim('·')} ${issue}`);
      }
    }

    // Repo tiers section
    try {
      const tierSummary = db.getTierSummary();
      if (tierSummary.length > 0) {
        const intervalLabel: Record<string, string> = { active: 'daily', moderate: '3-day', low: 'weekly', frozen: 'never' };
        const maxCount = tierSummary.reduce((max, row) => Math.max(max, row.count), 0);
        console.log(`\n${sectionHeader('Repo Rhythm')}`);
        for (const row of tierSummary) {
          const label = intervalLabel[row.tier] ?? row.tier;
          const ago = row.last_synced ? timeAgo(row.last_synced) : 'never';
          console.log(sectionRow(formatTierBarRow(row.tier, row.count, maxCount, label, ago)));
        }
        console.log(sectionFooter());
      }
    } catch {
      // repo_tiers table may not exist in old installations
    }

    // Coverage section
    console.log(`\n${sectionHeader('Coverage Map')}`);
    console.log(sectionRow(`${chalk.cyan('SDKs:')}      ${formatSdkCoverage(coverage)}`));
    console.log(sectionRow(`${chalk.cyan('OpenAPI:')}   ${formatOpenApiCoverage(coverage, configuredOpenApiFamilyCount)}`));
    console.log(sectionRow(`${chalk.cyan('Gaps:')}      ${formatGapCoverage(coverage)}`));
    console.log(sectionRow(''));
    console.log(sectionRow(formatGaugeRow('Repos', coverageScores.repos.pct, coverageScores.repos.indexed, coverageScores.repos.total, 'indexed')));
    console.log(sectionRow(formatGaugeRow('OpenAPI', coverageScores.endpoints.pct, coverageScores.endpoints.withChunks, coverageScores.endpoints.total, 'chunked')));
    console.log(sectionRow(formatGaugeRow('SDK links', coverageScores.sdkMethods.pct, coverageScores.sdkMethods.withEdges, coverageScores.sdkMethods.total, 'IMPLEMENTED_BY')));
    console.log(sectionRow(formatGaugeRow('Docs', coverageScores.docs.pct, coverageScores.docs.linked, coverageScores.docs.total, 'linked')));
    console.log(sectionRow(formatGaugeRow('Freshness', coverageScores.freshness.pct, coverageScores.freshness.fresh, coverageScores.freshness.total, 'on schedule')));
    if (indexedSpecFamilyCount > 0) {
      console.log(sectionRow(`${chalk.cyan('OpenAPI set')} ${formatFamilyPreview(openApiFamilies)} ${chalk.dim(`${indexedSpecFamilyCount} indexed`)}`));
    }
    console.log(sectionFooter());

    // Recent queries section
    console.log(`\n${sectionHeader('Recent Questions')}`);
    const recentQueries = getRecentQueries(config.logPath);

    if (recentQueries.length === 0) {
      console.log(sectionRow(`${chalk.dim('(none)')}`));
    } else {
      for (const query of recentQueries) {
        console.log(sectionRow(formatQueryLine(query).trim()));
      }
    }
    console.log(sectionFooter());

    // Backlog / operator debt
    console.log(`\n${sectionHeader('Backlog')}`);
    const gapSummary = formatGapCoverage(coverage);
    const gapDetail = gapSummary === chalk.dim('(none)') ? '' : ` ${chalk.dim(`(${gapSummary})`)}`;
    console.log(sectionRow(`${chalk.cyan('Open debt:')} ${(coverage.parityGapCount + coverage.manifestGapCount).toLocaleString()} items${gapDetail}`));
    console.log(sectionRow(''));

    // Unresolved gaps
    console.log(sectionRow(`${chalk.cyan('Unanswered questions')} ${chalk.dim('(queries with no grounded source)')}`));
    if (unknownQueries.length === 0) {
      console.log(sectionRow(`  ${chalk.dim('(none)')}`));
    } else {
      for (const item of unknownQueries) {
        const safeQuery = stripControlChars(item.query);
        const query = safeQuery.length > 25 ? safeQuery.substring(0, 22) + '...' : safeQuery;
        console.log(sectionRow(`  ${chalk.yellow(`"${query}"`)}      asked ${chalk.bold(`${item.count}x`)}`));
      }
    }

    // Stale edges count
    console.log(sectionRow(`${chalk.cyan('Stale edges:')} ${staleEdgesCount > 0 ? chalk.yellow(`${staleEdgesCount}`) : chalk.dim(`${staleEdgesCount}`)}`));

    // Crawl candidates
    const candidates = getCrawlCandidates(db);
    if (candidates.length > 0) {
      console.log(sectionRow(''));
      console.log(sectionRow(`${chalk.cyan('Crawl candidates ready to promote:')}`));
      for (const cand of candidates) {
        console.log(sectionRow(`  ${cand.url} — ${chalk.bold(`${cand.times_requested}`)} requests`));
      }
      console.log(sectionRow(`  ${chalk.dim('→ Run: oktanaut crawl --promote')}`));
    }
    console.log(sectionFooter());

    // Health log section
    try {
      const healthRows = db.getHealthLog(5);
      if (healthRows.length > 0) {
        console.log(`\n${sectionHeader('System Activity')}`);
        for (const row of healthRows) {
          const source = row.source.padEnd(20);
          const statusColor = row.status === 'ok' ? chalk.green : row.status === 'error' ? chalk.red : chalk.yellow;
          const status = `${statusColor(row.status.padEnd(8))}`;
          const dur = row.duration_ms != null ? `${(row.duration_ms / 1000).toFixed(1)}s` : '?s';
          const ago = timeAgo(row.ran_at);
          const changes = (row.nodes_added > 0 || row.edges_added > 0)
            ? `${row.nodes_added} nodes / ${row.edges_added} edges`
            : chalk.dim('0 changes');
          console.log(sectionRow(`${source} ${status} ${changes.padEnd(24)} ${chalk.dim(dur.padEnd(8))} ${ago}`));
        }
        console.log(sectionFooter());
      }

      // Last refresh error
      const lastError = db.getMeta(META.LAST_REFRESH_ERROR);
      if (lastError) {
        try {
          const e = JSON.parse(lastError) as { source: string; message: string; at: string };
          log.error(`Last error: [${e.source}] — ${e.message}`, timeAgo(e.at));
        } catch {
          // Ignore malformed error entry
        }
      }
    } catch {
      // health_log table may not exist in old installations
    }

    // LLM cost summary
    try {
      const costRows = db.getLLMCostSummary(7);
      if (costRows.length > 0) {
        console.log(`\n${sectionHeader('Model Spend (7d)')}`);
        let totalCost = 0;
        let totalInputTok = 0;
        let totalOutputTok = 0;
        for (const row of costRows) {
          console.log(sectionRow(formatCostRow(row.task + ':', row.input_tok, row.output_tok, row.cost_usd).trim()));
          totalCost += row.cost_usd;
          totalInputTok += row.input_tok;
          totalOutputTok += row.output_tok;
        }
        console.log(sectionRow(`${chalk.dim('────────────────────────────────────────')}`));
        console.log(sectionRow(formatCostRow('Total:', totalInputTok, totalOutputTok, totalCost).trim()));
        console.log(sectionFooter());
      }
    } catch {
      // Table may not exist in test databases or old installations
    }
  } finally {
    db.close();
  }
}

// ============================================================================
// CLI Entry Point
// ============================================================================

if (import.meta.main) {
  runStatus().catch((err) => {
    log.error('Status failed', errorMessage(err));
    process.exit(1);
  });
}
