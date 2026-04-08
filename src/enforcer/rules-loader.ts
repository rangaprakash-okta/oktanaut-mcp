/**
 * Rules Loader for the Enforcer system.
 *
 * Provides 6 seed rules — all structural (free, deterministic, no LLM).
 */

import type { DB } from '../db';
import type { EnforcerRule } from './types';

/**
 * Seed rules for the Enforcer system (6 structural).
 *
 * Free checks that don't require LLM invocation:
 * - verdict-confidence: Verdict must match confidence thresholds
 * - non-empty-results: Non-UNKNOWN verdicts require non-empty results
 * - url-domain: All URLs must match allowlist
 * - injection-scan: Statement fields free of injection patterns
 * - sdk-family: Query SDK must match result SDK family
 * - stale-index: Flag if index older than 24h
 */
export const SEED_RULES = [
  {
    id: 'structural:verdict-confidence',
    phase: 'structural',
    name: 'Verdict must match confidence thresholds',
    check_type: 'structural',
    severity: 'critical',
  },
  {
    id: 'structural:non-empty-results',
    phase: 'structural',
    name: 'Non-UNKNOWN verdicts require non-empty results',
    check_type: 'structural',
    severity: 'critical',
  },
  {
    id: 'structural:url-domain',
    phase: 'structural',
    name: 'All URLs must match allowlist',
    check_type: 'structural',
    severity: 'critical',
  },
  {
    id: 'structural:injection-scan',
    phase: 'structural',
    name: 'Statement fields free of injection patterns',
    check_type: 'structural',
    severity: 'critical',
  },
  {
    id: 'structural:sdk-family',
    phase: 'structural',
    name: 'Query SDK must match result SDK family',
    check_type: 'structural',
    severity: 'critical',
  },
  {
    id: 'structural:stale-index',
    phase: 'structural',
    name: 'Flag if index older than 24h',
    check_type: 'structural',
    severity: 'warning',
  },
] as const;

/**
 * Seed default rules into the database.
 *
 * Idempotent — safe to call on every startup. Uses database upsert logic
 * to ensure rules are created once and only once.
 * Also deactivates any rules not in the current seed set (e.g., removed sonnet rules).
 *
 * @param db Database instance
 */
export function seedDefaultRules(db: DB): void {
  db.seedEnforcerRules(
    SEED_RULES.map(rule => ({
      ...rule,
      activated_by: 'seed',
    }))
  );

  // Deactivate stale rules not in current seed set
  const seedIds = new Set(SEED_RULES.map(r => r.id));
  const allActive = db.getActiveEnforcerRules();
  for (const rule of (allActive ?? [])) {
    if (!seedIds.has(rule.id as typeof SEED_RULES[number]['id'])) {
      db.upsertEnforcerRule({
        id: rule.id,
        phase: rule.phase,
        name: rule.name,
        check_type: rule.check_type,
        severity: rule.severity,
        prompt_template: rule.prompt_template ?? undefined,
        active: 0,
        activated_by: rule.activated_by ?? undefined,
      });
    }
  }
}

/**
 * Load all active enforcer rules from the database.
 *
 * Returns rules sorted by phase and name for deterministic ordering.
 *
 * @param db Database instance
 * @returns Array of active enforcer rules
 */
export function loadActiveRules(db: DB): EnforcerRule[] {
  return db.getActiveEnforcerRules() as EnforcerRule[];
}
