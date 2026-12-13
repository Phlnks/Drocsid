// Tracks the bounding rect of the element most recently interacted with via pointer
// so floating popovers (like the quick profile card) can anchor next to the clicked trigger.

export interface AnchorRectSnapshot {
  top: number;
  left: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
  timestamp: number;
}

let lastAnchorRect: AnchorRectSnapshot | null = null;
let initialized = false;

export function initClickAnchorTracker() {
  if (initialized || typeof window === 'undefined') return;
  initialized = true;

  const captureFromEvent = (e: Event) => {
    const target = e.target as HTMLElement | null;
    if (!target || typeof target.getBoundingClientRect !== 'function') return;
    const interactive = target.closest(
      'button, a, [role="button"], [data-profile-trigger], .cursor-pointer'
    ) as HTMLElement | null;
    const el = interactive || target;
    const rect = el.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) return;

    lastAnchorRect = {
      top: rect.top,
      left: rect.left,
      right: rect.right,
      bottom: rect.bottom,
      width: rect.width,
      height: rect.height,
      timestamp: Date.now(),
    };
  };

  window.addEventListener('pointerdown', captureFromEvent, { capture: true, passive: true });
}

export function getRecentClickAnchor(maxAgeMs = 1200): AnchorRectSnapshot | null {
  if (!lastAnchorRect) return null;
  if (Date.now() - lastAnchorRect.timestamp > maxAgeMs) return null;
  return lastAnchorRect;
}
