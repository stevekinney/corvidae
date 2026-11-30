import { observePortalSourceAncestry } from './portal.utilities-ancestry-observer.svelte.ts';
import { getShadowHost } from './portal.utilities-events.svelte.ts';
import { observeComputedDirection } from './portal.utilities-observers.svelte.ts';

export function observeInheritedPortalAttributes(
  source: HTMLElement | null | undefined,
  inheritAttributes: boolean,
  syncAttributes: () => void,
  computedDirection = true,
): (() => void) | null {
  if (!inheritAttributes || !source) return null;
  const observer =
    typeof MutationObserver === 'undefined' ? null : new MutationObserver(syncAttributes);
  const observedElements: HTMLElement[] = [];
  const observe = (element: HTMLElement) => {
    if (!observer || observedElements.includes(element)) return;
    observedElements.push(element);
    observer.observe(element, {
      attributes: true,
      attributeFilter: ['class', 'style', 'dir', 'lang', 'data-theme', 'data-cinder-theme'],
    });
  };
  const rebindObservedElements = (): boolean => {
    const nextElements: HTMLElement[] = [];
    let ancestor: HTMLElement | null = source;
    while (ancestor) {
      nextElements.push(ancestor);
      ancestor = ancestor.parentElement ?? getShadowHost(ancestor);
    }
    if (!nextElements.includes(document.documentElement))
      nextElements.push(document.documentElement);
    if (
      observedElements.length === nextElements.length &&
      observedElements.every((element, index) => element === nextElements[index])
    )
      return false;
    observer?.disconnect();
    observedElements.length = 0;
    for (const element of nextElements) observe(element);
    return true;
  };
  rebindObservedElements();
  // The resize and computed-direction observers only catch a computed `direction` change, and each
  // reads computed style, so an attribute-only inheritance skips them.
  const resizeObserver =
    !computedDirection || typeof ResizeObserver === 'undefined'
      ? null
      : new ResizeObserver(syncAttributes);
  resizeObserver?.observe(source);
  // Without the computed-direction observer, which also rebinds on a move, a style-free ancestry
  // watch keeps the inherited `lang` and theme following the source to its new ancestors.
  const stopObservingComputedDirection = computedDirection
    ? observeComputedDirection(source, syncAttributes, rebindObservedElements)
    : observePortalSourceAncestry(source, () => {
        if (rebindObservedElements()) syncAttributes();
      });
  return () => {
    observer?.disconnect();
    resizeObserver?.disconnect();
    stopObservingComputedDirection();
  };
}
