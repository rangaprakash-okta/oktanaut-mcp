/**
 * Enforcer Orchestrator — Main entry point that wires structural checks
 * and fail responses together.
 *
 * Runs 9 deterministic structural checks (free, no LLM).
 * Sonnet LLM validation has been removed — it was error-prone due to
 * model routing issues and added latency/cost without sufficient benefit.
 *
 * Three modes:
 * - 'off': Always PASS (feature flag disabled)
 * - 'audit': Log failures but don't block (shadow mode)
 * - 'block': Enforce rules (default)
 */

import type { ValidationInput, EnforcerResult } from './types';
import type { DB } from '../db';
import { runStructuralChecks } from './structural-checks';

export interface EnforcerConfig {
  enforcerMode: 'block' | 'audit' | 'off';
}

/**
 * Main validation orchestrator
 */
export async function validate(
  input: ValidationInput,
  db: DB,
  config: EnforcerConfig
): Promise<EnforcerResult> {
  const startTime = Date.now();

  let result: EnforcerResult;
  let auditVerdict: string;

  if (config.enforcerMode === 'off') {
    result = {
      verdict: 'PASS',
      risk_level: 'GREEN',
      failures: [],
      caveats: [],
      confidence_in_validation: 1.0,
    };
    auditVerdict = 'SKIPPED';
  } else {
    const structural = runStructuralChecks(input);

    if (!structural.pass) {
      result = {
        verdict: config.enforcerMode === 'audit' ? 'PASS_WITH_CAVEATS' : 'FAIL',
        risk_level: config.enforcerMode === 'audit' ? 'YELLOW' : 'RED',
        failures: structural.failures,
        caveats: structural.caveats,
        confidence_in_validation: 1.0,
      };
      if (config.enforcerMode === 'audit') {
        result.caveats.push({
          type: 'enforcer_degraded',
          message: 'Audit mode — structural failure logged but not blocked',
        });
      }
    } else {
      const hasCaveats = structural.caveats.length > 0;
      result = {
        verdict: hasCaveats ? 'PASS_WITH_CAVEATS' : 'PASS',
        risk_level: hasCaveats ? 'YELLOW' : 'GREEN',
        failures: [],
        caveats: structural.caveats,
        confidence_in_validation: 1.0,
      };
    }
    auditVerdict = result.verdict;
  }

  result.audit_id = db.insertEnforcerAudit({
    tool: input.toolName,
    query: (input.query || '').slice(0, 200),
    enforcer_verdict: auditVerdict,
    risk_level: result.risk_level,
    structural_pass: result.failures.length === 0 ? 1 : 0,
    sonnet_pass: 0,
    failure_category: result.failures[0]?.check || null,
    failures_json: JSON.stringify(result.failures),
    caveats_json: JSON.stringify(result.caveats),
    rules_version: 1,
    duration_ms: Date.now() - startTime,
  });

  return result;
}
