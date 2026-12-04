/**
 * Performance Benchmark panel for the options page.
 *
 * Runs a GPU benchmark across all tiers and lets the user apply
 * the recommended tier, or manually switch tiers via the selector.
 */
import { runGPUBenchmark, isBenchmarkResultComplete } from '@core/gpu/gpu-benchmark';
import { getLocalSettings, saveLocalSettings } from '@utils/settings';
import type { PerformanceTier } from '@/types';
import { t, TIER_DISPLAY } from '@utils/i18n';
import { showToast } from '../common/toast';
import { renderBenchmarkProgress } from '../benchmark-progress';

import type { AppContext } from './modes-panel';

export function initBenchmarkPanel(
  ctx: AppContext,
  runBenchmarkBtn: HTMLButtonElement,
  tierSelect: HTMLSelectElement,
  onTierChanged: () => void,
): void {

  // --- Tier Select Change ---
  tierSelect.addEventListener('change', async (e) => {
    const tier = (e.target as HTMLSelectElement).value as PerformanceTier;
    try {
      await saveLocalSettings({ performanceTier: tier });
      ctx.setTier(tier);
      onTierChanged();
      ctx.notifyUpdate();
    } catch {
      tierSelect.value = ctx.getTier();
      showToast(t('saveFailed', 'Failed to save settings'), 'error');
    }
  });

  // --- Run Benchmark ---
  runBenchmarkBtn.addEventListener('click', async () => {
    runBenchmarkBtn.disabled = true;
    runBenchmarkBtn.textContent = t('testing', 'Testing...');

    // Show & reset progress bar
    const progressContainer = document.getElementById('benchmark-progress');
    const progressFill = document.getElementById('benchmark-progress-fill');
    const progressText = document.getElementById('benchmark-progress-text');
    if (progressFill) progressFill.style.width = '0%';
    if (progressText) progressText.textContent = '';
    if (progressContainer) progressContainer.style.display = 'block';

    try {
      // Measure the chain the user actually runs.
      const { restorePolicy } = await getLocalSettings();
      const result = await runGPUBenchmark(
        (progress) => renderBenchmarkProgress(progress, progressFill, progressText),
        { restorePolicy },
      );

      // A partial run leaves unmeasured tiers at Infinity; it would fail
      // validation on read, so treat it like a failed run (existing toast path).
      if (!isBenchmarkResultComplete(result)) {
        throw new Error('Benchmark did not complete all tiers');
      }

      // Ask user whether to apply the recommended tier
      const recommended = TIER_DISPLAY[result.tier];
      const tierLabel = `${recommended.icon} ${recommended.name}`;
      const confirmMessage = t('confirmApplyTier', `Test complete! Recommended tier: ${tierLabel}\n\nApply this tier?`, [tierLabel]);

      if (confirm(confirmMessage)) {
        await saveLocalSettings({
          performanceTier: result.tier,
          gpuBenchmarkResult: result,
        });
        ctx.setTier(result.tier);
        onTierChanged();
        ctx.notifyUpdate(); // Notify all renderers to update
      }
    } catch (error) {
      console.error('Benchmark failed:', error);
      const errorMsg = error instanceof Error ? error.message : String(error);
      showToast(t('testFailed', 'Test failed') + ': ' + errorMsg, 'error');
    }

    // Hide progress bar
    if (progressContainer) progressContainer.style.display = 'none';
    runBenchmarkBtn.disabled = false;
    runBenchmarkBtn.textContent = t('startTest', 'Start Test');
  });
}
