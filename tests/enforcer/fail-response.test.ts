/**
 * Tests for enforcer/fail-response.ts — building actionable FAIL responses with escalation steps.
 * Validates all 12 failure categories map to correct escalation types, severities, and customer scripts.
 */

import { expect, test, describe } from 'bun:test';
import { buildFailResponse } from '../../src/enforcer/fail-response';
import type { EnforcerResult, ValidationInput } from '../../src/enforcer/types';

describe('buildFailResponse', () => {
  describe('NO_DATA category', () => {
    test('maps to manual_verification escalation with info severity', () => {
      const enforcerResult: EnforcerResult = {
        verdict: 'FAIL',
        risk_level: 'RED',
        failures: [
          {
            check: 'no-results',
            detail: 'No results found in knowledge graph',
            severity: 'warning',
          },
        ],
        caveats: [],
        confidence_in_validation: 0.5,
      };

      const input: ValidationInput = {
        query: 'Does Okta support custom MFA fields?',
        toolName: 'search',
        toolResult: {
          results: [],
          verdict: 'UNDOCUMENTED',
          index_version: '2026-03-25T10:00:00Z',
        },
      };

      const response = buildFailResponse(enforcerResult, input);

      expect(response.verdict).toBe('ENFORCER_BLOCKED');
      expect(response.code).toBe('ENFORCER_BLOCKED');
      expect(response.retryable).toBe(true);
      expect(response.error.category).toBe('NO_DATA');
      expect(response.error.severity).toBe('info');
      expect(response.escalation.type).toBe('manual_verification');
      expect(response.customer_guidance.script).toBe(
        'Let me verify against the live API documentation.'
      );
    });

    test('includes retry_suggestion for NO_DATA', () => {
      const enforcerResult: EnforcerResult = {
        verdict: 'FAIL',
        risk_level: 'RED',
        failures: [
          {
            check: 'no-results',
            detail: 'No results found',
            severity: 'warning',
          },
        ],
        caveats: [],
        confidence_in_validation: 0.5,
      };

      const input: ValidationInput = {
        query: 'custom field xyz',
        toolName: 'search',
        toolResult: {
          results: [],
          verdict: 'UNKNOWN',
          index_version: '2026-03-25T10:00:00Z',
        },
      };

      const response = buildFailResponse(enforcerResult, input);

      expect(response.retry_suggestion).toBeDefined();
      expect(response.retryable).toBe(true);
      expect(response.retry_suggestion?.should_retry).toBe(true);
      expect(response.retry_suggestion?.reason).toContain('broader');
    });
  });

  describe('INDEX_STALE category', () => {
    test('maps to refresh_index escalation with warning severity', () => {
      const enforcerResult: EnforcerResult = {
        verdict: 'FAIL',
        risk_level: 'RED',
        failures: [
          {
            check: 'index-freshness',
            detail: 'Knowledge graph is >24 hours old',
            severity: 'warning',
          },
        ],
        caveats: [],
        confidence_in_validation: 0.6,
      };

      const input: ValidationInput = {
        query: 'okta-sdk-golang latest features',
        toolName: 'search',
        toolResult: {
          results: [{ confidence: 0.8, source: 'old' }],
          verdict: 'PROBABLE',
          index_version: '2026-03-23T10:00:00Z',
        },
      };

      const response = buildFailResponse(enforcerResult, input);

      expect(response.error.category).toBe('INDEX_STALE');
      expect(response.error.severity).toBe('warning');
      expect(response.escalation.type).toBe('refresh_index');
      expect(response.customer_guidance.script).toBe(
        'Let me refresh our documentation index.'
      );
    });
  });

  describe('CONTRADICTORY category', () => {
    test('maps to engineering_escalation with warning severity', () => {
      const enforcerResult: EnforcerResult = {
        verdict: 'FAIL',
        risk_level: 'RED',
        failures: [
          {
            check: 'source-contradiction',
            detail: 'Conflicting information from okta-sdk-golang vs okta-sdk-python',
            severity: 'warning',
          },
        ],
        caveats: [],
        confidence_in_validation: 0.4,
      };

      const input: ValidationInput = {
        query: 'response type for ListUsers endpoint',
        toolName: 'search',
        toolResult: {
          results: [
            { confidence: 0.9, source: 'okta-sdk-golang' },
            { confidence: 0.85, source: 'okta-sdk-python' },
          ],
          verdict: 'CONFIRMED',
          index_version: '2026-03-25T10:00:00Z',
        },
      };

      const response = buildFailResponse(enforcerResult, input);

      expect(response.error.category).toBe('CONTRADICTORY');
      expect(response.error.severity).toBe('warning');
      expect(response.escalation.type).toBe('engineering_escalation');
      expect(response.customer_guidance.script).toBe(
        'We\'re seeing conflicting information — investigating.'
      );
    });
  });

  describe('CONFIDENCE_MISMATCH category', () => {
    test('maps to manual_verification with warning severity', () => {
      const enforcerResult: EnforcerResult = {
        verdict: 'FAIL',
        risk_level: 'RED',
        failures: [
          {
            check: 'confidence-mismatch',
            detail: 'Result confidence 0.6 does not match verdict CONFIRMED',
            severity: 'warning',
          },
        ],
        caveats: [],
        confidence_in_validation: 0.5,
      };

      const input: ValidationInput = {
        query: 'getUserById signature',
        toolName: 'search',
        toolResult: {
          results: [{ confidence: 0.6, source: 'sdk' }],
          verdict: 'CONFIRMED',
          index_version: '2026-03-25T10:00:00Z',
        },
      };

      const response = buildFailResponse(enforcerResult, input);

      expect(response.error.category).toBe('CONFIDENCE_MISMATCH');
      expect(response.error.severity).toBe('warning');
      expect(response.escalation.type).toBe('manual_verification');
      expect(response.customer_guidance.script).toBe(
        'Let me double-check this against the SDK source.'
      );
    });
  });

  describe('PARITY_GAP category', () => {
    test('maps to sdk_source_check with warning severity', () => {
      const enforcerResult: EnforcerResult = {
        verdict: 'FAIL',
        risk_level: 'RED',
        failures: [
          {
            check: 'parity-gap',
            detail: 'Field exists in OpenAPI but not wrapped in Terraform',
            severity: 'warning',
          },
        ],
        caveats: [],
        confidence_in_validation: 0.7,
      };

      const input: ValidationInput = {
        query: 'terraform-provider-okta user_status field',
        toolName: 'search',
        toolResult: {
          results: [{ confidence: 0.9, source: 'okta-api' }],
          verdict: 'CONFIRMED',
          index_version: '2026-03-25T10:00:00Z',
        },
      };

      const response = buildFailResponse(enforcerResult, input);

      expect(response.error.category).toBe('PARITY_GAP');
      expect(response.error.severity).toBe('warning');
      expect(response.escalation.type).toBe('sdk_source_check');
      expect(response.customer_guidance.script).toBe(
        'The API supports this, but the SDK hasn\'t wrapped it yet.'
      );
    });
  });

  describe('DEPRECATED category', () => {
    test('maps to none escalation with info severity', () => {
      const enforcerResult: EnforcerResult = {
        verdict: 'FAIL',
        risk_level: 'RED',
        failures: [
          {
            check: 'deprecated-feature',
            detail: 'Field is deprecated',
            severity: 'warning',
          },
        ],
        caveats: [],
        confidence_in_validation: 0.8,
      };

      const input: ValidationInput = {
        query: 'getUser deprecated method',
        toolName: 'search',
        toolResult: {
          results: [{ confidence: 0.95, source: 'sdk' }],
          verdict: 'CONFIRMED',
          index_version: '2026-03-25T10:00:00Z',
        },
      };

      const response = buildFailResponse(enforcerResult, input);

      expect(response.error.category).toBe('DEPRECATED');
      expect(response.error.severity).toBe('info');
      expect(response.escalation.type).toBe('none');
      expect(response.customer_guidance.script).toBe(
        'This was deprecated. Let me find the replacement.'
      );
    });
  });

  describe('SDK_FAMILY_MISMATCH category', () => {
    test('maps to manual_verification with critical severity', () => {
      const enforcerResult: EnforcerResult = {
        verdict: 'FAIL',
        risk_level: 'RED',
        failures: [
          {
            check: 'sdk-family-mismatch',
            detail: 'Result from okta-react but query mentions okta-sdk-nodejs',
            severity: 'critical',
          },
        ],
        caveats: [],
        confidence_in_validation: 0.3,
      };

      const input: ValidationInput = {
        query: 'okta-sdk-nodejs how to use',
        toolName: 'search',
        toolResult: {
          results: [{ confidence: 0.8, source: 'okta-react' }],
          verdict: 'CONFIRMED',
          index_version: '2026-03-25T10:00:00Z',
        },
      };

      const response = buildFailResponse(enforcerResult, input);

      expect(response.error.category).toBe('SDK_FAMILY_MISMATCH');
      expect(response.error.severity).toBe('critical');
      expect(response.escalation.type).toBe('manual_verification');
      expect(response.customer_guidance.script).toBe(
        'Let me find the right SDK reference for your platform.'
      );
    });
  });

  describe('CATEGORY_ERROR category', () => {
    test('maps to manual_verification with critical severity', () => {
      const enforcerResult: EnforcerResult = {
        verdict: 'FAIL',
        risk_level: 'RED',
        failures: [
          {
            check: 'category-error',
            detail: 'Result is field but query asks for endpoint',
            severity: 'critical',
          },
        ],
        caveats: [],
        confidence_in_validation: 0.2,
      };

      const input: ValidationInput = {
        query: 'POST /api/v1/users endpoint',
        toolName: 'search',
        toolResult: {
          results: [{ confidence: 0.85, source: 'sdk' }],
          verdict: 'CONFIRMED',
          index_version: '2026-03-25T10:00:00Z',
        },
      };

      const response = buildFailResponse(enforcerResult, input);

      expect(response.error.category).toBe('CATEGORY_ERROR');
      expect(response.error.severity).toBe('critical');
      expect(response.escalation.type).toBe('manual_verification');
      expect(response.customer_guidance.script).toBe(
        'Let me verify the exact usage for this operation.'
      );
    });
  });

  describe('VERSION_MISMATCH category', () => {
    test('maps to sdk_source_check with warning severity', () => {
      const enforcerResult: EnforcerResult = {
        verdict: 'FAIL',
        risk_level: 'RED',
        failures: [
          {
            check: 'version-mismatch',
            detail: 'Result from v6.0 but query asks about v5.0',
            severity: 'warning',
          },
        ],
        caveats: [],
        confidence_in_validation: 0.65,
      };

      const input: ValidationInput = {
        query: 'okta-sdk-golang v5.0 getUser',
        toolName: 'search',
        toolResult: {
          results: [{ confidence: 0.8, source: 'okta-sdk-golang' }],
          verdict: 'PROBABLE',
          index_version: '2026-03-25T10:00:00Z',
        },
      };

      const response = buildFailResponse(enforcerResult, input);

      expect(response.error.category).toBe('VERSION_MISMATCH');
      expect(response.error.severity).toBe('warning');
      expect(response.escalation.type).toBe('sdk_source_check');
      expect(response.customer_guidance.script).toBe(
        'Let me check this against your specific SDK version.'
      );
    });
  });

  describe('OPERATION_CONTEXT category', () => {
    test('maps to openapi_spec_check with warning severity', () => {
      const enforcerResult: EnforcerResult = {
        verdict: 'FAIL',
        risk_level: 'RED',
        failures: [
          {
            check: 'operation-context',
            detail: 'Field exists but not for POST operations',
            severity: 'warning',
          },
        ],
        caveats: [],
        confidence_in_validation: 0.7,
      };

      const input: ValidationInput = {
        query: 'POST endpoint accept field',
        toolName: 'search',
        toolResult: {
          results: [{ confidence: 0.88, source: 'sdk' }],
          verdict: 'PROBABLE',
          index_version: '2026-03-25T10:00:00Z',
        },
      };

      const response = buildFailResponse(enforcerResult, input);

      expect(response.error.category).toBe('OPERATION_CONTEXT');
      expect(response.error.severity).toBe('warning');
      expect(response.escalation.type).toBe('openapi_spec_check');
      expect(response.customer_guidance.script).toBe(
        'Let me verify which operations support this field.'
      );
    });
  });

  describe('INCOMPLETE category', () => {
    test('maps to manual_verification with info severity', () => {
      const enforcerResult: EnforcerResult = {
        verdict: 'FAIL',
        risk_level: 'RED',
        failures: [
          {
            check: 'incomplete-data',
            detail: 'Only 1 source found, need at least 2 for confidence',
            severity: 'warning',
          },
        ],
        caveats: [],
        confidence_in_validation: 0.5,
      };

      const input: ValidationInput = {
        query: 'complex feature query',
        toolName: 'search',
        toolResult: {
          results: [{ confidence: 0.7, source: 'one-sdk' }],
          verdict: 'PROBABLE',
          index_version: '2026-03-25T10:00:00Z',
        },
      };

      const response = buildFailResponse(enforcerResult, input);

      expect(response.error.category).toBe('INCOMPLETE');
      expect(response.error.severity).toBe('info');
      expect(response.escalation.type).toBe('manual_verification');
      expect(response.customer_guidance.script).toBe(
        'I have partial information — let me get the full picture.'
      );
    });

    test('includes retry_suggestion for INCOMPLETE', () => {
      const enforcerResult: EnforcerResult = {
        verdict: 'FAIL',
        risk_level: 'RED',
        failures: [
          {
            check: 'incomplete-data',
            detail: 'Insufficient coverage',
            severity: 'warning',
          },
        ],
        caveats: [],
        confidence_in_validation: 0.5,
      };

      const input: ValidationInput = {
        query: 'partial info',
        toolName: 'search',
        toolResult: {
          results: [{ confidence: 0.7, source: 'one-sdk' }],
          verdict: 'PROBABLE',
          index_version: '2026-03-25T10:00:00Z',
        },
      };

      const response = buildFailResponse(enforcerResult, input);

      expect(response.retry_suggestion).toBeDefined();
      expect(response.retry_suggestion?.should_retry).toBe(true);
    });
  });

  describe('FRESHNESS_RISK category', () => {
    test('maps to refresh_index with info severity', () => {
      const enforcerResult: EnforcerResult = {
        verdict: 'FAIL',
        risk_level: 'RED',
        failures: [
          {
            check: 'freshness-risk',
            detail: 'Fast-moving feature area',
            severity: 'warning',
          },
        ],
        caveats: [],
        confidence_in_validation: 0.75,
      };

      const input: ValidationInput = {
        query: 'new Okta feature released this week',
        toolName: 'search',
        toolResult: {
          results: [{ confidence: 0.8, source: 'sdk' }],
          verdict: 'PROBABLE',
          index_version: '2026-03-25T10:00:00Z',
        },
      };

      const response = buildFailResponse(enforcerResult, input);

      expect(response.error.category).toBe('FRESHNESS_RISK');
      expect(response.error.severity).toBe('info');
      expect(response.escalation.type).toBe('refresh_index');
      expect(response.customer_guidance.script).toBe(
        'This is a fast-moving area — let me get the latest.'
      );
    });
  });

  describe('context field population', () => {
    test('includes original_query from input', () => {
      const enforcerResult: EnforcerResult = {
        verdict: 'FAIL',
        risk_level: 'RED',
        failures: [
          { check: 'test', detail: 'test', severity: 'warning' },
        ],
        caveats: [],
        confidence_in_validation: 0.5,
      };

      const input: ValidationInput = {
        query: 'My specific question about Okta',
        toolName: 'search',
        toolResult: {
          results: [],
          verdict: 'UNKNOWN',
          index_version: '2026-03-25T10:00:00Z',
        },
      };

      const response = buildFailResponse(enforcerResult, input);

      expect(response.context.original_query).toBe('My specific question about Okta');
    });

    test('includes tool from input', () => {
      const enforcerResult: EnforcerResult = {
        verdict: 'FAIL',
        risk_level: 'RED',
        failures: [
          { check: 'test', detail: 'test', severity: 'warning' },
        ],
        caveats: [],
        confidence_in_validation: 0.5,
      };

      const input: ValidationInput = {
        query: 'test',
        toolName: 'traverse',
        toolResult: {
          results: [],
          verdict: 'UNKNOWN',
          index_version: '2026-03-25T10:00:00Z',
        },
      };

      const response = buildFailResponse(enforcerResult, input);

      expect(response.context.tool).toBe('traverse');
    });

    test('includes index_version from toolResult', () => {
      const enforcerResult: EnforcerResult = {
        verdict: 'FAIL',
        risk_level: 'RED',
        failures: [
          { check: 'test', detail: 'test', severity: 'warning' },
        ],
        caveats: [],
        confidence_in_validation: 0.5,
      };

      const input: ValidationInput = {
        query: 'test',
        toolName: 'search',
        toolResult: {
          results: [],
          verdict: 'UNKNOWN',
          index_version: '2026-03-24T15:00:00Z',
        },
      };

      const response = buildFailResponse(enforcerResult, input);

      expect(response.context.index_version).toBe('2026-03-24T15:00:00Z');
    });
  });

  describe('escalation steps', () => {
    test('includes escalation steps array', () => {
      const enforcerResult: EnforcerResult = {
        verdict: 'FAIL',
        risk_level: 'RED',
        failures: [
          { check: 'test', detail: 'test', severity: 'warning' },
        ],
        caveats: [],
        confidence_in_validation: 0.5,
      };

      const input: ValidationInput = {
        query: 'test',
        toolName: 'search',
        toolResult: {
          results: [],
          verdict: 'UNKNOWN',
          index_version: '2026-03-25T10:00:00Z',
        },
      };

      const response = buildFailResponse(enforcerResult, input);

      expect(Array.isArray(response.escalation.steps)).toBe(true);
      expect(response.escalation.steps.length).toBeGreaterThan(0);
    });
  });

  describe('customer_guidance tone', () => {
    test('sets appropriate tone for NO_DATA', () => {
      const enforcerResult: EnforcerResult = {
        verdict: 'FAIL',
        risk_level: 'RED',
        failures: [
          { check: 'test', detail: 'test', severity: 'warning' },
        ],
        caveats: [],
        confidence_in_validation: 0.5,
      };

      const input: ValidationInput = {
        query: 'test',
        toolName: 'search',
        toolResult: {
          results: [],
          verdict: 'UNKNOWN',
          index_version: '2026-03-25T10:00:00Z',
        },
      };

      const response = buildFailResponse(enforcerResult, input);

      expect(['helpful_honest', 'technical_detail', 'apologetic']).toContain(
        response.customer_guidance.tone
      );
    });
  });

  describe('complete response structure', () => {
    test('returns complete EnforcerFailResponse', () => {
      const enforcerResult: EnforcerResult = {
        verdict: 'FAIL',
        risk_level: 'RED',
        failures: [
          {
            check: 'confidence-mismatch',
            detail: 'Low confidence on high-severity query',
            severity: 'warning',
          },
        ],
        caveats: [],
        confidence_in_validation: 0.4,
      };

      const input: ValidationInput = {
        query: 'critical API behavior',
        toolName: 'search',
        toolResult: {
          results: [{ confidence: 0.6, source: 'sdk' }],
          verdict: 'PROBABLE',
          index_version: '2026-03-25T10:00:00Z',
        },
      };

      const response = buildFailResponse(enforcerResult, input);

      expect(response.verdict).toBe('ENFORCER_BLOCKED');
      expect(response.error).toBeDefined();
      expect(response.error.category).toBe('CONFIDENCE_MISMATCH');
      expect(response.error.title).toBeDefined();
      expect(response.error.reason).toBeDefined();
      expect(response.error.severity).toBe('warning');
      expect(response.escalation).toBeDefined();
      expect(response.escalation.type).toBeDefined();
      expect(response.escalation.steps).toBeDefined();
      expect(response.customer_guidance).toBeDefined();
      expect(response.customer_guidance.script).toBeDefined();
      expect(response.context).toBeDefined();
      expect(response.context.original_query).toBe('critical API behavior');
      expect(response.context.tool).toBe('search');
      expect(response.context.index_version).toBe('2026-03-25T10:00:00Z');
    });
  });
});
