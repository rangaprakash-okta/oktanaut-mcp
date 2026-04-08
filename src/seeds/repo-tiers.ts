import type { DB, TierLevel } from '../db';
import { TIER_SYNC_INTERVALS } from '../config';

/**
 * Tier assignment criteria (seeded from GitHub pushed_at as of 2026-03-24):
 *
 *   active   (daily)    — pushed in last 30 days
 *   moderate (3-day)    — pushed in last 90 days
 *   low      (weekly)   — pushed in last 365 days, not archived
 *   frozen   (never)    — archived on GitHub (archived: true). Deprecated-but-not-archived
 *                         repos stay in low — they may still get security patches.
 *
 * After initial seeding, autoPromoteDemote() adjusts tiers based on actual sync results.
 */

interface RepoSeed {
  name: string;
  tier: TierLevel;
  lastPush: string;    // ISO date from GitHub API
  archived: boolean;
}

// Data gathered via `gh api repos/okta/{name}` on 2026-03-24
const REPO_SEEDS: RepoSeed[] = [
  // ── Active (pushed in last 30 days) ────────────────────────────────
  { name: 'okta-angular',                tier: 'active',   lastPush: '2026-03-20T12:31:12Z', archived: false },
  { name: 'okta-client-javascript',      tier: 'active',   lastPush: '2026-03-24T02:33:10Z', archived: false },
  { name: 'okta-client-python',          tier: 'active',   lastPush: '2026-03-10T17:58:37Z', archived: false },
  { name: 'okta-developer-docs',         tier: 'active',   lastPush: '2026-03-24T06:03:02Z', archived: false },
  { name: 'okta-governance-sdk-golang',  tier: 'active',   lastPush: '2026-03-17T09:01:27Z', archived: false },
  { name: 'okta-jwt-verifier-golang',    tier: 'active',   lastPush: '2026-03-12T08:32:48Z', archived: false },
  { name: 'okta-jwt-verifier-java',      tier: 'active',   lastPush: '2026-03-23T13:52:35Z', archived: false },
  { name: 'okta-mobile-kotlin',          tier: 'active',   lastPush: '2026-03-19T23:26:48Z', archived: false },
  { name: 'okta-react',                  tier: 'active',   lastPush: '2026-03-16T13:36:47Z', archived: false },
  { name: 'okta-sdk-dotnet',             tier: 'active',   lastPush: '2026-03-18T10:27:59Z', archived: false },
  { name: 'okta-sdk-golang',             tier: 'active',   lastPush: '2026-03-24T11:11:02Z', archived: false },
  { name: 'okta-sdk-java',               tier: 'active',   lastPush: '2026-03-13T13:09:28Z', archived: false },
  { name: 'okta-sdk-nodejs',             tier: 'active',   lastPush: '2026-03-21T10:29:34Z', archived: false },
  { name: 'okta-sdk-python',             tier: 'active',   lastPush: '2026-03-19T20:49:51Z', archived: false },
  { name: 'okta-signin-widget',          tier: 'active',   lastPush: '2026-03-24T05:48:39Z', archived: false },
  { name: 'okta-vue',                    tier: 'active',   lastPush: '2026-03-16T13:37:45Z', archived: false },
  { name: 'terraform-provider-okta',     tier: 'active',   lastPush: '2026-03-24T09:05:28Z', archived: false },
  // New repos — active
  { name: 'okta-mcp-server',             tier: 'active',   lastPush: '2026-03-16T20:13:04Z', archived: false },
  { name: 'okta-management-openapi-spec', tier: 'active',  lastPush: '2026-03-23T04:44:03Z', archived: false },
  { name: 'terraform-provider-oktapam',  tier: 'active',   lastPush: '2026-03-20T17:20:31Z', archived: false },
  { name: 'customer-detections',         tier: 'active',   lastPush: '2026-03-11T02:32:40Z', archived: false },
  { name: 'workflows-templates',         tier: 'active',   lastPush: '2026-03-10T14:46:59Z', archived: false },

  // ── Moderate (pushed 30–90 days ago) ───────────────────────────────
  { name: 'okta-aspnet',                 tier: 'moderate', lastPush: '2026-02-19T06:40:42Z', archived: false },
  { name: 'okta-auth-js',               tier: 'moderate', lastPush: '2026-03-09T16:39:05Z', archived: false },
  { name: 'okta-auth-swift',            tier: 'moderate', lastPush: '2026-01-23T19:30:42Z', archived: false },
  { name: 'okta-devices-kotlin',        tier: 'moderate', lastPush: '2026-01-23T18:02:11Z', archived: false },
  { name: 'okta-idx-dotnet',            tier: 'moderate', lastPush: '2026-02-26T23:06:02Z', archived: false },
  { name: 'okta-jwt-verifier-python',   tier: 'moderate', lastPush: '2026-01-30T06:29:42Z', archived: false },
  { name: 'okta-mobile-swift',          tier: 'moderate', lastPush: '2026-01-22T21:39:15Z', archived: false },
  { name: 'okta-oidc-middleware',        tier: 'moderate', lastPush: '2026-02-19T13:27:48Z', archived: false },
  { name: 'okta-spring-boot',           tier: 'moderate', lastPush: '2026-02-25T06:15:36Z', archived: false },
  { name: 'samples-java-spring',        tier: 'moderate', lastPush: '2026-02-04T18:39:41Z', archived: false },
  { name: 'samples-js-angular',         tier: 'moderate', lastPush: '2026-01-09T13:58:46Z', archived: false },
  { name: 'samples-js-vue',             tier: 'moderate', lastPush: '2026-02-04T18:44:16Z', archived: false },
  { name: 'samples-ios',                tier: 'moderate', lastPush: '2026-01-21T18:18:17Z', archived: false },
  // New repos — moderate
  { name: 'okta-aws-cli',               tier: 'moderate', lastPush: '2026-02-27T08:35:43Z', archived: false },
  { name: 'okta-cli',                   tier: 'moderate', lastPush: '2026-02-27T18:23:14Z', archived: false },
  { name: 'okta-commons-java',          tier: 'moderate', lastPush: '2026-01-30T20:53:35Z', archived: false },
  { name: 'okta-powershell-cli',        tier: 'moderate', lastPush: '2026-01-20T09:00:05Z', archived: false },
  { name: 'okta-utils-swift',           tier: 'moderate', lastPush: '2026-02-09T18:02:07Z', archived: false },
  { name: 'okta-pki',                   tier: 'moderate', lastPush: '2026-02-20T22:26:15Z', archived: false },
  { name: 'okta-help',                  tier: 'moderate', lastPush: '2026-01-21T23:05:00Z', archived: false },

  // ── Low (pushed 90–365 days ago, not archived) ─────────────────────
  { name: 'okta-auth-dotnet',           tier: 'low',      lastPush: '2025-12-05T07:20:58Z', archived: false },
  { name: 'okta-auth-java',             tier: 'low',      lastPush: '2026-01-06T10:52:08Z', archived: false },
  { name: 'okta-devices-swift',         tier: 'low',      lastPush: '2026-01-12T16:28:57Z', archived: false },
  { name: 'okta-hooks-sdk-java',        tier: 'low',      lastPush: '2025-09-29T19:24:09Z', archived: false },
  { name: 'okta-idx-android',           tier: 'low',      lastPush: '2025-12-15T23:33:57Z', archived: false }, // deprecated but not archived — auto-demotion handles sync frequency
  { name: 'okta-idx-java',              tier: 'low',      lastPush: '2025-12-11T22:46:32Z', archived: false },
  { name: 'okta-jwt-verifier-js',       tier: 'low',      lastPush: '2025-09-03T14:02:10Z', archived: false },
  { name: 'okta-react-native',          tier: 'low',      lastPush: '2025-12-17T15:42:35Z', archived: false },
  { name: 'okta-sdk-swift',             tier: 'low',      lastPush: '2025-11-28T05:27:10Z', archived: false },
  { name: 'samples-android',            tier: 'low',      lastPush: '2025-12-16T18:55:00Z', archived: false },
  { name: 'samples-blazor',             tier: 'low',      lastPush: '2025-08-28T05:23:05Z', archived: false },
  { name: 'samples-js-react',           tier: 'low',      lastPush: '2025-08-26T16:11:36Z', archived: false },
  { name: 'samples-js-react-native',    tier: 'low',      lastPush: '2025-12-05T10:55:43Z', archived: false },
  { name: 'samples-nodejs-express-4',   tier: 'low',      lastPush: '2025-01-16T20:53:44Z', archived: false },
  { name: 'samples-xamarin',            tier: 'low',      lastPush: '2025-08-24T07:38:50Z', archived: false },
  // New repos — low/niche
  { name: 'okta-cli-client',            tier: 'low',      lastPush: '2025-08-21T15:40:14Z', archived: false },
  { name: 'okta-sdk-abstractions-dotnet', tier: 'low',    lastPush: '2025-12-19T16:55:49Z', archived: false },
  { name: 'okta-java-parent',           tier: 'low',      lastPush: '2025-10-20T21:14:46Z', archived: false },
  { name: 'okta-oidc-tck',              tier: 'low',      lastPush: '2025-08-08T07:18:44Z', archived: false },
  { name: 'okta-oidc-xamarin',          tier: 'low',      lastPush: '2025-09-29T05:47:40Z', archived: false },
  { name: 'okta-ocsf-syslog',           tier: 'low',      lastPush: '2023-08-17T20:42:31Z', archived: false },
  { name: 'okta-ios-jwt',               tier: 'low',      lastPush: '2024-08-05T18:18:54Z', archived: false },

  // ── Frozen (archived or deprecated — never sync) ───────────────────
  { name: 'okta-idx-swift',             tier: 'frozen',   lastPush: '2025-08-15T22:56:57Z', archived: true },
  { name: 'okta-oidc-android',          tier: 'low',      lastPush: '2025-08-19T17:56:06Z', archived: false }, // deprecated but not archived — auto-demotion handles sync frequency
  { name: 'samples-aspnet',             tier: 'frozen',   lastPush: '2025-05-15T08:47:06Z', archived: true },
  { name: 'samples-aspnet-webforms',    tier: 'frozen',   lastPush: '2025-05-15T08:47:35Z', archived: true },
  { name: 'samples-aspnetcore',         tier: 'frozen',   lastPush: '2025-05-15T08:46:16Z', archived: true },
  { name: 'samples-golang',             tier: 'frozen',   lastPush: '2024-03-08T15:27:20Z', archived: true },
  { name: 'samples-java-micronaut',     tier: 'frozen',   lastPush: '2025-02-19T16:00:55Z', archived: true },
  { name: 'samples-java-servlet',       tier: 'frozen',   lastPush: '2025-02-19T16:00:35Z', archived: true },
  { name: 'samples-js-angular-1',       tier: 'frozen',   lastPush: '2020-08-12T18:53:23Z', archived: true },
  { name: 'samples-php',                tier: 'frozen',   lastPush: '2022-12-05T05:16:47Z', archived: true },
  { name: 'samples-python-flask',       tier: 'frozen',   lastPush: '2024-03-18T20:33:22Z', archived: true },
];

const INTERVAL_MAP = TIER_SYNC_INTERVALS;

/**
 * Seed repo_tiers table with initial tier assignments.
 * Uses ON CONFLICT to avoid overwriting manual tier overrides.
 */
export function seedRepoTiers(db: DB): { seeded: number; skipped: number } {
  let seeded = 0;
  let skipped = 0;

  // All-or-nothing: if seeding fails mid-way, nothing is committed
  db.transaction(() => {
    for (const repo of REPO_SEEDS) {
      if (db.getRepoTier(repo.name)) {
        skipped++;
      } else {
        db.upsertRepoTier(repo.name, repo.tier, INTERVAL_MAP[repo.tier], repo.lastPush);
        seeded++;
      }
    }
  });

  return { seeded, skipped };
}

/**
 * Get the list of all repo names from the seed data.
 * Useful for checking if a local repo is known.
 */
export function getSeededRepoNames(): string[] {
  return REPO_SEEDS.map(r => r.name);
}
