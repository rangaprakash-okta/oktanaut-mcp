/**
 * Tests for summarizer.ts LLM paths — uses dependency-injected _client
 * to avoid mock.module pollution.
 */
import { expect, test, describe, beforeEach, afterEach } from 'bun:test';
import { mkdirSync, writeFileSync, rmSync } from 'fs';
import { join } from 'path';
import { DB } from '../src/db';
import { META } from '../src/meta';
import { summarizeFile, runSummarizer } from '../src/summarizer';
import { loadConfig, DEFAULT_MODELS } from '../src/config';

// ---------------------------------------------------------------------------
// Mock client factory
// ---------------------------------------------------------------------------
let createCallCount = 0;
let createShouldFail: 'rate_limit' | 'timeout' | 'api_error' | null = null;
let createFailOnce = false;

function resetMockState() {
  createCallCount = 0;
  createShouldFail = null;
  createFailOnce = false;
}

function makeMockResponse(summary: string) {
  return {
    content: [{ type: 'tool_use', id: 'test', name: 'summarize_file', input: { summary } }],
    usage: { input_tokens: 100, output_tokens: 30 },
  };
}

function makeClient() {
  return {
    messages: {
      create: async () => {
        createCallCount++;
        if (createShouldFail) {
          if (createShouldFail === 'rate_limit') {
            if (createFailOnce && createCallCount > 1) {
              return makeMockResponse('Retry succeeded summary.');
            }
            throw new Error('429 rate limit exceeded');
          }
          if (createShouldFail === 'timeout') throw new Error('request timed out');
          throw new Error('unknown api error');
        }
        return makeMockResponse('This file implements the Okta user management SDK methods.');
      },
    },
  };
}

// ---------------------------------------------------------------------------
// Temp files for summarizer to read from disk
// ---------------------------------------------------------------------------
const FAKE_SAMPLES = '/tmp/fake-samples-summarizer';
const FAKE_CONTENT = 'export function fakeFunction() { return 42; }\n'.repeat(10);

function ensureFakeSampleFile(repoAndPath: string) {
  const fullPath = join(FAKE_SAMPLES, repoAndPath);
  mkdirSync(join(fullPath, '..'), { recursive: true });
  writeFileSync(fullPath, FAKE_CONTENT);
}

// ---------------------------------------------------------------------------
// Config
// ---------------------------------------------------------------------------
let config: any;
try { config = loadConfig(); } catch {
  config = {
    samplesDir: FAKE_SAMPLES,
    dbPath: ':memory:',
    logPath: '/tmp/fake.log',
    openApiSpecs: [],
    allowedFetchDomains: [],
    models: { ...DEFAULT_MODELS },
    dataManager: { refreshThresholds: { sdkRepos: 0, openapi: 0, webCrawl: 0, summaries: 0 }, autoRepairOnStartup: false, backgroundRefreshEnabled: false, healthLogRetention: 10 },
  };
}
// Override samplesDir to our fake dir
config = { ...config, samplesDir: FAKE_SAMPLES };

// ---------------------------------------------------------------------------
// summarizeFile tests
// ---------------------------------------------------------------------------
describe('summarizeFile (injected client)', () => {
  let db: DB;

  beforeEach(() => {
    db = new DB(':memory:');
    db.migrate();
    resetMockState();
  });

  afterEach(() => db.close());

  test('returns summary from mocked LLM response', async () => {
    const client = makeClient();
    const result = await summarizeFile('okta/model_user.go', 'func ListUsers() {}', 'okta-sdk-golang', config, db, client);
    expect(result).toBe('This file implements the Okta user management SDK methods.');
    expect(createCallCount).toBe(1);
  });

  test('handles tool_use response correctly', async () => {
    const client = makeClient();
    const result = await summarizeFile('src/index.ts', 'export default class {}', 'okta-auth-js', config, db, client);
    expect(typeof result).toBe('string');
    expect(result.length).toBeGreaterThan(0);
  });
});

