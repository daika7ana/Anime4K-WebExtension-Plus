import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import {
  synchronizeEffectsForCustomModes,
  getEffectsForMode,
  getSettings,
  getLocalSettings,
  normalizeSyncedSettings,
  normalizeLocalSettings,
  saveSettings,
  saveLocalSettings,
  DEFAULT_SYNCED_SETTINGS,
  DEFAULT_LOCAL_SETTINGS,
  BUILTIN_MODES,
} from './settings';

// Capture the storage-change listener registered by settings.ts at import time.
// Restoring mocks between tests can clear `mock.calls`, so hold the reference now.
const capturedOnChanged = (
  chrome.storage.onChanged.addListener as unknown as { mock: { calls: unknown[][] } }
).mock.calls[0]?.[0] as (() => void) | undefined;
import { AVAILABLE_EFFECTS } from './effects-map';
import { resolveEffectChain } from './effect-chain-templates';
import type { CustomMode, BuiltInMode, EnhancementEffect, PerformanceTier, Anime4KWebExtSettings } from '../types';

describe('BUILTIN_MODES', () => {
  it('contains exactly 6 modes', () => {
    expect(BUILTIN_MODES).toHaveLength(6);
  });

  it('each mode has required fields', () => {
    for (const mode of BUILTIN_MODES) {
      expect(mode).toHaveProperty('id');
      expect(mode).toHaveProperty('baseMode');
      expect(mode).toHaveProperty('name');
      expect(mode.isBuiltIn).toBe(true);
    }
  });

  it('covers all base modes', () => {
    const baseModes = BUILTIN_MODES.map(m => m.baseMode);
    expect(baseModes).toContain('A');
    expect(baseModes).toContain('B');
    expect(baseModes).toContain('C');
    expect(baseModes).toContain('A+A');
    expect(baseModes).toContain('B+B');
    expect(baseModes).toContain('C+A');
  });
});

