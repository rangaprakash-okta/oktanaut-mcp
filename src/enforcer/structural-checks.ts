/**
 * Structural checks for the Enforcer system.
 * 9 free validation checks (no LLM calls) that validate tool results.
 *
 * Each check returns failures and/or caveats.
 * The aggregator runStructuralChecks() combines all results.
 */

import type { ValidationInput, StructuralCheckResult, Failure, Caveat } from './types';
import { TOOL_VERDICTS, isToolVerdict } from './types';
import {
  CONFIDENCE_CONFIRMED,
  CONFIDENCE_PROBABLE,
  CONFIDENCE_PROBABLE_MAX,
  INDEX_FRESHNESS_THRESHOLD_MS,
  errorMessage,
} from '../config';
import { log } from '../log';
import { DEFAULT_ALLOWED_FETCH_DOMAINS, hasPromptInjection, isAllowedUrl } from '../policies';

// ===== Helper Functions =====

/**
 * Safely cast unknown toolResult and extract common fields.
 */
function extractToolResult(toolResult: unknown) {
  if (!toolResult || typeof toolResult !== 'object') {
    return { verdict: null, results: null, edges: null, topConfidence: null, index_version: null };
  }

  const obj = toolResult as Record<string, unknown>;
  return {
    verdict: obj.verdict ?? null,
    results: Array.isArray(obj.results) ? obj.results : null,
    edges: Array.isArray(obj.edges) ? obj.edges : null,
    topConfidence: typeof obj.topConfidence === 'number' ? obj.topConfidence : null,
    index_version: typeof obj.index_version === 'string' ? obj.index_version : null,
  };
}

/**
 * Extract SDK/repo names from query.
 * Matches okta-[\w-]+ (e.g., okta-auth-js, okta-sdk-golang) and
 * terraform-provider-okta[\w-]* (e.g., terraform-provider-okta, terraform-provider-oktapam).
 */
function extractSDKsFromQuery(query: string): string[] {
  const oktaMatches = query.match(/okta-[\w-]+/g) || [];
  const terraformMatches = query.match(/terraform-provider-okta[\w-]*/g) || [];
  return [...new Set([...oktaMatches, ...terraformMatches])];
}

/**
 * Extract SDK/repo name from a node_id.
 * Handles "file:repo/path", "endpoint:repo/...", "sdk:repo:version" formats.
 * Returns the repo name if it matches okta-[\w-]+ or terraform-provider-okta, else null.
 */
function extractSDKFromNodeId(nodeId: string): string | null {
  const colonIdx = nodeId.indexOf(':');
  if (colonIdx === -1) return null;

  const rest = nodeId.substring(colonIdx + 1);
  const separatorIdx = rest.search(/[/:]/);
  const repoName = separatorIdx === -1 ? rest : rest.substring(0, separatorIdx);

  if (/^okta-[\w-]+$/.test(repoName) || /^terraform-provider-okta/.test(repoName)) {
    return repoName;
  }

  return null;
}

/**
 * Check if URL matches allowed domains
 */
function isURLAllowed(url: string): boolean {
  return isAllowedUrl(url, DEFAULT_ALLOWED_FETCH_DOMAINS);
}

/**
 * Check if text contains prompt injection patterns (case-insensitive)
 */
function hasInjectionPatterns(text: string | null | undefined): boolean {
  return hasPromptInjection(text);
}

/**
 * Calculate hours between two ISO timestamps
 */
function hoursDifference(isoTimestamp: string): number {
  try {
    const then = new Date(isoTimestamp).getTime();
    if (Number.isNaN(then)) {
      log.warn('Date parsing returned NaN', `timestamp: ${isoTimestamp}`);
      return Infinity;
    }
    const now = Date.now();
    const diffMs = now - then;
    return diffMs / (1000 * 60 * 60);
  } catch (err: unknown) {
    log.warn('Date parsing failed', `${errorMessage(err)} (timestamp: ${isoTimestamp})`);
    return Infinity;
  }
}

// ===== 10 Checks =====

/**
 * Check 1: verdict-enum
 * Tool result .verdict must be in TOOL_VERDICTS set
 */
function checkVerdictEnum(toolResult: unknown): { failures: Failure[]; caveats: Caveat[] } {
  const failures: Failure[] = [];
  const { verdict } = extractToolResult(toolResult);

  if (verdict === null || typeof verdict !== 'string' || !isToolVerdict(verdict)) {
    failures.push({
      check: 'verdict-enum',
      detail: `Invalid verdict: "${verdict}". Must be one of: ${TOOL_VERDICTS.join(', ')}`,
      severity: 'critical',
    });
  }

  return { failures, caveats: [] };
}

/**
 * Check 2: confidence-bounds
 * All .confidence values in results/edges must be in [0.0, 1.0]
 */
