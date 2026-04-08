import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { DB } from './db';
import {
  loadConfig,
  resolveModels,
  INDEX_FRESHNESS_THRESHOLD_MS,
  SERVER_READY_DELAY_MS,
  errorMessage,
  type OktanautConfig,
} from './config';
import { log } from './log';
import { Logger } from './logger';
import { runIntegrityCheck, type IntegrityCheckOptions } from './data-manager';
import { seedDefaultRules } from './enforcer/rules-loader';
import { registerMcpHandlers, type RequestHandlerServer } from './mcp-handlers';
import { createServerReadiness, type ServerReadiness } from './server-readiness';
import { listInProgressRefreshTasks } from './freshness-guard';
import { loadAllSkills } from './skills-loader';

export interface BootstrapDb {
  migrate(): void;
  close(): void;
  getLastSync(): { ran_at: string; type: string } | null;
}

export type AppLogger = Pick<Logger, 'logToolCall'>;

export interface ServerAppServer extends RequestHandlerServer {
  connect(transport: unknown): Promise<void> | void;
  close(): Promise<void> | void;
}

export interface ServerApp<
  TDb extends BootstrapDb = BootstrapDb,
  TLogger extends AppLogger = AppLogger,
  TServer extends ServerAppServer = ServerAppServer,
> {
  server: TServer;
  db: TDb;
  config: OktanautConfig;
  logger: TLogger;
  skills: Map<string, string>;
  readiness: ServerReadiness;
}

interface CreateServerAppDeps<
  TDb extends BootstrapDb = DB,
  TLogger extends AppLogger = AppLogger,
  TServer extends ServerAppServer = ServerAppServer,
> {
  loadAllSkillsFn?: typeof loadAllSkills;
  loadConfigFn?: typeof loadConfig;
  resolveModelsFn?: (config: OktanautConfig) => Promise<void> | void;
  createDbFn?: (dbPath: string) => TDb;
  seedDefaultRulesFn?: (db: TDb) => void;
  createLoggerFn?: (logPath: string, analyticsEnabled: boolean) => TLogger;
  createServerFn?: () => TServer;
  createServerReadinessFn?: (
    db: TDb,
    options: Parameters<typeof createServerReadiness>[1],
  ) => ServerReadiness;
  registerMcpHandlersFn?: (
    server: TServer,
    deps: {
      db: TDb;
      config: OktanautConfig;
      logger: TLogger;
      skills: Map<string, string>;
      readiness: ServerReadiness;
      readyDelayMs: number;
    },
  ) => void;
  infoLog?: (message: string, detail?: string) => void;
  warnLog?: (message: string, detail?: string) => void;
}

interface StartServerAppDeps<TDb extends BootstrapDb = BootstrapDb> {
  createTransportFn?: () => unknown;
  runIntegrityCheckFn?: (
    db: TDb,
    config: OktanautConfig,
    options?: IntegrityCheckOptions,
  ) => Promise<void> | void;
  listRefreshTasksFn?: () => Array<{ name: string; promise: Promise<void> }>;
  backgroundDrainTimeoutMs?: number;
  setBackgroundTaskTimeoutFn?: (callback: () => void, delayMs: number) => unknown;
  clearBackgroundTaskTimeoutFn?: (timeoutId: unknown) => void;
  shutdownSignals?: readonly ShutdownSignal[];
  addSignalListener?: (signal: ShutdownSignal, handler: () => void) => void;
  removeSignalListener?: (signal: ShutdownSignal, handler: () => void) => void;
  infoLog?: (message: string, detail?: string) => void;
  warnLog?: (message: string, detail?: string) => void;
  errorLog?: (message: string, detail?: string) => void;
  exitProcess?: (code: number) => never | void;
}

export interface ServerRuntime {
  stop(): Promise<void>;
}

export type ShutdownSignal = 'SIGINT' | 'SIGTERM';

const SHUTDOWN_SIGNALS: readonly ShutdownSignal[] = ['SIGINT', 'SIGTERM'];
const BACKGROUND_DRAIN_TIMEOUT_MS = 2_000;
const UNSAFE_ENFORCER_OVERRIDE_ENV = 'OKTANAUT_ALLOW_UNSAFE_ENFORCER_MODE';

interface BackgroundTask {
  name: string;
  promise: Promise<void>;
  abort?: () => void;
}

