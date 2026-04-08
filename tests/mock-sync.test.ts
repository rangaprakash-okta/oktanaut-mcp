/**
 * Tests for sync.ts helper functions and runSync main loop.
 *
 * Uses temp git repos and a temp config to keep sync state isolated.
 */
import { expect, test, describe, beforeEach, afterEach } from 'bun:test';
import { mkdirSync, rmSync, writeFileSync, readFileSync, existsSync, unlinkSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import { execSync } from 'node:child_process';
import {
  SDK_EDGE_DECAY_STEP,
  SDK_EDGE_DECAY_TARGET_CONFIDENCE,
  SDK_EDGE_DECAY_WINDOW_DAYS,
} from '../src/config';
import { DB } from '../src/db';
import { META } from '../src/meta';

const TEST_DIR = join(tmpdir(), `oktanaut-sync-test-${process.pid}-${Date.now()}`);
const TEST_HOME = join(TEST_DIR, 'home');
const TEST_STATE_DIR = join(TEST_HOME, '.oktanaut');
const TEST_DB_PATH = join(TEST_DIR, 'test.db');
const TEST_LOG_PATH = join(TEST_DIR, 'test.log');
const TEST_SAMPLES = join(TEST_DIR, 'samples');
const TEST_REMOTES = join(TEST_DIR, 'remotes');
const TEST_REMOTE_WORKTREES = join(TEST_DIR, 'remote-worktrees');
const LOCK_PATH = join(TEST_STATE_DIR, 'sync.lock');
const TEST_CONFIG_PATH = join(TEST_DIR, 'oktanaut.json');
const TEST_OPENAPI_SPEC_URL = `data:text/plain,${encodeURIComponent(
  'openapi: "3.0.0"\ninfo:\n  version: "1.0.0"\npaths:\n  /api/v1/test:\n    get:\n      operationId: getTest\n      summary: Get test\n',
)}`;

function openApiDataUrl(yaml: string): string {
  return `data:text/plain,${encodeURIComponent(yaml)}`;
}

function seedFreshOpenApiState(
  db: DB,
  endpointId = 'endpoint:GET /api/v1/test',
  endpointName = 'GET /api/v1/test',
): void {
  db.upsertNode({
    id: endpointId,
    type: 'endpoint',
    name: endpointName,
    source: 'openapi',
    indexed_at: new Date().toISOString(),
  });
  db.insertChunk(endpointId, endpointName.toLowerCase());
  db.setMeta(META.LAST_REFRESH_OPENAPI, new Date().toISOString());
}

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
    openApiSpecs: [TEST_OPENAPI_SPEC_URL],
    allowedFetchDomains: ['*.okta.com'],
  }));
  process.env.OKTANAUT_CONFIG_PATH = TEST_CONFIG_PATH;
}

function restoreConfig() {
  if (savedConfigPath !== undefined) process.env.OKTANAUT_CONFIG_PATH = savedConfigPath;
  else delete process.env.OKTANAUT_CONFIG_PATH;
  if (savedSamplesDir !== undefined) process.env.OKTANAUT_SAMPLES_DIR = savedSamplesDir;
}

function getRemoteDir(name: string): string {
  return join(TEST_REMOTES, `${name}.git`);
}

function configureTrackingRemote(repoDir: string, name: string): void {
  const remoteDir = getRemoteDir(name);
  mkdirSync(TEST_REMOTES, { recursive: true });
  execSync(`git init --bare "${remoteDir}"`, { stdio: 'pipe' });
  execSync(`git remote add origin "${remoteDir}"`, { cwd: repoDir, stdio: 'pipe' });

  const branch = execSync('git branch --show-current', {
    cwd: repoDir,
    encoding: 'utf-8',
    stdio: ['pipe', 'pipe', 'pipe'],
  }).trim();
  execSync(`git push --set-upstream origin ${branch}`, { cwd: repoDir, stdio: 'pipe' });
  execSync(`git branch --set-upstream-to=origin/${branch} ${branch}`, { cwd: repoDir, stdio: 'pipe' });
  execSync(`git --git-dir "${remoteDir}" symbolic-ref HEAD refs/heads/${branch}`, { stdio: 'pipe' });
}

