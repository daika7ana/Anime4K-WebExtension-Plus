/**
 * Whitelist management module
 * Provides whitelist rule matching, validation, and persistence
 */
import { getSettings, saveSettings } from './settings';
import { sendMessage } from './messaging';
import type { WhitelistRule } from '../types';

/**
 * Accept what users paste: drop the scheme and any query/fragment, which the
 * matcher (host + path) never looks at.
 */
export function normalizeRulePattern(pattern: string): string {
  return pattern.trim().replace(/^[a-z][a-z0-9+.-]*:\/\//i, '').split(/[?#]/)[0];
}

/**
 * Validate whitelist rule syntax
 * @param pattern Wildcard pattern
 */
export function validateRulePattern(pattern: string): boolean {
  const trimmed = pattern.trim();
  // Patterns are `host/path` with `*` as the only wildcard; matching strips
  // protocol and query, so those characters would silently never match.
  if (!trimmed || /\s/.test(trimmed)) return false;
  if (trimmed.includes('://') || /[?#]/.test(trimmed)) return false;
  return /[^*/]/.test(trimmed);
}

/**
 * Get every enabled whitelist rule whose wildcard pattern matches the URL.
 *
 * Matching semantics are identical to the previous `isUrlWhitelisted`
 * implementation: protocol and query string are stripped, patterns are
 * case-insensitive, and `*` is the only wildcard.
 *
 * @param url The URL to check
 * @param rules Whitelist rules (may be null/undefined)
 * @returns The enabled rules that match; empty for no rules or an invalid URL
 */
/** Linear-time O(N*M) case-insensitive glob matcher (`*` matches 0+ chars). */
function matchWildcardCaseInsensitive(pattern: string, text: string): boolean {
  const p = pattern.toLowerCase();
  const t = text.toLowerCase();
  let pi = 0;
  let ti = 0;
  let starPi = -1;
  let starTi = 0;

  while (ti < t.length) {
    if (pi < p.length && p[pi] === t[ti]) {
      pi++;
      ti++;
    } else if (pi < p.length && p[pi] === '*') {
      starPi = pi;
      starTi = ti;
      pi++;
    } else if (starPi !== -1) {
      pi = starPi + 1;
      starTi++;
      ti = starTi;
    } else {
      return false;
    }
  }

  while (pi < p.length && p[pi] === '*') {
    pi++;
  }
  return pi === p.length;
}

export function getMatchingWhitelistRules(
  url: string,
  rules: WhitelistRule[] | null | undefined,
): WhitelistRule[] {
  if (!rules || rules.length === 0) return [];

  try {
    const parsedUrl = new URL(url);

    return rules.filter(rule => {
      if (!rule.enabled) return false;

      const slashIdx = rule.pattern.indexOf('/');
      if (slashIdx === -1) {
        // Bare hostname/host pattern: match root path only.
        if (parsedUrl.pathname !== '/' && parsedUrl.pathname !== '') return false;
        const targetHost = rule.pattern.includes(':') ? parsedUrl.host : parsedUrl.hostname;
        return matchWildcardCaseInsensitive(rule.pattern, targetHost);
      }

      const hostPattern = rule.pattern.slice(0, slashIdx);
      const pathPattern = rule.pattern.slice(slashIdx);
      const targetHost = hostPattern.includes(':') ? parsedUrl.host : parsedUrl.hostname;
      return (
        matchWildcardCaseInsensitive(hostPattern, targetHost)
        && matchWildcardCaseInsensitive(pathPattern, parsedUrl.pathname)
      );
    });
  } catch (error) {
    console.error('[Whitelist] URL matching failed:', error);
    return [];
  }
}

/**
 * Check if a URL matches any enabled whitelist rule
 * @param url The URL to check
 * @param rules Array of whitelist rules
 */
export function isUrlWhitelisted(url: string, rules: WhitelistRule[]): boolean {
  return getMatchingWhitelistRules(url, rules).length > 0;
}

/**
 * Tell the background/content layer to re-evaluate the current tab's
 * whitelist state.
 */
export function notifyWhitelistUpdated(): void {
  Promise.resolve(sendMessage({ type: 'WHITELIST_UPDATED' })).catch(() => {
    // Background/options listener may not be awake — ignore silently
  });
}

/**
 * Add a new rule to the whitelist
 * @param pattern Wildcard pattern
 * @param enabled Whether the rule is enabled
 */
export async function addWhitelistRule(pattern: string, enabled: boolean = true): Promise<void> {
  const { whitelist } = await getSettings();
  const newRule: WhitelistRule = { pattern, enabled };

  const newWhitelist = whitelist || [];

  const existingRule = newWhitelist.find(r => r.pattern === pattern);

  if (existingRule) {
    if (existingRule.enabled === enabled) return;

    existingRule.enabled = enabled;
    await saveSettings({ whitelist: newWhitelist });

    notifyWhitelistUpdated();
    return;
  }

  newWhitelist.push(newRule);
  await saveSettings({ whitelist: newWhitelist });

  notifyWhitelistUpdated();
}

/**
 * Remove several whitelist rules in a single persist + notification.
 *
 * @param patterns Rule patterns to remove. If empty, or if no stored rule
 *   matches, this is a no-op.
 */
export async function removeWhitelistRules(patterns: string[]): Promise<void> {
  if (patterns.length === 0) return;

  const { whitelist } = await getSettings();
  if (!whitelist || whitelist.length === 0) return;

  const patternSet = new Set(patterns);
  const newWhitelist = whitelist.filter(r => !patternSet.has(r.pattern));

  // Nothing matched — avoid a pointless save/notification
  if (newWhitelist.length === whitelist.length) return;

  await saveSettings({ whitelist: newWhitelist });

  notifyWhitelistUpdated();
}

/**
 * Update a whitelist rule
 * @param oldPattern The rule pattern to update
 * @param update The update (either a new enabled state or a new pattern)
 */
export async function updateWhitelistRule(oldPattern: string, update: boolean | string): Promise<void> {
  const { whitelist } = await getSettings();

  if (whitelist) {
    const ruleIndex = whitelist.findIndex(r => r.pattern === oldPattern);
    if (ruleIndex !== -1) {
      if (typeof update === 'boolean') {
        // Update enabled state
        whitelist[ruleIndex].enabled = update;
      } else {
        const lowerUpdate = update.toLowerCase();
        const duplicate = whitelist.some(
          (r, idx) => idx !== ruleIndex && r.pattern.toLowerCase() === lowerUpdate,
        );
        if (duplicate) {
          throw new Error(`Duplicate whitelist pattern: ${update}`);
        }
        // Update pattern string
        whitelist[ruleIndex].pattern = update;
      }
      await saveSettings({ whitelist });

      notifyWhitelistUpdated();
    }
  }
}

/**
 * Get all current whitelist rules
 */
export async function getWhitelistRules(): Promise<WhitelistRule[]> {
  const settings = await getSettings();
  return settings.whitelist || [];
}
