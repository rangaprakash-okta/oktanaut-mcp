import type { DB, NodeType, SourceType } from '../db';
import type { ClassifierResult } from '../classifier';
import { META } from '../meta';
import {
  CLASSIFIER_CONFIDENCE_THRESHOLD,
  CONFIDENCE_CONFIRMED,
  CONFIDENCE_FTS_ONLY,
  MAX_SEED_PROMOTIONS,
  verdictFromConfidence,
} from '../config';
import { sanitizePotentialPromptInjection } from '../policies';

export type OktaPlatform = 'oie' | 'classic';

export interface SearchInput {
  query: string;
  sources?: SourceType[];
  language?: string;
  node_types?: NodeType[];
  limit?: number;
  offset?: number;
  explain?: boolean;
  classifier?: ClassifierResult | null;
  platform?: OktaPlatform;
}

export interface PlatformContext {
  detected: OktaPlatform | null;
  signal: string;
  oie_only_count: number;
  classic_only_count: number;
  warnings: string[];
}

/**
 * Detect Okta platform ENGINE from query string. Fallback only — explicit `platform` param is preferred.
 * Sub-queries like "MFA_ENROLL" have no platform signal; Claude must pass `platform` explicitly.
 *
 * IMPORTANT: Detection keys off the ENGINE (Classic Engine vs Identity Engine), not the PRODUCT.
 * "OCI" (Okta Customer Identity) is a product that can run on EITHER engine — NOT a Classic signal.
 *
 * Signals derived from official Okta docs:
 * - developer.okta.com/docs/concepts/oie-intro/
 * - developer.okta.com/docs/guides/ie-limitations/main/
 * Key naming convention: Classic uses "factor" + "sign-on", OIE uses "authenticator" + "sign-in"
 */
export function detectPlatform(query: string): OktaPlatform | null {
  // Classic Engine signals: authn API, Classic-specific terminology and config
  // Word boundaries on sessionToken/stateToken prevent false positives on camelCase methods (getSessionToken)
  if (/\bclassic\s*engine\b|\/api\/v1\/authn\b|\bsignInWithCredentials\b|\bsessionToken\b|\bstateToken\b|\buseClassicEngine\b/i.test(query)) return 'classic';
  if (/\bsign.on\s*policy\b|\borg\s*mfa\b|\/api\/v1\/org\/factors\b|\/api\/v1\/registration\b/i.test(query)) return 'classic';

  // Identity Engine signals: IDX API, OIE-specific capabilities and terminology
  if (/\b(oie|identity\s*engine)\b|\bidx\b|interaction.code|passwordless|email\s*magic\s*link|okta\s*fastpass/i.test(query)) return 'oie';
  if (/\bauthenticator\s*enrollment\b|\bfactor.mode\b|\bapp\s*sign.in\s*policy\b|device\s*authorization\s*grant|universal\s*logout/i.test(query)) return 'oie';

  return null;
}

/** OIE-only repo prefixes and path patterns. Used as heuristic when nodes lack ONLY_WORKS_IN edges. */
const OIE_ONLY_PATTERNS = [
  /\bokta-idx-/,                        // okta-idx-swift, okta-idx-android, okta-idx-dotnet, okta-idx-java
  /\/identity-engine\//,                 // samples-golang/identity-engine/*, samples-android/identity-engine/*
  /\/OktaIdxAuth\//,                     // okta-mobile-swift OIE auth module
  /\/okta-idx-kotlin\//,                 // okta-mobile-kotlin IDX module
  /\bdocs\/guides\/oie-embedded-/,       // OIE embedded SDK guides
  /\bdocs\/guides\/pwd-optional-/,       // password-optional guides (OIE only)
  /\/idx\.md$/,                          // okta-auth-js/docs/idx.md
  /\/lib\/idx\//,                        // okta-auth-js/lib/idx/ module
  /\/migrate-from-authn-to-idx/,         // migration guides (context is OIE target)
];

