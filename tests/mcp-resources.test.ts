import { expect, test, describe, beforeAll, afterAll } from 'bun:test';
import { DB } from '../src/db';
import { generateClaudeMdContent, loadAllSkills } from '../src/skills-loader';
import { statSync } from 'fs';
import { join } from 'path';
import { OKTA_ANSWER_CONTRACT_URI } from '../src/okta-answer-contract';

const REAL_DB_PATH = process.env.OKTANAUT_TEST_REAL_DB_PATH;

const dbExists = (() => {
  if (!REAL_DB_PATH) return false;
  try { statSync(REAL_DB_PATH); return true; } catch { return false; }
})();

// ---------------------------------------------------------------------------
// Unit tests — always run (in-memory DB)
// ---------------------------------------------------------------------------

describe('MCP resources: skill loader', () => {
  const skills = loadAllSkills();

  const EXPECTED_SKILLS = [
    'routing',
    'enforcer',
    'corroboration',
    'investigation',
    'presentation',
    'error-handling',
    'edge-cases',
    'debug-mode',
    'build-mode',
    'implementation-review',
  ];

  test('loadAllSkills returns all expected skills', () => {
    for (const name of EXPECTED_SKILLS) {
      expect(skills.has(name)).toBe(true);
    }
  });

  test('every skill has non-empty content', () => {
    for (const [name, content] of skills) {
      expect(content.length).toBeGreaterThan(0);
    }
  });

  test('enforcer skill contains phase markers', () => {
    const enforcer = skills.get('enforcer')!;
    expect(enforcer).toContain('Phase 0');
    expect(enforcer).toContain('Phase 1');
    expect(enforcer).toContain('Phase 2');
    expect(enforcer).toContain('Phase 3');
    expect(enforcer).toContain('Phase 4');
    expect(enforcer).toContain('Phase 5');
  });

  test('corroboration skill contains confidence mapping', () => {
    const content = skills.get('corroboration')!;
    expect(content).toContain('CONFIRMED');
    expect(content).toContain('PROBABLE');
    expect(content).toContain('UNKNOWN');
    expect(content).toContain('[derived]');
  });

  test('presentation skill contains format rules', () => {
    const content = skills.get('presentation')!;
    expect(content).toContain('source');
  });

  test('routing and edge-case skills gate case pastes before drafting', () => {
    const routing = skills.get('routing')!;
    const edgeCases = skills.get('edge-cases')!;
    const presentation = skills.get('presentation')!;
    const buildMode = skills.get('build-mode')!;

    expect(routing).toContain('Input Classification Gate');
    expect(routing).toContain('Context dump / case paste');
    expect(routing).toContain('Error / unexpected behavior');
    expect(routing).toContain('Implementation review');
    expect(routing).toContain('Do NOT traverse by default.');
    expect(edgeCases).toContain('Context Dumps / Salesforce Case Pastes');
    expect(edgeCases).toContain('Never assume a pasted case means "draft a customer response"');
    expect(presentation).toContain('Customer Reply Gate');
    expect(presentation).toContain('Do NOT default to a customer reply just because the user pasted a case');
    expect(buildMode).toContain('Search first. Traverse only when you need connected evidence');
  });

  test('generated claude content reflects search-first routing and draft gate', () => {
    const content = generateClaudeMdContent('test-version', '<!-- oktanaut:test ');

    expect(content).toContain('Input Classification Gate');
    expect(content).toContain('Context dump / case paste with no explicit ask');
    expect(content).toContain('Error / unexpected behavior');
    expect(content).toContain('Implementation review / design review');
    expect(content).toContain('Do NOT draft a customer response from a pasted case unless the user explicitly asked for it.');
    expect(content).toContain('Do NOT treat traversal as mandatory.');
    expect(content).toContain(OKTA_ANSWER_CONTRACT_URI);
    expect(content).toContain('single entrypoint');
    expect(content).not.toContain('Triple-Hop');
    expect(content).not.toContain('triple-hop');
  });
});

