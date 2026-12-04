/**
 * Settings management module
 * Handles read/write operations for storage.sync (cross-device sync) and storage.local (local storage)
 */

import type {
  Anime4KWebExtSettings,
  SyncedSettings,
  LocalSettings,
  EnhancementMode,
  BuiltInMode,
  CustomMode,
  EnhancementEffect,
  PerformanceTier,
  DiagnosticsDetailMode,
  RestorePolicy,
} from '../types';
import { DEFAULT_RESTORE_POLICY } from '@/constants';
import { resolveEffectChain } from './effect-chain-templates';
import {
  DEFAULT_COLOR_GRADING,
  isPerformanceTier,
  isValidResolutionSetting,
  sanitizeColorGrading,
  sanitizeCustomModes,
  sanitizeWhitelist,
  toCanonicalEffect,
  validateGPUBenchmarkResult,
} from './validation';

// ===== Settings Cache =====
let cachedSettings: Anime4KWebExtSettings | null = null;
let cacheTimestamp = 0;
let cacheVersion = 0;
let inflightSettingsRead: Promise<Anime4KWebExtSettings> | null = null;
const SETTINGS_CACHE_TTL = 2000; // 2-second TTL

function invalidateCache(): void {
  cachedSettings = null;
  cacheTimestamp = 0;
  cacheVersion++;
  inflightSettingsRead = null;
}

// Automatically invalidate cache when storage changes
chrome.storage.onChanged.addListener(() => {
  invalidateCache();
});

// ===== Built-in Mode Definitions =====
export const BUILTIN_MODES: BuiltInMode[] = [
  { id: 'builtin-mode-a', baseMode: 'A', name: 'Mode A', isBuiltIn: true },
  { id: 'builtin-mode-b', baseMode: 'B', name: 'Mode B', isBuiltIn: true },
  { id: 'builtin-mode-c', baseMode: 'C', name: 'Mode C', isBuiltIn: true },
  { id: 'builtin-mode-aa', baseMode: 'A+A', name: 'Mode A+A', isBuiltIn: true },
  { id: 'builtin-mode-bb', baseMode: 'B+B', name: 'Mode B+B', isBuiltIn: true },
  { id: 'builtin-mode-ca', baseMode: 'C+A', name: 'Mode C+A', isBuiltIn: true },
];

// ===== Default Settings =====
export const DEFAULT_SYNCED_SETTINGS: SyncedSettings = {
  selectedModeId: 'builtin-mode-a',
  targetResolutionSetting: 'x2',
  whitelistEnabled: false,
  whitelist: [
    { pattern: 'ani.gamer.com.tw/animeVideo.php', enabled: true },
    { pattern: 'www.bilibili.com/bangumi/play/*', enabled: true },
  ],
  customModes: [],
  enableCrossOriginFix: false,
  autoEnableOnWhitelist: false,
  autoEnableSettleMs: 300,
  enableHotkey: true,
  colorGrading: { ...DEFAULT_COLOR_GRADING },
};

export const DEFAULT_LOCAL_SETTINGS: LocalSettings = {
  performanceTier: 'balanced',
  gpuBenchmarkResult: null,
  hasCompletedOnboarding: false,
  showDiagnostics: false,
  // 'auto' expands on normal videos and compacts on small ones.
  diagnosticsDetail: 'auto',
  // Fresh/normalized-missing default (single source of truth).
  // The v3→v4 migration maps the legacy `preserveDetail` boolean for existing
  // users, so their behavior is unchanged.
  restorePolicy: DEFAULT_RESTORE_POLICY,
};

/**
 * Ensure effects in custom modes stay in sync with the effective catalog.
 *
 * Each persisted effect is canonicalized through the shared trust-boundary
 * helper (`toCanonicalEffect`):
 * - resolved  → rebuilt from the descriptor, with user params that pass the
 *               descriptor schema's range/known-key checks;
 * - unresolved → a well-formed new-style reference for a backend this device
 *               does not have is preserved as-is (cross-device forward compat);
 * - unknown   → legacy entry with unknown id AND className, dropped.
 */
export function synchronizeEffectsForCustomModes(modes: CustomMode[]): CustomMode[] {
  return modes.map(mode => ({
    ...mode,
    effects: mode.effects
      .map(toCanonicalEffect)
      .filter((effect): effect is EnhancementEffect => !!effect),
  }));
}

function describeStoredType(value: unknown): string {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  return typeof value;
}