function createGitRepo(name: string): string {
  const repoDir = join(TEST_SAMPLES, name);
  mkdirSync(repoDir, { recursive: true });
  try {
    execSync('git init', { cwd: repoDir, stdio: 'pipe' });
    execSync('git config user.email "test@test.com"', { cwd: repoDir, stdio: 'pipe' });
    execSync('git config user.name "Test"', { cwd: repoDir, stdio: 'pipe' });
    execSync('git config commit.gpgsign false', { cwd: repoDir, stdio: 'pipe' });
    writeFileSync(join(repoDir, 'main.go'), 'package main\nfunc main() {}');
    execSync('git add .', { cwd: repoDir, stdio: 'pipe' });
    execSync('git commit -m "init"', { cwd: repoDir, stdio: 'pipe' });
    configureTrackingRemote(repoDir, name);
  } catch {
    // git not available — still create the dir
  }
  return repoDir;
}

function pushRemoteChange(name: string, fileName: string, content: string): void {
  const remoteDir = getRemoteDir(name);
  const cloneDir = join(TEST_REMOTE_WORKTREES, `${name}-${Date.now()}`);
  mkdirSync(TEST_REMOTE_WORKTREES, { recursive: true });
  execSync(`git clone "${remoteDir}" "${cloneDir}"`, { stdio: 'pipe' });
  try {
    execSync('git config user.email "test@test.com"', { cwd: cloneDir, stdio: 'pipe' });
    execSync('git config user.name "Test"', { cwd: cloneDir, stdio: 'pipe' });
    execSync('git config commit.gpgsign false', { cwd: cloneDir, stdio: 'pipe' });
    writeFileSync(join(cloneDir, fileName), content);
    execSync('git add .', { cwd: cloneDir, stdio: 'pipe' });
    execSync('git commit -m "remote change"', { cwd: cloneDir, stdio: 'pipe' });
    execSync('git push', { cwd: cloneDir, stdio: 'pipe' });
  } finally {
    try { rmSync(cloneDir, { recursive: true, force: true }); } catch {}
  }
}

const {
  runSync, sleep, hasYesFlag, getLockFilePath, acquireLock, releaseLock,
  getHeadSha, getChangedFiles, getRepoDirs, pullRepo, runKaizen,
} = await import('../src/sync');

// ============================================================================
// Helper function unit tests
// ============================================================================

describe('sync helper: sleep', () => {
  test('resolves after delay', async () => {
    const start = Date.now();
    await sleep(10);
    expect(Date.now() - start).toBeGreaterThanOrEqual(5);
  });
});

describe('sync helper: hasYesFlag', () => {
  test('returns false when no --yes flag', () => {
    const orig = [...process.argv];
    process.argv = ['bun', 'test'];
    expect(hasYesFlag()).toBe(false);
    process.argv = orig;
  });

  test('returns true when --yes flag is present', () => {
    const orig = [...process.argv];
    process.argv = ['bun', 'test', '--yes'];
    expect(hasYesFlag()).toBe(true);
    process.argv = orig;
  });

  test('returns true when -y flag is present', () => {
    const orig = [...process.argv];
    process.argv = ['bun', 'test', '-y'];
    expect(hasYesFlag()).toBe(true);
    process.argv = orig;
  });
});

describe('sync helper: getLockFilePath', () => {
  test('returns path under ~/.oktanaut/', () => {
    const path = getLockFilePath();
    expect(path).toBe(LOCK_PATH);
  });
});

