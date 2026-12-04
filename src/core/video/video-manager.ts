import { VideoEnhancer } from './video-enhancer';
import { ANIME4K_APPLIED_ATTR } from '@/constants';
import { getSettings } from '@utils/settings';
import { t } from '@utils/i18n';
import { waitForMediaEvent } from '@core/utils/media-events';
import { stashEnhancer, findAndUnstashEnhancer, clearAllStash } from './enhancer-stash';

/**
 * Enhancer instances keyed by their video element. Lives here since
 * video-manager is the only producer and consumer of the store.
 */
const enhancerMap = new Map<HTMLVideoElement, VideoEnhancer>();

/** Associate an enhancer instance with a video element. */
export function associateEnhancer(video: HTMLVideoElement, enhancer: VideoEnhancer): void {
  enhancerMap.set(video, enhancer);
}

/** Get the enhancer instance associated with a video element. */
export function getEnhancer(video: HTMLVideoElement): VideoEnhancer | undefined {
  return enhancerMap.get(video);
}

/** Check if a video element has an associated enhancer. */
export function hasEnhancer(video: HTMLVideoElement): boolean {
  return enhancerMap.has(video);
}

/** Dissociate a video element from its enhancer instance. */
export function dissociateEnhancer(video: HTMLVideoElement): void {
  enhancerMap.delete(video);
}

/** Get all managed video elements. */
export function getAllManagedVideos(): HTMLVideoElement[] {
  return Array.from(enhancerMap.keys());
}

/** Clear all enhancer associations (bulk cleanup for deinitialization). */
export function clearAll(): void {
  enhancerMap.clear();
}

// Use a Set to track processed documents or ShadowRoots so listeners can be removed
const processedDocs = new Set<Document | ShadowRoot>();
// Define the core media events to watch for optimal performance
const mediaEventsToWatch: ReadonlyArray<string> = ['loadedmetadata', 'play', 'playing'];

/**
 * Default settle delay used when the `autoEnableSettleMs` setting is absent.
 * Auto-enable waits this long so transient elements (previews, ads) can
 * disappear and a not-yet-laid-out player can acquire its size.
 */
export const DEFAULT_AUTO_ENABLE_SETTLE_MS = 300;

let domObserver: MutationObserver | null = null;

/** Enhancers that were enabled automatically (not by an explicit user toggle). */
const autoEnabledEnhancers = new WeakSet<VideoEnhancer>();

/**
 * Cleans up the enhancer resources for a video element
 * @param video The video element
 */
function cleanupVideoEnhancer(video: HTMLVideoElement): void {
  const enhancer = getEnhancer(video);
  if (enhancer) {
    if (!video.hasAttribute(ANIME4K_APPLIED_ATTR) || !stashEnhancer(enhancer)) {
      enhancer.destroy();
    }
    dissociateEnhancer(video);
    console.log('[Anime4KWebExt] Cleaned up or stashed enhancer for video:', video);
  }
}

const userCancelledAutoEnable = new WeakSet<HTMLVideoElement>();
let pendingAddedNodes = new Set<Element>();
let mutationDebounceTimer: number | null = null;

/**
 * Processes a single video element by adding an enhancer.
 * This is the final processing entry point for all video discovery paths (events, DOM changes).
 * @param videoEl The video element to process
 */
export function processVideoElement(videoEl: HTMLVideoElement, source: string): void {
  console.log(`[Anime4KWebExt] processVideoElement called from: ${source}`);
  // 1. State check (critical for preventing race conditions)
  if (hasEnhancer(videoEl)) {
    console.log(`[Anime4KWebExt] Enhancer already exists for this video. Skipping. Source: ${source}`);
    return;
  }

  // 2. Check if the video is in the DOM (prerequisite for UI attachment)
  if (!videoEl.parentElement) {
    console.log('[Anime4KWebExt] Video is not in the DOM, skipping enhancer creation for now.', videoEl);
    return;
  }

  // 3. Prefer restoring from stash
  const stashedEnhancer = findAndUnstashEnhancer(videoEl);
  if (stashedEnhancer) {
    console.log('[Anime4KWebExt] Re-attaching stashed enhancer.');
    associateEnhancer(videoEl, stashedEnhancer);
    stashedEnhancer.reattach(videoEl).catch(err => {
      console.error('[Anime4KWebExt] Failed to re-attach stashed enhancer:', err);
      dissociateEnhancer(videoEl);
      stashedEnhancer.destroy();
    });
    return;
  }

  // 4. Create a new Enhancer instance (synchronous)
  console.log('[Anime4KWebExt] Creating new enhancer for video:', videoEl);
  try {
    const enhancer = VideoEnhancer.create(videoEl);
    // Any explicit user toggle (button, hotkey, popup) makes this enhancer
    // user-controlled, so the page-level "disable all auto" switch must leave
    // it alone from then on.
    enhancer.onUserToggle = () => {
      autoEnabledEnhancers.delete(enhancer);
      userCancelledAutoEnable.add(videoEl);
    };
    // Register in the Map immediately to establish a "lock"
    associateEnhancer(videoEl, enhancer);
    console.log('[Anime4KWebExt] Associated new enhancer to video:', videoEl);

    // Auto-enable enhancement if the setting is on and the site is whitelisted
    maybeAutoEnable(videoEl, enhancer);
  } catch (error) {
    console.error('Failed to create enhancer for video:', videoEl, error);
  }
}