describe('synchronizeEffectsForCustomModes', () => {
  it('returns empty array for empty input', () => {
    expect(synchronizeEffectsForCustomModes([])).toEqual([]);
  });

  it('preserves mode structure', () => {
    const modes: CustomMode[] = [
      { id: 'custom-1', name: 'My Mode', isBuiltIn: false, effects: [] },
    ];
    const result = synchronizeEffectsForCustomModes(modes);
    expect(result).toHaveLength(1);
    expect(result[0].id).toBe('custom-1');
    expect(result[0].name).toBe('My Mode');
    expect(result[0].isBuiltIn).toBe(false);
  });

  it('resolves effect IDs to catalog effects', () => {
    const casEffect = AVAILABLE_EFFECTS.find(e => e.className === 'CAS')!;
    const modes: CustomMode[] = [
      {
        id: 'custom-1',
        name: 'Test',
        isBuiltIn: false,
        effects: [{ id: casEffect.id, name: 'Old Name', className: 'CAS' }],
      },
    ];
    const result = synchronizeEffectsForCustomModes(modes);
    expect(result[0].effects[0].name).toBe(casEffect.name);
  });

  it('preserves user-customized params over catalog defaults', () => {
    const casEffect = AVAILABLE_EFFECTS.find(e => e.className === 'CAS')!;
    const modes: CustomMode[] = [
      {
        id: 'custom-1',
        name: 'Test',
        isBuiltIn: false,
        effects: [{ ...casEffect, params: { sharpness: 0.9 } }],
      },
    ];
    const result = synchronizeEffectsForCustomModes(modes);
    expect(result[0].effects[0].params).toEqual({ sharpness: 0.9 });
  });

  it('drops effects whose IDs are not in the catalog', () => {
    const modes: CustomMode[] = [
      {
        id: 'custom-1',
        name: 'Test',
        isBuiltIn: false,
        effects: [
          { id: 'nonexistent/effect', name: 'Ghost', className: 'Ghost' },
        ],
      },
    ];
    const result = synchronizeEffectsForCustomModes(modes);
    expect(result[0].effects).toHaveLength(0);
  });

  it('handles multiple modes independently', () => {
    const casEffect = AVAILABLE_EFFECTS.find(e => e.className === 'CAS')!;
    const modes: CustomMode[] = [
      { id: 'c1', name: 'Mode 1', isBuiltIn: false, effects: [casEffect] },
      { id: 'c2', name: 'Mode 2', isBuiltIn: false, effects: [] },
    ];
    const result = synchronizeEffectsForCustomModes(modes);
    expect(result).toHaveLength(2);
    expect(result[0].effects).toHaveLength(1);
    expect(result[1].effects).toHaveLength(0);
  });

  it('canonicalizes a resolved anime4k effect through the seam', () => {
    const modes: CustomMode[] = [
      {
        id: 'custom-1',
        name: 'Test',
        isBuiltIn: false,
        effects: [{ id: 'anime4k/Restore/CNNVL', name: 'Old Name', className: 'CNNVL' }],
      },
    ];
    const result = synchronizeEffectsForCustomModes(modes);
    expect(result[0].effects[0]).toEqual({
      id: 'anime4k/Restore/CNNVL',
      name: 'Restore CNN (VL)',
      className: 'CNNVL',
      backendId: 'anime4k',
      key: 'CNNVL',
    });
  });

  it('resolves core effects (CAS/Debanding) through the seam with default params', () => {
    const modes: CustomMode[] = [
      {
        id: 'custom-1',
        name: 'Test',
        isBuiltIn: false,
        effects: [
          { id: 'anime4k/Sharpen/CAS', name: 'Old CAS', className: 'CAS' },
          { id: 'anime4k/Debanding/Debanding', name: 'Old DB', className: 'Debanding' },
        ],
      },
    ];
    const result = synchronizeEffectsForCustomModes(modes);
    expect(result[0].effects[0]).toEqual({
      id: 'anime4k/Sharpen/CAS',
      name: 'Contrast Adaptive Sharpening (CAS)',
      className: 'CAS',
      backendId: 'core',
      key: 'CAS',
      params: { sharpness: 0.5 },
    });
    expect(result[0].effects[1]).toEqual({
      id: 'anime4k/Debanding/Debanding',
      name: 'Debanding',
      className: 'Debanding',
      backendId: 'core',
      key: 'Debanding',
      params: { strength: 0.5, bandThreshold: 0.08 },
    });
  });

  it('preserves a well-formed new-style unknown reference verbatim', () => {
    const newStyle: EnhancementEffect = {
      id: 'artcnn/ArtCNN/C4F16',
      name: 'ArtCNN C4F16',
      className: 'C4F16',
      backendId: 'artcnn',
      key: 'C4F16',
      params: { variant: 1 },
    };
    const modes: CustomMode[] = [
      { id: 'custom-1', name: 'Test', isBuiltIn: false, effects: [newStyle] },
    ];
    const result = synchronizeEffectsForCustomModes(modes);
    expect(result[0].effects).toHaveLength(1);
    expect(result[0].effects[0]).toEqual(newStyle);
  });

  it('drops a legacy unknown effect (unknown id and className)', () => {
    const modes: CustomMode[] = [
      {
        id: 'custom-1',
        name: 'Test',
        isBuiltIn: false,
        effects: [{ id: 'legacy/unknown', name: 'Ghost', className: 'Ghost' }],
      },
    ];
    const result = synchronizeEffectsForCustomModes(modes);
    expect(result[0].effects).toHaveLength(0);
  });

  it('merges user params over catalog defaults, keeping defaults for omitted keys', () => {
    const modes: CustomMode[] = [
      {
        id: 'custom-1',
        name: 'Test',
        isBuiltIn: false,
        effects: [
          {
            id: 'anime4k/Debanding/Debanding',
            name: 'Debanding',
            className: 'Debanding',
            params: { strength: 0.2 },
          },
        ],
      },
    ];
    const result = synchronizeEffectsForCustomModes(modes);
    expect(result[0].effects[0].params).toEqual({ strength: 0.2, bandThreshold: 0.08 });
  });
});

