import './options.css';
import '../common-vars.css';
import '../common/toast.css';
import { getSettings, getLocalSettings } from '@utils/settings';
import { DEFAULT_RESTORE_POLICY } from '@/constants';
import type { Anime4KWebExtSettings, PerformanceTier, RestorePolicy } from '@/types';
import { themeManager } from '../theme-manager';
import { Sidebar } from './Sidebar';
import { sendMessage, onMessage } from '@utils/messaging';
import { applyI18n, t, TIER_DISPLAY } from '@utils/i18n';
import { showToast } from '../common/toast';
import { initModesPanel } from './modes-panel';
import { initWhitelistPanel } from './whitelist-panel';
import { initBenchmarkPanel } from './benchmark-panel';
import { initGeneralPanel } from './general-panel';
import type { AppContext } from './modes-panel';

// --- Global State ---
let settingsState: Anime4KWebExtSettings;
let currentTier: PerformanceTier = 'balanced';
let currentRestorePolicy: RestorePolicy = DEFAULT_RESTORE_POLICY;
let isInitialized = false;

// --- UI Elements ---
const modesContainer = document.getElementById('modes-container') as HTMLElement;
const addModeBtn = document.getElementById('add-mode-btn') as HTMLButtonElement;
const importModesBtn = document.getElementById('import-modes-btn') as HTMLButtonElement;
const exportModesBtn = document.getElementById('export-modes-btn') as HTMLButtonElement;
const rulesContainer = document.getElementById('rules-container') as HTMLElement;
const addRuleBtn = document.getElementById('add-rule') as HTMLButtonElement;
const importBtn = document.getElementById('import-btn') as HTMLButtonElement;
const exportBtn = document.getElementById('export-btn') as HTMLButtonElement;
const crossOriginFixToggle = document.getElementById('cross-origin-fix-toggle') as HTMLInputElement;
const autoEnableToggle = document.getElementById('auto-enable-toggle') as HTMLInputElement;
const autoEnableSettleInput = document.getElementById('auto-enable-settle-ms') as HTMLInputElement;
const whitelistEnabledToggle = document.getElementById('whitelist-enabled-toggle') as HTMLInputElement;
const colorGradingToggle = document.getElementById('color-grading-toggle') as HTMLInputElement;
const colorGradingSliders = document.getElementById('color-grading-sliders') as HTMLElement;
const themeSelect = document.getElementById('theme-select') as HTMLSelectElement;
const versionNumberSpan = document.getElementById('version-number') as HTMLSpanElement;

// --- Smart Features UI Elements ---
const runBenchmarkBtn = document.getElementById('run-benchmark-btn') as HTMLButtonElement;
const tierSelect = document.getElementById('tier-select') as HTMLSelectElement;
const enableHotkeyToggle = document.getElementById('enable-hotkey-toggle') as HTMLInputElement;
const diagnosticsToggle = document.getElementById('diagnostics-toggle') as HTMLInputElement;
const diagnosticsDetailSelect = document.getElementById('diagnostics-detail-select') as HTMLSelectElement | null;
const restorePolicySelect = document.getElementById('restore-policy-select') as HTMLSelectElement;

// Every element the panels bind unconditionally. Optional elements
// (diagnostics-detail-select, open-*-shortcuts, benchmark-progress*, sidebar,
// version-number) are guarded by an if/try or optional chaining in their
// consumers and stay out so a valid reduced markup is not rejected here.
export const REQUIRED_ELEMENT_IDS = [
  // modes panel
  'modes-container', 'add-mode-btn', 'import-modes-btn', 'export-modes-btn',
  // benchmark panel
  'run-benchmark-btn', 'tier-select',
  // general panel
  'cross-origin-fix-toggle', 'theme-select', 'color-grading-toggle', 'color-grading-sliders',
  'enable-hotkey-toggle', 'diagnostics-toggle', 'restore-policy-select',
  // whitelist panel
  'rules-container', 'add-rule', 'import-btn', 'export-btn',
  'auto-enable-toggle', 'auto-enable-settle-ms', 'whitelist-enabled-toggle',
] as const;

export function findMissingRequiredElements(root: Document = document): string[] {
  return REQUIRED_ELEMENT_IDS.filter((id) => !root.getElementById(id));
}