/**
 * Whether a video is a suitable target for auto-enable. Keeps auto-enable from
 * touching previews, ad frames, and hidden/zero-size videos.
 */
function isEligibleForAutoEnable(video: HTMLVideoElement): boolean {
  if (!video.isConnected || !video.parentElement) return false;
  const rect = video.getBoundingClientRect();
  if (!(rect.width > 0 && rect.height > 0)) return false;
  // Audio-only elements have no video track. Their dimensions only become
  // meaningful at HAVE_METADATA, so don't reject before then (the metadata
  // defer in maybeAutoEnable re-checks once metadata is available).
  if (video.readyState >= video.HAVE_METADATA && (video.videoWidth <= 0 || video.videoHeight <= 0)) return false;
  return true;
}

/**
 * Page-level switch: disables every currently-active auto-enabled renderer.
 * @returns The number of enhancers that were toggled off.
 */
export function disableAllAutoEnabled(): number {
  let count = 0;
  for (const video of getAllManagedVideos()) {
    const enhancer = getEnhancer(video);
    if (
      enhancer
      && autoEnabledEnhancers.has(enhancer)
      && video.hasAttribute(ANIME4K_APPLIED_ATTR)
    ) {
      void enhancer.toggleEnhancement();
      count++;
    }
  }
  return count;
}
/**
 * Fire-and-forget auto-enable: triggers enhancement automatically when
 * autoEnableOnWhitelist is true, whitelist mode is active, and the
 * video is not already enhanced.
 */
async function maybeAutoEnable(videoEl: HTMLVideoElement, enhancer: VideoEnhancer): Promise<void> {
  try {
    const settings = await getSettings();
    if (!settings.autoEnableOnWhitelist) return;
    if (!settings.whitelistEnabled) return;
    if (getEnhancer(videoEl) !== enhancer) return;
    // Only auto-enable if the video isn't already enhanced or cancelled by user
    if (videoEl.hasAttribute(ANIME4K_APPLIED_ATTR) || userCancelledAutoEnable.has(videoEl)) return;

    const settleMs = typeof settings.autoEnableSettleMs === 'number'
      ? settings.autoEnableSettleMs
      : DEFAULT_AUTO_ENABLE_SETTLE_MS;

    // Let transient elements (previews, ads) disappear and a not-yet-laid-out
    // main player acquire its size before committing to auto-enable. A configured
    // value of 0 skips the wait entirely.
    if (settleMs > 0) {
      await new Promise(resolve => setTimeout(resolve, settleMs));

      // Re-validate after the settle window: cancel silently if the enhancer was
      // destroyed/dissociated, cancelled by user, or the video got enhanced in the meantime.
      if (getEnhancer(videoEl) !== enhancer) return;
      if (videoEl.hasAttribute(ANIME4K_APPLIED_ATTR) || userCancelledAutoEnable.has(videoEl)) return;
    }

    // The eligibility gate applies on both paths (delay and no-delay).
    if (!isEligibleForAutoEnable(videoEl)) return;

    // A video can be discovered before it has metadata (dimensions). Wait a
    // bounded time for the track to appear, then re-validate everything that
    // could have changed while waiting. Silence on failure: auto-enable must
    // never pop an error modal.
    if (videoEl.readyState < videoEl.HAVE_METADATA) {
      try {
        await waitForMediaEvent(
          videoEl,
          'loadedmetadata',
          new Error(t('videoNotReady', "Video isn't ready. Start playback, then try again.")),
        );
      } catch {
        return; // never loaded, or errored: give up silently (no modal)
      }
      if (getEnhancer(videoEl) !== enhancer) return;
      if (videoEl.hasAttribute(ANIME4K_APPLIED_ATTR) || userCancelledAutoEnable.has(videoEl)) return; // user enabled/cancelled meanwhile
      if (!isEligibleForAutoEnable(videoEl)) return;          // collapsed/hidden during the wait
      const latest = await getSettings();
      if (!latest.autoEnableOnWhitelist || !latest.whitelistEnabled) return;
    }

    autoEnabledEnhancers.add(enhancer);
    await enhancer.toggleEnhancement(false, true);
  } catch (error) {
    console.warn('[Anime4KWebExt] Auto-enable failed:', error);
  }
}

