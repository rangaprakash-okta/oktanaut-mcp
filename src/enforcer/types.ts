/**
 * Type definitions and guards for the Enforcer system.
 *
 * CRITICAL: This module defines two separate verdict domains that must never be confused:
 * - ToolVerdict: From knowledge graph tools (CONFIRMED, PROBABLE, UNDOCUMENTED, UNKNOWN, UNSUPPORTED, TIMEOUT)
 * - EnforcerVerdict: From structural validation (PASS, PASS_WITH_CAVEATS, FAIL)
 *
 * Every other enforcer module imports from this file.
 */

// Domain 1: Tool Result Verdict (from knowledge graph tools)
export const TOOL_VERDICTS = ['CONFIRMED', 'PROBABLE', 'UNDOCUMENTED', 'UNKNOWN', 'UNSUPPORTED', 'TIMEOUT'] as const;
export type ToolVerdict = typeof TOOL_VERDICTS[number];

// Domain 2: Enforcer Verdict (from structural validation)
export const ENFORCER_VERDICTS = ['PASS', 'PASS_WITH_CAVEATS', 'FAIL'] as const;
export type EnforcerVerdict = typeof ENFORCER_VERDICTS[number];

// Risk levels
export const RISK_LEVELS = ['GREEN', 'YELLOW', 'RED'] as const;
export type RiskLevel = typeof RISK_LEVELS[number];

// Failure categories (12 total)
export const FAILURE_CATEGORIES = [
  'NO_DATA',
  'INDEX_STALE',
  'CONTRADICTORY',
  'CONFIDENCE_MISMATCH',
  'PARITY_GAP',
  'DEPRECATED',
  'SDK_FAMILY_MISMATCH',
  'CATEGORY_ERROR',
  'VERSION_MISMATCH',
  'OPERATION_CONTEXT',
  'INCOMPLETE',
  'FRESHNESS_RISK',
] as const;
export type FailureCategory = typeof FAILURE_CATEGORIES[number];

// Caveat types (17 total)
export const CAVEAT_TYPES = [
  'ea_only',
  'deprecated',
  'version_specific',
  'parity_gap',
  'undocumented',
  'oie_only',
  'classic_only',
  'stale_source',
  'missing_status',
  'operation_unverified',
  'version_unconfirmed',
  'multi_sdk_incomplete',
  'sdk_not_specified',
  'classifier_unavailable',
  'org_specific_config',
  'multi_platform_question',
  'enforcer_degraded',
  'platform_mismatch',
  'recommend_oie_migration',
] as const;
export type CaveatType = typeof CAVEAT_TYPES[number];

// Escalation types (6 total)
export const ESCALATION_TYPES = [
  'manual_verification',
  'sdk_source_check',
  'openapi_spec_check',
  'engineering_escalation',
  'refresh_index',
  'none',
] as const;
export type EscalationType = typeof ESCALATION_TYPES[number];

// Type guard functions
export function isToolVerdict(v: string): v is ToolVerdict {
  return TOOL_VERDICTS.includes(v as ToolVerdict);
}


// Interfaces

export interface Failure {
  check: string;
  detail: string;
  severity: 'critical' | 'warning';
}

export interface Caveat {
  type: CaveatType;
  message: string;
}

export interface TrustSignals {
  confidence_label: 'high' | 'moderate' | 'low';
  source_count: number;
  freshness: {
    index_age_hours: number;
    data_status: 'stable' | 'experimental' | 'deprecated' | 'unknown';
  };
  caveats: Caveat[];
}

export interface EnforcerResult {
  verdict: EnforcerVerdict;
  risk_level: RiskLevel;
  failures: Failure[];
  caveats: Caveat[];
  confidence_in_validation: number;
  audit_id?: number;
}

export interface RetrySuggestion {
  should_retry: boolean;
  modified_query?: string;
  reason: string;
}

export interface EnforcerFailResponse {
  verdict: 'ENFORCER_BLOCKED';
  code: 'ENFORCER_BLOCKED';
  retryable: boolean;
  error: {
    category: FailureCategory;
    title: string;
    reason: string;
    severity: 'info' | 'warning' | 'critical';
  };
  escalation: {
    type: EscalationType;
    steps: string[];
  };
  customer_guidance: {
    tone: 'helpful_honest' | 'technical_detail' | 'apologetic';
    script: string;
  };
  context: {
    original_query: string;
    tool: string;
    index_version: string;
  };
  retry_suggestion?: RetrySuggestion;
}

export interface EnforcerPassMetadata {
  enforcer_verdict: 'PASS' | 'PASS_WITH_CAVEATS';
  risk_level: RiskLevel;
  checked_at: string;
  rules_version: number;
  trust_signals: TrustSignals;
}

export interface EnforcerRule {
  id: string;
  phase: string;
  name: string;
  check_type: 'structural';
  prompt_template?: string;
  severity: 'critical' | 'warning';
  active?: number;
  version?: number;
  created_at?: string;
  activated_at?: string;
  activated_by?: string;
}

export interface ValidationInput {
  query: string;
  toolName: string;
  toolResult: unknown;
  classifierResult?: { intent: string; components: string[]; confidence: number } | null;
}

export interface StructuralCheckResult {
  pass: boolean;
  failures: Failure[];
  caveats: Caveat[];
}
