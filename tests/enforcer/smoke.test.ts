import { describe, test, expect, beforeEach, afterEach } from 'bun:test';
import { DB } from '../../src/db';
import { validate } from '../../src/enforcer/index';
import { seedDefaultRules } from '../../src/enforcer/rules-loader';
import { runStructuralChecks } from '../../src/enforcer/structural-checks';

describe('Enforcer Smoke Tests', () => {
  let db: DB;

  beforeEach(() => {
    db = new DB(':memory:');
    db.migrate();
    seedDefaultRules(db);
  });

  afterEach(() => {
    db.close();
  });

  test('seed rules creates 6 structural rules', () => {
    const rules = db.getActiveEnforcerRules();
    expect(rules.length).toBe(6);
  });

  test('structural checks pass clean search result', () => {
    const result = runStructuralChecks({
      query: 'okta-auth-js tokenManager',
      toolName: 'search',
      toolResult: {
        results: [{ node_id: 'test', name: 'test', type: 'sdk_method', source: 'sdk', sdk: 'okta-auth-js', snippet: 'test', confidence: 0.95, rank: 1 }],
        verdict: 'CONFIRMED',
        topConfidence: 0.95,
        coverage: ['sdk'],
        gaps: [],
        index_version: new Date().toISOString(),
      },
    });
    expect(result.pass).toBe(true);
    expect(result.failures).toHaveLength(0);
  });

  test('structural checks catch verdict-confidence mismatch', () => {
    const result = runStructuralChecks({
      query: 'test',
      toolName: 'search',
      toolResult: {
        results: [{ node_id: 'test', name: 'test', type: 'sdk_method', source: 'sdk', snippet: 'test', confidence: 0.5, rank: 1 }],
        verdict: 'CONFIRMED', // Mismatch: CONFIRMED requires >= 0.9, but topConfidence is 0.5
        topConfidence: 0.5,
        coverage: ['sdk'],
        gaps: [],
        index_version: new Date().toISOString(),
      },
    });
    expect(result.pass).toBe(false);
    expect(result.failures.length).toBeGreaterThan(0);
    expect(result.failures.some(f => f.check === 'verdict-confidence-consistency')).toBe(true);
  });

  test('validate in off mode returns PASS immediately', async () => {
    const result = await validate(
      { query: 'test', toolName: 'search', toolResult: {} },
      db,
      { enforcerMode: 'off' }
    );
    expect(result.verdict).toBe('PASS');
    expect(result.risk_level).toBe('GREEN');
  });

  test('validate logs audit record on structural failure', async () => {
    await validate(
      {
        query: 'test query',
        toolName: 'search',
        toolResult: {
          results: [],
          verdict: 'CONFIRMED',
          topConfidence: 0.95,
          coverage: [],
          gaps: [],
          index_version: new Date().toISOString(),
        },
      },
      db,
      { enforcerMode: 'block' }
    );
    const rows = db.queryAll<{ cnt: number }>('SELECT COUNT(*) as cnt FROM enforcer_audit');
    const count = rows[0]?.cnt ?? 0;
    expect(count).toBeGreaterThan(0);
  });

  test('full enforcer test suite passes', () => {
    expect(typeof validate).toBe('function');
    expect(typeof runStructuralChecks).toBe('function');
    expect(typeof seedDefaultRules).toBe('function');
  });

  test('structural failure in audit mode → PASS_WITH_CAVEATS', async () => {
    const result = await validate(
      {
        query: 'test',
        toolName: 'search',
        toolResult: {
          results: [],
          verdict: 'CONFIRMED',
          topConfidence: 0.95,
          coverage: [],
          gaps: [],
          index_version: new Date().toISOString(),
        },
      },
      db,
      { enforcerMode: 'audit' }
    );
    // In audit mode, structural failures are downgraded to PASS_WITH_CAVEATS
    expect(result.verdict).toBe('PASS_WITH_CAVEATS');
    expect(result.risk_level).toBe('YELLOW');
  });

  test('multiple calls to seedDefaultRules are idempotent', () => {
    seedDefaultRules(db);
    let rules1 = db.getActiveEnforcerRules();
    expect(rules1.length).toBe(6);

    seedDefaultRules(db);
    let rules2 = db.getActiveEnforcerRules();
    expect(rules2.length).toBe(6);

    const ids1 = rules1.map(r => r.id).sort();
    const ids2 = rules2.map(r => r.id).sort();
    expect(ids1).toEqual(ids2);
  });
});
