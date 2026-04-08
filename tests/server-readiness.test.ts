import { describe, expect, test } from 'bun:test';
import { createServerReadiness } from '../src/server-readiness';

describe('server-readiness', () => {
  test('is ready immediately when last sync is fresh', () => {
    let scheduled = false;
    const warnings: string[] = [];
    const readiness = createServerReadiness(
      {
        getLastSync: () => ({ ran_at: new Date(9_500).toISOString(), type: 'full' }),
      },
      {
        freshnessThresholdMs: 1_000,
        readyDelayMs: 2_000,
        now: () => 10_000,
        setTimeoutFn: () => {
          scheduled = true;
          return 0;
        },
        warn: (message) => {
          warnings.push(message);
        },
      },
    );

    expect(readiness.isReady()).toBe(true);
    expect(scheduled).toBe(false);
    expect(warnings).toEqual([]);
  });

  test('starts not ready and flips after grace period when sync is stale', () => {
    const warnings: string[] = [];
    let scheduledDelay = -1;
    let releaseReady: (() => void) | undefined;
    const readiness = createServerReadiness(
      {
        getLastSync: () => null,
      },
      {
        freshnessThresholdMs: 1_000,
        readyDelayMs: 2_000,
        now: () => 10_000,
        setTimeoutFn: (callback, delayMs) => {
          scheduledDelay = delayMs;
          releaseReady = callback;
          return 0;
        },
        warn: (message) => {
          warnings.push(message);
        },
      },
    );

    expect(readiness.isReady()).toBe(false);
    expect(scheduledDelay).toBe(2_000);
    expect(warnings).toEqual([
      'Index is stale or not built. Run `oktanaut sync` to refresh.',
      'Server will accept requests but responses may be incomplete.',
    ]);

    releaseReady?.();
    expect(readiness.isReady()).toBe(true);
  });
});