function warnInvalidSetting(key: string, value: unknown): void {
  console.warn(
    `[Settings] Ignoring invalid stored value for "${key}" (${describeStoredType(value)}); using default.`,
  );
}

/** Field guards passed to {@link coerce}; each accepts exactly its field's valid type. */
const isBoolean = (value: unknown): value is boolean => typeof value === 'boolean';
const isNonEmptyString = (value: unknown): value is string =>
  typeof value === 'string' && value.trim() !== '';
const isDiagnosticsDetail = (value: unknown): value is DiagnosticsDetailMode =>
  value === 'auto' || value === 'compact' || value === 'expanded';
const isRestorePolicy = (value: unknown): value is RestorePolicy =>
  value === 'off' || value === 'gate' || value === 'trailing' || value === 'leading';

/**
 * Shared normalizer: a missing value falls back silently, an invalid value
 * warns and falls back, a valid value passes through.
 */
function coerce<T>(
  key: string,
  value: unknown,
  fallback: T,
  guard: (candidate: unknown) => candidate is T,
): T {
  if (value === undefined) return fallback;
  if (guard(value)) return value;
  warnInvalidSetting(key, value);
  return fallback;
}

/**
 * Map the pre-v4 local `preserveDetail` boolean to the new policy enum, or
 * `undefined` when the stored value is absent/non-boolean. Used only as a
 * fallback when `restorePolicy` itself is absent (see {@link normalizeLocalSettings}).
 */
function legacyRestorePolicyFromPreserveDetail(value: unknown): RestorePolicy | undefined {
  if (typeof value !== 'boolean') return undefined;
  return value ? 'trailing' : 'off';
}

function coerceAutoEnableSettleMs(value: unknown, fallback: number): number {
  if (value === undefined) return fallback;
  if (typeof value === 'number' && Number.isFinite(value)) {
    return Math.round(Math.min(Math.max(value, 0), 10000));
  }
  warnInvalidSetting('autoEnableSettleMs', value);
  return fallback;
}

/**
 * Normalize untrusted synced settings read from storage, falling back to
 * defaults for any field that is missing, the wrong type, or out of range.
 */
export function normalizeSyncedSettings(data: Record<string, unknown>): SyncedSettings {
  return {
    selectedModeId: coerce(
      'selectedModeId',
      data.selectedModeId,
      DEFAULT_SYNCED_SETTINGS.selectedModeId,
      isNonEmptyString,
    ),
    targetResolutionSetting: coerce(
      'targetResolutionSetting',
      data.targetResolutionSetting,
      DEFAULT_SYNCED_SETTINGS.targetResolutionSetting,
      isValidResolutionSetting,
    ),
    whitelistEnabled: coerce(
      'whitelistEnabled',
      data.whitelistEnabled,
      DEFAULT_SYNCED_SETTINGS.whitelistEnabled,
      isBoolean,
    ),
    // A never-seeded whitelist key falls back to the shipped rules; an explicitly
    // stored empty array is the user's choice and is preserved.
    whitelist: data.whitelist === undefined
      ? DEFAULT_SYNCED_SETTINGS.whitelist.map(rule => ({ ...rule }))
      : sanitizeWhitelist(data.whitelist),
    customModes: sanitizeCustomModes(data.customModes),
    enableCrossOriginFix: coerce(
      'enableCrossOriginFix',
      data.enableCrossOriginFix,
      DEFAULT_SYNCED_SETTINGS.enableCrossOriginFix,
      isBoolean,
    ),
    autoEnableOnWhitelist: coerce(
      'autoEnableOnWhitelist',
      data.autoEnableOnWhitelist,
      DEFAULT_SYNCED_SETTINGS.autoEnableOnWhitelist,
      isBoolean,
    ),
    autoEnableSettleMs: coerceAutoEnableSettleMs(
      data.autoEnableSettleMs,
      DEFAULT_SYNCED_SETTINGS.autoEnableSettleMs,
    ),
    enableHotkey: coerce(
      'enableHotkey',
      data.enableHotkey,
      DEFAULT_SYNCED_SETTINGS.enableHotkey,
      isBoolean,
    ),
    colorGrading: sanitizeColorGrading(data.colorGrading),
  };
}

/**
 * Normalize untrusted local settings read from storage, falling back to
 * defaults for any field that is missing, the wrong type, or out of range.
 */
