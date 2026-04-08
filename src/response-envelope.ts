import type { OktanautErrorCode, OktanautErrorVerdict } from './errors';
import { getErrorCode, getErrorVerdict, getPublicErrorMessage } from './errors';

interface TextContentBlock {
  type: 'text';
  text: string;
}

export interface JsonTextResponse {
  [key: string]: unknown;
  content: [TextContentBlock];
  isError?: boolean;
}

export interface LoadingEnvelope {
  status: 'loading';
  message: string;
  verdict: 'TIMEOUT';
  code: 'SERVER_INITIALIZING';
  retryable: true;
  retry_after_ms: number;
}

export interface ToolErrorEnvelope {
  error: string;
  verdict: OktanautErrorVerdict;
  code: OktanautErrorCode;
  retryable: boolean;
}

export function buildJsonTextResponse(payload: unknown, isError = false): JsonTextResponse {
  return {
    content: [{ type: 'text', text: typeof payload === 'string' ? payload : JSON.stringify(payload) }],
    ...(isError ? { isError: true } : {}),
  };
}

export function buildLoadingEnvelope(retryAfterMs: number, message?: string): LoadingEnvelope {
  return {
    status: 'loading',
    message: message ?? 'Oktanaut is initializing — the knowledge graph is being verified. Please retry in a few seconds.',
    verdict: 'TIMEOUT',
    code: 'SERVER_INITIALIZING',
    retryable: true,
    retry_after_ms: retryAfterMs,
  };
}

export function buildToolErrorEnvelope(err: unknown): ToolErrorEnvelope {
  const verdict = getErrorVerdict(err);
  return {
    error: getPublicErrorMessage(err),
    verdict,
    code: getErrorCode(err),
    retryable: verdict === 'TIMEOUT',
  };
}

