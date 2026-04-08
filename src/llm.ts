import type { OktanautConfig } from './config';
import { getModelPricing, errorMessage } from './config';
import type { DB } from './db';
import { log } from './log';

// ============================================================================
// Types
// ============================================================================

export type TaskType = 'summarize' | 'extract-edges' | 'extract-patterns' | 'classify' | 'enforce';

export type CircuitBreakerState = 'closed' | 'open' | 'half-open';

// ============================================================================
// Semaphore for request queue
// ============================================================================

class Semaphore {
  private availableSlots: number;
  private waitingQueue: Array<() => void> = [];

  constructor(maxConcurrent: number) {
    this.availableSlots = maxConcurrent;
  }

  async acquire(): Promise<void> {
    if (this.availableSlots > 0) {
      this.availableSlots--;
      return;
    }

    return new Promise((resolve) => {
      this.waitingQueue.push(() => {
        this.availableSlots--;
        resolve();
      });
    });
  }

  release(): void {
    this.availableSlots++;
    const waiting = this.waitingQueue.shift();
    if (waiting) {
      waiting();
    }
  }
}

// ============================================================================
// Circuit breaker state management
// ============================================================================

interface CircuitBreakerConfig {
  failureThreshold: number; // 5 failures
  failureWindow: number; // 60 seconds in ms
  pauseDuration: number; // 30 seconds in ms
}

class CircuitBreaker {
  private state: CircuitBreakerState = 'closed';
  private failures: number[] = []; // timestamps of recent failures
  private pauseUntil: number = 0; // time when pause ends
  private config: CircuitBreakerConfig;

  constructor(config: CircuitBreakerConfig) {
    this.config = config;
  }

  recordFailure(): void {
    const now = Date.now();
    this.failures.push(now);

    // Remove failures outside the window
    this.failures = this.failures.filter((ts) => now - ts < this.config.failureWindow);

    // If enough failures, open the circuit
    if (this.failures.length >= this.config.failureThreshold) {
      this.state = 'open';
      this.pauseUntil = now + this.config.pauseDuration;
    }
  }

  recordSuccess(): void {
    this.failures = [];
    if (this.state === 'half-open') {
      this.state = 'closed';
    }
  }

  getState(): CircuitBreakerState {
    const now = Date.now();

    // If pause duration has elapsed, try half-open
    if (this.state === 'open' && now >= this.pauseUntil) {
      this.state = 'half-open';
    }

    return this.state;
  }

  isBlocked(): boolean {
    return this.getState() === 'open';
  }

  timeUntilRetry(): number {
    if (this.getState() !== 'open') return 0;
    return Math.max(0, this.pauseUntil - Date.now());
  }
}

// ============================================================================
// Request queue with priority
// ============================================================================

interface QueuedRequest<T> {
  fn: () => Promise<T>;
  priority: 'high' | 'low';
  resolve: (value: T) => void;
  reject: (reason?: unknown) => void;
}

class LLMRequestQueue {
  private semaphore: Semaphore;
  private circuitBreaker: CircuitBreaker;
  private queue: QueuedRequest<unknown>[] = [];
  private processing: boolean = false;
  private resumeTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(maxConcurrent: number = 3) {
    this.semaphore = new Semaphore(maxConcurrent);
    this.circuitBreaker = new CircuitBreaker({
      failureThreshold: 5,
      failureWindow: 60_000, // 60 seconds
      pauseDuration: 30_000, // 30 seconds
    });
  }

  async enqueue<T>(fn: () => Promise<T>, priority: 'high' | 'low' = 'high'): Promise<T> {
    return new Promise((resolve, reject) => {
      const request: QueuedRequest<T> = { fn, priority, resolve, reject };

      // High priority goes to front of queue, low priority to back
      if (priority === 'high') {
        this.queue.unshift(request as QueuedRequest<unknown>);
      } else {
        this.queue.push(request as QueuedRequest<unknown>);
      }

      this.processQueue();
    });
  }

  private processQueue(): void {
    if (this.processing || this.queue.length === 0) {
      return;
    }

    this.processing = true;

    // Process one item at a time from the queue
    const processNext = async (): Promise<void> => {
      if (this.queue.length === 0) {
        this.processing = false;
        if (this.resumeTimer) {
          clearTimeout(this.resumeTimer);
          this.resumeTimer = null;
        }
        return;
      }

      const request = this.queue.shift();
      if (!request) {
        this.processing = false;
        return;
      }

      // Check circuit breaker
      if (this.circuitBreaker.isBlocked()) {
        // Put request back — don't lose it while circuit breaker is open
        this.queue.unshift(request);
        this.processing = false;
        this.scheduleResume();
        return;
      }

      // Acquire semaphore slot
      await this.semaphore.acquire();

      try {
        const result = await request.fn();
        this.circuitBreaker.recordSuccess();
        request.resolve(result);
      } catch (err: unknown) {
        this.circuitBreaker.recordFailure();
        request.reject(err);
      } finally {
        this.semaphore.release();
        void processNext();
      }
    };

    void processNext();
  }

  private scheduleResume(): void {
    if (this.resumeTimer || this.queue.length === 0) return;

    const delayMs = Math.max(1, this.circuitBreaker.timeUntilRetry());
    this.resumeTimer = setTimeout(() => {
      this.resumeTimer = null;
      this.processQueue();
    }, delayMs);
  }

  getCircuitBreakerState(): CircuitBreakerState {
    return this.circuitBreaker.getState();
  }

  getQueueLength(): number {
    return this.queue.length;
  }
}

// Global queue instance
const llmQueue = new LLMRequestQueue(3);

