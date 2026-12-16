/**
 * The nearest ancestor that scrolls on the block axis, or the document's scrolling element when
 * none does.
 */
function findScroller(bar: HTMLElement): HTMLElement | undefined {
  for (let ancestor = bar.parentElement; ancestor; ancestor = ancestor.parentElement) {
    const overflow = getComputedStyle(ancestor).overflowY;
    if (overflow === 'auto' || overflow === 'scroll' || overflow === 'overlay') return ancestor;
  }
  return document.scrollingElement instanceof HTMLElement ? document.scrollingElement : undefined;
}

/**
 * Keeps a sticky bar from covering the field that has focus. A bar stuck to the bottom of its
 * scroller sits on top of whatever scrolls under it, so a field focused with the keyboard (or
 * scrolled into view by the browser) lands beneath the bar. Setting `scroll-padding-block-end` on
 * the scroller to the bar's height makes the browser stop short of the bar instead. The previous
 * value is restored when the returned function runs.
 */
export function reserveScrollRoom(bar: HTMLElement): () => void {
  const scroller = findScroller(bar);
  if (!scroller) return () => {};
  const previous = scroller.style.getPropertyValue('scroll-padding-block-end');
  const previousPriority = scroller.style.getPropertyPriority('scroll-padding-block-end');
  const reserve = (): void => {
    const height = Math.ceil(bar.getBoundingClientRect().height);
    scroller.style.setProperty('scroll-padding-block-end', `${height}px`);
  };
  reserve();
  const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(reserve) : undefined;
  observer?.observe(bar);
  return () => {
    observer?.disconnect();
    if (previous)
      scroller.style.setProperty('scroll-padding-block-end', previous, previousPriority);
    else scroller.style.removeProperty('scroll-padding-block-end');
  };
}