function allowsNonBlockingEnforcerMode(): boolean {
  const runtimeEnv = process.env.NODE_ENV ?? process.env.BUN_ENV;
  return (
    runtimeEnv === 'development' ||
    runtimeEnv === 'test' ||
    process.env[UNSAFE_ENFORCER_OVERRIDE_ENV] === 'true'
  );
}

async function waitForBackgroundTask(
  task: BackgroundTask,
  timeoutMs: number,
  setTimeoutFn: (callback: () => void, delayMs: number) => unknown,
  clearTimeoutFn: (timeoutId: unknown) => void,
  errorLog: (message: string, detail?: string) => void,
): Promise<boolean> {
  if (timeoutMs <= 0) return false;

  return new Promise<boolean>((resolve) => {
    let settled = false;
    let timeoutId: unknown;
    const finish = (completed: boolean) => {
      if (settled) return;
      settled = true;
      if (timeoutId !== undefined) {
        clearTimeoutFn(timeoutId);
      }
      resolve(completed);
    };

    timeoutId = setTimeoutFn(() => {
      finish(false);
    }, timeoutMs);

    void task.promise.then(
      () => finish(true),
      (err: unknown) => {
        errorLog(`Background task "${task.name}" failed during shutdown`, errorMessage(err));
        finish(true);
      },
    );
  });
}

export function createServerApp<
  TDb extends BootstrapDb = DB,
  TLogger extends AppLogger = AppLogger,
  TServer extends ServerAppServer = ServerAppServer,
>(
  deps: CreateServerAppDeps<TDb, TLogger, TServer> = {},
): ServerApp<TDb, TLogger, TServer> {
  const {
    loadAllSkillsFn = loadAllSkills,
    loadConfigFn = loadConfig,
    resolveModelsFn = resolveModels,
    createDbFn = ((dbPath: string) => new DB(dbPath) as unknown as TDb),
    seedDefaultRulesFn = seedDefaultRules as unknown as (db: TDb) => void,
    createLoggerFn = ((logPath: string, analyticsEnabled: boolean) =>
      new Logger(logPath, analyticsEnabled) as unknown as TLogger),
    createServerFn = (() =>
      new Server(
        { name: 'oktanaut', version: '0.1.0' },
        { capabilities: { tools: {}, resources: {}, prompts: {} } },
      ) as unknown as TServer),
    createServerReadinessFn = createServerReadiness as unknown as (
      db: TDb,
      options: Parameters<typeof createServerReadiness>[1],
    ) => ServerReadiness,
    registerMcpHandlersFn = registerMcpHandlers as unknown as (
      server: TServer,
      deps: {
        db: TDb;
        config: OktanautConfig;
        logger: TLogger;
        skills: Map<string, string>;
        readiness: ServerReadiness;
        readyDelayMs: number;
      },
    ) => void,
    infoLog = log.info,
    warnLog = log.warn,
  } = deps;

  const config = loadConfigFn();
  const skills = config.clientProfile === 'claude'
    ? loadAllSkillsFn()
    : new Map<string, string>();
  if (config.enforcerMode !== 'block') {
    if (!allowsNonBlockingEnforcerMode()) {
      throw new Error(
        `Unsafe enforcer mode '${config.enforcerMode}' requires ${UNSAFE_ENFORCER_OVERRIDE_ENV}=true outside test or development`,
      );
    }
    warnLog(
      `SECURITY: Enforcer mode is '${config.enforcerMode}' — structural validation ${config.enforcerMode === 'off' ? 'DISABLED' : 'non-blocking'}`,
      `Allowed only in test/development or with ${UNSAFE_ENFORCER_OVERRIDE_ENV}=true`,
    );
  }
  void Promise.resolve()
    .then(() => resolveModelsFn(config))
    .catch((err: unknown) => {
      warnLog('Model resolution failed — using configured fallbacks', errorMessage(err));
    });

  const db = createDbFn(config.dbPath);

  try {
    db.migrate();
    seedDefaultRulesFn(db);

    const logger = createLoggerFn(config.logPath, config.analyticsEnabled);
    const server = createServerFn();
    const readiness = createServerReadinessFn(db, {
      freshnessThresholdMs: INDEX_FRESHNESS_THRESHOLD_MS,
      readyDelayMs: SERVER_READY_DELAY_MS,
    });

    registerMcpHandlersFn(server, {
      db,
      config,
      logger,
      skills,
      readiness,
      readyDelayMs: SERVER_READY_DELAY_MS,
    });

    return {
      server,
      db,
      config,
      logger,
      skills,
      readiness,
    };
  } catch (err: unknown) {
    db.close();
    throw err;
  }
}

