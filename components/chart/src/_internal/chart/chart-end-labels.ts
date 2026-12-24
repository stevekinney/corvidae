import { isInsidePlot } from './chart-axis-range.ts';
import type { ChartGeometry, PlacedPoint } from './chart-model-utilities.ts';

/** The height of one end label's box, in pixels. */
export const END_LABEL_HEIGHT = 16;
/** From a line's last point to its label: room for the leader line. */
export const END_LABEL_OFFSET = 14;

export type EndLabelAnchor = {
  seriesId: string;
  label: string;
  fullLabel: string;
  color: string;
  /** Where the drawn line ends on the plot, in plot pixels. */
  x: number;
  y: number;
};

export type PlacedEndLabel = EndLabelAnchor & {
  labelX: number;
  /** The label's vertical centre. A leader line joins it to its point. */
  labelY: number;
};

/**
 * Where the drawn line last leaves the visible plot: its final point, or where its last visible
 * stretch crosses the plot's edge. `points` are the ones the path is built from, joined by straight
 * segments and broken at a missing value. Undefined when nothing of the line is inside the plot.
 */
export function findLineEnd(
  points: readonly PlacedPoint[],
  geometry: ChartGeometry,
): { x: number; y: number } | undefined {
  for (let index = points.length - 1; index >= 0; index--) {
    const to = points[index]!;
    if (to.y === null) continue;
    const before = points[index - 1];
    // A point with no neighbour before it is a stretch of no length.
    const from = before && before.y !== null ? before : to;
    if (isInsidePlot({ x: to.pixelX, y: to.pixelY }, geometry)) {
      return { x: to.pixelX, y: to.pixelY };
    }
    const exit = lastPlotCrossing(from, to, geometry);
    if (exit) return exit;
  }
  return undefined;
}

/** The furthest point along a segment, ending outside the plot, that is still on the plot. */
function lastPlotCrossing(
  from: PlacedPoint,
  to: PlacedPoint,
  { plotWidth, plotHeight }: ChartGeometry,
): { x: number; y: number } | undefined {
  const stepX = to.pixelX - from.pixelX;
  const stepY = to.pixelY - from.pixelY;
  // The share of the segment, from `enter` to `leave`, that lies between each pair of edges.
  let enter = 0;
  let leave = 1;
  for (const [start, step, size] of [
    [from.pixelX, stepX, plotWidth],
    [from.pixelY, stepY, plotHeight],
  ] as const) {
    if (step === 0) {
      if (start < 0 || start > size) return undefined;
      continue;
    }
    const low = -start / step;
    const high = (size - start) / step;
    enter = Math.max(enter, Math.min(low, high));
    leave = Math.min(leave, Math.max(low, high));
  }
  if (enter > leave) return undefined;
  return { x: from.pixelX + stepX * leave, y: from.pixelY + stepY * leave };
}

/**
 * Places each label beside its line's end and moves colliding labels apart vertically.
 * Labels keep their order, stay inside the plot where they fit, and share a column: a label whose
 * line ends early is spaced against the others too, which keeps the rule simple and never overlaps.
 */
export function layoutEndLabels(
  anchors: readonly EndLabelAnchor[],
  plotHeight: number,
): PlacedEndLabel[] {
  const ordered = anchors.map((anchor, index) => ({ anchor, index }));
  ordered.sort((a, b) => a.anchor.y - b.anchor.y || a.index - b.index);
  const centres = ordered.map((entry) => entry.anchor.y);
  for (let index = 1; index < centres.length; index++) {
    centres[index] = Math.max(centres[index]!, centres[index - 1]! + END_LABEL_HEIGHT);
  }
  // Push back up from the bottom edge, keeping the spacing.
  let ceiling = plotHeight;
  for (let index = centres.length - 1; index >= 0; index--) {
    centres[index] = Math.min(centres[index]!, ceiling);
    ceiling = centres[index]! - END_LABEL_HEIGHT;
  }
  // More labels than the plot holds: keep the spacing and let the last ones run past the bottom.
  if (centres.length > 0 && centres[0]! < 0) {
    const shift = -centres[0]!;
    for (let index = 0; index < centres.length; index++) centres[index]! += shift;
  }
  return ordered.map(({ anchor }, index) => ({
    ...anchor,
    labelX: anchor.x + END_LABEL_OFFSET,
    labelY: centres[index]!,
  }));
}
