import { homedir } from 'os';
import { join, resolve } from 'path';

const DEFAULT_OKTANAUT_DIRNAME = '.oktanaut';
const DEFAULT_OKTANAUT_CONFIG_FILENAME = '.oktanaut.json';
const DEFAULT_CLAUDE_DIRNAME = '.claude';

export function getUserHomeDir(): string {
  const override = process.env.OKTANAUT_USER_HOME;
  if (override) {
    return resolveHomePath(override, homedir());
  }

  return homedir();
}

export function resolveHomePath(path: string, homeDir: string = getUserHomeDir()): string {
  if (path.startsWith('~')) {
    return join(homeDir, path.slice(1));
  }

  return resolve(path);
}

export function getOktanautHomeDir(): string {
  const override = process.env.OKTANAUT_HOME_DIR;
  if (override) {
    return resolveHomePath(override);
  }

  return join(getUserHomeDir(), DEFAULT_OKTANAUT_DIRNAME);
}

export function getOktanautStatePath(...segments: string[]): string {
  return join(getOktanautHomeDir(), ...segments);
}

export function getOktanautConfigPath(): string {
  const override = process.env.OKTANAUT_CONFIG_PATH;
  if (override) {
    return resolveHomePath(override);
  }

  return join(getUserHomeDir(), DEFAULT_OKTANAUT_CONFIG_FILENAME);
}

export function getClaudeHomePath(...segments: string[]): string {
  return join(getUserHomeDir(), DEFAULT_CLAUDE_DIRNAME, ...segments);
}

export function getLaunchAgentsPath(...segments: string[]): string {
  return join(getUserHomeDir(), 'Library', 'LaunchAgents', ...segments);
}

export function getSyncLockPath(): string {
  return getOktanautStatePath('sync.lock');
}

export function getCrawlLockPath(): string {
  return getOktanautStatePath('crawl.lock');
}
