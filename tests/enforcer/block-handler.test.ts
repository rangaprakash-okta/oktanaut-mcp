import { describe, expect, test } from 'bun:test';
import { handleEnforcerBlock, persistEnforcerFailures } from '../../src/enforcer/block-handler';
import type { EnforcerResult, ValidationInput } from '../../src/enforcer/types';

describe('enforcer block handler', () => {
  test('persists every failure row and returns blocked response', () => {
    const inserted: Array<Record<string, unknown>> = [];
    const db = {
      insertEnforcerFailure(entry: Record<string, unknown>) {
        inserted.push(entry);
      },
    };

    const enforcerResult: EnforcerResult = {
      verdict: 'FAIL',
      risk_level: 'RED',
      failures: [
        { check: 'no-results', detail: 'Nothing matched', severity: 'warning' },
        { check: 'confidence-mismatch', detail: 'Confidence too low', severity: 'warning' },
      ],
      caveats: [],
      confidence_in_validation: 1,
      audit_id: 42,
    };

    const input: ValidationInput = {
      query: 'q'.repeat(250),
      toolName: 'search',
      toolResult: {
        verdict: 'UNKNOWN',
        results: [],
        index_version: '2026-03-28T00:00:00.000Z',
      },
    };

    const response = handleEnforcerBlock(db, enforcerResult, input);

    expect(inserted).toHaveLength(2);
    expect(inserted[0]).toMatchObject({
      audit_id: 42,
      rule_id: 'no-results',
      tool: 'search',
      query: 'q'.repeat(200),
    });
    expect(inserted[0]?.tool_result_snippet).toContain('"verdict":"UNKNOWN"');
    expect(response.verdict).toBe('ENFORCER_BLOCKED');
    expect(response.context.original_query).toBe('q'.repeat(250));
    expect(response.error.category).toBe('NO_DATA');
  });

  test('skips persistence when audit id is missing', () => {
    const inserted: Array<Record<string, unknown>> = [];
    const db = {
      insertEnforcerFailure(entry: Record<string, unknown>) {
        inserted.push(entry);
      },
    };

    const enforcerResult: EnforcerResult = {
      verdict: 'FAIL',
      risk_level: 'RED',
      failures: [
        { check: 'index-freshness', detail: 'Index too old', severity: 'warning' },
      ],
      caveats: [],
      confidence_in_validation: 1,
    };

    persistEnforcerFailures(db, enforcerResult, {
      query: 'stale query',
      toolName: 'search',
      toolResult: { verdict: 'PROBABLE', results: [] },
    });

    expect(inserted).toHaveLength(0);
  });
});
