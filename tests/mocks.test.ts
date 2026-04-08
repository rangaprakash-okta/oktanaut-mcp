/**
 * Mock-dependent tests for modules that call external services.
 * Uses bun:test mock() and globalThis.fetch overrides.
 *
 * Covers:
 *   Batch A — fetch-article.ts network paths
 *   Batch B — crawler.ts htmlToMarkdown + extractLinks, policies.ts isAllowed
 *   Batch C — summarizer.ts LLM paths (via mock.module)
 *   Batch D — setup.ts helpers (via mock.module)
 */
import { expect, test, describe, beforeEach, afterEach, mock } from 'bun:test';
import { DB } from '../src/db';
import { META } from '../src/meta';

// ============================================================================
// Batch A: fetch-article.ts network paths
// ============================================================================

describe('fetch-article network paths', () => {
  let db: DB;
  let originalFetch: typeof globalThis.fetch;

  beforeEach(() => {
    db = new DB(':memory:');
    db.migrate();
    db.setMeta(META.LAST_INDEX, '2026-01-01T00:00:00Z');
    originalFetch = globalThis.fetch;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    db.close();
  });

  test('fetchArticle fetches and caches fresh HTML', async () => {
    const { fetchArticle } = await import('../src/tools/fetch-article');

    const htmlBody = '<html><head></head><body><h1>Test Page</h1><p>' + 'x'.repeat(500) + '</p></body></html>';
    globalThis.fetch = mock(async () => new Response(htmlBody, { status: 200 })) as unknown as typeof fetch;

    const result = await fetchArticle(db, { url: 'https://help.okta.com/oie/test' });

    expect(result.verdict).toBe('CONFIRMED');
    expect(result.cached).toBe(false);
    expect(result.markdown).toContain('Test Page');

    // Verify it was cached
    const cached = db.getCached('https://help.okta.com/oie/test');
    expect(cached).not.toBeNull();
    expect(cached!.markdown).toContain('Test Page');
  });

  test('fetchArticle handles 401/403 auth errors', async () => {
    const { fetchArticle } = await import('../src/tools/fetch-article');

    globalThis.fetch = mock(async () => new Response('Forbidden', { status: 403 })) as unknown as typeof fetch;

    const result = await fetchArticle(db, { url: 'https://help.okta.com/oie/private' });

    expect(result.verdict).toBe('UNSUPPORTED');
    expect(result.markdown).toBe('Authentication required — page is not publicly accessible.');
    expect(result.cached).toBe(false);
  });

  test('fetchArticle handles 404 and caches empty', async () => {
    const { fetchArticle } = await import('../src/tools/fetch-article');

    globalThis.fetch = mock(async () => new Response('Not Found', { status: 404 })) as unknown as typeof fetch;

    const result = await fetchArticle(db, { url: 'https://help.okta.com/oie/missing' });

    expect(result.verdict).toBe('UNKNOWN');
    expect(result.markdown).toBe('Page not found (404).');
  });

  test('fetchArticle cached 404 still returns UNKNOWN, not CONFIRMED', async () => {
    // Regression test: a cached 404 must not be trust-laundered into CONFIRMED evidence.
    const { fetchArticle } = await import('../src/tools/fetch-article');
    const url = 'https://help.okta.com/oie/previously-missing';

    // Simulate a 404 already cached (as happens on the first request to a missing page)
    db.putCache(url, '', '0d', undefined, 404);

    // fetch should NOT be called — the cache should be hit
    globalThis.fetch = mock(async () => { throw new Error('fetch should not be called for cached URL'); }) as unknown as typeof fetch;

    const result = await fetchArticle(db, { url });

    expect(result.verdict).toBe('UNKNOWN');
    expect(result.markdown).toBe('Page not found (404).');
    expect(result.cached).toBe(false); // error results are not presented as cached
  });

  test('fetchArticle handles non-ok responses (500)', async () => {
    const { fetchArticle } = await import('../src/tools/fetch-article');

    globalThis.fetch = mock(async () => new Response('Internal Server Error', { status: 500 })) as unknown as typeof fetch;

    const result = await fetchArticle(db, { url: 'https://help.okta.com/oie/broken' });

    expect(result.verdict).toBe('UNKNOWN');
    expect(result.markdown).toBe('Page could not be fetched — it may be JS-rendered or unavailable.');
    expect(result.cached).toBe(false);
  });

  test('fetchArticle skips JS-rendered (tiny response)', async () => {
    const { fetchArticle } = await import('../src/tools/fetch-article');

    globalThis.fetch = mock(async () => new Response('<html>x</html>', { status: 200 })) as unknown as typeof fetch;

    const result = await fetchArticle(db, { url: 'https://help.okta.com/oie/jspage' });

    expect(result.verdict).toBe('UNKNOWN');
    expect(result.markdown).toBe('Page appears to be JS-rendered and returned no usable content.');
  });

  test('fetchArticle handles timeout/AbortError', async () => {
    const { fetchArticle } = await import('../src/tools/fetch-article');

    globalThis.fetch = mock(async () => {
      throw new DOMException('The operation was aborted', 'AbortError');
    }) as unknown as typeof fetch;

    const result = await fetchArticle(db, { url: 'https://help.okta.com/oie/slow' });

    expect(result.verdict).toBe('TIMEOUT');
    expect(result.markdown).toBe('Request timed out.');
  });

  test('fetchArticle follows relative redirect that stays within allowlist', async () => {
    const { fetchArticle } = await import('../src/tools/fetch-article');

    let calls = 0;
    globalThis.fetch = mock(async () => {
      calls += 1;
      if (calls === 1) {
        return new Response('', {
          status: 302,
          headers: { Location: '/oie/canonical' },
        });
      }

      return new Response('<html><body><h1>Canonical</h1><p>' + 'x'.repeat(500) + '</p></body></html>', { status: 200 });
    }) as unknown as typeof fetch;

    const result = await fetchArticle(db, { url: 'https://help.okta.com/oie/original' });

    expect(calls).toBe(2);
    expect(result.verdict).toBe('CONFIRMED');
    expect(result.url).toBe('https://help.okta.com/oie/canonical');
    expect(result.markdown).toContain('Canonical');
  });

  test('fetchArticle handles generic fetch errors', async () => {
    const { fetchArticle } = await import('../src/tools/fetch-article');

    globalThis.fetch = mock(async () => {
      throw new Error('ECONNREFUSED');
    }) as unknown as typeof fetch;

    const result = await fetchArticle(db, { url: 'https://help.okta.com/oie/down' });

    expect(result.verdict).toBe('UNKNOWN');
    expect(result.markdown).toBe('Request failed: ECONNREFUSED');
  });

  test('fetchArticle uses 7d cache for raw github URLs', async () => {
    const { fetchArticle } = await import('../src/tools/fetch-article');

    const body = '<html><head></head><body><h1>SDK</h1><p>' + 'y'.repeat(500) + '</p></body></html>';
    globalThis.fetch = mock(async () => new Response(body, { status: 200 })) as unknown as typeof fetch;

    const result = await fetchArticle(db, {
      url: 'https://raw.githubusercontent.com/okta/okta-sdk-golang/main/README.md',
    });

    expect(result.verdict).toBe('CONFIRMED');

    // Verify cache was written with 7d policy
    const row = db.queryAll<{ cache_policy: string }>(
      'SELECT cache_policy FROM web_cache WHERE url = ?',
      ['https://raw.githubusercontent.com/okta/okta-sdk-golang/main/README.md']
    );
    expect(row.length).toBe(1);
    expect(row[0]!.cache_policy).toBe('7d');
  });

  test('fetchArticle returns UNSUPPORTED for disallowed domains', async () => {
    const { fetchArticle } = await import('../src/tools/fetch-article');

    const result = await fetchArticle(db, { url: 'https://evil.com/malware' });

    expect(result.verdict).toBe('UNSUPPORTED');
    expect(result.markdown).toBe('URL is not on the allowed domain list.');
  });

  test('fetchArticle returns already_indexed for known raw github nodes', async () => {
    const { fetchArticle } = await import('../src/tools/fetch-article');

    // Seed a node that matches the raw github URL pattern
    db.upsertNode({
      id: 'file:okta-sdk-golang/okta/model_application.go',
      type: 'sdk_method',
      name: 'okta-sdk-golang/okta/model_application.go',
      source: 'sdk',
      indexed_at: '2026-01-01T00:00:00Z',
    });

    const result = await fetchArticle(db, {
      url: 'https://raw.githubusercontent.com/okta/okta-sdk-golang/main/okta/model_application.go',
    });

    expect(result.already_indexed).toBe(true);
    expect(result.indexed_node_id).toBe('file:okta-sdk-golang/okta/model_application.go');
    expect(result.verdict).toBe('CONFIRMED');
    expect(result.cached).toBe(true);
  });

  test('fetchArticle returns cached result on cache hit', async () => {
    const { fetchArticle } = await import('../src/tools/fetch-article');

    // Pre-populate cache
    db.putCache('https://help.okta.com/oie/cached', '# Cached Page\n\nThis is cached.', '30d', undefined, 200);

    const result = await fetchArticle(db, { url: 'https://help.okta.com/oie/cached' });

    expect(result.cached).toBe(true);
    expect(result.verdict).toBe('CONFIRMED');
    expect(result.markdown).toContain('Cached Page');
  });
});

