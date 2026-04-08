#!/usr/bin/env bun
// Oktanaut CLI — routes commands to the right module

import { Command } from 'commander';
import { readFileSync } from 'fs';
import { join, dirname } from 'path';
import { confirm } from '@inquirer/prompts';
import { REPO_TIERS, errorMessage } from './config';
import { log } from './log';

const pkg = JSON.parse(readFileSync(join(dirname(import.meta.dir), 'package.json'), 'utf-8'));

const program = new Command();

program
  .name('oktanaut')
  .description('Oktanaut — Anti-hallucination layer for Okta development')
  .version(pkg.version, '-V, --version', 'Show version');

program
  .command('index')
  .description('Build structural index')
  .option('--semantic', 'Full index with AI summaries')
  .option('--semantic-only', 'Re-run AI summaries only, skip structural')
  .option('--reset', 'Drop all data and rebuild from scratch')
  .option('--repo <name>', 'Re-index one repo')
  .option('-y, --yes', 'Skip confirmation prompts (for non-interactive/CI use)')
  .action(async (opts) => {
    const { runIndex } = await import('./indexer');

    if (opts.reset && !opts.yes) {
      if (!process.stdin.isTTY) { log.warn('Non-interactive: use --yes to skip prompts'); return; }
      const ok = await confirm({ message: 'This will DROP all graph data and rebuild from scratch. Proceed?', default: false });
      if (!ok) { log.info('Cancelled'); return; }
    } else if (opts.semantic && !opts.yes) {
      if (!process.stdin.isTTY) { log.warn('Non-interactive: use --yes to skip prompts'); return; }
      const ok = await confirm({ message: 'This will run a full semantic index with LLM-backed stages. Proceed?', default: false });
      if (!ok) { log.info('Cancelled'); return; }
    } else if (opts.semanticOnly && !opts.yes) {
      if (!process.stdin.isTTY) { log.warn('Non-interactive: use --yes to skip prompts'); return; }
      const ok = await confirm({ message: 'This will run the semantic summarizer on new files. Proceed?', default: false });
      if (!ok) { log.info('Cancelled'); return; }
    }

    await runIndex({ repo: opts.repo, semantic: opts.semantic || opts.semanticOnly, semanticOnly: opts.semanticOnly, reset: opts.reset });
  });

program
  .command('sync')
  .description('Incremental update (tier-filtered repos only)')
  .option('--all', 'Sync all repos regardless of tier')
  .action(async (opts) => {
    const { runSync } = await import('./sync');
    await runSync({ syncAll: opts.all });
  });

program
  .command('tiers')
  .description('Show repo tier summary')
  .option('-v, --verbose', 'Show all repos grouped by tier')
  .argument('[subcommand]', 'Subcommand: "set"')
  .argument('[repo]', 'Repo name (for set)')
  .argument('[tier]', 'Tier value (for set): active, moderate, low, frozen')
  .action(async (subcommand, repo, tier, opts) => {
    const { loadConfig } = await import('./config');
    const { DB } = await import('./db');
    const config = loadConfig();
    const db = new DB(config.dbPath);
    db.migrate();

    try {
      if (subcommand === 'set' && repo && tier) {
        if (!REPO_TIERS.includes(tier as typeof REPO_TIERS[number])) {
          log.error(`Invalid tier: ${tier}. Must be one of: ${REPO_TIERS.join(', ')}`);
          db.close();
          process.exit(1);
        }
        const allTiers = db.getAllTiers();
        const knownRepos = allTiers.map(t => String(t.repoName));
        if (!knownRepos.includes(repo)) {
          log.error(`Unknown repo: ${repo}`);
          log.info("Use 'oktanaut tiers -v' to see all known repos");
          db.close();
          process.exit(1);
        }
        db.setTier(repo, tier as typeof REPO_TIERS[number]);
        console.log(`Set ${repo} → ${tier}`);
      } else {
        const summary = db.getTierSummary();
        const intervalLabel: Record<string, string> = { active: 'daily', moderate: '3-day', low: 'weekly', frozen: 'never' };
        console.log('Repo Tiers:');
        for (const row of summary) {
          const label = intervalLabel[row.tier] ?? row.tier;
          const repos = row.count.toString().padStart(2);
          const ago = row.last_synced ? (() => {
            const diff = Date.now() - new Date(row.last_synced).getTime();
            const h = Math.floor(diff / 3600000);
            return h < 24 ? `${h}h ago` : `${Math.floor(h / 24)}d ago`;
          })() : 'never';
          console.log(`  ${row.tier.padEnd(10)} (${label.padEnd(6)})  ${repos} repos — last synced ${ago}`);
        }

        if (opts.verbose) {
          const all = db.getAllTiers();
          for (const tierName of REPO_TIERS) {
            const repos = all.filter(t => String(t.tier) === tierName);
            if (repos.length > 0) {
              console.log(`\n  ${tierName}:`);
              for (const r of repos) {
                const lastSynced = String(r.lastSynced ?? '');
                const synced = lastSynced ? `synced ${lastSynced.slice(0, 10)}` : 'never synced';
                console.log(`    ${String(r.repoName).padEnd(40)} ${synced}`);
              }
            }
          }
        }
      }
    } finally {
      db.close();
    }
  });

program
  .command('crawl')
  .description('Refresh web content (help.okta.com, support.okta.com)')
  .option('--promote', 'Also promote pending crawl candidates')
  .action(async (opts) => {
    const { runCrawl } = await import('./crawler');
    await runCrawl({ promote: opts.promote });
  });