/**
 * Unified callback handler for media events.
 * Uses event delegation pattern to capture events at the root node.
 * @param event The media event
 */
function handleMediaEvent(event: Event): void {
  const target = event.target;
  // Confirm the event source is a video element
  if (target instanceof HTMLVideoElement) {
    processVideoElement(target, `handleMediaEvent:${event.type}`);
  }
}

/**
 * Adds media event listeners to a specified document or ShadowRoot node.
 * This is the key to monitoring videos inside Shadow DOM.
 * @param doc Document or ShadowRoot
 */
/**
 * Drop tracked ShadowRoots whose host left the page. The strong Set entry pins
 * the whole detached subtree, so this must run as soon as a removal is seen,
 * not only when the next root appears.
 */
function pruneDetachedDocs(): void {
  for (const processedDoc of processedDocs) {
    if (processedDoc !== document && !(processedDoc as ShadowRoot).host?.isConnected) {
      for (const eventName of mediaEventsToWatch) {
        processedDoc.removeEventListener(eventName, handleMediaEvent, { capture: true });
      }
      processedDocs.delete(processedDoc);
    }
  }
}

function processDoc(doc: Document | ShadowRoot): void {
  if (processedDocs.has(doc)) {
    return; // Avoid duplicate processing
  }

  pruneDetachedDocs();

  console.log('[Anime4KWebExt] Processing document/shadowRoot for media events:', doc);
  for (const eventName of mediaEventsToWatch) {
    // Use capture mode to detect videos early
    doc.addEventListener(eventName, handleMediaEvent, { capture: true, passive: true });
  }
  processedDocs.add(doc);
}

/**
 * Initialize the page, set up event listeners and DOM observer
 */
function scanRootForVideosAndShadowRoots(root: Document | ShadowRoot | Element, source: string): void {
  root.querySelectorAll('video').forEach(video => processVideoElement(video, source));
  const elements = root.querySelectorAll('*');
  for (let i = 0; i < elements.length; i++) {
    const el = elements[i];
    if (el.shadowRoot) {
      processDoc(el.shadowRoot);
      scanRootForVideosAndShadowRoots(el.shadowRoot, `${source}:shadow`);
    }
  }
}

export function initializeOnPage(): void {
  if (domObserver) {
    console.warn('[Anime4KWebExt] initializeOnPage called while already initialized. Ignoring.');
    return;
  }
  // 1. Process the main document for media event delegation
  processDoc(document);
  
  // 2. Initial scan of existing videos (including pre-existing Shadow DOMs)
  scanRootForVideosAndShadowRoots(document, 'initial-scan');

  // 3. Set up the DOM observer. It handles pages both with and without an
  // existing video: additions are picked up on the same mutation trigger.
  domObserver = setupDOMObserver();
}

/**
 * Set up DOM observer to watch for newly added video elements and Shadow DOM creation
 */
