import type { DB } from '../db';
import { META } from '../meta';
import { htmlToMarkdown } from '../html-to-markdown';
import {
  MAX_RESPONSE_CHARS, ARTICLE_HEAD_CHARS, FETCH_TIMEOUT_MS,
  RAW_GITHUB_CACHE_TTL, ARTICLE_CACHE_TTL, FETCH_MAX_REDIRECTS, FETCH_MIN_CONTENT_LENGTH, FETCH_MAX_RESPONSE_BYTES,
  errorMessage,
} from '../config';
import { log } from '../log';
import { OktanautError, describeError } from '../errors';
import { isAllowed } from '../policies';


export interface FetchArticleInput {
  url: string;
}

export interface FetchArticleResult {
  markdown: string;
  url: string;
  cached: boolean;
  stale: boolean;
  truncated: boolean;
  full_length?: number;
  crawled_at: string;
  verdict: string;
  already_indexed?: boolean;
  indexed_node_id?: string;
  index_version: string;
}

/**
 * Derive a candidate node ID from a raw.githubusercontent.com URL.
 * e.g. https://raw.githubusercontent.com/okta/okta-mobile-kotlin/master/foo/Bar.kt
 *   → file:okta-mobile-kotlin/foo/Bar.kt
 */
function nodeIdFromRawUrl(url: string): string | null {
  const match = url.match(
    /^https:\/\/raw\.githubusercontent\.com\/okta\/([^/]+)\/[^/]+\/(.+)$/
  );
  if (!match) return null;
  return `file:${match[1]}/${match[2]}`;
}

/**
 * Find the nearest markdown heading boundary (line starting with #) at or before `pos`.
 * Falls back to `pos` if no heading found within SECTION_BOUNDARY_SEARCH chars.
 */
const SECTION_BOUNDARY_SEARCH = 500;
function findSectionBoundary(text: string, pos: number): number {
  const searchStart = Math.max(0, pos - SECTION_BOUNDARY_SEARCH);
  const region = text.slice(searchStart, pos);
  const lastHeading = region.lastIndexOf('\n#');
  if (lastHeading !== -1) {
    return searchStart + lastHeading + 1; // +1 to skip the \n
  }
  return pos;
}

/**
 * Truncate markdown to MAX_RESPONSE_CHARS using section-aware boundaries.
 *
 * Strategy: keep first ~3000 chars (title + intro) + last ~12000 chars
 * (argument reference, nested schemas). Cut points snap to the nearest
 * markdown heading boundary so complete sections are preserved rather
 * than split mid-content.
 */
function truncate(markdown: string): { text: string; truncated: boolean; full_length?: number } {
  const full_length = markdown.length;
  if (full_length <= MAX_RESPONSE_CHARS) {
    return { text: markdown, truncated: false };
  }

  const headCut = findSectionBoundary(markdown, ARTICLE_HEAD_CHARS);
  const tailBudget = MAX_RESPONSE_CHARS - headCut;
  const tailStart = findSectionBoundary(markdown, full_length - tailBudget);

  const head = markdown.slice(0, headCut);
  const tail = markdown.slice(tailStart);

  return {
    text: head + '\n\n[... middle truncated — showing head + tail ...]\n\n' + tail,
    truncated: true,
    full_length,
  };
}


const VERDICT_REASONS: Record<string, string> = {
  UNSUPPORTED: 'URL is not on the allowed domain list.',
  UNKNOWN: 'Page could not be fetched — it may be JS-rendered or unavailable.',
  TIMEOUT: 'Request timed out.',
};

function errorResult(url: string, verdict: string, indexVersion: string, reason?: string): FetchArticleResult {
  return {
    markdown: reason ?? VERDICT_REASONS[verdict] ?? `Could not fetch ${url}.`,
    url,
    cached: false,
    stale: false,
    truncated: false,
    crawled_at: new Date().toISOString(),
    verdict,
    index_version: indexVersion,
  };
}

function resolveRedirectUrl(location: string | null, baseUrl: string): string | null {
  if (!location) return null;

  try {
    return new URL(location, baseUrl).toString();
  } catch {
    return null;
  }
}

