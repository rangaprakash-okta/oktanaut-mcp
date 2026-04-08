import { describe, expect, test } from 'bun:test';
import type { OktanautConfig } from '../src/config';
import {
  INDEX_FRESHNESS_THRESHOLD_MS,
  SERVER_READY_DELAY_MS,
} from '../src/config';
import {
  createServerApp,
  startServerApp,
  type BootstrapDb,
  type ShutdownSignal,
  type ServerApp,
  type ServerAppServer,
} from '../src/server-bootstrap';

function createConfig(overrides: Partial<OktanautConfig> = {}): OktanautConfig {
  return {
    samplesDir: '/tmp/samples',
    dbPath: '/tmp/test.db',
    logPath: '/tmp/oktanaut.log',
    openApiSpecs: [],
    allowedFetchDomains: ['developer.okta.com'],
    models: {
      summarize: 'test-summarize',
      extractEdges: 'test-edges',
      extractPatterns: 'test-patterns',
      classify: 'test-classify',
    },
    dataManager: {
      refreshThresholds: {
        sdkRepos: 0,
        openapi: 0,
        webCrawl: 0,
        summaries: 0,
      },
      autoRepairOnStartup: false,
      backgroundRefreshEnabled: false,
      healthLogRetention: 100,
    },
    clientProfile: 'claude',
    outputMode: 'pretty',
    llmBaseUrl: 'https://api.anthropic.com',
    enforcerMode: 'block',
    analyticsEnabled: true,
    ...overrides,
  };
}

function flushMicrotasks(): Promise<void> {
  return Promise.resolve().then(() => undefined);
}

function createBootstrapDb(): BootstrapDb & { migrateCalls: number; closeCalls: number } {
  return {
    migrateCalls: 0,
    closeCalls: 0,
    migrate() {
      this.migrateCalls += 1;
    },
    close() {
      this.closeCalls += 1;
    },
    getLastSync() {
      return null;
    },
  };
}

function createServerStub(): ServerAppServer {
  return {
    setRequestHandler() {},
    async connect() {},
    async close() {},
  };
}

