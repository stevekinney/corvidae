/**
 * Keeps focus on the page's subject when a list's last row goes and an empty state takes its place
 * (COR-3457). Cinder's `DataList` keeps focus while it stays on screen; one that is replaced takes
 * focus with it, which only whoever does the replacing can see coming.
 */
import { tick } from 'svelte';

type KeepFocusOptions = {
  /** Whether the empty state is what is drawn. It reads everything that decides it. */
  readonly emptied: () => boolean;
  /** Whether an element is part of what the empty state replaces. */
  readonly holds: (focused: HTMLElement) => boolean;
  /** What takes focus, once the empty state is drawn. */
  readonly target: () => HTMLElement | null;
};

/** Focuses an element, which is focusable only until focus leaves it. */
function holdFocus(element: HTMLElement): void {
  if (!element.hasAttribute('tabindex')) {
    element.tabIndex = -1;
    element.addEventListener('blur', () => element.removeAttribute('tabindex'), { once: true });
  }
  element.focus({ preventScroll: true });
}

/** Focuses the element once the page is patched, if nothing has focus by then. */
export async function holdDroppedFocus(target: () => HTMLElement | null): Promise<void> {
  await tick();
  // Focus that has since gone elsewhere, or never left, is left alone.
  if (document.activeElement !== null && document.activeElement !== document.body) return;
  const element = target();
  if (element !== null) holdFocus(element);
}

/** Call during component initialisation, so it reads focus before the template is patched. */
export function keepFocusWhenEmptied({ emptied, holds, target }: KeepFocusOptions): void {
  $effect.pre(() => {
    if (!emptied()) return;
    const focused = document.activeElement;
    if (!(focused instanceof HTMLElement) || !holds(focused)) return;
    void holdDroppedFocus(() => (focused.isConnected ? null : target()));
  });
}
