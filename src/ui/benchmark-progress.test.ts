import { describe, it, expect, vi } from 'vitest';
import type { BenchmarkProgress } from '@/types';

vi.mock('@utils/i18n', () => ({
  t: vi.fn((key: string, fallback?: string) => fallback ?? key),
  TIER_DISPLAY: {
    performance: { icon: '', name: 'Performance' },
    balanced: { icon: '', name: 'Balanced' },
    quality: { icon: '', name: 'Quality' },
    ultra: { icon: '', name: 'Ultra' },
  },
}));

import { t } from '@utils/i18n';
import { renderBenchmarkProgress } from './benchmark-progress';

function progress(overrides: Partial<BenchmarkProgress> = {}): BenchmarkProgress {
  return { tier: 'balanced', progress: 0.5, completed: false, ...overrides };
}

function elements() {
  const fill = { style: { width: '' } } as unknown as HTMLElement;
  const text = { textContent: '' } as unknown as HTMLElement;
  return { fill, text };
}

describe('renderBenchmarkProgress', () => {
  it('sets the fill width from progress', () => {
    const { fill, text } = elements();

    renderBenchmarkProgress(progress({ progress: 0.75 }), fill, text);

    expect(fill.style.width).toBe('75%');
  });

  it('shows the completion message when the run is complete', () => {
    const { fill, text } = elements();

    renderBenchmarkProgress(progress({ completed: true }), fill, text);

    expect(text.textContent).toBe('Test complete!');
  });

  it('uses the TIER_DISPLAY name for the tier text', () => {
    const { fill, text } = elements();

    renderBenchmarkProgress(progress({ tier: 'quality' }), fill, text);

    expect(text.textContent).toBe('Testing Quality...');
    expect(t).toHaveBeenCalledWith('testingTier', expect.any(String), ['Quality']);
    // Derived from TIER_DISPLAY, not a munged i18n key like `tierQuality`.
    expect(t).not.toHaveBeenCalledWith('tierQuality', expect.anything());
  });

  it('is safe when both elements are null', () => {
    expect(() => renderBenchmarkProgress(progress(), null, null)).not.toThrow();
    expect(() => renderBenchmarkProgress(progress({ completed: true }), null, null)).not.toThrow();
  });
});
