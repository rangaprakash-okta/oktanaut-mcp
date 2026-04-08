/**
 * Tests for logger.ts — writes JSON lines to a real temp file.
 */
import { expect, test, describe, beforeEach, afterEach } from 'bun:test';
import { readFileSync, rmSync, existsSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import { Logger } from '../src/logger';

const TEST_DIR = join(tmpdir(), `oktanaut-logger-test-${process.pid}`);
const LOG_PATH = join(TEST_DIR, 'nested', 'test.log');

describe('Logger', () => {
  let logger: Logger;

  beforeEach(() => {
    logger = new Logger(LOG_PATH);
  });

  afterEach(() => {
    try { rmSync(TEST_DIR, { recursive: true, force: true }); } catch {}
  });

  test('logToolCall writes JSON line with timestamp', () => {
    logger.logToolCall({
      tool: 'search',
      input: '{"query": "test"}',
      edges_found: 5,
      verdict: 'CONFIRMED',
      duration_ms: 42,
    });

    expect(existsSync(LOG_PATH)).toBe(true);
    const content = readFileSync(LOG_PATH, 'utf-8').trim();
    const parsed = JSON.parse(content);

    expect(parsed.tool).toBe('search');
    expect(parsed.input).toBe('{"query": "test"}');
    expect(parsed.edges_found).toBe(5);
    expect(parsed.verdict).toBe('CONFIRMED');
    expect(parsed.duration_ms).toBe(42);
    expect(parsed.ts).toBeDefined();
    // Verify ts is valid ISO date
    expect(new Date(parsed.ts).toISOString()).toBe(parsed.ts);
  });

  test('logSync writes JSON line with timestamp', () => {
    logger.logSync({
      type: 'full',
      repos: 56,
      changed: 3,
      nodes_added: 100,
      edges_added: 50,
      parity_gaps: 5,
    });

    const content = readFileSync(LOG_PATH, 'utf-8').trim();
    const parsed = JSON.parse(content);

    expect(parsed.type).toBe('full');
    expect(parsed.repos).toBe(56);
    expect(parsed.nodes_added).toBe(100);
    expect(parsed.ts).toBeDefined();
  });

  test('appends multiple entries as separate lines', () => {
    logger.logToolCall({ tool: 'search', input: 'q1', duration_ms: 10 });
    logger.logToolCall({ tool: 'traverse', input: 'q2', duration_ms: 20 });
    logger.logSync({ type: 'crawl' });

    const lines = readFileSync(LOG_PATH, 'utf-8').trim().split('\n');
    expect(lines.length).toBe(3);

    expect(JSON.parse(lines[0]!).tool).toBe('search');
    expect(JSON.parse(lines[1]!).tool).toBe('traverse');
    expect(JSON.parse(lines[2]!).type).toBe('crawl');
  });

  test('creates nested parent directories', () => {
    const deepPath = join(TEST_DIR, 'a', 'b', 'c', 'deep.log');
    const deepLogger = new Logger(deepPath);

    deepLogger.logToolCall({ tool: 'test', input: '', duration_ms: 1 });

    expect(existsSync(deepPath)).toBe(true);
  });

  test('logSync with errors array', () => {
    logger.logSync({
      type: 'incremental',
      errors: ['parse error', 'timeout'],
    });

    const content = readFileSync(LOG_PATH, 'utf-8').trim();
    const parsed = JSON.parse(content);
    expect(parsed.errors).toEqual(['parse error', 'timeout']);
  });
});
