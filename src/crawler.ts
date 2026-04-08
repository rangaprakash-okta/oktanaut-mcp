import { DB } from './db';
import { loadConfig, resolveModels, FETCH_TIMEOUT_MS, CRAWL_DELAY_MS, errorMessage } from './config';
import { sleep } from './sync';
import { Logger } from './logger';
import { log } from './log';
import { htmlToMarkdown } from './html-to-markdown';
import { summaryBox } from './ui';
import { mkdirSync, writeFileSync, readFileSync, existsSync, unlinkSync, openSync, writeSync, closeSync } from 'fs';
import { dirname, join } from 'path';
import chalk from 'chalk';
import { DEFAULT_ALLOWED_FETCH_DOMAINS, isAllowed } from './policies';
import { getCrawlLockPath } from './paths';

// ============================================================================
// Types
// ============================================================================

export interface CrawlResult {
  urlsCrawled: number;
  urlsSkipped: number;
  urlsFailed: number;
  newTargetsDiscovered: number;
  edgesExtracted: number;
}

// ============================================================================
// Helper Functions
// ============================================================================

/**
 * Acquire crawl lock (prevent concurrent crawls).
 * Uses O_EXCL flag for atomic creation to prevent TOCTOU race conditions.
 */
function acquireCrawlLock(): void {
  const lockPath = getCrawlLockPath();
  const lockDir = dirname(lockPath);
  mkdirSync(lockDir, { recursive: true });

  const lockContent = JSON.stringify({ pid: process.pid, started_at: new Date().toISOString() });

  try {
    // Atomic create — fails if file already exists (prevents TOCTOU race)
    const fd = openSync(lockPath, 'wx');
    writeSync(fd, lockContent);
    closeSync(fd);
    return;
  } catch (err: unknown) {
    if (!(err instanceof Error && 'code' in err && (err as NodeJS.ErrnoException).code === 'EEXIST')) {
      throw err;
    }
  }

  // Lock file exists — check if the owning process is still alive
  try {
    const content = readFileSync(lockPath, 'utf-8');
    const data = JSON.parse(content) as { pid: number; started_at: string };
    let pidAlive = false;
    try {
      process.kill(data.pid, 0);
      pidAlive = true;
    } catch {
      pidAlive = false;
    }
    if (pidAlive) {
      throw new Error(`Crawl already running (PID ${data.pid}). Delete ${lockPath} if stuck.`);
    }
    log.warn(`Stale crawl lock (PID ${data.pid}), removing`);
  } catch (err: unknown) {
    if (err instanceof Error && err.message.includes('Crawl already running')) throw err;
  }

  // Remove stale lock and retry with atomic create
  try { unlinkSync(lockPath); } catch { /* already gone */ }
  const fd = openSync(lockPath, 'wx');
  writeSync(fd, lockContent);
  closeSync(fd);
}

/**
 * Release crawl lock
 */
function releaseCrawlLock(): void {
  const lockPath = getCrawlLockPath();
  try {
    if (existsSync(lockPath)) {
      unlinkSync(lockPath);
    }
  } catch (err: unknown) {
    log.warn('Crawl lock cleanup failed', errorMessage(err));
  }
}

/**
 * Extract links from HTML that match allowed domains
 */
export function extractLinks(
  html: string,
  baseUrl: string,
  allowedDomains: readonly string[] = DEFAULT_ALLOWED_FETCH_DOMAINS,
): string[] {
  const matches = html.matchAll(/<a[^>]+href="([^"]+)"/gi);
  const links: string[] = [];
  for (const match of matches) {
    try {
      const parsed = new URL(match[1], baseUrl);
      const url = parsed.toString();
      if (isAllowed(url, allowedDomains, { allowRawOktaGithub: false })) {
        links.push(url);
      }
    } catch (err: unknown) {
      // invalid URL, skip (silently for parsing robustness)
      if (process.env.DEBUG) log.warn('Invalid URL', errorMessage(err));
    }
  }
  return [...new Set(links)]; // deduplicate
}

function resolveRedirectUrl(location: string | null, baseUrl: string): string | null {
  if (!location) return null;

  try {
    return new URL(location, baseUrl).toString();
  } catch {
    return null;
  }
}

/**
 * Extract title from markdown (first # heading or first line)
 */
