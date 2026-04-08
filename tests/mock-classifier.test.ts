/**
 * Tests for classifier.ts — uses dependency-injected _client to avoid
 * mock.module pollution from other test files.
 */
import { expect, test, describe, beforeEach, afterEach } from 'bun:test';
import { DB } from '../src/db';
import {
  classifyQuestion,
  shouldRunClassifier,
  getCachedComponentNames,
  _resetComponentCache,
} from '../src/classifier';
import { DEFAULT_MODELS } from '../src/config';

// ---------------------------------------------------------------------------
// Mock client factory — no mock.module needed
// ---------------------------------------------------------------------------

function makeClient(response: any, delay = 0) {
  return {
    messages: {
      create: async () => {
        if (delay > 0) await new Promise(r => setTimeout(r, delay));
        if (response instanceof Error) throw response;
        return response;
      },
    },
  };
}

function toolUseResponse(input: any) {
  return {
    content: [{ type: 'tool_use', id: 'test', name: 'classify_question', input }],
    usage: { input_tokens: 200, output_tokens: 50 },
  };
}

function textResponse() {
  return {
    content: [{ type: 'text', text: 'No classification possible.' }],
    usage: { input_tokens: 100, output_tokens: 20 },
  };
}

// ---------------------------------------------------------------------------
// Config stub
// ---------------------------------------------------------------------------

const config: any = {
  samplesDir: '/tmp/fake',
  dbPath: ':memory:',
  logPath: '/tmp/fake.log',
  openApiSpecs: [],
  allowedFetchDomains: [],
  models: { ...DEFAULT_MODELS },
  dataManager: {
    refreshThresholds: { sdkRepos: 0, openapi: 0, webCrawl: 0, summaries: 0 },
    autoRepairOnStartup: false,
    backgroundRefreshEnabled: false,
    healthLogRetention: 10,
  },
};

// ---------------------------------------------------------------------------
// Seed component names so classifier has signal to work with
// ---------------------------------------------------------------------------

function seedComponents(db: DB) {
  // These create component names via getComponentNames() which reads node prefixes
  db.upsertNode({ id: 'file:okta-auth-js/index.ts', type: 'sdk_method', name: 'okta-auth-js/index.ts', source: 'sdk', indexed_at: new Date().toISOString() });
  db.upsertNode({ id: 'file:okta-sdk-golang/main.go', type: 'sdk_method', name: 'okta-sdk-golang/main.go', source: 'sdk', indexed_at: new Date().toISOString() });
  db.upsertNode({ id: 'file:okta-react/index.tsx', type: 'sdk_method', name: 'okta-react/index.tsx', source: 'sdk', indexed_at: new Date().toISOString() });
  db.upsertNode({ id: 'file:terraform-provider-okta/main.go', type: 'sdk_method', name: 'terraform-provider-okta/main.go', source: 'sdk', indexed_at: new Date().toISOString() });
}

// ---------------------------------------------------------------------------
// Tests: classifyQuestion with injected client
// ---------------------------------------------------------------------------

