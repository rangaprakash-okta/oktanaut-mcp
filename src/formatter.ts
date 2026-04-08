// ============================================================================
// MCP Response Formatter — pretty-prints tool output for Claude Code display
// Pure cosmetic layer — no logic changes, same data, readable format
// ============================================================================

import type { OktanautOutputMode } from './config';
import type {
  CheckParityToolOutput,
  FetchArticleToolOutput,
  GetBreakingChangesToolOutput,
  SearchToolOutput,
  SessionStartToolOutput,
  TraverseToolOutput,
} from './tool-output';

// ── Verdict badges ──────────────────────────────────────────────────────────

const VERDICT_BADGE: Record<string, string> = {
  CONFIRMED: '✅ CONFIRMED',
  PROBABLE: '🔶 PROBABLE',
  UNDOCUMENTED: '📄 UNDOCUMENTED',
  UNKNOWN: '⚠️  UNKNOWN',
  UNSUPPORTED: '🚫 UNSUPPORTED',
  TIMEOUT: '⏱️  TIMEOUT',
};

function badge(verdict: string): string {
  return VERDICT_BADGE[verdict] ?? `❓ ${verdict}`;
}

function cleanSnippet(text: string, maxLen = 120): string {
  const cleaned = text.replace(/\n/g, ' ').replace(/\s+/g, ' ').trim();
  return cleaned.length > maxLen ? cleaned.slice(0, maxLen) + '…' : cleaned;
}

function shortName(fullName: string): string {
  const parts = fullName.split('/');
  return parts.length <= 2 ? fullName : parts.slice(-2).join('/');
}

// ── Tool formatters ─────────────────────────────────────────────────────────

function formatSearch(r: SearchToolOutput): string {
  const count = r.results.length;
  const lines: string[] = [
    count > 0
      ? `${badge(r.verdict)} — ${count} result${count !== 1 ? 's' : ''}`
      : `${badge(r.verdict)} — no results`,
    '',
  ];

  for (let i = 0; i < r.results.length; i++) {
    const item = r.results[i];
    const label = shortName(item.name);
    lines.push(` ${i + 1}. ${label}  (${item.source} · ${item.type})`);
    if (item.snippet) {
      lines.push(`    - ${cleanSnippet(item.snippet)}`);
    }
    lines.push(`    → ${item.node_id}`);
    if (i < r.results.length - 1) lines.push('');
  }

  lines.push('');
  lines.push(`Searched: ${r.coverage.join(', ')}`);
  if (r.gaps.length > 0) {
    lines.push(`Gaps: ${r.gaps.join(', ')}`);
  }
  lines.push(`Index: ${r.index_version}`);

  return lines.join('\n');
}

function formatTraverse(r: TraverseToolOutput): string {
  const origin = r.origin ? r.origin.name : '(unknown)';
  const lines: string[] = [
    `${badge(r.verdict)} — ${r.edges.length} edge${r.edges.length !== 1 ? 's' : ''} from ${origin}`,
    '',
  ];

  for (const edge of r.edges) {
    const target = shortName(edge.target_node.name);
    lines.push(` ─ ${edge.relationship} → ${target}  (${edge.target_node.source} · ${edge.target_node.type})`);
    if (edge.statement) {
      lines.push(`   ${cleanSnippet(edge.statement, 150)}`);
    }
    lines.push(`   confidence: ${edge.confidence}  id: ${edge.target_node.id}`);
    lines.push('');
  }

  if (r.truncated) lines.push('(results truncated)');
  lines.push(`Depth: ${r.path_length}  Index: ${r.index_version}`);

  return lines.join('\n');
}