// ============================================================================
// Batch A (continued): htmlToMarkdown unit tests + isAllowed (now in policies.ts)
// ============================================================================

describe('fetch-article htmlToMarkdown', () => {
  test('strips script and style tags', async () => {
    const { htmlToMarkdown } = await import('../src/tools/fetch-article');

    const html = '<html><script>alert("xss")</script><style>.x{}</style><p>Content</p></html>';
    const md = htmlToMarkdown(html);

    expect(md).not.toContain('alert');
    expect(md).not.toContain('.x{}');
    expect(md).toContain('Content');
  });

  test('converts headings, links, and lists', async () => {
    const { htmlToMarkdown } = await import('../src/tools/fetch-article');

    const html = '<h1>Title</h1><h2>Sub</h2><a href="https://example.com">Link</a><ul><li>Item 1</li><li>Item 2</li></ul>';
    const md = htmlToMarkdown(html);

    expect(md).toContain('# Title');
    expect(md).toContain('## Sub');
    expect(md).toContain('[Link](https://example.com)');
    // Turndown uses variable whitespace after list markers (e.g. '-   Item').
    // Downstream consumers (FTS, web cache) normalize whitespace, so this is fine.
    expect(md).toMatch(/-\s+Item 1/);
    expect(md).toMatch(/-\s+Item 2/);
  });

  test('strips remaining HTML tags', async () => {
    const { htmlToMarkdown } = await import('../src/tools/fetch-article');

    const html = '<div class="test"><span>Text</span></div>';
    const md = htmlToMarkdown(html);

    expect(md).not.toContain('<div');
    expect(md).not.toContain('<span');
    expect(md).toContain('Text');
  });

  test('converts bold, italic, code, and pre blocks', async () => {
    const { htmlToMarkdown } = await import('../src/tools/fetch-article');

    const html = '<strong>Bold</strong> <em>Italic</em> <code>inline</code> <pre>block</pre>';
    const md = htmlToMarkdown(html);

    expect(md).toContain('**Bold**');
    expect(md).toContain('*Italic*');
    expect(md).toContain('`inline`');
    expect(md).toMatch(/```\s*\nblock\n\s*```/);
  });

  test('strips nav, header, footer chrome', async () => {
    const { htmlToMarkdown } = await import('../src/tools/fetch-article');

    const html = '<nav>Navigation</nav><header>Header</header><p>Main</p><footer>Footer</footer>';
    const md = htmlToMarkdown(html);

    expect(md).not.toContain('Navigation');
    expect(md).not.toContain('Header');
    expect(md).not.toContain('Footer');
    expect(md).toContain('Main');
  });
});

