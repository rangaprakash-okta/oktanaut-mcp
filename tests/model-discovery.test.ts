import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import type { OktanautConfig } from '../src/config';
import { DEFAULT_MODELS, fetchAvailableModels, loadModelsFromServer, resolveModels } from '../src/config';

const TEST_HOME = mkdtempSync(join(tmpdir(), 'oktanaut-model-discovery-'));

function createConfig(overrides: Partial<OktanautConfig> = {}): OktanautConfig {
  return {
    samplesDir: '/tmp/samples',
    dbPath: '/tmp/oktanaut.db',
    logPath: '/tmp/oktanaut.log',
    openApiSpecs: [],
    allowedFetchDomains: ['*.okta.com'],
    models: { ...DEFAULT_MODELS },
    dataManager: {
      refreshThresholds: { sdkRepos: 0, openapi: 0, webCrawl: 0, summaries: 0 },
      autoRepairOnStartup: false,
      backgroundRefreshEnabled: false,
      healthLogRetention: 10,
    },
    clientProfile: 'claude',
    outputMode: 'pretty',
    llmBaseUrl: 'https://api.anthropic.com',
    enforcerMode: 'block',
    analyticsEnabled: false,
    ...overrides,
  };
}

describe('model discovery', () => {
  const originalFetch = globalThis.fetch;
  const savedEnv: Record<string, string | undefined> = {};

  beforeEach(() => {
    savedEnv.OKTANAUT_USER_HOME = process.env.OKTANAUT_USER_HOME;
    savedEnv.OKTANAUT_HOME_DIR = process.env.OKTANAUT_HOME_DIR;
    savedEnv.ANTHROPIC_API_KEY = process.env.ANTHROPIC_API_KEY;
    savedEnv.ANTHROPIC_AUTH_TOKEN = process.env.ANTHROPIC_AUTH_TOKEN;
    savedEnv.ANTHROPIC_BASE_URL = process.env.ANTHROPIC_BASE_URL;
    savedEnv.LLM_SERVER_URL = process.env.LLM_SERVER_URL;

    process.env.OKTANAUT_USER_HOME = TEST_HOME;
    process.env.OKTANAUT_HOME_DIR = join(TEST_HOME, '.oktanaut');
    mkdirSync(process.env.OKTANAUT_HOME_DIR, { recursive: true });

    delete process.env.ANTHROPIC_API_KEY;
    delete process.env.ANTHROPIC_AUTH_TOKEN;
    delete process.env.ANTHROPIC_BASE_URL;
    delete process.env.LLM_SERVER_URL;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;

    for (const [key, value] of Object.entries(savedEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }

    try { rmSync(TEST_HOME, { recursive: true, force: true }); } catch {}
  });

  test('fetchAvailableModels returns ids from /v1/models', async () => {
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          object: 'list',
          data: [
            { id: 'claude-4-6-sonnet', object: 'model' },
            { id: 'claude-haiku-4-5-20251001', object: 'model' },
          ],
        }),
        { status: 200 },
      )) as unknown as typeof fetch;

    const models = await fetchAvailableModels('https://example.test');
    expect(models).toEqual(['claude-4-6-sonnet', 'claude-haiku-4-5-20251001']);
  });

  test('loadModelsFromServer returns fallback when discovery fails', async () => {
    globalThis.fetch = (async () => {
      throw new Error('connect ECONNREFUSED');
    }) as unknown as typeof fetch;

    const fallback = {
      summarize: 'fallback-summarize',
      extractEdges: 'fallback-edges',
      extractPatterns: 'fallback-patterns',
      classify: 'fallback-classify',
    };

    const models = await loadModelsFromServer('https://unreachable.test', fallback);
    expect(models).toEqual(fallback);
  });

  test('resolveModels skips network discovery when no model access is configured', async () => {
    let fetchCalls = 0;
    globalThis.fetch = (async () => {
      fetchCalls++;
      return new Response('', { status: 500 });
    }) as unknown as typeof fetch;

    const config = createConfig();
    await resolveModels(config);

    expect(fetchCalls).toBe(0);
    expect(config.models).toEqual(DEFAULT_MODELS);
  });

  test('resolveModels fetches when an LLM base URL is configured', async () => {
    let requestedUrl = '';
    globalThis.fetch = (async (input: string | URL | Request) => {
      requestedUrl = String(input);
      return new Response(
        JSON.stringify({
          object: 'list',
          data: [{ id: 'claude-4-6-sonnet', object: 'model' }],
        }),
        { status: 200 },
      );
    }) as unknown as typeof fetch;

    const config = createConfig({
      llmBaseUrl: 'https://proxy.example.com',
    });

    await resolveModels(config);

    expect(requestedUrl).toBe('https://proxy.example.com/v1/models');
    expect(config.models.summarize).toBe('claude-4-6-sonnet');
    expect(config.models.classify).toBe('claude-4-6-sonnet');
  });
});
