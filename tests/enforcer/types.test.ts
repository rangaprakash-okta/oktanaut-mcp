/**
 * Tests for enforcer/types.ts — type definitions and guards.
 * Ensures all enums and type guards work correctly.
 */
import { expect, test, describe } from 'bun:test';
import {
  TOOL_VERDICTS,
  ENFORCER_VERDICTS,
  RISK_LEVELS,
  FAILURE_CATEGORIES,
  CAVEAT_TYPES,
  ESCALATION_TYPES,
  isToolVerdict,
} from '../../src/enforcer/types';

describe('Type Definitions', () => {
  describe('Enum Constants', () => {
    test('TOOL_VERDICTS contains expected values', () => {
      expect(TOOL_VERDICTS).toEqual([
        'CONFIRMED',
        'PROBABLE',
        'UNDOCUMENTED',
        'UNKNOWN',
        'UNSUPPORTED',
        'TIMEOUT',
      ]);
      expect(TOOL_VERDICTS.length).toBe(6);
    });

    test('ENFORCER_VERDICTS contains expected values', () => {
      expect(ENFORCER_VERDICTS).toEqual(['PASS', 'PASS_WITH_CAVEATS', 'FAIL']);
      expect(ENFORCER_VERDICTS.length).toBe(3);
    });

    test('RISK_LEVELS contains expected values', () => {
      expect(RISK_LEVELS).toEqual(['GREEN', 'YELLOW', 'RED']);
      expect(RISK_LEVELS.length).toBe(3);
    });

    test('FAILURE_CATEGORIES contains exactly 12 categories', () => {
      expect(FAILURE_CATEGORIES).toEqual([
        'NO_DATA',
        'INDEX_STALE',
        'CONTRADICTORY',
        'CONFIDENCE_MISMATCH',
        'PARITY_GAP',
        'DEPRECATED',
        'SDK_FAMILY_MISMATCH',
        'CATEGORY_ERROR',
        'VERSION_MISMATCH',
        'OPERATION_CONTEXT',
        'INCOMPLETE',
        'FRESHNESS_RISK',
      ]);
      expect(FAILURE_CATEGORIES.length).toBe(12);
    });

    test('CAVEAT_TYPES contains exactly 19 types', () => {
      expect(CAVEAT_TYPES).toEqual([
        'ea_only',
        'deprecated',
        'version_specific',
        'parity_gap',
        'undocumented',
        'oie_only',
        'classic_only',
        'stale_source',
        'missing_status',
        'operation_unverified',
        'version_unconfirmed',
        'multi_sdk_incomplete',
        'sdk_not_specified',
        'classifier_unavailable',
        'org_specific_config',
        'multi_platform_question',
        'enforcer_degraded',
        'platform_mismatch',
        'recommend_oie_migration',
      ]);
      expect(CAVEAT_TYPES.length).toBe(19);
    });

    test('ESCALATION_TYPES contains expected values', () => {
      expect(ESCALATION_TYPES).toEqual([
        'manual_verification',
        'sdk_source_check',
        'openapi_spec_check',
        'engineering_escalation',
        'refresh_index',
        'none',
      ]);
      expect(ESCALATION_TYPES.length).toBe(6);
    });
  });

  describe('Type Guard: isToolVerdict', () => {
    test('accepts all TOOL_VERDICTS', () => {
      expect(isToolVerdict('CONFIRMED')).toBe(true);
      expect(isToolVerdict('PROBABLE')).toBe(true);
      expect(isToolVerdict('UNDOCUMENTED')).toBe(true);
      expect(isToolVerdict('UNKNOWN')).toBe(true);
      expect(isToolVerdict('UNSUPPORTED')).toBe(true);
      expect(isToolVerdict('TIMEOUT')).toBe(true);
    });

    test('rejects ENFORCER_VERDICTS', () => {
      expect(isToolVerdict('PASS')).toBe(false);
      expect(isToolVerdict('PASS_WITH_CAVEATS')).toBe(false);
      expect(isToolVerdict('FAIL')).toBe(false);
    });

    test('rejects random strings', () => {
      expect(isToolVerdict('MAYBE')).toBe(false);
      expect(isToolVerdict('INVALID')).toBe(false);
      expect(isToolVerdict('')).toBe(false);
      expect(isToolVerdict('confirmed')).toBe(false); // case sensitive
    });
  });

});