function formatCheckParity(r: CheckParityToolOutput): string {
  const lines: string[] = [
    `${badge(r.verdict)} — ${r.summary}`,
    `Identifier: ${r.identifier}`,
    '',
  ];

  if (r.spec_definition) {
    lines.push(`OpenAPI spec: ${r.spec_definition.relationship}  (confidence: ${r.spec_definition.confidence}, source: ${r.spec_definition.source})`);
    lines.push('');
  }

  if (r.sdk_implementations.length > 0) {
    lines.push(`SDK implementations (${r.sdk_implementations.length}):`);
    for (const impl of r.sdk_implementations) {
      lines.push(`  • ${impl.target}  (${impl.relationship}, confidence: ${impl.confidence})`);
    }
    lines.push('');
  }

  if (r.terraform_exposure.length > 0) {
    lines.push(`Terraform coverage (${r.terraform_exposure.length}):`);
    for (const tf of r.terraform_exposure) {
      lines.push(`  • ${tf.target}  (${tf.relationship}, confidence: ${tf.confidence})`);
    }
    lines.push('');
  }

  if (r.parity_gaps.length > 0) {
    lines.push(`Parity gaps (${r.parity_gaps.length}):`);
    for (const gap of r.parity_gaps) {
      lines.push(`  • ${gap.target}  (${gap.source})`);
      if (gap.statement) lines.push(`    ${cleanSnippet(gap.statement, 150)}`);
    }
    lines.push('');
  }

  lines.push(`Index: ${r.index_version}`);
  return lines.join('\n');
}

function formatFetchArticle(r: FetchArticleToolOutput): string {
  const flags = [
    r.cached ? 'cached' : 'fresh',
    r.stale ? 'stale' : null,
    r.truncated ? 'truncated' : null,
    r.already_indexed ? 'already indexed' : null,
  ].filter(Boolean).join(', ');

  const lines: string[] = [
    `${badge(r.verdict)} — fetched ${r.url}  (${flags})`,
  ];

  if (r.already_indexed && r.indexed_node_id) {
    lines.push(`Node: ${r.indexed_node_id}`);
  }

  lines.push('', r.markdown);

  return lines.join('\n');
}

function formatBreakingChanges(r: GetBreakingChangesToolOutput): string {
  const lines: string[] = [
    `${badge(r.verdict)} — ${r.changes.length} breaking change${r.changes.length !== 1 ? 's' : ''} for ${r.sdk}`,
    `Version range: ${r.version_range_searched}`,
    '',
  ];

  for (const ch of r.changes) {
    const icon = ch.relationship === 'REPLACED_BY' ? '🔄' : '💥';
    lines.push(`${icon} ${ch.affected}  (${ch.version})`);
    if (ch.statement) {
      lines.push(`  ${cleanSnippet(ch.statement, 200)}`);
    }
    if (ch.replacement) {
      lines.push(`  Replaced by: ${ch.replacement}`);
    }
    if (ch.migration_docs.length > 0) {
      for (const doc of ch.migration_docs) {
        lines.push(`  📖 ${doc.title ?? doc.url}`);
      }
    }
    lines.push('');
  }

  lines.push(`Index: ${r.index_version}`);
  return lines.join('\n');
}