/**
 * Heuristic: detect OIE-only results by repo name or file path patterns.
 * Covers the 36K+ nodes that don't have explicit ONLY_WORKS_IN edges.
 */
export function isOieOnlyByPath(nodeId: string): boolean {
  return OIE_ONLY_PATTERNS.some(p => p.test(nodeId));
}

/**
 * Count platform mismatches for a set of node IDs.
 * Shared between search and traverse to avoid duplicating the
 * ONLY_WORKS_IN edge counting logic.
 */
export function countPlatformMismatches(
  db: DB,
  nodeIds: string[],
  platform: OktaPlatform,
  pathHeuristic?: (nodeId: string) => boolean,
): { oieOnlyCount: number; classicOnlyCount: number } {
  const platformEdges = db.getEdgesFromBatch(nodeIds, 'ONLY_WORKS_IN');
  const targetPlatformId = `platform:${platform}`;
  const oppositePlatformId = platform === 'oie' ? 'platform:classic' : 'platform:oie';

  let oieOnlyCount = 0;
  let classicOnlyCount = 0;

  for (const nodeId of nodeIds) {
    const edges = platformEdges.get(nodeId) ?? [];
    if (edges.length > 0) {
      const platformTargets = new Set(edges.map(e => e.to_id));
      if (!platformTargets.has(targetPlatformId) && platformTargets.has(oppositePlatformId)) {
        if (platform === 'classic') oieOnlyCount++;
        else classicOnlyCount++;
      }
      continue;
    }
    if (pathHeuristic?.(nodeId)) {
      if (platform === 'classic') oieOnlyCount++;
    }
  }

  return { oieOnlyCount, classicOnlyCount };
}

interface ExplainOutput {
  classifier: {
    components: string[];
    intent: string;
    confidence: number;
    scope: 'hard' | 'soft' | 'none';
    timed_out?: boolean;
  } | null;
  tier_breakdown: Array<{
    tier: 1 | 2;
    node_id: string;
    score: number;
    matched: string;
  }>;
  blend_weights: { tier1: number; tier2: number };
  gaps: string[];
}

export interface SearchResult {
  results: Array<{
    node_id: string;
    name: string;
    type: string;
    source: string;
    snippet: string;
    confidence: number;
    url?: string;
    rank: number;
  }>;
  verdict: string;
  topConfidence: number;
  result_count: number;
  total_available: number;
  limit: number;
  offset: number;
  has_more: boolean;
  next_offset?: number;
  coverage: string[];
  gaps: string[];
  index_version: string;
  explain?: ExplainOutput;
  platform_context?: PlatformContext;
}

/**
 * Returns a weight multiplier for a node based on its type and file path.
 * Applied to blended FTS scores so high-authority files rank above noise.
 * Error codes and breaking changes get priority boost (Decision from new-oktanaut.md).
 */
export function nodeWeight(nodeName: string, nodeType?: string): number {
  // Error codes and breaking changes get priority boost — these are what DSEs need most
  if (nodeType === 'error_code') return 4.0;
  if (nodeType === 'breaking_change') return 1.5;

  // Help docs are high signal for developer questions
  if (nodeType === 'help_doc') return 2.5;

  // Downweight repos that pollute search with irrelevant content.
  // Identified via cognitive eval: these repos match common keywords but never help developers.
  if (nodeName.startsWith('file:customer-detections')) return 0.05;       // security hunt rules
  if (nodeName.startsWith('file:terraform-provider-oktapam')) return 0.1; // PAM, not core Okta
  if (nodeName.startsWith('file:samples-aspnet-webforms')) return 0.2;    // legacy WebForms

  // i18n and test files are low signal
  if (nodeName.includes('/i18n/') || nodeName.endsWith('.properties')) return 0.1;
  if (/\/tests?\/|\.test\.|\.spec\.|UnitTest|IntegrationTest|TestFixture|__tests__|_test\./i.test(nodeName)) return 0.1;

  // Named API method nodes: exactly "repoName/methodName" (two segments, no file extension)
  const parts = nodeName.split('/');
  const basename = parts[parts.length - 1] ?? '';
  if (parts.length === 2 && basename && !basename.includes('.')) return 3.0;

  // Root README and CHANGELOG are high signal
  if (basename === 'README.md' || basename === 'CHANGELOG.md') return 2.0;

  // docs/ subdirectory Markdown is moderate-high (developer guides)
  if (nodeName.includes('/docs/') && nodeName.endsWith('.md')) return 1.5;

  // Source files
  if (/\.(ts|tsx|js|jsx|go|java|py|cs|swift|kt|rb|php|rs)$/.test(nodeName)) return 1.0;

  return 1.0;
}

