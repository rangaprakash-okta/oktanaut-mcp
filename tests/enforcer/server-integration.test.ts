/**
 * Tests for server.ts ↔ enforcer integration
 *
 * Test cases:
 * 1. extractQuery extracts query from search args
 * 2. extractQuery extracts identifier from check_parity args
 * 3. extractQuery extracts url from fetch_article args
 * 4. extractQuery falls back to tool name when no query present
 * 5. attachTrustSignals returns formatted string unchanged on clean PASS
 * 6. attachTrustSignals appends caveat warning on YELLOW
 */

import { expect, test, describe } from 'bun:test';
import { attachTrustSignals } from '../../src/formatter';
import { extractToolQuery } from '../../src/tool-call-metadata';
import type { EnforcerResult } from '../../src/enforcer/types';

describe('Server Integration Helpers', () => {
  describe('extractToolQuery', () => {
    test('extracts query from search args', () => {
      const result = extractToolQuery('search', { query: 'User profile API' });
      expect(result).toBe('User profile API');
    });

    test('extracts identifier from check_parity args', () => {
      const result = extractToolQuery('check_parity', { identifier: 'okta-sdk-nodejs' });
      expect(result).toBe('okta-sdk-nodejs');
    });

    test('extracts url from fetch_article args', () => {
      const result = extractToolQuery('fetch_article', { url: 'https://developer.okta.com/docs/api' });
      expect(result).toBe('https://developer.okta.com/docs/api');
    });

    test('extracts sdk from get_breaking_changes args', () => {
      const result = extractToolQuery('get_breaking_changes', { sdk: 'okta-sdk-golang' });
      expect(result).toBe('okta-sdk-golang');
    });

    test('falls back to tool name when no query present', () => {
      const result = extractToolQuery('traverse', { other: 'value' });
      expect(result).toBe('traverse');
    });

    test('falls back to tool name when args is null', () => {
      const result = extractToolQuery('session_start', null);
      expect(result).toBe('session_start');
    });

    test('prioritizes query over identifier', () => {
      const result = extractToolQuery('search', { query: 'first', identifier: 'second' });
      expect(result).toBe('first');
    });

    test('prioritizes identifier over url when query is missing', () => {
      const result = extractToolQuery('check_parity', { identifier: 'sdk-name', url: 'https://example.com' });
      expect(result).toBe('sdk-name');
    });
  });

  describe('attachTrustSignals', () => {
    test('returns formatted string unchanged on clean PASS', () => {
      const formatted = '✅ CONFIRMED — 5 results';
      const enforcerResult: EnforcerResult = {
        verdict: 'PASS',
        risk_level: 'GREEN',
        failures: [],
        caveats: [],
        confidence_in_validation: 1.0,
      };

      const result = attachTrustSignals(formatted, enforcerResult);
      expect(result).toBe(formatted);
    });

    test('appends caveat warning on YELLOW with PASS_WITH_CAVEATS', () => {
      const formatted = '✅ CONFIRMED — 5 results';
      const enforcerResult: EnforcerResult = {
        verdict: 'PASS_WITH_CAVEATS',
        risk_level: 'YELLOW',
        failures: [],
        caveats: [
          { type: 'deprecated', message: 'This API is deprecated' },
        ],
        confidence_in_validation: 0.8,
      };

      const result = attachTrustSignals(formatted, enforcerResult);
      expect(result).toContain('⚠️ Enforcer: YELLOW');
      expect(result).toContain('This API is deprecated');
      expect(result).toContain(formatted);
    });

    test('joins multiple caveats with semicolons', () => {
      const formatted = 'Some result';
      const enforcerResult: EnforcerResult = {
        verdict: 'PASS_WITH_CAVEATS',
        risk_level: 'YELLOW',
        failures: [],
        caveats: [
          { type: 'deprecated', message: 'API is old' },
          { type: 'version_specific', message: 'Only v2.0+' },
        ],
        confidence_in_validation: 0.7,
      };

      const result = attachTrustSignals(formatted, enforcerResult);
      expect(result).toContain('API is old; Only v2.0+');
    });

    test('does not append when YELLOW but caveats empty', () => {
      const formatted = 'Result text';
      const enforcerResult: EnforcerResult = {
        verdict: 'PASS_WITH_CAVEATS',
        risk_level: 'YELLOW',
        failures: [],
        caveats: [],
        confidence_in_validation: 0.9,
      };

      const result = attachTrustSignals(formatted, enforcerResult);
      expect(result).toBe(formatted);
    });

    test('returns original on RED verdict (should not reach formatter)', () => {
      const formatted = 'Result text';
      const enforcerResult: EnforcerResult = {
        verdict: 'FAIL',
        risk_level: 'RED',
        failures: [{ check: 'NO_DATA', detail: 'Not found', severity: 'critical' }],
        caveats: [],
        confidence_in_validation: 1.0,
      };

      const result = attachTrustSignals(formatted, enforcerResult);
      // FAIL responses are blocked before formatter, so this is defensive only
      expect(result).toBe(formatted);
    });
  });
});
