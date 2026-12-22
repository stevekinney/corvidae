/**
 * Applies a validated theme preview message to the PREVIEW document, and only to it.
 *
 * The applier is handed the frame's own `Document`; it has no reference to the parent,
 * so a theme value can never style builder chrome. Variables go onto the document root
 * and onto the portal container (Cinder's `Portal` appends to `document.body` by
 * default, and an element can opt in with `data-theme-preview-portal`). Every apply
 * REPLACES the whole variable map: anything this applier set before, and any other
 * inline `--cinder-*` property absent from the new map, is removed, so a reset or a frame
 * reload cannot leave a stale custom property behind. Unchanged values are left in place.
 *
 * The context (color mode and motion) is expressed as attributes the shipped Cinder
 * CSS already reads. The token VALUES a motion mode implies belong to the shared token
 * runtime; this applier only sets the attributes and the explicit overrides it was sent.
 */

import type { ThemePreviewContext, ThemePreviewProperty } from './theme-preview-message.ts';

const PORTAL_MARKER_ATTRIBUTE = 'data-theme-preview-portal';
const MOTION_CONTEXT_ATTRIBUTE = 'data-cinder-motion';

const PUBLIC_PREFIX = '--cinder-';
const STILL_ID = 'theme-preview-still';

export class ThemePreviewApplier {
  readonly #document: Document;
  #applied = new Set<string>();
  #colorMode: string | null = null;

  constructor(document: Document) {
    this.#document = document;
  }

  /** The elements that receive the variable map: the document root and each portal container. */
  targets(): HTMLElement[] {
    const root = this.#document.documentElement;
    const found = new Set<HTMLElement>([root]);
    if (this.#document.body !== null) found.add(this.#document.body);
    for (const portal of this.#document.querySelectorAll<HTMLElement>(
      `[${PORTAL_MARKER_ATTRIBUTE}]`,
    )) {
      found.add(portal);
    }
    return [...found];
  }

  /** The names applied by the latest `apply`, in application order. */
  appliedNames(): readonly string[] {
    return [...this.#applied];
  }

  /** Replace the whole variable map and switch to `context`. */
  apply(context: ThemePreviewContext, properties: readonly ThemePreviewProperty[]): void {
    // A switch between light and dark lands at once, as it does in a product. Left to their
    // transitions, controls faded between the modes for a few frames while the surfaces had
    // already switched, and the page showed colors neither mode has (UX audit C10).
    const still = this.#colorMode !== context.colorMode ? this.#holdTransitions() : null;
    this.#applyContext(context);
    const next = new Map(properties.map(({ name, value }) => [name, value]));
    for (const target of this.targets()) {
      this.#removeAbsent(target, next);
      for (const { name, value } of properties) {
        if (
          target.style.getPropertyValue(name) !== value ||
          target.style.getPropertyPriority(name)
        ) {
          target.style.setProperty(name, value);
        }
      }
    }
    this.#applied = new Set(properties.map((property) => property.name));
    this.#colorMode = context.colorMode;
    if (still !== null) this.#release(still);
  }

  #holdTransitions(): HTMLStyleElement | null {
    const head = this.#document.head;
    if (head === null) return null;
    const style = this.#document.createElement('style');
    style.id = STILL_ID;
    style.textContent = '*, *::before, *::after { transition: none !important; }';
    head.append(style);
    return style;
  }

  /** Settle the new values without transitions, then give the page its transitions back. */
  #release(style: HTMLStyleElement): void {
    const view = this.#document.defaultView;
    if (view === null) {
      style.remove();
      return;
    }
    void view.getComputedStyle(this.#document.documentElement).colorScheme;
    view.requestAnimationFrame(() => view.requestAnimationFrame(() => style.remove()));
  }

  /** Remove every applied variable, keeping `context`. */
  reset(context: ThemePreviewContext): void {
    this.apply(context, []);
  }

  #removeAbsent(target: HTMLElement, next: ReadonlyMap<string, string>): void {
    const stale = new Set(this.#applied);
    for (let index = 0; index < target.style.length; index += 1) {
      const name = target.style.item(index);
      if (name.startsWith(PUBLIC_PREFIX)) stale.add(name);
    }
    for (const name of stale) {
      if (!next.has(name)) target.style.removeProperty(name);
    }
  }

  #applyContext(context: ThemePreviewContext): void {
    const root = this.#document.documentElement;
    if (root.style.colorScheme !== context.colorMode) root.style.colorScheme = context.colorMode;
    if (root.dataset['theme'] !== context.colorMode) root.dataset['theme'] = context.colorMode;
    if (root.dataset['cinderTheme'] !== context.colorMode)
      root.dataset['cinderTheme'] = context.colorMode;
    // `default` pins full motion even under an operating-system reduced-motion preference, so a
    // context means the same thing on every machine; both reduced contexts opt in explicitly.
    const reducedMotion = context.motion === 'default' ? 'off' : 'on';
    if (root.dataset['reducedMotion'] !== reducedMotion)
      root.dataset['reducedMotion'] = reducedMotion;
    if (root.getAttribute(MOTION_CONTEXT_ATTRIBUTE) !== context.motion) {
      root.setAttribute(MOTION_CONTEXT_ATTRIBUTE, context.motion);
    }
  }
}
