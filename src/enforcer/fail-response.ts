/**
 * FAIL response builder for the Enforcer system.
 * Converts failure categories into actionable customer responses with escalation guidance.
 */

import type {
  EnforcerResult,
  ValidationInput,
  EnforcerFailResponse,
  FailureCategory,
  EscalationType,
} from './types';

interface CategoryConfig {
  title: string;
  reason: string;
  severity: 'info' | 'warning' | 'critical';
  escalation_type: EscalationType;
  customer_script: string;
  tone: 'helpful_honest' | 'technical_detail' | 'apologetic';
  escalation_steps: string[];
  retry_suggestion?: {
    should_retry: boolean;
    reason: string;
    suggestion: string;
  };
}

/**
 * Mapping of failure categories to configuration.
 * Each category has title, severity, escalation type, and customer script.
 */
const CATEGORY_CONFIG: Record<FailureCategory, CategoryConfig> = {
  NO_DATA: {
    title: 'Feature not found in knowledge graph',
    reason: 'The knowledge graph does not contain documentation for this feature.',
    severity: 'info',
    escalation_type: 'manual_verification',
    customer_script: 'Let me verify against the live API documentation.',
    tone: 'helpful_honest',
    escalation_steps: [
      'Check the Okta API documentation directly at developer.okta.com',
      'Review the OpenAPI specification for the relevant endpoint',
      'Verify the feature exists in the current API version',
    ],
    retry_suggestion: {
      should_retry: true,
      reason: 'Try a broader query to find related documentation',
      suggestion: 'Simplify your query or search for related features',
    },
  },

  INDEX_STALE: {
    title: 'Knowledge graph is stale',
    reason: 'The knowledge graph has not been updated recently and may not reflect the latest API changes.',
    severity: 'warning',
    escalation_type: 'refresh_index',
    customer_script: 'Let me refresh our documentation index.',
    tone: 'apologetic',
    escalation_steps: [
      'Trigger a knowledge graph refresh to pull the latest documentation',
      'Verify the index update completed successfully',
      'Retry the query with fresh data',
    ],
  },

  CONTRADICTORY: {
    title: 'Conflicting data across sources',
    reason: 'Different SDK implementations or documentation sources provide conflicting information about this feature.',
    severity: 'warning',
    escalation_type: 'engineering_escalation',
    customer_script: 'We\'re seeing conflicting information — investigating.',
    tone: 'technical_detail',
    escalation_steps: [
      'Identify which sources conflict (e.g., okta-sdk-golang vs okta-sdk-python)',
      'Check if the conflict is version-specific',
      'Escalate to the engineering team to reconcile the sources',
      'Update the knowledge graph with the definitive information',
    ],
  },

  CONFIDENCE_MISMATCH: {
    title: 'Result confidence doesn\'t match verdict',
    reason: 'The confidence score of the top result does not align with the validation verdict, suggesting inconsistent data quality.',
    severity: 'warning',
    escalation_type: 'manual_verification',
    customer_script: 'Let me double-check this against the SDK source.',
    tone: 'helpful_honest',
    escalation_steps: [
      'Review the top result and its confidence score',
      'Check the original SDK source code for verification',
      'Compare against the official API documentation',
      'Determine if the result confidence should be adjusted',
    ],
  },

  PARITY_GAP: {
    title: 'Feature in API but not in SDK/Terraform',
    reason: 'The feature exists in the Okta API but has not yet been wrapped or implemented in the SDK or Terraform provider.',
    severity: 'warning',
    escalation_type: 'sdk_source_check',
    customer_script: 'The API supports this, but the SDK hasn\'t wrapped it yet.',
    tone: 'technical_detail',
    escalation_steps: [
      'Verify the feature exists in the OpenAPI specification',
      'Check if there is an open issue or PR for SDK support',
      'Review the SDK CHANGELOG for planned support',
      'If urgent, suggest using the raw HTTP API directly',
    ],
  },

  DEPRECATED: {
    title: 'Feature is deprecated',
    reason: 'The feature you asked about has been deprecated and is no longer recommended for use.',
    severity: 'info',
    escalation_type: 'none',
    customer_script: 'This was deprecated. Let me find the replacement.',
    tone: 'helpful_honest',
    escalation_steps: [
      'Identify the deprecation date and reason',
      'Find the recommended replacement feature',
      'Provide migration guidance if applicable',
    ],
  },

  SDK_FAMILY_MISMATCH: {
    title: 'Result from wrong SDK',
    reason: 'The search returned results from an SDK family (e.g., frontend) that does not match your query (e.g., backend SDK).',
    severity: 'critical',
    escalation_type: 'manual_verification',
    customer_script: 'Let me find the right SDK reference for your platform.',
    tone: 'apologetic',
    escalation_steps: [
      'Identify the correct SDK family for the use case (frontend, backend, mobile, etc.)',
      'Search for the feature in the correct SDK',
      'Verify SDK results match the query context',
    ],
  },

  CATEGORY_ERROR: {
    title: 'Field/method/endpoint type mismatch',
    reason: 'The result type (field, method, endpoint) does not match what you asked for.',
    severity: 'critical',
    escalation_type: 'manual_verification',
    customer_script: 'Let me verify the exact usage for this operation.',
    tone: 'technical_detail',
    escalation_steps: [
      'Clarify what type of entity you are looking for (field, method, endpoint)',
      'Search for the correct entity type',
      'Verify the result matches the expected category',
    ],
  },

  VERSION_MISMATCH: {
    title: 'Data doesn\'t apply to query version',
    reason: 'The documentation found applies to a different version of the SDK/API than what you are using.',
    severity: 'warning',
    escalation_type: 'sdk_source_check',
    customer_script: 'Let me check this against your specific SDK version.',
    tone: 'helpful_honest',
    escalation_steps: [
      'Identify the SDK/API version from the query',
      'Find documentation for the correct version',
      'Check the CHANGELOG for when the feature was introduced or changed',
      'Verify version compatibility',
    ],
  },

  OPERATION_CONTEXT: {
    title: 'Field exists but not for this operation',
    reason: 'The field or parameter exists in the API but is not supported for this specific operation (e.g., POST vs GET).',
    severity: 'warning',
    escalation_type: 'openapi_spec_check',
    customer_script: 'Let me verify which operations support this field.',
    tone: 'technical_detail',
    escalation_steps: [
      'Review the OpenAPI specification for the field',
      'Check which operations support this field',
      'Verify the operation context (HTTP method, endpoint)',
      'Provide the correct operation if available',
    ],
  },

  INCOMPLETE: {
    title: 'Not enough data to act on',
    reason: 'The search returned incomplete or insufficient information to provide a reliable answer.',
    severity: 'info',
    escalation_type: 'manual_verification',
    customer_script: 'I have partial information — let me get the full picture.',
    tone: 'helpful_honest',
    escalation_steps: [
      'Identify what information is missing',
      'Perform a broader search or check multiple sources',
      'Cross-reference with official documentation',
      'Provide context or caveats about the partial information',
    ],
    retry_suggestion: {
      should_retry: true,
      reason: 'Try a different search approach to find more complete information',
      suggestion: 'Break down your query or search for related topics',
    },
  },

  FRESHNESS_RISK: {
    title: 'Data may be outdated',
    reason: 'This is a fast-moving feature area and the knowledge graph may be outdated.',
    severity: 'info',
    escalation_type: 'refresh_index',
    customer_script: 'This is a fast-moving area — let me get the latest.',
    tone: 'apologetic',
    escalation_steps: [
      'Refresh the knowledge graph to pull the latest documentation',
      'Check for recent changes in the SDK CHANGELOG or API documentation',
      'Verify the information is current',
    ],
  },
};

