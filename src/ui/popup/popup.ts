// popup.ts — Thin orchestrator: wires up control modules and coordinates save
import './popup.css';
import '../common-vars.css';
import '../common/toast.css';
import { showToast } from '../common/toast';
import { getSettings, saveSettings } from '../../utils/settings';
import { themeManager } from '../theme-manager';
import { sendMessage } from '@utils/messaging';
import { t, applyI18n } from '@utils/i18n';
import type { PerformanceTier } from '../../types';
import { initTierControls } from './tier-controls';
import { initModeControls } from './mode-controls';
import { initModeGuidance } from './mode-guidance';
import { initWhitelistActions } from './whitelist-actions';

// Current tier state
let currentTier: PerformanceTier = 'balanced';

document.addEventListener('DOMContentLoaded', async () => {
  themeManager.initTheme();

  // Set document language (normalize Chrome's underscore locale to BCP 47)
  document.documentElement.setAttribute('lang', t('@@ui_locale', 'en').replace(/_/g, '-'));

  // Set version info
  const versionInfo = document.getElementById('version-info');
  if (versionInfo) {
    const manifest = chrome.runtime.getManifest();
    versionInfo.textContent = manifest.version;
  }

  // Apply internationalization
  applyI18n();

  // Get DOM elements
  const tierButtons = document.querySelectorAll<HTMLButtonElement>('.tier-btn');
  const modeSelect = document.getElementById('mode-select') as HTMLSelectElement;
  const resolutionSelect = document.getElementById('resolution-select') as HTMLSelectElement;
  const modeDescription = document.getElementById('mode-description');
  const saveButton = document.getElementById('save-settings') as HTMLButtonElement;
  const whitelistToggle = document.getElementById('whitelist-toggle') as HTMLInputElement;
  const addCurrentPageBtn = document.getElementById('add-current-page') as HTMLButtonElement;
  const addCurrentDomainBtn = document.getElementById('add-current-domain') as HTMLButtonElement;
  const addParentPathBtn = document.getElementById('add-parent-path') as HTMLButtonElement;
  const removeFromWhitelistBtn = document.getElementById('remove-from-whitelist') as HTMLButtonElement;
  const whitelistButtons = document.querySelector<HTMLElement>('.whitelist-buttons');
  const openSettingsBtn = document.getElementById('open-settings') as HTMLButtonElement;
  const statusBadge = document.getElementById('status-badge') as HTMLSpanElement;
  const colorGradingToggle = document.getElementById('color-grading-toggle') as HTMLInputElement;

  if (!modeSelect || !resolutionSelect || !saveButton || !whitelistToggle ||
    !addCurrentPageBtn || !addCurrentDomainBtn || !addParentPathBtn ||
    !removeFromWhitelistBtn || !whitelistButtons || !openSettingsBtn || !colorGradingToggle) {
    console.error('Required elements not found');
    return;
  }

  // Update status badge
  const updateStatusBadge = (text: string, active = false) => {
    if (statusBadge) {
      statusBadge.textContent = text;
      statusBadge.classList.toggle('active', active);
    }
  };

  // Dirty state tracking
  let initialModeId: string;
  let initialResolution: string;
  let initialTier: PerformanceTier;

  const updateSaveButtonState = () => {
    const isDirty = modeSelect.value !== initialModeId ||
                    resolutionSelect.value !== initialResolution ||
                    currentTier !== initialTier;
    saveButton.disabled = !isDirty;
  };

  // Initialize tier controls
  const tierControls = initTierControls({
    tierButtons,
    getTier: () => currentTier,
    setTier: (tier) => { currentTier = tier; },
    onTierChanged: () => updateSaveButtonState(),
  });

  // Initialize mode controls
  const modeControls = initModeControls({
    modeSelect,
    onModeChanged: () => {
      const isCustomMode = modeSelect.value.startsWith('custom-');
      tierControls.setDisabled(isCustomMode);
      updateSaveButtonState();
    },
  });

  // Source-type description for the selected mode (hidden for custom modes).
  const modeGuidance = initModeGuidance({
    modeSelect,
    descriptionEl: modeDescription,
  });

  // Initialize whitelist actions
  const whitelistActions = initWhitelistActions({
    whitelistToggle,
    addCurrentPageBtn,
    addCurrentDomainBtn,
    addParentPathBtn,
    removeFromWhitelistBtn,
    whitelistButtons,
  });

  // Load settings
  let currentSettings;
  try {
    currentSettings = await getSettings();

    currentTier = currentSettings.performanceTier;
    initialModeId = currentSettings.selectedModeId;
    initialResolution = currentSettings.targetResolutionSetting;
    initialTier = currentSettings.performanceTier;

    tierControls.updateActiveTier(currentTier);
    modeControls.render(currentSettings);
    if (!modeSelect.value && modeSelect.options.length > 0) {
      modeSelect.value = modeSelect.options[0].value;
    }
    resolutionSelect.value = currentSettings.targetResolutionSetting;
    modeGuidance.update();
    whitelistToggle.checked = currentSettings.whitelistEnabled;
    colorGradingToggle.checked = currentSettings.colorGrading?.enabled ?? false;
    updateStatusBadge('Ready');
    updateSaveButtonState();

    // Check if a custom mode is selected
    const isCustomMode = modeSelect.value.startsWith('custom-');
    tierControls.setDisabled(isCustomMode);
  } catch (error) {
    console.error('Error loading settings:', error);
    const fallbackOpt = document.createElement('option');
    fallbackOpt.value = 'builtin-mode-a';
    fallbackOpt.textContent = 'Mode A';
    if (modeSelect.options.length === 0) {
      modeSelect.appendChild(fallbackOpt);
    }
    modeSelect.value = 'builtin-mode-a';
    resolutionSelect.value = 'x2';
    whitelistToggle.checked = false;
    initialModeId = modeSelect.value;
    initialResolution = resolutionSelect.value;
    initialTier = currentTier;
    updateSaveButtonState();
  }

  // If the active page is already whitelisted, replace the three add buttons
  // with the single remove button. Restricted/invalid tab URLs simply leave the
  // add buttons in place.
  if (currentSettings) {
    try {
      const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
      const tabUrl = tabs[0]?.url;
      if (tabUrl) {
        whitelistActions.renderWhitelistControls(tabUrl, currentSettings.whitelist);
      }
    } catch (error) {
      console.error('Error checking whitelist state for active tab:', error);
    }
  }

  // Update save button when resolution changes
  resolutionSelect.addEventListener('change', () => {
    updateSaveButtonState();
  });

  // "Save" button click handler
  saveButton.addEventListener('click', async () => {
    const selectedModeId = modeSelect.value;
    const selectedResolution = resolutionSelect.value;
    const selectedTier = currentTier;

    // Disable button during save to prevent spamming
    saveButton.disabled = true;

    try {
      const updatedSettings = {
        selectedModeId,
        targetResolutionSetting: selectedResolution,
        performanceTier: selectedTier,
      };
      await saveSettings(updatedSettings);

      console.log('Settings saved:', updatedSettings);

      // Update status badge + toast feedback
      updateStatusBadge('Applied', true);
      showToast(t('settingsSaved', 'Settings saved!'), 'success');

      // Update initial values so dirty tracking reflects the new baseline
      initialModeId = selectedModeId;
      initialResolution = selectedResolution;
      initialTier = selectedTier;

      // Mode and tier are global (storage.sync), so relay through the
      // background, which forwards SETTINGS_UPDATED to every open tab.
      sendMessage({ type: 'SETTINGS_UPDATED' }).catch((error: Error) => {
        console.warn('Settings update relay failed:', error.message);
      });

      // Re-enable button after save completes (disabled state tracks dirty state)
      updateSaveButtonState();

    } catch (error) {
      console.error('Error saving settings:', error);
      showToast('Failed to save settings', 'error');
      // Re-enable button on error so user can retry
      updateSaveButtonState();
    }
  });

  // Color Grading toggle change handler
  colorGradingToggle.addEventListener('change', async () => {
    const nextEnabled = colorGradingToggle.checked;
    try {
      const settings = await getSettings();
      const colorGrading = { ...settings.colorGrading, enabled: nextEnabled };
      await saveSettings({ colorGrading });
      console.log('Color grading enabled:', nextEnabled);

      // Notify every tab via the background relay
      sendMessage({ type: 'SETTINGS_UPDATED' }).catch((error: Error) => {
        console.warn('Message send error:', error.message);
      });
    } catch (error) {
      console.error('Error saving color grading toggle:', error);
      colorGradingToggle.checked = !nextEnabled;
      showToast(t('saveFailed', 'Failed to save settings'), 'error');
    }
  });

  openSettingsBtn.addEventListener('click', () => {
    chrome.runtime.openOptionsPage();
  });
});
