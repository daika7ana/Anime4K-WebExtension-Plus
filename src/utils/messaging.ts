/**
 * Type-safe message passing helpers.
 *
 * Replaces stringly-typed chrome.runtime.sendMessage / chrome.tabs.sendMessage /
 * chrome.runtime.onMessage.addListener calls with a discriminated-union contract.
 */
import type { RuntimeMessage } from '../types';

// Record (not a Set) so a new RuntimeMessage variant is a compile error here.
const KNOWN_MESSAGE_TYPES: Record<RuntimeMessage['type'], true> = {
  SETTINGS_UPDATED: true,
  URL_UPDATED: true,
  OPEN_OPTIONS_PAGE: true,
  OPEN_ONBOARDING: true,
  WHITELIST_UPDATED: true,
  TOGGLE_ENHANCEMENT: true,
};
const KNOWN_MESSAGE_TYPE_SET: ReadonlySet<string> = new Set(Object.keys(KNOWN_MESSAGE_TYPES));

/** Type guard: narrows `unknown` to `RuntimeMessage`. */
function isRuntimeMessage(value: unknown): value is RuntimeMessage {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as { type: unknown }).type === 'string' &&
    KNOWN_MESSAGE_TYPE_SET.has((value as { type: RuntimeMessage['type'] }).type)
  );
}

/**
 * Send a message to the extension's runtime (background service worker + other extension contexts).
 * Wraps `chrome.runtime.sendMessage` with a typed payload.
 */
export function sendMessage(message: RuntimeMessage): Promise<unknown> {
  return chrome.runtime.sendMessage(message);
}

/**
 * Send a message to a specific tab's content script.
 * Wraps `chrome.tabs.sendMessage` with a typed payload.
 */
export function sendTabMessage(tabId: number, message: RuntimeMessage): Promise<unknown> {
  return chrome.tabs.sendMessage(tabId, message);
}

/**
 * Register a typed message listener. Only messages matching the `RuntimeMessage` union
 * are forwarded to `handler`; unknown message types are ignored (return false).
 *
 * @returns An unsubscribe function that removes the listener.
 */
export function onMessage(
  handler: (
    message: RuntimeMessage,
    sender: chrome.runtime.MessageSender,
    sendResponse: (response?: unknown) => void,
  ) => boolean | void | Promise<boolean | void>,
): () => void {
  const listener = (
    request: unknown,
    sender: chrome.runtime.MessageSender,
    sendResponse: (response?: unknown) => void,
  ): boolean | void => {
    if (isRuntimeMessage(request)) {
      const result = handler(request, sender, sendResponse);
      // Never return a Promise to chrome.runtime.onMessage (in Firefox MV3 it
      // claims the response channel for every message, even unhandled ones).
      if (result && typeof (result as Promise<unknown>).then === 'function') {
        (result as Promise<unknown>).catch((err) => {
          console.error('[Messaging] Async message handler failed:', err);
        });
        return false;
      }
      return result as boolean | void;
    }
    return false;
  };
  chrome.runtime.onMessage.addListener(listener);
  return () => chrome.runtime.onMessage.removeListener(listener);
}
