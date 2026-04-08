import {
  readFileSync,
  writeFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  unlinkSync,
  rmdirSync,
  lstatSync,
} from "fs";
import { join, dirname } from "path";
import { platform } from "os";
import { execSync, execFileSync } from "child_process";
import chalk from "chalk";
import { DB } from "./db";
import { log } from "./log";
import { banner } from "./ui";
import { writeGlobalClaudeMd } from "./skills-loader";
import {
  type OktanautClientProfile,
  type OktanautOutputMode,
  SKILL_DELIVERY_VERSION,
  GLOBAL_CLAUDE_MD_PATH,
  CLAUDE_MD_MARKER_PREFIX,
  GIT_PULL_STALENESS_SECONDS,
  HOOK_TIMEOUT_SECONDS,
  errorMessage,
} from "./config";
import {
  OKTA_ANSWER_CONTRACT_TITLE,
  OKTA_ANSWER_CONTRACT_URI,
} from "./okta-answer-contract";
import { getSeededRepoNames } from "./seeds/repo-tiers";
import {
  getClaudeHomePath,
  getLaunchAgentsPath,
  getOktanautConfigPath,
  getOktanautHomeDir,
  getOktanautStatePath,
  getUserHomeDir,
  resolveHomePath,
} from "./paths";

// ============================================================================
// Constants
// ============================================================================

const OKTA_REPO_NAMES = getSeededRepoNames();

const CLONE_CONCURRENCY = 8;
const SETUP_HOST_PROFILES = ['claude', 'codex', 'generic', 'all'] as const;
const OKTA_STOP_HOOK_DEDUP_KEYS = [
  'okta-stop-guard.sh',
  'If this session included any Okta questions',
  'every factual Okta claim cites an oktanaut tool result',
  'Respond with ONLY a raw JSON object',
  'enforcer mandate',
  OKTA_ANSWER_CONTRACT_URI,
  'okta answer contract',
];

export type SetupHostProfile = typeof SETUP_HOST_PROFILES[number];

function parseSetupHostProfile(value: string | undefined): SetupHostProfile {
  const normalized = (value ?? 'claude').toLowerCase();
  if (!SETUP_HOST_PROFILES.includes(normalized as SetupHostProfile)) {
    throw new Error(
      `Invalid setup host "${value}". Must be one of: ${SETUP_HOST_PROFILES.join(', ')}`,
    );
  }
  return normalized as SetupHostProfile;
}

function getSetupHostProfileFromArgs(): SetupHostProfile {
  const explicitArg = process.argv.find((arg) => arg.startsWith('--host='))?.split('=')[1];
  const hostIndex = process.argv.findIndex((arg) => arg === '--host');
  const nextArg = hostIndex >= 0 ? process.argv[hostIndex + 1] : undefined;
  return parseSetupHostProfile(explicitArg ?? nextArg);
}

function installsClaudeIntegration(hostProfile: SetupHostProfile): boolean {
  return hostProfile === 'claude' || hostProfile === 'all';
}

function resolveConfigClientProfile(hostProfile: SetupHostProfile): OktanautClientProfile {
  if (hostProfile === 'codex') return 'codex';
  if (hostProfile === 'generic' || hostProfile === 'all') return 'generic';
  return 'claude';
}

function resolveConfigOutputMode(hostProfile: SetupHostProfile): OktanautOutputMode {
  return hostProfile === 'claude' ? 'pretty' : 'json';
}

function installsCodexIntegration(hostProfile: SetupHostProfile): boolean {
  return hostProfile === 'codex' || hostProfile === 'all';
}

function installsGenericIntegration(hostProfile: SetupHostProfile): boolean {
  return hostProfile === 'generic' || hostProfile === 'all';
}

function buildHostUsageText(hostProfile: SetupHostProfile): string {
  if (hostProfile === 'claude') {
    return 'Open Claude Code in this directory';
  }
  if (hostProfile === 'codex') {
    return 'Connect Codex to: bun src/server-codex.ts';
  }
  if (hostProfile === 'generic') {
    return 'Connect your MCP client to: bun src/server-generic.ts';
  }
  return 'Claude uses .mcp.json; Codex can use bun src/server-codex.ts; generic clients can use bun src/server-generic.ts';
}

function buildHostModeSummary(hostProfile: SetupHostProfile): string {
  if (hostProfile === 'claude') {
    return 'Behavioral skills are delivered via ~/.claude/CLAUDE.md (auto-injected)';
  }
  if (hostProfile === 'codex') {
    return 'Codex profile uses structured JSON tool output by default.';
  }
  if (hostProfile === 'generic') {
    return 'Host-neutral MCP mode uses structured JSON tool output by default.';
  }
  return 'Claude keeps its answer-layer resources; Codex and generic clients use JSON-first tool output.';
}

function buildHostResourceSummary(hostProfile: SetupHostProfile): string {
  if (hostProfile === 'claude') {
    return 'and oktanaut://skill/* MCP resources (detailed content on demand).';
  }
  if (hostProfile === 'all') {
    return 'Claude-specific answer-layer resources stay behind the Claude wrapper profile.';
  }
  return 'Claude-specific answer-layer resources remain available through the Claude wrapper profile.';
}

/**
 * Shell-safe single-quote wrapping for POSIX shells.
 * Wraps `value` in single quotes; escapes any embedded single quotes
 * by ending the single-quoted string, inserting a double-quoted single
 * quote, then restarting the single-quoted string: 'it'"'"'s' → it's.
 * Use this whenever a path or value must appear inside a shell string.
 */
function shellQuote(value: string): string {
  return "'" + value.replace(/'/g, "'\"'\"'") + "'";
}

/** Validate that a repo name only contains safe GitHub repo name characters. */
function isSafeRepoName(name: string): boolean {
  return /^[a-zA-Z0-9._-]+$/.test(name);
}

/**
 * Throw if any path component in the chain is a symlink.
 * Prevents setup from being turned into an arbitrary file-clobber via a
 * repo-supplied symlink (e.g. .claude -> /etc). Only checks the final path
 * component; call once for the directory and once for the file when both matter.
 */
