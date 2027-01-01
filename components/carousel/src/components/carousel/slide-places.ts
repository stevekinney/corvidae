/**
 * Where the slides of a `Carousel` can rest. Everything that aims the row, compares it with a slide
 * or picks the nearest one reads it here, so they all agree with each other and with the browser's
 * own snapping: a slide the row cannot line up with, near either end, rests at that end.
 */

/** A slide as the row sees it. Distances run from the row's start toward later slides. */
export type SlidePlace = {
  /** Where the row's scroll position is when this slide is at rest, negative right to left. */
  place: number;
  /** How far the row still has to go to that place, from where it is painted now. */
  away: number;
  /** Where the slide starts, from the start of the view, with the row where it is now. */
  start: number;
  size: number;
};

export type SlideRow = {
  /** The width of the view, or 0 for a row that has not been laid out. */
  size: number;
  slides: SlidePlace[];
};

/** A `scroll-padding` as pixels: `auto` is none, and a percentage is of the view. */
function scrollPadding(value: string, size: number): number {
  const amount = Number.parseFloat(value);
  if (!Number.isFinite(amount)) return 0;
  return value.trim().endsWith('%') ? (amount / 100) * size : amount;
}

export function readSlideRow(viewport: HTMLElement, align: 'start' | 'center'): SlideRow {
  const style = window.getComputedStyle(viewport);
  const rightToLeft = style.direction === 'rtl';
  const outer = viewport.getBoundingClientRect();
  const border = viewport.clientLeft;
  const size = Math.max(0, outer.width - 2 * border);
  // A row that has not been laid out reaches nowhere yet, which is not the same as reaching zero.
  const reach =
    viewport.clientWidth > 0 ? Math.max(0, viewport.scrollWidth - viewport.clientWidth) : Infinity;
  const paddingStart = scrollPadding(style.scrollPaddingInlineStart, size);
  const paddingEnd = scrollPadding(style.scrollPaddingInlineEnd, size);
  // The point of the view that a slide lines up with, and the point of the slide that does.
  const line = align === 'center' ? (size + paddingStart - paddingEnd) / 2 : paddingStart;
  const point = (slide: number) => (align === 'center' ? slide / 2 : 0);

  const slides = Array.from(viewport.querySelectorAll<HTMLElement>(':scope > *'), (slide) => {
    const box = slide.getBoundingClientRect();
    const start = rightToLeft
      ? outer.left + outer.width - border - (box.left + box.width)
      : box.left - outer.left - border;
    // From the layout, which a scroll under way does not change.
    const offset = rightToLeft ? size - slide.offsetLeft - box.width : slide.offsetLeft;
    const wanted = offset + point(box.width) - line;
    const reached = reach === Infinity ? wanted : Math.min(reach, Math.max(0, wanted));
    return {
      place: rightToLeft ? -reached : reached,
      away: start + point(box.width) - line + (reached - wanted),
      start,
      size: box.width,
    };
  });
  return { size, slides };
}

/** Slides that rest within this of each other share one place. Scroll positions round to pixels. */
const SAME_PLACE = 1;

/** Whether the row is at the place of the slide at `index`. */
export function isAtSlide(row: SlideRow, index: number): boolean {
  const slide = row.slides[index];
  return slide !== undefined && Math.abs(slide.away) <= SAME_PLACE;
}

/**
 * The slide whose place is nearest. Of several that share it, `preferred` (the current one, or the
 * one the row is heading for) when it is among them, otherwise the first in the row.
 */
export function nearestSlide(row: SlideRow, preferred: number): number {
  const { slides } = row;
  const nearest = slides.reduce(
    (best, slide) => (Math.abs(slide.away) < Math.abs(best) ? slide.away : best),
    Infinity,
  );
  let found = 0;
  let first = Infinity;
  for (const [index, { away, start }] of slides.entries()) {
    if (Math.abs(away - nearest) > SAME_PLACE) continue;
    if (index === preferred) return index;
    if (start < first) {
      found = index;
      first = start;
    }
  }
  return found;
}

/**
 * The slides in view, by index: now, or with the row at rest on the slide at `at`. `seen` are those
 * with more than a pixel in view and `whole` those fully in view. `null` for a row that has not been
 * laid out.
 */
export function slidesInView(
  row: SlideRow,
  at?: number,
): { seen: number[]; whole: number[] } | null {
  if (row.size <= 0) return null;
  const moved = at === undefined ? 0 : (row.slides[at]?.away ?? 0);
  const seen: number[] = [];
  const whole: number[] = [];
  for (const [index, slide] of row.slides.entries()) {
    const start = slide.start - moved;
    const end = start + slide.size;
    if (Math.min(end, row.size) - Math.max(start, 0) <= 1) continue;
    seen.push(index);
    if (start >= -SAME_PLACE && end <= row.size + SAME_PLACE) whole.push(index);
  }
  return { seen, whole };
}
