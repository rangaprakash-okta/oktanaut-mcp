import { expect, test, describe, beforeEach, afterEach, beforeAll, afterAll } from 'bun:test';
import { mkdtempSync, mkdirSync, rmSync, existsSync, unlinkSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { execSync } from 'node:child_process';
import { runSync, acquireLock, releaseLock, getLockFilePath } from '../src/sync';

const TEST_HOME = join(tmpdir(), `oktanaut-sync-home-${process.pid}`);
const TEST_STATE_DIR = join(TEST_HOME, '.oktanaut');
const LOCK_PATH = join(TEST_STATE_DIR, 'sync.lock');

describe('runSync — skipPrompt option', () => {
  const savedEnv: Record<string, string | undefined> = {};
  let tmpDir: string;

  beforeAll(() => {
    tmpDir = mkdtempSync(join(tmpdir(), 'oktanaut-sync-test-'));
  });

  afterAll(() => {
    try {
      rmSync(tmpDir, { recursive: true });
    } catch {}
  });

  beforeEach(() => {
    savedEnv['OKTANAUT_SAMPLES_DIR'] = process.env.OKTANAUT_SAMPLES_DIR;
    savedEnv['OKTANAUT_USER_HOME'] = process.env.OKTANAUT_USER_HOME;
    savedEnv['OKTANAUT_HOME_DIR'] = process.env.OKTANAUT_HOME_DIR;
    process.env.OKTANAUT_USER_HOME = TEST_HOME;
    process.env.OKTANAUT_HOME_DIR = TEST_STATE_DIR;
    mkdirSync(TEST_HOME, { recursive: true });
  });

  afterEach(() => {
    if (savedEnv['OKTANAUT_SAMPLES_DIR'] === undefined) {
      delete process.env.OKTANAUT_SAMPLES_DIR;
    } else {
      process.env.OKTANAUT_SAMPLES_DIR = savedEnv['OKTANAUT_SAMPLES_DIR'];
    }
    if (savedEnv['OKTANAUT_USER_HOME'] === undefined) {
      delete process.env.OKTANAUT_USER_HOME;
    } else {
      process.env.OKTANAUT_USER_HOME = savedEnv['OKTANAUT_USER_HOME'];
    }
    if (savedEnv['OKTANAUT_HOME_DIR'] === undefined) {
      delete process.env.OKTANAUT_HOME_DIR;
    } else {
      process.env.OKTANAUT_HOME_DIR = savedEnv['OKTANAUT_HOME_DIR'];
    }
    // Always clean up sync lock
    try {
      unlinkSync(LOCK_PATH);
    } catch {}
    try {
      rmSync(TEST_HOME, { recursive: true, force: true });
    } catch {}
  });

  test('runSync({ skipPrompt: true }) with empty samplesDir exits cleanly (No repos found)', async () => {
    const emptyDir = mkdtempSync(join(tmpDir, 'empty-'));
    process.env.OKTANAUT_SAMPLES_DIR = emptyDir;

    // Should resolve without throwing — exits at "No repos found"
    await expect(runSync({ skipPrompt: true })).resolves.toBeUndefined();
  });

  test('runSync() without options with empty samplesDir exits cleanly (backward compat)', async () => {
    const emptyDir = mkdtempSync(join(tmpDir, 'empty2-'));
    process.env.OKTANAUT_SAMPLES_DIR = emptyDir;

    // Optional param is backward compatible — should work with no arg
    await expect(runSync()).resolves.toBeUndefined();
  });

  test('runSync({ skipPrompt: true }) with git-init repo exits at Nothing to sync', async () => {
    const repoParentDir = mkdtempSync(join(tmpDir, 'repos-'));
    const repoDir = join(repoParentDir, 'test-repo');
    const remoteDir = join(tmpDir, 'remotes', 'test-repo.git');
    mkdirSync(repoDir);

    // Initialize git repo with one commit so getHeadSha returns a real SHA
    try {
      execSync('git init', { cwd: repoDir, stdio: 'pipe' });
      execSync('git config user.email "test@test.com"', {
        cwd: repoDir,
        stdio: 'pipe',
      });
      execSync('git config user.name "Test"', { cwd: repoDir, stdio: 'pipe' });
      execSync('git config commit.gpgsign false', { cwd: repoDir, stdio: 'pipe' });
      execSync('git commit --allow-empty -m "init"', {
        cwd: repoDir,
        stdio: 'pipe',
      });
      mkdirSync(join(tmpDir, 'remotes'), { recursive: true });
      execSync(`git init --bare "${remoteDir}"`, { stdio: 'pipe' });
      execSync(`git remote add origin "${remoteDir}"`, { cwd: repoDir, stdio: 'pipe' });
      const branch = execSync('git branch --show-current', {
        cwd: repoDir,
        encoding: 'utf-8',
        stdio: ['pipe', 'pipe', 'pipe'],
      }).trim();
      execSync(`git push --set-upstream origin ${branch}`, { cwd: repoDir, stdio: 'pipe' });
      execSync(`git branch --set-upstream-to=origin/${branch} ${branch}`, { cwd: repoDir, stdio: 'pipe' });
    } catch (err) {
      // If git is not available, skip this test
      console.log('Git not available, skipping git-init test');
      return;
    }

    process.env.OKTANAUT_SAMPLES_DIR = repoParentDir;

    // prevSha === HEAD, so getChangedFiles returns [] → Nothing to sync
    await expect(runSync({ skipPrompt: true })).resolves.toBeUndefined();
  });
});

describe('acquireLock — EEXIST error handling', () => {
  const savedEnv: Record<string, string | undefined> = {};

  beforeEach(() => {
    savedEnv['OKTANAUT_USER_HOME'] = process.env.OKTANAUT_USER_HOME;
    savedEnv['OKTANAUT_HOME_DIR'] = process.env.OKTANAUT_HOME_DIR;
    process.env.OKTANAUT_USER_HOME = TEST_HOME;
    process.env.OKTANAUT_HOME_DIR = TEST_STATE_DIR;
    mkdirSync(TEST_STATE_DIR, { recursive: true });
  });

  afterEach(() => {
    if (savedEnv['OKTANAUT_USER_HOME'] === undefined) delete process.env.OKTANAUT_USER_HOME;
    else process.env.OKTANAUT_USER_HOME = savedEnv['OKTANAUT_USER_HOME'];
    if (savedEnv['OKTANAUT_HOME_DIR'] === undefined) delete process.env.OKTANAUT_HOME_DIR;
    else process.env.OKTANAUT_HOME_DIR = savedEnv['OKTANAUT_HOME_DIR'];
    // Clean up lock file
    try { unlinkSync(getLockFilePath()); } catch {}
    try { rmSync(TEST_HOME, { recursive: true, force: true }); } catch {}
  });

  test('acquireLock creates lock and releaseLock removes it', () => {
    const token = acquireLock();
    expect(typeof token).toBe('string');
    expect(existsSync(getLockFilePath())).toBe(true);
    releaseLock(token);
    expect(existsSync(getLockFilePath())).toBe(false);
  });

  test('acquireLock throws when lock is held by current process', () => {
    const token = acquireLock();
    expect(() => acquireLock()).toThrow(/Sync already running/);
    releaseLock(token);
  });

  test('acquireLock recovers from corrupted lock file', () => {
    // Write a corrupt (non-JSON) lock file
    writeFileSync(getLockFilePath(), 'not-json');
    // Should recover: remove corrupt lock and acquire successfully
    const token = acquireLock();
    expect(typeof token).toBe('string');
    releaseLock(token);
  });
});
