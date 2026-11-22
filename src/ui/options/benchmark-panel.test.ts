import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { GPUBenchmarkResult } from '@/types';
import type { AppContext } from './modes-panel';

const mocks = vi.hoisted(() => ({
  runGPUBenchmark: vi.fn(),
  isBenchmarkResultComplete: vi.fn(),
  getLocalSettings: vi.fn(),
  saveLocalSettings: vi.fn(),
  showToast: vi.fn(),
}));

vi.mock('@core/gpu/gpu-benchmark', () => ({
  runGPUBenchmark: mocks.runGPUBenchmark,
  isBenchmarkResultComplete: mocks.isBenchmarkResultComplete,
}));

vi.mock('@utils/settings', () => ({
  getLocalSettings: mocks.getLocalSettings,
  saveLocalSettings: mocks.saveLocalSettings,
}));

vi.mock('@utils/i18n', () => ({
  t: vi.fn((key: string) => key),
  TIER_DISPLAY: {
    performance: { icon: '', name: 'Performance' },
    balanced: { icon: '', name: 'Balanced' },
    quality: { icon: '', name: 'Quality' },
    ultra: { icon: '', name: 'Ultra' },
  },
}));

vi.mock('../common/toast', () => ({ showToast: mocks.showToast }));

import { initBenchmarkPanel } from './benchmark-panel';

function partialResult(): GPUBenchmarkResult {
  return {
    tier: 'performance',
    scores: { performance: 10, balanced: 20, quality: Infinity, ultra: Infinity },
    maxScores: { performance: 11, balanced: 21, quality: Infinity, ultra: Infinity },
    timestamp: 0,
    adapterInfo: '{}',
  };
}

describe('initBenchmarkPanel benchmark persistence', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    document.body.innerHTML = `
      <button id="run-benchmark"></button>
      <select id="tier-select"><option value="performance">performance</option></select>
      <div id="benchmark-progress"><div id="benchmark-progress-fill"></div><div id="benchmark-progress-text"></div></div>
    `;
    mocks.getLocalSettings.mockResolvedValue({ restorePolicy: 'gate' });
    mocks.saveLocalSettings.mockResolvedValue(undefined);
    vi.stubGlobal('confirm', vi.fn(() => true));
  });

  it('does not persist a partial result containing an Infinity score', async () => {
    mocks.runGPUBenchmark.mockResolvedValue(partialResult());
    mocks.isBenchmarkResultComplete.mockReturnValue(false);

    initBenchmarkPanel(
      { setTier: vi.fn(), notifyUpdate: vi.fn() } as unknown as AppContext,
      document.getElementById('run-benchmark') as HTMLButtonElement,
      document.getElementById('tier-select') as HTMLSelectElement,
      vi.fn(),
    );

    (document.getElementById('run-benchmark') as HTMLButtonElement).click();

    await vi.waitFor(() => expect(mocks.showToast).toHaveBeenCalled());
    expect(mocks.saveLocalSettings).not.toHaveBeenCalled();
  });

  it('treats a helper-rejected (incomplete) result as a failed run and does not persist', async () => {
    const complete: GPUBenchmarkResult = {
      tier: 'balanced',
      scores: { performance: 10, balanced: 20, quality: 30, ultra: 40 },
      maxScores: { performance: 11, balanced: 21, quality: 31, ultra: 41 },
      timestamp: 0,
      adapterInfo: '{}',
    };
    mocks.runGPUBenchmark.mockResolvedValue(complete);
    mocks.isBenchmarkResultComplete.mockReturnValue(false);

    initBenchmarkPanel(
      { setTier: vi.fn(), notifyUpdate: vi.fn() } as unknown as AppContext,
      document.getElementById('run-benchmark') as HTMLButtonElement,
      document.getElementById('tier-select') as HTMLSelectElement,
      vi.fn(),
    );

    (document.getElementById('run-benchmark') as HTMLButtonElement).click();

    await vi.waitFor(() => expect(mocks.showToast).toHaveBeenCalled());
    expect(mocks.showToast).toHaveBeenCalledWith(
      expect.stringContaining('Benchmark did not complete all tiers'),
      'error',
    );
    // The failure path must not even ask to apply the tier.
    expect(confirm).not.toHaveBeenCalled();
    expect(mocks.saveLocalSettings).not.toHaveBeenCalled();
  });
});