function extractTitle(markdown: string): string {
  const lines = markdown.split('\n');
  for (const line of lines) {
    if (line.startsWith('# ')) {
      return line.slice(2).trim();
    }
  }
  return lines[0]?.slice(0, 100) || 'Untitled';
}

async function indexCrawledPage(
  db: DB,
  storedUrl: string,
  contentUrl: string,
  html: string,
  status: number,
  endpointCache?: Map<string, string[]>,
): Promise<{ edgeCount: number; newTargetsDiscovered: number }> {
  const markdown = htmlToMarkdown(html);
  const title = extractTitle(markdown);

  db.transaction(() => {
    db.putCache(storedUrl, markdown, '30d', undefined, status);
    db.upsertNode({
      id: `web:${storedUrl}`,
      type: 'help_doc',
      name: title,
      source: 'help-doc',
      url: storedUrl,
      indexed_at: new Date().toISOString(),
    });
    // Clear old chunks before inserting fresh ones — plain insertChunk() appends,
    // so recrawling the same URL would double the chunk count and leave stale text
    // searchable after the page changes.
    db.clearChunksForNode(`web:${storedUrl}`);
    db.insertChunk(`web:${storedUrl}`, markdown.slice(0, 2000));
  });

  let edgeCount = extractEdgesFromMarkdown(db, storedUrl, markdown, endpointCache);

  if (contentUrl.includes('/docs/concepts/') || contentUrl.includes('/docs/guides/')) {
    try {
      const { extractEdgesFromPatternMarkdown } = await import('./extractors/pattern-relationships');
      const edgeResult = await extractEdgesFromPatternMarkdown(markdown, contentUrl, db);
      edgeCount += edgeResult.edgesExtracted;
    } catch (err: unknown) {
      // skip on error — pattern extraction is best-effort
      if (process.env.DEBUG) log.warn('Pattern extraction failed', errorMessage(err));
    }
  }

  let newTargetsDiscovered = 0;
  const links = extractLinks(html, contentUrl);
  for (const link of links) {
    const existing = db.queryAll<{ url: string }>(`SELECT url FROM crawl_targets WHERE url = ?`, [link]);
    if (existing.length === 0) {
      db.execute(
        `INSERT INTO crawl_targets (url, policy, source, added_at) VALUES (?, '30d', 'auto-promoted', ?)`,
        [link, new Date().toISOString()]
      );
      newTargetsDiscovered++;
    }
  }

  return { edgeCount, newTargetsDiscovered };
}

/**
 * Extract API paths from markdown and create edges.
 * endpointCache is a pre-built Map<path, nodeId[]> — built once per crawl run
 * so this function avoids a leading-wildcard LIKE scan on every page × path.
 */
function extractEdgesFromMarkdown(
  db: DB,
  url: string,
  markdown: string,
  endpointCache?: Map<string, string[]>,
): number {
  const apiPaths = markdown.match(/\/api\/v1\/[a-z/{}]+/g) ?? [];
  let edgeCount = 0;

  for (const path of apiPaths) {
    // Use the pre-built cache when available to avoid O(n) endpoint scans.
    // Fall back to a direct DB query only when no cache was provided.
    const endpointIds: string[] = endpointCache
      ? (endpointCache.get(path) ?? [])
      : db.queryAll<{ id: string }>(
          `SELECT id FROM nodes WHERE type = 'endpoint' AND name LIKE ?`,
          [`%${path}%`],
        ).map(r => r.id);

    for (const id of endpointIds) {
      db.upsertEdge({
        from_id: id,
        to_id: `web:${url}`,
        relationship: 'DOCUMENTED_BY',
        confidence: 0.85,
        source: 'help-doc',
        metadata: { statement: `${path} is documented at ${url}.` },
        detected_at: new Date().toISOString(),
      });
      edgeCount++;
    }
  }

  return edgeCount;
}

// ============================================================================
// Main Crawl Function
// ============================================================================