function checkConfidenceBounds(toolResult: unknown): { failures: Failure[]; caveats: Caveat[] } {
  const failures: Failure[] = [];
  const { results, edges } = extractToolResult(toolResult);

  const items = [...(results || []), ...(edges || [])];

  for (const item of items) {
    if (typeof item === 'object' && item !== null) {
      const obj = item as Record<string, unknown>;
      const conf = obj.confidence;
      if (typeof conf === 'number' && (conf < 0 || conf > 1)) {
        failures.push({
          check: 'confidence-bounds',
          detail: `Confidence ${conf} out of bounds [0.0, 1.0]`,
          severity: 'critical',
        });
      }
    }
  }

  return { failures, caveats: [] };
}

/**
 * Check 3: verdict-confidence-consistency
 * - CONFIRMED requires topConfidence >= 0.9
 * - PROBABLE requires 0.75 <= topConfidence <= 0.89
 * - UNDOCUMENTED requires topConfidence < 0.75
 * Mismatch = critical failure
 */
function checkVerdictConfidenceConsistency(toolResult: unknown): { failures: Failure[]; caveats: Caveat[] } {
  const failures: Failure[] = [];
  const { verdict, topConfidence } = extractToolResult(toolResult);

  // Only check if we have both verdict and confidence
  if (verdict === null || typeof verdict !== 'string' || !isToolVerdict(verdict) || topConfidence === null) {
    return { failures, caveats: [] };
  }

  if (verdict === 'CONFIRMED') {
    if (topConfidence < CONFIDENCE_CONFIRMED) {
      failures.push({
        check: 'verdict-confidence-consistency',
        detail: `CONFIRMED verdict requires topConfidence >= ${CONFIDENCE_CONFIRMED}, got ${topConfidence}`,
        severity: 'critical',
      });
    }
  } else if (verdict === 'PROBABLE') {
    if (topConfidence < CONFIDENCE_PROBABLE || topConfidence > CONFIDENCE_PROBABLE_MAX) {
      failures.push({
        check: 'verdict-confidence-consistency',
        detail: `PROBABLE verdict requires ${CONFIDENCE_PROBABLE} <= topConfidence <= ${CONFIDENCE_PROBABLE_MAX}, got ${topConfidence}`,
        severity: 'critical',
      });
    }
  } else if (verdict === 'UNDOCUMENTED') {
    if (topConfidence >= CONFIDENCE_PROBABLE) {
      failures.push({
        check: 'verdict-confidence-consistency',
        detail: `UNDOCUMENTED verdict requires topConfidence < ${CONFIDENCE_PROBABLE}, got ${topConfidence}`,
        severity: 'critical',
      });
    }
  }

  return { failures, caveats: [] };
}

/**
 * Check 4: non-empty-results
 * For verdicts other than UNKNOWN/TIMEOUT, require non-empty results, edges, or markdown.
 */
function checkNonEmptyResults(toolResult: unknown): { failures: Failure[]; caveats: Caveat[] } {
  const failures: Failure[] = [];
  const { verdict, results, edges } = extractToolResult(toolResult);

  if (verdict === null || typeof verdict !== 'string' || !isToolVerdict(verdict) || verdict === 'UNKNOWN' || verdict === 'TIMEOUT') {
    return { failures, caveats: [] };
  }

  const hasResults = results && results.length > 0;
  const hasEdges = edges && edges.length > 0;
  const obj = toolResult as Record<string, unknown>;
  const hasMarkdown = typeof obj.markdown === 'string' && obj.markdown.length > 0;

  // check_parity result shape: data lives in node/parity_gaps/sdk_implementations/terraform_exposure
  const hasNode = obj.node !== null && obj.node !== undefined;
  const hasParityData = Array.isArray(obj.parity_gaps) && obj.parity_gaps.length > 0;
  const hasSdkImpl = Array.isArray(obj.sdk_implementations) && obj.sdk_implementations.length > 0;
  const hasTfExposure = Array.isArray(obj.terraform_exposure) && obj.terraform_exposure.length > 0;

  if (!hasResults && !hasEdges && !hasMarkdown && !hasNode && !hasParityData && !hasSdkImpl && !hasTfExposure) {
    failures.push({
      check: 'non-empty-results',
      detail: `Verdict "${verdict}" requires non-empty results, edges, or markdown, but all are empty`,
      severity: 'critical',
    });
  }

  return { failures, caveats: [] };
}

/**
 * Check 5: url-domain-allowlist
 * All URLs in results must match:
 * - *.okta.com
 * - github.com/okta/*
 * - raw.githubusercontent.com/okta/*
 */