describe('getEffectsForMode', () => {
  it('resolves built-in mode effects based on tier', () => {
    const mode: BuiltInMode = { id: 'builtin-mode-a', baseMode: 'A', name: 'Mode A', isBuiltIn: true };
    const effects = getEffectsForMode(mode, 'balanced');
    // Should match resolveEffectChain('A', 'balanced')
    const expected = resolveEffectChain('A', 'balanced');
    expect(effects).toEqual(expected);
  });

  it('returns different effects for different tiers', () => {
    const mode: BuiltInMode = { id: 'builtin-mode-a', baseMode: 'A', name: 'Mode A', isBuiltIn: true };
    const perfEffects = getEffectsForMode(mode, 'performance');
    const qualityEffects = getEffectsForMode(mode, 'quality');
    // Performance and quality should have different effect chains
    expect(perfEffects.map(e => e.className)).not.toEqual(qualityEffects.map(e => e.className));
  });

  it('returns custom mode effects directly without tier resolution', () => {
    const casEffect = AVAILABLE_EFFECTS.find(e => e.className === 'CAS')!;
    const mode: CustomMode = {
      id: 'custom-1',
      name: 'My Custom',
      isBuiltIn: false,
      effects: [casEffect],
    };
    const effects = getEffectsForMode(mode, 'performance');
    expect(effects).toEqual([casEffect]);
  });

  it('custom mode ignores tier parameter', () => {
    const casEffect = AVAILABLE_EFFECTS.find(e => e.className === 'CAS')!;
    const mode: CustomMode = {
      id: 'custom-1',
      name: 'My Custom',
      isBuiltIn: false,
      effects: [casEffect],
    };
    expect(getEffectsForMode(mode, 'performance')).toEqual(getEffectsForMode(mode, 'ultra'));
  });

  it('each built-in base mode resolves to non-empty effects for each tier', () => {
    const tiers: PerformanceTier[] = ['performance', 'balanced', 'quality', 'ultra'];
    for (const builtin of BUILTIN_MODES) {
      for (const tier of tiers) {
        const effects = getEffectsForMode(builtin, tier);
        expect(effects.length).toBeGreaterThan(0);
      }
    }
  });
});

