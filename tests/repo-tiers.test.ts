import { expect, test, describe, beforeEach, afterEach } from 'bun:test';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { DB } from '../src/db';
import { seedRepoTiers, getSeededRepoNames } from '../src/seeds/repo-tiers';
import type { TierLevel } from '../src/db';

describe('repo_tiers — schema and CRUD', () => {
  let db: DB;
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = mkdtempSync(join(tmpdir(), 'oktanaut-tier-test-'));
    db = new DB(join(tmpDir, 'test.db'));
    db.migrate();
  });

  afterEach(() => {
    db.close();
    try { rmSync(tmpDir, { recursive: true }); } catch {}
  });

  test('getAllTiers returns empty array on fresh DB', () => {
    expect(db.getAllTiers()).toEqual([]);
  });

  test('setTier inserts a new tier', () => {
    db.setTier('test-repo', 'active');
    const tier = db.getRepoTier('test-repo');
    expect(tier).not.toBeNull();
    expect(tier!.tier).toBe('active');
    expect(tier!.syncIntervalDays).toBe(1);
    expect(tier!.consecutiveEmpty).toBe(0);
  });

  test('setTier maps intervals correctly', () => {
    const cases: Array<[TierLevel, number]> = [
      ['active', 1],
      ['moderate', 3],
      ['low', 7],
      ['frozen', -1],
    ];
    for (const [tier, expectedInterval] of cases) {
      db.setTier(`repo-${tier}`, tier);
      const result = db.getRepoTier(`repo-${tier}`);
      expect(result!.syncIntervalDays).toBe(expectedInterval);
    }
  });

  test('setTier overwrites existing tier', () => {
    db.setTier('repo', 'active');
    db.setTier('repo', 'frozen');
    expect(db.getRepoTier('repo')!.tier).toBe('frozen');
    expect(db.getRepoTier('repo')!.syncIntervalDays).toBe(-1);
  });

  test('getRepoTier returns null for unknown repo', () => {
    expect(db.getRepoTier('nonexistent')).toBeNull();
  });

  test('upsertRepoTier stores lastPushDate', () => {
    db.upsertRepoTier('repo', 'active', 1, '2026-03-24T00:00:00Z');
    const tier = db.getRepoTier('repo');
    expect(tier!.lastPushDate).toBe('2026-03-24T00:00:00Z');
  });

  test('getTierSummary groups by tier', () => {
    db.setTier('a', 'active');
    db.setTier('b', 'active');
    db.setTier('c', 'moderate');
    db.setTier('d', 'frozen');
    const summary = db.getTierSummary();
    expect(summary.find(s => s.tier === 'active')!.count).toBe(2);
    expect(summary.find(s => s.tier === 'moderate')!.count).toBe(1);
    expect(summary.find(s => s.tier === 'frozen')!.count).toBe(1);
  });

  test('CHECK constraint rejects invalid tier value', () => {
    expect(() => {
      db.upsertRepoTier('repo', 'invalid' as TierLevel, 1);
    }).toThrow();
  });
});

describe('repo_tiers — getReposDueForSync', () => {
  let db: DB;
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = mkdtempSync(join(tmpdir(), 'oktanaut-tier-due-'));
    db = new DB(join(tmpDir, 'test.db'));
    db.migrate();
  });

  afterEach(() => {
    db.close();
    try { rmSync(tmpDir, { recursive: true }); } catch {}
  });

  test('returns repos that have never been synced', () => {
    db.setTier('never-synced', 'active');
    const due = db.getReposDueForSync();
    expect(due).toContain('never-synced');
  });

  test('excludes frozen repos', () => {
    db.setTier('frozen-repo', 'frozen');
    const due = db.getReposDueForSync();
    expect(due).not.toContain('frozen-repo');
  });

  test('excludes recently synced active repos', () => {
    db.setTier('recent', 'active');
    db.recordSyncResult('recent', false);
    const due = db.getReposDueForSync();
    expect(due).not.toContain('recent');
  });

  test('includes active repos not synced in 1+ days', () => {
    db.setTier('stale', 'active');
    // Manually set last_synced to 2 days ago
    const twoDaysAgo = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000).toISOString();
    db.recordSyncResult('stale', false);
    // Override last_synced
    const stmt = (db as any).db.prepare('UPDATE repo_tiers SET last_synced = ? WHERE repo_name = ?');
    stmt.run(twoDaysAgo, 'stale');

    const due = db.getReposDueForSync();
    expect(due).toContain('stale');
  });
});