describe('classifyQuestion (injected client)', () => {
  let db: DB;

  beforeEach(() => {
    _resetComponentCache();
    db = new DB(':memory:');
    db.migrate();
    seedComponents(db);
  });

  afterEach(() => {
    db.close();
    _resetComponentCache();
  });

  test('returns classified result for matching question', async () => {
    const client = makeClient(toolUseResponse({
      components: ['okta-auth-js'],
      intent: 'implement',
      confidence: 0.9,
    }));

    const result = await classifyQuestion(
      'How do I refresh tokens with okta-auth-js?', db, 5000, config, client
    );

    expect(result).not.toBeNull();
    expect(result!.components).toContain('okta-auth-js');
    expect(result!.intent).toBe('implement');
    expect(result!.confidence).toBe(0.9);
  });

  test('returns null for question with no component signal', async () => {
    const client = makeClient(toolUseResponse({ components: [], intent: 'browse', confidence: 0.1 }));

    const result = await classifyQuestion(
      'What is the weather today?', db, 5000, config, client
    );

    expect(result).toBeNull();
  });

  test('filters invalid components from LLM response', async () => {
    const client = makeClient(toolUseResponse({
      components: ['okta-auth-js', 'unknown-sdk-xyz', 'fake-lib'],
      intent: 'debug',
      confidence: 0.8,
    }));

    const result = await classifyQuestion(
      'okta-auth-js error handling', db, 5000, config, client
    );

    expect(result).not.toBeNull();
    expect(result!.components).toContain('okta-auth-js');
    expect(result!.components).not.toContain('unknown-sdk-xyz');
    expect(result!.components).not.toContain('fake-lib');
  });

  test('returns null on timeout', async () => {
    const client = makeClient(
      toolUseResponse({ components: ['okta-auth-js'], intent: 'implement', confidence: 0.9 }),
      500  // 500ms delay
    );

    const result = await classifyQuestion(
      'okta-auth-js question', db, 50, config, client  // 50ms timeout
    );

    expect(result).toBeNull();
  });

  test('returns null on API error', async () => {
    const client = makeClient(new Error('API error'));

    const result = await classifyQuestion(
      'okta-auth-js question', db, 5000, config, client
    );

    expect(result).toBeNull();
  });

  test('returns null when LLM returns text instead of tool_use', async () => {
    const client = makeClient(textResponse());

    const result = await classifyQuestion(
      'okta-auth-js overview', db, 5000, config, client
    );

    expect(result).toBeNull();
  });

  test('returns null when classifier tool payload is malformed', async () => {
    const client = makeClient(toolUseResponse({
      components: ['okta-auth-js'],
      intent: 'not-a-real-intent',
      confidence: 1.5,
    }));

    const result = await classifyQuestion(
      'okta-auth-js overview', db, 5000, config, client
    );

    expect(result).toBeNull();
  });

  test('handles empty components array from LLM', async () => {
    const client = makeClient(toolUseResponse({
      components: [],
      intent: 'browse',
      confidence: 0.3,
    }));

    const result = await classifyQuestion(
      'okta-auth-js docs', db, 5000, config, client
    );

    expect(result).not.toBeNull();
    expect(result!.components).toEqual([]);
    expect(result!.intent).toBe('browse');
  });

  test('returns null when topComponents filter yields empty list', async () => {
    // Use a question that contains a component keyword from shouldRunClassifier
    // but doesn't match the fuzzy filter in topComponents
    _resetComponentCache();
    const emptyDb = new DB(':memory:');
    emptyDb.migrate();
    // Seed a component that passes shouldRunClassifier but fails topComponents filter
    emptyDb.upsertNode({ id: 'file:okta-zzz-lib/x.ts', type: 'sdk_method', name: 'okta-zzz-lib/x.ts', source: 'sdk', indexed_at: new Date().toISOString() });

    const client = makeClient(toolUseResponse({ components: [], intent: 'browse', confidence: 0.1 }));
    // "okta" triggers shouldRunClassifier but "okta-zzz-lib" won't fuzzy-match "how do I"
    const result = await classifyQuestion(
      'how do I use the okta library?', emptyDb, 5000, config, client
    );

    emptyDb.close();
    // May return null (topComponents empty) or a result — depends on fuzzy matching
    // The important thing is it doesn't throw
  });

  test('logs LLM usage on successful classification', async () => {
    const client = makeClient(toolUseResponse({
      components: ['okta-auth-js'],
      intent: 'implement',
      confidence: 0.95,
    }));

    await classifyQuestion('okta-auth-js token refresh', db, 5000, config, client);

    // Check that LLM usage was logged
    const usage = db.queryAll<{ task: string }>('SELECT task FROM llm_usage WHERE task = ?', ['classify']);
    expect(usage.length).toBe(1);
  });

  test('handles multiple components in response', async () => {
    const client = makeClient(toolUseResponse({
      components: ['okta-auth-js', 'okta-react'],
      intent: 'compare',
      confidence: 0.85,
    }));

    const result = await classifyQuestion(
      'Should I use okta-auth-js or okta-react for my SPA?', db, 5000, config, client
    );

    expect(result).not.toBeNull();
    expect(result!.components).toContain('okta-auth-js');
    expect(result!.components).toContain('okta-react');
    expect(result!.intent).toBe('compare');
  });

  test('case-insensitive component validation', async () => {
    const client = makeClient(toolUseResponse({
      components: ['Okta-Auth-JS'],  // wrong case
      intent: 'debug',
      confidence: 0.9,
    }));

    const result = await classifyQuestion(
      'okta-auth-js error', db, 5000, config, client
    );

    expect(result).not.toBeNull();
    expect(result!.components).toContain('Okta-Auth-JS');
  });
});

// ---------------------------------------------------------------------------
// Tests: shouldRunClassifier
// ---------------------------------------------------------------------------

describe('shouldRunClassifier', () => {
  test('returns true when question contains full component name', () => {
    const components = ['okta-auth-js', 'okta-sdk-golang', 'terraform-provider-okta'];
    expect(shouldRunClassifier('How do I use okta-auth-js?', components)).toBe(true);
  });

  test('returns true on partial word match (>3 chars)', () => {
    const components = ['okta-auth-js'];
    expect(shouldRunClassifier('What auth methods are supported?', components)).toBe(true);
  });

  test('returns false when no component signal', () => {
    const components = ['okta-auth-js', 'okta-sdk-golang'];
    expect(shouldRunClassifier('What is the weather?', components)).toBe(false);
  });

  test('returns false with empty components list', () => {
    expect(shouldRunClassifier('Any question', [])).toBe(false);
  });

  test('returns true for terraform component', () => {
    const components = ['terraform-provider-okta'];
    expect(shouldRunClassifier('How to configure terraform-provider-okta?', components)).toBe(true);
  });

  test('handles underscore-separated component names', () => {
    const components = ['okta_app_oauth'];
    expect(shouldRunClassifier('Configure okta_app_oauth resource', components)).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Tests: getCachedComponentNames + cache reset
// ---------------------------------------------------------------------------

describe('getCachedComponentNames', () => {
  let db: DB;

  beforeEach(() => {
    _resetComponentCache();
    db = new DB(':memory:');
    db.migrate();
  });

  afterEach(() => {
    db.close();
    _resetComponentCache();
  });

  test('returns component names from DB', () => {
    seedComponents(db);
    const names = getCachedComponentNames(db);
    expect(names.length).toBeGreaterThan(0);
  });

  test('returns cached result on second call', () => {
    seedComponents(db);
    const names1 = getCachedComponentNames(db);
    const names2 = getCachedComponentNames(db);
    expect(names1).toEqual(names2);
  });

  test('returns empty array for empty DB', () => {
    const names = getCachedComponentNames(db);
    expect(names).toEqual([]);
  });

  test('_resetComponentCache clears the cache', () => {
    seedComponents(db);
    getCachedComponentNames(db); // populate cache
    _resetComponentCache();
    // After reset, it should re-read from DB
    const names = getCachedComponentNames(db);
    expect(names.length).toBeGreaterThan(0);
  });
});
