/**
 * Keeps a native `<details>` and a component's open state in step (COR-3463).
 *
 * A server-rendered page can be opened and closed before any script arrives, so hydration must not
 * write the served state back over what a person did. The template therefore writes `open` only on
 * the server, with a marker holding the served value; in the browser the attachment below owns the
 * `open` property. When the marker and the element disagree, a person toggled it, and the component
 * takes their value.
 */

import { BROWSER } from 'esm-env';
import { untrack } from 'svelte';

const SERVED_OPEN = 'data-cinder-server-open';
const TOGGLED_EARLY = 'data-cinder-toggled-early';

/**
 * The disclosures under `root` that a person opened or closed before the script started, in document
 * order, for a host that would otherwise move what they are reading. Call it once hydration has
 * begun: it finds them whether or not their attachments have run, and clears the marks it reads.
 */
export function takeEarlyToggles(root: Element): HTMLDetailsElement[] {
  const found = [
    ...root.querySelectorAll<HTMLDetailsElement>(`details[${SERVED_OPEN}], [${TOGGLED_EARLY}]`),
  ].filter(
    (element) =>
      element.hasAttribute(TOGGLED_EARLY) ||
      element.getAttribute(SERVED_OPEN) !== String(element.open),
  );
  for (const element of found) element.removeAttribute(TOGGLED_EARLY);
  return found;
}

/** The attributes only server HTML carries. Spread them onto the `<details>`. */
export function servedDisclosureAttributes(open: boolean): Record<string, unknown> {
  return BROWSER ? {} : { open, [SERVED_OPEN]: String(open) };
}

/**
 * The `data-cinder-expanded` value. Server HTML never carries it: nothing would keep it current on a
 * page that does not hydrate, so CSS reads the element's own `open` there.
 */
export function hydratedExpandedAttribute(open: boolean): '' | undefined {
  return BROWSER && open ? '' : undefined;
}

/**
 * The `hidden` value of content that stands outside the `<details>` that opens it. Server HTML never
 * carries it, so the stylesheet alone hides it there; hydrated, focus lists read the attribute.
 */
export function hydratedHiddenAttribute(open: boolean): true | undefined {
  return BROWSER && !open ? true : undefined;
}

/**
 * Whether to draw what a summary says only while its disclosure is folded. The server draws it even
 * open, for the stylesheet to hide, so that closing the disclosure with no script shows it.
 */
export function drawsWhenFolded(open: boolean): boolean {
  return !BROWSER || !open;
}

/**
 * For content a closed disclosure leaves unmounted in the browser. The server draws all of it, so a
 * page with no script has something to open, and hydration keeps what the server drew. Call it while
 * the component initializes, with the element ids of that content: the server HTML is still in the
 * document then, and no client-only render has put its own ids there yet.
 */
export function mountedDisclosureContent(
  ids: readonly string[],
): (id: string, open: boolean) => boolean {
  const served = new Set(BROWSER ? ids.filter((id) => document.getElementById(id) !== null) : []);
  return (id, open) => !BROWSER || open || served.has(id);
}

export type NativeDisclosureOptions = {
  /** Whether the component's state says the disclosure is open. */
  open: () => boolean;
  /** Called when the browser opened or closed the element without the component asking. */
  onBrowserToggle: (open: boolean) => void;
  /** A disabled disclosure takes no toggle from the browser. */
  disabled?: () => boolean;
  /** Holds the element open while the component is still drawing an exit animation. */
  holdOpen?: () => boolean;
};

/** An attachment for the `<details>` element. */
export function nativeDisclosure(options: NativeDisclosureOptions) {
  return (element: HTMLDetailsElement): (() => void) => {
    /** The element's state as this attachment last saw or wrote it. */
    let known = element.open;

    function takeFromBrowser(next: boolean): void {
      if (next === options.open()) return;
      if (options.disabled?.() === true) {
        known = options.open();
        element.open = known;
        return;
      }
      options.onBrowserToggle(next);
    }

    const served = element.getAttribute(SERVED_OPEN);
    element.removeAttribute(SERVED_OPEN);
    if (served !== null && served !== String(known)) {
      element.setAttribute(TOGGLED_EARLY, '');
      untrack(() => takeFromBrowser(known));
    }

    const onToggle = (): void => {
      if (element.open === known) return;
      known = element.open;
      takeFromBrowser(known);
    };
    element.addEventListener('toggle', onToggle);

    $effect(() => {
      // Recorded before the write, so the toggle the write causes is recognised as our own.
      known = options.open() || options.holdOpen?.() === true;
      element.open = known;
    });

    return () => element.removeEventListener('toggle', onToggle);
  };
}