export function normalizeLocalSettings(data: Record<string, unknown>): LocalSettings {
  const benchmark = validateGPUBenchmarkResult(data.gpuBenchmarkResult);
  if (
    !benchmark.ok &&
    data.gpuBenchmarkResult !== undefined &&
    data.gpuBenchmarkResult !== null
  ) {
    console.warn('[Settings] Ignoring invalid stored gpuBenchmarkResult; using default.');
  }
  return {
    performanceTier: coerce(
      'performanceTier',
      data.performanceTier,
      DEFAULT_LOCAL_SETTINGS.performanceTier,
      isPerformanceTier,
    ),
    gpuBenchmarkResult: benchmark.ok
      ? benchmark.value
      : DEFAULT_LOCAL_SETTINGS.gpuBenchmarkResult,
    hasCompletedOnboarding: coerce(
      'hasCompletedOnboarding',
      data.hasCompletedOnboarding,
      DEFAULT_LOCAL_SETTINGS.hasCompletedOnboarding,
      isBoolean,
    ),
    showDiagnostics: coerce(
      'showDiagnostics',
      data.showDiagnostics,
      DEFAULT_LOCAL_SETTINGS.showDiagnostics,
      isBoolean,
    ),
    diagnosticsDetail: coerce(
      'diagnosticsDetail',
      data.diagnosticsDetail,
      DEFAULT_LOCAL_SETTINGS.diagnosticsDetail,
      isDiagnosticsDetail,
    ),
    // A stale legacy `maxDetail` key is deliberately not read (ignored/dropped).
    // `restorePolicy` is authoritative; a legacy `preserveDetail` boolean is
    // mapped only when the new key is absent (true → 'trailing', false → 'off').
    restorePolicy: coerce(
      'restorePolicy',
      data.restorePolicy,
      legacyRestorePolicyFromPreserveDetail(data.preserveDetail)
        ?? DEFAULT_LOCAL_SETTINGS.restorePolicy,
      isRestorePolicy,
    ),
  };
}

/**
 * Get synced settings (storage.sync)
 */
async function getSyncedSettings(): Promise<SyncedSettings> {
  return new Promise((resolve, reject) => {
    // Read every key: the normalizer ignores unknown ones, so a setting added
    // to the defaults can never be silently omitted here.
    chrome.storage.sync.get(null, (data) => {
      if (chrome.runtime.lastError) {
        reject(new Error(chrome.runtime.lastError.message || 'Failed to read synced settings'));
        return;
      }
      resolve(normalizeSyncedSettings(data));
    });
  });
}

/**
 * Get local settings (storage.local)
 */
export async function getLocalSettings(): Promise<LocalSettings> {
  return new Promise((resolve, reject) => {
    // Read every key: unknown keys are ignored by the normalizer, and the
    // legacy `preserveDetail` key must still reach normalizeLocalSettings.
    chrome.storage.local.get(null, (data) => {
      if (chrome.runtime.lastError) {
        reject(new Error(chrome.runtime.lastError.message || 'Failed to read local settings'));
        return;
      }
      resolve(normalizeLocalSettings(data));
    });
  });
}

/**
 * Deep-copy the parts of a mode graph that callers mutate in place (mode name,
 * effect list/order, effect params), so a page-local edit never corrupts the
 * settings cache.
 */
function cloneModes(modes: EnhancementMode[]): EnhancementMode[] {
  return modes.map(mode =>
    mode.isBuiltIn
      ? { ...mode }
      : {
          ...mode,
          effects: mode.effects.map(effect => ({
            ...effect,
            params: effect.params ? { ...effect.params } : undefined,
          })),
        },
  );
}

/** Copy a settings snapshot; the custom modes are shared between both mode arrays. */
function cloneSettings(settings: Anime4KWebExtSettings): Anime4KWebExtSettings {
  const customModes = cloneModes(settings.customModes) as CustomMode[];
  return {
    ...settings,
    whitelist: settings.whitelist.map(rule => ({ ...rule })),
    colorGrading: { ...settings.colorGrading },
    customModes,
    enhancementModes: [
      ...settings.enhancementModes.filter(m => m.isBuiltIn).map(m => ({ ...m })),
      ...customModes,
    ],
  };
}

/**
 * Get full settings (merged sync and local)
 * Built-in modes dynamically resolve effect chains based on the current tier
 * Uses a TTL cache to avoid redundant chrome.storage IPC calls
 * Every call returns a fresh copy: callers edit settings in place.
 */
