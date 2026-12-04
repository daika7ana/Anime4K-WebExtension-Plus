import type { PerformanceTier, RestorePolicy } from '@/types';

/**
 * Initialization attribute marker
 * Used to mark video elements that have been initialized
 */
export const ANIME4K_APPLIED_ATTR = 'data-anime4k-applied';

/**
 * Button class name
 * CSS class name used to identify the enhancement button
 */
export const ANIME4K_BUTTON_CLASS = 'anime4k-button';

/** Performance tiers ordered lightest → heaviest (single source of truth). */
export const PERFORMANCE_TIERS = [
  'performance',
  'balanced',
  'quality',
  'ultra',
] as const satisfies readonly PerformanceTier[];

/** Deterministic fallback used when no tier satisfies the budget policy. */
export const FALLBACK_PERFORMANCE_TIER: PerformanceTier = 'performance';

/** Product default restore-pass policy. */
export const DEFAULT_RESTORE_POLICY: RestorePolicy = 'gate';

/** Valid target-resolution setting ids (single source of truth). */
export const RESOLUTION_SETTINGS = [
  'x2',
  'x4',
  'x8',
  '720p',
  '1080p',
  '2k',
  '4k',
  'native',
  'display',
] as const;