/**
 * Tests for restart-server.ts — mocked execSync and process.kill.
 */
import { expect, test, describe, beforeEach, afterEach, mock } from 'bun:test';

let pgrepResult: string | Error = '';

mock.module('child_process', () => ({
  execFileSync: (cmd: string, args?: string[], _opts?: any) => {
    if (cmd === 'pgrep') {
      if (pgrepResult instanceof Error) throw pgrepResult;
      return pgrepResult;
    }
    throw new Error(`unexpected command: ${cmd}`);
  },
}));

const { restartMcpServer } = await import('../src/restart-server');

describe('restartMcpServer', () => {
  let originalKill: typeof process.kill;
  let killedPids: number[] = [];

  beforeEach(() => {
    killedPids = [];
    originalKill = process.kill;
    process.kill = ((pid: number, sig?: string | number) => {
      if (sig === 'SIGTERM') killedPids.push(pid);
    }) as typeof process.kill;
  });

  afterEach(() => {
    process.kill = originalKill;
  });

  test('sends SIGTERM to found PIDs', () => {
    pgrepResult = '12345\n67890\n';
    restartMcpServer();
    expect(killedPids).toEqual([12345, 67890]);
  });

  test('handles single PID', () => {
    pgrepResult = '99999\n';
    restartMcpServer();
    expect(killedPids).toEqual([99999]);
  });

  test('handles no running server (pgrep exit 1)', () => {
    pgrepResult = new Error('exit code 1');
    restartMcpServer(); // should not throw
    expect(killedPids).toEqual([]);
  });

  test('handles empty pgrep output', () => {
    pgrepResult = '\n';
    restartMcpServer();
    expect(killedPids).toEqual([]);
  });

  test('handles process.kill failure (already exited)', () => {
    pgrepResult = '11111\n';
    process.kill = ((pid: number, sig?: string | number) => {
      throw new Error('ESRCH');
    }) as typeof process.kill;
    restartMcpServer(); // should not throw — catch block handles it
  });
});