function assertNotSymlink(path: string): void {
  try {
    const stat = lstatSync(path);
    if (stat.isSymbolicLink()) {
      throw new Error(`Refusing to write/delete — symlink detected at: ${path}`);
    }
  } catch (err: unknown) {
    // ENOENT = path doesn't exist yet — safe to create
    if (err instanceof Error && 'code' in err && (err as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw err;
  }
}

// ============================================================================
// Helpers
// ============================================================================

async function readLine(): Promise<string> {
  return new Promise((resolve) => {
    let data = "";
    process.stdin.setEncoding("utf-8");
    process.stdin.once("data", (chunk) => {
      data += chunk;
      resolve(data.trim());
      process.stdin.pause();
    });
    process.stdin.resume();
  });
}

async function confirm(prompt: string): Promise<boolean> {
  process.stdout.write(prompt + " [y/N]: ");
  const answer = await readLine();
  return answer.toLowerCase() === "y";
}

export function commandExists(cmd: string): boolean {
  try {
    execFileSync("which", [cmd], { stdio: "pipe" });
    return true;
  } catch {
    return false;
  }
}

/** Resolve the project root (parent of src/) */
function projectRoot(): string {
  return dirname(import.meta.dir);
}

// ============================================================================
// Setup steps
// ============================================================================

export function checkPrerequisites(hostProfile: SetupHostProfile = 'claude'): void {
  log.info("Checking prerequisites...");
  let missing = false;

  // Bun
  if (commandExists("bun")) {
    const version = execSync("bun --version", { encoding: "utf-8" }).trim();
    log.success(`Bun ${version}`);
  } else {
    log.error("Bun not found", "install: https://bun.sh");
    missing = true;
  }

  // Git
  if (commandExists("git")) {
    const version = execSync("git --version", { encoding: "utf-8" })
      .trim()
      .replace("git version ", "");
    log.success(`Git ${version}`);
  } else {
    log.error("Git not found", "install: https://git-scm.com");
    missing = true;
  }

  if (installsClaudeIntegration(hostProfile)) {
    if (commandExists("claude")) {
      log.success("Claude Code CLI");
    } else {
      log.error(
        "Claude Code CLI not found",
        "install: https://docs.anthropic.com/en/docs/claude-code",
      );
      missing = true;
    }
  }

  // LLM access — check for direct key OR LiteLLM proxy
  if (process.env.ANTHROPIC_API_KEY) {
    log.success("ANTHROPIC_API_KEY set in environment");
  } else if (
    process.env.ANTHROPIC_AUTH_TOKEN &&
    process.env.ANTHROPIC_BASE_URL
  ) {
    log.success(
      "LiteLLM proxy configured",
      process.env.ANTHROPIC_BASE_URL,
    );
  } else if (process.env.ANTHROPIC_AUTH_TOKEN) {
    log.success("ANTHROPIC_AUTH_TOKEN set in environment");
  } else {
    log.warn("No API key or LiteLLM proxy detected — setup will show how to configure it");
  }

  if (missing) {
    log.error("Fix the issues above and re-run", "bun run setup");
    process.exit(1);
  }
}

export function createDirectories(): string {
  const samplesDir = getOktanautStatePath("samples");
  mkdirSync(samplesDir, { recursive: true });
  log.success(`Created ${samplesDir}`);
  return samplesDir;
}

export async function cloneAllRepos(samplesDir: string): Promise<void> {
  const existing = existsSync(samplesDir)
    ? new Set(readdirSync(samplesDir).filter((d) => !d.startsWith(".")))
    : new Set<string>();

  const toClone = OKTA_REPO_NAMES.filter((r) => !existing.has(r));

  if (toClone.length === 0) {
    log.success(`All ${OKTA_REPO_NAMES.length} repos already cloned`);
    return;
  }

  log.info(
    `Cloning ${toClone.length} repos`,
    `${existing.size} already present`,
  );

  let completed = 0;
  let failed: { name: string; error: string }[] = [];

  // Process in batches of CLONE_CONCURRENCY
  for (let i = 0; i < toClone.length; i += CLONE_CONCURRENCY) {
    const batch = toClone.slice(i, i + CLONE_CONCURRENCY);
    await Promise.allSettled(
      batch.map(async (repo) => {
        const dest = join(samplesDir, repo);
        try {
          if (!isSafeRepoName(repo)) {
            throw new Error(`Unsafe repo name rejected: ${repo}`);
          }
          // execFileSync avoids shell interpretation — dest is passed as an argument,
          // not interpolated into a shell string, preventing command injection via path.
          execFileSync(
            'git',
            ['clone', '--depth', '1', `https://github.com/okta/${repo}.git`, dest],
            { stdio: "pipe", timeout: 120_000 },
          );
          completed++;
          process.stderr.write(
            `  ${chalk.dim(`[${completed + failed.length}/${toClone.length}]`)} ${chalk.green("✔")} ${repo}\n`,
          );
        } catch (err: unknown) {
          const message = errorMessage(err);
          failed.push({
            name: repo,
            error: message?.split("\n")[0] || "unknown",
          });
          process.stderr.write(
            `  ${chalk.dim(`[${completed + failed.length}/${toClone.length}]`)} ${chalk.red("✖")} ${repo}\n`,
          );
        }
      }),
    );
  }

  log.success(`${completed}/${toClone.length} repos cloned`);
  if (failed.length > 0) {
    log.warn(
      `${failed.length} repos failed to clone`,
      failed.map((f) => f.name).join(", "),
    );
  }
}

/**
 * Verify LLM credentials are available or print the supported setup paths.
 * Skips guidance if a direct key or LiteLLM proxy is already configured.
 */
export async function collectApiKey(): Promise<void> {
  // Direct API key — nothing to do
  if (process.env.ANTHROPIC_API_KEY) {
    log.success("ANTHROPIC_API_KEY found in environment");
    return;
  }

  // LiteLLM proxy — AUTH_TOKEN + BASE_URL means proxy handles auth
  if (process.env.ANTHROPIC_AUTH_TOKEN && process.env.ANTHROPIC_BASE_URL) {
    log.success(
      "LiteLLM proxy detected",
      `${process.env.ANTHROPIC_BASE_URL} — using ANTHROPIC_AUTH_TOKEN`,
    );
    // Persist to config so terminal sessions (outside Claude Code) work too
    persistProxyCredentials(
      process.env.ANTHROPIC_AUTH_TOKEN,
      process.env.ANTHROPIC_BASE_URL,
    );
    return;
  }

  // AUTH_TOKEN without BASE_URL (Claude Code proxy mode)
  if (process.env.ANTHROPIC_AUTH_TOKEN) {
    log.success("ANTHROPIC_AUTH_TOKEN found in environment");
    return;
  }

  // No key or proxy — guide user
  log.warn("No Anthropic API key or LiteLLM proxy detected");
  console.error(
    `\n  Required for sync/indexing (readme extraction, summarization).\n`,
  );
  console.error(`  ${chalk.bold("Option 1:")} Direct API key`);
  console.error(`    ${chalk.dim("export ANTHROPIC_API_KEY='sk-ant-...'")} `);
  console.error(`  ${chalk.bold("Option 2:")} LiteLLM proxy (in ~/.claude/settings.json)`);
  console.error(
    `    ${chalk.dim('"env": { "ANTHROPIC_BASE_URL": "https://...", "ANTHROPIC_AUTH_TOKEN": "sk-..." }')}`,
  );
  console.error(
    `\n  ${chalk.yellow("⚠")}  API key is NOT stored in config files ${chalk.dim("(security best practice)")}\n`,
  );
}

/**
 * Persist LiteLLM proxy credentials into the existing config file so
 * `oktanaut crawl` works from a regular terminal (outside Claude Code).
 * Uses the existing anthropicApiKey + llmBaseUrl fields — no schema change.
 */
function persistProxyCredentials(authToken: string, baseUrl: string): void {
  const configPath = getOktanautConfigPath();
  try {
    const raw = existsSync(configPath) ? readFileSync(configPath, 'utf-8') : '{}';
    const config = JSON.parse(raw) as Record<string, unknown>;

    // Only write if not already present — avoid overwriting user edits
    if (config.anthropicApiKey && config.llmBaseUrl) return;

    config.anthropicApiKey = authToken;
    config.llmBaseUrl = baseUrl;
    writeFileSync(configPath, JSON.stringify(config, null, 2));
    log.success('Proxy credentials saved to config', configPath);
  } catch (err: unknown) {
    log.warn('Could not persist proxy credentials', errorMessage(err));
  }
}

export function writeConfig(
  samplesDir: string,
  opts?: {
    analyticsEnabled?: boolean;
    clientProfile?: OktanautClientProfile;
    outputMode?: OktanautOutputMode;
  },
): string {
  const oktanautDir = getOktanautHomeDir();
  const dbPath = getOktanautStatePath("oktanaut.db");
  const logPath = getOktanautStatePath("oktanaut.log");
  const configPath = getOktanautConfigPath();
  mkdirSync(oktanautDir, { recursive: true });

  const config: Record<string, unknown> = {
    samplesDir,
    dbPath,
    logPath,
    openApiSpecs: [
      "https://raw.githubusercontent.com/okta/okta-management-openapi-spec/master/dist/current/management-minimal.yaml",
    ],
    allowedFetchDomains: ["*.okta.com", "github.com/okta/*"],
    clientProfile: opts?.clientProfile ?? 'claude',
    outputMode: opts?.outputMode ?? 'pretty',
    analyticsEnabled: opts?.analyticsEnabled ?? true,
  };

  // Persist LiteLLM proxy credentials if detected in env — allows terminal use
  if (process.env.ANTHROPIC_AUTH_TOKEN && process.env.ANTHROPIC_BASE_URL) {
    config.anthropicApiKey = process.env.ANTHROPIC_AUTH_TOKEN;
    config.llmBaseUrl = process.env.ANTHROPIC_BASE_URL;
  } else if (process.env.ANTHROPIC_API_KEY) {
    config.anthropicApiKey = process.env.ANTHROPIC_API_KEY;
  }

  writeFileSync(configPath, JSON.stringify(config, null, 2));
  log.success(`Config written to ${configPath}`);
  return dbPath;
}

export function linkCli(): void {
  log.info("Linking CLI globally...");
  try {
    execSync("bun link", { cwd: projectRoot(), stdio: "pipe" });
    log.success("oktanaut command available globally");
  } catch {
    log.warn("Could not link CLI globally — run manually:");
    console.error(`    cd ${projectRoot()} && bun link`);
  }
}

export function registerMcpServer(hostProfile: SetupHostProfile = 'claude'): void {
  log.info("Registering MCP server...");

  // Project-scope registration is handled by .mcp.json at the project root.
  // Host integrations should point at the appropriate server entrypoint wrapper.
  //
  // IMPORTANT: Do NOT add a user-scope entry alongside .mcp.json.
  // Having oktanaut at both project (.mcp.json) and user scope causes Claude Code to
  // fail ReadMcpResourceTool with "Server not connected" on the first parallel batch
  // (scope priority conflict). Project scope only is the correct configuration.

  if (installsClaudeIntegration(hostProfile)) {
    // Migrate: remove any user-scope entry left by older versions of setup (<0.8.0).
    try {
      execFileSync("claude", ["mcp", "remove", "oktanaut", "-s", "user"], { stdio: "pipe" });
      log.info("Removed legacy user-scope registration (migrated to project scope)");
    } catch {
      // No user-scope entry — nothing to migrate
    }
  }

  const detail = installsClaudeIntegration(hostProfile)
    ? "project scope — open Claude Code in this directory"
    : "project scope — use the host-specific wrapper entrypoint for your MCP client";
  log.success("MCP server active via .mcp.json", detail);
}

/**
 * Install global CLAUDE.md for guaranteed skill injection.
 *
 * Writes ~/.claude/CLAUDE.md with the enforcer discipline, routing table,
 * and MCP resource index. Claude Code auto-loads this file in every session.
 * Versioned — only rewrites when SKILL_DELIVERY_VERSION changes.
 */
export function installGlobalClaudeMd(): void {
  const ok = writeGlobalClaudeMd(
    GLOBAL_CLAUDE_MD_PATH,
    SKILL_DELIVERY_VERSION,
    CLAUDE_MD_MARKER_PREFIX,
  );
  if (ok) {
    log.success(
      "Global CLAUDE.md installed",
      `skill delivery v${SKILL_DELIVERY_VERSION}`,
    );
  } else {
    log.warn("Failed to install global CLAUDE.md — skill injection may not work");
  }
}

/**
 * Codex does not need Claude-specific hooks or CLAUDE.md injection.
 * The supported integration surface is the host-neutral MCP server wrapper.
 */
export function installCodexIntegration(): void {
  log.success(
    "Codex integration ready",
    "launch the MCP server with: bun src/server-codex.ts",
  );
}

/**
 * Generic MCP clients should use the host-neutral JSON-first wrapper.
 */
export function installGenericIntegration(): void {
  log.success(
    "Generic MCP integration ready",
    "launch the MCP server with: bun src/server-generic.ts",
  );
}

/**
 * Install a SessionStart hook in .claude/settings.local.json that runs
 * `git pull --ff-only` once per day to keep the Oktanaut codebase current.
 *
 * Checks .git/FETCH_HEAD mtime — if >24h old (or missing), pulls.
 * Uses --ff-only so it never creates merge commits; fails cleanly on conflicts.
 */
export function installDailyPullHook(): void {
  log.info("Installing daily git pull hook...");

  // Uses $CLAUDE_PROJECT_DIR (set by Claude Code for all hooks) so the command
  // stays portable — no hardcoded paths committed to git.
  // Falls back to $(pwd) if the env var is absent (e.g. during manual testing).
  const hookCommand = [
    'REPO="${CLAUDE_PROJECT_DIR:-$(pwd)}"',
    'FETCH_HEAD="$REPO/.git/FETCH_HEAD"',
    `if [ ! -f "$FETCH_HEAD" ] || [ $(( $(date +%s) - $(stat -f %m "$FETCH_HEAD") )) -gt ${GIT_PULL_STALENESS_SECONDS} ]`,
    'then RESULT=$(git -C "$REPO" pull --ff-only 2>&1)',
    'echo "{\\"systemMessage\\": \\"Oktanaut daily pull: $RESULT\\"}"',
    'else echo \'{"suppressOutput":true}\'',
    'fi',
  ].join('; ');

  upsertHookEntry(
    join(projectRoot(), '.claude', 'settings.local.json'),
    'SessionStart',
    {
      hooks: [{
        type: 'command',
        command: hookCommand,
        timeout: HOOK_TIMEOUT_SECONDS,
        statusMessage: 'Checking Oktanaut freshness...',
      }],
    },
    'FETCH_HEAD',  // unique to the daily pull hook command
  );

  log.success("SessionStart hook installed in .claude/settings.local.json");
  log.info("Pulls once per day when .git/FETCH_HEAD is >24h old");
}

// ============================================================================
// Hook helpers
// ============================================================================

/**
 * Upsert a single hook entry into settings.local.json.
 *
 * Idempotent: removes any existing entries whose hook command/prompt contains
 * `dedupKey` before inserting the new entry. Safe to call on every setup run.
 *
 * @param settingsPath  Absolute path to .claude/settings.local.json
 * @param eventName     Hook event (SessionStart, PreToolUse, Stop, etc.)
 * @param entrySpec     The hook entry object (matcher optional, hooks array required)
 * @param dedupKey      Substring that uniquely identifies this hook in existing entries
 */
function upsertHookEntry(
  settingsPath: string,
  eventName: string,
  entrySpec: Record<string, unknown>,
  dedupKey: string | string[],
): void {
  const dedupKeys = Array.isArray(dedupKey) ? dedupKey : [dedupKey];
  let settings: Record<string, unknown> = {};
  try {
    const raw = readFileSync(settingsPath, 'utf-8');
    settings = JSON.parse(raw);
  } catch {
    // File missing or invalid — start fresh
  }

  if (!settings.hooks || typeof settings.hooks !== 'object') {
    settings.hooks = {};
  }
  const hooks = settings.hooks as Record<string, unknown>;

  // Remove stale entries matching dedupKey — checks both the entry's matcher
  // and individual hook command/prompt fields so per-matcher dedup works correctly.
  if (Array.isArray(hooks[eventName])) {
    hooks[eventName] = (hooks[eventName] as Array<Record<string, unknown>>).filter((entry) => {
      const entryHooks = entry.hooks as Array<Record<string, unknown>> | undefined;
      const entryMatcher = typeof entry.matcher === 'string' ? entry.matcher : '';
      if (dedupKeys.some((key) => entryMatcher.includes(key))) return false;
      if (!entryHooks) return true;
      return !entryHooks.some(h => {
        const cmd = typeof h.command === 'string' ? h.command : '';
        const prompt = typeof h.prompt === 'string' ? h.prompt : '';
        return dedupKeys.some((key) => cmd.includes(key) || prompt.includes(key));
      });
    });
  } else {
    hooks[eventName] = [];
  }

  (hooks[eventName] as Array<Record<string, unknown>>).push(entrySpec);

  // Guard against symlink-based clobber before writing
  const settingsDir = dirname(settingsPath);
  assertNotSymlink(settingsDir);
  assertNotSymlink(settingsPath);
  mkdirSync(settingsDir, { recursive: true });
  writeFileSync(settingsPath, JSON.stringify(settings, null, 2) + '\n');
}

/**
 * Install PreToolUse quality-gate hooks for `git merge` and `git push`.
 *
 * Replaces any existing hardcoded-path versions with portable $CLAUDE_PROJECT_DIR
 * commands. Runs quality-gate.sh and blocks if it fails.
 */
export function installQualityGateHooks(): void {
  log.info('Installing quality gate hooks...');
  const settingsPath = join(projectRoot(), '.claude', 'settings.local.json');

  const baseCmd = 'cd "$CLAUDE_PROJECT_DIR" && bash scripts/quality-gate.sh 2>&1 | tail -20;'
    + ' EXIT=$?; if [ $EXIT -ne 0 ];'
    + ' then echo \'{"decision":"block","reason":"Quality gate failed — fix issues before proceeding"}\';'
    + ' else echo \'{"decision":"approve"}\'; fi';

  for (const gitOp of ['merge', 'push']) {
    // Use `git ${gitOp}` as dedupKey — matches against entry.matcher so each
    // operation's entry is deduped independently without clobbering the other.
    upsertHookEntry(
      settingsPath,
      'PreToolUse',
      {
        matcher: `Bash(git ${gitOp}*)`,
        hooks: [{
          type: 'command',
          command: baseCmd,
          timeout: 120,
          statusMessage: 'Running quality gate...',
        }],
      },
      `git ${gitOp}`,
    );
  }

  log.success('Quality gate hooks installed (git merge, git push)');
}

/**
 * Install UserPromptSubmit hook that auto-injects Okta routing context whenever
 * the user's prompt contains Okta-related terms.
 *
 * Uses a bash script (no LLM cost) to detect trigger terms via regex.
 */
export function installOktaContextInjectHook(): void {
  log.info('Installing Okta context inject hook (UserPromptSubmit)...');
  const settingsPath = join(projectRoot(), '.claude', 'settings.local.json');

  upsertHookEntry(
    settingsPath,
    'UserPromptSubmit',
    {
      hooks: [{
        type: 'command',
        command: 'bash "$CLAUDE_PROJECT_DIR/scripts/hooks/okta-context-inject.sh"',
        timeout: 5,
      }],
    },
    'okta-context-inject.sh',
  );

  log.success(`UserPromptSubmit hook installed — Okta queries will auto-activate ${OKTA_ANSWER_CONTRACT_TITLE}`);
}

/**
 * Install Stop hook (command-based) that validates the answer contract's
 * deterministic product-shape rules without adding another blocking model pass.
 */
export function installStopAnswerContractHook(): void {
  log.info(`Installing ${OKTA_ANSWER_CONTRACT_TITLE} Stop hook...`);
  const settingsPath = join(projectRoot(), '.claude', 'settings.local.json');

  upsertHookEntry(
    settingsPath,
    'Stop',
    {
      hooks: [{
        type: 'command',
        command: 'bash "$CLAUDE_PROJECT_DIR/scripts/hooks/okta-stop-guard.sh"',
        timeout: HOOK_TIMEOUT_SECONDS,
      }],
    },
    OKTA_STOP_HOOK_DEDUP_KEYS,
  );

  log.success(`Stop hook installed — ${OKTA_ANSWER_CONTRACT_TITLE} checked with a fast command guard`);
}

export const installStopEnforcerHook = installStopAnswerContractHook;

/**
 * Install PreCompact hook that preserves the Oktanaut routing table and answer
 * contract in the context window before compaction discards them.
 */
export function installPreCompactHook(): void {
  log.info('Installing PreCompact context preservation hook...');
  const settingsPath = join(projectRoot(), '.claude', 'settings.local.json');

  upsertHookEntry(
    settingsPath,
    'PreCompact',
    {
      hooks: [{
        type: 'command',
        command: 'bash "$CLAUDE_PROJECT_DIR/scripts/hooks/okta-precompact.sh"',
        timeout: 5,
      }],
    },
    'okta-precompact.sh',
  );

  log.success(`PreCompact hook installed — routing + ${OKTA_ANSWER_CONTRACT_TITLE} preserved across compaction`);
}


function isNonInteractive(): boolean {
  return process.argv.includes("--yes") || process.argv.includes("-y");
}

function isMinimalSetup(explicit?: boolean): boolean {
  return explicit === true || process.argv.includes("--minimal");
}

async function runIndexing(): Promise<void> {
  log.info("Building knowledge graph...");
  console.error(
    `  ${chalk.dim("Structural indexing")} ${chalk.white("local parsing")}  ` +
    `${chalk.dim("+")}  ${chalk.dim("Semantic indexing")} ${chalk.white("LLM-backed summarization and relationship extraction")}\n`,
  );

  let ok: boolean;
  if (isNonInteractive()) {
    ok = true;
  } else {
    ok = await confirm("Proceed with indexing?");
  }
  if (!ok) {
    log.warn("Indexing skipped", "run later with: oktanaut index --semantic");
    return;
  }

  try {
    const { runIndex } = await import("./indexer");
    await runIndex({ semantic: true });
    log.success("Knowledge graph built");
  } catch (err: unknown) {
    const message = errorMessage(err);
    log.error("Indexing failed", message);
    console.error(`    ${chalk.dim("re-run with:")} oktanaut index --semantic`);
  }
}

export function installScheduledSync(): void {
  const os = platform();

  if (os === "darwin") {
    installLaunchd();
  } else if (os === "linux") {
    installCron();
  } else {
    log.warn(
      `Scheduled sync not supported on ${os}`,
      "run manually: oktanaut sync",
    );
  }
}

export function installLaunchd(): void {
  log.info("Installing launchd schedules...");
  const launchAgentsDir = getLaunchAgentsPath();
  mkdirSync(launchAgentsDir, { recursive: true });

  let bunPath: string;
  try {
    bunPath = execSync("which bun", { encoding: "utf-8" }).trim();
  } catch {
    log.warn("Could not find bun path — skipping launchd");
    return;
  }

  const cliPath = join(import.meta.dir, "cli.ts");
  const logDir = getOktanautHomeDir();
  mkdirSync(logDir, { recursive: true });

  const syncPlist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>com.oktanaut.sync</string>
  <key>ProgramArguments</key>
  <array>
    <string>${bunPath}</string>
    <string>${cliPath}</string>
    <string>sync</string>
  </array>
  <key>StartCalendarInterval</key>
  <dict>
    <key>Hour</key>
    <integer>2</integer>
    <key>Minute</key>
    <integer>0</integer>
  </dict>
  <key>StandardOutPath</key>
  <string>${join(logDir, "sync.log")}</string>
  <key>StandardErrorPath</key>
  <string>${join(logDir, "sync-error.log")}</string>
</dict>
</plist>`;

  const crawlPlist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>com.oktanaut.crawl</string>
  <key>ProgramArguments</key>
  <array>
    <string>${bunPath}</string>
    <string>${cliPath}</string>
    <string>crawl</string>
  </array>
  <key>StartCalendarInterval</key>
  <dict>
    <key>Weekday</key>
    <integer>0</integer>
    <key>Hour</key>
    <integer>3</integer>
    <key>Minute</key>
    <integer>0</integer>
  </dict>
  <key>StandardOutPath</key>
  <string>${join(logDir, "crawl.log")}</string>
  <key>StandardErrorPath</key>
  <string>${join(logDir, "crawl-error.log")}</string>
</dict>
</plist>`;

  const syncPlistPath = join(launchAgentsDir, "com.oktanaut.sync.plist");
  const crawlPlistPath = join(launchAgentsDir, "com.oktanaut.crawl.plist");

  writeFileSync(syncPlistPath, syncPlist);
  writeFileSync(crawlPlistPath, crawlPlist);
  log.success(syncPlistPath);
  log.success(crawlPlistPath);

  try {
    execSync(`launchctl load "${syncPlistPath}"`, { stdio: "pipe" });
    execSync(`launchctl load "${crawlPlistPath}"`, { stdio: "pipe" });
    log.success("Loaded with launchctl");
  } catch {
    log.warn("Could not load with launchctl", "may need to run manually");
  }
}

export function installCron(): void {
  log.info("Installing cron schedules...");
  let bunPath: string;
  try {
    bunPath = execSync("which bun", { encoding: "utf-8" }).trim();
  } catch {
    log.warn("Could not find bun path — skipping cron");
    return;
  }

  const cliPath = join(import.meta.dir, "cli.ts");
  const logDir = getOktanautHomeDir();
  mkdirSync(logDir, { recursive: true });
  // shellQuote all path arguments — cron executes via /bin/sh so spaces and
  // shell metacharacters in paths would break or inject commands.
  const syncEntry = `0 2 * * * ${shellQuote(bunPath)} ${shellQuote(cliPath)} sync >> ${shellQuote(join(logDir, "sync.log"))} 2>&1`;
  const crawlEntry = `0 3 * * 0 ${shellQuote(bunPath)} ${shellQuote(cliPath)} crawl >> ${shellQuote(join(logDir, "crawl.log"))} 2>&1`;

  try {
    let existing = "";
    try {
      existing = execSync("crontab -l", { encoding: "utf-8" });
    } catch {
      // No crontab yet — that's fine
    }

    if (existing.includes("oktanaut") && existing.includes("sync")) {
      log.success("Cron entries already present");
      return;
    }

    const newCrontab = [
      existing.trimEnd(),
      "",
      "# Oktanaut scheduled sync",
      syncEntry,
      crawlEntry,
      "",
    ].join("\n");
    // Write to temp file and install via crontab — avoids command injection via echo
    const tmpCrontab = getOktanautStatePath("crontab.tmp");
    writeFileSync(tmpCrontab, newCrontab);
    try {
      execSync(`crontab "${tmpCrontab}"`, { stdio: "pipe" });
      log.success(
        "Cron entries installed",
        "daily sync 2am · weekly crawl Sunday 3am",
      );
    } finally {
      try {
        unlinkSync(tmpCrontab);
      } catch (err: unknown) {
        log.error(
          "Failed to clean up temp crontab",
          errorMessage(err),
        );
      }
    }
  } catch {
    log.warn("Could not install cron — add manually:");
    console.error(`    ${chalk.dim(syncEntry)}`);
    console.error(`    ${chalk.dim(crawlEntry)}`);
  }
}

/**
 * Configure OKTANAUT_DIR in the user's shell profile.
 *
 * Idempotent: safe to call multiple times. Subsequent runs update the
 * existing entry rather than creating duplicates.
 *
 * Supports: zsh (~/.zshrc), bash (~/.bashrc), fish (~/.config/fish/config.fish).
 * Unsupported shells get a manual instruction instead of silent failure.
 */
export function setOktanautDir(homeOverride?: string): void {
  log.info("Configuring OKTANAUT_DIR...");
  const root = projectRoot();
  const home = homeOverride
    ? resolveHomePath(homeOverride, getUserHomeDir())
    : getUserHomeDir();

  // Validate project root exists and is a valid Oktanaut project
  if (!existsSync(root)) {
    log.error(`Project root not found`, root);
    return;
  }
  if (!existsSync(join(root, "package.json"))) {
    log.error("Not a valid Oktanaut project (no package.json)", root);
    return;
  }

  // Detect shell and profile path
  // $SHELL is set by most Unix shells on login. Defaults to zsh for modern macOS.
  const shell = process.env.SHELL || "/bin/zsh";
  const isFish = shell.includes("fish");
  let profilePath: string;

  if (isFish) {
    profilePath = join(home, ".config", "fish", "config.fish");
  } else if (shell.includes("zsh")) {
    profilePath = join(home, ".zshrc");
  } else if (shell.includes("bash")) {
    profilePath = join(home, ".bashrc");
  } else {
    log.warn(`Unsupported shell: ${shell} — add manually:`);
    console.error(
      `    export OKTANAUT_DIR='${root.replace(/'/g, "'\\''")}'`,
    );
    process.env.OKTANAUT_DIR = root;
    return;
  }

  // Build export line with single-quote escaping to prevent shell injection
  const escapedRoot = root.replace(/'/g, "'\\''");
  const exportLine = isFish
    ? `set -gx OKTANAUT_DIR '${escapedRoot}'`
    : `export OKTANAUT_DIR='${escapedRoot}'`;
  const marker = "# Oktanaut project root (auto-set by setup)";
  const exportPrefix = isFish ? "set -gx OKTANAUT_DIR" : "export OKTANAUT_DIR=";

  try {
    let content = "";
    try {
      content = readFileSync(profilePath, "utf-8");
    } catch (readErr: unknown) {
      if ((readErr as Record<string, unknown>).code !== "ENOENT") throw readErr;
    }

    // Ensure consistent trailing newline
    if (content.length > 0 && !content.endsWith("\n")) {
      content += "\n";
    }

    if (content.includes("OKTANAUT_DIR")) {
      // Update existing entry — replace first match only
      let found = false;
      const lines = content.split("\n");
      const updated = lines.map((line) => {
        if (line.startsWith(exportPrefix) && !found) {
          found = true;
          return exportLine;
        }
        return line;
      });
      // Preserve trailing newline
      const result = updated.join("\n");
      writeFileSync(
        profilePath,
        result.endsWith("\n") ? result : result + "\n",
      );
      log.success("Updated OKTANAUT_DIR", profilePath);
    } else {
      // Append new entry
      if (isFish) {
        mkdirSync(dirname(profilePath), { recursive: true });
      }
      const block = `${marker}\n${exportLine}\n`;
      writeFileSync(profilePath, content + block);
      log.success("Added OKTANAUT_DIR", profilePath);
    }

    // Also set for current process
    process.env.OKTANAUT_DIR = root;
    console.error(`    ${chalk.dim("OKTANAUT_DIR=")}${root}`);
  } catch (err: unknown) {
    const errorMsg = errorMessage(err);
    log.error(`Could not write to ${profilePath}`, errorMsg);

    if (errorMsg.includes("EACCES") || errorMsg.includes("Permission")) {
      console.error(
        `    ${chalk.dim("fix:")} check permissions with: ls -la ${profilePath}`,
      );
    }

    log.warn("Add manually to your shell profile:");
    console.error(`    ${chalk.dim(exportLine)}`);
  }
}

// ============================================================================
// Cleanup — remove pollution from previous setup versions
// ============================================================================

/**
 * Remove artifacts that previous setup versions injected into ~/.claude/:
 * - SessionStart hook in settings.json (replaced by MCP resources)
 * - Skills files in ~/.claude/skills/oktanaut/ (replaced by MCP resources)
 * - Deprecated global CLAUDE.md if it has the oktanaut version marker
 */
export function cleanupPreviousInstall(): void {
  log.info("Cleaning up previous installation artifacts...");

  // 1. Remove SessionStart hook from ~/.claude/settings.json
  const settingsPath = getClaudeHomePath("settings.json");
  try {
    const raw = readFileSync(settingsPath, "utf-8");
    const settings = JSON.parse(raw);
    if (settings.hooks?.SessionStart) {
      // Only remove the oktanaut hook entries, not other hooks
      const sessionStartHooks = settings.hooks.SessionStart as Array<
        Record<string, unknown>
      >;
      const filtered = sessionStartHooks.filter((entry) => {
        const hooks = entry.hooks as Array<Record<string, unknown>> | undefined;
        if (!hooks) return true;
        return !hooks.some(
          (h) =>
            typeof h.command === "string" && h.command.includes("oktanaut"),
        );
      });
      if (filtered.length === 0) {
        delete settings.hooks.SessionStart;
      } else {
        settings.hooks.SessionStart = filtered;
      }
      // Clean up empty hooks object
      if (Object.keys(settings.hooks).length === 0) {
        delete settings.hooks;
      }
      writeFileSync(settingsPath, JSON.stringify(settings, null, 2) + "\n");
      log.success(`Removed ${settingsPath}`);
    }
  } catch {
    // No settings file or parse error — nothing to clean
  }

  // 2. Remove ~/.claude/skills/oktanaut/ directory
  const skillsDir = getClaudeHomePath("skills", "oktanaut");
  try {
    if (existsSync(skillsDir)) {
      // Guard: only proceed if skillsDir is a real directory, not a symlink
      assertNotSymlink(skillsDir);
      const files = readdirSync(skillsDir);
      for (const file of files) {
        const filePath = join(skillsDir, file);
        // Guard each file — a symlink inside the dir could point outside ~/.claude
        assertNotSymlink(filePath);
        unlinkSync(filePath);
      }
      // Remove the directory itself
      rmdirSync(skillsDir);
      log.success(skillsDir, "now delivered via MCP resource");
    }
  } catch (err: unknown) {
    const message = errorMessage(err);
    log.warn(`Could not fully clean ${skillsDir}`, message);
  }

  // 3. Remove deprecated global CLAUDE.md if it has the oktanaut version marker.
  // Skills are now delivered via MCP resources — the global file is no longer needed.
  const globalClaudeMdPath = resolveHomePath(GLOBAL_CLAUDE_MD_PATH, getUserHomeDir());
  try {
    if (existsSync(globalClaudeMdPath)) {
      const content = readFileSync(globalClaudeMdPath, 'utf-8');
      if (content.includes(CLAUDE_MD_MARKER_PREFIX)) {
        assertNotSymlink(globalClaudeMdPath);
        unlinkSync(globalClaudeMdPath);
        log.success(`Removed deprecated ${globalClaudeMdPath}`);
      }
    }
  } catch (err: unknown) {
    log.warn(`Could not remove ${globalClaudeMdPath}`, errorMessage(err));
  }
}

// ============================================================================
// Uninstall — remove all Oktanaut artifacts from the system
// ============================================================================

export async function runUninstall(): Promise<void> {
  log.info("Uninstalling Oktanaut...");

  // 1. Clean Claude Code artifacts (hooks, skills)
  cleanupPreviousInstall();

  // 1b. Remove all Oktanaut hooks from .claude/settings.local.json across all events.
  // Covers: SessionStart (daily pull), PreToolUse (quality gate), UserPromptSubmit
  // (okta-context-inject), Stop (enforcer), and PreCompact (routing context).
  const localSettingsPath = join(projectRoot(), '.claude', 'settings.local.json');
  try {
    const raw = readFileSync(localSettingsPath, 'utf-8');
    const localSettings = JSON.parse(raw);
    if (localSettings.hooks && typeof localSettings.hooks === 'object') {
      const hooks = localSettings.hooks as Record<string, unknown>;
      for (const event of Object.keys(hooks)) {
        if (!Array.isArray(hooks[event])) continue;
        hooks[event] = (hooks[event] as Array<Record<string, unknown>>).filter((entry) => {
          const entryHooks = entry.hooks as Array<Record<string, unknown>> | undefined;
          if (!entryHooks) return true;
          return !entryHooks.some(h => {
            const cmd = typeof h.command === 'string' ? h.command : '';
            const prompt = typeof h.prompt === 'string' ? h.prompt : '';
            return (
              cmd.includes('FETCH_HEAD') ||
              cmd.includes('quality-gate.sh') ||
              cmd.includes('okta-context-inject.sh') ||
              cmd.includes('okta-precompact.sh') ||
              OKTA_STOP_HOOK_DEDUP_KEYS.some((key) => cmd.includes(key) || prompt.includes(key))
            );
          });
        });
        if ((hooks[event] as unknown[]).length === 0) delete hooks[event];
      }
      if (Object.keys(hooks).length === 0) delete localSettings.hooks;
      writeFileSync(localSettingsPath, JSON.stringify(localSettings, null, 2) + '\n');
      log.success("Removed Oktanaut hooks from .claude/settings.local.json");
    }
  } catch {
    // No local settings or parse error — nothing to clean
  }

  // 2. Remove MCP server registration from both scopes.
  // Project scope is registered via .mcp.json; user scope may exist as a
  // legacy entry from pre-0.8.0 installs. Try both — each is a no-op if absent.
  let mcpRemoved = false;
  for (const scope of ['user', 'project'] as const) {
    try {
      execFileSync("claude", ["mcp", "remove", "oktanaut", "-s", scope], { stdio: "pipe" });
      mcpRemoved = true;
    } catch {
      // Not registered at this scope — fine
    }
  }
  if (mcpRemoved) {
    log.success("Removed MCP server registration");
  } else {
    log.info("MCP server not registered", "already clean");
  }

  // 3. Remove launchd plists (macOS)
  const launchDir = getLaunchAgentsPath();
  for (const plist of ["com.oktanaut.sync.plist", "com.oktanaut.crawl.plist"]) {
    const plistPath = join(launchDir, plist);
    if (existsSync(plistPath)) {
      try {
        execSync(`launchctl unload "${plistPath}"`, { stdio: "pipe" });
      } catch {
        /* may not be loaded */
      }
      unlinkSync(plistPath);
      log.success(`Removed ${plist}`);
    }
  }

  // 4. Remove crontab entries (Linux)
  try {
    const crontab = execSync("crontab -l", { encoding: "utf-8" });
    if (crontab.includes("oktanaut")) {
      const filtered = crontab
        .split("\n")
        .filter(
          (line) => !line.includes("oktanaut") && !line.includes("# Oktanaut"),
        )
        .join("\n");
      const tmp = getOktanautStatePath("crontab-uninstall.tmp");
      mkdirSync(dirname(tmp), { recursive: true });
      writeFileSync(tmp, filtered);
      try {
        execSync(`crontab "${tmp}"`, { stdio: "pipe" });
        log.success("Removed crontab entries");
      } finally {
        try {
          unlinkSync(tmp);
        } catch {
          /* cleanup */
        }
      }
    }
  } catch {
    /* no crontab or not on Linux */
  }

  // 5. Unlink CLI
  try {
    execSync("bun unlink", { cwd: projectRoot(), stdio: "pipe" });
    log.success("Unlinked oktanaut CLI");
  } catch {
    log.info("CLI not linked", "already clean");
  }

  // 6. Remove config file
  const configPath = getOktanautConfigPath();
  if (existsSync(configPath)) {
    unlinkSync(configPath);
    log.success(`Removed ${configPath}`);
  }

  log.success("Uninstall complete");
  const oktanautDir = getOktanautHomeDir();
  console.error(
    `\n  ${chalk.dim(`Note: ${oktanautDir} (DB + samples) was NOT removed.`)}` +
    `\n  ${chalk.dim("Delete manually if no longer needed:")} rm -rf "${oktanautDir}"\n`,
  );
}

// ============================================================================
// Main
// ============================================================================

export async function runSetup(options?: { host?: SetupHostProfile; minimal?: boolean }): Promise<void> {
  const hostProfile = options?.host ?? getSetupHostProfileFromArgs();
  const minimal = isMinimalSetup(options?.minimal);
  console.error("\n" + banner("Oktanaut Setup") + "\n");

  if (minimal) {
    log.info("Minimal mode", "skipping repo cloning, indexing, and scheduled sync");
  }

  // 0. Clean up pollution from previous install versions
  if (installsClaudeIntegration(hostProfile)) {
    cleanupPreviousInstall();
  }

  // 1. Prerequisites
  checkPrerequisites(hostProfile);

  // 2. Set OKTANAUT_DIR in shell profile
  setOktanautDir();

  // 3. Check API key availability (guides user to set env var if missing)
  await collectApiKey();

  // 4. Create directories & clone repos
  const samplesDir = createDirectories();
  if (!minimal) {
    await cloneAllRepos(samplesDir);
  } else {
    log.info("Repo cloning skipped", "run `oktanaut sync` later to populate the knowledge graph");
  }

  // 5. Analytics opt-out prompt
  let analyticsEnabled = true;
  if (!isNonInteractive()) {
    console.error(`\n${chalk.cyan("Analytics")}`);
    console.error(`  Oktanaut can log tool calls to ${getOktanautStatePath("oktanaut.log")}`);
    console.error("  for usage metrics (oktanaut analytics). No data leaves your machine.");
    const disableAnalytics = await confirm("Disable analytics logging?");
    if (disableAnalytics) {
      analyticsEnabled = false;
      log.success("Analytics logging disabled.");
    } else {
      log.success("Analytics logging enabled.");
    }
  }

  // 6. Write config (API key NOT stored — read from env vars only)
  const dbPath = writeConfig(samplesDir, {
    analyticsEnabled,
    clientProfile: resolveConfigClientProfile(hostProfile),
    outputMode: resolveConfigOutputMode(hostProfile),
  });

  // 7. Link CLI globally
  linkCli();

  // 8. Register MCP server
  registerMcpServer(hostProfile);

  if (installsClaudeIntegration(hostProfile)) {
    // 9. Install global CLAUDE.md for guaranteed skill injection
    installGlobalClaudeMd();

    // 10. Install all Claude Code hooks (portable, no hardcoded paths)
    installDailyPullHook();
    installQualityGateHooks();
    installOktaContextInjectHook();
    installStopAnswerContractHook();
    installPreCompactHook();
  }

  if (installsCodexIntegration(hostProfile)) {
    installCodexIntegration();
  }
  if (installsGenericIntegration(hostProfile)) {
    installGenericIntegration();
  }

  // 11. Build index (also seeds crawl targets via indexer)
  if (!minimal) {
    await runIndexing();
  } else {
    // Still create the empty database so the MCP server can start
    const db = new DB(dbPath);
    db.migrate();
    db.close();
    log.info("Indexing skipped", "empty database created — run `oktanaut index` to populate");
  }

  // 13. Scheduled sync (optional, with confirmation)
  if (!minimal) {
    let wantScheduled: boolean;
    if (isNonInteractive()) {
      wantScheduled = true;
    } else {
      wantScheduled = await confirm(
        "Install scheduled sync (daily 2am sync, weekly 3am crawl)?",
      );
    }
    if (wantScheduled) {
      installScheduledSync();
    } else {
      log.info("Scheduled sync skipped", "run manually: oktanaut sync");
    }
  } else {
    log.info("Scheduled sync skipped (minimal mode)");
  }

  console.error(`
  ${chalk.bold.green("✔")}  ${chalk.bold("Setup complete!")}

  ${chalk.cyan("Verify:")}   oktanaut status
  ${chalk.cyan("Use:")}      ${buildHostUsageText(hostProfile)}

  ${chalk.dim(buildHostModeSummary(hostProfile))}
  ${chalk.dim(buildHostResourceSummary(hostProfile))}
`);
}

if (import.meta.main) {
  runSetup().catch((err) => {
    log.error("Setup failed", errorMessage(err));
    process.exit(1);
  });
}