export async function runCrawl(options?: { promote?: boolean }): Promise<void> {
  const startTime = Date.now();
  const config = loadConfig();
  await resolveModels(config);
  const db = new DB(config.dbPath);
  const logger = new Logger(config.logPath, config.analyticsEnabled);

  const result: CrawlResult = {
    urlsCrawled: 0,
    urlsSkipped: 0,
    urlsFailed: 0,
    newTargetsDiscovered: 0,
    edgesExtracted: 0,
  };

  try {
    // Acquire lock
    acquireCrawlLock();

    // Get all URLs from crawl_targets
    const targets = db.queryAll<{ url: string }>(`SELECT url FROM crawl_targets ORDER BY url`);

    // Build endpoint cache once — avoids a leading-wildcard LIKE scan per API path per page.
    // Map: /api/v1/path → [endpoint node IDs matching that path]
    const endpointNodes = db.queryNodesByType('endpoint');
    const endpointCache = new Map<string, string[]>();
    for (const ep of endpointNodes) {
      const pathPart = ep.name.replace(/^[A-Z]+\s+/, '');
      const existing = endpointCache.get(pathPart);
      if (existing) existing.push(ep.id);
      else endpointCache.set(pathPart, [ep.id]);
    }

    // Deduplicate fragment URLs — #anchor variants fetch the same page as their parent.
    // Remove fragment targets whose base URL already exists in crawl_targets.
    const allUrls = new Set(targets.map(t => t.url));
    const fragmentsRemoved: string[] = [];
    const deduped = targets.filter(t => {
      const hashIdx = t.url.indexOf('#');
      if (hashIdx === -1) return true;
      const baseUrl = t.url.slice(0, hashIdx);
      // Keep if the base URL (without fragment) is not a separate target
      if (!allUrls.has(baseUrl) && !allUrls.has(baseUrl + '/')) return true;
      fragmentsRemoved.push(t.url);
      return false;
    });
    // Clean up fragment targets from DB
    for (const url of fragmentsRemoved) {
      db.removeCrawlTarget(url);
    }
    if (fragmentsRemoved.length > 0) {
      log.info(`Removed ${fragmentsRemoved.length} fragment URL duplicates from crawl_targets`);
    }

    log.info(`Crawling ${deduped.length} URLs...`);

    for (let i = 0; i < deduped.length; i++) {
      const targetUrl = deduped[i]!.url;

      // Check if URL is allowed
      if (!isAllowed(targetUrl, config.allowedFetchDomains, { allowRawOktaGithub: false })) {
        console.error(`  ${chalk.dim('[SKIP]')} ${targetUrl} ${chalk.dim('(not in allowed domains)')}`);
        result.urlsSkipped++;
        continue;
      }

      // Get cached entry if exists
      const cached = db.getCached(targetUrl);
      const headers: Record<string, string> = {
        'User-Agent': 'Oktanaut/1.0 (+https://github.com/okta/oktanaut)',
      };

      if (cached?.crawled_at && !cached.stale) {
        headers['If-Modified-Since'] = cached.crawled_at;
      }

      try {
        let response = await fetch(targetUrl, {
          headers,
          signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
          redirect: 'manual',
        });
        let contentUrl = targetUrl;

        // Handle redirects — follow up to 3 hops, only within allowlisted URLs
        const MAX_REDIRECTS = 3;
        let redirectCount = 0;
        while (response.status >= 300 && response.status < 400 && response.status !== 304) {
          if (redirectCount >= MAX_REDIRECTS) {
            console.error(`  ${chalk.red('[REDIRECT LOOP]')} ${targetUrl} ${chalk.dim(`(>${MAX_REDIRECTS} hops)`)}`);
            result.urlsFailed++;
            break;
          }
          const redirectUrl = resolveRedirectUrl(response.headers.get('location'), contentUrl);
          if (!redirectUrl) {
            console.error(`  ${chalk.red(`[${response.status}]`)} ${targetUrl} ${chalk.dim('(invalid redirect target)')}`);
            result.urlsFailed++;
            break;
          }
          if (!isAllowed(redirectUrl, config.allowedFetchDomains, { allowRawOktaGithub: false })) {
            console.error(`  ${chalk.dim('[SKIP]')} ${targetUrl} → ${redirectUrl} ${chalk.dim('(redirect target not in allowed domains)')}`);
            result.urlsSkipped++;
            break;
          }
          console.error(`  ${chalk.dim(`[${response.status}]`)} ${contentUrl} → ${redirectUrl}`);
          response = await fetch(redirectUrl, {
            headers,
            signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
            redirect: 'manual',
          });
          contentUrl = redirectUrl;
          redirectCount++;
        }
        // If we broke out of the redirect loop due to failure, skip to next target
        if (response.status >= 300 && response.status < 400 && response.status !== 304) {
          continue;
        }

        if (response.status === 304) {
          // Not Modified
          console.error(`  ${chalk.dim(`[304]`)} ${chalk.dim(targetUrl)}`);
          result.urlsSkipped++;
          continue;
        }

        if (response.status === 404 || response.status === 410) {
          // Not Found or Gone — permanent failure. Remove from cache and targets,
          // and cascade-delete the web: node so stale text/edges don't survive in search.
          console.error(`  ${chalk.red(`[${response.status}]`)} ${targetUrl}`);
          result.urlsFailed++;
          db.execute(`DELETE FROM web_cache WHERE url = ?`, [targetUrl]);
          db.execute(`DELETE FROM crawl_targets WHERE url = ?`, [targetUrl]);
          db.deleteNodeCascade(`web:${targetUrl}`);
          continue;
        }

        if (!response.ok) {
          // Other error (4xx transient or 5xx server error)
          console.error(`  ${chalk.red(`[${response.status}]`)} ${targetUrl}`);
          result.urlsFailed++;
          // Don't remove from targets - may be transient (5xx) or recoverable
          continue;
        }

        const html = await response.text();

        // Check for JS-rendered or empty content
        if (html.length < 200) {
          const displayUrl = contentUrl === targetUrl ? targetUrl : `${targetUrl} → ${contentUrl}`;
          console.error(`  ${chalk.red('[EMPTY]')} ${displayUrl} - JS-rendered or empty, skipped ${chalk.dim(`(${html.length} chars)`)}`);
          result.urlsFailed++;
          continue;
        }

        // Canonicalize: if we followed a 301 redirect, update crawl_targets
        // to the canonical URL so future crawls skip the redirect chain.
        const wasRedirected = contentUrl !== targetUrl;
        const storedUrl = wasRedirected ? contentUrl : targetUrl;
        if (wasRedirected) {
          db.renameCrawlTarget(targetUrl, contentUrl);
        }

        const { edgeCount, newTargetsDiscovered } = await indexCrawledPage(
          db,
          storedUrl,
          contentUrl,
          html,
          response.status,
          endpointCache,
        );
        result.edgesExtracted += edgeCount;
        result.newTargetsDiscovered += newTargetsDiscovered;

        const displayUrl = wasRedirected ? `${targetUrl} → ${contentUrl}` : targetUrl;
        console.error(`  ${chalk.green('[200]')} ${displayUrl} ${chalk.dim(`(${edgeCount} edges)`)}`);
        result.urlsCrawled++;
      } catch (err: unknown) {
        const message = errorMessage(err);
        if (message.includes('AbortError') || message.includes('timeout')) {
          console.error(`  ${chalk.red('[TIMEOUT]')} ${targetUrl}`);
        } else {
          console.error(`  ${chalk.red('[ERROR]')} ${targetUrl}: ${message}`);
        }
        result.urlsFailed++;
      }

      // Add 500ms delay between requests
      if (i < deduped.length - 1) {
        await sleep(CRAWL_DELAY_MS);
      }
    }

    // Write sync log
    const duration = Date.now() - startTime;
    logger.logSync({
      type: 'crawl',
      duration_ms: duration,
      edges_added: result.edgesExtracted,
    });

    db.writeSyncLog({
      type: 'crawl',
      duration_ms: duration,
      edges_added: result.edgesExtracted,
    });

    // Print summary
    console.error('\n' + summaryBox('Crawl Complete', [
      ['URLs crawled:', `${result.urlsCrawled}`],
      ['Skipped (304):', `${result.urlsSkipped}`],
      ['Failed:', `${result.urlsFailed}`],
      ['New targets:', `${result.newTargetsDiscovered}`],
      ['Edges extracted:', `${result.edgesExtracted}`],
      ['Duration:', `${(duration / 1000).toFixed(1)}s`],
    ]));
  } finally {
    // Release lock
    releaseCrawlLock();
    db.close();
  }
}

// ============================================================================
// CLI Entry Point
// ============================================================================

if (import.meta.main) {
  const promote = process.argv.includes('--promote');
  runCrawl({ promote }).catch((err) => {
    log.error('Crawl failed', errorMessage(err));
    process.exit(1);
  });
}
