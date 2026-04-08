import { describe, it, expect, beforeEach, afterEach } from 'bun:test';
import { DB } from '../../src/db';
import { seedDefaultRules, loadActiveRules, SEED_RULES } from '../../src/enforcer/rules-loader';

describe('Rules Loader', () => {
  let db: DB;

  beforeEach(() => {
    // Create in-memory database
    db = new DB(':memory:');
    db.migrate();
  });

  afterEach(() => {
    db.close();
  });

  describe('SEED_RULES constant', () => {
    it('should have exactly 6 seed rules (structural only)', () => {
      expect(SEED_RULES.length).toBe(6);
    });

    it('should have 6 structural rules', () => {
      const structuralRules = SEED_RULES.filter(r => r.check_type === 'structural');
      expect(structuralRules.length).toBe(6);
    });

    it('should have 6 structural phase rules', () => {
      const structuralPhase = SEED_RULES.filter(r => r.phase === 'structural');
      expect(structuralPhase.length).toBe(6);
    });

    it('should have correct phases for each rule', () => {
      for (const rule of SEED_RULES) {
        expect(rule.phase).toBe('structural');
        expect(rule.check_type).toBe('structural');
      }
    });

    it('should have correct severity values', () => {
      for (const rule of SEED_RULES) {
        expect(['critical', 'warning']).toContain(rule.severity);
      }
    });

    it('should not have active, version, created_at, activated_at, or activated_by fields', () => {
      for (const rule of SEED_RULES) {
        expect(rule).not.toHaveProperty('active');
        expect(rule).not.toHaveProperty('version');
        expect(rule).not.toHaveProperty('created_at');
        expect(rule).not.toHaveProperty('activated_at');
        expect(rule).not.toHaveProperty('activated_by');
      }
    });
  });

  describe('seedDefaultRules', () => {
    it('should insert all 6 rules', () => {
      seedDefaultRules(db);
      const rules = loadActiveRules(db);
      expect(rules.length).toBe(6);
    });

    it('should set all rules as active', () => {
      seedDefaultRules(db);
      const rules = loadActiveRules(db);
      for (const rule of rules) {
        expect(rule.active).toBe(1);
      }
    });

    it('should set activated_by to "seed"', () => {
      seedDefaultRules(db);
      const rules = loadActiveRules(db);
      for (const rule of rules) {
        expect(rule.activated_by).toBe('seed');
      }
    });

    it('should be idempotent (calling twice does not duplicate rules)', () => {
      seedDefaultRules(db);
      seedDefaultRules(db);
      const rules = loadActiveRules(db);
      expect(rules.length).toBe(6);
    });

    it('should preserve rule data through multiple seedings', () => {
      seedDefaultRules(db);
      const firstLoad = loadActiveRules(db);
      const firstNames = firstLoad.map(r => r.name).sort();

      seedDefaultRules(db);
      const secondLoad = loadActiveRules(db);
      const secondNames = secondLoad.map(r => r.name).sort();

      expect(firstNames).toEqual(secondNames);
    });
  });

  describe('loadActiveRules', () => {
    beforeEach(() => {
      seedDefaultRules(db);
    });

    it('should return all 6 active rules after seeding', () => {
      const rules = loadActiveRules(db);
      expect(rules.length).toBe(6);
    });

    it('should return rules in deterministic order', () => {
      const rules1 = loadActiveRules(db);
      const rules2 = loadActiveRules(db);
      expect(rules1.map(r => r.id)).toEqual(rules2.map(r => r.id));
    });

    it('should have correct types for returned rules', () => {
      const rules = loadActiveRules(db);
      for (const rule of rules) {
        expect(typeof rule.id).toBe('string');
        expect(typeof rule.phase).toBe('string');
        expect(typeof rule.name).toBe('string');
        expect(typeof rule.check_type).toBe('string');
        expect(typeof rule.severity).toBe('string');
        expect(typeof rule.active).toBe('number');
        expect(typeof rule.version).toBe('number');
        expect(typeof rule.created_at).toBe('string');
      }
    });

    it('should exclude deactivated rules', () => {
      const rules = loadActiveRules(db);
      const rulesToDeactivate = rules.slice(0, 2);

      for (const rule of rulesToDeactivate) {
        db.upsertEnforcerRule({
          ...rule,
          active: 0,
        });
      }

      const activeRules = loadActiveRules(db);
      expect(activeRules.length).toBe(4);

      const ids = activeRules.map(r => r.id);
      for (const deactivated of rulesToDeactivate) {
        expect(ids).not.toContain(deactivated.id);
      }
    });
  });
});