/** Language extensions map for filtering search results by SDK language */
const LANGUAGE_EXTENSIONS: Record<string, string[]> = {
  go: ['.go'],
  java: ['.java', '.gradle', '.kt'],
  javascript: ['.ts', '.tsx', '.js', '.jsx'],
  python: ['.py'],
  csharp: ['.cs'],
};

/**
 * Extract longest token ≥4 chars for fallback search.
 */
function extractBestToken(query: string): string | undefined {
  const tokens = query.split(/\s+/).filter(t => t.length >= 4).sort((a, b) => b.length - a.length);
  return tokens[0] && tokens[0] !== query ? tokens[0] : undefined;
}

/**
 * Normalise scores to [0,1] range.
 */
function normaliseScores(scores: number[]): number[] {
  if (scores.length === 0) return [];
  const min = Math.min(...scores);
  const max = Math.max(...scores);
  if (max === min) return scores.map(() => 1.0);
  // BM25 scores are negative — more negative = better match.
  // Invert so the best (most negative) score maps to 1.0 and worst to 0.0.
  // blendResults() sorts descending, so higher blended score = better result.
  return scores.map(s => (max - s) / (max - min));
}

/**
 * Blend Tier 1 (chunks) and Tier 2 (summaries) results.
 */
function blendResults(
  tier1: Array<{ node_id: string; rank: number }>,
  tier2: Array<{ node_id: string; rank: number }>
): {
  results: Array<{ node_id: string; blended_score: number; tier1_score?: number; tier2_score?: number }>;
  t1Normalised: number[];
  t2Normalised: number[];
  weights: { tier1: number; tier2: number };
} {
  const w1 = tier1.length > 0 ? (tier2.length > 0 ? 0.4 : 1.0) : 0;
  const w2 = tier2.length > 0 ? (tier1.length > 0 ? 0.6 : 1.0) : 0;

  const t1Normalised = normaliseScores(tier1.map(r => r.rank));
  const t2Normalised = normaliseScores(tier2.map(r => r.rank));

  const scoreMap = new Map<string, { blended: number; t1?: number; t2?: number }>();

  tier1.forEach((r, i) => {
    const existing = scoreMap.get(r.node_id) ?? { blended: 0 };
    scoreMap.set(r.node_id, {
      ...existing,
      blended: existing.blended + w1 * t1Normalised[i]!,
      t1: t1Normalised[i],
    });
  });

  tier2.forEach((r, i) => {
    const existing = scoreMap.get(r.node_id) ?? { blended: 0 };
    scoreMap.set(r.node_id, {
      ...existing,
      blended: existing.blended + w2 * t2Normalised[i]!,
      t2: t2Normalised[i],
    });
  });

  const results = Array.from(scoreMap.entries())
    .map(([node_id, scores]) => ({ node_id, blended_score: scores.blended, tier1_score: scores.t1, tier2_score: scores.t2 }))
    .sort((a, b) => b.blended_score - a.blended_score);

  return { results, t1Normalised, t2Normalised, weights: { tier1: w1, tier2: w2 } };
}

/**
 * Re-rank results based on classifier match.
 */