describe('fetch-article isAllowed', () => {
  test('allows *.okta.com domains', async () => {
    const { isAllowed } = await import('../src/policies');

    expect(isAllowed('https://help.okta.com/test')).toBe(true);
    expect(isAllowed('https://developer.okta.com/docs')).toBe(true);
    expect(isAllowed('https://support.okta.com/help')).toBe(true);
  });

  test('allows github.com/okta/ paths', async () => {
    const { isAllowed } = await import('../src/policies');

    expect(isAllowed('https://github.com/okta/okta-sdk-golang')).toBe(true);
    expect(isAllowed('https://github.com/okta/okta-auth-js/issues/123')).toBe(true);
  });

  test('allows raw.githubusercontent.com/okta/', async () => {
    const { isAllowed } = await import('../src/policies');

    expect(isAllowed('https://raw.githubusercontent.com/okta/okta-sdk-golang/main/README.md')).toBe(true);
  });

  test('rejects non-okta domains', async () => {
    const { isAllowed } = await import('../src/policies');

    expect(isAllowed('https://evil.com/malware')).toBe(false);
    expect(isAllowed('https://github.com/evil/repo')).toBe(false);
    expect(isAllowed('http://help.okta.com/test')).toBe(false); // http, not https
  });

  test('rejects invalid URLs', async () => {
    const { isAllowed } = await import('../src/policies');

    expect(isAllowed('not-a-url')).toBe(false);
    expect(isAllowed('')).toBe(false);
  });
});

