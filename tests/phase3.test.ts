import { expect, test, describe, beforeEach, afterEach } from 'bun:test';
import {
  SDK_EDGE_DECAY_TARGET_CONFIDENCE,
  SDK_EDGE_DECAY_WINDOW_MS,
} from '../src/config';
import { DB } from '../src/db';
import { readFileSync, existsSync } from 'fs';
import { join } from 'path';

describe('Phase 3: npm packaging', () => {
  test('package.json has required distribution fields', () => {
    const pkg = JSON.parse(readFileSync('./package.json', 'utf-8'));
    expect(pkg.name).toBe('oktanaut');
    expect(pkg.description).toBeTruthy();
    expect(pkg.license).toBe('MIT');
    expect(pkg.bin?.oktanaut).toBeTruthy();
    expect(pkg.files).toContain('src/');
    expect(pkg.files).toContain('hosts/');
    expect(pkg.scripts?.prepublishOnly).toBeTruthy();
  });

  test('.npmignore exists', () => {
    expect(existsSync('./.npmignore')).toBe(true);
    const content = readFileSync('./.npmignore', 'utf-8');
    expect(content).toContain('tests/');
    expect(content).toContain('*.db');
  });

  test('README.md exists with key sections', () => {
    expect(existsSync('./README.md')).toBe(true);
    const content = readFileSync('./README.md', 'utf-8');
    expect(content.toLowerCase()).toContain('oktanaut');
    expect(content.toLowerCase()).toContain('setup');
    expect(content.toLowerCase()).toContain('index');
    expect(content.toLowerCase()).toContain('claude code');
  });
});

describe('Phase 3: Kaizen self-healing', () => {
  let db: DB;
  beforeEach(() => { db = new DB(':memory:'); db.migrate(); });
  afterEach(() => { db.close(); });

  test('confidence decay query targets old low-confidence sdk edges', () => {
    const oldDate = new Date(Date.now() - (SDK_EDGE_DECAY_WINDOW_MS + 20 * 24 * 60 * 60 * 1000)).toISOString();
    db.upsertNode({ id: 'old-from', type: 'sdk_method', name: 'OldMethod', source: 'sdk', indexed_at: oldDate });
    db.upsertNode({ id: 'old-to', type: 'endpoint', name: 'OldEndpoint', source: 'openapi', indexed_at: oldDate });
    db.upsertEdge({ from_id: 'old-from', to_id: 'old-to', relationship: 'IMPLEMENTED_BY', confidence: SDK_EDGE_DECAY_TARGET_CONFIDENCE, source: 'sdk', detected_at: oldDate });

    const cutoff = new Date(Date.now() - SDK_EDGE_DECAY_WINDOW_MS).toISOString();
    const decayTargets = db.queryAll<{ from_id: string; confidence: number }>(
      `SELECT from_id, confidence FROM edges WHERE source = 'sdk' AND confidence = ? AND detected_at < ?`,
      [SDK_EDGE_DECAY_TARGET_CONFIDENCE, cutoff]
    );
    expect(decayTargets.length).toBeGreaterThan(0);
    expect(decayTargets[0].confidence).toBe(SDK_EDGE_DECAY_TARGET_CONFIDENCE);
  });

  test('orphan detection query counts nodes without edges', () => {
    // Insert an orphan node (no edges)
    db.upsertNode({ id: 'orphan-node', type: 'endpoint', name: 'Orphan', source: 'openapi', indexed_at: new Date().toISOString() });

    const orphanCount = db.queryAll<{ count: number }>(
      `SELECT COUNT(*) as count FROM nodes n WHERE NOT EXISTS (SELECT 1 FROM edges e WHERE e.from_id = n.id OR e.to_id = n.id)`
    );
    expect(orphanCount[0].count).toBeGreaterThan(0);
  });

  test('flagStaleEdge records stale edges correctly', () => {
    db.upsertNode({ id: 'fn', type: 'sdk_method', name: 'F', source: 'sdk', indexed_at: new Date().toISOString() });
    db.upsertNode({ id: 'tn', type: 'endpoint', name: 'T', source: 'openapi', indexed_at: new Date().toISOString() });
    db.upsertEdge({ from_id: 'fn', to_id: 'tn', relationship: 'IMPLEMENTED_BY', confidence: 0.9, source: 'sdk', detected_at: new Date().toISOString() });

    db.flagStaleEdge('fn', 'tn', 'IMPLEMENTED_BY', 'url_404');

    const staleCount = db.getStaleEdgesCount();
    expect(staleCount).toBe(1);
  });

  test('confidence update query works', () => {
    db.upsertNode({ id: 'cn1', type: 'sdk_method', name: 'C1', source: 'sdk', indexed_at: new Date().toISOString() });
    db.upsertNode({ id: 'cn2', type: 'endpoint', name: 'C2', source: 'openapi', indexed_at: new Date().toISOString() });
    db.upsertEdge({ from_id: 'cn1', to_id: 'cn2', relationship: 'IMPLEMENTED_BY', confidence: 0.75, source: 'sdk', detected_at: new Date().toISOString() });

    // Apply confidence decay
    db.queryAll(
      `UPDATE edges SET confidence = MAX(0.0, confidence - 0.10) WHERE from_id = ? AND to_id = ? AND relationship = ?`,
      ['cn1', 'cn2', 'IMPLEMENTED_BY']
    );

    const updated = db.queryAll<{ confidence: number }>('SELECT confidence FROM edges WHERE from_id = ?', ['cn1']);
    expect(updated[0].confidence).toBeCloseTo(0.65, 2);
  });

  test('sync module exports runSync', async () => {
    const { runSync } = await import('../src/sync');
    expect(typeof runSync).toBe('function');
  });
});