function formatSessionStart(r: SessionStartToolOutput): string {
  const staleFlag = r.stale ? '⚠️  STALE' : '✅ Fresh';
  const lines: string[] = [
    `Oktanaut index ready  ${staleFlag}`,
    `${r.db_stats.nodes.toLocaleString()} nodes · ${r.db_stats.edges.toLocaleString()} edges`,
    `Last sync: ${r.db_stats.last_sync ?? 'never'}`,
    `Last crawl: ${r.db_stats.last_crawl ?? 'never'}`,
    `Components: ${r.components.length}`,
  ];

  if (r.stale_edges_count > 0) {
    lines.push(`Stale edges: ${r.stale_edges_count}`);
  }

  if (r.coverage) {
    if (typeof r.coverage.sdk_family_count === 'number' && typeof r.coverage.canonical_sdk_method_count === 'number') {
      lines.push(`SDK coverage: ${r.coverage.sdk_family_count} families · ${r.coverage.canonical_sdk_method_count.toLocaleString()} canonical methods`);
    } else if (r.coverage.sdks.length > 0) {
      lines.push(`SDKs indexed: ${r.coverage.sdks.join(', ')}`);
    }

    if (typeof r.coverage.endpoint_count === 'number') {
      const openApiParts: string[] = [];
      if (typeof r.coverage.indexed_spec_family_count === 'number' && r.coverage.indexed_spec_family_count > 0) {
        openApiParts.push(`${r.coverage.indexed_spec_family_count} spec ${r.coverage.indexed_spec_family_count === 1 ? 'family' : 'families'}`);
      }
      openApiParts.push(`${r.coverage.endpoint_count.toLocaleString()} endpoints`);
      if (typeof r.coverage.endpoint_chunk_pct === 'number') {
        openApiParts.push(`${r.coverage.endpoint_chunk_pct}% chunked`);
      }
      lines.push(`OpenAPI: ${openApiParts.join(' · ')}`);
    } else if (r.coverage.specs.length > 0) {
      lines.push(`Specs indexed: ${r.coverage.specs.join(', ')}`);
    }

    if (typeof r.coverage.parity_gap_count === 'number' || typeof r.coverage.manifest_gap_count === 'number') {
      const gapParts: string[] = [];
      if ((r.coverage.parity_gap_count ?? 0) > 0) {
        gapParts.push(`${r.coverage.parity_gap_count!.toLocaleString()} parity`);
      }
      if ((r.coverage.manifest_gap_count ?? 0) > 0) {
        gapParts.push(`${r.coverage.manifest_gap_count} manifest`);
      }
      lines.push(`Coverage gaps: ${gapParts.length > 0 ? gapParts.join(' · ') : 'none'}`);
    } else if (r.coverage.missing.length > 0) {
      lines.push(`Missing coverage: ${r.coverage.missing.join(', ')}`);
    }
  }

  if (r.top_gaps && r.top_gaps.length > 0) {
    lines.push('');
    lines.push('Top unknown queries:');
    for (const gap of r.top_gaps) {
      lines.push(`  • "${gap.query}" (${gap.count}x)`);
    }
  }

  lines.push('');
  lines.push(r.message);

  return lines.join('\n');
}

// ── Public API ──────────────────────────────────────────────────────────────

const TOOL_FORMATTERS: Record<string, (result: unknown) => string> = {
  search: formatSearch as (r: unknown) => string,
  traverse: formatTraverse as (r: unknown) => string,
  check_parity: formatCheckParity as (r: unknown) => string,
  fetch_article: formatFetchArticle as (r: unknown) => string,
  get_breaking_changes: formatBreakingChanges as (r: unknown) => string,
  session_start: formatSessionStart as (r: unknown) => string,
};

export function formatToolResult(
  toolName: string,
  result: unknown,
  outputMode: OktanautOutputMode = 'pretty',
): string {
  if (outputMode === 'json') {
    return JSON.stringify(result);
  }

  if (!result || typeof result !== 'object') {
    return JSON.stringify(result);
  }

  const formatter = TOOL_FORMATTERS[toolName];
  return formatter ? formatter(result) : JSON.stringify(result);
}

// ── Enforcer Integration ─────────────────────────────────────────────────────

/**
 * Attach enforcer caveats to formatted output.
 * Returns unchanged if no caveats. Handles both YELLOW and RED risk levels.
 */
export function attachTrustSignals(formatted: string, enforcerResult: { verdict: string; risk_level: string; caveats: Array<{ message: string }> }): string {
  if (enforcerResult.caveats.length === 0) return formatted;
  if (enforcerResult.risk_level === 'RED') {
    return formatted + `\n\n🔴 Enforcer: RED — ${enforcerResult.caveats.map(c => c.message).join('; ')}`;
  }
  if (enforcerResult.risk_level === 'YELLOW') {
    return formatted + `\n\n⚠️ Enforcer: YELLOW — ${enforcerResult.caveats.map(c => c.message).join('; ')}`;
  }
  return formatted;
}

export function attachStructuredTrustSignals(
  result: unknown,
  enforcerResult: { verdict: string; risk_level: string; caveats: Array<{ message: string }> },
): unknown {
  const payload = {
    verdict: enforcerResult.verdict,
    risk_level: enforcerResult.risk_level,
    caveats: enforcerResult.caveats,
  };

  if (!result || typeof result !== 'object') {
    return { result, enforcer: payload };
  }

  return {
    ...(result as Record<string, unknown>),
    enforcer: payload,
  };
}
