import { describe, expect, test } from 'bun:test';
import {
  CallToolRequestSchema,
  GetPromptRequestSchema,
  ListPromptsRequestSchema,
  ListResourcesRequestSchema,
  ListToolsRequestSchema,
  ReadResourceRequestSchema,
} from '@modelcontextprotocol/sdk/types.js';
import type { OktanautConfig } from '../src/config';
import { registerMcpHandlers, type RequestHandlerServer } from '../src/mcp-handlers';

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

describe('mcp-handlers', () => {
  test('registers every MCP handler and delegates through extracted boundaries', async () => {
    const handlers = new Map<unknown, (request: { params: Record<string, unknown> }) => Promise<unknown> | unknown>();
    const server = {
      setRequestHandler(schema: unknown, handler: (request: { params: Record<string, unknown> }) => Promise<unknown> | unknown) {
        handlers.set(schema, handler);
      },
    } satisfies RequestHandlerServer;

    const toolCalls: Array<Record<string, unknown>> = [];
    let ready = false;

    registerMcpHandlers(server, {
      db: {} as Parameters<typeof registerMcpHandlers>[1]['db'],
      config: createConfig(),
      logger: {
        logToolCall: () => {},
      },
      skills: new Map([['enforcer', 'skill text']]),
      readiness: {
        isReady: () => ready,
      },
      readyDelayMs: 2_000,
      listResourcesFn: () => [
        {
          uri: 'oktanaut://fake',
          name: 'Fake Resource',
          description: 'fake',
          mimeType: 'text/plain',
        },
      ],
      readResourceContentFn: (_db, uri, skills) =>
        uri === 'oktanaut://fake'
          ? {
              uri,
              mimeType: 'text/plain',
              text: skills.get('enforcer') ?? '',
            }
          : null,
      listPromptsFn: () => [
        {
          name: 'fake-prompt',
          description: 'fake prompt',
          arguments: [],
        },
      ],
      getPromptFn: (name) =>
        name === 'fake-prompt'
          ? {
              messages: [
                {
                  role: 'user',
                  content: { type: 'text', text: 'prompt body' },
                },
              ],
            }
          : null,
      toolDefinitions: [
        {
          name: 'fake_tool',
          title: 'Fake Tool',
          description: 'fake',
          inputSchema: { type: 'object', properties: {}, required: [] },
          annotations: {
            readOnlyHint: true,
            destructiveHint: false,
            idempotentHint: true,
            openWorldHint: false,
          },
        },
      ],
      handleToolCallFn: async (request, deps) => {
        toolCalls.push({
          name: request.name,
          args: request.args,
          serverReady: deps.serverReady,
          readyDelayMs: deps.readyDelayMs,
        });
        return {
          content: [{ type: 'text', text: 'ok' }],
        };
      },
    });

    expect(handlers.size).toBe(6);
    expect(await handlers.get(ListResourcesRequestSchema)?.({ params: {} })).toEqual({
      resources: [
        {
          uri: 'oktanaut://fake',
          name: 'Fake Resource',
          description: 'fake',
          mimeType: 'text/plain',
        },
      ],
    });
    expect(await handlers.get(ReadResourceRequestSchema)?.({
      params: { uri: 'oktanaut://fake' },
    })).toEqual({
      contents: [
        {
          uri: 'oktanaut://fake',
          mimeType: 'text/plain',
          text: 'skill text',
        },
      ],
    });
    await expect(
      handlers.get(ReadResourceRequestSchema)?.({
        params: { uri: 'oktanaut://missing' },
      }) as Promise<unknown>,
    ).rejects.toThrow('Unknown resource: oktanaut://missing');

    expect(await handlers.get(ListPromptsRequestSchema)?.({ params: {} })).toEqual({
      prompts: [
        {
          name: 'fake-prompt',
          description: 'fake prompt',
          arguments: [],
        },
      ],
    });
    expect(await handlers.get(GetPromptRequestSchema)?.({
      params: { name: 'fake-prompt', arguments: {} },
    })).toEqual({
      messages: [
        {
          role: 'user',
          content: { type: 'text', text: 'prompt body' },
        },
      ],
    });
    await expect(
      handlers.get(GetPromptRequestSchema)?.({
        params: { name: 'missing-prompt', arguments: {} },
      }) as Promise<unknown>,
    ).rejects.toThrow('Unknown prompt: missing-prompt');

    expect(await handlers.get(ListToolsRequestSchema)?.({ params: {} })).toEqual({
      tools: [
        {
          name: 'fake_tool',
          title: 'Fake Tool',
          description: 'fake',
          inputSchema: { type: 'object', properties: {}, required: [] },
          annotations: {
            readOnlyHint: true,
            destructiveHint: false,
            idempotentHint: true,
            openWorldHint: false,
          },
        },
      ],
    });

    ready = false;
    expect(await handlers.get(CallToolRequestSchema)?.({
      params: { name: 'search', arguments: { query: 'users' } },
    })).toEqual({
      content: [{ type: 'text', text: 'ok' }],
    });
    ready = true;
    await handlers.get(CallToolRequestSchema)?.({
      params: { name: 'search', arguments: { query: 'users' } },
    });

    expect(toolCalls).toEqual([
      {
        name: 'search',
        args: { query: 'users' },
        serverReady: false,
        readyDelayMs: 2_000,
      },
      {
        name: 'search',
        args: { query: 'users' },
        serverReady: true,
        readyDelayMs: 2_000,
      },
    ]);
  });
});
