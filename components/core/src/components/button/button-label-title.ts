import type { Attachment } from 'svelte/attachments';

/**
 * Keeps a Button label's `title` in step with whether the label is cut. A label wider than its
 * box ends in an ellipsis, so the full words are put on the label as a `title` (a pointer reader
 * gets them on hover); a label that fits carries no `title`, so a short label never shows its own
 * words twice. The label is re-measured when its box resizes, when its words change and when web
 * fonts finish loading. Without layout (server rendering, a test DOM) nothing is ever measured as
 * cut, so no `title` is written.
 */
export const exposeTruncatedLabel: Attachment<HTMLElement> = (label) => {
  const update = (): void => {
    const cut = label.scrollWidth > label.clientWidth;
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