// --- AppContext: shared state + callbacks for all panels ---
const ctx: AppContext = {
  getState: () => settingsState,
  getTier: () => currentTier,
  setTier: (tier: PerformanceTier) => { currentTier = tier; },
  getRestorePolicy: () => currentRestorePolicy,
  setRestorePolicy: (policy: RestorePolicy) => { currentRestorePolicy = policy; },
  notifyUpdate: (modifiedModeId?: string) => {
    sendMessage({ type: 'SETTINGS_UPDATED', modifiedModeId }).catch(() => {
      // Background/tabs may not be listening — ignore silently
    });
  },
};

// --- I18n Setup ---
const setupInternationalization = () => {
  applyI18n();

  // Add icons to tier select options
  document.querySelectorAll<HTMLOptionElement>('#tier-select option').forEach(option => {
    const display = TIER_DISPLAY[option.value as PerformanceTier];
    if (display && option.textContent && !option.textContent.startsWith(display.icon)) {
      option.textContent = `${display.icon} ${option.textContent}`;
    }
  });
};

// --- Entry ---
function main() {
  const missingElements = findMissingRequiredElements();
  if (missingElements.length > 0) {
    console.error('Required UI elements not found. Aborting initialization.');
    return;
  }

  // --- Initialize panels (bind DOM + events; returns render handles) ---
  const modesPanel = initModesPanel(ctx, modesContainer, addModeBtn, exportModesBtn, importModesBtn);
  const whitelistPanel = initWhitelistPanel(ctx, rulesContainer, addRuleBtn, exportBtn, importBtn, autoEnableToggle, autoEnableSettleInput, whitelistEnabledToggle);

  // onTierChanged is called when the tier changes (manual select or benchmark apply).
  // It syncs the tier-select display AND re-renders mode chains (which depend on tier).
  const onTierChanged = () => {
    if (tierSelect) tierSelect.value = ctx.getTier();
    modesPanel.render();
  };
  initBenchmarkPanel(ctx, runBenchmarkBtn, tierSelect, onTierChanged);

  const generalPanel = initGeneralPanel(
    ctx,
    crossOriginFixToggle,
    themeSelect,
    tierSelect,
    colorGradingToggle,
    colorGradingSliders,
    versionNumberSpan,
    enableHotkeyToggle,
    diagnosticsToggle,
    restorePolicySelect,
    diagnosticsDetailSelect,
  );

  // --- Cross-context message listener ---
  onMessage((message) => {
    if (!isInitialized) return;
    if (message.type === 'WHITELIST_UPDATED') {
      void (async () => {
        settingsState = await getSettings();
        whitelistPanel.render();
        modesPanel.render();
      })().catch((err) => {
        console.error('[Options] Failed to refresh on WHITELIST_UPDATED:', err);
      });
    } else if (message.type === 'SETTINGS_UPDATED') {
      void (async () => {
        const [nextSettings, localSettings] = await Promise.all([
          getSettings(),
          getLocalSettings(),
        ]);
        settingsState = nextSettings;
        currentTier = localSettings.performanceTier;
        currentRestorePolicy = localSettings.restorePolicy ?? DEFAULT_RESTORE_POLICY;
        modesPanel.render();
        whitelistPanel.render();
        await generalPanel.render();
        console.log('[Options] Settings updated, tier:', currentTier);
      })().catch((err) => {
        console.error('[Options] Failed to refresh on SETTINGS_UPDATED:', err);
      });
    }
  });

  // --- Main Initialization ---
  document.addEventListener('DOMContentLoaded', async () => {
    document.documentElement.setAttribute('lang', t('@@ui_locale', 'en').replace(/_/g, '-'));
    await themeManager.initTheme();
    setupInternationalization();

    // Initialize sidebar
    try {
      const sidebar = new Sidebar();
      sidebar.initialize();
    } catch (error) {
      console.error('Failed to initialize sidebar:', error);
    }

    try {
      // Load initial state from storage once
      const [loadedSettings, localSettings] = await Promise.all([
        getSettings(),
        getLocalSettings(),
      ]);
      settingsState = loadedSettings;
      currentTier = localSettings.performanceTier;
      currentRestorePolicy = localSettings.restorePolicy ?? DEFAULT_RESTORE_POLICY;
      isInitialized = true;

      // Initial UI rendering from state
      modesPanel.render();
      whitelistPanel.render();
      await generalPanel.render();
    } catch (error) {
      console.error('[Options] Failed to load initial settings:', error);
      showToast(t('saveFailed', 'Failed to load settings'), 'error');
    }
  });
}

main();