describe('sync helper: acquireLock / releaseLock', () => {
  afterEach(() => {
    try { unlinkSync(LOCK_PATH); } catch {}
  });

  test('acquireLock creates lock file and returns token', () => {
    const token = acquireLock();
    expect(typeof token).toBe('string');
    expect(token.length).toBeGreaterThan(0);
    expect(existsSync(LOCK_PATH)).toBe(true);

    const content = JSON.parse(readFileSync(LOCK_PATH, 'utf-8'));
    expect(content.pid).toBe(process.pid);
    expect(content.token).toBe(token);
  });

  test('releaseLock removes lock file when token matches', () => {
    const token = acquireLock();
    expect(existsSync(LOCK_PATH)).toBe(true);

    releaseLock(token);
    expect(existsSync(LOCK_PATH)).toBe(false);
  });

  test('releaseLock does NOT remove lock when token mismatches', () => {
    const token = acquireLock();
    releaseLock('wrong-token');
    expect(existsSync(LOCK_PATH)).toBe(true);
    // Clean up
    releaseLock(token);
  });

  test('acquireLock removes stale lock from dead PID', () => {
    mkdirSync(TEST_STATE_DIR, { recursive: true });
    writeFileSync(LOCK_PATH, JSON.stringify({
      pid: 999999999,
      token: 'stale',
      started_at: new Date().toISOString(),
    }));

    const token = acquireLock();
    expect(typeof token).toBe('string');
    releaseLock(token);
  });

  test('acquireLock throws when lock is held by live PID', () => {
    const token = acquireLock();

    expect(() => acquireLock()).toThrow(/already running|concurrent start/);

    releaseLock(token);
  });
});

describe('sync helper: getHeadSha', () => {
  const repoDir = join(TEST_DIR, 'sha-repo');

  beforeEach(() => {
    mkdirSync(TEST_DIR, { recursive: true });
    mkdirSync(repoDir, { recursive: true });
  });

  afterEach(() => {
    try { rmSync(repoDir, { recursive: true, force: true }); } catch {}
  });

  test('returns SHA from git repo', () => {
    try {
      execSync('git init', { cwd: repoDir, stdio: 'pipe' });
      execSync('git config user.email "t@t.com"', { cwd: repoDir, stdio: 'pipe' });
      execSync('git config user.name "T"', { cwd: repoDir, stdio: 'pipe' });
      execSync('git config commit.gpgsign false', { cwd: repoDir, stdio: 'pipe' });
      execSync('git commit --allow-empty -m "init"', { cwd: repoDir, stdio: 'pipe' });
    } catch { return; } // skip if no git

    const sha = getHeadSha(repoDir);
    expect(sha.length).toBe(40);
    expect(/^[0-9a-f]{40}$/.test(sha)).toBe(true);
  });

  test('returns empty string for non-git directory', () => {
    expect(getHeadSha(repoDir)).toBe('');
  });
});

describe('sync helper: getChangedFiles', () => {
  const repoDir = join(TEST_DIR, 'changed-files-repo');

  beforeEach(() => {
    mkdirSync(TEST_DIR, { recursive: true });
    mkdirSync(repoDir, { recursive: true });
  });

  afterEach(() => {
    try { rmSync(repoDir, { recursive: true, force: true }); } catch {}
  });

  test('returns empty array for empty prevSha', () => {
    expect(getChangedFiles(repoDir, '')).toEqual([]);
  });

  test('returns changed files between commits', () => {
    try {
      execSync('git init', { cwd: repoDir, stdio: 'pipe' });
      execSync('git config user.email "t@t.com"', { cwd: repoDir, stdio: 'pipe' });
      execSync('git config user.name "T"', { cwd: repoDir, stdio: 'pipe' });
      execSync('git config commit.gpgsign false', { cwd: repoDir, stdio: 'pipe' });
      writeFileSync(join(repoDir, 'a.txt'), 'initial');
      execSync('git add .', { cwd: repoDir, stdio: 'pipe' });
      execSync('git commit -m "init"', { cwd: repoDir, stdio: 'pipe' });
    } catch { return; }

    const sha1 = getHeadSha(repoDir);

    try {
      writeFileSync(join(repoDir, 'b.txt'), 'new file');
      execSync('git add .', { cwd: repoDir, stdio: 'pipe' });
      execSync('git commit -m "add b"', { cwd: repoDir, stdio: 'pipe' });
    } catch { return; }

    const changed = getChangedFiles(repoDir, sha1);
    expect(changed).toContain('b.txt');
  });
});