describe('normalizeSyncedSettings', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('falls back to defaults for every corrupt field', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const result = normalizeSyncedSettings({
      selectedModeId: 123,
      targetResolutionSetting: 'bogus',
      whitelistEnabled: 'yes',
      whitelist: 'nope',
      customModes: 'nope',
      enableCrossOriginFix: null,
      autoEnableOnWhitelist: 'x',
      enableHotkey: 1,
      colorGrading: { enabled: 'yes', brightness: 5, gamma: 99 },
    });

    expect(result.selectedModeId).toBe('builtin-mode-a');
    expect(result.targetResolutionSetting).toBe('x2');
    expect(result.whitelistEnabled).toBe(false);
    expect(result.whitelist).toEqual([]);
    expect(result.customModes).toEqual([]);
    expect(result.enableCrossOriginFix).toBe(false);
    expect(result.autoEnableOnWhitelist).toBe(false);
    // enableHotkey defaults to true
    expect(result.enableHotkey).toBe(true);
    expect(result.colorGrading).toEqual({
      enabled: false,
      brightness: 0,
      gamma: 1,
      contrast: 1,
      saturation: 1,
      vibrance: 0,
      exposure: 0,
    });
    expect(warn).toHaveBeenCalled();
  });

  it('preserves valid custom modes and settings', () => {
    const result = normalizeSyncedSettings({
      selectedModeId: 'custom-1',
      targetResolutionSetting: 'native',
      whitelistEnabled: true,
      whitelist: [{ pattern: 'example.com', enabled: true }],
      customModes: [
        {
          id: 'custom-1',
          name: 'Mine',
          isBuiltIn: false,
          effects: [{ id: 'anime4k/Sharpen/CAS', params: { sharpness: 0.9 } }],
        },
      ],
      enableCrossOriginFix: true,
      autoEnableOnWhitelist: true,
      enableHotkey: false,
      colorGrading: { enabled: true, brightness: 0.2, gamma: 1.5, contrast: 1, saturation: 1, vibrance: 0, exposure: 0 },
    });

    expect(result.selectedModeId).toBe('custom-1');
    expect(result.targetResolutionSetting).toBe('native');
    expect(result.whitelistEnabled).toBe(true);
    expect(result.customModes).toHaveLength(1);
    expect(result.customModes[0].effects[0].params).toEqual({ sharpness: 0.9 });
    expect(result.enableHotkey).toBe(false);
    expect(result.colorGrading.enabled).toBe(true);
    expect(result.colorGrading.brightness).toBe(0.2);
  });

  it('treats missing fields as defaults without warning', () => {
    const result = normalizeSyncedSettings({});
    expect(result.selectedModeId).toBe('builtin-mode-a');
    expect(result.targetResolutionSetting).toBe('x2');
    expect(result.customModes).toEqual([]);
  });

  it('seeds the shipped whitelist rules when the whitelist key was never stored', () => {
    expect(normalizeSyncedSettings({}).whitelist).toEqual([
      { pattern: 'ani.gamer.com.tw/animeVideo.php', enabled: true },
      { pattern: 'www.bilibili.com/bangumi/play/*', enabled: true },
    ]);
  });

  it('accepts the shipped whitelist patterns unchanged', () => {
    const shipped = [
      { pattern: 'ani.gamer.com.tw/animeVideo.php', enabled: true },
      { pattern: 'www.bilibili.com/bangumi/play/*', enabled: true },
    ];
    expect(normalizeSyncedSettings({ whitelist: shipped }).whitelist).toEqual(shipped);
    // An explicitly emptied whitelist is the user's choice: never re-seeded.
    expect(normalizeSyncedSettings({ whitelist: [] }).whitelist).toEqual([]);
  });

  it('rounds a valid autoEnableSettleMs number', () => {
    expect(normalizeSyncedSettings({ autoEnableSettleMs: 123.6 }).autoEnableSettleMs).toBe(124);
  });

  it('clamps a negative autoEnableSettleMs to 0', () => {
    expect(normalizeSyncedSettings({ autoEnableSettleMs: -5 }).autoEnableSettleMs).toBe(0);
  });

  it('clamps an out-of-range autoEnableSettleMs to 10000', () => {
    expect(normalizeSyncedSettings({ autoEnableSettleMs: 99999 }).autoEnableSettleMs).toBe(10000);
  });

  it('falls back to 300 for a non-number autoEnableSettleMs and warns', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    expect(normalizeSyncedSettings({ autoEnableSettleMs: 'abc' }).autoEnableSettleMs).toBe(300);
    expect(normalizeSyncedSettings({ autoEnableSettleMs: Number.NaN }).autoEnableSettleMs).toBe(300);
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('autoEnableSettleMs'),
    );
  });

  it('falls back to 300 when autoEnableSettleMs is missing', () => {
    expect(normalizeSyncedSettings({}).autoEnableSettleMs).toBe(300);
  });
});

