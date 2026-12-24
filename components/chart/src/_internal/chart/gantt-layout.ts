/**
 * The parts of a Gantt chart's layout that depend on its measured width: which tick labels fit,
 * and which narrow bars have room for their status icon beside them.
 */

/** Room, in pixels, kept between two tick labels. */
const LABEL_GAP = 4;
/** A bar narrower than this hides the icon inside it; the stylesheet's container query agrees. */
const ICON_HOLDS = 20;
/** The icon and the gap between it and its bar. */
const ICON_ROOM = 16;
/** The narrowest a bar is drawn. */
const MINIMUM_BAR = 2;

type Span = { left: number; right: number };

const collide = (one: Span, other: Span): boolean =>
  one.left < other.right + LABEL_GAP && other.left < one.right + LABEL_GAP;

/**
 * The indices of the labels to show: every one if none collide, else every second, third and so
 * on, always with both ends.
 */
export function ticksThatFit(spans: readonly Span[]): Set<number> {
  const last = spans.length - 1;
  for (let stride = 1; stride < last; stride++) {
    const kept = [0];
    for (let index = stride; index < last; index += stride) kept.push(index);
    if (kept.length > 1 && collide(spans[kept.at(-1)!]!, spans[last]!)) kept.pop();
    kept.push(last);
    const fits = kept.every(
      (index, at) => at === 0 || !collide(spans[kept[at - 1]!]!, spans[index]!),
    );
    if (fits) return new Set(kept);
  }
  return new Set([0, last]);
}

type LaneBar = { targetId: string; start: number; size: number; lane: number };

/** Where each narrow bar's icon goes: free room after it in its lane, else before it. */
export function iconsBeside(
  rows: readonly { bars: readonly LaneBar[] }[],
  trackWidth: number,
): Map<string, 'before' | 'after'> {
  const icons = new Map<string, 'before' | 'after'>();
  for (const { bars } of rows) {
    const boxes = bars.map((bar) => {
      const width = Math.max((bar.size / 100) * trackWidth, MINIMUM_BAR);
      const left = Math.min((bar.start / 100) * trackWidth, trackWidth - MINIMUM_BAR);
      return { ...bar, left, right: left + width, width };
    });
    // What is taken in each lane: the bars, then each icon as it is placed.
    const taken = boxes.map(({ lane, left, right }) => ({ lane, left, right }));
    for (const box of boxes) {
      if (box.width >= ICON_HOLDS) continue;
      const places = [
        ['after', { left: box.right, right: box.right + ICON_ROOM }],
        ['before', { left: box.left - ICON_ROOM, right: box.left }],
      ] as const;
      const free = places.find(
        ([, place]) =>
          place.left >= 0 &&
          place.right <= trackWidth &&
          !taken.some(
            (other) =>
              other.lane === box.lane && place.left < other.right && other.left < place.right,
          ),
      );
      if (!free) continue;
      icons.set(box.targetId, free[0]);
      taken.push({ lane: box.lane, ...free[1] });
    }
  }
  return icons;
}