// ---------------------------------------------------------------------------
// runSummarizer tests
// ---------------------------------------------------------------------------
describe('runSummarizer (injected client)', () => {
  let db: DB;
  const originalKey = process.env.ANTHROPIC_API_KEY;

  beforeEach(() => {
    db = new DB(':memory:');
    db.migrate();
    resetMockState();
    process.env.ANTHROPIC_API_KEY = 'test-key-for-mock';
  });

  afterEach(() => {
    db.close();
    if (originalKey) process.env.ANTHROPIC_API_KEY = originalKey;
    else delete process.env.ANTHROPIC_API_KEY;
    try { rmSync(FAKE_SAMPLES, { recursive: true, force: true }); } catch {}
  });

  function seedNode(db: DB, id: string, name: string) {
    db.upsertNode({ id, type: 'sdk_method', name, source: 'sdk', indexed_at: new Date().toISOString() });
    ensureFakeSampleFile(name);
  }

  test('summarises unsummarised nodes and writes to DB', async () => {
    seedNode(db, 'sdk_method:okta-sdk-golang:ListUsers', 'okta-sdk-golang/okta/list_users.go');
    seedNode(db, 'sdk_method:okta-sdk-golang:GetUser', 'okta-sdk-golang/okta/get_user.go');

    const result = await runSummarizer(db, 10, makeClient());
    expect(result.summarised).toBe(2);
    expect(result.errors.length).toBe(0);

    const summaries = db.queryAll<{ node_id: string; summary: string }>('SELECT node_id, summary FROM node_summaries WHERE synced = 1');
    expect(summaries.length).toBe(2);
    expect(summaries[0]!.summary).toContain('Okta user management');
  });

  test('writes completed status to meta on success', async () => {
    seedNode(db, 'sdk_method:test:Foo', 'test-repo/foo.ts');
    await runSummarizer(db, 10, makeClient());
    expect(db.getMeta(META.LAST_SUMMARIZER_STATUS)).toBe('completed');
  });

  test('handles rate limit with retry', async () => {
    createShouldFail = 'rate_limit';
    createFailOnce = true;
    seedNode(db, 'sdk_method:retry:Bar', 'retry-repo/bar.go');

    const result = await runSummarizer(db, 10, makeClient());
    expect(result.summarised).toBe(1);
    expect(result.errors.length).toBe(0);
    expect(createCallCount).toBe(2);
  });

  test('records errors for persistent API failures', async () => {
    createShouldFail = 'timeout';
    seedNode(db, 'sdk_method:fail:Baz', 'fail-repo/baz.ts');

    const result = await runSummarizer(db, 10, makeClient());
    expect(result.summarised).toBe(0);
    expect(result.errors.length).toBe(1);
    expect(result.errorCounts.timeout).toBe(1);
  });

  test('writes partial status when some succeed and some fail', async () => {
    seedNode(db, 'sdk_method:ok:Alpha', 'ok-repo/alpha.go');
    const result1 = await runSummarizer(db, 10, makeClient());
    expect(result1.summarised).toBe(1);

    createShouldFail = 'api_error';
    seedNode(db, 'sdk_method:bad:Beta', 'bad-repo/beta.go');
    const result2 = await runSummarizer(db, 10, makeClient());
    expect(result2.errors.length).toBe(1);
    expect(db.getMeta(META.LAST_SUMMARIZER_STATUS)).toBe('failed');
  });

  test('skips nodes in test/dist/build directories', async () => {
    seedNode(db, 'sdk_method:test:InDist', 'repo/dist/bundle');
    seedNode(db, 'sdk_method:test:InTest', 'repo/tests/foo.test.ts');
    seedNode(db, 'sdk_method:test:InBuild', 'repo/build/output');

    const result = await runSummarizer(db, 10, makeClient());
    expect(result.summarised).toBe(0);
  });

  test('respects maxFiles cap', async () => {
    for (let i = 0; i < 5; i++) seedNode(db, `sdk_method:cap:Fn${i}`, `cap-repo/fn${i}.go`);

    const result = await runSummarizer(db, 2, makeClient());
    expect(result.summarised).toBe(2);
    expect(result.skipped).toBe(3);
  });

  test('returns cleanly when signal is already aborted', async () => {
    seedNode(db, 'sdk_method:abort:Foo', 'abort-repo/foo.ts');

    const controller = new AbortController();
    controller.abort('server shutdown');

    const result = await runSummarizer(db, 10, makeClient(), { signal: controller.signal });
    expect(result.summarised).toBe(0);
    expect(result.errors).toHaveLength(0);
    expect(db.getMeta(META.LAST_SUMMARIZER_STATUS)).toBeNull();
    expect(db.queryAll('SELECT node_id FROM node_summaries')).toHaveLength(0);
  });

  test('returns cleanly when cancelled during rate-limit retry wait', async () => {
    createShouldFail = 'rate_limit';
    seedNode(db, 'sdk_method:retry:Stop', 'retry-stop/stop.go');

    const controller = new AbortController();
    setTimeout(() => controller.abort('server shutdown'), 0);

    const result = await runSummarizer(db, 10, makeClient(), { signal: controller.signal, retryDelayMs: 5000 });

    expect(result.summarised).toBe(0);
    expect(result.errors).toHaveLength(0);
    expect(db.getMeta(META.LAST_SUMMARIZER_STATUS)).toBeNull();
    expect(db.queryAll('SELECT node_id FROM node_summaries')).toHaveLength(0);
  });

  test('inserts FTS entries alongside summaries', async () => {
    seedNode(db, 'sdk_method:fts:Search', 'fts-repo/search.go');
    await runSummarizer(db, 10, makeClient());

    const ftsResults = db.searchSummariesFTS('Okta user management');
    expect(ftsResults.length).toBeGreaterThan(0);
    expect(ftsResults[0]!.node_id).toBe('sdk_method:fts:Search');
  });
});