describe('normalizeLocalSettings', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('falls back to defaults for corrupt fields', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});

    const result = normalizeLocalSettings({
      performanceTier: 'turbo',
      gpuBenchmarkResult: { tier: 'nope' },
      hasCompletedOnboarding: 'no',
      showDiagnostics: 1,
      restorePolicy: 'yes',
    });

    expect(result.performanceTier).toBe('balanced');
    expect(result.gpuBenchmarkResult).toBeNull();
    expect(result.hasCompletedOnboarding).toBe(false);
    expect(result.showDiagnostics).toBe(false);
    // A corrupt value falls back to the default (`gate`).
    expect(result.restorePolicy).toBe('gate');
  });

  it('defaults restorePolicy to gate when absent', () => {
    const result = normalizeLocalSettings({});
    expect(result.restorePolicy).toBe('gate');
  });

  it('accepts each valid restorePolicy value', () => {
    for (const policy of ['off', 'gate', 'trailing', 'leading'] as const) {
      expect(normalizeLocalSettings({ restorePolicy: policy }).restorePolicy).toBe(policy);
    }
  });

  it('maps a legacy preserveDetail boolean when restorePolicy is absent', () => {
    expect(normalizeLocalSettings({ preserveDetail: true }).restorePolicy).toBe('trailing');
    expect(normalizeLocalSettings({ preserveDetail: false }).restorePolicy).toBe('off');
    // The new key wins when both are present.
    expect(
      normalizeLocalSettings({ restorePolicy: 'leading', preserveDetail: true }).restorePolicy,
    ).toBe('leading');
  });

  it('ignores a stale legacy maxDetail key (no migration; defaults to gate)', () => {
    // The renamed setting must not read the old key: an absent `restorePolicy`
    // normalizes to the default `gate` even when `maxDetail` is present.
    const result = normalizeLocalSettings({ maxDetail: false });
    expect(result.restorePolicy).toBe('gate');
    expect('maxDetail' in result).toBe(false);
  });

  it('defaults diagnosticsDetail to auto and accepts valid modes', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(normalizeLocalSettings({}).diagnosticsDetail).toBe('auto');
    expect(normalizeLocalSettings({ diagnosticsDetail: 'compact' }).diagnosticsDetail).toBe('compact');
    expect(normalizeLocalSettings({ diagnosticsDetail: 'expanded' }).diagnosticsDetail).toBe('expanded');
    expect(normalizeLocalSettings({ diagnosticsDetail: 'nope' }).diagnosticsDetail).toBe('auto');
  });

  it('preserves valid values', () => {
    const result = normalizeLocalSettings({
      performanceTier: 'quality',
      gpuBenchmarkResult: {
        tier: 'quality',
        scores: { performance: 1, balanced: 2, quality: 3, ultra: 4 },
        maxScores: { performance: 1, balanced: 2, quality: 3, ultra: 4 },
        timestamp: 1,
        adapterInfo: 'mock',
      },
      hasCompletedOnboarding: true,
      showDiagnostics: true,
      restorePolicy: 'gate',
    });

    expect(result.performanceTier).toBe('quality');
    expect(result.gpuBenchmarkResult?.tier).toBe('quality');
    expect(result.hasCompletedOnboarding).toBe(true);
    expect(result.showDiagnostics).toBe(true);
    expect(result.restorePolicy).toBe('gate');
  });
});

describe('getSettings storage read path', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('returns defaults when stored settings are corrupt and does not throw', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});

    (chrome.storage.sync.get as any).mockImplementation((_keys: any, cb: any) =>
      cb({ customModes: 'corrupt', selectedModeId: 42, colorGrading: 'bad' }),
    );
    (chrome.storage.local.get as any).mockImplementation((_keys: any, cb: any) =>
      cb({ performanceTier: 'turbo', showDiagnostics: 'yes', gpuBenchmarkResult: { bad: true } }),
    );

    // Invalidate the module-level TTL cache so the corrupt values are re-read.
    capturedOnChanged?.();

    const [settings, local] = await Promise.all([getSettings(), getLocalSettings()]);

    expect(settings.customModes).toEqual([]);
    expect(settings.selectedModeId).toBe('builtin-mode-a');
    expect(settings.performanceTier).toBe('balanced');
    expect(local.showDiagnostics).toBe(false);
    expect(local.gpuBenchmarkResult).toBeNull();
    // Built-ins are always present even with no stored custom modes
    expect(settings.enhancementModes).toHaveLength(BUILTIN_MODES.length);
  });
});

describe('saveSettings key coverage', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('writes every default key to its storage area and nothing without a default', async () => {
    const syncSet = chrome.storage.sync.set as unknown as { mockClear(): void; mock: { calls: unknown[][] } };
    const localSet = chrome.storage.local.set as unknown as { mockClear(): void; mock: { calls: unknown[][] } };
    syncSet.mockClear();
    localSet.mockClear();

    await saveSettings({
      ...DEFAULT_SYNCED_SETTINGS,
      ...DEFAULT_LOCAL_SETTINGS,
    } as unknown as Partial<Anime4KWebExtSettings>);

    const syncWritten = Object.keys(syncSet.mock.calls[0]?.[0] as object).sort();
    const localWritten = Object.keys(localSet.mock.calls[0]?.[0] as object).sort();

    // Equality in both directions: every default is persisted, and no key is
    // persisted that has no default (which would be missing from a read).
    expect(syncWritten).toEqual(Object.keys(DEFAULT_SYNCED_SETTINGS).sort());
    expect(localWritten).toEqual(Object.keys(DEFAULT_LOCAL_SETTINGS).sort());
  });
});