function setupDOMObserver(): MutationObserver {
  const processBatchedMutations = () => {
    const nodes = pendingAddedNodes;
    pendingAddedNodes = new Set<Element>();
    mutationDebounceTimer = null;

    for (const element of nodes) {
      if (!element.isConnected) continue;
      const tagName = element.tagName;

      // Fast path: the node itself is a video
      if (tagName === 'VIDEO') {
        processVideoElement(element as HTMLVideoElement, 'mutation-observer:added-video-node');
        continue;
      }

      // Quickly skip common tags known to not contain videos
      if (tagName === 'SCRIPT' || tagName === 'STYLE' || tagName === 'LINK' ||
          tagName === 'META' || tagName === 'BR' || tagName === 'HR') continue;

      // Handle Shadow DOM on added element
      if (element.shadowRoot) {
        processDoc(element.shadowRoot);
        scanRootForVideosAndShadowRoots(element.shadowRoot, 'mutation-observer:shadow-dom-scan');
      }

      // Deep scan: find all nested videos and shadow roots
      scanRootForVideosAndShadowRoots(element, 'mutation-observer:subtree-scan');
    }
  };

  const handleMutations = (mutationsList: MutationRecord[]) => {
    let hasAddedElements = false;
    let hasRemovedElements = false;

    for (const mutation of mutationsList) {
      mutation.addedNodes.forEach(node => {
        if (node.nodeType !== Node.ELEMENT_NODE) return;
        pendingAddedNodes.add(node as Element);
        hasAddedElements = true;
      });

      if (!hasRemovedElements) {
        for (let i = 0; i < mutation.removedNodes.length; i++) {
          if (mutation.removedNodes[i].nodeType === Node.ELEMENT_NODE) {
            hasRemovedElements = true;
            break;
          }
        }
      }
    }

    // Immediately clean up managed videos (including inside Shadow DOM) whose
    // elements left the document, without scanning unrelated subtrees.
    if (hasRemovedElements) {
      for (const video of getAllManagedVideos()) {
        if (!video.isConnected) {
          cleanupVideoEnhancer(video);
        }
      }
      pruneDetachedDocs();
    }

    // Trailing-throttle added nodes so continuous DOM churn cannot starve discovery.
    if (hasAddedElements && mutationDebounceTimer === null) {
      mutationDebounceTimer = window.setTimeout(processBatchedMutations, 100);
    }
  };

  const observer = new MutationObserver(handleMutations);
  // Guard in case document.body doesn't exist yet.
  if (document.body) {
    observer.observe(document.body, { childList: true, subtree: true });
  }

  return observer;
}

/**
 * Handle settings update event
 * @param settings The new settings
 * @param sendResponse The response callback function
 */
export async function handleSettingsUpdate(
  modifiedModeId: string | undefined,
  sendResponse: (response?: { status: string; message: string }) => void
): Promise<void> {
  console.log('Received settings update, modifiedModeId:', modifiedModeId);

  const newSettings = await getSettings();
  const videos = getAllManagedVideos();

  // Update all video settings in parallel instead of waiting one by one
  let updatedCount = 0;
  const updatePromises: Promise<void>[] = [];

  for (const videoElement of videos) {
    const enhancer = getEnhancer(videoElement);
    if (enhancer && videoElement.getAttribute(ANIME4K_APPLIED_ATTR) === 'true') {
      if (modifiedModeId) {
        // Options page edit: only update videos using the modified mode (hot-swap)
        if (enhancer.getCurrentModeId() === modifiedModeId) {
          updatePromises.push(
            enhancer.updateSettings(newSettings).then(() => { updatedCount++; })
          );
        }
      } else {
        // Popup save: full reapply to ensure old filters are removed and new ones applied
        updatePromises.push(
          enhancer.reapply().then(() => { updatedCount++; })
        );
      }
    }
  }

  await Promise.allSettled(updatePromises);

  if (updatedCount > 0) {
    sendResponse({ status: 'SUCCESS', message: `Updated ${updatedCount} videos.` });
  } else {
    sendResponse({ status: 'NO_ACTION', message: 'No active instances needed an update.' });
  }
}

/**
 * De-initialize the page, thoroughly clean up all resources
 */
export function deinitializeOnPage(): void {
  if (mutationDebounceTimer !== null) {
    clearTimeout(mutationDebounceTimer);
    mutationDebounceTimer = null;
  }
  pendingAddedNodes.clear();

  // 1. Disconnect and clear the DOM observer
  if (domObserver) {
    domObserver.disconnect();
    domObserver = null;
    console.log('[Anime4KWebExt] DOM Observer disconnected.');
  }

  // 2. Remove all media event listeners
  processedDocs.forEach(doc => {
    for (const eventName of mediaEventsToWatch) {
      doc.removeEventListener(eventName, handleMediaEvent, { capture: true });
    }
  });
  processedDocs.clear();
  console.log('[Anime4KWebExt] All media event listeners removed.');

  // 3. Destroy all enhancer instances
  const videos = getAllManagedVideos();
  console.log(`[Anime4KWebExt] De-initializing and cleaning up ${videos.length} videos.`);
  videos.forEach(video => {
    const enhancer = getEnhancer(video);
    if (enhancer) {
      enhancer.destroy();
      dissociateEnhancer(video);
    }
  });

  // Bulk cleanup module-level singletons to prevent stale references
  clearAll();
  clearAllStash();
}
