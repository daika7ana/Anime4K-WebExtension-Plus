import './onboarding.css';
import '../common-vars.css';
import { saveLocalSettings } from '@utils/settings';
import { sendMessage } from '@utils/messaging';
import { t, applyI18n, TIER_DISPLAY } from '@utils/i18n';
import type { BenchmarkProgress } from '@/types';
import { runGPUBenchmark, isBenchmarkResultComplete } from '@core/gpu/gpu-benchmark';
import { renderBenchmarkProgress } from '../benchmark-progress';
import { themeManager } from '../theme-manager';
import type { PerformanceTier, GPUBenchmarkResult } from '@/types';

let selectedTier: PerformanceTier = 'balanced';
let benchmarkResult: GPUBenchmarkResult | null = null;

document.addEventListener('DOMContentLoaded', async () => {
    document.documentElement.setAttribute('lang', t('@@ui_locale', 'en').replace(/_/g, '-'));
    themeManager.initTheme();

    // Apply internationalization
    applyI18n();

    // Check WebGPU support before proceeding
    if (!navigator.gpu) {
        showUnsupportedScreen();
        return;
    }

    // Get elements
    const startTestBtn = document.getElementById('start-test') as HTMLButtonElement;
    const skipTestBtn = document.getElementById('skip-test') as HTMLButtonElement;
    const confirmTierBtn = document.getElementById('confirm-tier') as HTMLButtonElement;
    const finishBtn = document.getElementById('finish') as HTMLButtonElement;
    const openOptionsBtn = document.getElementById('open-options') as HTMLButtonElement;
    const tierButtons = document.querySelectorAll<HTMLButtonElement>('.tier-btn');

    // Step 1: GPU Test
    startTestBtn.addEventListener('click', async () => {
        startTestBtn.disabled = true;
        skipTestBtn.style.display = 'none';

        const testStatus = document.getElementById('test-status');
        const progressContainer = document.getElementById('progress-container');
        const progressFill = document.getElementById('progress-fill');
        const progressText = document.getElementById('progress-text');
        if (!testStatus || !progressContainer || !progressFill || !progressText) {
          console.error('Required benchmark UI elements not found');
          startTestBtn.disabled = false;
          skipTestBtn.style.display = 'block';
          return;
        }

        testStatus.style.display = 'none';
        progressContainer.style.display = 'block';

        try {
            const result = await runGPUBenchmark((progress: BenchmarkProgress) =>
                renderBenchmarkProgress(progress, progressFill, progressText),
            );

            // A partial run leaves unmeasured tiers at Infinity and would fail
            // validation on read; fall into the existing failure path instead.
            if (!isBenchmarkResultComplete(result)) {
                throw new Error('Benchmark did not complete all tiers');
            }

            benchmarkResult = result;
            selectedTier = result.tier;

            // Save results
            await saveLocalSettings({
                performanceTier: selectedTier,
                gpuBenchmarkResult: result,
            });

            // Update result display
            updateResultDisplay();

            // Jump to step 2
            goToStep(2);
        } catch (error) {
            console.error('Benchmark failed:', error);
            benchmarkResult = null;
            progressText.textContent = t('testFailedDefault', 'Test failed. Using default settings.');
            selectedTier = 'balanced';

            try {
                await saveLocalSettings({ performanceTier: selectedTier });
            } catch (saveErr) {
                console.warn('Failed to save fallback tier:', saveErr);
            }

            setTimeout(() => goToStep(2), 2000);
        }
    });

    // Skip test
    skipTestBtn.addEventListener('click', async () => {
        selectedTier = 'balanced';
        try {
            await saveLocalSettings({ performanceTier: selectedTier });
        } catch (err) {
            console.warn('Failed to save default tier:', err);
        }
        goToStep(2);
    });

    // Tier selection
    tierButtons.forEach(btn => {
        btn.addEventListener('click', () => {
            const tier = btn.getAttribute('data-tier') as PerformanceTier;
            selectedTier = tier;
            updateTierButtons();
        });
    });

    // Confirm tier
    confirmTierBtn.addEventListener('click', async () => {
        try {
            await saveLocalSettings({
                performanceTier: selectedTier,
                hasCompletedOnboarding: true,
            });
            // Notify all renderers to update
            sendMessage({ type: 'SETTINGS_UPDATED' }).catch(() => { /* ignore */ });
        } catch (err) {
            console.error('Failed to save onboarding tier:', err);
        }
        goToStep(3);
    });

    // Finish
    finishBtn.addEventListener('click', () => {
        window.close();
    });

    openOptionsBtn.addEventListener('click', () => {
        chrome.runtime.openOptionsPage();
        window.close();
    });
});

function showUnsupportedScreen(): void {
    // Hide step indicator and all step content
    const stepIndicator = document.querySelector('.step-indicator') as HTMLElement;
    if (stepIndicator) {
        stepIndicator.style.display = 'none';
    }
    document.querySelectorAll('.step-content').forEach(el => {
        (el as HTMLElement).style.display = 'none';
    });

    // Show unsupported screen
    const unsupportedScreen = document.getElementById('unsupported-screen');
    if (unsupportedScreen) {
        unsupportedScreen.style.display = 'block';
        // Apply i18n to the newly visible content
        applyI18n(unsupportedScreen);
    }
}

function goToStep(step: number): void {
    // Update step indicators
    document.querySelectorAll('.step').forEach((el, i) => {
        el.classList.remove('active', 'completed');
        if (i + 1 < step) el.classList.add('completed');
        if (i + 1 === step) el.classList.add('active');
    });

    // Update content
    document.querySelectorAll('.step-content').forEach((el, i) => {
        el.classList.toggle('active', i + 1 === step);
    });

    if (step === 2) {
        updateTierButtons();
    }
}

function updateResultDisplay(): void {
    const resultTier = document.getElementById('result-tier');
    const resultDesc = document.getElementById('result-desc');
    if (!resultTier || !resultDesc) {
      console.error('Required result display elements not found');
      return;
    }

    const display = TIER_DISPLAY[selectedTier];
    resultTier.textContent = `${display.icon} ${display.name}`;

    // Only show recommendation text if the selected tier matches the benchmark-recommended tier
    if (benchmarkResult && selectedTier === benchmarkResult.tier) {
        resultDesc.textContent = t('resultDesc', 'This tier is recommended based on your hardware.');
        resultDesc.style.display = 'block';
    } else if (benchmarkResult) {
        // User selected a different tier
        resultDesc.textContent = t('manuallySelected', 'You have selected a different tier.');
        resultDesc.style.display = 'block';
    } else {
        // Test was skipped
        resultDesc.textContent = t('defaultTier', 'Default tier selected.');
        resultDesc.style.display = 'block';
    }
}

function updateTierButtons(): void {
    document.querySelectorAll<HTMLButtonElement>('.tier-btn').forEach(btn => {
        const tier = btn.getAttribute('data-tier');
        const isActive = tier === selectedTier;
        btn.classList.toggle('active', isActive);
        btn.setAttribute('aria-pressed', String(isActive));
    });

    updateResultDisplay();
}
