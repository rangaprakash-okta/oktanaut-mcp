import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  ListResourcesRequestSchema,
  ReadResourceRequestSchema,
  ListPromptsRequestSchema,
  GetPromptRequestSchema,
} from '@modelcontextprotocol/sdk/types.js';
import type { OktanautConfig } from './config';
import type { DB } from './db';
import type { Logger } from './logger';
import {
  getPrompt,
  listPrompts,
  listResources,
  readResourceContent,
} from './mcp-contract';
import { TOOL_DEFINITIONS } from './tool-registry';
import { handleToolCall } from './tool-call-handler';
import type { ServerReadiness } from './server-readiness';

export interface RequestHandlerServer {
  setRequestHandler(
    schema: unknown,
    handler: (request: { params: Record<string, unknown> }) => Promise<unknown> | unknown,
  ): void;
}

interface McpHandlerDeps {
  db: DB;
  config: OktanautConfig;
  logger: Pick<Logger, 'logToolCall'>;
  skills: Map<string, string>;
  readiness: ServerReadiness;
  readyDelayMs: number;
  listResourcesFn?: typeof listResources;
  readResourceContentFn?: typeof readResourceContent;
  listPromptsFn?: typeof listPrompts;
  getPromptFn?: typeof getPrompt;
  toolDefinitions?: typeof TOOL_DEFINITIONS;
  handleToolCallFn?: typeof handleToolCall;
}

export function registerMcpHandlers(server: RequestHandlerServer, deps: McpHandlerDeps): void {
  const {
    db,
    config,
    logger,
    skills,
    readiness,
    readyDelayMs,
    listResourcesFn = listResources,
    readResourceContentFn = readResourceContent,
    listPromptsFn = listPrompts,
    getPromptFn = getPrompt,
    toolDefinitions = TOOL_DEFINITIONS,
    handleToolCallFn = handleToolCall,
  } = deps;

  server.setRequestHandler(ListResourcesRequestSchema, async () => ({
    resources: listResourcesFn(config.clientProfile),
  }));

  server.setRequestHandler(ReadResourceRequestSchema, async (request) => {
    const uri = request.params.uri as string;
    const content = readResourceContentFn(db, uri, skills, config.clientProfile);
    if (!content) {
      throw new Error(`Unknown resource: ${uri}`);
    }

    return { contents: [content] };
  });

  server.setRequestHandler(ListPromptsRequestSchema, async () => ({
    prompts: listPromptsFn(),
  }));

  server.setRequestHandler(GetPromptRequestSchema, async (request) => {
    const prompt = getPromptFn(
      request.params.name as string,
      request.params.arguments as Record<string, string | undefined> | undefined,
    );
    if (!prompt) {
      throw new Error(`Unknown prompt: ${request.params.name as string}`);
    }

    return prompt;
  });

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: toolDefinitions,
  }));

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    return handleToolCallFn(
      {
        name: request.params.name as string,
        args: request.params.arguments,
      },
      {
        db,
        config,
        logger,
        serverReady: readiness.isReady(),
        readyDelayMs,
      },
    );
  });
}
