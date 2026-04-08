import { expect, test, describe, beforeEach, afterEach } from 'bun:test';
import { DB } from '../../src/db';

describe('Enforcer DB Migration', () => {
  let db: DB;

  beforeEach(() => {
    db = new DB(':memory:');
    db.migrate();
  });

  afterEach(() => {
    db.close();
  });

  describe('enforcer_rules table', () => {
    test('table exists and accepts seed data via upsertEnforcerRule', () => {
      const rule = {
        id: 'rule:critical-01',
        phase: 'STRUCTURAL',
        name: 'Validate Required Fields',
        check_type: 'schema',
        severity: 'CRITICAL',
        prompt_template: 'Check that all required fields are present',
        activated_by: 'system',
      };

      db.upsertEnforcerRule(rule);
      const retrieved = db.getEnforcerRule('rule:critical-01');

      expect(retrieved).not.toBeNull();
      expect(retrieved?.name).toBe('Validate Required Fields');
      expect(retrieved?.phase).toBe('STRUCTURAL');
      expect(retrieved?.severity).toBe('CRITICAL');
      expect(retrieved?.active).toBe(1);
      expect(retrieved?.version).toBe(1);
    });

    test('getEnforcerRule retrieves by id', () => {
      const rule = {
        id: 'rule:test-001',
        phase: 'SONNET',
        name: 'Test Rule',
        check_type: 'logic',
        severity: 'HIGH',
      };

      db.upsertEnforcerRule(rule);
      const retrieved = db.getEnforcerRule('rule:test-001');

      expect(retrieved?.id).toBe('rule:test-001');
      expect(retrieved?.name).toBe('Test Rule');
    });

    test('getEnforcerRule returns null for missing id', () => {
      const retrieved = db.getEnforcerRule('nonexistent:rule');
      expect(retrieved).toBeNull();
    });

    test('getActiveEnforcerRules returns only active=1 rules', () => {
      db.upsertEnforcerRule({
        id: 'rule:active-01',
        phase: 'STRUCTURAL',
        name: 'Active Rule 1',
        check_type: 'schema',
        severity: 'CRITICAL',
        active: 1,
      });

      db.upsertEnforcerRule({
        id: 'rule:active-02',
        phase: 'STRUCTURAL',
        name: 'Active Rule 2',
        check_type: 'schema',
        severity: 'HIGH',
        active: 1,
      });

      db.upsertEnforcerRule({
        id: 'rule:inactive-01',
        phase: 'SONNET',
        name: 'Inactive Rule',
        check_type: 'logic',
        severity: 'MEDIUM',
        active: 0,
      });

      const activeRules = db.getActiveEnforcerRules();

      expect(activeRules).toHaveLength(2);
      expect(activeRules.every((r) => r.active === 1)).toBe(true);
      expect(activeRules.map((r) => r.id).sort()).toEqual(['rule:active-01', 'rule:active-02'].sort());
    });

    test('seedEnforcerRules is idempotent (run twice, same count)', () => {
      const rules = [
        {
          id: 'rule:seed-01',
          phase: 'STRUCTURAL',
          name: 'Seed Rule 1',
          check_type: 'schema',
          severity: 'CRITICAL',
          activated_by: 'seed',
        },
        {
          id: 'rule:seed-02',
          phase: 'SONNET',
          name: 'Seed Rule 2',
          check_type: 'logic',
          severity: 'HIGH',
          activated_by: 'seed',
        },
      ];

      db.seedEnforcerRules(rules);
      const countAfterFirst = db.getActiveEnforcerRules().length;

      db.seedEnforcerRules(rules);
      const countAfterSecond = db.getActiveEnforcerRules().length;

      expect(countAfterFirst).toBe(2);
      expect(countAfterSecond).toBe(2);
    });
  });

  describe('enforcer_audit table', () => {
    test('insertEnforcerAudit returns auto-increment id', () => {
      const id1 = db.insertEnforcerAudit({
        tool: 'mcp__oktanaut__search',
        query: 'test query 1',
        enforcer_verdict: 'PASS',
        risk_level: 'LOW',
        structural_pass: 1,
        sonnet_pass: 1,
        rules_version: 1,
        duration_ms: 100,
      });

      const id2 = db.insertEnforcerAudit({
        tool: 'mcp__oktanaut__traverse',
        query: 'test query 2',
        enforcer_verdict: 'FAIL',
        risk_level: 'HIGH',
        structural_pass: 0,
        sonnet_pass: 1,
        rules_version: 1,
        duration_ms: 200,
      });

      expect(typeof id1).toBe('number');
      expect(typeof id2).toBe('number');
      expect(id2).toBeGreaterThan(id1);
    });
  });

  describe('enforcer_failures table', () => {
    test('insertEnforcerFailure links to audit via audit_id', () => {
      const auditId = db.insertEnforcerAudit({
        tool: 'mcp__oktanaut__search',
        query: 'test query',
        enforcer_verdict: 'FAIL',
        risk_level: 'MEDIUM',
        structural_pass: 0,
        sonnet_pass: 1,
        rules_version: 1,
        duration_ms: 150,
      });

      db.insertEnforcerFailure({
        audit_id: auditId,
        rule_id: 'rule:test-001',
        severity: 'CRITICAL',
        reason: 'Missing required field',
        tool: 'mcp__oktanaut__search',
        query: 'test query',
        tool_result_snippet: '{"error": "invalid"}',
      });

      const failures = db.getEnforcerFailures(auditId);

      expect(failures).toHaveLength(1);
      expect(failures[0].audit_id).toBe(auditId);
      expect(failures[0].rule_id).toBe('rule:test-001');
      expect(failures[0].severity).toBe('CRITICAL');
    });

    test('getEnforcerFailures returns failures for a given audit_id', () => {
      const auditId1 = db.insertEnforcerAudit({
        tool: 'mcp__oktanaut__search',
        query: 'query 1',
        enforcer_verdict: 'FAIL',
        risk_level: 'HIGH',
        structural_pass: 0,
        sonnet_pass: 1,
        rules_version: 1,
        duration_ms: 100,
      });

      const auditId2 = db.insertEnforcerAudit({
        tool: 'mcp__oktanaut__traverse',
        query: 'query 2',
        enforcer_verdict: 'FAIL',
        risk_level: 'MEDIUM',
        structural_pass: 1,
        sonnet_pass: 0,
        rules_version: 1,
        duration_ms: 200,
      });

      db.insertEnforcerFailure({
        audit_id: auditId1,
        rule_id: 'rule:001',
        severity: 'CRITICAL',
        reason: 'Structural failure 1',
        tool: 'mcp__oktanaut__search',
        query: 'query 1',
      });

      db.insertEnforcerFailure({
        audit_id: auditId1,
        rule_id: 'rule:002',
        severity: 'HIGH',
        reason: 'Structural failure 2',
        tool: 'mcp__oktanaut__search',
        query: 'query 1',
      });

      db.insertEnforcerFailure({
        audit_id: auditId2,
        rule_id: 'rule:003',
        severity: 'MEDIUM',
        reason: 'Sonnet failure',
        tool: 'mcp__oktanaut__traverse',
        query: 'query 2',
      });

      const failures1 = db.getEnforcerFailures(auditId1);
      const failures2 = db.getEnforcerFailures(auditId2);

      expect(failures1).toHaveLength(2);
      expect(failures2).toHaveLength(1);
      expect(failures1.every((f) => f.audit_id === auditId1)).toBe(true);
      expect(failures2.every((f) => f.audit_id === auditId2)).toBe(true);
    });
  });

  describe('schema regression', () => {
    test('existing tests still pass (no schema regression)', () => {
      // Verify basic node operations still work after new tables added
      const node = {
        id: 'endpoint:test',
        type: 'endpoint' as const,
        name: 'Test Endpoint',
        source: 'openapi' as const,
        indexed_at: '2026-01-01T00:00:00Z',
      };

      db.upsertNode(node);
      const retrieved = db.getNode('endpoint:test');

      expect(retrieved).not.toBeNull();
      expect(retrieved?.name).toBe('Test Endpoint');

      // Verify meta operations still work
      db.setMeta('test_key', 'test_value');
      const metaValue = db.getMeta('test_key');
      expect(metaValue).toBe('test_value');
    });
  });
});