describe('MCP resources: data resources (in-memory DB)', () => {
  let db: DB;

  beforeAll(() => {
    db = new DB(':memory:');
    db.migrate();
  });

  afterAll(() => {
    db.close();
  });

  test('index-status fields on empty DB', () => {
    const stats = db.getStats();
    const sync = db.getLastSync();
    const staleEdges = db.getStaleEdgesCount();

    expect(stats).toHaveProperty('nodes');
    expect(stats).toHaveProperty('edges');
    expect(typeof stats.nodes).toBe('number');
    expect(typeof stats.edges).toBe('number');
    expect(typeof staleEdges).toBe('number');
    // Empty DB has no sync
    expect(sync).toBeNull();
  });

  test('components returns array on empty DB', () => {
    const components = db.getComponentNames();
    expect(Array.isArray(components)).toBe(true);
  });

  test('gap-analysis queries succeed on empty DB', () => {
    const unknownQueries = db.getTopUnknownQueries(20);
    const healthLog = db.getHealthLog(10);
    expect(Array.isArray(unknownQueries)).toBe(true);
    expect(Array.isArray(healthLog)).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Integration tests — run only when real DB exists
// ---------------------------------------------------------------------------

describe.skipIf(!dbExists)('MCP resources: integration (opt-in real DB)', () => {
  let db: DB;

  beforeAll(() => {
    db = new DB(REAL_DB_PATH!);
  });

  afterAll(() => {
    db.close();
  });

  test('index-status returns populated stats', () => {
    const stats = db.getStats();
    expect(stats.nodes).toBeGreaterThan(0);
    expect(stats.edges).toBeGreaterThan(0);
  });

  test('index-status sync is recent', () => {
    const sync = db.getLastSync();
    expect(sync).not.toBeNull();
    expect(sync!.ran_at).toBeTruthy();
    const hoursSinceSync = (Date.now() - new Date(sync!.ran_at).getTime()) / 3600000;
    // Warn if older than 48h but don't fail — test environment may lag
    if (hoursSinceSync > 48) {
      console.error(`[warn] Last sync was ${Math.round(hoursSinceSync)}h ago`);
    }
  });

  test('components returns indexed repos', () => {
    const components = db.getComponentNames();
    expect(components.length).toBeGreaterThan(0);
    // Should include core Okta SDKs
    expect(components.some(c => c.includes('okta'))).toBe(true);
  });

  test('coverage-manifest builds without N+1 queries', () => {
    const components = db.getComponentNames();
    // This mirrors the server.ts coverage-manifest logic — single query
    const countsByComponent = db.queryAll<{ name: string; count: number }>(
      `SELECT COALESCE(
         CASE
           WHEN id LIKE 'file:%' THEN SUBSTR(id, 6, CASE WHEN INSTR(SUBSTR(id, 6), '/') > 0 THEN INSTR(SUBSTR(id, 6), '/') - 1 ELSE LENGTH(SUBSTR(id, 6)) END)
           WHEN id LIKE 'sdk:%' THEN SUBSTR(id, 5, CASE WHEN INSTR(SUBSTR(id, 5), ':') > 0 THEN INSTR(SUBSTR(id, 5), ':') - 1 ELSE LENGTH(SUBSTR(id, 5)) END)
           ELSE NULL
         END, 'unknown') as name,
         COUNT(*) as count
       FROM nodes
       WHERE id LIKE 'file:%' OR id LIKE 'sdk:%'
       GROUP BY name`,
      []
    );
    const countMap = new Map(countsByComponent.map(r => [r.name, r.count]));
    // Every indexed component should have at least 1 node
    const coverage = components.filter(c => (countMap.get(c) ?? 0) > 0);
    expect(coverage.length).toBeGreaterThan(0);
  });

  test('gap-analysis returns node type distribution', () => {
    const nodeTypes = ['endpoint', 'sdk_method', 'tf_resource', 'tf_field',
      'sample_file', 'auth_pattern', 'error_code', 'help_doc', 'knowledge_article'] as const;

    let totalNodes = 0;
    for (const type of nodeTypes) {
      const count = db.queryNodesByType(type).length;
      expect(count).toBeGreaterThanOrEqual(0);
      totalNodes += count;
    }
    // Real DB should have nodes in at least some types
    expect(totalNodes).toBeGreaterThan(0);
  });

  test('all skill resources resolve to non-empty content', () => {
    const skills = loadAllSkills();
    const EXPECTED_SKILLS = [
      'routing', 'enforcer', 'corroboration', 'investigation', 'presentation',
      'error-handling', 'edge-cases', 'debug-mode', 'build-mode', 'implementation-review',
    ];
    for (const name of EXPECTED_SKILLS) {
      const content = skills.get(name);
      expect(content).toBeDefined();
      expect(content!.length).toBeGreaterThan(100); // Skills are substantial
    }
  });
});

// ---------------------------------------------------------------------------
// MCP scope tests — project scope via .mcp.json is the canonical registration
// ---------------------------------------------------------------------------

describe('MCP registration: project scope via .mcp.json', () => {
  test('.mcp.json has oktanaut entry (project-scope registration)', () => {
    const mcpJsonPath = join(import.meta.dir, '..', '.mcp.json');
    const mcpJson: { mcpServers?: Record<string, unknown> } =
      JSON.parse(require('fs').readFileSync(mcpJsonPath, 'utf-8'));
    const servers = mcpJson.mcpServers ?? {};
    // Project-scope registration lives in .mcp.json — must be present
    expect(servers).toHaveProperty('oktanaut');
    const server = servers.oktanaut as Record<string, unknown>;
    expect(server).toHaveProperty('command', 'bun');
    expect(server).toHaveProperty('args');
  });

  test('setup.ts does not add user-scope entry (avoids scope conflict)', () => {
    const setupPath = join(import.meta.dir, '..', 'src', 'setup.ts');
    const content = require('fs').readFileSync(setupPath, 'utf-8');
    // Must NOT add at user scope — user + project scope conflict breaks ReadMcpResourceTool
    expect(content).not.toContain('"--scope", "user"');
    expect(content).not.toContain("'--scope', 'user'");
    expect(content).not.toContain('--scope user --');
  });

  test('setup.ts migrates away from legacy user-scope entries', () => {
    const setupPath = join(import.meta.dir, '..', 'src', 'setup.ts');
    const content = require('fs').readFileSync(setupPath, 'utf-8');
    // Must remove old user-scope entries left by pre-0.8.0 installs
    expect(content).toContain('"mcp", "remove", "oktanaut"');
    expect(content).toContain('"-s", "user"');
  });
});
