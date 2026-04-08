import type { OktanautConfig } from './config';
import { buildToolErrorEnvelope, buildJsonTextResponse, buildLoadingEnvelope, type JsonTextResponse } from './response-envelope';
import type { DB } from './db';
import type { Logger } from './logger';
import { formatToolResult, attachStructuredTrustSignals, attachTrustSignals } from './formatter';
import { checkAndRefresh } from './freshness-guard';
import { handleEnforcerBlock } from './enforcer/block-handler';
import { validate, type EnforcerConfig } from './enforcer/index';
import type { EnforcerResult, ValidationInput } from './enforcer/types';
import { executeTool, type ToolExecutionResult } from './tool-registry';
import { describeError } from './errors';
import { log } from './log';
import {
  buildToolInputLogSnippet,
  extractToolQuery,
  getToolResultMetrics,
} from './tool-call-metadata';

export interface ToolCallRequest {
  name: string;
  args: unknown;
}

type ToolExecutor = (
  name: string,
  args: unknown,
  context: { db: DB; config: OktanautConfig },
) => Promise<ToolExecutionResult>;

type EnforcerValidator = (
  input: ValidationInput,
  db: DB,
  config: EnforcerConfig,
) => Promise<EnforcerResult>;

type RefreshChecker = (db: DB, config: OktanautConfig) => void;

type EnforcerBlockHandler = (
  db: DB,
  enforcerResult: EnforcerResult,
  input: ValidationInput,
) => ReturnType<typeof handleEnforcerBlock>;

export interface ToolCallHandlerDeps {
  db: DB;
  config: OktanautConfig;
  logger: Pick<Logger, 'logToolCall'>;
  serverReady: boolean;
  readyDelayMs: number;
  checkAndRefreshFn?: RefreshChecker;
  executeToolFn?: ToolExecutor;
  validateFn?: EnforcerValidator;
  handleEnforcerBlockFn?: EnforcerBlockHandler;
}

export async function handleToolCall(
  request: ToolCallRequest,
  deps: ToolCallHandlerDeps,
): Promise<JsonTextResponse> {
  const {
    db,
    config,
    logger,
    serverReady,
    readyDelayMs,
    checkAndRefreshFn = checkAndRefresh,
    executeToolFn = executeTool,
    validateFn = validate,
    handleEnforcerBlockFn = handleEnforcerBlock,
  } = deps;
  const { name, args } = request;
  const startTime = Date.now();
  const query = extractToolQuery(name, args);
  const inputSnippet = buildToolInputLogSnippet(args);

  // Maintenance work (sync, crawl, summarization) runs only on session_start.
  // Read-only tools (search, traverse, parity, etc.) must not trigger background network or disk I/O —
  // the README explicitly promises "no network call" for those paths.
  if (name === 'session_start') {
    checkAndRefreshFn(db, config);
  }

  if (!serverReady && name !== 'session_start') {
    return buildJsonTextResponse(buildLoadingEnvelope(readyDelayMs));
  }

  try {
    const { result, classifierResult } = await executeToolFn(name, args, { db, config });
    let enforcerResult: EnforcerResult | undefined;

    if (name !== 'session_start' && config.enforcerMode !== 'off') {
      try {
        enforcerResult = await validateFn(
          {
            query,
            toolName: name,
            toolResult: result,
            classifierResult: classifierResult ?? undefined,
          },
          db,
          { enforcerMode: config.enforcerMode },
        );

        if (enforcerResult.verdict === 'FAIL') {
          const failResponse = handleEnforcerBlockFn(db, enforcerResult, {
            query,
            toolName: name,
            toolResult: result,
          });
          logger.logToolCall({
            tool: name,
            input: inputSnippet,
            verdict: 'ENFORCER_BLOCKED',
            duration_ms: Date.now() - startTime,
          });
          return buildJsonTextResponse(failResponse, true);
        }
      } catch (enforcerErr: unknown) {
        if (config.enforcerMode === 'block') {
          // In block mode the enforcer must not fail open. If validation itself throws,
          // treat it as a block rather than a pass — re-throw so the outer handler returns
          // a tool error envelope instead of an unvalidated tool result.
          log.error(
            'Enforcer error in block mode — blocking tool result',
            enforcerErr instanceof Error ? enforcerErr.message : String(enforcerErr),
          );
          throw enforcerErr;
        }
        // Audit mode: log and continue so the tool result is still returned
        log.warn(
          'Enforcer error (audit mode — continuing)',
          enforcerErr instanceof Error ? enforcerErr.message : String(enforcerErr),
        );
      }
    }

    const resultMetrics = getToolResultMetrics(result);
    logger.logToolCall({
      tool: name,
      input: inputSnippet,
      verdict: resultMetrics.verdict,
      edges_found: resultMetrics.itemCount,
      duration_ms: Date.now() - startTime,
    });

    if (config.outputMode === 'json') {
      const payload = enforcerResult
        ? attachStructuredTrustSignals(result, enforcerResult)
        : result;
      return buildJsonTextResponse(payload);
    }

    let formatted = formatToolResult(name, result, config.outputMode);
    if (enforcerResult) {
      formatted = attachTrustSignals(formatted, enforcerResult);
    }
    return buildJsonTextResponse(formatted);
  } catch (err: unknown) {
    const payload = buildToolErrorEnvelope(err);
    log.error('Tool execution failed', `${name} — ${describeError(err)}`);
    logger.logToolCall({
      tool: name,
      input: inputSnippet,
      verdict: payload.verdict,
      duration_ms: Date.now() - startTime,
    });
    return buildJsonTextResponse(payload, true);
  }
}