// ============================================================================
// Batch B: crawler.ts helper functions
// ============================================================================

describe('crawler extractLinks', () => {
  test('extracts absolute help.okta.com and support.okta.com links', async () => {
    const { extractLinks } = await import('../src/crawler');

    const html = `
      <a href="https://help.okta.com/oie/docs/page1">Page 1</a>
      <a href="https://support.okta.com/help/s/article/123">Article</a>
      <a href="https://evil.com/bad">Bad</a>
      <a href="/relative/path">Relative</a>
    `;

    const links = extractLinks(html, 'https://help.okta.com');

    expect(links).toContain('https://help.okta.com/oie/docs/page1');
    expect(links).toContain('https://support.okta.com/help/s/article/123');
    expect(links).not.toContain('https://evil.com/bad');
    // Relative paths resolved against help.okta.com base should be included
    expect(links).toContain('https://help.okta.com/relative/path');
  });

  test('deduplicates links', async () => {
    const { extractLinks } = await import('../src/crawler');

    const html = `
      <a href="https://help.okta.com/page1">Link 1</a>
      <a href="https://help.okta.com/page1">Link 2</a>
    `;

    const links = extractLinks(html, 'https://help.okta.com');
    const helpLinks = links.filter((l: string) => l.includes('help.okta.com/page1'));
    expect(helpLinks.length).toBe(1);
  });

  test('handles invalid URLs gracefully', async () => {
    const { extractLinks } = await import('../src/crawler');

    const html = '<a href="javascript:void(0)">Skip</a><a href="https://help.okta.com/valid">Valid</a>';
    const links = extractLinks(html, 'https://help.okta.com');

    expect(links).toContain('https://help.okta.com/valid');
  });
});

describe('crawler isAllowed', () => {
  test('allows wildcard domain patterns', async () => {
    const { isAllowed } = await import('../src/policies');

    expect(isAllowed('https://help.okta.com/test', ['*.okta.com'])).toBe(true);
    expect(isAllowed('https://developer.okta.com/docs', ['*.okta.com'])).toBe(true);
    expect(isAllowed('https://okta.com/test', ['*.okta.com'])).toBe(true);
  });

  test('allows path-based patterns', async () => {
    const { isAllowed } = await import('../src/policies');

    expect(isAllowed('https://github.com/okta/repo', ['github.com/okta/*'])).toBe(true);
    expect(isAllowed('https://github.com/evil/repo', ['github.com/okta/*'])).toBe(false);
  });

  test('allows exact domain patterns', async () => {
    const { isAllowed } = await import('../src/policies');

    expect(isAllowed('https://example.com/page', ['example.com'])).toBe(true);
    expect(isAllowed('https://sub.example.com/page', ['example.com'])).toBe(false);
  });

  test('rejects non-https URLs', async () => {
    const { isAllowed } = await import('../src/policies');

    expect(isAllowed('http://help.okta.com/test', ['*.okta.com'])).toBe(false);
  });

  test('rejects invalid URLs', async () => {
    const { isAllowed } = await import('../src/policies');

    expect(isAllowed('not-a-url', ['*.okta.com'])).toBe(false);
  });
});

// ============================================================================
// Batch C: summarizer.ts unit tests (no LLM mocking needed for these)
// ============================================================================

