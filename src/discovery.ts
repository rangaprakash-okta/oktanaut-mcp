/**
 * Discovery pipeline: auto-discovers repos, specs, docs, and samples
 * in the Okta GitHub org. Runs as part of sync to detect coverage gaps.
 *
 * Three phases:
 *   1. GitHub org scan — list all repos
 *   2. Repo tree walking — detect specs, docs, samples in each repo
 *   3. Docs sitemap crawl — discover pages on developer.okta.com
 */
import { execSync } from 'child_process';
import { log } from './log';
import { errorMessage, DISCOVERY_TREE_WALK_LIMIT } from './config';
import type { DB } from './db';

// ============================================================================
// Types
// ============================================================================

export interface DiscoveredRepo {
  name: string;
  description: string | null;
  archived: boolean;
  language: string | null;
  topics: string[];
  pushed_at: string | null;
  stargazers_count: number;
}

export interface DiscoveryResult {
  reposDiscovered: number;
  specsFound: number;
  gapsIdentified: number;
  sitemapPages: number;
  errors: string[];
}

// Patterns that indicate an OpenAPI spec file
const SPEC_PATTERNS = [
  /openapi\.(ya?ml|json)$/i,
  /swagger\.(ya?ml|json)$/i,
  /api-spec.*\.(ya?ml|json)$/i,
];

// Patterns that indicate documentation
const DOC_PATTERNS = [
  /^docs\//i,
  /^doc\//i,
  /^documentation\//i,
];

// Patterns that indicate samples/examples
const SAMPLE_PATTERNS = [
  /^examples?\//i,
  /^samples?\//i,
  /^demo\//i,
];

// ============================================================================
// Phase 1: GitHub Org Scan
// ============================================================================

/**
 * List all public repos in the okta org using gh CLI.
 * Returns empty array if gh is unavailable or org scan fails.
 */
export function discoverOrgRepos(org: string = 'okta'): DiscoveredRepo[] {
  try {
    const result = execSync(
      `gh api --paginate '/orgs/${org}/repos?type=public&per_page=100' --jq '.[] | {name, description, archived, language, topics, pushed_at, stargazers_count}'`,
      { encoding: 'utf-8', timeout: 60_000, stdio: ['pipe', 'pipe', 'pipe'] }
    );

    const repos: DiscoveredRepo[] = [];
    // gh --jq outputs one JSON object per line (NDJSON)
    for (const line of result.trim().split('\n')) {
      if (!line.trim()) continue;
      try {
        const obj = JSON.parse(line);
        repos.push({
          name: obj.name,
          description: obj.description ?? null,
          archived: obj.archived ?? false,
          language: obj.language ?? null,
          topics: Array.isArray(obj.topics) ? obj.topics : [],
          pushed_at: obj.pushed_at ?? null,
          stargazers_count: obj.stargazers_count ?? 0,
        });
      } catch {
        // Skip malformed lines
      }
    }

    return repos;
  } catch (err: unknown) {
    log.warn('GitHub org scan failed', errorMessage(err));
    return [];
  }
}

// ============================================================================
// Phase 2: Repo Tree Walking
// ============================================================================

export interface RepoTreeResult {
  hasOpenapi: boolean;
  hasDocs: boolean;
  hasSamples: boolean;
  hasChangelog: boolean;
  specPaths: string[];
  latestRelease: string | null;
}

/**
 * Walk a repo's file tree via GitHub API to detect specs, docs, samples.
 * Uses gh CLI for API access. Returns empty results on failure.
 */
export function inspectRepoTree(org: string, repoName: string): RepoTreeResult {
  const result: RepoTreeResult = {
    hasOpenapi: false,
    hasDocs: false,
    hasSamples: false,
    hasChangelog: false,
    specPaths: [],
    latestRelease: null,
  };

  try {
    // Get tree listing (recursive, single API call)
    const treeJson = execSync(
      `gh api '/repos/${org}/${repoName}/git/trees/HEAD?recursive=1' --jq '.tree[].path'`,
      { encoding: 'utf-8', timeout: 30_000, stdio: ['pipe', 'pipe', 'pipe'] }
    );

    const paths = treeJson.trim().split('\n').filter(Boolean);

    for (const path of paths) {
      // Check for OpenAPI specs
      if (SPEC_PATTERNS.some(p => p.test(path))) {
        result.hasOpenapi = true;
        result.specPaths.push(path);
      }

      // Check for documentation
      if (DOC_PATTERNS.some(p => p.test(path))) {
        result.hasDocs = true;
      }

      // Check for samples
      if (SAMPLE_PATTERNS.some(p => p.test(path))) {
        result.hasSamples = true;
      }

      // Check for changelog
      if (/^(changelog|changes|history)\.(md|txt|rst)$/i.test(path) || /^migration/i.test(path)) {
        result.hasChangelog = true;
      }
    }

    // Get latest release
    try {
      const releaseJson = execSync(
        `gh api '/repos/${org}/${repoName}/releases?per_page=1' --jq '.[0].tag_name // empty'`,
        { encoding: 'utf-8', timeout: 10_000, stdio: ['pipe', 'pipe', 'pipe'] }
      );
      const tag = releaseJson.trim();
      if (tag) result.latestRelease = tag;
    } catch {
      // No releases — that's fine
    }
  } catch (err: unknown) {
    log.warn(`Tree inspection failed for ${repoName}`, errorMessage(err));
  }

  return result;
}

