/**
 * Keeps the labels drawn on a plot from covering each other. Each label comes with the place it
 * would take alone; in turn it takes that place, or the nearest free one above or below it.
 */

/** Where a label's text is anchored: `x` as `anchor` says, `y` on the baseline. */
export type LabelPlace = { x: number; y: number; anchor: 'start' | 'middle' | 'end' };

export type PlotLabel = LabelPlace & {
  key: string;
  text: string;
  /** Another place on the same baseline, tried before the label leaves it. */
  otherPlace?: LabelPlace;
};

type Box = { left: number; right: number; top: number; bottom: number };

/** The height one label takes, and how far a crowded one moves at a time. */
const LABEL_HEIGHT = 16;
/** From a label's baseline up to the top of its box. */
const LABEL_ASCENT = 12;
/** The surface halo around a label, on each side. */
const HALO = 2;

function boxOf(place: LabelPlace, width: number): Box {
  const shift = place.anchor === 'start' ? 0 : place.anchor === 'end' ? width : width / 2;
  const left = place.x - shift;
  const top = place.y - LABEL_ASCENT;
  return { left: left - HALO, right: left + width + HALO, top, bottom: top + LABEL_HEIGHT };
}

/** The y ticks sit before the plot, so no label's text starts left of it. */
function startingInPlot(place: LabelPlace, width: number): LabelPlace {
  const textLeft = boxOf(place, width).left + HALO;
  return textLeft < 0 ? { ...place, x: place.x - textLeft } : place;
}

function overlaps(first: Box, second: Box): boolean {
  return (
    first.left < second.right &&
    second.left < first.right &&
    first.top < second.bottom &&
    second.top < first.bottom
  );
}

export function separateLabels(options: {
  labels: readonly PlotLabel[];
  /** Labels already placed, which stay where they are. */
  fixed: readonly PlotLabel[];
  widthOf: (text: string) => number;
  /** The highest and lowest y a label's box may reach. */
  top: number;
  bottom: number;
}): Map<string, LabelPlace> {
  const { labels, fixed, widthOf, top, bottom } = options;
  const taken = fixed.map((label) => boxOf(label, widthOf(label.text)));
  const places = new Map<string, LabelPlace>();
  const steps = Math.ceil((bottom - top) / LABEL_HEIGHT);
  for (const label of labels) {
    const width = widthOf(label.text);
    const own = startingInPlot({ x: label.x, y: label.y, anchor: label.anchor }, width);
    const sides = label.otherPlace ? [own, startingInPlot(label.otherPlace, width)] : [own];
    const free = (place: LabelPlace): boolean => {
      const box = boxOf(place, width);
      return !taken.some((other) => overlaps(box, other));
    };
    let found: LabelPlace | undefined;
    for (let step = 0; step <= steps && !found; step++) {
      for (const offset of step === 0 ? [0] : [step * LABEL_HEIGHT, -step * LABEL_HEIGHT]) {
        found = sides
          .map((side) => ({ ...side, y: side.y + offset }))
          .find((place) => {
            const box = boxOf(place, width);
            const within = offset === 0 || (box.top >= top && box.bottom <= bottom);
            return within && free(place);
          });
        if (found) break;
      }
    }
    // More labels than the plot holds: keep going down rather than cover one.
    for (let step = 1; !found; step++) {
      const place = { ...own, y: own.y + step * LABEL_HEIGHT };
      if (free(place)) found = place;
    }
    places.set(label.key, found);
    taken.push(boxOf(found, width));
  }
  return places;
}