// Pricing is now in config.ts via MODEL_PRICING + getModelPricing()

// ============================================================================
// Public API
// ============================================================================

/**
 * Get the model string for a given task type from config
 */
export function modelFor(config: OktanautConfig, task: TaskType): string {
  switch (task) {
    case 'summarize':        return config.models.summarize;
    case 'extract-edges':    return config.models.extractEdges;
    case 'extract-patterns': return config.models.extractPatterns;
    case 'classify':         return config.models.classify;
    case 'enforce':          return config.models.classify; // enforce uses classify model
  }
}

/**
 * Calculate estimated cost in USD from token counts and model name.
 * Uses config-driven pricing with alias resolution — any model name variant works.
 */
export function estimateCost(inputTokens: number, outputTokens: number, model: string): number {
  const pricing = getModelPricing(model);
  if (!pricing) return 0;
  return (inputTokens / 1_000_000) * pricing.inputPerM + (outputTokens / 1_000_000) * pricing.outputPerM;
}

/**
 * Fire-and-forget usage logging — never throws
 */
export function logUsage(
  db: DB,
  task: TaskType,
  model: string,
  inputTok: number,
  outputTok: number,
  costUsd: number,
  syncType?: string
): void {
  try {
    db.logLLMUsage(task, model, inputTok, outputTok, costUsd, syncType);
  } catch (err: unknown) {
    // Never throw — usage logging is best-effort, but log for debugging
    log.warn('LLM usage logging error', errorMessage(err));
  }
}

/**
 * Estimate total cost for a planned sync run without making any API calls
 */
export function estimateSyncCost(
  config: OktanautConfig,
  unsummarisedNodes: number,
  reposToExtract: number,
  patternUrls: number
): { breakdown: Record<TaskType, number>; totalUsd: number } {
  // Approximate token usage per call type (from observed averages)
  const AVG_SUMMARIZE_IN = 300;
  const AVG_SUMMARIZE_OUT = 50;
  const AVG_EXTRACT_EDGES_IN = 1500;
  const AVG_EXTRACT_EDGES_OUT = 400;
  const AVG_EXTRACT_PATTERNS_IN = 1200;
  const AVG_EXTRACT_PATTERNS_OUT = 300;
  const README_CALLS_PER_REPO = 3; // readme + changelog + migration

  const summarizeCost = estimateCost(
    unsummarisedNodes * AVG_SUMMARIZE_IN,
    unsummarisedNodes * AVG_SUMMARIZE_OUT,
    config.models.summarize
  );

  const extractEdgesCost = estimateCost(
    reposToExtract * README_CALLS_PER_REPO * AVG_EXTRACT_EDGES_IN,
    reposToExtract * README_CALLS_PER_REPO * AVG_EXTRACT_EDGES_OUT,
    config.models.extractEdges
  );

  const extractPatternsCost = estimateCost(
    patternUrls * AVG_EXTRACT_PATTERNS_IN,
    patternUrls * AVG_EXTRACT_PATTERNS_OUT,
    config.models.extractPatterns
  );

  const breakdown: Record<TaskType, number> = {
    'summarize': summarizeCost,
    'extract-edges': extractEdgesCost,
    'extract-patterns': extractPatternsCost,
    'classify': 0, // classify is per-query, not sync
    'enforce': 0, // enforce is per-tool-call, not sync
  };

  const totalUsd = summarizeCost + extractEdgesCost + extractPatternsCost;

  return { breakdown, totalUsd };
}

// ============================================================================
// Exponential backoff with jitter
// ============================================================================

/**
 * Check if an error is retryable (429 rate limit or 529 overloaded)
 */
function isRetryableError(err: unknown): boolean {
  if (err instanceof Error) {
    const message = err.message.toLowerCase();
    return message.includes('429') || message.includes('rate_limit') || message.includes('529') || message.includes('overload');
  }
  return false;
}

/**
 * Calculate exponential backoff with jitter: 2^n * 1000 + random jitter (0-1000ms), max 32s
 */
function calculateBackoff(attempt: number): number {
  const base = Math.min(Math.pow(2, attempt) * 1000, 32_000); // cap at 32s
  const jitter = Math.random() * 1000; // 0-1000ms random jitter
  return base + jitter;
}

/**
 * Retry a function with exponential backoff on retryable errors
 */
export async function withRetry<T>(
  fn: () => Promise<T>,
  maxRetries: number = 3
): Promise<T> {
  let lastErr: unknown;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      return await fn();
    } catch (err: unknown) {
      lastErr = err;

      // Only retry on retryable errors
      if (!isRetryableError(err)) {
        throw err;
      }

      // Don't backoff on the last attempt
      if (attempt < maxRetries) {
        const delayMs = calculateBackoff(attempt);
        await new Promise((resolve) => setTimeout(resolve, delayMs));
      }
    }
  }

  throw lastErr;
}

// ============================================================================
// Queue public API
// ============================================================================

/**
 * Queue an LLM call with optional priority (high priority skips ahead of low priority)
 * @param fn Function that returns a Promise
 * @param priority 'high' (default) for tool queries, 'low' for sync/indexing
 */
export async function queueLLMCall<T>(
  fn: () => Promise<T>,
  priority: 'high' | 'low' = 'high'
): Promise<T> {
  return llmQueue.enqueue(fn, priority);
}

/**
 * Get the current circuit breaker state for monitoring
 */
export function getCircuitBreakerState(): CircuitBreakerState {
  return llmQueue.getCircuitBreakerState();
}

/**
 * Get the current queue length for monitoring
 */
export function getLLMQueueLength(): number {
  return llmQueue.getQueueLength();
}
