/**
 * Whitelist Management panel for the options page.
 *
 * Renders pattern-based whitelist rules with enable/disable toggles
 * and provides add/import/export actions.
 */
import { saveSettings } from '@utils/settings';
import { normalizeRulePattern, validateRulePattern, removeWhitelistRules, updateWhitelistRule, addWhitelistRule, notifyWhitelistUpdated } from '@utils/whitelist';
import type { WhitelistRule } from '@/types';
import { downloadJSON, openFile } from './import-export';
import { t } from '@utils/i18n';
import { showToast } from '../common/toast';

import type { AppContext } from './modes-panel';

export function initWhitelistPanel(
  ctx: AppContext,
  rulesContainer: HTMLElement,
  addRuleBtn: HTMLButtonElement,
  exportBtn: HTMLButtonElement,
  importBtn: HTMLButtonElement,
  autoEnableToggle: HTMLInputElement,
  autoEnableSettleInput: HTMLInputElement,
  whitelistEnabledToggle: HTMLInputElement,
): { render(): void } {

  function render() {
    const state = ctx.getState();
    whitelistEnabledToggle.checked = state.whitelistEnabled;
    autoEnableToggle.checked = state.autoEnableOnWhitelist;
    autoEnableSettleInput.value = String(state.autoEnableSettleMs);
    rulesContainer.textContent = ''; // Clear existing rules
    state.whitelist.forEach((rule) => {
      const row = document.createElement('tr');

      const patternCell = document.createElement('td');
      const patternInput = document.createElement('input');
      patternInput.type = 'text';
      patternInput.value = rule.pattern;
      patternInput.className = 'pattern-input';
      patternInput.setAttribute('aria-label', t('whitelistPattern', 'Whitelist pattern'));
      patternInput.addEventListener('change', async (e) => {
        const newPattern = normalizeRulePattern((e.target as HTMLInputElement).value);
        if (!validateRulePattern(newPattern)) {
          showToast(t('invalidPattern', 'Invalid pattern format'), 'error');
          (e.target as HTMLInputElement).value = rule.pattern;
          return;
        }
        const latestState = ctx.getState();
        const isDuplicate = latestState.whitelist.some(
          r => r !== rule && r.pattern.toLowerCase() === newPattern.toLowerCase(),
        );
        if (isDuplicate) {
          showToast(t('ruleAlreadyExists', 'This rule already exists.'), 'error');
          (e.target as HTMLInputElement).value = rule.pattern;
          return;
        }
        try {
          await updateWhitelistRule(rule.pattern, newPattern);
          rule.pattern = newPattern; // Update state
          (e.target as HTMLInputElement).value = newPattern;
        } catch {
          showToast(t('saveFailed', 'Failed to save settings'), 'error');
          (e.target as HTMLInputElement).value = rule.pattern;
        }
      });
      patternCell.appendChild(patternInput);

      const enabledCell = document.createElement('td');
      enabledCell.className = 'cell-center';
      const switchLabel = document.createElement('label');
      switchLabel.className = 'switch';
      const enabledCheckbox = document.createElement('input');
      enabledCheckbox.type = 'checkbox';
      enabledCheckbox.checked = rule.enabled;
      enabledCheckbox.setAttribute('aria-label', `${t('enableRule', 'Enable rule')} ${rule.pattern}`);
      enabledCheckbox.addEventListener('change', async (e) => {
        const enabled = (e.target as HTMLInputElement).checked;
        try {
          await updateWhitelistRule(rule.pattern, enabled);
          rule.enabled = enabled; // Update state
        } catch {
          enabledCheckbox.checked = !enabled;
          showToast(t('saveFailed', 'Failed to save settings'), 'error');
        }
      });
      const sliderSpan = document.createElement('span');
      sliderSpan.className = 'slider round';
      switchLabel.appendChild(enabledCheckbox);
      switchLabel.appendChild(sliderSpan);
      enabledCell.appendChild(switchLabel);

      const actionsCell = document.createElement('td');
      const deleteBtn = document.createElement('button');
      deleteBtn.textContent = t('delete', 'Delete');
      deleteBtn.className = 'action-btn';
      deleteBtn.addEventListener('click', async () => {
        try {
          await removeWhitelistRules([rule.pattern]);
          const latestState = ctx.getState();
          latestState.whitelist = latestState.whitelist.filter(r => r.pattern !== rule.pattern);
          render();
        } catch {
          showToast(t('saveFailed', 'Failed to save settings'), 'error');
        }
      });
      actionsCell.appendChild(deleteBtn);

      row.appendChild(enabledCell);
      row.appendChild(patternCell);
      row.appendChild(actionsCell);
      rulesContainer.appendChild(row);
    });
  }

  // --- Enable Whitelist Mode Toggle ---
  whitelistEnabledToggle.addEventListener('change', async (e) => {
    const enabled = (e.target as HTMLInputElement).checked;
    ctx.getState().whitelistEnabled = enabled;
    try {
      await saveSettings({ whitelistEnabled: enabled });
      // SETTINGS_UPDATED only re-applies existing enhancers; the whitelist relay
      // makes content re-run the full evaluation (incl. tearing down a page that
      // just became excluded).
      notifyWhitelistUpdated();
    } catch {
      ctx.getState().whitelistEnabled = !enabled;
      whitelistEnabledToggle.checked = !enabled;
      showToast(t('saveFailed', 'Failed to save settings'), 'error');
    }
  });

  // --- Auto-enable on Whitelist Toggle ---
  autoEnableToggle.addEventListener('change', async (e) => {
    const enabled = (e.target as HTMLInputElement).checked;
    ctx.getState().autoEnableOnWhitelist = enabled;
    try {
      await saveSettings({ autoEnableOnWhitelist: enabled });
      ctx.notifyUpdate();
    } catch {
      ctx.getState().autoEnableOnWhitelist = !enabled;
      autoEnableToggle.checked = !enabled;
      showToast(t('saveFailed', 'Failed to save settings'), 'error');
    }
  });

  // --- Auto-enable Delay (ms) ---
  // Only affects future auto-enables, so it must not trigger a reapply via
  // ctx.notifyUpdate().
  autoEnableSettleInput.addEventListener('change', async (e) => {
    const rawStr = (e.target as HTMLInputElement).value.trim();
    const raw = rawStr === '' ? Number.NaN : Number(rawStr);
    const value = Number.isNaN(raw) ? 300 : Math.round(Math.min(Math.max(raw, 0), 10000));
    autoEnableSettleInput.value = String(value);
    ctx.getState().autoEnableSettleMs = value;
    try {
      await saveSettings({ autoEnableSettleMs: value });
    } catch {
      showToast(t('saveFailed', 'Failed to save settings'), 'error');
    }
  });

  // --- Add Rule ---
  addRuleBtn.addEventListener('click', async () => {
    const newPattern = '*.example.com/*';
    const state = ctx.getState();
    if (state.whitelist.some(r => r.pattern === newPattern)) {
      showToast(t('ruleAlreadyExists', 'This rule already exists.'), 'error');
      return;
    }
    try {
      await addWhitelistRule(newPattern, true);
      state.whitelist.push({ pattern: newPattern, enabled: true });
      render();
    } catch {
      showToast(t('saveFailed', 'Failed to save settings'), 'error');
    }
  });

  // --- Export ---
  exportBtn.addEventListener('click', () => {
    downloadJSON(ctx.getState().whitelist, 'anime4k-whitelist.json');
  });

  // --- Import ---
  importBtn.addEventListener('click', async () => {
    try {
      const json = await openFile();
      const rules = JSON.parse(json);
      if (!Array.isArray(rules)) throw new Error('Invalid format: not an array');

      const validated: WhitelistRule[] = [];
      for (const rule of rules) {
        if (typeof rule !== 'object' || rule === null ||
            typeof rule.pattern !== 'string' || typeof rule.enabled !== 'boolean') {
          // Reject the whole file so a typo cannot half-import.
          throw new Error('Invalid whitelist rule');
        }
        const pattern = normalizeRulePattern(rule.pattern);
        if (!validateRulePattern(pattern)) {
          throw new Error('Invalid whitelist rule');
        }
        validated.push({ pattern, enabled: rule.enabled });
      }

      // Merge with the existing rules; re-importing a file must not drop rules.
      const whitelist = [...ctx.getState().whitelist];
      for (const rule of validated) {
        if (!whitelist.some(r => r.pattern === rule.pattern)) whitelist.push(rule);
      }

      await saveSettings({ whitelist });
      ctx.getState().whitelist = whitelist;
      notifyWhitelistUpdated();
      render();
      showToast(t('importSuccess', 'Import successful'), 'success');
    } catch (error) {
      if (error instanceof Error && error.message === 'No file selected') {
        console.log('File import cancelled.');
        return;
      }
      console.error('Import failed:', error);
      showToast(t('importError', 'Import failed: invalid format or file error.'), 'error');
    }
  });

  return { render };
}
