import { readdirSync, readFileSync, statSync, type Dirent } from 'fs';
import { join, basename, extname } from 'path';
import type { DB } from '../db';
import { MAX_FILE_SIZE, SKIP_DIRS, errorMessage } from '../config';
import { log } from '../log';

// ============================================================================
// Types
// ============================================================================

export interface ErrorCodeExtractorResult {
  codesExtracted: number;
  filesScanned: number;
}

interface ErrorCodeEntry {
  code: string;
  label?: string;   // constant name if found, e.g. INVALID_TOKEN_EXCEPTION
  sourceFile: string;
}

// ============================================================================
// Constants
// ============================================================================

// Okta error codes: E followed by exactly 7 digits
const ERROR_CODE_BARE_RE = /\b(E\d{7})\b/g;

// Named constant → code: e.g. SOME_NAME: 'E0000011' or SOME_NAME = 'E0000011'
const NAMED_CODE_RE = /([A-Z][A-Z0-9_]{2,})\s*[:=]\s*['"]?(E\d{7})['"]?/g;

const SUPPORTED_EXTS = new Set(['.ts', '.js', '.java', '.py', '.go', '.kt', '.cs', '.swift']);
const TEST_RE = /(?:\.test\.|\.spec\.|_test\.|\/test\/|\/tests\/|\/__tests__\/)/i;

// ============================================================================
// File Walker
// ============================================================================

function walkDir(
  dirPath: string,
  collected: ErrorCodeEntry[],
  seen: Map<string, ErrorCodeEntry>
): void {
  let entries: Dirent[];
  try {
    entries = readdirSync(dirPath, { withFileTypes: true });
  } catch {
    return;
  }

  for (const entry of entries) {
    if (SKIP_DIRS.has(entry.name)) continue;

    const fullPath = join(dirPath, entry.name);

    if (entry.isDirectory()) {
      walkDir(fullPath, collected, seen);
      continue;
    }

    const ext = extname(entry.name).toLowerCase();
    if (!SUPPORTED_EXTS.has(ext)) continue;
    if (TEST_RE.test(fullPath)) continue;

    let stat: ReturnType<typeof statSync> | null = null;
    try {
      stat = statSync(fullPath, { throwIfNoEntry: false });
    } catch {
      continue;
    }
    if (!stat || stat.size > MAX_FILE_SIZE) continue;

    let content: string;
    try {
      content = readFileSync(fullPath, 'utf-8');
    } catch {
      continue;
    }

    // Pass 1: named constant mappings — highest quality, carry a human label
    let match: RegExpExecArray | null;
    const namedRe = new RegExp(NAMED_CODE_RE.source, 'g');
    while ((match = namedRe.exec(content)) !== null) {
      const label = match[1];
      const code = match[2];
      if (!seen.has(code)) {
        const entry: ErrorCodeEntry = { code, label, sourceFile: fullPath };
        seen.set(code, entry);
        collected.push(entry);
      } else if (!seen.get(code)?.label) {
        // Upgrade to labelled entry if we found a better match
        const existing = seen.get(code)!;
        existing.label = label;
      }
    }

    // Pass 2: bare code mentions — catch any not found by named pass
    const bareRe = new RegExp(ERROR_CODE_BARE_RE.source, 'g');
    while ((match = bareRe.exec(content)) !== null) {
      const code = match[1];
      if (!seen.has(code)) {
        const entry: ErrorCodeEntry = { code, sourceFile: fullPath };
        seen.set(code, entry);
        collected.push(entry);
      }
    }
  }
}

// ============================================================================
// Main Extractor
// ============================================================================

/**
 * Scan SDK source files in samplesDir for E0000XXX error codes and index them
 * as `error_code` nodes.
 *
 * Strategy:
 * - Named constants (SOME_NAME: 'E0000011') → node with label metadata
 * - Bare string literals ('E0000001') → node without label
 * - Deduplication: first occurrence wins; named labels upgrade bare entries
 */
export function extractErrorCodesFromSdks(db: DB, samplesDir: string): ErrorCodeExtractorResult {
  const collected: ErrorCodeEntry[] = [];
  const seen = new Map<string, ErrorCodeEntry>();

  let repoDirs: string[];
  try {
    repoDirs = readdirSync(samplesDir, { withFileTypes: true })
      .filter(e => e.isDirectory() && !e.name.startsWith('.'))
      .map(e => join(samplesDir, e.name));
  } catch (err: unknown) {
    log.warn('Error code extractor: could not read samplesDir', errorMessage(err));
    return { codesExtracted: 0, filesScanned: 0 };
  }

  let filesScanned = 0;
  for (const repoDir of repoDirs) {
    const before = collected.length;
    walkDir(repoDir, collected, seen);
    if (collected.length > before) {
      filesScanned++;
    }
  }

  // Clear existing error_code chunks before repopulating
  db.clearChunksByPrefix('error_code:');

  for (const entry of collected) {
    const chunkText = entry.label
      ? `${entry.code} ${entry.label.replace(/_/g, ' ').toLowerCase()}`
      : entry.code;

    db.upsertNode({
      id: `error_code:${entry.code}`,
      type: 'error_code',
      name: entry.code,
      metadata: entry.label ? { label: entry.label } : undefined,
      source: 'sdk',
      indexed_at: new Date().toISOString(),
    });

    db.insertChunk(`error_code:${entry.code}`, chunkText);
  }

  log.info(`Extracted ${collected.length} error codes from SDK sources (${filesScanned} repos contributed)`);
  return { codesExtracted: collected.length, filesScanned };
}