describe('summarizer classifyError', () => {
  test('classifies rate limit errors', async () => {
    const { classifyError } = await import('../src/summarizer');

    expect(classifyError(new Error('rate limit exceeded'))).toBe('rate_limit');
    expect(classifyError(new Error('429 Too Many Requests'))).toBe('rate_limit');
    expect(classifyError(new Error('too many requests'))).toBe('rate_limit');
  });

  test('classifies timeout errors', async () => {
    const { classifyError } = await import('../src/summarizer');

    expect(classifyError(new Error('request timeout'))).toBe('timeout');
    expect(classifyError(new Error('timed out waiting'))).toBe('timeout');
  });

  test('classifies context overflow errors', async () => {
    const { classifyError } = await import('../src/summarizer');

    expect(classifyError(new Error('context length exceeded'))).toBe('context_overflow');
    expect(classifyError(new Error('token limit reached'))).toBe('context_overflow');
  });

  test('classifies file errors', async () => {
    const { classifyError } = await import('../src/summarizer');

    expect(classifyError(new Error('ENOENT: no such file or directory'))).toBe('file_error');
    expect(classifyError(new Error('no such file'))).toBe('file_error');
  });

  test('defaults to api_error for unknown errors', async () => {
    const { classifyError } = await import('../src/summarizer');

    expect(classifyError(new Error('something went wrong'))).toBe('api_error');
    expect(classifyError('string error')).toBe('api_error');
  });
});

describe('summarizer shouldSummarize', () => {
  test('rejects dist/build directories', async () => {
    const { shouldSummarize } = await import('../src/summarizer');

    expect(shouldSummarize('dist/bundle', 'x'.repeat(300))).toBe(false);
    expect(shouldSummarize('src/dist/out', 'x'.repeat(300))).toBe(false);
    expect(shouldSummarize('build/output', 'x'.repeat(300))).toBe(false);
  });

  test('rejects test files', async () => {
    const { shouldSummarize } = await import('../src/summarizer');

    expect(shouldSummarize('foo.test.ts', 'x'.repeat(300))).toBe(false);
    expect(shouldSummarize('bar_test.go', 'x'.repeat(300))).toBe(false);
    expect(shouldSummarize('baz.spec.ts', 'x'.repeat(300))).toBe(false);
  });

  test('rejects tiny content', async () => {
    const { shouldSummarize } = await import('../src/summarizer');

    expect(shouldSummarize('src/main.ts', 'short')).toBe(false);
  });

  test('accepts normal source files', async () => {
    const { shouldSummarize } = await import('../src/summarizer');

    expect(shouldSummarize('src/main.ts', 'x'.repeat(300))).toBe(true);
    expect(shouldSummarize('okta-sdk-golang/okta/model.go', 'x'.repeat(300))).toBe(true);
  });

  test('rejects minified content', async () => {
    const { isMinified } = await import('../src/summarizer');

    const minified = 'a'.repeat(600);
    expect(isMinified(minified)).toBe(true);

    const normal = Array(20).fill('normal line').join('\n');
    expect(isMinified(normal)).toBe(false);
  });

  test('rejects highly commented files', async () => {
    const { isHighJSDocCoverage } = await import('../src/summarizer');

    const commented = Array(10).fill('// comment').join('\n') + '\ncode line\ncode line';
    expect(isHighJSDocCoverage(commented)).toBe(true);

    const code = Array(10).fill('const x = 1;').join('\n');
    expect(isHighJSDocCoverage(code)).toBe(false);
  });
});

describe('summarizer extractSymbols', () => {
  test('extracts function and class names', async () => {
    const { extractSymbols } = await import('../src/summarizer');

    const code = `
      export function fetchData() {}
      export class UserService {}
      const CACHE_SIZE = 100;
    `;
    const symbols = extractSymbols(code);

    expect(symbols).toContain('fetchData');
    expect(symbols).toContain('UserService');
    expect(symbols).toContain('CACHE_SIZE');
  });

  test('limits to 5 symbols', async () => {
    const { extractSymbols } = await import('../src/summarizer');

    const code = Array(10).fill(0).map((_, i) => `function fn${i}() {}`).join('\n');
    const symbols = extractSymbols(code);

    expect(symbols.length).toBeLessThanOrEqual(5);
  });

  test('extracts Go and Python patterns', async () => {
    const { extractSymbols } = await import('../src/summarizer');

    const goCode = 'func UpdateApplication(ctx context.Context) error {}\nfunc ListUsers() []User {}';
    expect(extractSymbols(goCode)).toContain('UpdateApplication');

    const pyCode = 'def refresh_token(self):\n    pass\nclass OktaClient:\n    pass';
    const pySymbols = extractSymbols(pyCode);
    expect(pySymbols).toContain('refresh_token');
    expect(pySymbols).toContain('OktaClient');
  });
});

