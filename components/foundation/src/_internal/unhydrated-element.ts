/**
 * Reading what a person entered into server HTML before hydration writes over it.
 *
 * Svelte sets `value` and `checked` from state as it hydrates, so a component that keeps a
 * person's entry reads the control while it initializes, before its template has run. The control
 * carries `data-cinder-unhydrated` in the server HTML and until the component has mounted, so an
 * instance that already mounted (or a client-only mount, whose control does not exist yet) is
 * never read.
 */

/** The attribute a control carries until its component has mounted. */
export const UNHYDRATED_ATTRIBUTE = 'data-cinder-unhydrated';

function isTag<Tag extends keyof HTMLElementTagNameMap>(
  element: HTMLElement,
  tag: Tag,
): element is HTMLElementTagNameMap[Tag] {
  return element.localName === tag;
}

/** The server-rendered `tag` element with `id` that nothing has hydrated yet, or `null`. */
export function unhydratedElement<Tag extends keyof HTMLElementTagNameMap>(
  id: string,
  tag: Tag,
): HTMLElementTagNameMap[Tag] | null {
  if (typeof document === 'undefined') return null;
  const element = document.getElementById(id);
  if (!element?.hasAttribute(UNHYDRATED_ATTRIBUTE) || !isTag(element, tag)) return null;
  return element;
}