function readContentLength(response: Response): number | null {
  const rawValue = response.headers.get('content-length');
  if (!rawValue) return null;

  const parsedValue = Number.parseInt(rawValue, 10);
  return Number.isFinite(parsedValue) && parsedValue >= 0 ? parsedValue : null;
}

async function readTextWithLimit(response: Response, maxBytes: number): Promise<{ text: string; tooLarge: boolean }> {
  const body = response.body;
  if (!body) {
    return { text: '', tooLarge: false };
  }

  const reader = body.getReader();
  const decoder = new TextDecoder();
  const chunks: string[] = [];
  let totalBytes = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;

      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        await reader.cancel();
        return { text: '', tooLarge: true };
      }

      chunks.push(decoder.decode(value, { stream: true }));
    }

    chunks.push(decoder.decode());
    return { text: chunks.join(''), tooLarge: false };
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // Reader may already be released/cancelled.
    }
  }
}

function classifyFetchFailure(err: unknown, url: string): OktanautError {
  const isTimeout = err instanceof Error &&
    (err.name === 'AbortError' || err.message.toLowerCase().includes('timeout'));

  if (isTimeout) {
    return new OktanautError(
      'UPSTREAM_TIMEOUT',
      `Fetch timed out for ${url}`,
      {
        publicMessage: 'Request timed out.',
        verdict: 'TIMEOUT',
        cause: err,
        details: { url },
      },
    );
  }

  return new OktanautError(
    'UPSTREAM_FAILURE',
    `Fetch failed for ${url}: ${errorMessage(err)}`,
    {
      publicMessage: `Request failed: ${errorMessage(err)}`,
      verdict: 'UNKNOWN',
      cause: err,
      details: { url },
    },
  );
}