function reRankByClassifier<T extends { node_id: string; confidence: number }>(
  results: T[],
  classifierResult: ClassifierResult | null
): T[] {
  if (!classifierResult || classifierResult.confidence < CLASSIFIER_CONFIDENCE_THRESHOLD) return results;

  const isComponentMatch = (nodeId: string) =>
    classifierResult.components.some(c =>
      nodeId.toLowerCase().includes(c.toLowerCase().replace(/-/g, '').substring(0, 6))
    );

  if (classifierResult.confidence > 0.85) {
    const matched = results.filter(r => isComponentMatch(r.node_id));
    const unmatched = results.filter(r => !isComponentMatch(r.node_id));
    return [...matched, ...unmatched];
  }

  return results
    .map(r => ({ ...r, confidence: isComponentMatch(r.node_id) ? Math.min(r.confidence + 0.2, 1.0) : r.confidence }))
    .sort((a, b) => b.confidence - a.confidence);
}

export function search(db: DB, input: SearchInput): SearchResult {
  const limit = input.limit ?? 20;

  // Query Tier 1 (chunks_fts)
  let tier1Results = db.searchFTS(input.query, limit * 2);

  // Query Tier 2 (summaries_fts) - may not exist if --semantic hasn't been run
  let tier2Results: Array<{ node_id: string; summary: string; rank: number }> = [];
  try {
    tier2Results = db.searchSummariesFTS(input.query, limit * 2);
  } catch (err: unknown) {
    // summaries_fts table doesn't exist yet - proceed with Tier 1 only
    if ((err instanceof Error && err.message.includes('no such table'))) {
      tier2Results = [];
    } else {
      throw err;
    }
  }

  // If either tier returns no results, try the most selective single token.
  // Using the longest token (not first) avoids catastrophic scans on common
  // tokens like "okta" which match 551K chunks and take 368ms to BM25-score.
  const bestToken = (tier1Results.length === 0 || tier2Results.length === 0)
    ? extractBestToken(input.query)
    : null;

  if (tier1Results.length === 0 && bestToken) {
    tier1Results = db.searchFTS(bestToken, 10);
  }

  if (tier2Results.length === 0 && bestToken) {
    try {
      tier2Results = db.searchSummariesFTS(bestToken, 10);
    } catch (err: unknown) {
      if (!(err instanceof Error && err.message.includes('no such table'))) {
        throw err;
      }
    }
  }

  // Pre-filter noisy repos BEFORE blending — match common keywords but never help developers.
  const NOISY_PREFIXES = ['file:customer-detections', 'file:terraform-provider-oktapam'];
  const isNoisy = (nodeId: string) => NOISY_PREFIXES.some(p => nodeId.startsWith(p));
  tier1Results = tier1Results.filter(r => !isNoisy(r.node_id));
  tier2Results = tier2Results.filter(r => !isNoisy(r.node_id));

  // Blend Tier 1 and Tier 2 results
  const { results: blended, t1Normalised: blendT1Normalised, t2Normalised: blendT2Normalised, weights: blendWeights } = blendResults(tier1Results, tier2Results);

  // Batch-fetch all candidate nodes in one query (replaces N getNode calls)
  const candidateIds = [...new Set(blended.map(r => r.node_id))];
  const nodesMap = db.getNodesBatch(candidateIds);

  // Pre-build lookup maps for O(1) snippet resolution (avoids O(n²) find-in-loop)
  const tier1Map = new Map(tier1Results.map(r => [r.node_id, r]));
  const tier2Map = new Map(tier2Results.map(r => [r.node_id, r]));

  const results: SearchResult['results'] = [];
  const seenNodeIds = new Set<string>();

  for (const blendedResult of blended) {
    if (seenNodeIds.has(blendedResult.node_id)) continue;

    const node = nodesMap.get(blendedResult.node_id);
    if (!node) continue;
    if (input.sources && !input.sources.includes(node.source)) continue;
    if (input.node_types && !input.node_types.includes(node.type as NodeType)) continue;

    seenNodeIds.add(blendedResult.node_id);

    const tier1Match = tier1Map.get(blendedResult.node_id);
    const rawSnippet = tier1Match
      ? tier1Match.text
      : (tier2Map.get(blendedResult.node_id)?.summary ?? '');
    const snippet = (sanitizePotentialPromptInjection(
      rawSnippet,
      '[Content filtered — possible injection pattern detected]',
    ) ?? '').substring(0, 200);

    results.push({
      node_id: node.id,
      name: sanitizePotentialPromptInjection(
        node.name,
        '[Name filtered — possible injection pattern detected]',
      ) ?? node.name,
      type: node.type,
      source: node.source,
      snippet,
      confidence: 1.0,
      url: node.url,
      rank: blendedResult.blended_score,
    });
  }

  // Apply node weights to blended scores (multiplicative, not tiebreaker).
  // Ensures noisy repos get pushed down even with high FTS relevance.
  const weights = new Map(results.map(r => [r.node_id, nodeWeight(r.name, r.type)]));
  for (const r of results) {
    r.rank *= (weights.get(r.node_id) ?? 1);
  }
  results.sort((a, b) => b.rank - a.rank);

  // Batch-fetch both incoming edges (confidence) and outgoing DEPRECATED edges in 2 queries
  const resultIds = results.map(r => r.node_id);
  const edgesBatch = db.getEdgesToBatch(resultIds);
  const deprecatedBatch = db.getEdgesFromBatch(resultIds, 'DEPRECATED');
  for (const r of results) {
    const edges = edgesBatch.get(r.node_id) ?? [];
    // Exclude PARITY_GAP edges from max confidence calculation to downweight them
    const meaningfulEdges = edges.filter(e => e.relationship !== 'PARITY_GAP');
    r.confidence = meaningfulEdges.length > 0
      ? Math.max(...meaningfulEdges.map(e => e.confidence))
      : edges.length > 0
        ? Math.max(...edges.map(e => e.confidence)) * 0.9  // Slight penalty if only PARITY_GAP
        : CONFIDENCE_FTS_ONLY;

    if ((deprecatedBatch.get(r.node_id) ?? []).length > 0) {
      r.snippet += '\n⚠ DEPRECATED — verify against current Okta documentation before use';
    }
  }

  // Apply classifier re-ranking if provided
  const classifierResult = input.classifier ?? null;
  if (classifierResult) {
    const reRanked = reRankByClassifier(
      results.map(r => ({
        node_id: r.node_id,
        confidence: r.confidence,
      })),
      classifierResult
    );

    // Reorder results based on re-ranked order
    const reRankedMap = new Map(reRanked.map((r, i) => [r.node_id, i]));
    results.sort((a, b) => {
      const aIndex = reRankedMap.get(a.node_id) ?? results.length;
      const bIndex = reRankedMap.get(b.node_id) ?? results.length;
      return aIndex - bIndex;
    });
  }

  // Apply language filter if specified — keep only results from matching SDK language
  let languageFilterFallback = false;
  if (input.language) {
    const exts = LANGUAGE_EXTENSIONS[input.language];
    if (exts) {
      const filtered = results.filter(r =>
        exts.some(ext => r.name.endsWith(ext)) ||
        // Language-agnostic types: always include regardless of file extension
        r.type === 'error_code' || r.type === 'endpoint' || r.type === 'auth_pattern' ||
        r.type === 'breaking_change' || r.type === 'knowledge_article' || r.type === 'help_doc'
      );
      // Only apply filter if it doesn't eliminate everything
      if (filtered.length > 0) {
        results.length = 0;
        results.push(...filtered);
      } else if (results.length > 0) {
        languageFilterFallback = true;
      }
    }
  }

  // ── Seed Promotion ─────────────────────────────────────────────
  // Promote seed-sourced results to the top when their confidence exceeds
  // the top FTS result. Combats anchoring bias by surfacing curated knowledge
  // at position 1 instead of burying it in lower-ranked FTS results.
  const topFtsConfidence = results.length > 0 ? results[0].confidence : 0;
  let seedPromotions = 0;
  for (let i = 0; i < results.length && seedPromotions < MAX_SEED_PROMOTIONS; i++) {
    const r = results[i];
    if (r.source === 'seed' && r.confidence >= CONFIDENCE_CONFIRMED && i > 0) {
      // Move to front
      results.splice(i, 1);
      results.unshift(r);
      seedPromotions++;
    }
  }

  const topConfidence = results.length > 0 ? results[0].confidence : 0;
  const verdict = results.length > 0 ? verdictFromConfidence(topConfidence) : 'UNKNOWN';
  const coverage = input.sources ?? ['sdk', 'sample', 'terraform', 'openapi', 'help-doc', 'knowledge-article'];
  const allSources: SourceType[] = ['sdk', 'sample', 'terraform', 'openapi', 'help-doc', 'knowledge-article', 'seed', 'proximity-inferred'];
  const gaps = input.sources ? allSources.filter((s) => !input.sources!.includes(s)) : [];
  if (languageFilterFallback) {
    gaps.push(`language filter '${input.language}' matched no results — showing all languages` as SourceType);
  }

  // Get index version
  const indexVersion = db.getMeta(META.LAST_INDEX) ?? 'unknown';

  let explainOutput: ExplainOutput | undefined;
  if (input.explain) {
    const scope: 'hard' | 'soft' | 'none' = !classifierResult ? 'none' :
      classifierResult.confidence > 0.85 ? 'hard' :
      classifierResult.confidence >= 0.5 ? 'soft' : 'none';

    const summaryNodeIds = new Set(tier2Results.map(r => r.node_id));
    const gapsList = blended
      .filter(r => !summaryNodeIds.has(r.node_id))
      .slice(0, 5)
      .map(r => `${r.node_id} (no Tier 2 summary)`);

    explainOutput = {
      classifier: classifierResult ? { ...classifierResult, scope } : null,
      tier_breakdown: [
        ...tier1Results.slice(0, 5).map((r, i) => ({ tier: 1 as const, node_id: r.node_id, score: blendT1Normalised[i] ?? 0, matched: 'code chunk' })),
        ...tier2Results.slice(0, 5).map((r, i) => ({ tier: 2 as const, node_id: r.node_id, score: blendT2Normalised[i] ?? 0, matched: 'behavioral summary' })),
      ],
      blend_weights: blendWeights,
      gaps: gapsList,
    };
  }

  // ── Platform Context ─────────────────────────────────────────────
  // Explicit param wins; auto-detect from query is fallback only.
  const platform = input.platform ?? detectPlatform(input.query);
  let platformContext: PlatformContext | undefined;

  if (platform) {
    const { oieOnlyCount, classicOnlyCount } = countPlatformMismatches(db, resultIds, platform, isOieOnlyByPath);

    const warnings: string[] = [];
    if (platform === 'classic' && oieOnlyCount > 0) {
      warnings.push(
        `⚠ PLATFORM MISMATCH: ${oieOnlyCount} of ${resultIds.length} result(s) are OIE-only but query indicates Classic Engine. ` +
        `These features require Identity Engine. Surface Classic limitations and recommend OIE migration.`
      );
    }
    if (platform === 'oie' && classicOnlyCount > 0) {
      warnings.push(
        `${classicOnlyCount} of ${resultIds.length} result(s) are Classic-only. These may be legacy approaches — check for OIE equivalents.`
      );
    }

    platformContext = {
      detected: platform,
      signal: input.platform ? `explicit platform=${platform}` : `auto-detected from query`,
      oie_only_count: oieOnlyCount,
      classic_only_count: classicOnlyCount,
      warnings,
    };
  }

  const offset = input.offset ?? 0;
  const totalAvailable = results.length;
  const sliced = results.slice(offset, offset + limit);
  const hasMore = offset + limit < totalAvailable;
  return {
    results: sliced,
    verdict,
    topConfidence,
    result_count: sliced.length,
    total_available: totalAvailable,
    limit,
    offset,
    has_more: hasMore,
    ...(hasMore ? { next_offset: offset + limit } : {}),
    coverage,
    gaps,
    index_version: indexVersion,
    explain: explainOutput,
    platform_context: platformContext,
  };
}
