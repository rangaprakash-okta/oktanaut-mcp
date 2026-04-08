import { describe, expect, test } from 'bun:test';
import type { OktanautConfig } from '../src/config';
import { OktanautError } from '../src/errors';
import { handleToolCall } from '../src/tool-call-handler';
import type { EnforcerResult } from '../src/enforcer/types';
import type { ToolCallLog } from '../src/logger';

function createConfig(overrides: Partial<OktanautConfig> = {}): OktanautConfig {
  return {
    samplesDir: '/tmp/samples',
    dbPath: '/tmp/test.db',
    logPath: '/tmp/oktanaut.log',
    openApiSpecs: [],
    allowedFetchDomains: ['developer.okta.com'],
    models: {
      summarize: 'test-summarize',
      extractEdges: 'test-edges',
      extractPatterns: 'test-patterns',
      classify: 'test-classify',
    },
    dataManager: {
      refreshThresholds: {
        sdkRepos: 0,
        openapi: 0,
        webCrawl: 0,
        summaries: 0,
      },
      autoRepairOnStartup: false,
      backgroundRefreshEnabled: false,
      healthLogRetention: 100,
    },
    clientProfile: 'claude',
    outputMode: 'pretty',
    llmBaseUrl: 'https://api.anthropic.com',
    enforcerMode: 'block',
    analyticsEnabled: true,
    ...overrides,
  };
}

function createDeps(overrides: Partial<Parameters<typeof handleToolCall>[1]> = {}) {
  const logs: Array<Record<string, unknown>> = [];

  return {
    deps: {
      db: {} as Parameters<typeof handleToolCall>[1]['db'],
      config: createConfig(),
      logger: {
        logToolCall(entry: Omit<ToolCallLog, 'ts'>) {
          logs.push(entry as Record<string, unknown>);
        },
      },
      serverReady: true,
      readyDelayMs: 2000,
      checkAndRefreshFn: () => {},
      ...overrides,
    },
    logs,
  };
}

