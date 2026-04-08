import { describe, expect, test } from 'bun:test';
import { attachTrustSignals, formatToolResult } from '../src/formatter';
import type {
  FetchArticleToolOutput,
  SearchToolOutput,
  SessionStartToolOutput,
} from '../src/tool-output';
import type { EnforcerResult } from '../src/enforcer/types';

describe('formatter', () => {
  test('formats search results using canonical tool output type', () => {
    const result = {
      results: [
        {
          node_id: 'node_1',
          name: 'okta/users/list',
          type: 'api_operation',
          source: 'spec',
          snippet: 'Lists every user in the org.',
          confidence: 0.98,
          rank: 1,
        },
      ],
      verdict: 'CONFIRMED',
      topConfidence: 0.98,
      result_count: 1,
      limit: 20,
      has_more: false,
      coverage: ['spec'],
      gaps: [],
      index_version: '2026-03-28',
      explain: {
        classifier: null,
        tier_breakdown: [],
        blend_weights: {
          tier1: 1,
          tier2: 0,
        },
        gaps: [],
      },
    } satisfies SearchToolOutput;

    const formatted = formatToolResult('search', result);

    expect(formatted).toContain('✅ CONFIRMED');
    expect(formatted).toContain('1 result');
    expect(formatted).toContain('users/list');
    expect(formatted).toContain('Searched: spec');
    expect(formatted).toContain('Index: 2026-03-28');
  });

  test('formats fetch_article flags in stable order', () => {
    const result = {
      markdown: '# Article\n\nBody text',
      url: 'https://developer.okta.com/docs/reference/test',
      cached: true,
      stale: false,
      truncated: true,
      full_length: 2048,
      crawled_at: '2026-03-28T00:00:00.000Z',
      verdict: 'CONFIRMED',
      already_indexed: true,
      indexed_node_id: 'doc_123',
      index_version: '2026-03-28',
    } satisfies FetchArticleToolOutput;

    const formatted = formatToolResult('fetch_article', result);

    expect(formatted).toContain('cached, truncated, already indexed');
    expect(formatted).toContain('Node: doc_123');
    expect(formatted).toContain('# Article');
  });

  test('formats session_start coverage and top gaps', () => {
    const result = {
      db_stats: {
        nodes: 1234,
        edges: 5678,
        last_sync: '2026-03-28T00:00:00.000Z',
        last_crawl: null,
      },
      stale: true,
      stale_edges_count: 12,
      top_gaps: [
        { query: 'how to rotate tokens', count: 3 },
      ],
      coverage: {
        sdks: ['okta-sdk-nodejs', 'okta-sdk-golang'],
        specs: ['2026.03.0'],
        missing: ['21 parity gaps', '2 manifest gaps'],
        sdk_family_count: 5,
        canonical_sdk_method_count: 1234,
        endpoint_count: 728,
        endpoint_chunk_pct: 94,
        indexed_spec_family_count: 3,
        repo_spec_count: 3,
        parity_gap_count: 21,
        manifest_gap_count: 2,
      },
      components: ['search', 'classifier'],
      message: 'Ready for requests.',
      verdict: 'PROBABLE',
      index_version: '2026-03-28',
    } satisfies SessionStartToolOutput;

    const formatted = formatToolResult('session_start', result);

    expect(formatted).toContain('Oktanaut index ready');
    expect(formatted).toContain('STALE');
    expect(formatted).toContain('SDK coverage: 5 families · 1,234 canonical methods');
    expect(formatted).toContain('OpenAPI: 3 spec families · 728 endpoints · 94% chunked');
    expect(formatted).toContain('Coverage gaps: 21 parity · 2 manifest');
    expect(formatted).toContain('Top unknown queries:');
    expect(formatted).toContain('"how to rotate tokens" (3x)');
  });

  test('falls back to legacy session_start coverage fields when summary metrics are absent', () => {
    const result = {
      db_stats: {
        nodes: 100,
        edges: 200,
        last_sync: '2026-03-28T00:00:00.000Z',
        last_crawl: null,
      },
      stale: false,
      stale_edges_count: 0,
      top_gaps: [],
      coverage: {
        sdks: ['node', 'go'],
        specs: ['2024.06.0'],
        missing: ['terraform'],
      },
      components: ['search'],
      message: 'Ready.',
      verdict: 'CONFIRMED',
      index_version: '2026-03-28',
    } satisfies SessionStartToolOutput;

    const formatted = formatToolResult('session_start', result);

    expect(formatted).toContain('SDKs indexed: node, go');
    expect(formatted).toContain('Specs indexed: 2024.06.0');
    expect(formatted).toContain('Missing coverage: terraform');
  });

  test('falls back to json for unknown tool names', () => {
    const formatted = formatToolResult('unknown_tool', { ok: true, count: 2 });

    expect(formatted).toBe(JSON.stringify({ ok: true, count: 2 }));
  });

  test('appends yellow enforcer caveats to formatted output', () => {
    const enforcerResult: EnforcerResult = {
      verdict: 'PASS_WITH_CAVEATS',
      risk_level: 'YELLOW',
      failures: [],
      caveats: [
        { type: 'deprecated', message: 'This API is deprecated' },
      ],
      confidence_in_validation: 0.8,
    };

    const formatted = attachTrustSignals('Result body', enforcerResult);

    expect(formatted).toContain('⚠️ Enforcer: YELLOW');
    expect(formatted).toContain('This API is deprecated');
    expect(formatted).toContain('Result body');
  });
});
