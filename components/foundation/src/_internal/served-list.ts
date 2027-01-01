/**
 * What `Select` and `Combobox` share to serve their list in the server's HTML (COR-3717): each
 * option holds a native radio (`.cinder-_option-radio`) in a `Popover`'s panel, and one more
 * (`.cinder-_option-none`) stands for a value no listed option has. The radios submit until mount.
 */

import { flushSync } from 'svelte';

import { unhydratedElement } from './unhydrated-element.ts';

const READY = 'data-cinder-position-ready';

/**
 * The value of the option a person chose before the script arrived, or `undefined` when nobody
 * chose one. `id` is the field's; it must be read before the template writes over the radios.
 */
export function readServedChoice(id: string): string | undefined {
  if (!unhydratedElement(id, 'button')) return undefined;
  const panel = document.getElementById(`${id}-panel`);
  const radios = panel?.querySelectorAll<HTMLInputElement>('.cinder-_option-radio') ?? [];
  return Array.from(radios).find(
    // A field inside this one's panel, in a footer say, has a panel of its own.
    (radio) => radio.checked && !radio.defaultChecked && radio.closest('[popover]') === panel,
  )?.value;
}

/** Whether the focus is on one of `content`'s radios, which are inert once mounted. */
export function servedRadioHasFocus(content: Element | null): boolean {
  const focused = content?.ownerDocument.activeElement;
  return (
    content?.contains(focused ?? null) === true &&
    focused?.matches('.cinder-_option-radio, .cinder-_option-none') === true
  );
}

/**
 * Takes a list that has just closed out of the way of the Tab that closed it. The panel comes right
 * after its trigger, and Firefox looks for the next stop in the layout it last worked out, so it
 * would still find the panel's Close button or scroller there and lose the focus with them.
 */
export function settleClosedList(content: Element | null): void {
  flushSync();
  content?.getBoundingClientRect();
}

/**
 * Whether a `Popover`'s panel can take the focus and be scrolled. A closed one in the server's HTML
 * is not drawn, one the script opens is hidden until it has been placed, and one a person opened
 * before the script is ready as it stands.
 */
function isReady(panel: Element): boolean {
  const ready = panel.getAttribute(READY);
  if (ready !== null) return ready === 'true';
  return !panel.hasAttribute('popover') || panel.hasAttribute('data-cinder-served');
}

/**
 * Calls `act` once the `Popover` panel around `content` is ready, at once when it is already, and
 * again as the panel is placed until `act` returns `true`. Returns the function that gives up.
 */
export function whenPanelReady(content: Element, act: () => boolean): () => void {
  const panel = content.closest('.cinder-popover');
  const attempt = (): boolean => (panel === null || isReady(panel)) && act();
  if (attempt() || panel === null) return () => {};
  const observer = new MutationObserver(() => {
    if (attempt()) observer.disconnect();
  });
  observer.observe(panel, { attributes: true, attributeFilter: [READY] });
  return () => observer.disconnect();
}

/**
 * Shows the chosen option of a served list that has just opened. The list is always in the page, so
 * it kept the scroll of the last time, and it could not scroll while it was closed. One a person
 * opened before the script stays where they scrolled it.
 */
export function revealChosenOption(scroller: Element, scrollToCursor: () => void): () => void {
  return whenPanelReady(scroller, () => {
    if (!scroller.closest('.cinder-popover[data-cinder-served]')) scroller.scrollTop = 0;
    scrollToCursor();
    return true;
  });
}