describe('repo_tiers — recordSyncResult', () => {
  let db: DB;
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = mkdtempSync(join(tmpdir(), 'oktanaut-tier-record-'));
    db = new DB(join(tmpDir, 'test.db'));
    db.migrate();
  });

  afterEach(() => {
    db.close();
    try { rmSync(tmpDir, { recursive: true }); } catch {}
  });

  test('increments consecutive_empty when no changes', () => {
    db.setTier('repo', 'active');
    db.recordSyncResult('repo', false);
    expect(db.getRepoTier('repo')!.consecutiveEmpty).toBe(1);
    db.recordSyncResult('repo', false);
    expect(db.getRepoTier('repo')!.consecutiveEmpty).toBe(2);
  });

  test('resets consecutive_empty when changes found', () => {
    db.setTier('repo', 'active');
    db.recordSyncResult('repo', false);
    db.recordSyncResult('repo', false);
    expect(db.getRepoTier('repo')!.consecutiveEmpty).toBe(2);
    db.recordSyncResult('repo', true);
    expect(db.getRepoTier('repo')!.consecutiveEmpty).toBe(0);
  });

  test('sets last_synced timestamp', () => {
    db.setTier('repo', 'active');
    expect(db.getRepoTier('repo')!.lastSynced).toBeNull();
    db.recordSyncResult('repo', false);
    expect(db.getRepoTier('repo')!.lastSynced).not.toBeNull();
  });
});

describe('repo_tiers — autoPromoteDemote', () => {
  let db: DB;
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = mkdtempSync(join(tmpdir(), 'oktanaut-tier-promo-'));
    db = new DB(join(tmpDir, 'test.db'));
    db.migrate();
  });

  afterEach(() => {
    db.close();
    try { rmSync(tmpDir, { recursive: true }); } catch {}
  });

  test('demotes active to moderate after 5 empty syncs', () => {
    db.setTier('repo', 'active');
    for (let i = 0; i < 5; i++) {
      db.recordSyncResult('repo', false);
    }
    const changed = db.autoPromoteDemote();
    expect(changed).toBeGreaterThan(0);
    const tier = db.getRepoTier('repo')!;
    expect(tier.tier).toBe('moderate');
    expect(tier.syncIntervalDays).toBe(3);
    expect(tier.consecutiveEmpty).toBe(1); // reset to 1: prevents re-promotion (!=0) and double-demotion (!=5)
  });

  test('demotes moderate to low after 5 empty syncs', () => {
    db.setTier('repo', 'moderate');
    for (let i = 0; i < 5; i++) {
      db.recordSyncResult('repo', false);
    }
    db.autoPromoteDemote();
    expect(db.getRepoTier('repo')!.tier).toBe('low');
  });

  test('does NOT demote low further', () => {
    db.setTier('repo', 'low');
    for (let i = 0; i < 10; i++) {
      db.recordSyncResult('repo', false);
    }
    db.autoPromoteDemote();
    expect(db.getRepoTier('repo')!.tier).toBe('low');
  });

  test('does NOT auto-promote frozen repos', () => {
    db.setTier('repo', 'frozen');
    db.autoPromoteDemote();
    expect(db.getRepoTier('repo')!.tier).toBe('frozen');
  });

  test('does not demote with fewer than 5 empty syncs', () => {
    db.setTier('repo', 'active');
    for (let i = 0; i < 4; i++) {
      db.recordSyncResult('repo', false);
    }
    db.autoPromoteDemote();
    expect(db.getRepoTier('repo')!.tier).toBe('active');
  });
});

describe('seedRepoTiers', () => {
  let db: DB;
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = mkdtempSync(join(tmpdir(), 'oktanaut-tier-seed-'));
    db = new DB(join(tmpDir, 'test.db'));
    db.migrate();
  });

  afterEach(() => {
    db.close();
    try { rmSync(tmpDir, { recursive: true }); } catch {}
  });

  test('seeds 75 repos', () => {
    const { seeded, skipped } = seedRepoTiers(db);
    expect(seeded).toBe(75);
    expect(skipped).toBe(0);
    expect(db.getAllTiers()).toHaveLength(75);
  });

  test('is idempotent — does not overwrite existing tiers', () => {
    seedRepoTiers(db);
    // Manually override one repo
    db.setTier('okta-sdk-golang', 'low');
    // Re-seed
    const { seeded, skipped } = seedRepoTiers(db);
    expect(seeded).toBe(0);
    expect(skipped).toBe(75);
    // Manual override preserved
    expect(db.getRepoTier('okta-sdk-golang')!.tier).toBe('low');
  });

  test('frozen repos have interval -1', () => {
    seedRepoTiers(db);
    const frozen = db.getAllTiers().filter(t => t.tier === 'frozen');
    expect(frozen.length).toBeGreaterThan(0);
    for (const repo of frozen) {
      expect(repo.syncIntervalDays).toBe(-1);
    }
  });

  test('active repos have interval 1', () => {
    seedRepoTiers(db);
    const active = db.getAllTiers().filter(t => t.tier === 'active');
    expect(active.length).toBeGreaterThan(0);
    for (const repo of active) {
      expect(repo.syncIntervalDays).toBe(1);
    }
  });

  test('getSeededRepoNames returns all 75 names', () => {
    const names = getSeededRepoNames();
    expect(names).toHaveLength(75);
    expect(names).toContain('okta-sdk-golang');
    expect(names).toContain('terraform-provider-okta');
    expect(names).toContain('samples-python-flask');
  });

  test('tier distribution matches expected counts', () => {
    seedRepoTiers(db);
    const summary = db.getTierSummary();
    const counts: Record<string, number> = {};
    for (const row of summary) counts[row.tier] = row.count;
    expect(counts['active']).toBe(22);
    expect(counts['moderate']).toBe(20);
    expect(counts['low']).toBe(23);
    expect(counts['frozen']).toBe(10);
  });
});