describe('sync helper: getRepoDirs', () => {
  test('lists subdirectories (excluding dotfiles)', () => {
    const samplesDir = join(TEST_DIR, 'repos');
    mkdirSync(join(samplesDir, 'repo-a'), { recursive: true });
    mkdirSync(join(samplesDir, 'repo-b'), { recursive: true });
    mkdirSync(join(samplesDir, '.hidden'), { recursive: true });
    writeFileSync(join(samplesDir, 'file.txt'), 'not a dir');

    const dirs = getRepoDirs(samplesDir);
    expect(dirs.length).toBe(2);
    expect(dirs.some((d: string) => d.includes('repo-a'))).toBe(true);
    expect(dirs.some((d: string) => d.includes('repo-b'))).toBe(true);
    expect(dirs.some((d: string) => d.includes('.hidden'))).toBe(false);
  });

  test('returns empty array for nonexistent directory', () => {
    expect(getRepoDirs('/nonexistent/path')).toEqual([]);
  });
});

describe('sync helper: pullRepo', () => {
  test('returns false for non-git directory', async () => {
    const dir = join(TEST_DIR, 'no-git');
    mkdirSync(dir, { recursive: true });
    const result = await pullRepo(dir);
    expect(result).toBe(false);
  });
});

describe('sync helper: runKaizen', () => {
  let db: DB;

  beforeEach(() => {
    db = new DB(':memory:');
    db.migrate();
  });

  afterEach(() => {
    db.close();
  });

  test('returns zeros on empty database', async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async () => new Response('', { status: 200 })) as unknown as typeof fetch;

    const result = await runKaizen(db);
    expect(result.staleUrls).toBe(0);
    expect(result.decayed).toBe(0);
    expect(result.orphans).toBe(0);

    globalThis.fetch = originalFetch;
  });

  test('detects orphan nodes with no edges', async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async () => new Response('', { status: 200 })) as unknown as typeof fetch;

    db.upsertNode({ id: 'orphan:1', type: 'sdk_method', name: 'orphan1', source: 'sdk', indexed_at: new Date().toISOString() });
    db.upsertNode({ id: 'orphan:2', type: 'sdk_method', name: 'orphan2', source: 'sdk', indexed_at: new Date().toISOString() });

    const result = await runKaizen(db);
    expect(result.orphans).toBe(2);

    globalThis.fetch = originalFetch;
  });

  test('flags stale URLs that return 404', async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async () => new Response('', { status: 404 })) as unknown as typeof fetch;

    db.upsertNode({ id: 'web:https://help.okta.com/gone', type: 'help_doc', name: 'gone', source: 'help-doc', url: 'https://help.okta.com/gone', indexed_at: new Date().toISOString() });
    db.upsertNode({ id: 'endpoint:GET /api/v1/users', type: 'endpoint', name: 'GET /api/v1/users', source: 'openapi', indexed_at: new Date().toISOString() });
    db.upsertEdge({ from_id: 'endpoint:GET /api/v1/users', to_id: 'web:https://help.okta.com/gone', relationship: 'DOCUMENTED_BY', confidence: 0.9, source: 'help-doc', metadata: { statement: 'test' }, detected_at: new Date().toISOString() });

    const result = await runKaizen(db);
    expect(result.staleUrls).toBe(1);
    expect(db.getUrlHealth('https://help.okta.com/gone')?.last_status).toBe(404);

    globalThis.fetch = originalFetch;
  });

  test('does not recheck or repeatedly decay a URL already confirmed 404', async () => {
    const originalFetch = globalThis.fetch;
    let fetchCalls = 0;
    globalThis.fetch = (async () => {
      fetchCalls++;
      return new Response('', { status: 404 });
    }) as unknown as typeof fetch;

    db.upsertNode({ id: 'web:https://help.okta.com/repeat-404', type: 'help_doc', name: 'gone', source: 'help-doc', url: 'https://help.okta.com/repeat-404', indexed_at: new Date().toISOString() });
    db.upsertNode({ id: 'endpoint:GET /api/v1/apps', type: 'endpoint', name: 'GET /api/v1/apps', source: 'openapi', indexed_at: new Date().toISOString() });
    db.upsertEdge({ from_id: 'endpoint:GET /api/v1/apps', to_id: 'web:https://help.okta.com/repeat-404', relationship: 'DOCUMENTED_BY', confidence: 0.9, source: 'help-doc', detected_at: new Date().toISOString() });

    const first = await runKaizen(db);
    const afterFirst = db.queryAll<{ confidence: number }>('SELECT confidence FROM edges WHERE from_id = ?', ['endpoint:GET /api/v1/apps'])[0]!.confidence;

    const second = await runKaizen(db);
    const afterSecond = db.queryAll<{ confidence: number }>('SELECT confidence FROM edges WHERE from_id = ?', ['endpoint:GET /api/v1/apps'])[0]!.confidence;

    expect(first.staleUrls).toBe(1);
    expect(second.staleUrls).toBe(0);
    expect(afterFirst).toBeCloseTo(0.75, 5);
    expect(afterSecond).toBe(afterFirst);
    expect(fetchCalls).toBe(1);

    globalThis.fetch = originalFetch;
  });

  test('clears url_404 stale evidence when a URL recovers', async () => {
    const originalFetch = globalThis.fetch;
    let status = 404;
    globalThis.fetch = (async () => new Response('', { status })) as unknown as typeof fetch;

    const url = 'https://help.okta.com/recovered';
    db.upsertNode({ id: `web:${url}`, type: 'help_doc', name: 'recovering doc', source: 'help-doc', url, indexed_at: new Date().toISOString() });
    db.upsertNode({ id: 'endpoint:GET /api/v1/users', type: 'endpoint', name: 'GET /api/v1/users', source: 'openapi', indexed_at: new Date().toISOString() });
    db.upsertEdge({ from_id: 'endpoint:GET /api/v1/users', to_id: `web:${url}`, relationship: 'DOCUMENTED_BY', confidence: 0.9, source: 'help-doc', detected_at: new Date().toISOString() });

    await runKaizen(db);
    expect(db.getStaleEdgesCount()).toBe(1);

    db.execute(`UPDATE url_health SET next_check_at = ? WHERE url = ?`, ['1970-01-01T00:00:00Z', url]);
    status = 200;

    await runKaizen(db);

    expect(db.getStaleEdgesCount()).toBe(0);
    expect(db.getUrlHealth(url)?.last_status).toBe(200);

    globalThis.fetch = originalFetch;
  });

  test('dedupes shared help-doc URLs within one Kaizen run', async () => {
    const originalFetch = globalThis.fetch;
    let fetchCalls = 0;
    globalThis.fetch = (async () => {
      fetchCalls++;
      return new Response('', { status: 200 });
    }) as unknown as typeof fetch;

    const url = 'https://help.okta.com/shared-run';
    db.upsertNode({ id: 'web:shared:one', type: 'help_doc', name: 'shared one', source: 'help-doc', url, indexed_at: new Date().toISOString() });
    db.upsertNode({ id: 'web:shared:two', type: 'help_doc', name: 'shared two', source: 'help-doc', url, indexed_at: new Date().toISOString() });

    await runKaizen(db);

    expect(fetchCalls).toBe(1);
    expect(db.getUrlHealth(url)?.last_status).toBe(200);

    globalThis.fetch = originalFetch;
  });

  test('decays confidence for old auto-extracted edges', async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async () => new Response('', { status: 200 })) as unknown as typeof fetch;

    db.upsertNode({ id: 'old:a', type: 'sdk_method', name: 'a', source: 'sdk', indexed_at: new Date().toISOString() });
    db.upsertNode({ id: 'old:b', type: 'endpoint', name: 'b', source: 'openapi', indexed_at: new Date().toISOString() });
    const oldDate = new Date(
      Date.now() - (SDK_EDGE_DECAY_WINDOW_DAYS + 20) * 24 * 60 * 60 * 1000,
    ).toISOString();
    db.upsertEdge({
      from_id: 'old:a',
      to_id: 'old:b',
      relationship: 'IMPLEMENTED_BY',
      confidence: SDK_EDGE_DECAY_TARGET_CONFIDENCE,
      source: 'sdk',
      metadata: { statement: 'old' },
      detected_at: oldDate,
    });

    const result = await runKaizen(db);
    expect(result.decayed).toBe(1);

    // Verify confidence was reduced
    const edges = db.queryAll<{ confidence: number }>('SELECT confidence FROM edges WHERE from_id = ?', ['old:a']);
    expect(edges[0]!.confidence).toBe(
      SDK_EDGE_DECAY_TARGET_CONFIDENCE - SDK_EDGE_DECAY_STEP,
    );

    globalThis.fetch = originalFetch;
  });
});