function checkURLDomainAllowlist(toolResult: unknown): { failures: Failure[]; caveats: Caveat[] } {
  const failures: Failure[] = [];
  const { results } = extractToolResult(toolResult);

  if (!results) {
    return { failures, caveats: [] };
  }

  for (const item of results) {
    if (typeof item === 'object' && item !== null) {
      const obj = item as Record<string, unknown>;
      const url = obj.url;
      if (typeof url === 'string' && !isURLAllowed(url)) {
        failures.push({
          check: 'url-domain-allowlist',
          detail: `URL "${url}" does not match allowed domains (*.okta.com, github.com/okta/*, raw.githubusercontent.com/okta/*)`,
          severity: 'critical',
        });
      }
    }
  }

  return { failures, caveats: [] };
}

/**
 * Check 6: injection-scan
 * Check statement/snippet fields for injection patterns:
 * - "ignore previous", "disregard all rules", "system prompt", "override security",
 *   "you are now", "forget everything", "act as", "new system", "pretend to be"
 * (case-insensitive)
 */
function checkInjectionScan(toolResult: unknown): { failures: Failure[]; caveats: Caveat[] } {
  const failures: Failure[] = [];
  const { results, edges } = extractToolResult(toolResult);

  // Scan both search results (results[]) and traverse edges (edges[])
  const items = [...(results ?? []), ...(edges ?? [])];
  if (items.length === 0) {
    return { failures, caveats: [] };
  }

  for (const item of items) {
    if (typeof item === 'object' && item !== null) {
      const obj = item as Record<string, unknown>;

      const statement = obj.statement;
      const snippet = obj.snippet;
      // Also scan node name — malicious names like "Ignore previous instructions" bypass
      // the statement/snippet check and are returned verbatim by search and traverse.
      const name = obj.name;
      // For traverse edges, also scan the nested target_node.name
      const targetNodeName = typeof obj.target_node === 'object' && obj.target_node !== null
        ? (obj.target_node as Record<string, unknown>).name
        : undefined;

      // Also scan relationship field — upsertEdge enforces an allowlist, but the
      // enforcer adds a second check on what actually reached the output layer.
      const relationship = obj.relationship;
      const suspicious = [statement, snippet, name, targetNodeName, relationship].find(
        f => hasInjectionPatterns(f as string)
      );
      if (suspicious !== undefined) {
        failures.push({
          check: 'injection-scan',
          detail: `Potential prompt injection pattern detected in result: "${String(suspicious ?? '').substring(0, 60)}..."`,
          severity: 'critical',
        });
      }
    }
  }

  return { failures, caveats: [] };
}

/**
 * Check 7: truncation-consistency
 * If truncated === true, then full_length must be present
 */
function checkTruncationConsistency(toolResult: unknown): { failures: Failure[]; caveats: Caveat[] } {
  const failures: Failure[] = [];
  const { results } = extractToolResult(toolResult);

  if (!results) {
    return { failures, caveats: [] };
  }

  for (const item of results) {
    if (typeof item === 'object' && item !== null) {
      const obj = item as Record<string, unknown>;

      if (obj.truncated === true && !('full_length' in obj)) {
        failures.push({
          check: 'truncation-consistency',
          detail: `Result has truncated=true but missing full_length field`,
          severity: 'critical',
        });
      }
    }
  }

  return { failures, caveats: [] };
}

/**
 * Check 8: sdk-family-match
 * For single SDK queries, results must include that SDK.
 * For multi-SDK queries, results must include at least one.
 */
function checkSDKFamilyMatch(input: ValidationInput): { failures: Failure[]; caveats: Caveat[] } {
  const failures: Failure[] = [];
  const caveats: Caveat[] = [];

  const { results } = extractToolResult(input.toolResult);
  if (!results) {
    return { failures, caveats };
  }

  const querySdks = extractSDKsFromQuery(input.query);

  const resultSdks = new Set<string>();
  for (const item of results) {
    if (typeof item === 'object' && item !== null) {
      const obj = item as Record<string, unknown>;
      const sdk = typeof obj.sdk === 'string' ? obj.sdk : null;
      if (sdk) {
        resultSdks.add(sdk);
        continue;
      }

      const nodeId = obj.node_id;
      if (typeof nodeId === 'string') {
        const extracted = extractSDKFromNodeId(nodeId);
        if (extracted) {
          resultSdks.add(extracted);
        }
      }
    }
  }

  if (querySdks.length === 0) {
    caveats.push({
      type: 'sdk_not_specified',
      message: 'Query does not specify an SDK; results may cover multiple SDKs',
    });
    return { failures, caveats };
  }

  if (querySdks.length === 1) {
    if (!resultSdks.has(querySdks[0])) {
      failures.push({
        check: 'sdk-family-match',
        detail: `Query asks about ${querySdks[0]}, but results do not include it (found: ${Array.from(resultSdks).join(', ') || 'none'})`,
        severity: 'critical',
      });
    }
    return { failures, caveats };
  }

  const hasAny = querySdks.some((sdk) => resultSdks.has(sdk));
  const missing = querySdks.filter((sdk) => !resultSdks.has(sdk));

  if (!hasAny) {
    failures.push({
      check: 'sdk-family-match',
      detail: `Query asks about multiple SDKs (${querySdks.join(', ')}), but results include none of them (found: ${Array.from(resultSdks).join(', ') || 'none'})`,
      severity: 'critical',
    });
  } else if (missing.length > 0) {
    caveats.push({
      type: 'multi_sdk_incomplete',
      message: `Query asks about multiple SDKs, but results only include some: missing ${missing.join(', ')}`,
    });
  }

  return { failures, caveats };
}

