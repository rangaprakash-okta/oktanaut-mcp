import { expect, test, describe, beforeEach, afterEach } from 'bun:test';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { DB } from '../src/db';
import { computeSummaryInputHash } from '../src/summarizer';

describe('summarizer content hashing — DB methods', () => {
  let db: DB;
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = mkdtempSync(join(tmpdir(), 'oktanaut-hash-test-'));
    db = new DB(join(tmpDir, 'test.db'));
    db.migrate();
  });

  afterEach(() => {
    db.close();
    try { rmSync(tmpDir, { recursive: true }); } catch {}
  });

  test('getSummaryHash returns null for non-existent node', () => {
    expect(db.getSummaryHash('nonexistent')).toBeNull();
  });

  test('getSummaryHash returns null for summary without hash', () => {
    db.upsertNode({
      id: 'file:test/main.ts',
      type: 'sample_file',
      name: 'test/main.ts',
      source: 'sdk',
      indexed_at: new Date().toISOString(),
    });
    db.upsertSummary('file:test/main.ts', 'Does something', 'haiku', null, true);
    expect(db.getSummaryHash('file:test/main.ts')).toBeNull();
  });

  test('putSummaryHash stores and retrieves hash', () => {
    db.upsertNode({
      id: 'file:test/main.ts',
      type: 'sample_file',
      name: 'test/main.ts',
      source: 'sdk',
      indexed_at: new Date().toISOString(),
    });
    db.upsertSummary('file:test/main.ts', 'Does something', 'haiku', null, true);
    db.putSummaryHash('file:test/main.ts', 'abc123def456');
    expect(db.getSummaryHash('file:test/main.ts')).toBe('abc123def456');
  });

  test('putSummaryHash overwrites existing hash', () => {
    db.upsertNode({
      id: 'file:test/main.ts',
      type: 'sample_file',
      name: 'test/main.ts',
      source: 'sdk',
      indexed_at: new Date().toISOString(),
    });
    db.upsertSummary('file:test/main.ts', 'Version 1', 'haiku', null, true);
    db.putSummaryHash('file:test/main.ts', 'hash1');
    db.putSummaryHash('file:test/main.ts', 'hash2');
    expect(db.getSummaryHash('file:test/main.ts')).toBe('hash2');
  });
});

describe('computeSummaryInputHash', () => {
  test('produces deterministic hash for same input', () => {
    const h1 = computeSummaryInputHash('TypeScript', 'const x = 1;', ['x']);
    const h2 = computeSummaryInputHash('TypeScript', 'const x = 1;', ['x']);
    expect(h1).toBe(h2);
  });

  test('produces different hash for different content', () => {
    const h1 = computeSummaryInputHash('TypeScript', 'const x = 1;', ['x']);
    const h2 = computeSummaryInputHash('TypeScript', 'const y = 2;', ['y']);
    expect(h1).not.toBe(h2);
  });

  test('produces different hash for different language', () => {
    const h1 = computeSummaryInputHash('TypeScript', 'const x = 1;', ['x']);
    const h2 = computeSummaryInputHash('Go', 'const x = 1;', ['x']);
    expect(h1).not.toBe(h2);
  });

  test('produces different hash for different symbols', () => {
    const h1 = computeSummaryInputHash('TypeScript', 'code', ['foo']);
    const h2 = computeSummaryInputHash('TypeScript', 'code', ['bar']);
    expect(h1).not.toBe(h2);
  });

  test('hash is a 64-char hex string (SHA-256)', () => {
    const hash = computeSummaryInputHash('Go', 'func main() {}', ['main']);
    expect(hash).toMatch(/^[a-f0-9]{64}$/);
  });

  test('empty inputs produce a valid hash', () => {
    const hash = computeSummaryInputHash('', '', []);
    expect(hash).toMatch(/^[a-f0-9]{64}$/);
  });
});
