/**
 * Shared platform display name utilities for seed files.
 * Single source of truth for platform ID → human name mapping.
 */

export const PLATFORM_OIE = 'platform:oie';
export const PLATFORM_CLASSIC = 'platform:classic';

/**
 * Returns the short display name for a platform ID.
 * e.g. 'platform:oie' → 'OIE', 'platform:classic' → 'Classic'
 */
export function platformName(platformId: string): string {
  return platformId === PLATFORM_OIE ? 'OIE' : 'Classic';
}

/**
 * Returns the long display name for a platform ID.
 * e.g. 'platform:oie' → 'OIE' (same), 'platform:classic' → 'Classic Engine'
 */
export function platformNameLong(platformId: string): string {
  return platformId === PLATFORM_OIE ? 'OIE' : 'Classic Engine';
}