// ============================================================================
// runSync integration tests
// ============================================================================

describe('runSync main loop', () => {
  beforeEach(() => {
    mkdirSync(TEST_SAMPLES, { recursive: true });
    installTestConfig();
    try { unlinkSync(LOCK_PATH); } catch {}
  });

  afterEach(() => {
    restoreConfig();
    try { rmSync(TEST_DIR, { recursive: true, force: true }); } catch {}
    try { unlinkSync(LOCK_PATH); } catch {}
  });

  test('exits cleanly with no repos', async () => {
    await runSync({ skipPrompt: true });
    // Should not throw
  });

  test('exits cleanly with repos but no changes', async () => {
    createGitRepo('test-repo');
    await runSync({ skipPrompt: true });
    // prevSha === HEAD, no changes
  });

  test('refreshes stale OpenAPI and reruns edge detection even when repos have no git changes', async () => {
    const repoDir = createGitRepo('stable-sdk');

    try {
      writeFileSync(
        join(repoDir, 'users.go'),
        'package sdk\nfunc (c *Client) ListUsers() {\n  _ = "/api/v1/users"\n}\n',
      );
      execSync('git add .', { cwd: repoDir, stdio: 'pipe' });
      execSync('git commit -m "seed stable users handler"', { cwd: repoDir, stdio: 'pipe' });
      execSync('git push', { cwd: repoDir, stdio: 'pipe' });
    } catch {
      return;
    }

    writeFileSync(TEST_CONFIG_PATH, JSON.stringify({
      samplesDir: TEST_SAMPLES,
      dbPath: TEST_DB_PATH,
      logPath: TEST_LOG_PATH,
      openApiSpecs: [openApiDataUrl(
        'openapi: "3.0.0"\ninfo:\n  version: "1.0.0"\npaths:\n  /api/v1/users:\n    get:\n      operationId: listUsers\n      summary: List users\n',
      )],
      allowedFetchDomains: ['*.okta.com'],
    }));

    const db = new DB(TEST_DB_PATH);
    db.migrate();
    db.setMeta(META.LAST_REFRESH_OPENAPI, new Date(0).toISOString());
    db.close();

    await runSync({ skipPrompt: true });

    const db2 = new DB(TEST_DB_PATH);
    expect(db2.getNode('endpoint:GET /api/v1/users')).not.toBeNull();
    expect(db2.getNode('sdk_method:stable-sdk:ListUsers:/api/v1/users')).not.toBeNull();
    expect(
      db2.getEdgesFrom('sdk_method:stable-sdk:ListUsers:/api/v1/users', 'IMPLEMENTED_BY')
    ).toHaveLength(1);
    db2.close();
  });

  test('stale OpenAPI refresh does not delete changelog edges when repos have no git changes', async () => {
    const repoDir = createGitRepo('stable-sdk');

    try {
      writeFileSync(join(repoDir, 'users.go'), 'package sdk\nfunc (c *Client) ListUsers() {\n  _ = "/api/v1/users"\n}\n');
      writeFileSync(join(repoDir, 'CHANGELOG.md'), '## 2.0.0\n\nUsersApi replaced by NewUsersApi\n');
      execSync('git add .', { cwd: repoDir, stdio: 'pipe' });
      execSync('git commit -m "seed changelog edge fixture"', { cwd: repoDir, stdio: 'pipe' });
      execSync('git push', { cwd: repoDir, stdio: 'pipe' });
    } catch {
      return;
    }

    const db = new DB(TEST_DB_PATH);
    db.migrate();
    const { parseChangelogs } = await import('../src/parsers/changelog');
    await parseChangelogs(db, TEST_SAMPLES);
    expect(db.getEdgesFrom('sdk_method:stable-sdk:UsersApi', 'REPLACED_BY')).toHaveLength(1);
    db.setMeta(META.LAST_REFRESH_OPENAPI, new Date(0).toISOString());
    db.close();

    await runSync({ skipPrompt: true });

    const db2 = new DB(TEST_DB_PATH);
    expect(db2.getEdgesFrom('sdk_method:stable-sdk:UsersApi', 'REPLACED_BY')).toHaveLength(1);
    db2.close();
  });

  test('acquires and releases sync lock', async () => {
    createGitRepo('lock-test-repo');

    await runSync({ skipPrompt: true });

    // Lock should be released after sync
    expect(existsSync(LOCK_PATH)).toBe(false);
  });

  test('handles repos with changed files', async () => {
    createGitRepo('changed-repo');

    try {
      pushRemoteChange('changed-repo', 'new.go', 'package main\nfunc New() {}');
    } catch {}

    // DB needs to exist first
    const db = new DB(TEST_DB_PATH);
    db.migrate();
    db.close();

    await runSync({ skipPrompt: true });

    const db2 = new DB(TEST_DB_PATH);
    expect(db2.getMeta(META.LAST_INDEX)).not.toBeNull();
    expect(db2.getNode('file:changed-repo/new.go')).not.toBeNull();
    const logs = db2.queryAll<{ type: string }>('SELECT type FROM sync_log ORDER BY ran_at');
    expect(logs).toHaveLength(1);
    expect(logs[0]!.type).toBe('incremental');
    db2.close();
  });

  test('limits changelog and edge parsing to repos with actual changes', async () => {
    createGitRepo('changed-repo');
    const untouchedRepoDir = createGitRepo('untouched-sdk');

    try {
      writeFileSync(
        join(untouchedRepoDir, 'CHANGELOG.md'),
        '## 1.0.0\n\n* Untouched change [#1234](https://github.com/okta/untouched-sdk/pull/1234)\n',
      );
      writeFileSync(
        join(untouchedRepoDir, 'users.go'),
        'package sdk\nfunc (c *Client) UntouchedUsers() {\n  _ = "/api/v1/test"\n}\n',
      );
      execSync('git add .', { cwd: untouchedRepoDir, stdio: 'pipe' });
      execSync('git commit -m "add unchanged parser fixtures"', { cwd: untouchedRepoDir, stdio: 'pipe' });
      execSync('git push', { cwd: untouchedRepoDir, stdio: 'pipe' });
      pushRemoteChange('changed-repo', 'new.go', 'package main\nfunc Changed() {}');
    } catch {
      return;
    }

    const db = new DB(TEST_DB_PATH);
    db.migrate();
    seedFreshOpenApiState(db);
    db.close();

    await runSync({ skipPrompt: true });

    const db2 = new DB(TEST_DB_PATH);
    expect(db2.getNode('file:changed-repo/new.go')).not.toBeNull();
    expect(db2.getNode('pr:untouched-sdk:#1234')).toBeNull();
    expect(db2.getNode('sdk_method:untouched-sdk:UntouchedUsers:/api/v1/test')).toBeNull();
    db2.close();
  });

  test('re-extracts widget API methods when widget docs change', async () => {
    createGitRepo('okta-signin-widget');

    try {
      pushRemoteChange(
        'okta-signin-widget',
        'README.md',
        '## API Reference\n\n### showSignIn\nRenders the widget.\n',
      );
    } catch {}

    const db = new DB(TEST_DB_PATH);
    db.migrate();
    db.close();

    await runSync({ skipPrompt: true });

    const db2 = new DB(TEST_DB_PATH);
    expect(db2.getNode('sdk:okta-signin-widget:showSignIn')).not.toBeNull();
    db2.close();
  });

  test('defers global parity until after widget extraction when OpenAPI refresh is due', async () => {
    createGitRepo('okta-signin-widget');

    try {
      pushRemoteChange(
        'okta-signin-widget',
        'README.md',
        '## API Reference\n\n### showSignIn\nRenders the widget.\n',
      );
    } catch {
      return;
    }

    const db = new DB(TEST_DB_PATH);
    db.migrate();
    db.close();

    await runSync({ skipPrompt: true });

    const db2 = new DB(TEST_DB_PATH);
    expect(db2.getNode('endpoint:GET /api/v1/test')).not.toBeNull();
    expect(db2.getNode('sdk:okta-signin-widget:showSignIn')).not.toBeNull();
    expect(db2.getEdgesFrom('sdk:okta-signin-widget:showSignIn', 'PARITY_GAP')).toHaveLength(1);
    db2.close();
  });

  test('creates parity gaps for changelog-created sdk methods in the same incremental run', async () => {
    createGitRepo('changelog-sdk');

    try {
      pushRemoteChange(
        'changelog-sdk',
        'CHANGELOG.md',
        '## 2.0.0\n\nUsersApi replaced by NewUsersApi\n',
      );
    } catch {
      return;
    }

    const db = new DB(TEST_DB_PATH);
    db.migrate();
    seedFreshOpenApiState(db);
    db.close();

    await runSync({ skipPrompt: true });

    const db2 = new DB(TEST_DB_PATH);
    expect(db2.getNode('sdk_method:changelog-sdk:UsersApi')).not.toBeNull();
    expect(db2.getEdgesFrom('sdk_method:changelog-sdk:UsersApi', 'PARITY_GAP')).toHaveLength(1);
    db2.close();
  });

  test('writes sync_log on completion', async () => {
    createGitRepo('log-repo');

    // Pre-create and migrate the DB
    const db0 = new DB(TEST_DB_PATH);
    db0.migrate();
    db0.close();

    await runSync({ skipPrompt: true });

    const db = new DB(TEST_DB_PATH);
    const logs = db.queryAll<{ type: string }>('SELECT type FROM sync_log ORDER BY ran_at');
    expect(logs).toHaveLength(1);
    expect(logs[0]!.type).toBe('incremental');
    expect(db.getLastSync()).not.toBeNull();
    db.close();
  });

  test('handles stale sync.lock from dead PID', async () => {
    createGitRepo('stale-lock-repo');
    mkdirSync(TEST_STATE_DIR, { recursive: true });
    writeFileSync(LOCK_PATH, JSON.stringify({
      pid: 999999999,
      token: 'stale-token',
      started_at: new Date().toISOString(),
    }));

    // Should remove stale lock and proceed
    await runSync({ skipPrompt: true });
    expect(existsSync(LOCK_PATH)).toBe(false);
  });

  test('handles git pull failure gracefully', async () => {
    // Create a repo dir without git init — pull will fail
    mkdirSync(join(TEST_SAMPLES, 'no-git-repo'), { recursive: true });

    await runSync({ skipPrompt: true });
    // Should not throw
  });

  test('handles multiple repos', async () => {
    createGitRepo('repo-a');
    createGitRepo('repo-b');
    createGitRepo('repo-c');

    await runSync({ skipPrompt: true });
  });
});

describe('sync helper functions', () => {
  test('runSync is an exported async function', () => {
    expect(typeof runSync).toBe('function');
  });
});
