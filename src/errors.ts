export type OktanautErrorCode =
  | 'UNKNOWN_TOOL'
  | 'INVALID_TOOL_OUTPUT'
  | 'INVALID_UPSTREAM_RESPONSE'
  | 'UPSTREAM_TIMEOUT'
  | 'UPSTREAM_FAILURE'
  | 'INTERNAL_ERROR';

export type OktanautErrorVerdict = 'UNKNOWN' | 'TIMEOUT' | 'UNSUPPORTED';

interface OktanautErrorOptions {
  cause?: unknown;
  publicMessage?: string;
  details?: Record<string, unknown>;
  verdict?: OktanautErrorVerdict;
}

export class OktanautError extends Error {
  readonly code: OktanautErrorCode;
  readonly publicMessage: string;
  readonly details?: Record<string, unknown>;
  readonly verdict?: OktanautErrorVerdict;

  constructor(code: OktanautErrorCode, message: string, options: OktanautErrorOptions = {}) {
    super(message);
    this.name = 'OktanautError';
    this.code = code;
    this.publicMessage = options.publicMessage ?? message;
    this.details = options.details;
    this.verdict = options.verdict;

    if (options.cause !== undefined) {
      (this as Error & { cause?: unknown }).cause = options.cause;
    }
  }
}

export function isOktanautError(err: unknown): err is OktanautError {
  return err instanceof OktanautError;
}

export function getPublicErrorMessage(err: unknown): string {
  return isOktanautError(err)
    ? err.publicMessage
    : (err instanceof Error ? err.message : String(err));
}

export function getErrorVerdict(err: unknown, fallback: OktanautErrorVerdict = 'UNKNOWN'): OktanautErrorVerdict {
  return isOktanautError(err) && err.verdict ? err.verdict : fallback;
}

export function getErrorCode(err: unknown, fallback: OktanautErrorCode = 'INTERNAL_ERROR'): OktanautErrorCode {
  return isOktanautError(err) ? err.code : fallback;
}

export function describeError(err: unknown): string {
  if (!isOktanautError(err)) {
    return err instanceof Error ? err.message : String(err);
  }

  const detail = err.details ? ` ${JSON.stringify(err.details)}` : '';
  return `[${err.code}] ${err.message}${detail}`;
}
