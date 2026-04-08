import type { DB } from '../db';
import { buildToolResultSnippet, truncateEnforcerQuery } from '../tool-call-metadata';
import { buildFailResponse } from './fail-response';
import type { EnforcerFailResponse, EnforcerResult, ValidationInput } from './types';
import { log } from '../log';

export type EnforcerFailureStore = Pick<DB, 'insertEnforcerFailure'>;

export function persistEnforcerFailures(
  db: EnforcerFailureStore,
  enforcerResult: EnforcerResult,
  input: Pick<ValidationInput, 'query' | 'toolName' | 'toolResult'>,
): void {
  if (!enforcerResult.audit_id) {
    log.warn('Enforcer audit_id missing — failure not persisted (possible DB write failure)');
    return;
  }

  const querySnippet = truncateEnforcerQuery(input.query);
  const toolResultSnippet = buildToolResultSnippet(input.toolResult);

  for (const failure of enforcerResult.failures) {
    db.insertEnforcerFailure({
      audit_id: enforcerResult.audit_id,
      rule_id: failure.check,
      severity: failure.severity,
      reason: failure.detail,
      tool: input.toolName,
      query: querySnippet,
      tool_result_snippet: toolResultSnippet,
    });
  }
}

export function handleEnforcerBlock(
  db: EnforcerFailureStore,
  enforcerResult: EnforcerResult,
  input: ValidationInput,
): EnforcerFailResponse {
  persistEnforcerFailures(db, enforcerResult, input);
  return buildFailResponse(enforcerResult, input);
}
