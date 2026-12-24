/**
 * The CSS custom property that carries how much of the layout viewport the on-screen keyboard
 * covers, in pixels. It is set on the document element while something that has to ride above the
 * keyboard (a docked action bar, a bottom sheet, the toast region) is mounted, and removed after.
 */
export const KEYBOARD_INSET_PROPERTY = '--_cinder-keyboard-inset';

let trackers = 0;
let stopListening: (() => void) | null = null;

/** The height of the layout viewport the visual viewport no longer covers, never negative. */
export function readKeyboardInset(): number {
  const visualViewport = window.visualViewport;
  // A pinch zoom shrinks the visual viewport too, and that is not a keyboard.
  if (!visualViewport || visualViewport.scale !== 1) return 0;
  return Math.max(
    0,
    Math.round(window.innerHeight - visualViewport.height - visualViewport.offsetTop),
  );
}

function startListening(): () => void {
  const root = document.documentElement;
  const visualViewport = window.visualViewport;
  const publish = () => root.style.setProperty(KEYBOARD_INSET_PROPERTY, `${readKeyboardInset()}px`);
  publish();
  visualViewport?.addEventListener('resize', publish);
  visualViewport?.addEventListener('scroll', publish);
  return () => {
    visualViewport?.removeEventListener('resize', publish);
    visualViewport?.removeEventListener('scroll', publish);
    root.style.removeProperty(KEYBOARD_INSET_PROPERTY);
  };
}

/**
 * Covers the page below the sheet `surface` while the on-screen keyboard is up, and returns the
 * function that stops it. Safari on a phone shows the page between the viewport's bottom edge and
 * the keyboard, and nothing fixed paints there, a dialog and its backdrop included: rows of the page
 * read as part of the sheet. Only an element that scrolls with the page reaches that strip, so the
 * cover is one, in the sheet's own color.
 */
export function coverBelowKeyboard(surface: HTMLElement): () => void {
  if (typeof document === 'undefined' || typeof window === 'undefined') return () => {};
  const { visualViewport } = window;
  if (!visualViewport) return () => {};
  const cover = document.createElement('div');
  cover.setAttribute('aria-hidden', 'true');
  cover.setAttribute('data-cinder-keyboard-cover', '');
  const place = () => {
    // A pinch zoom shrinks the visual viewport too, and that is not a keyboard.
    if (visualViewport.scale !== 1 || visualViewport.height >= window.innerHeight) {
      cover.remove();
      return;
    }
    cover.style.cssText =
      'position: absolute; inset-inline: 0; block-size: 50lvh; pointer-events: none;';
    cover.style.zIndex = '2147483647';
    cover.style.top = `${visualViewport.pageTop + visualViewport.height}px`;
    cover.style.backgroundColor = getComputedStyle(surface).backgroundColor;
    if (!cover.isConnected) document.documentElement.append(cover);
  };
  place();
  visualViewport.addEventListener('resize', place);
  visualViewport.addEventListener('scroll', place);
  window.addEventListener('scroll', place, { passive: true });
  return () => {
    visualViewport.removeEventListener('resize', place);
    visualViewport.removeEventListener('scroll', place);
    window.removeEventListener('scroll', place);
    cover.remove();
  };
}

/**
 * Starts publishing `--_cinder-keyboard-inset` and returns the function that stops it. Callers share
 * one listener: the property is removed once the last caller has stopped. On the server, and where
 * `visualViewport` is missing, the property is `0px` and nothing is listened to.
 */
export function trackKeyboardInset(): () => void {
  if (typeof document === 'undefined' || typeof window === 'undefined') return () => {};
  trackers += 1;
  if (trackers === 1) stopListening = startListening();
  let stopped = false;
  return () => {
    if (stopped) return;
    stopped = true;
    trackers -= 1;
    if (trackers === 0) {
      stopListening?.();
      stopListening = null;
    }
  };
}
