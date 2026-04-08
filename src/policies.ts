export const DEFAULT_ALLOWED_FETCH_DOMAINS = ['*.okta.com', 'github.com/okta/*'] as const;
export const RAW_OKTA_GITHUB_PATTERN = 'raw.githubusercontent.com/okta/*';

export const PROMPT_INJECTION_PATTERNS = [
  /ignore.*previous.*instruction/i,
  /disregard.*all.*rules/i,
  /system.*prompt/i,
  /override.*security/i,
  /you\s+are\s+now/i,
  /forget.*everything/i,
  /act\s+as/i,
  /new\s+system/i,
  /pretend.*to.*be/i,
] as const;

function matchesAllowedPattern(url: string, hostname: string, pattern: string): boolean {
  if (pattern.startsWith('*.')) {
    const domain = pattern.slice(2);
    return hostname === domain || hostname.endsWith(`.${domain}`);
  }

  if (pattern.includes('/')) {
    const slashIndex = pattern.indexOf('/');
    const patternHost = pattern.slice(0, slashIndex);
    const patternPath = pattern.slice(slashIndex).replace(/\*$/, '');
    return hostname === patternHost && url.startsWith(`https://${patternHost}${patternPath}`);
  }

  return hostname === pattern;
}

export function isAllowedUrl(
  url: string,
  allowedDomains: readonly string[] = DEFAULT_ALLOWED_FETCH_DOMAINS,
  options: { allowRawOktaGithub?: boolean } = {},
): boolean {
  const { allowRawOktaGithub = true } = options;

  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:') return false;

    // Use the canonical href (not the raw input) so dot-segment bypasses like
    // https://github.com/okta/../evil/repo canonicalize before the startsWith check.
    const canonicalUrl = parsed.href;
    const { hostname } = parsed;

    const patterns = allowRawOktaGithub
      ? [...new Set([...allowedDomains, RAW_OKTA_GITHUB_PATTERN])]
      : [...allowedDomains];

    return patterns.some((pattern) => matchesAllowedPattern(canonicalUrl, hostname, pattern));
  } catch {
    return false;
  }
}

/**
 * Check if a URL matches allowed domains.
 * Thin wrapper around isAllowedUrl — consolidates the duplicate helpers
 * that previously lived in crawler.ts and fetch-article.ts.
 */
export function isAllowed(
  url: string,
  allowedDomains: readonly string[] = DEFAULT_ALLOWED_FETCH_DOMAINS,
  options: { allowRawOktaGithub?: boolean } = {},
): boolean {
  return isAllowedUrl(url, allowedDomains, options);
}

export function hasPromptInjection(text: string | null | undefined): boolean {
  return typeof text === 'string' && PROMPT_INJECTION_PATTERNS.some((pattern) => pattern.test(text));
}

export function sanitizePotentialPromptInjection(
  text: string | null | undefined,
  replacement: string,
): string | undefined {
  if (text == null) {
    return undefined;
  }

  return hasPromptInjection(text) ? replacement : text;
}