describe('getSettings cache', () => {
  beforeEach(() => {
    // Deterministic storage reads that resolve through the callback API used by
    // getSettings, regardless of implementations left behind by other tests.
    (chrome.storage.sync.get as any).mockImplementation((_keys: any, cb: any) => cb?.({}));
    (chrome.storage.local.get as any).mockImplementation((_keys: any, cb: any) => cb?.({}));
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('serves the cached value within the TTL and re-reads after a storage change', async () => {    let storedMode = 'builtin-mode-a';
    (chrome.storage.sync.get as any).mockImplementation((_keys: any, cb: any) =>
      cb?.({ selectedModeId: storedMode }),
    );

    // Clear any cache left behind by earlier tests.
    capturedOnChanged?.();
    expect((await getSettings()).selectedModeId).toBe('builtin-mode-a');

    // Within the TTL the cached value is still returned.
    storedMode = 'builtin-mode-c';
    expect((await getSettings()).selectedModeId).toBe('builtin-mode-a');

    // A storage change clears the cache -> the next read re-fetches.
    capturedOnChanged?.();
    expect((await getSettings()).selectedModeId).toBe('builtin-mode-c');
  });

  it('returns a fresh copy so caller mutations never reach the cache', async () => {
    (chrome.storage.sync.get as any).mockImplementation((_keys: any, cb: any) =>
      cb?.({
        whitelist: [{ pattern: 'example.com', enabled: true }],
        customModes: [
          {
            id: 'custom-1',
            name: 'Mine',
            isBuiltIn: false,
            effects: [{ id: 'anime4k/Sharpen/CAS', params: { sharpness: 0.5 } }],
          },
        ],
      }),
    );
    capturedOnChanged?.();

    const first = await getSettings();
    first.whitelist[0].pattern = 'mutated.example';
    first.colorGrading.enabled = true;
    first.colorGrading.brightness = 0.75;
    first.customModes[0].name = 'Mutated';
    first.customModes[0].effects[0].params!.sharpness = 1;
    first.customModes[0].effects.push({ id: 'x/y', name: 'x', className: 'y' });

    // Within one page the custom mode is the same object in both arrays.
    expect(first.enhancementModes.find(m => !m.isBuiltIn)).toBe(first.customModes[0]);

    const second = await getSettings();
    expect(second.whitelist[0].pattern).toBe('example.com');
    expect(second.colorGrading.enabled).toBe(false);
    expect(second.colorGrading.brightness).toBe(0);
    expect(second.customModes[0].name).toBe('Mine');
    expect(second.customModes[0].effects).toHaveLength(1);
    expect(second.customModes[0].effects[0].params).toEqual({ sharpness: 0.5 });
  });

  it('saveLocalSettings invalidates the cached performanceTier', async () => {
    let storedTier = 'balanced';
    (chrome.storage.local.get as any).mockImplementation((_keys: any, cb: any) =>
      cb?.({ performanceTier: storedTier }),
    );
    (chrome.storage.local.set as any).mockImplementation((items: any, cb: any) => {
      if (items.performanceTier) storedTier = items.performanceTier;
      cb?.();
    });

    capturedOnChanged?.();
    expect((await getSettings()).performanceTier).toBe('balanced');

    await saveLocalSettings({ performanceTier: 'ultra' });
    expect((await getSettings()).performanceTier).toBe('ultra');
  });

  it('rejects when chrome.runtime.lastError is set on storage read', async () => {
    capturedOnChanged?.();
    (chrome.storage.sync.get as any).mockImplementation((_keys: any, cb: any) => {
      (chrome.runtime as any).lastError = { message: 'Sync read failed' };
      try {
        cb?.(undefined);
      } finally {
        (chrome.runtime as any).lastError = undefined;
      }
    });

    await expect(getSettings()).rejects.toThrow('Sync read failed');
  });
});

