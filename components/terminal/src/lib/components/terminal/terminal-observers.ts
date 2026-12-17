/**
 * Subscriptions to the browser signals that change how the terminal should fit and look. Each
 * `watch*` function subscribes only when the runtime offers the signal, and returns a function
 * that removes every listener and observer it created. None of them runs at import time.
 */

export type Unwatch = () => void;

/** Whether `query` matches now, and a way to stop watching it. */
export type MediaQueryWatch = { matches(): boolean; dispose: Unwatch };

export function watchMediaQuery(query: string, onChange: () => void): MediaQueryWatch {
  const list = typeof matchMedia === 'function' ? matchMedia(query) : undefined;
  list?.addEventListener('change', onChange);
  return {
    matches: () => list?.matches ?? false,
    dispose: () => list?.removeEventListener('change', onChange),
  };
}

/**
 * Calls `onChange` whenever the device-pixel ratio changes, which is how browser zoom and moving
 * a window between displays surface. A resolution query only matches one ratio, so each change
 * re-arms the query for the new ratio.
 */
export function watchDevicePixelRatio(onChange: () => void): Unwatch {
  let disposed = false;
  let current: MediaQueryWatch | undefined;
  const arm = (): void => {
    current?.dispose();
    current = watchMediaQuery(`(resolution: ${globalThis.devicePixelRatio ?? 1}dppx)`, () => {
      if (disposed) return;
      arm();
      onChange();
    });
  };
  arm();
  return () => {
    disposed = true;
    current?.dispose();
  };
}

/** Calls `onChange` when `element`'s content box changes size. */
export function watchElementSize(element: Element, onChange: () => void): Unwatch {
  if (typeof ResizeObserver !== 'function') return () => {};
  const observer = new ResizeObserver(() => onChange());
  observer.observe(element);
  return () => observer.disconnect();
}

/** The set of font faces and where each one is in loading, as one comparable string. */
function fontSignature(fonts: FontFaceSet): string {
  return Array.from(
    fonts,
    (face) => `${face.family}:${face.style}:${face.weight}:${face.status}`,
  ).join('|');
}

/** Calls `onChange` when web fonts finish loading, which changes the measured cell size. */
export function watchFontLoading(onChange: () => void): Unwatch {
  const fonts = typeof document === 'undefined' ? undefined : document.fonts;
  if (fonts === undefined) return () => {};
  let disposed = false;
  // `undefined` until the first notification, which is unconditional: the engine may have
  // measured before a face that was already loading finished.
  let notified: string | undefined;
  const notify = (): void => {
    if (disposed) return;
    const signature = fontSignature(fonts);
    // Measuring again can itself make the browser start and finish loading, so a signal that
    // finds the same faces in the same states as the last one has nothing new to measure.
    if (signature === notified) return;
    notified = signature;
    onChange();
  };
  // WebKit does not always raise `loadingdone` for a face the page's own text pulled in, so each
  // time loading starts the settled promise is awaited as well.
  const notifyWhenSettled = (): void => {
    void fonts.ready.then(notify);
  };
  fonts.addEventListener('loadingdone', notify);
  fonts.addEventListener('loading', notifyWhenSettled);
  void fonts.ready.then(notify);
  return () => {
    disposed = true;
    fonts.removeEventListener('loadingdone', notify);
    fonts.removeEventListener('loading', notifyWhenSettled);
  };
}

/** Calls `onChange` when the window resizes, which includes page zoom changing the viewport. */
export function watchWindowResize(onChange: () => void): Unwatch {
  if (typeof window === 'undefined') return () => {};
  window.addEventListener('resize', onChange);
  return () => window.removeEventListener('resize', onChange);
}

/**
 * Calls `onChange` when a `data-theme` attribute changes anywhere in the document, or when the
 * root or body changes its `class` or `style`, which is how a page sets `color-scheme` without a
 * `data-theme`. Missing that second case left the engine painting the previous theme's colors, a
 * blank screen in light.
 */
export function watchThemeAttribute(onChange: () => void): Unwatch {
  if (typeof MutationObserver !== 'function' || typeof document === 'undefined') return () => {};
  const themeObserver = new MutationObserver(() => onChange());
  themeObserver.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['data-theme'],
    subtree: true,
  });
  // A second observer: observing one target twice with one observer replaces the first options.
  const schemeObserver = new MutationObserver(() => onChange());
  const schemeAttributes = ['class', 'style'];
  schemeObserver.observe(document.documentElement, {
    attributes: true,
    attributeFilter: schemeAttributes,
  });
  if (document.body) {
    schemeObserver.observe(document.body, { attributes: true, attributeFilter: schemeAttributes });
  }
  return () => {
    themeObserver.disconnect();
    schemeObserver.disconnect();
  };
}
