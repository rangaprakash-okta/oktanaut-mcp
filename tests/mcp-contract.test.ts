import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import type { OktanautConfig } from '../src/config';
import { DB } from '../src/db';
import {
  EXPOSED_SKILL_NAMES,
  getPrompt,
  listPrompts,
  listResources,
  readResourceContent,
} from '../src/mcp-contract';
import { OKTA_ANSWER_CONTRACT_URI } from '../src/okta-answer-contract';
import { loadAllSkills } from '../src/skills-loader';
import { executeTool, TOOL_DEFINITIONS } from '../src/tool-registry';

const TEST_CONFIG: OktanautConfig = {
  samplesDir: '/tmp',
  dbPath: ':memory:',
  logPath: '/tmp/oktanaut-test.log',
  openApiSpecs: [],
  allowedFetchDomains: ['*.okta.com', 'github.com/okta/*'],
  models: {
    summarize: 'test-model',
    extractEdges: 'test-model',
    extractPatterns: 'test-model',
    classify: 'test-model',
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
    healthLogRetention: 10,
  },
  clientProfile: 'claude',
  outputMode: 'pretty',
  llmBaseUrl: 'https://api.anthropic.com',
  enforcerMode: 'off',
  analyticsEnabled: false,
};

describe('MCP contract hardening', () => {
  let db: DB;
  let skills: Map<string, string>;

  beforeEach(() => {
    db = new DB(':memory:');
    db.migrate();
    skills = loadAllSkills();
  });

  afterEach(() => {
    db.close();
  });

  test('listed resources are unique and readable', () => {
    const resources = listResources();
    const uris = resources.map((resource) => resource.uri);

    expect(new Set(uris).size).toBe(uris.length);

    for (const resource of resources) {
      const content = readResourceContent(db, resource.uri, skills);
      expect(content).not.toBeNull();
      expect(content!.uri).toBe(resource.uri);
      expect(content!.mimeType).toBe(resource.mimeType);
    }
  });

  test('exposed skill resources map to loaded skill content', () => {
    for (const skillName of EXPOSED_SKILL_NAMES) {
      const content = readResourceContent(db, `oktanaut://skill/${skillName}`, skills);
      expect(content).not.toBeNull();
      expect(content!.text.length).toBeGreaterThan(0);
    }
  });

  test('index-status keeps zero-hour sync freshness instead of null', () => {
    db.writeSyncLog({ type: 'test-sync' });

    const content = readResourceContent(db, 'oktanaut://index-status', skills);
    const payload = JSON.parse(content!.text) as { hours_since_sync: number | null; stale: boolean };

    expect(payload.hours_since_sync).toBe(0);
    expect(payload.stale).toBe(false);
  });

  test('guide resource reflects search-first routing and case intent gating', () => {
    const content = readResourceContent(db, 'oktanaut://guide', skills);

    expect(content).not.toBeNull();
    expect(content!.text).toContain('Input Classification Gate');
    expect(content!.text).toContain('Error / unexpected behavior');
    expect(content!.text).toContain('Implementation review / design review');
    expect(content!.text).toContain('Default = search() first unless a stronger first tool is obvious.');
    expect(content!.text).toContain('Do NOT draft a customer response from a pasted case unless the user explicitly asked for that output.');
    expect(content!.text).toContain(OKTA_ANSWER_CONTRACT_URI);
    expect(content!.text).toContain('targeted traverse()');
    expect(content!.text).not.toContain('triple-hop');
  });

  test('answer contract resource is listed and readable', () => {
    const listed = listResources().find((resource) => resource.uri === OKTA_ANSWER_CONTRACT_URI);
    expect(listed).toBeDefined();

    const content = readResourceContent(db, OKTA_ANSWER_CONTRACT_URI, skills);
    expect(content).not.toBeNull();
    expect(content!.text).toContain('single entrypoint');
    expect(content!.text).toContain('What to Do');
    expect(content!.text).toContain('metadata footer');
    expect(content!.text).toContain('investigation, corroboration, enforcer, and presentation');
  });

  test('generic resource listing excludes Claude-only resources', () => {
    const resources = listResources('generic');

    expect(resources.some((resource) => resource.uri === 'oktanaut://guide')).toBe(false);
    expect(resources.some((resource) => resource.uri === OKTA_ANSWER_CONTRACT_URI)).toBe(false);
  });

  test('generic resource reads ignore Claude-only URIs', () => {
    expect(readResourceContent(db, 'oktanaut://guide', skills, 'generic')).toBeNull();
    expect(readResourceContent(db, OKTA_ANSWER_CONTRACT_URI, skills, 'generic')).toBeNull();
  });

  test('all listed prompts build into non-empty user messages', () => {
    for (const prompt of listPrompts()) {
      const promptArgs = Object.fromEntries(prompt.arguments.map((arg) => [arg.name, `example-${arg.name}`]));
      const built = getPrompt(prompt.name, promptArgs);

      expect(built).not.toBeNull();
      expect(built!.messages).toHaveLength(1);
      expect(built!.messages[0].role).toBe('user');
      expect(built!.messages[0].content.type).toBe('text');
      expect(built!.messages[0].content.text.length).toBeGreaterThan(0);
    }
  });

  test('tool definitions are unique and search advertises every accepted node type', () => {
    const toolNames = TOOL_DEFINITIONS.map((tool) => tool.name);
    expect(new Set(toolNames).size).toBe(toolNames.length);

    const searchTool = TOOL_DEFINITIONS.find((tool) => tool.name === 'search');
    expect(searchTool).toBeDefined();

    const schema = searchTool!.inputSchema as {
      properties?: {
        node_types?: {
          items?: {
            enum?: string[];
          };
        };
      };
    };
    const nodeTypes = schema.properties?.node_types?.items?.enum ?? [];

    expect(nodeTypes).toContain('auth_type');
    expect(nodeTypes).toContain('knowledge_article');
  });

  test('tool registry executes listed session_start definition', async () => {
    const execution = await executeTool('session_start', undefined, { db, config: TEST_CONFIG });
    const result = execution.result as { db_stats: { nodes: number }; stale: boolean };

    expect(execution.classifierResult).toBeNull();
    expect(result.db_stats.nodes).toBe(0);
    expect(typeof result.stale).toBe('boolean');
  });
});
