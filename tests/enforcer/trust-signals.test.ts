/**
 * Tests for enforcer/trust-signals.ts — building trust signal metadata for PASS responses.
 * Validates confidence labels, source counts, freshness tracking, and caveat passthrough.
 */

import { expect, test, describe } from 'bun:test';
import { buildTrustSignals } from '../../src/enforcer/trust-signals';
import type { EnforcerResult } from '../../src/enforcer/types';

describe('buildTrustSignals', () => {
  describe('confidence_label mapping', () => {
    test('returns "high" for topConfidence >= 0.9', () => {
      const toolResult = {
        topConfidence: 0.9,
        results: [{ confidence: 0.9, source: 'sdk' }],
        index_version: '2026-03-25T10:00:00Z',
      };
      const enforcerResult: EnforcerResult = {
        verdict: 'PASS',
        risk_level: 'GREEN',
        failures: [],
        caveats: [],
        confidence_in_validation: 0.95,
      };

      const signals = buildTrustSignals(toolResult, enforcerResult);
      expect(signals.trust_signals.confidence_label).toBe('high');
    });

    test('returns "high" for topConfidence > 0.9', () => {
      const toolResult = {
        topConfidence: 0.95,
        results: [{ confidence: 0.95, source: 'sdk' }],
        index_version: '2026-03-25T10:00:00Z',
      };
      const enforcerResult: EnforcerResult = {
        verdict: 'PASS',
        risk_level: 'GREEN',
        failures: [],
        caveats: [],
        confidence_in_validation: 0.95,
      };

      const signals = buildTrustSignals(toolResult, enforcerResult);
      expect(signals.trust_signals.confidence_label).toBe('high');
    });

    test('returns "moderate" for topConfidence in [0.75, 0.89]', () => {
      const toolResult = {
        topConfidence: 0.75,
        results: [{ confidence: 0.75, source: 'sdk' }],
        index_version: '2026-03-25T10:00:00Z',
      };
      const enforcerResult: EnforcerResult = {
        verdict: 'PASS_WITH_CAVEATS',
        risk_level: 'YELLOW',
        failures: [],
        caveats: [],
        confidence_in_validation: 0.85,
      };

      const signals = buildTrustSignals(toolResult, enforcerResult);
      expect(signals.trust_signals.confidence_label).toBe('moderate');
    });

    test('returns "moderate" for topConfidence in middle of range', () => {
      const toolResult = {
        topConfidence: 0.82,
        results: [{ confidence: 0.82, source: 'sdk' }],
        index_version: '2026-03-25T10:00:00Z',
      };
      const enforcerResult: EnforcerResult = {
        verdict: 'PASS_WITH_CAVEATS',
        risk_level: 'YELLOW',
        failures: [],
        caveats: [],
        confidence_in_validation: 0.80,
      };

      const signals = buildTrustSignals(toolResult, enforcerResult);
      expect(signals.trust_signals.confidence_label).toBe('moderate');
    });

    test('returns "moderate" for topConfidence = 0.89', () => {
      const toolResult = {
        topConfidence: 0.89,
        results: [{ confidence: 0.89, source: 'sdk' }],
        index_version: '2026-03-25T10:00:00Z',
      };
      const enforcerResult: EnforcerResult = {
        verdict: 'PASS_WITH_CAVEATS',
        risk_level: 'YELLOW',
        failures: [],
        caveats: [],
        confidence_in_validation: 0.85,
      };

      const signals = buildTrustSignals(toolResult, enforcerResult);
      expect(signals.trust_signals.confidence_label).toBe('moderate');
    });

    test('returns "low" for topConfidence < 0.75', () => {
      const toolResult = {
        topConfidence: 0.74,
        results: [{ confidence: 0.74, source: 'sdk' }],
        index_version: '2026-03-25T10:00:00Z',
      };
      const enforcerResult: EnforcerResult = {
        verdict: 'PASS_WITH_CAVEATS',
        risk_level: 'YELLOW',
        failures: [],
        caveats: [],
        confidence_in_validation: 0.70,
      };

      const signals = buildTrustSignals(toolResult, enforcerResult);
      expect(signals.trust_signals.confidence_label).toBe('low');
    });

    test('returns "low" for very low topConfidence', () => {
      const toolResult = {
        topConfidence: 0.5,
        results: [{ confidence: 0.5, source: 'sdk' }],
        index_version: '2026-03-25T10:00:00Z',
      };
      const enforcerResult: EnforcerResult = {
        verdict: 'PASS_WITH_CAVEATS',
        risk_level: 'YELLOW',
        failures: [],
        caveats: [],
        confidence_in_validation: 0.50,
      };

      const signals = buildTrustSignals(toolResult, enforcerResult);
      expect(signals.trust_signals.confidence_label).toBe('low');
    });
  });

  describe('source_count calculation', () => {
    test('counts distinct sources from results', () => {
      const toolResult = {
        topConfidence: 0.9,
        results: [
          { confidence: 0.9, source: 'okta-sdk-golang' },
          { confidence: 0.85, source: 'okta-sdk-python' },
          { confidence: 0.8, source: 'okta-sdk-nodejs' },
        ],
        index_version: '2026-03-25T10:00:00Z',
      };
      const enforcerResult: EnforcerResult = {
        verdict: 'PASS',
        risk_level: 'GREEN',
        failures: [],
        caveats: [],
        confidence_in_validation: 0.90,
      };

      const signals = buildTrustSignals(toolResult, enforcerResult);
      expect(signals.trust_signals.source_count).toBe(3);
    });

    test('counts distinct sources from both results and edges', () => {
      const toolResult = {
        topConfidence: 0.9,
        results: [
          { confidence: 0.9, source: 'okta-sdk-golang' },
          { confidence: 0.85, source: 'okta-sdk-python' },
        ],
        edges: [
          { confidence: 0.8, source: 'okta-sdk-nodejs' },
          { confidence: 0.75, source: 'terraform-provider-okta' },
        ],
        index_version: '2026-03-25T10:00:00Z',
      };
      const enforcerResult: EnforcerResult = {
        verdict: 'PASS',
        risk_level: 'GREEN',
        failures: [],
        caveats: [],
        confidence_in_validation: 0.90,
      };

      const signals = buildTrustSignals(toolResult, enforcerResult);
      expect(signals.trust_signals.source_count).toBe(4);
    });

    test('counts duplicates as one source', () => {
      const toolResult = {
        topConfidence: 0.9,
        results: [
          { confidence: 0.9, source: 'okta-sdk-golang' },
          { confidence: 0.85, source: 'okta-sdk-golang' },
          { confidence: 0.8, source: 'okta-sdk-golang' },
        ],
        index_version: '2026-03-25T10:00:00Z',
      };
      const enforcerResult: EnforcerResult = {
        verdict: 'PASS',
        risk_level: 'GREEN',
        failures: [],
        caveats: [],
        confidence_in_validation: 0.90,
      };

      const signals = buildTrustSignals(toolResult, enforcerResult);
      expect(signals.trust_signals.source_count).toBe(1);
    });

    test('returns 0 when no results or edges', () => {
      const toolResult = {
        topConfidence: 0,
        results: [],
        edges: [],
        index_version: '2026-03-25T10:00:00Z',
      };
      const enforcerResult: EnforcerResult = {
        verdict: 'PASS',
        risk_level: 'GREEN',
        failures: [],
        caveats: [],
        confidence_in_validation: 0.90,
      };

      const signals = buildTrustSignals(toolResult, enforcerResult);
      expect(signals.trust_signals.source_count).toBe(0);
    });
  });

  describe('freshness.index_age_hours', () => {
    test('computes hours correctly for recent timestamp', () => {
      const now = new Date();
      const oneHourAgo = new Date(now.getTime() - 60 * 60 * 1000).toISOString();

      const toolResult = {
        topConfidence: 0.9,
        results: [{ confidence: 0.9, source: 'sdk' }],
        index_version: oneHourAgo,
      };
      const enforcerResult: EnforcerResult = {
        verdict: 'PASS',
        risk_level: 'GREEN',
        failures: [],
        caveats: [],
        confidence_in_validation: 0.90,
      };

      const signals = buildTrustSignals(toolResult, enforcerResult);
      expect(signals.trust_signals.freshness.index_age_hours).toBeCloseTo(1, 0);
    });

    test('computes hours correctly for older timestamp', () => {
      const now = new Date();
      const twoHoursAgo = new Date(now.getTime() - 2 * 60 * 60 * 1000).toISOString();

      const toolResult = {
        topConfidence: 0.9,
        results: [{ confidence: 0.9, source: 'sdk' }],
        index_version: twoHoursAgo,
      };
      const enforcerResult: EnforcerResult = {
        verdict: 'PASS',
        risk_level: 'GREEN',
        failures: [],
        caveats: [],
        confidence_in_validation: 0.90,
      };

      const signals = buildTrustSignals(toolResult, enforcerResult);
      expect(signals.trust_signals.freshness.index_age_hours).toBeCloseTo(2, 0);
    });

    test('returns 0 for invalid timestamp', () => {
      const toolResult = {
        topConfidence: 0.9,
        results: [{ confidence: 0.9, source: 'sdk' }],
        index_version: 'invalid-timestamp',
      };
      const enforcerResult: EnforcerResult = {
        verdict: 'PASS',
        risk_level: 'GREEN',
        failures: [],
        caveats: [],
        confidence_in_validation: 0.90,
      };

      const signals = buildTrustSignals(toolResult, enforcerResult);
      expect(signals.trust_signals.freshness.index_age_hours).toBe(0);
    });
  });

  describe('freshness.data_status', () => {
    test('returns "deprecated" when edges contain deprecated edge', () => {
      const toolResult = {
        topConfidence: 0.9,
        results: [{ confidence: 0.9, source: 'sdk' }],
        edges: [{ status: 'deprecated', source: 'sdk' }],
        index_version: '2026-03-25T10:00:00Z',
      };
      const enforcerResult: EnforcerResult = {
        verdict: 'PASS_WITH_CAVEATS',
        risk_level: 'YELLOW',
        failures: [],
        caveats: [],
        confidence_in_validation: 0.90,
      };

      const signals = buildTrustSignals(toolResult, enforcerResult);
      expect(signals.trust_signals.freshness.data_status).toBe('deprecated');
    });

    test('returns "experimental" when edges contain ea edge', () => {
      const toolResult = {
        topConfidence: 0.9,
        results: [{ confidence: 0.9, source: 'sdk' }],
        edges: [{ status: 'ea', source: 'sdk' }],
        index_version: '2026-03-25T10:00:00Z',
      };
      const enforcerResult: EnforcerResult = {
        verdict: 'PASS_WITH_CAVEATS',
        risk_level: 'YELLOW',
        failures: [],
        caveats: [],
        confidence_in_validation: 0.90,
      };

      const signals = buildTrustSignals(toolResult, enforcerResult);
      expect(signals.trust_signals.freshness.data_status).toBe('experimental');
    });

    test('returns "experimental" when edges contain experiment edge', () => {
      const toolResult = {
        topConfidence: 0.9,
        results: [{ confidence: 0.9, source: 'sdk' }],
        edges: [{ status: 'experiment', source: 'sdk' }],
        index_version: '2026-03-25T10:00:00Z',
      };
      const enforcerResult: EnforcerResult = {
        verdict: 'PASS_WITH_CAVEATS',
        risk_level: 'YELLOW',
        failures: [],
        caveats: [],
        confidence_in_validation: 0.90,
      };

      const signals = buildTrustSignals(toolResult, enforcerResult);
      expect(signals.trust_signals.freshness.data_status).toBe('experimental');
    });

    test('returns "stable" when no deprecated or EA edges', () => {
      const toolResult = {
        topConfidence: 0.9,
        results: [{ confidence: 0.9, source: 'sdk' }],
        edges: [{ status: 'stable', source: 'sdk' }],
        index_version: '2026-03-25T10:00:00Z',
      };
      const enforcerResult: EnforcerResult = {
        verdict: 'PASS',
        risk_level: 'GREEN',
        failures: [],
        caveats: [],
        confidence_in_validation: 0.90,
      };

      const signals = buildTrustSignals(toolResult, enforcerResult);
      expect(signals.trust_signals.freshness.data_status).toBe('stable');
    });

    test('returns "unknown" when edges array missing or no status field', () => {
      const toolResult = {
        topConfidence: 0.9,
        results: [{ confidence: 0.9, source: 'sdk' }],
        index_version: '2026-03-25T10:00:00Z',
      };
      const enforcerResult: EnforcerResult = {
        verdict: 'PASS',
        risk_level: 'GREEN',
        failures: [],
        caveats: [],
        confidence_in_validation: 0.90,
      };

      const signals = buildTrustSignals(toolResult, enforcerResult);
      expect(signals.trust_signals.freshness.data_status).toBe('unknown');
    });
  });

  describe('caveats passthrough', () => {
    test('includes caveats from enforcerResult', () => {
      const toolResult = {
        topConfidence: 0.9,
        results: [{ confidence: 0.9, source: 'sdk' }],
        index_version: '2026-03-25T10:00:00Z',
      };
      const enforcerResult: EnforcerResult = {
        verdict: 'PASS_WITH_CAVEATS',
        risk_level: 'YELLOW',
        failures: [],
        caveats: [
          { type: 'ea_only', message: 'This is EA only' },
          { type: 'version_specific', message: 'Version specific caveat' },
        ],
        confidence_in_validation: 0.90,
      };

      const signals = buildTrustSignals(toolResult, enforcerResult);
      expect(signals.trust_signals.caveats).toEqual([
        { type: 'ea_only', message: 'This is EA only' },
        { type: 'version_specific', message: 'Version specific caveat' },
      ]);
    });

    test('handles empty caveats', () => {
      const toolResult = {
        topConfidence: 0.9,
        results: [{ confidence: 0.9, source: 'sdk' }],
        index_version: '2026-03-25T10:00:00Z',
      };
      const enforcerResult: EnforcerResult = {
        verdict: 'PASS',
        risk_level: 'GREEN',
        failures: [],
        caveats: [],
        confidence_in_validation: 0.90,
      };

      const signals = buildTrustSignals(toolResult, enforcerResult);
      expect(signals.trust_signals.caveats).toEqual([]);
    });
  });

  describe('checked_at and rules_version', () => {
    test('sets checked_at to ISO timestamp', () => {
      const toolResult = {
        topConfidence: 0.9,
        results: [{ confidence: 0.9, source: 'sdk' }],
        index_version: '2026-03-25T10:00:00Z',
      };
      const enforcerResult: EnforcerResult = {
        verdict: 'PASS',
        risk_level: 'GREEN',
        failures: [],
        caveats: [],
        confidence_in_validation: 0.90,
      };

      const signals = buildTrustSignals(toolResult, enforcerResult);
      // Should be a valid ISO string
      expect(() => new Date(signals.checked_at)).not.toThrow();
      // Should be close to now (within a few seconds)
      const diff = Math.abs(new Date(signals.checked_at).getTime() - Date.now());
      expect(diff).toBeLessThan(5000);
    });

    test('sets rules_version to 1', () => {
      const toolResult = {
        topConfidence: 0.9,
        results: [{ confidence: 0.9, source: 'sdk' }],
        index_version: '2026-03-25T10:00:00Z',
      };
      const enforcerResult: EnforcerResult = {
        verdict: 'PASS',
        risk_level: 'GREEN',
        failures: [],
        caveats: [],
        confidence_in_validation: 0.90,
      };

      const signals = buildTrustSignals(toolResult, enforcerResult);
      expect(signals.rules_version).toBe(1);
    });
  });

  describe('enforcer_verdict and risk_level passthrough', () => {
    test('includes enforcer_verdict from enforcerResult', () => {
      const toolResult = {
        topConfidence: 0.9,
        results: [{ confidence: 0.9, source: 'sdk' }],
        index_version: '2026-03-25T10:00:00Z',
      };
      const enforcerResult: EnforcerResult = {
        verdict: 'PASS',
        risk_level: 'GREEN',
        failures: [],
        caveats: [],
        confidence_in_validation: 0.90,
      };

      const signals = buildTrustSignals(toolResult, enforcerResult);
      expect(signals.enforcer_verdict).toBe('PASS');
    });

    test('includes risk_level from enforcerResult', () => {
      const toolResult = {
        topConfidence: 0.9,
        results: [{ confidence: 0.9, source: 'sdk' }],
        index_version: '2026-03-25T10:00:00Z',
      };
      const enforcerResult: EnforcerResult = {
        verdict: 'PASS_WITH_CAVEATS',
        risk_level: 'YELLOW',
        failures: [],
        caveats: [],
        confidence_in_validation: 0.90,
      };

      const signals = buildTrustSignals(toolResult, enforcerResult);
      expect(signals.risk_level).toBe('YELLOW');
    });
  });

  describe('complete response structure', () => {
    test('returns complete EnforcerPassMetadata', () => {
      const toolResult = {
        topConfidence: 0.9,
        results: [
          { confidence: 0.9, source: 'okta-sdk-golang' },
          { confidence: 0.85, source: 'okta-sdk-python' },
        ],
        edges: [{ status: 'stable', source: 'terraform-provider-okta' }],
        index_version: '2026-03-25T10:00:00Z',
      };
      const enforcerResult: EnforcerResult = {
        verdict: 'PASS',
        risk_level: 'GREEN',
        failures: [],
        caveats: [{ type: 'version_specific', message: 'Applies to v1.0+' }],
        confidence_in_validation: 0.95,
      };

      const signals = buildTrustSignals(toolResult, enforcerResult);

      expect(signals.enforcer_verdict).toBe('PASS');
      expect(signals.risk_level).toBe('GREEN');
      expect(signals.checked_at).toBeDefined();
      expect(signals.rules_version).toBe(1);
      expect(signals.trust_signals.confidence_label).toBe('high');
      expect(signals.trust_signals.source_count).toBe(3);
      expect(signals.trust_signals.freshness.data_status).toBe('stable');
      expect(signals.trust_signals.caveats).toHaveLength(1);
    });
  });
});
