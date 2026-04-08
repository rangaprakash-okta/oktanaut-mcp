/**
 * Tests for enforcer/index.ts — Main orchestrator that wires structural checks
 * and fail responses together (no LLM).
 *
 * Test cases:
 * 1. Mode 'off': returns PASS/GREEN immediately
 * 2. Structural fail: bad verdict → FAIL/RED, audit logged
 * 3. Structural pass: clean search result → PASS/GREEN
 * 4. Structural pass with caveats: stale index → PASS_WITH_CAVEATS/YELLOW
 * 5. Audit mode: structural FAIL → converted to PASS_WITH_CAVEATS with enforcer_degraded caveat
 * 6. Audit ID returned: every result has audit_id set
 */

import { expect, test, describe, beforeEach, afterEach } from 'bun:test';
import { validate } from '../../src/enforcer/index';
import type { ValidationInput } from '../../src/enforcer/types';
import type { EnforcerConfig } from '../../src/enforcer/index';
import { DB } from '../../src/db';

describe('Enforcer Orchestrator (index.ts)', () => {
  let db: DB;
  let config: EnforcerConfig;

  beforeEach(() => {
    db = new DB(':memory:');
    db.migrate();

    config = {
      enforcerMode: 'block',
    };
  });

  afterEach(() => {
    db.close();
  });

  describe('Feature flag: mode off', () => {
    test('returns PASS/GREEN immediately', async () => {
      const input: ValidationInput = {
        query: 'Does User have email?',
        toolName: 'search',
        toolResult: {
          verdict: 'UNKNOWN', // Invalid, but won't be checked
          results: [],
        },
      };

      const offConfig: EnforcerConfig = {
        ...config,
        enforcerMode: 'off',
      };

      const result = await validate(input, db, offConfig);

      expect(result.verdict).toBe('PASS');
      expect(result.risk_level).toBe('GREEN');
      expect(result.failures).toHaveLength(0);
      expect(result.confidence_in_validation).toBe(1.0);
    });

    test('off mode returns audit_id', async () => {
      const input: ValidationInput = {
        query: 'test',
        toolName: 'search',
        toolResult: { verdict: 'CONFIRMED', results: [] },
      };

      const offConfig: EnforcerConfig = {
        ...config,
        enforcerMode: 'off',
      };

      const result = await validate(input, db, offConfig);
      expect(result.audit_id).toBeDefined();
      expect(typeof result.audit_id).toBe('number');
      expect(result.audit_id).toBeGreaterThan(0);
    });
  });

  describe('Structural checks fail', () => {
    test('bad verdict → FAIL/RED, audit logged', async () => {
      const input: ValidationInput = {
        query: 'test',
        toolName: 'search',
        toolResult: { verdict: 'INVALID_VERDICT', results: [] },
      };

      const result = await validate(input, db, config);

      expect(result.verdict).toBe('FAIL');
      expect(result.risk_level).toBe('RED');
      expect(result.failures.length).toBeGreaterThan(0);
      expect(result.failures[0].check).toBe('verdict-enum');
      expect(result.confidence_in_validation).toBe(1.0);

      // Audit should be logged
      expect(result.audit_id).toBeDefined();
      expect(typeof result.audit_id).toBe('number');
      expect(result.audit_id).toBeGreaterThan(0);
    });

    test('confidence out of bounds → FAIL/RED', async () => {
      const input: ValidationInput = {
        query: 'test',
        toolName: 'search',
        toolResult: {
          verdict: 'CONFIRMED',
          results: [{ confidence: 1.5 }], // Out of bounds
        },
      };

      const result = await validate(input, db, config);

      expect(result.verdict).toBe('FAIL');
      expect(result.risk_level).toBe('RED');
      expect(result.failures.length).toBeGreaterThan(0);
      expect(result.audit_id).toBeDefined();
    });
  });

  describe('Structural checks pass', () => {
    test('clean search result → PASS/GREEN', async () => {
      const input: ValidationInput = {
        query: 'Does okta-sdk-golang User have email field?',
        toolName: 'search',
        toolResult: {
          verdict: 'CONFIRMED',
          results: [{ confidence: 0.92, field: 'email', sdk: 'okta-sdk-golang' }],
        },
      };

      const result = await validate(input, db, config);

      expect(result.verdict).toBe('PASS');
      expect(result.risk_level).toBe('GREEN');
      expect(result.failures).toHaveLength(0);
      expect(result.audit_id).toBeDefined();
    });

    test('stale index → PASS_WITH_CAVEATS/YELLOW', async () => {
      const now = new Date();
      const oldTime = new Date(now.getTime() - 25 * 60 * 60 * 1000); // 25 hours ago
      const iso = oldTime.toISOString();

      const input: ValidationInput = {
        query: 'Does User have email field?',
        toolName: 'search',
        toolResult: {
          verdict: 'CONFIRMED',
          results: [{ confidence: 0.92, field: 'email' }],
          index_version: iso, // > 24 hours old
        },
      };

      const result = await validate(input, db, config);

      expect(result.verdict).toBe('PASS_WITH_CAVEATS');
      expect(result.risk_level).toBe('YELLOW');
      const staleCaveat = result.caveats.some((c) => c.type === 'stale_source');
      expect(staleCaveat).toBe(true);
    });
  });

  describe('Audit mode (shadow mode)', () => {
    test('structural FAIL → converted to PASS_WITH_CAVEATS with enforcer_degraded caveat', async () => {
      const input: ValidationInput = {
        query: 'test',
        toolName: 'search',
        toolResult: { verdict: 'INVALID_VERDICT', results: [] },
      };

      const auditConfig: EnforcerConfig = {
        ...config,
        enforcerMode: 'audit',
      };

      const result = await validate(input, db, auditConfig);

      // In audit mode, FAIL should be downgraded to PASS_WITH_CAVEATS
      expect(result.verdict).toBe('PASS_WITH_CAVEATS');
      expect(result.risk_level).toBe('YELLOW');

      // Should have enforcer_degraded caveat added
      const degradedCaveat = result.caveats.find((c) => c.type === 'enforcer_degraded');
      expect(degradedCaveat).toBeDefined();
      expect(degradedCaveat?.message).toContain('Audit mode');

      expect(result.audit_id).toBeDefined();
    });

    test('Audit mode PASS → remains PASS', async () => {
      const input: ValidationInput = {
        query: 'Does okta-sdk-golang User have email field?',
        toolName: 'search',
        toolResult: {
          verdict: 'CONFIRMED',
          results: [{ confidence: 0.92, field: 'email', sdk: 'okta-sdk-golang' }],
        },
      };

      const auditConfig: EnforcerConfig = {
        ...config,
        enforcerMode: 'audit',
      };

      const result = await validate(input, db, auditConfig);

      expect(result.verdict).toBe('PASS');
      expect(result.risk_level).toBe('GREEN');
    });
  });

  describe('Audit logging', () => {
    test('Every result has audit_id set', async () => {
      const testCases = [
        {
          name: 'off mode',
          config: { ...config, enforcerMode: 'off' as const },
          input: {
            query: 'test',
            toolName: 'search',
            toolResult: { verdict: 'INVALID', results: [] },
          },
        },
        {
          name: 'structural fail',
          config,
          input: {
            query: 'test',
            toolName: 'search',
            toolResult: { verdict: 'INVALID', results: [] },
          },
        },
        {
          name: 'structural pass',
          config,
          input: {
            query: 'Does User have email?',
            toolName: 'search',
            toolResult: { verdict: 'CONFIRMED', results: [{ confidence: 0.92 }] },
          },
        },
      ];

      for (const testCase of testCases) {
        const result = await validate(testCase.input, db, testCase.config);
        expect(result.audit_id).toBeDefined();
        expect(typeof result.audit_id).toBe('number');
        expect(result.audit_id).toBeGreaterThan(0);
      }
    });

    test('Audit record contains correct verdict and risk_level', async () => {
      const input: ValidationInput = {
        query: 'Does okta-sdk-golang User have email?',
        toolName: 'search',
        toolResult: {
          verdict: 'CONFIRMED',
          results: [{ confidence: 0.92, sdk: 'okta-sdk-golang' }],
        },
      };

      const result = await validate(input, db, config);

      // Read from DB to verify
      const stmt = (db as any).getStmt('SELECT enforcer_verdict, risk_level FROM enforcer_audit WHERE id = ?');
      const row = stmt.get(result.audit_id) as any;

      expect(row.enforcer_verdict).toBe('PASS');
      expect(row.risk_level).toBe('GREEN');
    });

    test('Audit record contains failures_json', async () => {
      const input: ValidationInput = {
        query: 'test',
        toolName: 'search',
        toolResult: {
          verdict: 'INVALID',
          results: [],
        },
      };

      const result = await validate(input, db, config);

      const stmt = (db as any).getStmt('SELECT failures_json FROM enforcer_audit WHERE id = ?');
      const row = stmt.get(result.audit_id) as any;

      expect(row.failures_json).toBeDefined();
      const parsed = JSON.parse(row.failures_json);
      expect(Array.isArray(parsed)).toBe(true);
      expect(parsed.length).toBeGreaterThan(0);
    });

    test('Audit record tracks duration_ms', async () => {
      const input: ValidationInput = {
        query: 'Does User have email?',
        toolName: 'search',
        toolResult: {
          verdict: 'CONFIRMED',
          results: [{ confidence: 0.92 }],
        },
      };

      const result = await validate(input, db, config);

      const stmt = (db as any).getStmt('SELECT duration_ms FROM enforcer_audit WHERE id = ?');
      const row = stmt.get(result.audit_id) as any;

      expect(typeof row.duration_ms).toBe('number');
      expect(row.duration_ms).toBeGreaterThanOrEqual(0);
    });
  });

  describe('Edge cases', () => {
    test('Query truncated to 200 chars in audit log', async () => {
      const longQuery = 'test query '.repeat(50); // Very long query

      const input: ValidationInput = {
        query: longQuery,
        toolName: 'search',
        toolResult: {
          verdict: 'CONFIRMED',
          results: [{ confidence: 0.92 }],
        },
      };

      const result = await validate(input, db, config);

      const stmt = (db as any).getStmt('SELECT query FROM enforcer_audit WHERE id = ?');
      const row = stmt.get(result.audit_id) as any;

      expect(row.query.length).toBeLessThanOrEqual(200);
    });

    test('Multiple audit entries created on successive calls', async () => {
      const input: ValidationInput = {
        query: 'test',
        toolName: 'search',
        toolResult: {
          verdict: 'CONFIRMED',
          results: [{ confidence: 0.92 }],
        },
      };

      const result1 = await validate(input, db, config);
      const result2 = await validate(input, db, config);

      expect(result1.audit_id).not.toBe(result2.audit_id);
      expect(result2.audit_id!).toBeGreaterThan(result1.audit_id!);
    });

    test('confidence_in_validation is always 1.0 (deterministic)', async () => {
      const input: ValidationInput = {
        query: 'Does User have email?',
        toolName: 'search',
        toolResult: {
          verdict: 'CONFIRMED',
          results: [{ confidence: 0.92 }],
        },
      };

      const result = await validate(input, db, config);
      expect(result.confidence_in_validation).toBe(1.0);
    });
  });
});