describe('tool-call-handler', () => {
  test('returns loading envelope before server is ready', async () => {
    let executeCalled = false;
    const { deps } = createDeps({
      serverReady: false,
      executeToolFn: async () => {
        executeCalled = true;
        return { result: null, classifierResult: null };
      },
    });

    const response = await handleToolCall(
      { name: 'search', args: { query: 'users' } },
      deps,
    );

    expect(executeCalled).toBe(false);
    expect(response.isError).toBeUndefined();
    const payload = JSON.parse(response.content[0].text);
    expect(payload.status).toBe('loading');
    expect(payload.code).toBe('SERVER_INITIALIZING');
  });

  test('formats successful tool results and logs metrics', async () => {
    const { deps, logs } = createDeps({
      config: createConfig({ enforcerMode: 'off' }),
      executeToolFn: async () => ({
        result: {
          results: [
            {
              node_id: 'node_1',
              name: 'okta/users/list',
              type: 'api_operation',
              source: 'spec',
              snippet: 'List users',
              confidence: 0.95,
              rank: 1,
            },
          ],
          verdict: 'CONFIRMED',
          topConfidence: 0.95,
          coverage: ['spec'],
          gaps: [],
          index_version: '2026-03-28',
          explain: {
            classifier: null,
            tier_breakdown: [],
            blend_weights: { tier1: 1, tier2: 0 },
            gaps: [],
          },
        },
        classifierResult: null,
      }),
    });

    const response = await handleToolCall(
      { name: 'search', args: { query: 'list users' } },
      deps,
    );

    expect(response.isError).toBeUndefined();
    expect(response.content[0].text).toContain('✅ CONFIRMED');
    expect(response.content[0].text).toContain('1 result');
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({
      tool: 'search',
      verdict: 'CONFIRMED',
      edges_found: 1,
    });
  });

  test('returns blocked response when enforcer fails', async () => {
    const enforcerResult: EnforcerResult = {
      verdict: 'FAIL',
      risk_level: 'RED',
      failures: [
        { check: 'no-results', detail: 'No results', severity: 'warning' },
      ],
      caveats: [],
      confidence_in_validation: 1,
      audit_id: 7,
    };
    const { deps, logs } = createDeps({
      executeToolFn: async () => ({
        result: {
          results: [],
          verdict: 'UNKNOWN',
          topConfidence: 0,
          coverage: [],
          gaps: [],
          index_version: '2026-03-28',
          explain: {
            classifier: null,
            tier_breakdown: [],
            blend_weights: { tier1: 1, tier2: 0 },
            gaps: [],
          },
        },
        classifierResult: null,
      }),
      validateFn: async () => enforcerResult,
      handleEnforcerBlockFn: () => ({
        verdict: 'ENFORCER_BLOCKED',
        code: 'ENFORCER_BLOCKED',
        retryable: false,
        error: {
          category: 'NO_DATA',
          title: 'Feature not found',
          reason: 'No data',
          severity: 'info',
        },
        escalation: {
          type: 'manual_verification',
          steps: ['Check docs'],
        },
        customer_guidance: {
          tone: 'helpful_honest',
          script: 'Let me verify.',
        },
        context: {
          original_query: 'missing feature',
          tool: 'search',
          index_version: '2026-03-28',
        },
      }),
    });

    const response = await handleToolCall(
      { name: 'search', args: { query: 'missing feature' } },
      deps,
    );

    expect(response.isError).toBe(true);
    const payload = JSON.parse(response.content[0].text);
    expect(payload.verdict).toBe('ENFORCER_BLOCKED');
    expect(payload.code).toBe('ENFORCER_BLOCKED');
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({
      tool: 'search',
      verdict: 'ENFORCER_BLOCKED',
    });
  });

  test('returns structured JSON payloads in json output mode', async () => {
    const { deps } = createDeps({
      config: createConfig({ enforcerMode: 'off', clientProfile: 'codex', outputMode: 'json' }),
      executeToolFn: async () => ({
        result: {
          verdict: 'CONFIRMED',
          value: 42,
        },
        classifierResult: null,
      }),
    });

    const response = await handleToolCall(
      { name: 'search', args: { query: 'answer' } },
      deps,
    );

    expect(response.isError).toBeUndefined();
    expect(JSON.parse(response.content[0].text)).toEqual({
      verdict: 'CONFIRMED',
      value: 42,
    });
  });

  test('attaches enforcer caveats to successful formatted output', async () => {
    const { deps } = createDeps({
      executeToolFn: async () => ({
        result: {
          results: [
            {
              node_id: 'node_1',
              name: 'okta/users/list',
              type: 'api_operation',
              source: 'spec',
              snippet: 'List users',
              confidence: 0.95,
              rank: 1,
            },
          ],
          verdict: 'CONFIRMED',
          topConfidence: 0.95,
          coverage: ['spec'],
          gaps: [],
          index_version: '2026-03-28',
          explain: {
            classifier: null,
            tier_breakdown: [],
            blend_weights: { tier1: 1, tier2: 0 },
            gaps: [],
          },
        },
        classifierResult: null,
      }),
      validateFn: async () => ({
        verdict: 'PASS_WITH_CAVEATS',
        risk_level: 'YELLOW',
        failures: [],
        caveats: [
          { type: 'deprecated', message: 'This API is deprecated' },
        ],
        confidence_in_validation: 1,
      }),
    });

    const response = await handleToolCall(
      { name: 'search', args: { query: 'list users' } },
      deps,
    );

    expect(response.content[0].text).toContain('⚠️ Enforcer: YELLOW');
    expect(response.content[0].text).toContain('This API is deprecated');
  });

  test('returns machine-readable error envelope on execution failure', async () => {
    const { deps, logs } = createDeps({
      executeToolFn: async () => {
        throw new OktanautError('UPSTREAM_TIMEOUT', 'Timed out', {
          publicMessage: 'Request timed out.',
          verdict: 'TIMEOUT',
        });
      },
    });

    const response = await handleToolCall(
      { name: 'search', args: undefined },
      deps,
    );

    expect(response.isError).toBe(true);
    const payload = JSON.parse(response.content[0].text);
    expect(payload.verdict).toBe('TIMEOUT');
    expect(payload.code).toBe('UPSTREAM_TIMEOUT');
    expect(payload.retryable).toBe(true);
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({
      tool: 'search',
      input: '{}',
      verdict: 'TIMEOUT',
    });
  });
});
