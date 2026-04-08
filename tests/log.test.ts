import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, rmSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import { log } from '../src/log';

const TEST_HOME = join(tmpdir(), `oktanaut-log-test-${process.pid}-${Date.now()}`);
const TEST_STATE_DIR = join(TEST_HOME, '.oktanaut');
const TEST_LOG_PATH = join(TEST_STATE_DIR, 'oktanaut.log');

describe('log', () => {
  const originalConsoleError = console.error;
  const savedEnv: Record<string, string | undefined> = {};
  const stderrLines: string[] = [];

  beforeEach(() => {
    savedEnv.OKTANAUT_USER_HOME = process.env.OKTANAUT_USER_HOME;
    savedEnv.OKTANAUT_HOME_DIR = process.env.OKTANAUT_HOME_DIR;
    process.env.OKTANAUT_USER_HOME = TEST_HOME;
    process.env.OKTANAUT_HOME_DIR = TEST_STATE_DIR;
    mkdirSync(TEST_STATE_DIR, { recursive: true });
    stderrLines.length = 0;
    console.error = (...args: unknown[]) => {
      stderrLines.push(args.map(String).join(' '));
    };
  });

  afterEach(() => {
    console.error = originalConsoleError;
    if (savedEnv.OKTANAUT_USER_HOME === undefined) delete process.env.OKTANAUT_USER_HOME;
    else process.env.OKTANAUT_USER_HOME = savedEnv.OKTANAUT_USER_HOME;
    if (savedEnv.OKTANAUT_HOME_DIR === undefined) delete process.env.OKTANAUT_HOME_DIR;
    else process.env.OKTANAUT_HOME_DIR = savedEnv.OKTANAUT_HOME_DIR;
    try { rmSync(TEST_HOME, { recursive: true, force: true }); } catch {}
  });

  test('writes human-readable logs to stderr only', () => {
    log.info('test message', 'detail');
    log.warn('warning');
    log.error('failure');
    log.success('success');
    log.progress(1, 4, 'Parse repositories');

    expect(existsSync(TEST_LOG_PATH)).toBe(false);
  });

  test('formats progress with percent and stage counts', () => {
    log.progress(3, 12, 'Detect structural edges');

    const lastLine = stderrLines[stderrLines.length - 1] ?? '';
    expect(lastLine).toContain('progress');
    expect(lastLine).toContain('25%');
    expect(lastLine).toContain('(3/12)');
    expect(lastLine).toContain('Detect structural edges');
  });
});
