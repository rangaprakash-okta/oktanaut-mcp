import { log } from './log';

interface LastSyncReader {
  getLastSync(): { ran_at: string; type: string } | null;
}

interface ServerReadinessOptions {
  freshnessThresholdMs: number;
  readyDelayMs: number;
  now?: () => number;
  setTimeoutFn?: (callback: () => void, delayMs: number) => unknown;
  warn?: (message: string, detail?: string) => void;
}

export interface ServerReadiness {
  isReady(): boolean;
}

export function createServerReadiness(
  db: LastSyncReader,
  options: ServerReadinessOptions,
): ServerReadiness {
  const {
    freshnessThresholdMs,
    readyDelayMs,
    now = Date.now,
    setTimeoutFn = setTimeout,
    warn = log.warn,
  } = options;

  let ready = false;
  const lastSync = db.getLastSync();
  const syncAge = lastSync ? now() - new Date(lastSync.ran_at).getTime() : Infinity;

  if (syncAge <= freshnessThresholdMs) {
    ready = true;
  } else {
    warn('Index is stale or not built. Run `oktanaut sync` to refresh.');
    warn('Server will accept requests but responses may be incomplete.');
    setTimeoutFn(() => {
      ready = true;
    }, readyDelayMs);
  }

  return {
    isReady: () => ready,
  };
}
