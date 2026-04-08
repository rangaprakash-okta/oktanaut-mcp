import { describe, expect, test } from 'bun:test';
import { DB } from '../src/db';
import { OktanautError, isOktanautError } from '../src/errors';
import { validateToolResult } from '../src/tool-output';
import { sessionStart } from '../src/tools/session-start';

describe('tool output validation', () => {
  test('accepts valid session_start output', () => {
    const db = new DB(':memory:');
    db.migrate();

    const result = sessionStart(db);
    const validated = validateToolResult('session_start', result);

    expect(validated.verdict).toBe(result.verdict);
    expect(validated.db_stats.nodes).toBe(0);

    db.close();
  });

  test('throws typed contract error for invalid search output', () => {
    expect(() => validateToolResult('search', {
      results: [],
      verdict: 'CONFIRMED',
      topConfidence: 1,
      gaps: [],
      index_version: 'test-index',
    })).toThrow(OktanautError);

    try {
      validateToolResult('search', {
        results: [],
        verdict: 'CONFIRMED',
        topConfidence: 1,
        gaps: [],
        index_version: 'test-index',
      });
      throw new Error('expected validation to throw');
    } catch (err: unknown) {
      expect(isOktanautError(err)).toBe(true);
      expect((err as OktanautError).code).toBe('INVALID_TOOL_OUTPUT');
      expect((err as OktanautError).publicMessage).toContain('search');
    }
  });
});
