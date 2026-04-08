const LOG_INPUT_MAX_CHARS = 100;
const ENFORCER_QUERY_MAX_CHARS = 200;
const ENFORCER_RESULT_MAX_CHARS = 500;

function truncateText(value: string, maxChars: number): string {
  return value.length > maxChars ? value.slice(0, maxChars) : value;
}

/**
 * Strip ANSI escape sequences and control characters (U+0000–U+001F, U+007F–U+009F).
 * Prevents terminal escape injection: a query like \u001b[2J gets JSON.stringified as
 * \u001b, stored in NDJSON, and when analytics JSON.parses it back, the ESC byte is
 * restored and replayed to the operator's terminal.
 * Exported so status.ts, analytics.ts, and db.ts can apply the same guard at display/store sites.
 */
export function stripControlChars(value: string): string {
  // eslint-disable-next-line no-control-regex
  return value.replace(/[\x00-\x1F\x7F-\x9F]/g, '');
}

function serializeSnippet(value: unknown, maxChars: number, nullishFallback: string): string {
  if (value === undefined || value === null) {
    return nullishFallback;
  }

  try {
    const serialized = JSON.stringify(value);
    return typeof serialized === 'string'
      ? truncateText(serialized, maxChars)
      : nullishFallback;
  } catch (err: unknown) {
    return truncateText(
      JSON.stringify({
        error: 'UNSERIALIZABLE',
        reason: err instanceof Error ? err.message : String(err),
      }),
      maxChars,
    );
  }
}

/**
 * Extract query string from tool arguments for enforcer validation.
 * Priority: query > identifier > url > sdk > tool name.
 */
export function extractToolQuery(toolName: string, args: unknown): string {
  if (!args || typeof args !== 'object') {
    return toolName;
  }

  const obj = args as Record<string, unknown>;
  const raw = (typeof obj.query === 'string' ? obj.query : null) ||
    (typeof obj.identifier === 'string' ? obj.identifier : null) ||
    (typeof obj.url === 'string' ? obj.url : null) ||
    (typeof obj.sdk === 'string' ? obj.sdk : null) ||
    toolName;
  // Strip control characters so ANSI escape sequences cannot replay to the operator's
  // terminal when analytics JSON.parses the logged input field back.
  return stripControlChars(raw);
}

export function buildToolInputLogSnippet(args: unknown): string {
  return serializeSnippet(args, LOG_INPUT_MAX_CHARS, '{}');
}

export function truncateEnforcerQuery(query: string): string {
  return truncateText(query, ENFORCER_QUERY_MAX_CHARS);
}

export function buildEnforcerQuerySnippet(toolName: string, args: unknown): string {
  return truncateEnforcerQuery(extractToolQuery(toolName, args));
}

export function buildToolResultSnippet(result: unknown): string {
  return serializeSnippet(result, ENFORCER_RESULT_MAX_CHARS, 'null');
}

export interface ToolResultMetrics {
  verdict?: string;
  itemCount?: number;
}

export function getToolResultMetrics(result: unknown): ToolResultMetrics {
  if (!result || typeof result !== 'object') {
    return {};
  }

  const obj = result as Record<string, unknown>;
  const itemCount = Array.isArray(obj.edges)
    ? obj.edges.length
    : Array.isArray(obj.results)
      ? obj.results.length
      : Array.isArray(obj.changes)
        ? obj.changes.length
        : undefined;

  return {
    verdict: typeof obj.verdict === 'string' ? obj.verdict : undefined,
    itemCount,
  };
}
