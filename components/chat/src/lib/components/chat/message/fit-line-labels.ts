/**
 * The line under a reply (its time, Copy, Reply details, Quote, Retry and Branch) keeps its words
 * while it fits on one row, and draws glyphs alone, as few as it takes, when it would wrap
 * (COR-3316). Whether it fits depends on the width of the column, on the words of the time (a
 * dated one is 40px wider) and on which controls the reply has, so it is read from the layout, not
 * from a width: the line is laid out with every word, then without Reply details' words, then
 * without Branch's, and the first layout that stays on one row is kept. Every read starts from the
 * full line, so the same line in the same column always draws the same way.
 *
 * `data-compact` on the line says which: absent, `details`, or `all`. The stylesheet hides the
 * words (their controls keep an accessible name and a tooltip).
 */
import type { Attachment } from 'svelte/attachments';

/** What a line draws, from the most words to the fewest. */
const LEVELS = [undefined, 'details', 'all'] as const;

/** Controls on the line that sit on its row, and the time beside them. */
const ITEMS = 'time, button, a';

/** How far apart two controls' centres may be and still share a row (a time sits a few pixels off). */
const SAME_ROW = 12;

/** Whether the visible items of `line` are on more than one row. */
function wraps(line: HTMLElement): boolean {
  const centres: number[] = [];
  for (const item of line.querySelectorAll(ITEMS)) {
    const box = item.getBoundingClientRect();
    if (box.height > 0) centres.push(box.top + box.height / 2);
  }
  return centres.length > 1 && Math.max(...centres) - Math.min(...centres) > SAME_ROW;
}

/** Lays `line` out with the most words that keep it on one row. */
function fitLineLabels(line: HTMLElement): void {
  let chosen: (typeof LEVELS)[number] = LEVELS.at(-1);
  for (const level of LEVELS) {
    if (level === undefined) delete line.dataset['compact'];
    else line.dataset['compact'] = level;
    if (!wraps(line)) {
      chosen = level;
      break;
    }
  }
  if (chosen === undefined) delete line.dataset['compact'];
  else line.dataset['compact'] = chosen;
}

/** Keeps `line` fitted as its column and its contents change. */
export const keepLineFitted: Attachment<HTMLElement> = (line) => {
  const fit = (): void => fitLineLabels(line);
  fit();
  if (typeof ResizeObserver === 'undefined') return undefined;
  const resizes = new ResizeObserver(fit);
  resizes.observe(line);
  const changes = typeof MutationObserver === 'undefined' ? null : new MutationObserver(fit);
  changes?.observe(line, { childList: true, characterData: true, subtree: true });
  return () => {
    resizes.disconnect();
    changes?.disconnect();
  };
};

/**
 * Tells `onChange` whether the control this is attached to is drawn as a glyph alone: its words
 * (`details`: Reply details', `all`: Branch's too) were given up by the line that holds it. Its
 * tooltip repeats the words, so it is offered only then.
 */
export function watchGlyph(
  level: 'details' | 'all',
  onChange: (glyph: boolean) => void,
): Attachment<HTMLElement> {
  return (control) => {
    const line = control.closest<HTMLElement>('.chat-message-line');
    if (line === null) return undefined;
    const read = (): void => {
      const compact = line.dataset['compact'];
      onChange(level === 'details' ? compact !== undefined : compact === 'all');
    };
    read();
    if (typeof MutationObserver === 'undefined') return undefined;
    const changes = new MutationObserver(read);
    changes.observe(line, { attributes: true, attributeFilter: ['data-compact'] });
    return () => changes.disconnect();
  };
}