describe('server-bootstrap', () => {
  test('createServerApp wires bootstrap pieces and registers handlers', async () => {
    const skills = new Map([['enforcer', 'skill text']]);
    const config = createConfig({ analyticsEnabled: false });
    const db = createBootstrapDb();
    const logger = {
      logToolCall() {},
    };
    const server = createServerStub();
    const readiness = {
      isReady: () => true,
    };
    const infoLogs: Array<[string, string | undefined]> = [];
    const warnLogs: Array<[string, string | undefined]> = [];
    const callOrder: string[] = [];
    const seedCalls: BootstrapDb[] = [];
    const resolveCalls: OktanautConfig[] = [];
    let createDbPath = '';
    let createLoggerArgs: [string, boolean] | undefined;
    let readinessArgs:
      | {
          db: BootstrapDb;
          freshnessThresholdMs: number;
          readyDelayMs: number;
        }
      | undefined;
    let registerArgs:
      | {
          server: ServerAppServer;
          db: BootstrapDb;
          config: OktanautConfig;
          logger: typeof logger;
          skills: Map<string, string>;
          readiness: typeof readiness;
          readyDelayMs: number;
        }
      | undefined;

    const app = createServerApp({
      loadAllSkillsFn: () => {
        callOrder.push('loadAllSkills');
        return skills;
      },
      loadConfigFn: () => {
        callOrder.push('loadConfig');
        return config;
      },
      resolveModelsFn: async (receivedConfig) => {
        callOrder.push('resolveModels');
        resolveCalls.push(receivedConfig);
      },
      createDbFn: (dbPath) => {
        callOrder.push('createDb');
        createDbPath = dbPath;
        return db;
      },
      seedDefaultRulesFn: (receivedDb) => {
        callOrder.push('seedDefaultRules');
        seedCalls.push(receivedDb);
      },
      createLoggerFn: (logPath, analyticsEnabled) => {
        callOrder.push('createLogger');
        createLoggerArgs = [logPath, analyticsEnabled];
        return logger;
      },
      createServerFn: () => {
        callOrder.push('createServer');
        return server;
      },
      createServerReadinessFn: (receivedDb, options) => {
        callOrder.push('createReadiness');
        readinessArgs = {
          db: receivedDb,
          freshnessThresholdMs: options.freshnessThresholdMs,
          readyDelayMs: options.readyDelayMs,
        };
        return readiness;
      },
      registerMcpHandlersFn: (receivedServer, deps) => {
        callOrder.push('registerHandlers');
        registerArgs = {
          server: receivedServer,
          db: deps.db,
          config: deps.config,
          logger: deps.logger,
          skills: deps.skills,
          readiness: deps.readiness,
          readyDelayMs: deps.readyDelayMs,
        };
      },
      infoLog: (message, detail) => {
        infoLogs.push([message, detail]);
      },
      warnLog: (message, detail) => {
        warnLogs.push([message, detail]);
      },
    });

    await flushMicrotasks();
    await flushMicrotasks();

    expect(app).toEqual({
      server,
      db,
      config,
      logger,
      skills,
      readiness,
    });
    expect(callOrder).toEqual([
      'loadConfig',
      'loadAllSkills',
      'createDb',
      'seedDefaultRules',
      'createLogger',
      'createServer',
      'createReadiness',
      'registerHandlers',
      'resolveModels',
    ]);
    expect(infoLogs).toEqual([]);
    expect(warnLogs).toEqual([]);
    expect(createDbPath).toBe(config.dbPath);
    expect(createLoggerArgs).toEqual([config.logPath, false]);
    expect(db.migrateCalls).toBe(1);
    expect(seedCalls).toEqual([db]);
    expect(resolveCalls).toEqual([config]);
    expect(readinessArgs).toEqual({
      db,
      freshnessThresholdMs: INDEX_FRESHNESS_THRESHOLD_MS,
      readyDelayMs: SERVER_READY_DELAY_MS,
    });
    expect(registerArgs).toEqual({
      server,
      db,
      config,
      logger,
      skills,
      readiness,
      readyDelayMs: SERVER_READY_DELAY_MS,
    });
    expect(db.closeCalls).toBe(0);
  });

  test('createServerApp skips Claude skill loading for non-Claude profiles', async () => {
    const config = createConfig({ clientProfile: 'codex', outputMode: 'json' });
    const db = createBootstrapDb();
    const server = createServerStub();
    let loadSkillsCalls = 0;

    const app = createServerApp({
      loadConfigFn: () => config,
      loadAllSkillsFn: () => {
        loadSkillsCalls += 1;
        return new Map([['enforcer', 'unused']]);
      },
      createDbFn: () => db,
      seedDefaultRulesFn: () => {},
      createLoggerFn: () => ({ logToolCall() {} }),
      createServerFn: () => server,
      createServerReadinessFn: () => ({ isReady: () => true }),
      registerMcpHandlersFn: () => {},
      resolveModelsFn: () => {},
    });

    await flushMicrotasks();

    expect(loadSkillsCalls).toBe(0);
    expect(app.skills.size).toBe(0);
  });

  test('createServerApp closes db when bootstrap fails after db creation', () => {
    const db = createBootstrapDb();
    const boom = new Error('register failed');

    expect(() =>
      createServerApp({
        loadAllSkillsFn: () => new Map(),

        loadConfigFn: () => createConfig(),
        resolveModelsFn: () => {},
        createDbFn: () => db,
        seedDefaultRulesFn: () => {},
        createLoggerFn: () => ({
          logToolCall() {},
        }),
        createServerFn: () => createServerStub(),
        createServerReadinessFn: () => ({
          isReady: () => true,
        }),
        registerMcpHandlersFn: () => {
          throw boom;
        },
      }),
    ).toThrow('register failed');

    expect(db.migrateCalls).toBe(1);
    expect(db.closeCalls).toBe(1);
  });

  test('createServerApp warns when resolveModels rejects unexpectedly', async () => {
    const warnLogs: Array<[string, string | undefined]> = [];

    createServerApp({
      loadAllSkillsFn: () => new Map(),
      loadConfigFn: () => createConfig(),
      resolveModelsFn: async () => {
        throw new Error('boom');
      },
      createDbFn: () => createBootstrapDb(),
      seedDefaultRulesFn: () => {},
      createLoggerFn: () => ({
        logToolCall() {},
      }),
      createServerFn: () => createServerStub(),
      createServerReadinessFn: () => ({
        isReady: () => true,
      }),
      registerMcpHandlersFn: () => {},
      warnLog: (message, detail) => {
        warnLogs.push([message, detail]);
      },
    });

    await flushMicrotasks();
    await flushMicrotasks();

    expect(warnLogs).toContainEqual([
      'Model resolution failed — using configured fallbacks',
      'boom',
    ]);
  });

  test('createServerApp rejects non-blocking enforcer modes without an explicit override', () => {
    const savedOverride = process.env.OKTANAUT_ALLOW_UNSAFE_ENFORCER_MODE;
    const savedNodeEnv = process.env.NODE_ENV;
    const savedBunEnv = process.env.BUN_ENV;
    delete process.env.OKTANAUT_ALLOW_UNSAFE_ENFORCER_MODE;
    process.env.NODE_ENV = 'production';
    process.env.BUN_ENV = 'production';

    try {
      expect(() =>
        createServerApp({
          loadAllSkillsFn: () => new Map(),
  
          loadConfigFn: () => createConfig({ enforcerMode: 'audit' }),
          resolveModelsFn: () => {},
          createDbFn: () => createBootstrapDb(),
          seedDefaultRulesFn: () => {},
          createLoggerFn: () => ({
            logToolCall() {},
          }),
          createServerFn: () => createServerStub(),
          createServerReadinessFn: () => ({
            isReady: () => true,
          }),
          registerMcpHandlersFn: () => {},
        }),
      ).toThrow(
        "Unsafe enforcer mode 'audit' requires OKTANAUT_ALLOW_UNSAFE_ENFORCER_MODE=true outside test or development",
      );
    } finally {
      if (savedOverride === undefined) delete process.env.OKTANAUT_ALLOW_UNSAFE_ENFORCER_MODE;
      else process.env.OKTANAUT_ALLOW_UNSAFE_ENFORCER_MODE = savedOverride;
      if (savedNodeEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = savedNodeEnv;
      if (savedBunEnv === undefined) delete process.env.BUN_ENV;
      else process.env.BUN_ENV = savedBunEnv;
    }
  });

  test('createServerApp warns when an explicit unsafe-enforcer override is enabled', async () => {
    const warnLogs: Array<[string, string | undefined]> = [];
    const savedOverride = process.env.OKTANAUT_ALLOW_UNSAFE_ENFORCER_MODE;
    const savedNodeEnv = process.env.NODE_ENV;
    const savedBunEnv = process.env.BUN_ENV;
    process.env.OKTANAUT_ALLOW_UNSAFE_ENFORCER_MODE = 'true';
    process.env.NODE_ENV = 'production';
    process.env.BUN_ENV = 'production';

    try {
      createServerApp({
        loadAllSkillsFn: () => new Map(),

        loadConfigFn: () => createConfig({ enforcerMode: 'audit' }),
        resolveModelsFn: () => {},
        createDbFn: () => createBootstrapDb(),
        seedDefaultRulesFn: () => {},
        createLoggerFn: () => ({
          logToolCall() {},
        }),
        createServerFn: () => createServerStub(),
        createServerReadinessFn: () => ({
          isReady: () => true,
        }),
        registerMcpHandlersFn: () => {},
        warnLog: (message, detail) => {
          warnLogs.push([message, detail]);
        },
      });

      await flushMicrotasks();

      expect(warnLogs).toContainEqual([
        "SECURITY: Enforcer mode is 'audit' — structural validation non-blocking",
        'Allowed only in test/development or with OKTANAUT_ALLOW_UNSAFE_ENFORCER_MODE=true',
      ]);
    } finally {
      if (savedOverride === undefined) delete process.env.OKTANAUT_ALLOW_UNSAFE_ENFORCER_MODE;
      else process.env.OKTANAUT_ALLOW_UNSAFE_ENFORCER_MODE = savedOverride;
      if (savedNodeEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = savedNodeEnv;
      if (savedBunEnv === undefined) delete process.env.BUN_ENV;
      else process.env.BUN_ENV = savedBunEnv;
    }
  });

  test('startServerApp connects transport and launches integrity check when enabled', async () => {
    const config = createConfig({
      dataManager: {
        refreshThresholds: {
          sdkRepos: 0,
          openapi: 0,
          webCrawl: 0,
          summaries: 0,
        },
        autoRepairOnStartup: true,
        backgroundRefreshEnabled: false,
        healthLogRetention: 100,
      },
    });
    const db = createBootstrapDb();
    const transport = { name: 'stdio' };
    const server = {
      setRequestHandler() {},
      async connect(receivedTransport: unknown) {
        expect(receivedTransport).toBe(transport);
      },
      async close() {},
    } satisfies ServerAppServer;
    const integrityCalls: Array<[BootstrapDb, OktanautConfig]> = [];
    const app: ServerApp<BootstrapDb> = {
      server,
      db,
      config,
      logger: { logToolCall() {} },
      skills: new Map(),
      readiness: { isReady: () => true },
    };

    await startServerApp(app, {
      createTransportFn: () => transport,
      runIntegrityCheckFn: async (receivedDb, receivedConfig) => {
        integrityCalls.push([receivedDb, receivedConfig]);
      },
      shutdownSignals: [],
    });
    await flushMicrotasks();
    await flushMicrotasks();

    expect(integrityCalls).toEqual([[db, config]]);
  });

  test('startServerApp logs integrity failures without rejecting', async () => {
    const errorLogs: Array<[string, string | undefined]> = [];
    const app: ServerApp<BootstrapDb> = {
      server: createServerStub(),
      db: createBootstrapDb(),
      config: createConfig({
        dataManager: {
          refreshThresholds: {
            sdkRepos: 0,
            openapi: 0,
            webCrawl: 0,
            summaries: 0,
          },
          autoRepairOnStartup: true,
          backgroundRefreshEnabled: false,
          healthLogRetention: 100,
        },
      }),
      logger: { logToolCall() {} },
      skills: new Map(),
      readiness: { isReady: () => true },
    };

    await startServerApp(app, {
      createTransportFn: () => ({ name: 'stdio' }),
      runIntegrityCheckFn: async () => {
        throw new Error('integrity failed');
      },
      errorLog: (message, detail) => {
        errorLogs.push([message, detail]);
      },
      shutdownSignals: [],
    });
    await flushMicrotasks();
    await flushMicrotasks();

    expect(errorLogs).toEqual([
      ['Background integrity check failed', 'integrity failed'],
    ]);
  });

  test('startServerApp installs signal handlers that close server and db then exits', async () => {
    const addedSignals: ShutdownSignal[] = [];
    const removedSignals: ShutdownSignal[] = [];
    const handlers = new Map<ShutdownSignal, () => void>();
    const infoLogs: Array<[string, string | undefined]> = [];
    const exits: number[] = [];
    const db = createBootstrapDb();
    let serverCloseCalls = 0;
    const app: ServerApp<BootstrapDb> = {
      server: {
        setRequestHandler() {},
        async connect() {},
        async close() {
          serverCloseCalls += 1;
        },
      },
      db,
      config: createConfig(),
      logger: { logToolCall() {} },
      skills: new Map(),
      readiness: { isReady: () => true },
    };

    await startServerApp(app, {
      createTransportFn: () => ({ name: 'stdio' }),
      shutdownSignals: ['SIGINT', 'SIGTERM'],
      addSignalListener: (signal, handler) => {
        addedSignals.push(signal);
        handlers.set(signal, handler);
      },
      removeSignalListener: (signal) => {
        removedSignals.push(signal);
        handlers.delete(signal);
      },
      infoLog: (message, detail) => {
        infoLogs.push([message, detail]);
      },
      exitProcess: (code) => {
        exits.push(code);
      },
    });

    expect(addedSignals).toEqual(['SIGINT', 'SIGTERM']);

    handlers.get('SIGTERM')?.();
    await flushMicrotasks();
    await flushMicrotasks();

    expect(infoLogs).toEqual([
      ['Received shutdown signal — closing Oktanaut MCP server', 'SIGTERM'],
    ]);
    expect(serverCloseCalls).toBe(1);
    expect(db.closeCalls).toBe(1);
    expect(removedSignals).toEqual(['SIGINT', 'SIGTERM']);
    expect(exits).toEqual([0]);
  });

  test('startServerApp stop is idempotent and does not exit the process', async () => {
    const addedSignals: ShutdownSignal[] = [];
    const removedSignals: ShutdownSignal[] = [];
    const exits: number[] = [];
    const db = createBootstrapDb();
    let serverCloseCalls = 0;
    const app: ServerApp<BootstrapDb> = {
      server: {
        setRequestHandler() {},
        async connect() {},
        async close() {
          serverCloseCalls += 1;
        },
      },
      db,
      config: createConfig(),
      logger: { logToolCall() {} },
      skills: new Map(),
      readiness: { isReady: () => true },
    };

    const runtime = await startServerApp(app, {
      createTransportFn: () => ({ name: 'stdio' }),
      shutdownSignals: ['SIGINT', 'SIGTERM'],
      addSignalListener: (signal) => {
        addedSignals.push(signal);
      },
      removeSignalListener: (signal) => {
        removedSignals.push(signal);
      },
      exitProcess: (code) => {
        exits.push(code);
      },
    });

    await runtime.stop();
    await runtime.stop();

    expect(addedSignals).toEqual(['SIGINT', 'SIGTERM']);
    expect(removedSignals).toEqual(['SIGINT', 'SIGTERM']);
    expect(serverCloseCalls).toBe(1);
    expect(db.closeCalls).toBe(1);
    expect(exits).toEqual([]);
  });

  test('startServerApp waits for background integrity work to settle before closing db', async () => {
    const order: string[] = [];
    let releaseIntegrity: (() => void) | undefined;
    const db = {
      migrateCalls: 0,
      closeCalls: 0,
      migrate() {
        this.migrateCalls += 1;
      },
      close() {
        this.closeCalls += 1;
        order.push('db-close');
      },
      getLastSync() {
        return null;
      },
    } satisfies BootstrapDb & { migrateCalls: number; closeCalls: number };
    const app: ServerApp<typeof db> = {
      server: {
        setRequestHandler() {},
        async connect() {},
        async close() {
          order.push('server-close');
        },
      },
      db,
      config: createConfig({
        dataManager: {
          refreshThresholds: {
            sdkRepos: 0,
            openapi: 0,
            webCrawl: 0,
            summaries: 0,
          },
          autoRepairOnStartup: true,
          backgroundRefreshEnabled: false,
          healthLogRetention: 100,
        },
      }),
      logger: { logToolCall() {} },
      skills: new Map(),
      readiness: { isReady: () => true },
    };

    const runtime = await startServerApp(app, {
      createTransportFn: () => ({ name: 'stdio' }),
      shutdownSignals: [],
      runIntegrityCheckFn: async () => {
        order.push('integrity-start');
        await new Promise<void>((resolve) => {
          releaseIntegrity = () => {
            order.push('integrity-end');
            resolve();
          };
        });
      },
    });

    await flushMicrotasks();
    await flushMicrotasks();

    const stopPromise = runtime.stop().then(() => {
      order.push('stop-done');
    });

    await flushMicrotasks();
    expect(order).toEqual([
      'integrity-start',
      'server-close',
    ]);
    expect(db.closeCalls).toBe(0);

    releaseIntegrity?.();
    await stopPromise;

    expect(order).toEqual([
      'integrity-start',
      'server-close',
      'integrity-end',
      'db-close',
      'stop-done',
    ]);
    expect(db.closeCalls).toBe(1);
  });

  test('startServerApp aborts integrity work during shutdown before closing db', async () => {
    const order: string[] = [];
    const db = {
      migrateCalls: 0,
      closeCalls: 0,
      migrate() {
        this.migrateCalls += 1;
      },
      close() {
        this.closeCalls += 1;
        order.push('db-close');
      },
      getLastSync() {
        return null;
      },
    } satisfies BootstrapDb & { migrateCalls: number; closeCalls: number };
    const app: ServerApp<typeof db> = {
      server: {
        setRequestHandler() {},
        async connect() {},
        async close() {
          order.push('server-close');
        },
      },
      db,
      config: createConfig({
        dataManager: {
          refreshThresholds: {
            sdkRepos: 0,
            openapi: 0,
            webCrawl: 0,
            summaries: 0,
          },
          autoRepairOnStartup: true,
          backgroundRefreshEnabled: false,
          healthLogRetention: 100,
        },
      }),
      logger: { logToolCall() {} },
      skills: new Map(),
      readiness: { isReady: () => true },
    };

    const runtime = await startServerApp(app, {
      createTransportFn: () => ({ name: 'stdio' }),
      shutdownSignals: [],
      runIntegrityCheckFn: async (_db, _config, options) => {
        order.push('integrity-start');
        await new Promise<void>((resolve) => {
          options?.signal?.addEventListener('abort', () => {
            order.push('integrity-abort');
            resolve();
          }, { once: true });
        });
      },
    });

    await flushMicrotasks();
    await flushMicrotasks();
    await runtime.stop();

    expect(order[0]).toBe('integrity-start');
    expect(order).toContain('integrity-abort');
    expect(order).toContain('server-close');
    expect(order.at(-1)).toBe('db-close');
    expect(db.closeCalls).toBe(1);
  });

  test('startServerApp waits for in-progress refresh work before closing db', async () => {
    const order: string[] = [];
    let releaseRefresh: (() => void) | undefined;
    const refreshPromise = new Promise<void>((resolve) => {
      releaseRefresh = () => {
        order.push('refresh-end');
        resolve();
      };
    });
    const db = {
      migrateCalls: 0,
      closeCalls: 0,
      migrate() {
        this.migrateCalls += 1;
      },
      close() {
        this.closeCalls += 1;
        order.push('db-close');
      },
      getLastSync() {
        return null;
      },
    } satisfies BootstrapDb & { migrateCalls: number; closeCalls: number };
    const app: ServerApp<typeof db> = {
      server: {
        setRequestHandler() {},
        async connect() {},
        async close() {
          order.push('server-close');
        },
      },
      db,
      config: createConfig(),
      logger: { logToolCall() {} },
      skills: new Map(),
      readiness: { isReady: () => true },
    };

    const runtime = await startServerApp(app, {
      createTransportFn: () => ({ name: 'stdio' }),
      shutdownSignals: [],
      listRefreshTasksFn: () => [{ name: 'summaries', promise: refreshPromise }],
    });

    const stopPromise = runtime.stop().then(() => {
      order.push('stop-done');
    });

    await flushMicrotasks();
    expect(order).toEqual(['server-close']);
    expect(db.closeCalls).toBe(0);

    releaseRefresh?.();
    await stopPromise;

    expect(order).toEqual([
      'server-close',
      'refresh-end',
      'db-close',
      'stop-done',
    ]);
    expect(db.closeCalls).toBe(1);
  });

  test('startServerApp warns and closes db when background integrity work exceeds shutdown grace', async () => {
    const warnLogs: Array<[string, string | undefined]> = [];
    let scheduledDelay = -1;
    const db = createBootstrapDb();
    let serverCloseCalls = 0;
    const app: ServerApp<BootstrapDb> = {
      server: {
        setRequestHandler() {},
        async connect() {},
        async close() {
          serverCloseCalls += 1;
        },
      },
      db,
      config: createConfig({
        dataManager: {
          refreshThresholds: {
            sdkRepos: 0,
            openapi: 0,
            webCrawl: 0,
            summaries: 0,
          },
          autoRepairOnStartup: true,
          backgroundRefreshEnabled: false,
          healthLogRetention: 100,
        },
      }),
      logger: { logToolCall() {} },
      skills: new Map(),
      readiness: { isReady: () => true },
    };

    const runtime = await startServerApp(app, {
      createTransportFn: () => ({ name: 'stdio' }),
      shutdownSignals: [],
      backgroundDrainTimeoutMs: 25,
      setBackgroundTaskTimeoutFn: (callback, delayMs) => {
        scheduledDelay = delayMs;
        callback();
        return 1;
      },
      clearBackgroundTaskTimeoutFn: () => {},
      runIntegrityCheckFn: async () => {
        await new Promise<void>(() => {});
      },
      warnLog: (message, detail) => {
        warnLogs.push([message, detail]);
      },
    });

    await flushMicrotasks();
    await flushMicrotasks();
    await runtime.stop();

    expect(scheduledDelay).toBe(25);
    expect(serverCloseCalls).toBe(1);
    expect(db.closeCalls).toBe(1);
    expect(warnLogs).toEqual([
      [
        'Background startup task did not finish before shutdown — forcing close',
        'startup integrity check; 25ms grace',
      ],
    ]);
  });

  test('startServerApp warns and closes db when refresh work exceeds shutdown grace', async () => {
    const warnLogs: Array<[string, string | undefined]> = [];
    let scheduledDelay = -1;
    const refreshPromise = new Promise<void>(() => {});
    const db = createBootstrapDb();
    let serverCloseCalls = 0;
    const app: ServerApp<BootstrapDb> = {
      server: {
        setRequestHandler() {},
        async connect() {},
        async close() {
          serverCloseCalls += 1;
        },
      },
      db,
      config: createConfig(),
      logger: { logToolCall() {} },
      skills: new Map(),
      readiness: { isReady: () => true },
    };

    const runtime = await startServerApp(app, {
      createTransportFn: () => ({ name: 'stdio' }),
      shutdownSignals: [],
      listRefreshTasksFn: () => [{ name: 'summaries', promise: refreshPromise }],
      backgroundDrainTimeoutMs: 25,
      setBackgroundTaskTimeoutFn: (callback, delayMs) => {
        scheduledDelay = delayMs;
        callback();
        return 1;
      },
      clearBackgroundTaskTimeoutFn: () => {},
      warnLog: (message, detail) => {
        warnLogs.push([message, detail]);
      },
    });

    await runtime.stop();

    expect(scheduledDelay).toBe(25);
    expect(serverCloseCalls).toBe(1);
    expect(db.closeCalls).toBe(1);
    expect(warnLogs).toEqual([
      [
        'Background refresh task did not finish before shutdown — forcing close',
        'summaries; 25ms grace',
      ],
    ]);
  });
});
