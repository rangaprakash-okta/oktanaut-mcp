import { appendFileSync, mkdirSync } from 'fs';
import { dirname } from 'path';

// ============================================================================
// Types
// ============================================================================

export interface ToolCallLog {
  ts: string; // ISO timestamp
  tool: string;
  input: string;
  edges_found?: number;
  verdict?: string;
  duration_ms: number;
}

export interface SyncLog {
  ts: string;
  type: 'full' | 'incremental' | 'crawl';
  duration_ms?: number;
  repos?: number;
  changed?: number;
  nodes_added?: number;
  edges_added?: number;
  parity_gaps?: number;
  errors?: string[];
}

// ============================================================================
// Analytics Logger — synchronous NDJSON file output
// ============================================================================

export class Logger {
  private logPath: string | null;

  constructor(logPath: string, enabled = true) {
    if (enabled) {
      try {
        mkdirSync(dirname(logPath), { recursive: true });
        this.logPath = logPath;
      } catch (err) {
        console.error('[logger] Failed to create log directory:', err);
        // Degrade gracefully — disable file logging
        this.logPath = null;
      }
    } else {
      this.logPath = null;
    }
  }

  private write(entry: Record<string, unknown>): void {
    if (!this.logPath) return;
    try {
      appendFileSync(this.logPath, `${JSON.stringify(entry)}\n`);
    } catch (err) {
      console.error('[logger] Log write failed:', err);
    }
  }

  logToolCall(entry: Omit<ToolCallLog, 'ts'>): void {
    this.write({
      ts: new Date().toISOString(),
      ...entry,
    });
  }

  logSync(entry: Omit<SyncLog, 'ts'>): void {
    this.write({
      ts: new Date().toISOString(),
      ...entry,
    });
  }
}
