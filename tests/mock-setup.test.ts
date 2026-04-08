/**
 * Mock-dependent tests for setup.ts exported functions.
 *
 * Uses mock.module('child_process') to intercept execSync so we can test
 * commandExists, checkPrerequisites, cloneAllRepos, linkCli, registerMcpServer,
 * installLaunchd, installCron, and installScheduledSync without side effects.
 *
 * File-system functions (writeConfig, createDirectories,
 * cleanupPreviousInstall) use real fs on a temp directory.
 */
import { expect, test, describe, beforeEach, afterEach, mock } from 'bun:test';
import { mkdirSync, rmSync, writeFileSync, readFileSync, existsSync, readdirSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';

// ---------------------------------------------------------------------------
// Temp directory
// ---------------------------------------------------------------------------
const TEST_DIR = join(tmpdir(), `oktanaut-setup-test-${process.pid}`);
const TEST_HOME = join(TEST_DIR, 'home');
const TEST_STATE_DIR = join(TEST_HOME, '.oktanaut');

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

// ---------------------------------------------------------------------------
// execSync mock state
// ---------------------------------------------------------------------------
let execSyncResults: Record<string, string | Error> = {};
let execSyncCalls: string[] = [];

function resetExecSync() {
  execSyncCalls = [];
  execSyncResults = {
    'which bun': '/usr/local/bin/bun\n',
    'which git': '/usr/bin/git\n',
    'which claude': '/usr/local/bin/claude\n',
    'bun --version': '1.3.11\n',
    'git --version': 'git version 2.44.0\n',
    'bun link': 'ok',
  };
}

// ---------------------------------------------------------------------------
// mock.module — BEFORE importing setup
// ---------------------------------------------------------------------------
mock.module('child_process', () => ({
  execSync: (cmd: string, opts?: any) => {
    execSyncCalls.push(cmd);

    // Prefix-match for dynamic commands (git clone, launchctl, crontab, claude mcp)
    for (const [key, val] of Object.entries(execSyncResults)) {
      if (cmd.startsWith(key) || cmd === key) {
        if (val instanceof Error) throw val;
        return val;
      }
    }
    // Unknown command → throw
    const err = new Error(`Command failed: ${cmd}`);
    (err as Error & { status: number }).status = 1;
    throw err;
  },
  execFileSync: (file: string, args?: string[], opts?: any) => {
    const cmd = `${file} ${(args ?? []).join(' ')}`.trim();
    execSyncCalls.push(cmd);

    for (const [key, val] of Object.entries(execSyncResults)) {
      if (cmd.startsWith(key) || cmd === key) {
        if (val instanceof Error) throw val;
        return val;
      }
    }
    const err = new Error(`Command failed: ${cmd}`);
    (err as Error & { status: number }).status = 1;
    throw err;
  },
}));

// Import real functions after mock
const {
  commandExists,
  checkPrerequisites,
  createDirectories,
  cloneAllRepos,
  writeConfig,
  linkCli,
  registerMcpServer,
  cleanupPreviousInstall,
  installScheduledSync,
  installLaunchd,
  installCron,
  setOktanautDir,
  installDailyPullHook,
  installQualityGateHooks,
  installOktaContextInjectHook,
  installStopAnswerContractHook,
  installStopEnforcerHook,
  installPreCompactHook,
  runSetup,
  runUninstall,
} = await import('../src/setup');

// ---------------------------------------------------------------------------
// commandExists
// ---------------------------------------------------------------------------
describe('setup commandExists', () => {
  beforeEach(resetExecSync);

  test('returns true for known commands', () => {
    expect(commandExists('bun')).toBe(true);
    expect(commandExists('git')).toBe(true);
    expect(commandExists('claude')).toBe(true);
  });

  test('returns false for unknown commands', () => {
    expect(commandExists('nonexistent-tool-xyz')).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// checkPrerequisites
// ---------------------------------------------------------------------------
describe('setup checkPrerequisites', () => {
  let origKey: string | undefined;
  let origToken: string | undefined;
  let origExit: typeof process.exit;

  beforeEach(() => {
    resetExecSync();
    origKey = process.env.ANTHROPIC_API_KEY;
    origToken = process.env.ANTHROPIC_AUTH_TOKEN;
    origExit = process.exit;
    // Ensure key is set for the "all pass" tests
    process.env.ANTHROPIC_API_KEY = 'test-key';
  });

  afterEach(() => {
    process.exit = origExit;
    if (origKey !== undefined) process.env.ANTHROPIC_API_KEY = origKey;
    else delete process.env.ANTHROPIC_API_KEY;
    if (origToken !== undefined) process.env.ANTHROPIC_AUTH_TOKEN = origToken;
    else delete process.env.ANTHROPIC_AUTH_TOKEN;
  });

  test('passes when all prerequisites found', () => {
    // Should not call process.exit
    checkPrerequisites();
  });

  test('does not require Claude CLI for codex host setup', () => {
    execSyncResults['which claude'] = new Error('not found');

    checkPrerequisites('codex');
  });

  test('calls process.exit(1) when bun is missing', () => {
    execSyncResults['which bun'] = new Error('not found');
    let exitCode: number | undefined;
    process.exit = ((code: number) => { exitCode = code; }) as typeof process.exit;

    checkPrerequisites();
    expect(exitCode).toBe(1);
  });

  test('calls process.exit(1) when git is missing', () => {
    execSyncResults['which git'] = new Error('not found');
    let exitCode: number | undefined;
    process.exit = ((code: number) => { exitCode = code; }) as typeof process.exit;

    checkPrerequisites();
    expect(exitCode).toBe(1);
  });

  test('calls process.exit(1) when claude is missing', () => {
    execSyncResults['which claude'] = new Error('not found');
    let exitCode: number | undefined;
    process.exit = ((code: number) => { exitCode = code; }) as typeof process.exit;

    checkPrerequisites();
    expect(exitCode).toBe(1);
  });

  test('does not exit when ANTHROPIC_API_KEY is missing (setup prompts later)', () => {
    delete process.env.ANTHROPIC_API_KEY;
    delete process.env.ANTHROPIC_AUTH_TOKEN;
    let exitCode: number | undefined;
    process.exit = ((code: number) => { exitCode = code; }) as typeof process.exit;

    checkPrerequisites();
    // Missing API key is no longer a hard failure — setup collects it interactively
    expect(exitCode).toBeUndefined();
  });

  test('accepts ANTHROPIC_AUTH_TOKEN as alternative', () => {
    delete process.env.ANTHROPIC_API_KEY;
    process.env.ANTHROPIC_AUTH_TOKEN = 'test-token';

    // Should not call process.exit
    checkPrerequisites();
  });
});

// ---------------------------------------------------------------------------
// writeConfig
// ---------------------------------------------------------------------------
describe('setup writeConfig', () => {
  const configPath = join(TEST_HOME, '.oktanaut.json');

  beforeEach(() => {
    mkdirSync(TEST_DIR, { recursive: true });
  });
  afterEach(() => {
    try { rmSync(TEST_DIR, { recursive: true, force: true }); } catch {}
  });

  test('writes valid JSON config with expected fields', () => {
    const dbPath = writeConfig(TEST_DIR);

    const content = readFileSync(configPath, 'utf-8');
    const parsed = JSON.parse(content);

    expect(parsed.samplesDir).toBe(TEST_DIR);
    expect(parsed.dbPath).toBe(join(TEST_STATE_DIR, 'oktanaut.db'));
    expect(parsed.logPath).toBe(join(TEST_STATE_DIR, 'oktanaut.log'));
    expect(parsed.openApiSpecs).toBeArrayOfSize(1);
    expect(parsed.allowedFetchDomains).toContain('*.okta.com');
    expect(parsed.clientProfile).toBe('claude');
    expect(parsed.outputMode).toBe('pretty');
    expect(dbPath).toBe(join(TEST_STATE_DIR, 'oktanaut.db'));
  });

  test('writes explicit client profile and output mode when requested', () => {
    writeConfig(TEST_DIR, { clientProfile: 'codex', outputMode: 'json' });

    const parsed = JSON.parse(readFileSync(configPath, 'utf-8'));
    expect(parsed.clientProfile).toBe('codex');
    expect(parsed.outputMode).toBe('json');
  });
});

// ---------------------------------------------------------------------------
// cleanupPreviousInstall
// ---------------------------------------------------------------------------
describe('setup cleanupPreviousInstall', () => {
  test('does not throw on execution', () => {
    expect(() => { cleanupPreviousInstall(); }).not.toThrow();
  });

  test('removes deprecated global CLAUDE.md when it has the oktanaut marker', () => {
    // OKTANAUT_USER_HOME=TEST_HOME so ~/.claude/CLAUDE.md → TEST_HOME/.claude/CLAUDE.md
    const claudeDir = join(TEST_HOME, '.claude');
    const claudeMdPath = join(claudeDir, 'CLAUDE.md');
    mkdirSync(claudeDir, { recursive: true });
    writeFileSync(claudeMdPath, '<!-- oktanaut:0.7.0 -->\n# Oktanaut Skills\n');

    cleanupPreviousInstall();

    expect(existsSync(claudeMdPath)).toBe(false);
  });

  test('leaves global CLAUDE.md alone when it has no oktanaut marker', () => {
    const claudeDir = join(TEST_HOME, '.claude');
    const claudeMdPath = join(claudeDir, 'CLAUDE.md');
    mkdirSync(claudeDir, { recursive: true });
    writeFileSync(claudeMdPath, '# User CLAUDE.md — no oktanaut content\n');

    cleanupPreviousInstall();

    expect(existsSync(claudeMdPath)).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// runUninstall — hooks cleanup
// ---------------------------------------------------------------------------
describe('setup runUninstall removes all Oktanaut hooks', () => {
  const projectSettingsPath = join(__dirname, '..', '.claude', 'settings.local.json');
  let savedSettings: string | null = null;

  beforeEach(() => {
    resetExecSync();
    // Allow mcp remove and bun unlink in mock
    execSyncResults['claude mcp remove'] = '';
    try { savedSettings = readFileSync(projectSettingsPath, 'utf-8'); } catch { savedSettings = null; }
  });

  afterEach(() => {
    if (savedSettings !== null) writeFileSync(projectSettingsPath, savedSettings);
  });

  test('removes all hook types from settings.local.json', async () => {
    // Write synthetic settings with all 4 hook types we add during setup
    const syntheticSettings = {
      permissions: { allow: [] },
      hooks: {
        SessionStart: [{ hooks: [{ type: 'command', command: 'REPO="${CLAUDE_PROJECT_DIR}"; FETCH_HEAD="$REPO/.git/FETCH_HEAD"; ...pull...' }] }],
        PreToolUse: [
          { matcher: 'Bash(git merge*)', hooks: [{ type: 'command', command: 'cd "$CLAUDE_PROJECT_DIR" && bash scripts/quality-gate.sh' }] },
          { matcher: 'Bash(git push*)',  hooks: [{ type: 'command', command: 'cd "$CLAUDE_PROJECT_DIR" && bash scripts/quality-gate.sh' }] },
        ],
        UserPromptSubmit: [{ hooks: [{ type: 'command', command: 'bash "$CLAUDE_PROJECT_DIR/scripts/hooks/okta-context-inject.sh"' }] }],
        Stop: [{ hooks: [{ type: 'command', command: 'bash "$CLAUDE_PROJECT_DIR/scripts/hooks/okta-stop-guard.sh"' }] }],
        PreCompact: [{ hooks: [{ type: 'command', command: 'bash "$CLAUDE_PROJECT_DIR/scripts/hooks/okta-precompact.sh"' }] }],
      },
    };
    writeFileSync(projectSettingsPath, JSON.stringify(syntheticSettings, null, 2));

    await runUninstall();

    const result = JSON.parse(readFileSync(projectSettingsPath, 'utf-8'));
    expect(result.hooks).toBeUndefined();
  });

  test('preserves non-Oktanaut hooks during uninstall', async () => {
    const syntheticSettings = {
      hooks: {
        SessionStart: [
          { hooks: [{ type: 'command', command: 'FETCH_HEAD pull' }] }, // Oktanaut — should go
          { hooks: [{ type: 'command', command: 'echo "custom hook"' }] }, // User — should stay
        ],
      },
    };
    writeFileSync(projectSettingsPath, JSON.stringify(syntheticSettings, null, 2));

    await runUninstall();

    const result = JSON.parse(readFileSync(projectSettingsPath, 'utf-8'));
    const sessionStart = result.hooks?.SessionStart as Array<any> | undefined;
    expect(sessionStart).toBeDefined();
    expect(sessionStart!.length).toBe(1);
    expect(sessionStart![0].hooks[0].command).toContain('custom hook');
  });
});

// ---------------------------------------------------------------------------
// cloneAllRepos
// ---------------------------------------------------------------------------
describe('setup cloneAllRepos', () => {
  const samplesDir = join(TEST_DIR, 'samples');

  beforeEach(() => {
    mkdirSync(samplesDir, { recursive: true });
    resetExecSync();
    // Make git clone succeed for any command starting with "git clone"
    execSyncResults['git clone'] = '';
  });

  afterEach(() => { try { rmSync(TEST_DIR, { recursive: true, force: true }); } catch {} });

  test('skips already-cloned repos', async () => {
    // Create all repo dirs to simulate "already cloned"
    // Use the actual OKTA_REPOS list from setup.ts to stay in sync
    const { getSeededRepoNames } = await import('../src/seeds/repo-tiers');
    const repos = getSeededRepoNames();
    for (const repo of repos) {
      mkdirSync(join(samplesDir, repo), { recursive: true });
    }

    execSyncCalls = [];
    await cloneAllRepos(samplesDir);

    // No git clone calls should have been made
    const cloneCalls = execSyncCalls.filter(c => c.includes('git clone'));
    expect(cloneCalls.length).toBe(0);
  });

  test('clones missing repos in batches', async () => {
    // Create only a few repos — rest need cloning
    mkdirSync(join(samplesDir, 'okta-angular'), { recursive: true });
    mkdirSync(join(samplesDir, 'okta-aspnet'), { recursive: true });

    execSyncCalls = [];
    await cloneAllRepos(samplesDir);

    const cloneCalls = execSyncCalls.filter(c => c.includes('git clone'));
    // Should have cloned the missing repos (75 total - 2 existing = 73)
    expect(cloneCalls.length).toBe(73);
  });

  test('handles clone failures gracefully', async () => {
    // Make git clone fail
    execSyncResults['git clone'] = new Error('fatal: repository not found');

    execSyncCalls = [];
    await cloneAllRepos(samplesDir);

    // Should not throw — just report failures
    const cloneCalls = execSyncCalls.filter(c => c.includes('git clone'));
    expect(cloneCalls.length).toBeGreaterThan(0);
  });
});

// ---------------------------------------------------------------------------
// linkCli
// ---------------------------------------------------------------------------
describe('setup linkCli', () => {
  beforeEach(resetExecSync);

  test('calls bun link', () => {
    execSyncCalls = [];
    linkCli();
    expect(execSyncCalls.some(c => c === 'bun link')).toBe(true);
  });

  test('handles bun link failure gracefully', () => {
    execSyncResults['bun link'] = new Error('permission denied');
    linkCli(); // should not throw
  });
});

// ---------------------------------------------------------------------------
// registerMcpServer
// ---------------------------------------------------------------------------
describe('setup registerMcpServer', () => {
  beforeEach(resetExecSync);

  test('does not call claude mcp add (project scope via .mcp.json)', () => {
    execSyncCalls = [];
    registerMcpServer();
    expect(execSyncCalls.some(c => c.includes('mcp add'))).toBe(false);
  });

  test('migrates legacy user-scope entry when present', () => {
    execSyncResults['claude mcp remove oktanaut -s user'] = '';
    execSyncCalls = [];
    registerMcpServer();
    expect(execSyncCalls.some(c => c.includes('mcp remove') && c.includes('user'))).toBe(true);
  });

  test('handles no legacy user-scope entry gracefully', () => {
    // remove throws when no entry exists — should not propagate
    execSyncResults['claude mcp remove'] = new Error('not found');
    registerMcpServer(); // must not throw
  });

  test('codex host skips Claude CLI migration calls', () => {
    execSyncCalls = [];
    registerMcpServer('codex');
    expect(execSyncCalls.some(c => c.includes('claude mcp remove'))).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// installLaunchd
// ---------------------------------------------------------------------------
describe('setup installLaunchd', () => {
  beforeEach(resetExecSync);

  test('writes plist files and calls launchctl', () => {
    execSyncResults['launchctl load'] = '';
    execSyncCalls = [];

    installLaunchd();

    // Should have resolved bun path
    expect(execSyncCalls).toContain('which bun');

    // Should have called launchctl load
    const launchctlCalls = execSyncCalls.filter(c => c.includes('launchctl load'));
    expect(launchctlCalls.length).toBe(2);

    // Plist files should exist
    const launchDir = join(TEST_HOME, 'Library', 'LaunchAgents');
    expect(existsSync(join(launchDir, 'com.oktanaut.sync.plist'))).toBe(true);
    expect(existsSync(join(launchDir, 'com.oktanaut.crawl.plist'))).toBe(true);

    // Verify plist content
    const syncPlist = readFileSync(join(launchDir, 'com.oktanaut.sync.plist'), 'utf-8');
    expect(syncPlist).toContain('com.oktanaut.sync');
    expect(syncPlist).toContain('<integer>2</integer>'); // hour = 2
    expect(syncPlist).toContain('sync');

    const crawlPlist = readFileSync(join(launchDir, 'com.oktanaut.crawl.plist'), 'utf-8');
    expect(crawlPlist).toContain('com.oktanaut.crawl');
    expect(crawlPlist).toContain('<integer>3</integer>'); // hour = 3
  });

  test('handles launchctl load failure gracefully', () => {
    execSyncResults['launchctl load'] = new Error('could not load');

    installLaunchd(); // should not throw
  });

  test('skips when bun path not found', () => {
    execSyncResults['which bun'] = new Error('not found');
    execSyncCalls = [];

    installLaunchd();

    // Should not have called launchctl
    const launchctlCalls = execSyncCalls.filter(c => c.includes('launchctl'));
    expect(launchctlCalls.length).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// installCron
// ---------------------------------------------------------------------------
describe('setup installCron', () => {
  beforeEach(resetExecSync);

  test('installs new cron entries', () => {
    execSyncResults['crontab -l'] = new Error('no crontab');
    execSyncResults['crontab "'] = '';
    execSyncCalls = [];

    installCron();

    expect(execSyncCalls).toContain('which bun');
    // Should attempt crontab -l and then install from a temp file
    expect(execSyncCalls.some(c => c.includes('crontab -l'))).toBe(true);
    expect(execSyncCalls.some(c => c.startsWith('crontab "') || c.includes('crontab "/'))).toBe(true);
  });

  test('skips when cron entries already present', () => {
    execSyncResults['crontab -l'] = '# existing\n0 2 * * * /usr/local/bin/bun cli.ts sync # oktanaut';
    execSyncCalls = [];

    installCron();

    // Should NOT install a new crontab when entries already exist
    const installCalls = execSyncCalls.filter(c => c.startsWith('crontab "') || c.includes('crontab "/'));
    expect(installCalls.length).toBe(0);
  });

  test('handles crontab install failure gracefully', () => {
    execSyncResults['crontab -l'] = new Error('no crontab');
    // Make the pipe command fail
    delete execSyncResults['echo'];

    installCron(); // should not throw
  });

  test('skips when bun path not found', () => {
    execSyncResults['which bun'] = new Error('not found');
    execSyncCalls = [];

    installCron();

    expect(execSyncCalls.some(c => c.includes('crontab'))).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// installScheduledSync
// ---------------------------------------------------------------------------
describe('setup installScheduledSync', () => {
  beforeEach(resetExecSync);

  test('dispatches to installLaunchd on darwin', () => {
    // We're on darwin, so this should call installLaunchd
    execSyncResults['launchctl load'] = '';
    execSyncCalls = [];

    installScheduledSync();

    // On macOS, should use launchd
    expect(execSyncCalls.some(c => c.includes('which bun'))).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// createDirectories
// ---------------------------------------------------------------------------
describe('setup createDirectories', () => {
  test('creates and returns samples directory path', () => {
    const result = createDirectories();
    expect(result).toBe(join(TEST_STATE_DIR, 'samples'));
    expect(existsSync(result)).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// setOktanautDir
// ---------------------------------------------------------------------------
describe('setup setOktanautDir', () => {
  const shellDir = join(TEST_DIR, 'shell-profile');
  let origShell: string | undefined;
  let origOktanautDir: string | undefined;

  beforeEach(() => {
    mkdirSync(shellDir, { recursive: true });
    origShell = process.env.SHELL;
    origOktanautDir = process.env.OKTANAUT_DIR;
  });

  afterEach(() => {
    if (origShell !== undefined) process.env.SHELL = origShell;
    else delete process.env.SHELL;
    if (origOktanautDir !== undefined) process.env.OKTANAUT_DIR = origOktanautDir;
    else delete process.env.OKTANAUT_DIR;
    try { rmSync(TEST_DIR, { recursive: true, force: true }); } catch {}
  });

  test('creates .zshrc with OKTANAUT_DIR for zsh shell', () => {
    process.env.SHELL = '/bin/zsh';
    setOktanautDir(shellDir);

    const profile = join(shellDir, '.zshrc');
    expect(existsSync(profile)).toBe(true);

    const content = readFileSync(profile, 'utf-8');
    expect(content).toContain('OKTANAUT_DIR');
    expect(content).toContain("export OKTANAUT_DIR=");
    expect(content).toEndWith('\n');
  });

  test('creates .bashrc with OKTANAUT_DIR for bash shell', () => {
    process.env.SHELL = '/bin/bash';
    setOktanautDir(shellDir);

    const profile = join(shellDir, '.bashrc');
    expect(existsSync(profile)).toBe(true);

    const content = readFileSync(profile, 'utf-8');
    expect(content).toContain("export OKTANAUT_DIR=");
  });

  test('creates fish config with set -gx for fish shell', () => {
    process.env.SHELL = '/usr/bin/fish';
    setOktanautDir(shellDir);

    const profile = join(shellDir, '.config', 'fish', 'config.fish');
    expect(existsSync(profile)).toBe(true);

    const content = readFileSync(profile, 'utf-8');
    expect(content).toContain('set -gx OKTANAUT_DIR');
    expect(content).not.toContain('export');
  });

  test('warns and returns gracefully for unsupported shells', () => {
    process.env.SHELL = '/bin/tcsh';
    // Should not throw
    setOktanautDir(shellDir);

    // Should not have created any profile file
    expect(existsSync(join(shellDir, '.zshrc'))).toBe(false);
    expect(existsSync(join(shellDir, '.bashrc'))).toBe(false);

    // Should still set process.env for current session
    expect(process.env.OKTANAUT_DIR).toBeDefined();
  });

  test('is idempotent — running twice produces identical output', () => {
    process.env.SHELL = '/bin/zsh';

    setOktanautDir(shellDir);
    const profile = join(shellDir, '.zshrc');
    const first = readFileSync(profile, 'utf-8');

    setOktanautDir(shellDir);
    const second = readFileSync(profile, 'utf-8');

    expect(first).toBe(second);
  });

  test('updates existing OKTANAUT_DIR entry instead of duplicating', () => {
    process.env.SHELL = '/bin/zsh';
    const profile = join(shellDir, '.zshrc');

    // Pre-populate with an old entry
    writeFileSync(profile, "# existing config\nexport OKTANAUT_DIR='/old/path'\n# more config\n");

    setOktanautDir(shellDir);

    const content = readFileSync(profile, 'utf-8');
    // Should have exactly one OKTANAUT_DIR export
    const matches = content.match(/export OKTANAUT_DIR=/g);
    expect(matches?.length).toBe(1);
    // Should NOT contain the old path
    expect(content).not.toContain('/old/path');
    // Should preserve surrounding content
    expect(content).toContain('# existing config');
    expect(content).toContain('# more config');
  });

  test('preserves trailing newline on existing profiles', () => {
    process.env.SHELL = '/bin/zsh';
    const profile = join(shellDir, '.zshrc');

    // Profile without trailing newline
    writeFileSync(profile, '# no trailing newline');

    setOktanautDir(shellDir);

    const content = readFileSync(profile, 'utf-8');
    expect(content).toEndWith('\n');
  });

  test('uses single-quote escaping to prevent shell injection', () => {
    process.env.SHELL = '/bin/zsh';
    setOktanautDir(shellDir);

    const profile = join(shellDir, '.zshrc');
    const content = readFileSync(profile, 'utf-8');

    // Should use single quotes around the path value
    const exportLine = content.split('\n').find(l => l.startsWith('export OKTANAUT_DIR='));
    expect(exportLine).toBeDefined();
    expect(exportLine).toMatch(/^export OKTANAUT_DIR='[^']*'$/);
  });

  test('sets process.env.OKTANAUT_DIR for current session', () => {
    process.env.SHELL = '/bin/zsh';
    delete process.env.OKTANAUT_DIR;

    setOktanautDir(shellDir);

    expect(process.env.OKTANAUT_DIR).toBeDefined();
    expect(process.env.OKTANAUT_DIR!.length).toBeGreaterThan(0);
  });

  test('appends to existing profile without destroying content', () => {
    process.env.SHELL = '/bin/bash';
    const profile = join(shellDir, '.bashrc');

    const existingContent = '# My bash config\nexport PATH="/usr/local/bin:$PATH"\nalias ll="ls -la"\n';
    writeFileSync(profile, existingContent);

    setOktanautDir(shellDir);

    const content = readFileSync(profile, 'utf-8');
    // All original content must still be present
    expect(content).toContain('# My bash config');
    expect(content).toContain('export PATH="/usr/local/bin:$PATH"');
    expect(content).toContain('alias ll="ls -la"');
    // New content must also be present
    expect(content).toContain('OKTANAUT_DIR');
  });
});

// ---------------------------------------------------------------------------
// installDailyPullHook
// ---------------------------------------------------------------------------
describe('setup installDailyPullHook', () => {
  // installDailyPullHook writes to the real project's .claude/settings.local.json
  // (via projectRoot() = import.meta.dir parent). We save/restore the file around the test.
  const projectSettingsPath = join(__dirname, '..', '.claude', 'settings.local.json');
  let savedSettings: string | null = null;

  beforeEach(() => {
    resetExecSync();
    try {
      savedSettings = readFileSync(projectSettingsPath, 'utf-8');
    } catch {
      savedSettings = null;
    }
  });

  afterEach(() => {
    // Restore original settings
    if (savedSettings !== null) {
      writeFileSync(projectSettingsPath, savedSettings);
    }
  });

  test('writes hook with HOOK_TIMEOUT_SECONDS constant (not hardcoded)', () => {
    installDailyPullHook();

    const settings = JSON.parse(readFileSync(projectSettingsPath, 'utf-8'));
    const hooks = settings.hooks?.SessionStart;
    expect(hooks).toBeDefined();
    expect(hooks.length).toBeGreaterThan(0);

    // Find the hook with our status message
    const ourHook = hooks.find((h: any) =>
      h.hooks?.some((inner: any) => inner.statusMessage?.includes('Oktanaut'))
    );
    expect(ourHook).toBeDefined();

    const innerHook = ourHook.hooks[0];
    expect(innerHook.timeout).toBe(30);
    expect(typeof innerHook.timeout).toBe('number');
  });

  test('hook command uses $CLAUDE_PROJECT_DIR, not hardcoded path', () => {
    installDailyPullHook();

    const settings = JSON.parse(readFileSync(projectSettingsPath, 'utf-8'));
    const hooks = settings.hooks?.SessionStart as Array<any>;
    const innerHook = hooks.find((h: any) =>
      h.hooks?.some((inner: any) => inner.statusMessage?.includes('Oktanaut'))
    )?.hooks[0];

    expect(innerHook).toBeDefined();
    expect(innerHook.command).toContain('CLAUDE_PROJECT_DIR');
    expect(innerHook.command).not.toMatch(/\/Users\/[^/]+\/Desktop\//);
  });

  test('hook command outputs systemMessage, not hookSpecificOutput', () => {
    installDailyPullHook();

    const settings = JSON.parse(readFileSync(projectSettingsPath, 'utf-8'));
    const hooks = settings.hooks?.SessionStart as Array<any>;
    const innerHook = hooks.find((h: any) =>
      h.hooks?.some((inner: any) => inner.statusMessage?.includes('Oktanaut'))
    )?.hooks[0];

    expect(innerHook.command).toContain('systemMessage');
    expect(innerHook.command).not.toContain('hookSpecificOutput');
  });

  test('is idempotent — re-running does not duplicate entries', () => {
    installDailyPullHook();
    installDailyPullHook();

    const settings = JSON.parse(readFileSync(projectSettingsPath, 'utf-8'));
    const hooks = settings.hooks?.SessionStart as Array<any>;
    const oktanautHooks = hooks.filter((h: any) =>
      h.hooks?.some((inner: any) => inner.statusMessage?.includes('Oktanaut'))
    );
    expect(oktanautHooks.length).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// installQualityGateHooks
// ---------------------------------------------------------------------------
describe('setup installQualityGateHooks', () => {
  const projectSettingsPath = join(__dirname, '..', '.claude', 'settings.local.json');
  let savedSettings: string | null = null;

  beforeEach(() => {
    resetExecSync();
    try { savedSettings = readFileSync(projectSettingsPath, 'utf-8'); } catch { savedSettings = null; }
  });

  afterEach(() => {
    if (savedSettings !== null) writeFileSync(projectSettingsPath, savedSettings);
  });

  test('adds PreToolUse entries for git merge and git push', () => {
    installQualityGateHooks();

    const settings = JSON.parse(readFileSync(projectSettingsPath, 'utf-8'));
    const preToolUse = settings.hooks?.PreToolUse as Array<any>;
    expect(preToolUse).toBeDefined();

    const mergeEntry = preToolUse.find((e: any) => e.matcher?.includes('git merge'));
    const pushEntry = preToolUse.find((e: any) => e.matcher?.includes('git push'));
    expect(mergeEntry).toBeDefined();
    expect(pushEntry).toBeDefined();
  });

  test('hook commands use $CLAUDE_PROJECT_DIR, not hardcoded path', () => {
    installQualityGateHooks();

    const settings = JSON.parse(readFileSync(projectSettingsPath, 'utf-8'));
    const preToolUse = settings.hooks?.PreToolUse as Array<any>;
    for (const entry of preToolUse) {
      for (const h of entry.hooks ?? []) {
        expect(h.command).not.toMatch(/\/Users\/[^/]+\/Desktop\//);
        expect(h.command).toContain('CLAUDE_PROJECT_DIR');
      }
    }
  });

  test('is idempotent — re-running does not duplicate merge/push entries', () => {
    installQualityGateHooks();
    installQualityGateHooks();

    const settings = JSON.parse(readFileSync(projectSettingsPath, 'utf-8'));
    const preToolUse = settings.hooks?.PreToolUse as Array<any>;
    const mergeEntries = preToolUse.filter((e: any) => e.matcher?.includes('git merge'));
    const pushEntries = preToolUse.filter((e: any) => e.matcher?.includes('git push'));
    expect(mergeEntries.length).toBe(1);
    expect(pushEntries.length).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// installOktaContextInjectHook
// ---------------------------------------------------------------------------
describe('setup installOktaContextInjectHook', () => {
  const projectSettingsPath = join(__dirname, '..', '.claude', 'settings.local.json');
  let savedSettings: string | null = null;

  beforeEach(() => {
    resetExecSync();
    try { savedSettings = readFileSync(projectSettingsPath, 'utf-8'); } catch { savedSettings = null; }
  });

  afterEach(() => {
    if (savedSettings !== null) writeFileSync(projectSettingsPath, savedSettings);
  });

  test('adds a UserPromptSubmit hook pointing to okta-context-inject.sh', () => {
    installOktaContextInjectHook();

    const settings = JSON.parse(readFileSync(projectSettingsPath, 'utf-8'));
    const hooks = settings.hooks?.UserPromptSubmit as Array<any>;
    expect(hooks).toBeDefined();
    expect(hooks.length).toBeGreaterThan(0);
    const inner = hooks[0].hooks[0];
    expect(inner.command).toContain('okta-context-inject.sh');
    expect(inner.command).toContain('CLAUDE_PROJECT_DIR');
  });

  test('is idempotent — re-running does not duplicate entries', () => {
    installOktaContextInjectHook();
    installOktaContextInjectHook();

    const settings = JSON.parse(readFileSync(projectSettingsPath, 'utf-8'));
    const hooks = settings.hooks?.UserPromptSubmit as Array<any>;
    expect(hooks.length).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// installStopAnswerContractHook
// ---------------------------------------------------------------------------
describe('setup installStopAnswerContractHook', () => {
  const projectSettingsPath = join(__dirname, '..', '.claude', 'settings.local.json');
  let savedSettings: string | null = null;

  beforeEach(() => {
    resetExecSync();
    try { savedSettings = readFileSync(projectSettingsPath, 'utf-8'); } catch { savedSettings = null; }
  });

  afterEach(() => {
    if (savedSettings !== null) writeFileSync(projectSettingsPath, savedSettings);
  });

  test('adds a Stop hook with type command', () => {
    installStopAnswerContractHook();

    const settings = JSON.parse(readFileSync(projectSettingsPath, 'utf-8'));
    const hooks = settings.hooks?.Stop as Array<any>;
    expect(hooks).toBeDefined();
    expect(hooks.length).toBeGreaterThan(0);
    const inner = hooks[0].hooks[0];
    expect(inner.type).toBe('command');
    expect(inner.command).toContain('okta-stop-guard.sh');
    expect(inner.timeout).toBe(30);
  });

  test('is idempotent — re-running does not duplicate entries', () => {
    installStopAnswerContractHook();
    installStopAnswerContractHook();

    const settings = JSON.parse(readFileSync(projectSettingsPath, 'utf-8'));
    const hooks = settings.hooks?.Stop as Array<any>;
    expect(hooks.length).toBe(1);
  });

  test('replaces legacy prompt-based Stop hooks', () => {
    writeFileSync(projectSettingsPath, JSON.stringify({
      hooks: {
        Stop: [{
          hooks: [{
            type: 'prompt',
            prompt: 'If this session included any Okta questions, verify: (1) every factual Okta claim cites an oktanaut tool result. Respond with ONLY a raw JSON object.',
            timeout: 30,
          }],
        }],
      },
    }, null, 2));

    installStopAnswerContractHook();

    const settings = JSON.parse(readFileSync(projectSettingsPath, 'utf-8'));
    const hooks = settings.hooks?.Stop as Array<any>;
    expect(hooks.length).toBe(1);
    const inner = hooks[0].hooks[0];
    expect(inner.command).toContain('okta-stop-guard.sh');
  });
});

describe('setup installStopEnforcerHook compatibility alias', () => {
  const projectSettingsPath = join(__dirname, '..', '.claude', 'settings.local.json');
  let savedSettings: string | null = null;

  beforeEach(() => {
    resetExecSync();
    try { savedSettings = readFileSync(projectSettingsPath, 'utf-8'); } catch { savedSettings = null; }
  });

  afterEach(() => {
    if (savedSettings !== null) writeFileSync(projectSettingsPath, savedSettings);
  });

  test('still installs the answer contract hook for backward compatibility', () => {
    installStopEnforcerHook();

    const settings = JSON.parse(readFileSync(projectSettingsPath, 'utf-8'));
    const hooks = settings.hooks?.Stop as Array<any>;
    expect(hooks).toBeDefined();
    expect(hooks[0].hooks[0].command).toContain('okta-stop-guard.sh');
  });
});

// ---------------------------------------------------------------------------
// installPreCompactHook
// ---------------------------------------------------------------------------
describe('setup installPreCompactHook', () => {
  const projectSettingsPath = join(__dirname, '..', '.claude', 'settings.local.json');
  let savedSettings: string | null = null;

  beforeEach(() => {
    resetExecSync();
    try { savedSettings = readFileSync(projectSettingsPath, 'utf-8'); } catch { savedSettings = null; }
  });

  afterEach(() => {
    if (savedSettings !== null) writeFileSync(projectSettingsPath, savedSettings);
  });

  test('adds a PreCompact hook pointing to okta-precompact.sh', () => {
    installPreCompactHook();

    const settings = JSON.parse(readFileSync(projectSettingsPath, 'utf-8'));
    const hooks = settings.hooks?.PreCompact as Array<any>;
    expect(hooks).toBeDefined();
    expect(hooks.length).toBeGreaterThan(0);
    const inner = hooks[0].hooks[0];
    expect(inner.command).toContain('okta-precompact.sh');
    expect(inner.command).toContain('CLAUDE_PROJECT_DIR');
  });

  test('is idempotent — re-running does not duplicate entries', () => {
    installPreCompactHook();
    installPreCompactHook();

    const settings = JSON.parse(readFileSync(projectSettingsPath, 'utf-8'));
    const hooks = settings.hooks?.PreCompact as Array<any>;
    expect(hooks.length).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// runSetup export
// ---------------------------------------------------------------------------
describe('setup runSetup', () => {
  test('is an exported async function', () => {
    expect(typeof runSetup).toBe('function');
  });
});