// ============================================================================
// Phase 3: Docs Sitemap Crawl
// ============================================================================

/**
 * Fetch and parse a sitemap.xml to discover documentation pages.
 * Returns URL strings from <loc> elements.
 */
export async function discoverSitemapUrls(sitemapUrl: string): Promise<string[]> {
  try {
    const resp = await fetch(sitemapUrl, { signal: AbortSignal.timeout(15_000) });
    if (!resp.ok) {
      log.warn(`Sitemap fetch failed: ${resp.status} ${resp.statusText}`);
      return [];
    }

    const xml = await resp.text();
    // Extract <loc>...</loc> URLs from sitemap XML
    const urls: string[] = [];
    const locPattern = /<loc>\s*(https?:\/\/[^<]+)\s*<\/loc>/gi;
    let match;
    while ((match = locPattern.exec(xml)) !== null) {
      urls.push(match[1]);
    }

    return urls;
  } catch (err: unknown) {
    log.warn('Sitemap crawl failed', errorMessage(err));
    return [];
  }
}

// ============================================================================
// Orchestrator: Run full discovery pipeline
// ============================================================================

/**
 * Run the full discovery pipeline and update the manifest in the DB.
 * Compares discovered state against indexed state to identify gaps.
 */
export async function runDiscovery(db: DB, options?: {
  org?: string;
  skipTreeWalk?: boolean;
  skipSitemap?: boolean;
}): Promise<DiscoveryResult> {
  const org = options?.org ?? 'okta';
  const result: DiscoveryResult = { reposDiscovered: 0, specsFound: 0, gapsIdentified: 0, sitemapPages: 0, errors: [] };

  // Clear stale gaps from previous runs (re-discovered each time)
  db.queryAll("DELETE FROM manifest_gaps WHERE resolved_at IS NULL");

  // Phase 1: GitHub org scan
  log.info('Discovery Phase 1: Scanning GitHub org...');
  const repos = discoverOrgRepos(org);
  result.reposDiscovered = repos.length;

  if (repos.length === 0) {
    result.errors.push('GitHub org scan returned 0 repos — gh CLI may not be authenticated');
    return result;
  }

  // Get currently indexed repos for comparison
  const indexedRepos = new Set(db.getAllTiers().map(t => t.repoName));

  // Update manifest and identify gaps
  for (const repo of repos) {
    const isIndexed = indexedRepos.has(repo.name);

    db.upsertManifestRepo({
      repoName: repo.name,
      description: repo.description ?? undefined,
      language: repo.language ?? undefined,
      topics: repo.topics,
      archived: repo.archived,
      pushedAt: repo.pushed_at ?? undefined,
      stars: repo.stargazers_count,
      isIndexed,
    });

    // Gap: non-archived repo not indexed
    if (!repo.archived && !isIndexed) {
      db.insertManifestGap('unindexed_repo', repo.name,
        `Repo ${repo.name} exists in github.com/${org} but is not indexed`,
        repo.stargazers_count > 50 ? 'high' : 'medium');
      result.gapsIdentified++;
    }
  }

  // Phase 2: Repo tree walking (for non-archived repos)
  if (!options?.skipTreeWalk) {
    log.info('Discovery Phase 2: Inspecting repo trees...');
    const activeRepos = repos.filter(r => !r.archived).slice(0, DISCOVERY_TREE_WALK_LIMIT);

    for (const repo of activeRepos) {
      const tree = inspectRepoTree(org, repo.name);

      // Update manifest with tree data
      db.upsertManifestRepo({
        repoName: repo.name,
        hasOpenapi: tree.hasOpenapi,
        hasDocs: tree.hasDocs,
        hasSamples: tree.hasSamples,
        hasChangelog: tree.hasChangelog,
        latestRelease: tree.latestRelease ?? undefined,
      });

      // Record discovered specs
      for (const specPath of tree.specPaths) {
        db.upsertManifestSpec(repo.name, specPath, 'openapi3');
        result.specsFound++;
      }
    }
  }

  // Phase 3: Docs sitemap crawl
  if (!options?.skipSitemap) {
    log.info('Discovery Phase 3: Crawling docs sitemap...');
    const sitemapUrls = await discoverSitemapUrls('https://developer.okta.com/sitemap.xml');
    result.sitemapPages = sitemapUrls.length;

    if (sitemapUrls.length > 0) {
      // Compare against existing crawl targets
      const existingTargets = new Set(
        (db.queryAll<{ url: string }>('SELECT url FROM crawl_targets') ?? []).map(r => r.url)
      );

      let newPages = 0;
      for (const url of sitemapUrls) {
        if (!existingTargets.has(url)) newPages++;
      }

      if (newPages > 0) {
        db.insertManifestGap('uncrawled_pages', `developer.okta.com`,
          `${newPages} pages in sitemap not in crawl targets (of ${sitemapUrls.length} total)`,
          newPages > 100 ? 'high' : 'medium');
        result.gapsIdentified++;
      }
    }
  }

  log.info(`Discovery complete: ${result.reposDiscovered} repos, ${result.specsFound} specs, ${result.gapsIdentified} gaps`);
  return result;
}