export async function getSettings(): Promise<Anime4KWebExtSettings> {
  if (cachedSettings && (Date.now() - cacheTimestamp) < SETTINGS_CACHE_TTL) {
    return cloneSettings(cachedSettings);
  }

  if (inflightSettingsRead) {
    const result = await inflightSettingsRead;
    return cloneSettings(result);
  }

  const readVersion = cacheVersion;
  const readPromise = (async (): Promise<Anime4KWebExtSettings> => {
    const [synced, local] = await Promise.all([
      getSyncedSettings(),
      getLocalSettings(),
    ]);

    // normalizeSyncedSettings already ran sanitizeCustomModes -> toCanonicalEffect
    const syncedCustomModes = synced.customModes;

    // Merge built-in modes and custom modes
    const enhancementModes: EnhancementMode[] = [
      ...BUILTIN_MODES,
      ...syncedCustomModes,
    ];

    const result: Anime4KWebExtSettings = {
      ...synced,
      customModes: syncedCustomModes,
      performanceTier: local.performanceTier,
      enhancementModes,
    };

    if (cacheVersion === readVersion) {
      cachedSettings = result;
      cacheTimestamp = Date.now();
    }
    return result;
  })();

  inflightSettingsRead = readPromise;
  try {
    const result = await readPromise;
    return cloneSettings(result);
  } finally {
    if (inflightSettingsRead === readPromise) {
      inflightSettingsRead = null;
    }
  }
}

/**
 * Save synced settings
 */
async function saveSyncedSettings(settings: Partial<SyncedSettings>): Promise<void> {
  return new Promise((resolve, reject) => {
    chrome.storage.sync.set(settings, () => {
      if (chrome.runtime.lastError) {
        reject(new Error(chrome.runtime.lastError.message || 'Failed to save synced settings'));
      } else {
        resolve();
      }
    });
  });
}

/**
 * Save local settings
 */
export async function saveLocalSettings(settings: Partial<LocalSettings>): Promise<void> {
  try {
    await new Promise<void>((resolve, reject) => {
      chrome.storage.local.set(settings, () => {
        if (chrome.runtime.lastError) {
          reject(new Error(chrome.runtime.lastError.message || 'Failed to save local settings'));
        } else {
          resolve();
        }
      });
    });
  } finally {
    invalidateCache();
  }
}

/**
 * Save settings (legacy API compatible, automatically splits into sync and local)
 */
export async function saveSettings(settings: Partial<Anime4KWebExtSettings>): Promise<void> {
  // Derived from the defaults so a new default can never be forgotten here.
  const syncKeys = Object.keys(DEFAULT_SYNCED_SETTINGS) as (keyof SyncedSettings)[];

  const localKeys = Object.keys(DEFAULT_LOCAL_SETTINGS) as (keyof LocalSettings)[];

  const syncSettings: Partial<Record<keyof SyncedSettings, unknown>> = {};
  const localSettings: Partial<Record<keyof LocalSettings, unknown>> = {};

  // Cast to Record<string, unknown> so we can dynamically index on keys
  // that may exist at runtime but aren't part of the compile-time Partial<Anime4KWebExtSettings>
  // (e.g. gpuBenchmarkResult lives in LocalSettings but not in Anime4KWebExtSettings).
  const source = settings as Record<string, unknown>;

  for (const key of syncKeys) {
    if (key in settings) {
      syncSettings[key] = source[key];
    }
  }

  for (const key of localKeys) {
    if (key in settings) {
      localSettings[key] = source[key];
    }
  }

  const promises: Promise<void>[] = [];
  if (Object.keys(syncSettings).length > 0) {
    promises.push(saveSyncedSettings(syncSettings as Partial<SyncedSettings>));
  }
  if (Object.keys(localSettings).length > 0) {
    promises.push(saveLocalSettings(localSettings as Partial<LocalSettings>));
  }

  try {
    await Promise.all(promises);
  } finally {
    // Callers may read straight after saving: never serve the pre-write snapshot
    // while waiting for the storage.onChanged round trip, even on partial failure.
    invalidateCache();
  }
}

/**
 * Get the actual effect chain for a given mode and tier
 */
export function getEffectsForMode(
  mode: EnhancementMode,
  tier: PerformanceTier
): EnhancementEffect[] {
  if (mode.isBuiltIn) {
    // Built-in mode: dynamically resolve based on tier
    return resolveEffectChain((mode as BuiltInMode).baseMode, tier);
  } else {
    // Custom mode: use the user-defined effect chain
    return (mode as CustomMode).effects;
  }
}