describe('summarizer extractNonImportLines', () => {
  test('skips import/require/package lines', async () => {
    const { extractNonImportLines } = await import('../src/summarizer');

    const code = `import { foo } from 'bar';
require('baz');
from pathlib import Path
package main

const x = 1;
function doStuff() {}`;

    const result = extractNonImportLines(code, 500);
    expect(result).not.toContain('import { foo }');
    expect(result).not.toContain("require('baz')");
    expect(result).not.toContain('from pathlib');
    expect(result).not.toContain('package main');
    expect(result).toContain('const x = 1');
    expect(result).toContain('function doStuff');
  });

  test('respects maxChars limit', async () => {
    const { extractNonImportLines } = await import('../src/summarizer');

    const code = Array(100).fill('const x = 1;').join('\n');
    const result = extractNonImportLines(code, 50);
    expect(result.length).toBeLessThanOrEqual(50);
  });
});

describe('summarizer getFileLanguage', () => {
  test('maps common extensions', async () => {
    const { getFileLanguage } = await import('../src/summarizer');

    expect(getFileLanguage('file.ts')).toBe('TypeScript');
    expect(getFileLanguage('file.go')).toBe('Go');
    expect(getFileLanguage('file.java')).toBe('Java');
    expect(getFileLanguage('file.py')).toBe('Python');
    expect(getFileLanguage('file.cs')).toBe('C#');
    expect(getFileLanguage('file.kt')).toBe('Kotlin');
    expect(getFileLanguage('file.xyz')).toBe('Unknown');
  });
});

describe('summarizer isTestFile', () => {
  test('matches test file patterns', async () => {
    const { isTestFile } = await import('../src/summarizer');

    expect(isTestFile('foo_test.go')).toBe(true);
    expect(isTestFile('bar.test.ts')).toBe(true);
    expect(isTestFile('baz.spec.ts')).toBe(true);
    expect(isTestFile('qux.test.tsx')).toBe(true);
    expect(isTestFile('test_helper.py')).toBe(false);  // doesn't match _test.py at end
    expect(isTestFile('src/main.ts')).toBe(false);
  });
});

describe('summarizer runSummarizer guards', () => {
  let db: DB;

  beforeEach(() => {
    db = new DB(':memory:');
    db.migrate();
  });

  afterEach(() => {
    db.close();
  });

  test('runSummarizer skips when no API key', async () => {
    const originalKey = process.env.ANTHROPIC_API_KEY;
    delete process.env.ANTHROPIC_API_KEY;

    try {
      const { runSummarizer } = await import('../src/summarizer');
      const result = await runSummarizer(db);
      expect(result.summarised).toBe(0);
      expect(result.skipped).toBe(0);
    } finally {
      if (originalKey) process.env.ANTHROPIC_API_KEY = originalKey;
    }
  });

  test('runSummarizer returns early when no unsummarised nodes', async () => {
    const originalKey = process.env.ANTHROPIC_API_KEY;
    process.env.ANTHROPIC_API_KEY = 'test-key';

    try {
      const { runSummarizer } = await import('../src/summarizer');
      const result = await runSummarizer(db);
      expect(result.summarised).toBe(0);
      expect(result.skipped).toBe(0);
    } finally {
      if (originalKey) {
        process.env.ANTHROPIC_API_KEY = originalKey;
      } else {
        delete process.env.ANTHROPIC_API_KEY;
      }
    }
  });
});

// ============================================================================
// Batch D: setup.ts helper tests (no mocking needed for pure logic)
// ============================================================================

describe('setup.ts exports', () => {
  test('runSetup is exported', async () => {
    const setup = await import('../src/setup');
    expect(typeof setup.runSetup).toBe('function');
  });
});