export async function fetchArticle(
  db: DB,
  input: FetchArticleInput,
  allowedDomains?: readonly string[],
  _redirectDepth = 0,
): Promise<FetchArticleResult> {
  const indexVersion = db.getMeta(META.LAST_INDEX) ?? 'unknown';

  // Check domain allowlist
  if (!isAllowed(input.url, allowedDomains)) {
    return errorResult(input.url, 'UNSUPPORTED', indexVersion);
  }

  // Short-circuit: if this raw GitHub file is already indexed in the graph,
  // return a pointer instead of fetching the full file content.
  const candidateNodeId = nodeIdFromRawUrl(input.url);
  if (candidateNodeId) {
    const node = db.getNode(candidateNodeId);
    if (node) {
      const summary = db.queryAll<{ summary: string }>(
        'SELECT summary FROM node_summaries WHERE node_id = ? AND synced = 1 LIMIT 1',
        [candidateNodeId]
      );
      const snippetText = summary[0]?.summary
        ? `Summary: ${summary[0].summary}`
        : 'No summary available — use search() or traverse() to explore.';
      return {
        markdown: snippetText,
        url: input.url,
        cached: true,
        stale: false,
        truncated: false,
        crawled_at: node.indexed_at,
        verdict: 'CONFIRMED',
        already_indexed: true,
        indexed_node_id: candidateNodeId,
        index_version: indexVersion,
      };
    }
  }

  // Check web cache
  const cached = db.getCached(input.url);
  if (cached) {
    // A cached error (4xx/5xx) must not be returned as CONFIRMED evidence.
    // Re-surface the original error so callers see UNKNOWN, not fabricated confirmation.
    if (cached.http_status >= 400) {
      return errorResult(
        input.url,
        'UNKNOWN',
        indexVersion,
        cached.http_status === 404 ? 'Page not found (404).' : `Cached error response (HTTP ${cached.http_status}).`,
      );
    }
    const { text, truncated, full_length } = truncate(cached.markdown);
    return {
      markdown: text,
      url: input.url,
      cached: true,
      stale: cached.stale,
      truncated,
      full_length,
      crawled_at: cached.crawled_at,
      verdict: 'CONFIRMED',
      index_version: indexVersion,
    };
  }

  // Determine cache TTL: SDK source files on raw GitHub change rarely
  const cachePolicy = input.url.startsWith('https://raw.githubusercontent.com/okta/')
    ? RAW_GITHUB_CACHE_TTL
    : ARTICLE_CACHE_TTL;

  // Fetch from URL
  try {
    const response = await fetch(input.url, {
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      redirect: 'manual',
    });

    // Handle redirects — validate destination is still in allowlist with depth limit
    if (response.status >= 300 && response.status < 400) {
      const redirectUrl = resolveRedirectUrl(response.headers.get('location'), input.url);
      if (_redirectDepth >= FETCH_MAX_REDIRECTS) {
        log.warn(`Max redirects (${FETCH_MAX_REDIRECTS}) exceeded`, input.url);
        return errorResult(input.url, 'UNKNOWN', indexVersion, 'Too many redirects — try the canonical URL directly.');
      }
      if (!redirectUrl) {
        return errorResult(input.url, 'UNKNOWN', indexVersion, 'Redirect location was invalid or missing.');
      }
      if (isAllowed(redirectUrl, allowedDomains)) {
        return fetchArticle(db, { url: redirectUrl }, allowedDomains, _redirectDepth + 1);
      }
      // Redirect to disallowed domain — reject
      return errorResult(input.url, 'UNSUPPORTED', indexVersion, 'Redirected to a domain outside the allowlist.');
    }

    // Handle authentication/permission errors
    if (response.status === 401 || response.status === 403) {
      return errorResult(input.url, 'UNSUPPORTED', indexVersion, 'Authentication required — page is not publicly accessible.');
    }

    // Handle not found
    if (response.status === 404) {
      db.putCache(input.url, '', '0d', undefined, 404);
      return errorResult(input.url, 'UNKNOWN', indexVersion, 'Page not found (404).');
    }

    if (!response.ok) {
      return errorResult(input.url, 'UNKNOWN', indexVersion);
    }

    const contentLength = readContentLength(response);
    if (contentLength !== null && contentLength > FETCH_MAX_RESPONSE_BYTES) {
      log.warn(
        'Fetched page exceeded safe size limit',
        `${input.url} (${contentLength} bytes > ${FETCH_MAX_RESPONSE_BYTES} bytes)`,
      );
      return errorResult(input.url, 'UNKNOWN', indexVersion, 'Page is too large to fetch safely.');
    }

    const { text, tooLarge } = await readTextWithLimit(response, FETCH_MAX_RESPONSE_BYTES);
    if (tooLarge) {
      log.warn(
        'Fetched page exceeded safe size limit while streaming',
        `${input.url} (> ${FETCH_MAX_RESPONSE_BYTES} bytes)`,
      );
      return errorResult(input.url, 'UNKNOWN', indexVersion, 'Page is too large to fetch safely.');
    }

    // Check if response is too small (likely JS-rendered)
    if (text.length < FETCH_MIN_CONTENT_LENGTH) {
      log.warn('JS-rendered content', `${input.url}, skipped`);
      return errorResult(input.url, 'UNKNOWN', indexVersion, 'Page appears to be JS-rendered and returned no usable content.');
    }

    const markdown = htmlToMarkdown(text);

    // Cache full content — truncation only applies to what we return, not what we store
    db.putCache(input.url, markdown, cachePolicy, undefined, 200);

    const { text: truncatedText, truncated, full_length } = truncate(markdown);

    return {
      markdown: truncatedText,
      url: input.url,
      cached: false,
      stale: false,
      truncated,
      full_length,
      crawled_at: new Date().toISOString(),
      verdict: 'CONFIRMED',
      index_version: indexVersion,
    };
  } catch (err: unknown) {
    const fetchError = classifyFetchFailure(err, input.url);
    if (fetchError.code !== 'UPSTREAM_TIMEOUT') {
      log.error('Error fetching URL', describeError(fetchError));
    }

    return errorResult(
      input.url,
      fetchError.verdict ?? 'UNKNOWN',
      indexVersion,
      fetchError.publicMessage,
    );
  }
}

// Re-export for backward compatibility (tests import htmlToMarkdown from this module)
export { htmlToMarkdown };
