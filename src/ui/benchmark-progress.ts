/**
 * Shared benchmark progress renderer for the options panel and onboarding page.
 */
import type { BenchmarkProgress, PerformanceTier } from '@/types';
import { t, TIER_DISPLAY } from '@utils/i18n';

export function renderBenchmarkProgress(
  progress: BenchmarkProgress,
  progressFill: HTMLElement | null,
  progressText: HTMLElement | null,
): void {
  if (progressFill) progressFill.style.width = `${progress.progress * 100}%`;
  if (!progressText) return;
  if (progress.completed) {
    progressText.textContent = t('testComplete', 'Test complete!');
    return;
  }
  const tierName = TIER_DISPLAY[progress.tier as PerformanceTier]?.name ?? progress.tier;
  progressText.textContent = t('testingTier', `Testing ${tierName}...`, [tierName]);
}