program
  .command('status')
  .description('Health check + Kaizen report')
  .action(async () => {
    const { runStatus } = await import('./status');
    await runStatus();
  });

program
  .command('analytics')
  .description('Exec-visible usage metrics from query logs')
  .option('--days <n>', 'Number of days to analyze', '7')
  .option('--json', 'Output raw JSON (for piping/dashboards)')
  .action(async (opts) => {
    const { runAnalytics } = await import('./analytics');
    const days = parseInt(opts.days, 10);
    await runAnalytics({ days: isNaN(days) ? undefined : days, json: opts.json });
  });

program
  .command('coverage')
  .description('Run discovery pipeline and show coverage report')
  .option('--skip-tree', 'Skip repo tree walking (faster, less detail)')
  .option('--skip-sitemap', 'Skip sitemap crawl')
  .option('--json', 'Output raw JSON')
  .action(async (opts) => {
    const { loadConfig } = await import('./config');
    const { DB } = await import('./db');
    const { runDiscovery } = await import('./discovery');
    const config = loadConfig();
    const db = new DB(config.dbPath);
    db.migrate();

    try {
      const result = await runDiscovery(db, {
        skipTreeWalk: opts.skipTree,
        skipSitemap: opts.skipSitemap,
      });

      const scores = db.getCoverageScores();

      if (opts.json) {
        console.log(JSON.stringify({ discovery: result, coverage: scores }, null, 2));
      } else {
        console.log('\n  Coverage Report');
        console.log('  ' + '═'.repeat(50));
        console.log(`  Repos:        ${scores.repos.indexed}/${scores.repos.total} indexed (${scores.repos.pct}%)`);
        console.log(`  Endpoints:    ${scores.endpoints.withChunks}/${scores.endpoints.total} with chunks (${scores.endpoints.pct}%)`);
        console.log(`  SDK Methods:  ${scores.sdkMethods.withEdges}/${scores.sdkMethods.total} with edges (${scores.sdkMethods.pct}%)`);
        console.log(`  Docs:         ${scores.docs.linked}/${scores.docs.total} linked (${scores.docs.pct}%)`);
        console.log(`  Freshness:    ${scores.freshness.fresh}/${scores.freshness.total} fresh (${scores.freshness.pct}%)`);

        if (scores.gaps.length > 0) {
          console.log('\n  Gaps:');
          for (const gap of scores.gaps.slice(0, 20)) {
            console.log(`    [${gap.severity}] ${gap.gapType}: ${gap.entityName}`);
          }
          if (scores.gaps.length > 20) console.log(`    ... and ${scores.gaps.length - 20} more`);
        }
        console.log();
      }

      if (result.errors.length > 0) {
        for (const err of result.errors) log.warn(err);
      }
    } finally {
      db.close();
    }
  });

program
  .command('setup')
  .description('Interactive setup wizard')
  .option('--host <profile>', 'Host profile to install (claude, codex, generic, all)', 'claude')
  .option('-y, --yes', 'Skip confirmation prompts (auto-yes to indexing and scheduled sync)')
  .option('--minimal', 'Skip repo cloning and indexing (MCP server starts with empty graph)')
  .action(async (opts) => {
    const { runSetup } = await import('./setup');
    await runSetup({ host: opts.host, minimal: opts.minimal });
  });

program
  .command('cleanup')
  .description('Remove Oktanaut artifacts from ~/.claude/ (hooks, skills)')
  .action(async () => {
    const { cleanupPreviousInstall } = await import('./setup');
    cleanupPreviousInstall();
    console.log('\nDone. Your Claude workspace is clean.');
    console.log('The MCP server still works — routing is delivered via oktanaut://guide resource.');
  });

program
  .command('uninstall')
  .description('Remove all Oktanaut artifacts (MCP registration, schedules, config, CLI link)')
  .option('-y, --yes', 'Skip confirmation prompt')
  .action(async (opts) => {
    if (!opts.yes) {
      if (!process.stdin.isTTY) { log.warn('Non-interactive: use --yes to skip prompts'); return; }
      const ok = await confirm({ message: 'This will remove Oktanaut from your system. Continue?', default: false });
      if (!ok) { log.info('Cancelled'); return; }
    }
    const { runUninstall } = await import('./setup');
    await runUninstall();
  });

// Add custom help text with usage examples
program.addHelpText('after', `
Usage examples:
  oktanaut index                  Build structural index
  oktanaut index --semantic       Full index with AI summaries
  oktanaut index --semantic-only  Re-run AI summaries only, skip structural
  oktanaut index --repo <name>    Re-index one repo

  When to use which:
    First time or after adding repos  →  oktanaut index --semantic
    Daily maintenance                 →  oktanaut sync  (automatic via launchd)
    After a big SDK release           →  oktanaut index
    Summaries feel stale              →  oktanaut index --semantic-only

  oktanaut tiers set <repo> <tier>  Override a repo's tier

  oktanaut analytics                Exec metrics from query logs (last 7 days)
  oktanaut analytics --days 30      Last 30 days
  oktanaut analytics --json         Machine-readable output

  oktanaut coverage                 Discover repos, specs, docs gaps
  oktanaut coverage --skip-tree     Skip repo tree walking (faster)
  oktanaut coverage --json          Machine-readable output

First time? Run: oktanaut setup`);

program.parseAsync(process.argv).catch(err => {
  log.error(`Error`, errorMessage(err));
  log.info('Run `oktanaut status` to check index health, or `oktanaut setup` if this is a fresh install');
  process.exit(1);
});
