const FILE_EXTENSION_RE = /\.(yaml|yml|json)$/i;
const FAMILY_SUFFIX_RE = /-(minimal|openapi|spec)$/i;

function fallbackFamilyName(index?: number): string {
  return typeof index === 'number' ? `inline-spec-${index}` : 'inline-spec';
}

function normalizeFamilyName(candidate: string): string {
  return candidate
    .replace(FILE_EXTENSION_RE, '')
    .replace(FAMILY_SUFFIX_RE, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

export function deriveOpenApiFamily(specUrl: string, fallbackIndex?: number): string {
  let candidate = '';

  try {
    const parsedUrl = new URL(specUrl);
    const segments = parsedUrl.pathname.split('/').filter(Boolean);
    candidate = segments.at(-1) ?? '';
  } catch {
    const segments = specUrl.split(/[\\/]/).filter(Boolean);
    candidate = segments.at(-1) ?? '';
  }

  return normalizeFamilyName(candidate) || fallbackFamilyName(fallbackIndex);
}

export function deriveOpenApiFamilies(specUrls: string[]): string[] {
  const families = specUrls.map((specUrl, index) => deriveOpenApiFamily(specUrl, index + 1));
  return Array.from(new Set(families)).sort();
}
