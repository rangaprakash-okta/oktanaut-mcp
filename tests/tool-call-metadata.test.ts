import { describe, expect, test } from 'bun:test';
import {
  buildEnforcerQuerySnippet,
  buildToolInputLogSnippet,
  buildToolResultSnippet,
  getToolResultMetrics,
} from '../src/tool-call-metadata';

describe('tool-call-metadata', () => {
  test('buildToolInputLogSnippet treats missing args as empty object', () => {
    expect(buildToolInputLogSnippet(undefined)).toBe('{}');
    expect(buildToolInputLogSnippet(null)).toBe('{}');
  });

  test('buildToolInputLogSnippet truncates serialized input safely', () => {
    const snippet = buildToolInputLogSnippet({
      query: 'x'.repeat(200),
    });

    expect(snippet.length).toBe(100);
    expect(snippet.startsWith('{"query":"')).toBe(true);
  });

  test('buildToolInputLogSnippet falls back on unserializable input', () => {
    const snippet = buildToolInputLogSnippet({ size: 1n });

    expect(snippet).toContain('"error":"UNSERIALIZABLE"');
    expect(snippet).toContain('BigInt');
  });

  test('buildEnforcerQuerySnippet truncates extracted query', () => {
    const snippet = buildEnforcerQuerySnippet('search', {
      query: 'q'.repeat(250),
    });

    expect(snippet.length).toBe(200);
    expect(snippet).toBe('q'.repeat(200));
  });

  test('buildToolResultSnippet truncates serialized result safely', () => {
    const snippet = buildToolResultSnippet({
      results: Array.from({ length: 20 }, (_, index) => ({ id: index, value: 'entry' })),
    });

    expect(snippet.length).toBe(500);
    expect(snippet.startsWith('{"results":[')).toBe(true);
  });

  test('getToolResultMetrics returns verdict and result count for known shapes', () => {
    expect(getToolResultMetrics({
      verdict: 'CONFIRMED',
      results: [{ id: 1 }, { id: 2 }],
    })).toEqual({
      verdict: 'CONFIRMED',
      itemCount: 2,
    });

    expect(getToolResultMetrics({
      verdict: 'PROBABLE',
      edges: [{ id: 1 }],
    })).toEqual({
      verdict: 'PROBABLE',
      itemCount: 1,
    });

    expect(getToolResultMetrics({
      verdict: 'CONFIRMED',
      changes: [{ id: 1 }, { id: 2 }, { id: 3 }],
    })).toEqual({
      verdict: 'CONFIRMED',
      itemCount: 3,
    });
  });

  test('getToolResultMetrics leaves unsupported shapes unchanged', () => {
    expect(getToolResultMetrics('plain string')).toEqual({});
    expect(getToolResultMetrics({
      verdict: 'CONFIRMED',
      sdk_implementations: [{ id: 1 }],
    })).toEqual({
      verdict: 'CONFIRMED',
      itemCount: undefined,
    });
  });
});
