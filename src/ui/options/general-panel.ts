/**
 * General Settings panel for the options page.
 *
 * Handles cross-origin fix toggle, theme selection, tier select value sync,
 * color grading toggle + slider delegation, and the About section version number.
 */
import { saveSettings, getLocalSettings, saveLocalSettings } from '@utils/settings';
import { DEFAULT_RESTORE_POLICY } from '@/constants';
import { t } from '@utils/i18n';
import { showToast } from '../common/toast';
import { themeManager } from '../theme-manager';
import { renderColorGradingSliders, setColorGradingSlidersEnabled } from './color-grading-panel';

import type { AppContext } from './modes-panel';

export function initGeneralPanel(
  ctx: AppContext,
  crossOriginFixToggle: HTMLInputElement,
  themeSelect: HTMLSelectElement,
  tierSelect: HTMLSelectElement,
  colorGradingToggle: HTMLInputElement,
  colorGradingSliders: HTMLElement,
  versionNumberSpan: HTMLSpanElement,
  enableHotkeyToggle: HTMLInputElement,
  diagnosticsToggle: HTMLInputElement,
  restorePolicySelect: HTMLSelectElement,
  diagnosticsDetailSelect: HTMLSelectElement | null,
): { render(): Promise<void> } {

  let colorGradingSaveTimer: number | null = null;
  let pendingColorGrading: import('@/types').ColorGradingSettings | null = null;
  const flushColorGradingSave = async (): Promise<void> => {
    if (colorGradingSaveTimer !== null) {
      clearTimeout(colorGradingSaveTimer);
      colorGradingSaveTimer = null;
      const toSave = pendingColorGrading;
      pendingColorGrading = null;
      if (toSave) {
        try {
          await saveSettings({ colorGrading: toSave });
          ctx.notifyUpdate();
        } catch {
          showToast(t('saveFailed', 'Failed to save settings'), 'error');
        }
      }
    }
  };
  window.addEventListener('pagehide', () => {
    void flushColorGradingSave();
  });

  async function render() {
    const state = ctx.getState();
    crossOriginFixToggle.checked = state.enableCrossOriginFix;
    themeSelect.value = themeManager.getTheme();
    tierSelect.value = ctx.getTier();

    // Diagnostics + restore-policy controls read from local settings (reuse ctx policy if present)
    const localSettings = await getLocalSettings();
    diagnosticsToggle.checked = localSettings.showDiagnostics ?? false;
    const policy = localSettings.restorePolicy ?? ctx.getRestorePolicy?.() ?? DEFAULT_RESTORE_POLICY;
    ctx.setRestorePolicy?.(policy);
    restorePolicySelect.value = policy;
    if (diagnosticsDetailSelect) {
      diagnosticsDetailSelect.value = localSettings.diagnosticsDetail ?? 'auto';
    }

    // Hotkey toggle reads from synced settings
    enableHotkeyToggle.checked = state.enableHotkey ?? true;

    const hotkeyDisplay = document.getElementById('hotkey-display');
    if (hotkeyDisplay && chrome.commands?.getAll) {
      chrome.commands.getAll().then((commands) => {
        const toggleCmd = commands.find((c) => c.name === 'toggle-enhancement');
        if (toggleCmd?.shortcut) {
          hotkeyDisplay.textContent = toggleCmd.shortcut;
        }
      }).catch(() => { /* keep HTML fallback */ });
    }

    if (versionNumberSpan) {
      const manifest = chrome.runtime.getManifest();
      versionNumberSpan.textContent = manifest.version;
    }

    renderColorGradingUI();
  }

  function renderColorGradingUI() {
    const state = ctx.getState();
    colorGradingToggle.checked = state.colorGrading.enabled;
    renderColorGradingSliders(
      state.colorGrading,
      colorGradingSliders,
      state.colorGrading.enabled,
      async (updated) => {
        const latestState = ctx.getState();
        latestState.colorGrading = { ...updated, enabled: latestState.colorGrading.enabled };
        pendingColorGrading = latestState.colorGrading;
        if (colorGradingSaveTimer !== null) clearTimeout(colorGradingSaveTimer);
        colorGradingSaveTimer = window.setTimeout(() => {
          void flushColorGradingSave();
        }, 250);
      },
    );
  }

  // --- Cross-Origin Fix Toggle ---
  crossOriginFixToggle.addEventListener('change', async (e) => {
    const enabled = (e.target as HTMLInputElement).checked;
    ctx.getState().enableCrossOriginFix = enabled;
    try {
      await saveSettings({ enableCrossOriginFix: enabled });
      ctx.notifyUpdate();
    } catch {
      ctx.getState().enableCrossOriginFix = !enabled;
      crossOriginFixToggle.checked = !enabled;
      showToast(t('saveFailed', 'Failed to save settings'), 'error');
    }
  });

  // --- Theme Select ---
  themeSelect.addEventListener('change', (e) => {
    const selectedTheme = (e.target as HTMLSelectElement).value as 'light' | 'dark' | 'auto';
    themeManager.setTheme(selectedTheme);
  });

  // --- Hotkey Toggle ---
  enableHotkeyToggle.addEventListener('change', async (e) => {
    const enabled = (e.target as HTMLInputElement).checked;
    ctx.getState().enableHotkey = enabled;
    try {
      await saveSettings({ enableHotkey: enabled });
      ctx.notifyUpdate();
    } catch {
      ctx.getState().enableHotkey = !enabled;
      enableHotkeyToggle.checked = !enabled;
      showToast(t('saveFailed', 'Failed to save settings'), 'error');
    }
  });

  // --- Hotkey Settings Links ---
  const openChromeShortcuts = document.getElementById('open-chrome-shortcuts');
  const openFirefoxAddons = document.getElementById('open-firefox-addons');

  if (openChromeShortcuts) {
    openChromeShortcuts.addEventListener('click', (e) => {
      e.preventDefault();
      Promise.resolve(chrome.tabs.create({ url: 'chrome://extensions/shortcuts' })).catch(() => {
        showToast(t('saveFailed', 'Cannot open browser shortcuts page here'), 'info');
      });
    });
  }
  if (openFirefoxAddons) {
    openFirefoxAddons.addEventListener('click', (e) => {
      e.preventDefault();
      Promise.resolve(chrome.tabs.create({ url: 'about:addons' })).catch(() => {
        showToast(t('saveFailed', 'Cannot open browser add-ons page here'), 'info');
      });
    });
  }

  // --- Color Grading Toggle ---
  colorGradingToggle.addEventListener('change', async (e) => {
    const enabled = (e.target as HTMLInputElement).checked;
    const latestState = ctx.getState();
    latestState.colorGrading.enabled = enabled;
    setColorGradingSlidersEnabled(colorGradingSliders, enabled);
    try {
      await saveSettings({ colorGrading: latestState.colorGrading });
      ctx.notifyUpdate();
    } catch {
      latestState.colorGrading.enabled = !enabled;
      colorGradingToggle.checked = !enabled;
      setColorGradingSlidersEnabled(colorGradingSliders, !enabled);
      showToast(t('saveFailed', 'Failed to save settings'), 'error');
    }
  });

  // --- Diagnostics Toggle ---
  diagnosticsToggle.addEventListener('change', async (e) => {
    const enabled = (e.target as HTMLInputElement).checked;
    try {
      await saveLocalSettings({ showDiagnostics: enabled });
      ctx.notifyUpdate();
    } catch {
      diagnosticsToggle.checked = !enabled;
      showToast(t('saveFailed', 'Failed to save settings'), 'error');
    }
  });

  // --- Diagnostics Detail Level (local) ---
  diagnosticsDetailSelect?.addEventListener('change', async (e) => {
    const value = (e.target as HTMLSelectElement).value;
    if (value !== 'auto' && value !== 'compact' && value !== 'expanded') return;
    try {
      await saveLocalSettings({ diagnosticsDetail: value });
      ctx.notifyUpdate();
    } catch {
      showToast(t('saveFailed', 'Failed to save settings'), 'error');
    }
  });

  // --- Restore policy (local) ---
  restorePolicySelect.addEventListener('change', async (e) => {
    const value = (e.target as HTMLSelectElement).value;
    if (value !== 'off' && value !== 'gate' && value !== 'trailing' && value !== 'leading') return;
    try {
      await saveLocalSettings({ restorePolicy: value });
      ctx.setRestorePolicy?.(value);
      // The options page never receives its own cross-context update, so refresh
      // the modes panel here to update the restore-policy note immediately.
      ctx.refreshModesPanel?.();
      ctx.notifyUpdate();
    } catch {
      showToast(t('saveFailed', 'Failed to save settings'), 'error');
    }
  });

  return { render };
}