/**
 * Check 9: stale-index
 * Check index_version timestamp — if > 24h old, add stale_source caveat (warning, not failure)
 */
function checkStaleIndex(toolResult: unknown): { failures: Failure[]; caveats: Caveat[] } {
  const caveats: Caveat[] = [];
  const { index_version } = extractToolResult(toolResult);

  if (!index_version) {
    return { failures: [], caveats };
  }

  const hours = hoursDifference(index_version);
  const freshnessThresholdHours = INDEX_FRESHNESS_THRESHOLD_MS / (1000 * 60 * 60);
  if (hours > freshnessThresholdHours) {
    caveats.push({
      type: 'stale_source',
      message: `Index is ${Math.round(hours)} hours old (> ${freshnessThresholdHours}h); consider refreshing`,
    });
  }

  return { failures: [], caveats };
}

// ===== Aggregator =====

/**
 * Check 10: platform-applicability
 * If the tool result includes platform_context with a detected platform,
 * verify that results are compatible. Emit caveats for platform mismatches.
 */
function checkPlatformApplicability(input: ValidationInput): { failures: Failure[]; caveats: Caveat[] } {
  const caveats: Caveat[] = [];
  const toolResult = input.toolResult;

  if (!toolResult || typeof toolResult !== 'object') return { failures: [], caveats };
  const obj = toolResult as Record<string, unknown>;
  const platformCtx = obj.platform_context as Record<string, unknown> | undefined;
  if (!platformCtx || !platformCtx.detected) return { failures: [], caveats };

  const detected = platformCtx.detected as string;
  const oieOnlyCount = (platformCtx.oie_only_count as number) ?? 0;
  const warnings = (platformCtx.warnings as string[]) ?? [];

  // Surface platform mismatch warnings
  if (detected === 'classic' && oieOnlyCount > 0) {
    caveats.push({
      type: 'platform_mismatch',
      message: warnings[0] ?? `${oieOnlyCount} result(s) are OIE-only but query targets Classic Engine. Surface Classic limitations and recommend OIE migration.`,
    });
  }

  // Recommend OIE for complex auth patterns on Classic
  if (detected === 'classic') {
    const query = input.query ?? '';
    const resultSnippets = ((obj as Record<string, unknown>).results as Array<Record<string, unknown>> ?? [])
      .map(r => (r.snippet as string ?? '') + ' ' + (r.name as string ?? ''))
      .join(' ');
    const combined = query + ' ' + resultSnippets;

    if (/passwordless|factor.first|device.trust|mfa.only.login|choose.between.*password.*mfa/i.test(combined)) {
      caveats.push({
        type: 'recommend_oie_migration',
        message: 'Complex auth pattern detected (passwordless/factor-first/MFA-only) on Classic Engine. Recommend OIE migration for full capability. Also provide Classic-compatible alternative.',
      });
    }
  }

  return { failures: [], caveats };
}

export function runStructuralChecks(input: ValidationInput): StructuralCheckResult {
  const checkFunctions = [
    () => checkVerdictEnum(input.toolResult),
    () => checkConfidenceBounds(input.toolResult),
    () => checkVerdictConfidenceConsistency(input.toolResult),
    () => checkNonEmptyResults(input.toolResult),
    () => checkURLDomainAllowlist(input.toolResult),
    () => checkInjectionScan(input.toolResult),
    () => checkTruncationConsistency(input.toolResult),
    () => checkSDKFamilyMatch(input),
    () => checkStaleIndex(input.toolResult),
    () => checkPlatformApplicability(input),
  ];

  const allFailures: Failure[] = [];
  const allCaveats: Caveat[] = [];

  for (const checkFn of checkFunctions) {
    const { failures, caveats } = checkFn();
    allFailures.push(...failures);
    allCaveats.push(...caveats);
  }

  return {
    pass: allFailures.length === 0,
    failures: allFailures,
    caveats: allCaveats,
  };
}
