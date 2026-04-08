import { execFileSync } from 'node:child_process';
import { log } from './log';
import { MCP_RESTART_TIMEOUT_MS } from './config';

/**
 * Restart the Oktanaut MCP server after sync/index completes.
 *
 * Finds the running `bun .../server.ts` process and sends SIGTERM.
 * Claude Code auto-restarts crashed MCP servers, so the server comes
 * back with fresh code and cleared caches within seconds.
 *
 * Safe to call when no server is running (logs and returns).
 * Uses execFileSync (not execSync) to prevent shell injection.
 */
export function restartMcpServer(): void {
  try {
    const result = execFileSync(
      'pgrep', ['-f', 'bun.*oktanaut.*server\\.ts'],
      { encoding: 'utf-8', timeout: MCP_RESTART_TIMEOUT_MS }
    ).trim();

    const pids = result.split('\n').filter(Boolean);
    if (pids.length === 0) {
      log.info('No running MCP server found — skip restart');
      return;
    }

    for (const pid of pids) {
      try {
        process.kill(parseInt(pid, 10), 'SIGTERM');
      } catch {
        // Process may have already exited
      }
    }

    log.success(`MCP server restarted (PID ${pids.join(', ')}) — Claude Code will reconnect automatically`);
  } catch {
    // pgrep returns exit code 1 when no matches — not an error
    log.info('No running MCP server found — skip restart');
  }
}