export async function startServerApp<TDb extends BootstrapDb>(
  app: ServerApp<TDb>,
  deps: StartServerAppDeps<TDb> = {},
): Promise<ServerRuntime> {
  const {
    createTransportFn = () => new StdioServerTransport(),
    runIntegrityCheckFn = runIntegrityCheck as unknown as (
      db: TDb,
      config: OktanautConfig,
      options?: IntegrityCheckOptions,
    ) => Promise<void> | void,
    listRefreshTasksFn = listInProgressRefreshTasks,
    backgroundDrainTimeoutMs = BACKGROUND_DRAIN_TIMEOUT_MS,
    setBackgroundTaskTimeoutFn = (callback, delayMs) => setTimeout(callback, delayMs),
    clearBackgroundTaskTimeoutFn = (timeoutId) => clearTimeout(timeoutId as ReturnType<typeof setTimeout>),
    shutdownSignals = SHUTDOWN_SIGNALS,
    addSignalListener = (signal, handler) => {
      process.on(signal, handler);
    },
    removeSignalListener = (signal, handler) => {
      process.off(signal, handler);
    },
    infoLog = log.info,
    warnLog = log.warn,
    errorLog = log.error,
    exitProcess = (code: number) => {
      process.exit(code);
    },
  } = deps;

  const transport = createTransportFn();
  await app.server.connect(transport);

  let stopPromise: Promise<void> | null = null;
  const signalHandlers = new Map<ShutdownSignal, () => void>();
  const backgroundTasks: BackgroundTask[] = [];

  if (app.config.dataManager.autoRepairOnStartup) {
    const integrityAbortController = new AbortController();
    const integrityCheckPromise = Promise.resolve()
      .then(() => runIntegrityCheckFn(app.db, app.config, { signal: integrityAbortController.signal }))
      .catch((err: unknown) => {
        errorLog('Background integrity check failed', errorMessage(err));
      });

    backgroundTasks.push({
      name: 'startup integrity check',
      promise: integrityCheckPromise,
      abort: () => {
        integrityAbortController.abort('server shutdown');
      },
    });
  }

  const stop = async (): Promise<void> => {
    if (stopPromise) return stopPromise;

    stopPromise = (async () => {
      for (const [signal, handler] of signalHandlers) {
        removeSignalListener(signal, handler);
      }
      signalHandlers.clear();

      for (const task of backgroundTasks) {
        task.abort?.();
      }

      try {
        await Promise.resolve(app.server.close());
      } catch (err: unknown) {
        errorLog('Failed to close MCP server transport', errorMessage(err));
      }

      for (const task of backgroundTasks) {
        const completed = await waitForBackgroundTask(
          task,
          backgroundDrainTimeoutMs,
          setBackgroundTaskTimeoutFn,
          clearBackgroundTaskTimeoutFn,
          errorLog,
        );
        if (!completed) {
          warnLog(
            'Background startup task did not finish before shutdown — forcing close',
            `${task.name}; ${backgroundDrainTimeoutMs}ms grace`,
          );
        }
      }

      const refreshTasks = listRefreshTasksFn();
      for (const task of refreshTasks) {
        const completed = await waitForBackgroundTask(
          task,
          backgroundDrainTimeoutMs,
          setBackgroundTaskTimeoutFn,
          clearBackgroundTaskTimeoutFn,
          errorLog,
        );
        if (!completed) {
          warnLog(
            'Background refresh task did not finish before shutdown — forcing close',
            `${task.name}; ${backgroundDrainTimeoutMs}ms grace`,
          );
        }
      }

      try {
        app.db.close();
      } catch (err: unknown) {
        errorLog('Failed to close database', errorMessage(err));
      }
    })();

    return stopPromise;
  };

  for (const signal of shutdownSignals) {
    const handler = () => {
      infoLog('Received shutdown signal — closing Oktanaut MCP server', signal);
      void stop().finally(() => {
        exitProcess(0);
      });
    };

    signalHandlers.set(signal, handler);
    addSignalListener(signal, handler);
  }

  return { stop };
}