/**
 * Extract index_version from toolResult safely.
 */
function extractIndexVersion(toolResult: unknown): string {
  if (!toolResult || typeof toolResult !== 'object') {
    return 'unknown';
  }

  const obj = toolResult as Record<string, unknown>;
  return typeof obj.index_version === 'string' ? obj.index_version : 'unknown';
}

/**
 * Build an actionable FAIL response with escalation guidance.
 * Maps the failure category to escalation type, customer script, and next steps.
 */
export function buildFailResponse(
  enforcerResult: EnforcerResult,
  input: ValidationInput
): EnforcerFailResponse {
  // Determine the primary failure category from failures
  const firstFailure = enforcerResult.failures[0];
  let category: FailureCategory = 'INCOMPLETE'; // fallback

  if (firstFailure) {
    const checkLower = firstFailure.check.toLowerCase();
    const categoryMap: Record<string, FailureCategory> = {
      'no-results': 'NO_DATA',
      'no-data': 'NO_DATA',
      'index-freshness': 'INDEX_STALE',
      'stale': 'INDEX_STALE',
      'contradiction': 'CONTRADICTORY',
      'confidence': 'CONFIDENCE_MISMATCH',
      'parity': 'PARITY_GAP',
      'deprecated': 'DEPRECATED',
      'sdk-family': 'SDK_FAMILY_MISMATCH',
      'category': 'CATEGORY_ERROR',
      'version': 'VERSION_MISMATCH',
      'operation-context': 'OPERATION_CONTEXT',
      'context': 'OPERATION_CONTEXT',
      'freshness': 'FRESHNESS_RISK',
    };

    for (const [key, value] of Object.entries(categoryMap)) {
      if (checkLower.includes(key)) {
        category = value;
        break;
      }
    }
  }

  const config = CATEGORY_CONFIG[category];
  const indexVersion = extractIndexVersion(input.toolResult);

  const response: EnforcerFailResponse = {
    verdict: 'ENFORCER_BLOCKED',
    code: 'ENFORCER_BLOCKED',
    retryable: false,
    error: {
      category,
      title: config.title,
      reason: config.reason,
      severity: config.severity,
    },
    escalation: {
      type: config.escalation_type,
      steps: config.escalation_steps,
    },
    customer_guidance: {
      tone: config.tone,
      script: config.customer_script,
    },
    context: {
      original_query: input.query,
      tool: input.toolName,
      index_version: indexVersion,
    },
  };

  if (config.retry_suggestion) {
    response.retry_suggestion = {
      should_retry: config.retry_suggestion.should_retry,
      reason: config.retry_suggestion.reason,
      modified_query: config.retry_suggestion.suggestion,
    };
    response.retryable = config.retry_suggestion.should_retry;
  }

  return response;
}
