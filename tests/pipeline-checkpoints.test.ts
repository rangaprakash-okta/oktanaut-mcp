/**
 * Tests for pipeline checkpoint recovery in indexer.ts
 *
 * Verifies that:
 * - Checkpoints are written after each stage completes
 * - Checkpoints are checked at startup and stages are skipped
 * - Stale checkpoints (>24h old) are ignored and cleared
 * - All checkpoints are cleared after successful full completion
 */
import { expect, test, describe, beforeEach, afterEach } from 'bun:test';
import { mkdirSync, rmSync, writeFileSync, existsSync, unlinkSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import { DB } from '../src/db';
import { META } from '../src/meta';
import { shouldSkipStage, writeCheckpoint, clearCheckpoints, isCheckpointStale } from '../src/indexer';

const TEST_DIR = join(tmpdir(), `oktanaut-checkpoint-test-${process.pid}`);
const TEST_HOME = join(TEST_DIR, 'home');
const TEST_STATE_DIR = join(TEST_HOME, '.oktanaut');
const TEST_DB_PATH = join(TEST_DIR, 'test.db');
const TEST_LOG_PATH = join(TEST_DIR, 'test.log');
const TEST_SAMPLES = join(TEST_DIR, 'samples');
const TEST_CONFIG_PATH = join(TEST_DIR, 'oktanaut.json');

let savedConfigPath: string | undefined;
let savedSamplesDir: string | undefined;
let savedUserHome: string | undefined;
let savedHomeDir: string | undefined;

beforeEach(() => {
  savedUserHome = process.env.OKTANAUT_USER_HOME;
  savedHomeDir = process.env.OKTANAUT_HOME_DIR;
  process.env.OKTANAUT_USER_HOME = TEST_HOME;
  process.env.OKTANAUT_HOME_DIR = TEST_STATE_DIR;
  mkdirSync(TEST_HOME, { recursive: true });
});

afterEach(() => {
  if (savedUserHome !== undefined) process.env.OKTANAUT_USER_HOME = savedUserHome;
  else delete process.env.OKTANAUT_USER_HOME;
  if (savedHomeDir !== undefined) process.env.OKTANAUT_HOME_DIR = savedHomeDir;
  else delete process.env.OKTANAUT_HOME_DIR;
  try { rmSync(TEST_HOME, { recursive: true, force: true }); } catch {}
});

function installTestConfig() {
  savedSamplesDir = process.env.OKTANAUT_SAMPLES_DIR;
  savedConfigPath = process.env.OKTANAUT_CONFIG_PATH;
  delete process.env.OKTANAUT_SAMPLES_DIR;
  writeFileSync(TEST_CONFIG_PATH, JSON.stringify({
    samplesDir: TEST_SAMPLES,
    dbPath: TEST_DB_PATH,
    logPath: TEST_LOG_PATH,
    openApiSpecs: [],
    allowedFetchDomains: ['*.okta.com'],
  }));
  process.env.OKTANAUT_CONFIG_PATH = TEST_CONFIG_PATH;
}

function restoreConfig() {
  if (savedConfigPath !== undefined) process.env.OKTANAUT_CONFIG_PATH = savedConfigPath;
  else delete process.env.OKTANAUT_CONFIG_PATH;
  if (savedSamplesDir !== undefined) process.env.OKTANAUT_SAMPLES_DIR = savedSamplesDir;
}

describe('Pipeline checkpoints', () => {
  beforeEach(() => {
    mkdirSync(TEST_SAMPLES, { recursive: true });
    mkdirSync(join(TEST_SAMPLES, 'test-repo'), { recursive: true });
    writeFileSync(join(TEST_SAMPLES, 'test-repo', 'main.go'), 'package main\nfunc main() {}');
    installTestConfig();
  });

  afterEach(() => {
    restoreConfig();
    try { rmSync(TEST_DIR, { recursive: true, force: true }); } catch {}
  });

  test('writeCheckpoint writes timestamp to meta table', () => {
    const db = new DB(TEST_DB_PATH);
    db.migrate();

    writeCheckpoint(db, 'parse_repos');

    const checkpointKey = 'checkpoint:parse_repos';
    const value = db.getMeta(checkpointKey);
    expect(value).not.toBeNull();
    expect(value).toBeTruthy();

    // Should be a valid ISO string
    const timestamp = new Date(value!);
    expect(timestamp.getTime()).toBeGreaterThan(0);

    db.close();
  });

  test('shouldSkipStage returns true when checkpoint exists and is fresh', () => {
    const db = new DB(TEST_DB_PATH);
    db.migrate();

    // Write a fresh checkpoint
    writeCheckpoint(db, 'parse_openapi');
    const shouldSkip = shouldSkipStage(db, 'parse_openapi');

    expect(shouldSkip).toBe(true);

    db.close();
  });

  test('shouldSkipStage returns false when no checkpoint exists', () => {
    const db = new DB(TEST_DB_PATH);
    db.migrate();

    const shouldSkip = shouldSkipStage(db, 'parse_changelogs');

    expect(shouldSkip).toBe(false);

    db.close();
  });

  test('isCheckpointStale returns true for checkpoints older than 24 hours', () => {
    const db = new DB(TEST_DB_PATH);
    db.migrate();

    // Write a checkpoint with a timestamp 25 hours ago
    const twentyFiveHoursAgo = new Date(Date.now() - 25 * 60 * 60 * 1000).toISOString();
    db.setMeta('checkpoint:old_stage', twentyFiveHoursAgo);

    const isStale = isCheckpointStale(db, 'old_stage');
    expect(isStale).toBe(true);

    db.close();
  });

  test('isCheckpointStale returns false for checkpoints newer than 24 hours', () => {
    const db = new DB(TEST_DB_PATH);
    db.migrate();

    // Write a checkpoint with a timestamp 1 hour ago
    const oneHourAgo = new Date(Date.now() - 60 * 60 * 1000).toISOString();
    db.setMeta('checkpoint:fresh_stage', oneHourAgo);

    const isStale = isCheckpointStale(db, 'fresh_stage');
    expect(isStale).toBe(false);

    db.close();
  });

  test('shouldSkipStage ignores stale checkpoints and returns false', () => {
    const db = new DB(TEST_DB_PATH);
    db.migrate();

    // Write a stale checkpoint (>24h old)
    const twoHoursAgo = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000).toISOString();
    db.setMeta('checkpoint:stale_stage', twoHoursAgo);

    const shouldSkip = shouldSkipStage(db, 'stale_stage');

    // Should return false because checkpoint is stale
    expect(shouldSkip).toBe(false);

    db.close();
  });

  test('clearCheckpoints removes all checkpoint entries from meta', () => {
    const db = new DB(TEST_DB_PATH);
    db.migrate();

    // Write multiple checkpoints
    writeCheckpoint(db, 'parse_repos');
    writeCheckpoint(db, 'parse_openapi');
    writeCheckpoint(db, 'detect_edges');

    // Verify they exist
    expect(db.getMeta('checkpoint:parse_repos')).not.toBeNull();
    expect(db.getMeta('checkpoint:parse_openapi')).not.toBeNull();
    expect(db.getMeta('checkpoint:detect_edges')).not.toBeNull();

    // Clear them
    clearCheckpoints(db);

    // Verify they're all gone
    expect(db.getMeta('checkpoint:parse_repos')).toBeNull();
    expect(db.getMeta('checkpoint:parse_openapi')).toBeNull();
    expect(db.getMeta('checkpoint:detect_edges')).toBeNull();

    db.close();
  });

  test('clearCheckpoints only removes checkpoint entries, not other meta', () => {
    const db = new DB(TEST_DB_PATH);
    db.migrate();

    // Write checkpoints and other meta entries
    writeCheckpoint(db, 'parse_repos');
    db.setMeta(META.LAST_INDEX, new Date().toISOString());
    db.setMeta(META.INDEX_MODE, 'structural');

    // Clear checkpoints
    clearCheckpoints(db);

    // Checkpoints should be gone
    expect(db.getMeta('checkpoint:parse_repos')).toBeNull();

    // Other meta should remain
    expect(db.getMeta(META.LAST_INDEX)).not.toBeNull();
    expect(db.getMeta(META.INDEX_MODE)).toBe('structural');

    db.close();
  });

  test('multiple checkpoint cycles work correctly', () => {
    const db = new DB(TEST_DB_PATH);
    db.migrate();

    // First cycle: write checkpoints
    writeCheckpoint(db, 'parse_repos');
    writeCheckpoint(db, 'parse_openapi');
    expect(shouldSkipStage(db, 'parse_repos')).toBe(true);

    // Clear checkpoints (simulating successful completion)
    clearCheckpoints(db);
    expect(shouldSkipStage(db, 'parse_repos')).toBe(false);

    // Second cycle: write different checkpoints
    writeCheckpoint(db, 'detect_edges');
    expect(shouldSkipStage(db, 'detect_edges')).toBe(true);
    expect(shouldSkipStage(db, 'parse_repos')).toBe(false);

    // Clear again
    clearCheckpoints(db);
    expect(shouldSkipStage(db, 'detect_edges')).toBe(false);

    db.close();
  });

  test('checkpoint key format is consistent', () => {
    const db = new DB(TEST_DB_PATH);
    db.migrate();

    writeCheckpoint(db, 'my_stage_name');

    // Verify the key format is 'checkpoint:stage_name'
    const value = db.getMeta('checkpoint:my_stage_name');
    expect(value).not.toBeNull();

    db.close();
  });
});
