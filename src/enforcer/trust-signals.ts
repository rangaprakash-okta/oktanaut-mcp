/**
 * Trust signal builders for PASS responses.
 * Constructs metadata that communicates confidence, freshness, and data provenance to the user.
 */

import type { EnforcerResult, EnforcerPassMetadata, TrustSignals } from './types';
import { CONFIDENCE_CONFIRMED, CONFIDENCE_PROBABLE } from '../config';

/**
 * Extract top result confidence from tool result.
 * Safely handles missing or invalid data.
 */
function extractTopConfidence(toolResult: unknown): number {
  if (!toolResult || typeof toolResult !== 'object') {
    return 0;
  }

  const obj = toolResult as Record<string, unknown>;
  const topConfidence = obj.topConfidence;

  if (typeof topConfidence === 'number' && topConfidence >= 0 && topConfidence <= 1) {
    return topConfidence;
  }

  return 0;
}

/**
 * Map confidence value to label.
 * ≥0.9 = 'high', 0.75-0.89 = 'moderate', <0.75 = 'low'
 */
function confidenceToLabel(
  confidence: number
): 'high' | 'moderate' | 'low' {
  if (confidence >= CONFIDENCE_CONFIRMED) return 'high';
  if (confidence >= CONFIDENCE_PROBABLE) return 'moderate';
  return 'low';
}

/**
 * Count distinct sources from results and edges.
 */
function countDistinctSources(toolResult: unknown): number {
  if (!toolResult || typeof toolResult !== 'object') {
    return 0;
  }

  const obj = toolResult as Record<string, unknown>;
  const sources = new Set<string>();

  const extractSources = (items: unknown) => {
    if (Array.isArray(items)) {
      for (const item of items) {
        if (item && typeof item === 'object') {
          const itemObj = item as Record<string, unknown>;
          if (typeof itemObj.source === 'string') {
            sources.add(itemObj.source);
          }
        }
      }
    }
  };

  extractSources(obj.results);
  extractSources(obj.edges);

  return sources.size;
}

/**
 * Calculate hours between index_version timestamp and now.
 */
function calculateIndexAgeHours(indexVersion: unknown): number {
  if (typeof indexVersion !== 'string') {
    return 0;
  }

  try {
    const date = new Date(indexVersion);
    const then = date.getTime();

    // Check if date is valid (getTime() returns NaN for invalid dates)
    if (isNaN(then)) {
      return 0;
    }

    const now = Date.now();
    const diffMs = now - then;
    return diffMs / (1000 * 60 * 60);
  } catch {
    return 0;
  }
}

/**
 * Determine data status from edges.
 * Checks for deprecated or experimental (EA) status.
 */
function determineDataStatus(
  toolResult: unknown
): 'stable' | 'experimental' | 'deprecated' | 'unknown' {
  if (!toolResult || typeof toolResult !== 'object') {
    return 'unknown';
  }

  const obj = toolResult as Record<string, unknown>;

  // Check edges for status indicators
  if (Array.isArray(obj.edges)) {
    for (const item of obj.edges) {
      if (item && typeof item === 'object') {
        const itemObj = item as Record<string, unknown>;
        const status = itemObj.status;

        if (typeof status === 'string') {
          if (status === 'deprecated') {
            return 'deprecated';
          }
          if (status === 'ea' || status === 'experiment') {
            return 'experimental';
          }
        }
      }
    }
  }

  // If no deprecated or EA found, default to stable
  // But only if edges exist — if no edges at all, return unknown
  if (!Array.isArray(obj.edges)) {
    return 'unknown';
  }

  return 'stable';
}

/**
 * Build trust signal metadata for PASS responses.
 * Aggregates confidence, source diversity, freshness, and caveats into a metadata structure.
 */
export function buildTrustSignals(
  toolResult: unknown,
  enforcerResult: EnforcerResult
): EnforcerPassMetadata {
  const topConfidence = extractTopConfidence(toolResult);
  const confidenceLabel = confidenceToLabel(topConfidence);
  const sourceCount = countDistinctSources(toolResult);
  const indexAgeHours = calculateIndexAgeHours(
    (toolResult as Record<string, unknown>)?.index_version
  );
  const dataStatus = determineDataStatus(toolResult);

  const trustSignals: TrustSignals = {
    confidence_label: confidenceLabel,
    source_count: sourceCount,
    freshness: {
      index_age_hours: indexAgeHours,
      data_status: dataStatus,
    },
    caveats: enforcerResult.caveats,
  };

  // Reject FAIL verdicts — buildTrustSignals is for PASS responses only.
  // Use buildFailResponse() for FAIL results instead.
  if (enforcerResult.verdict === 'FAIL') {
    throw new Error('buildTrustSignals called with FAIL verdict — use buildFailResponse instead');
  }
  const passVerdict = enforcerResult.verdict;

  return {
    enforcer_verdict: passVerdict,
    risk_level: enforcerResult.risk_level,
    checked_at: new Date().toISOString(),
    rules_version: 1,
    trust_signals: trustSignals,
  };
}
