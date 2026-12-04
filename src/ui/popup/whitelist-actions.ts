// whitelist-actions.ts — Whitelist toggle, add-rule, and remove-rule handlers
import { getSettings, saveSettings } from '@utils/settings';
import { addWhitelistRule, getMatchingWhitelistRules, notifyWhitelistUpdated, removeWhitelistRules } from '@utils/whitelist';
import { showToast } from '../common/toast';
import { t } from '@utils/i18n';
import type { WhitelistRule } from '../../types';

export function initWhitelistActions(opts: {
  whitelistToggle: HTMLInputElement;
  addCurrentPageBtn: HTMLButtonElement;
  addCurrentDomainBtn: HTMLButtonElement;
  addParentPathBtn: HTMLButtonElement;
  removeFromWhitelistBtn: HTMLButtonElement;
  whitelistButtons: HTMLElement;
}) {
  const {
    whitelistToggle,
    addCurrentPageBtn,
    addCurrentDomainBtn,
    addParentPathBtn,
    removeFromWhitelistBtn,
    whitelistButtons,
  } = opts;

  const isHttpUrl = (rawUrl: string | undefined): boolean => {
    if (!rawUrl) return false;
    try {
      const protocol = new URL(rawUrl).protocol;
      return protocol === 'http:' || protocol === 'https:';
    } catch {
      return false;
    }
  };

  // Show the remove button and hide the add buttons when the URL is whitelisted.
  const renderWhitelistControls = (url: string, rules: WhitelistRule[] | null | undefined): void => {
    const allowed = isHttpUrl(url);
    addCurrentPageBtn.disabled = !allowed;
    addCurrentDomainBtn.disabled = !allowed;
    addParentPathBtn.disabled = !allowed;
    removeFromWhitelistBtn.disabled = !allowed;
    const isWhitelisted = allowed && getMatchingWhitelistRules(url, rules).length > 0;
    whitelistButtons.hidden = isWhitelisted;
    removeFromWhitelistBtn.hidden = !isWhitelisted;
  };

  // Whitelist enable/disable toggle change handler
  whitelistToggle.addEventListener('change', async () => {
    const nextEnabled = whitelistToggle.checked;
    try {
      await saveSettings({ whitelistEnabled: nextEnabled });
      notifyWhitelistUpdated();
      console.log('Whitelist enabled:', nextEnabled);
    } catch (error) {
      console.error('Error saving whitelist toggle:', error);
      whitelistToggle.checked = !nextEnabled;
      showToast(t('saveFailed', 'Failed to save settings'), 'error');
    }
  });

  // "Add to whitelist" button event handlers. Each re-evaluates from the rule
  // just persisted rather than re-reading settings: getSettings() has a short
  // TTL cache and the storage.onChanged invalidation may not have fired yet in
  // the same tick.
  addCurrentPageBtn.addEventListener('click', async () => {
    try {
      const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
      const tabUrl = tabs[0]?.url;
      if (tabUrl && isHttpUrl(tabUrl)) {
        const url = new URL(tabUrl);
        const cleanUrl = url.hostname + url.pathname;
        await addWhitelistRule(cleanUrl);
        showToast(t('pageAdded', 'URL added to whitelist'), 'success');
        renderWhitelistControls(tabUrl, [{ pattern: cleanUrl, enabled: true }]);
      }
    } catch (error) {
      console.error('Error adding current URL:', error);
      showToast('Failed to add URL to whitelist', 'error');
    }
  });

  addCurrentDomainBtn.addEventListener('click', async () => {
    try {
      const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
      const tabUrl = tabs[0]?.url;
      if (tabUrl && isHttpUrl(tabUrl)) {
        const url = new URL(tabUrl);
        const pattern = `${url.hostname}/*`;
        await addWhitelistRule(pattern);
        showToast(t('domainAdded', 'Domain added to whitelist'), 'success');
        renderWhitelistControls(tabUrl, [{ pattern, enabled: true }]);
      }
    } catch (error) {
      console.error('Error adding current domain:', error);
      showToast('Failed to add domain to whitelist', 'error');
    }
  });

  addParentPathBtn.addEventListener('click', async () => {
    try {
      const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
      const tabUrl = tabs[0]?.url;
      if (tabUrl && isHttpUrl(tabUrl)) {
        const url = new URL(tabUrl);
        const pathParts = url.pathname.split('/').filter(p => p);
        const parentPath = pathParts.length > 1 ? pathParts.slice(0, -1).join('/') : '';
        const pattern = parentPath ? `${url.hostname}/${parentPath}/*` : `${url.hostname}/*`;
        await addWhitelistRule(pattern);
        showToast(t('parentPathAdded', 'Parent path added to whitelist'), 'success');
        renderWhitelistControls(tabUrl, [{ pattern, enabled: true }]);
      }
    } catch (error) {
      console.error('Error adding parent path:', error);
      showToast('Failed to add parent path to whitelist', 'error');
    }
  });

  // "Remove from whitelist" button handler. Removes every enabled rule that
  // covers the current page in one save, then swaps back to the add buttons.
  removeFromWhitelistBtn.addEventListener('click', async () => {
    try {
      const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
      const tabUrl = tabs[0]?.url;
      if (!tabUrl) return;

      const { whitelist } = await getSettings();
      const patterns = getMatchingWhitelistRules(tabUrl, whitelist).map(rule => rule.pattern);

      if (patterns.length === 0) {
        // Stale view — nothing actually matches anymore, restore add buttons.
        renderWhitelistControls(tabUrl, whitelist);
        return;
      }

      await removeWhitelistRules(patterns);
      showToast(t('removedFromWhitelist', 'Removed from whitelist'), 'success');
      renderWhitelistControls(tabUrl, []);
    } catch (error) {
      console.error('Error removing from whitelist:', error);
      showToast('Failed to remove from whitelist', 'error');
    }
  });

  return { renderWhitelistControls };
}
