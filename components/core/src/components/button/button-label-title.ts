import type { Attachment } from 'svelte/attachments';

/**
 * Keeps an element's `title` in step with whether its text is cut. Text wider than its box ends in
 * an ellipsis, and text taller than its box ends in a line clamp; either way the full words are put
 * on the element as a `title` (a pointer reader gets them on hover). Text that fits carries no
 * `title`, so a short value never shows its own words twice. The text is re-measured when its box
 * resizes, when its words change and when web fonts finish loading. Without layout (server
 * rendering, a test DOM) nothing is ever measured as cut, so no `title` is written.
 *
 * Button labels use it, and so do the rows (a list item's lines, a tree's labels) whose text a
 * narrow container cuts: a consumer never has to remember to pass a tooltip for a long value.
 */
export const exposeTruncatedLabel: Attachment<HTMLElement> = (label) => {
  const update = (): void => {
    const cut =
      label.scrollWidth > label.clientWidth + 1 || label.scrollHeight > label.clientHeight + 1;
    const words = label.textContent?.trim() ?? '';
    if (cut && words.length > 0) label.title = words;
    else label.removeAttribute('title');
  };
  update();
  const resizeObserver =
    typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(update);
  resizeObserver?.observe(label);
  const mutationObserver =
    typeof MutationObserver === 'undefined' ? undefined : new MutationObserver(update);
  mutationObserver?.observe(label, { childList: true, subtree: true, characterData: true });
  const fonts = typeof document === 'undefined' ? undefined : document.fonts;
  fonts?.addEventListener('loadingdone', update);
  return () => {
    resizeObserver?.disconnect();
    mutationObserver?.disconnect();
    fonts?.removeEventListener('loadingdone', update);
  };
};
