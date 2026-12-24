/**
 * Reference lines and markers, shared by every chart with a plot. Nothing here knows about line
 * charts: a chart says how a value maps to a pixel on each drawn axis, and this module places the
 * lines, lists them for the data table and reports what it could not draw.
 */
import type { ChartMarker, ChartReferenceLine, ChartXValue } from '../../components/chart.types.ts';
import type { ChartGeometry, PlacedPoint } from './chart-model-utilities.ts';

export type ReferenceLinePosition =
  { pixel: number; label: string } | { problem: string; label: string };

export type AxisPlacement = (value: ChartXValue) => ReferenceLinePosition;

export type PlacedReferenceLine = {
  key: string;
  /** A line across the plot (`horizontal`) or down it (`vertical`). */
  direction: 'horizontal' | 'vertical';
  position: number;
  label: string;
  lineStyle: 'solid' | 'dashed';
  labelX: number;
  labelY: number;
  labelAnchor: 'start' | 'end';
};

export type ChartAnnotationRow = {
  id: string;
  header: string;
  /** The x or category cell, empty for a value line. */
  xLabel: string;
  /** The value cell, empty for a line on the x or category axis. */
  valueLabel: string;
};

/** Height of one annotation label, in pixels. */
const LABEL_HEIGHT = 16;
/** Two vertical lines closer than this have labels that would run into each other. */
const VERTICAL_LABEL_REACH = 120;

export function placeReferenceLines(options: {
  lines: readonly ChartReferenceLine[];
  geometry: ChartGeometry;
  /** Placement of a value on the drawn x axis, and whether that axis holds the values. */
  x: { place: AxisPlacement; holdsValues: boolean };
  y: { place: AxisPlacement; holdsValues: boolean };
}): { lines: PlacedReferenceLine[]; rows: ChartAnnotationRow[]; warnings: string[] } {
  const placed: PlacedReferenceLine[] = [];
  const rows: ChartAnnotationRow[] = [];
  const warnings: string[] = [];
  options.lines.forEach((line, index) => {
    const axis = line.axis === 'x' ? options.x : options.y;
    const position = axis.place(line.value);
    const key = JSON.stringify(['reference-line', index]);
    rows.push({
      id: key,
      header: `Reference line: ${line.label}`,
      xLabel: axis.holdsValues ? '' : position.label,
      valueLabel: axis.holdsValues ? position.label : '',
    });
    if ('problem' in position) {
      warnings.push(
        `reference line "${line.label}" on the ${line.axis} axis is not drawn: ${position.problem}.`,
      );
      return;
    }
    const direction = line.axis === 'x' ? 'vertical' : 'horizontal';
    placed.push({
      key,
      direction,
      position: position.pixel,
      label: line.label,
      lineStyle: line.lineStyle,
      ...labelPlacement(direction, position.pixel, options.geometry, placed),
    });
  });
  return { lines: placed, rows, warnings };
}

/** A horizontal line is named at its end, a vertical one at its top, clear of earlier labels. */
function labelPlacement(
  direction: PlacedReferenceLine['direction'],
  position: number,
  geometry: ChartGeometry,
  earlier: readonly PlacedReferenceLine[],
): Pick<PlacedReferenceLine, 'labelX' | 'labelY' | 'labelAnchor'> {
  if (direction === 'horizontal') {
    const labelY = position < LABEL_HEIGHT ? position + LABEL_HEIGHT - 4 : position - 5;
    const crowded = earlier.some(
      (line) => line.direction === 'horizontal' && Math.abs(line.labelY - labelY) < LABEL_HEIGHT,
    );
    return crowded
      ? { labelX: 4, labelY, labelAnchor: 'start' }
      : { labelX: geometry.plotWidth - 4, labelY, labelAnchor: 'end' };
  }
  const stacked = earlier.filter(
    (line) =>
      line.direction === 'vertical' && Math.abs(line.position - position) < VERTICAL_LABEL_REACH,
  ).length;
  const onEndSide = position > geometry.plotWidth * 0.6;
  return {
    labelX: onEndSide ? position - 5 : position + 5,
    labelY: LABEL_HEIGHT - 4 + stacked * LABEL_HEIGHT,
    labelAnchor: onEndSide ? 'end' : 'start',
  };
}

export type PlacedMarker = {
  key: string;
  x: number;
  y: number;
  color: string;
  label: string;
  labelX: number;
  labelY: number;
  labelAnchor: 'start' | 'middle' | 'end';
};

/** How close to a plot side a marker's label is turned inward, in pixels. */
const MARKER_EDGE_ALLOWANCE = 48;

/**
 * Where a marker's label starts out: above its point, unless the series rises after it and the
 * label would lie on that stretch of line. Then it sits before the point, or under it where the
 * line also arrives from above or there is no room before it.
 */
function markerLabelPlacement(
  point: PlacedPoint,
  series: ReadonlyMap<string, PlacedPoint>,
  geometry: ChartGeometry,
): Pick<PlacedMarker, 'labelX' | 'labelY' | 'labelAnchor'> {
  let previous: PlacedPoint | undefined;
  let next: PlacedPoint | undefined;
  for (const other of series.values()) {
    if (other.y === null) continue;
    if (other.pixelX < point.pixelX && !(previous && previous.pixelX > other.pixelX)) {
      previous = other;
    }
    if (other.pixelX > point.pixelX && !(next && next.pixelX < other.pixelX)) next = other;
  }
  const nearStart = point.pixelX < MARKER_EDGE_ALLOWANCE;
  const nearTop = point.pixelY < LABEL_HEIGHT + 4;
  const inward = nearStart
    ? 'start'
    : point.pixelX > geometry.plotWidth - MARKER_EDGE_ALLOWANCE
      ? 'end'
      : 'middle';
  const above = point.pixelY - 10;
  const below = point.pixelY + LABEL_HEIGHT + 4;
  if (!next || next.pixelY >= point.pixelY) {
    return { labelX: point.pixelX, labelY: nearTop ? below : above, labelAnchor: inward };
  }
  if (nearStart || nearTop)
    return { labelX: point.pixelX + 4, labelY: below, labelAnchor: 'start' };
  if (previous && previous.pixelY < point.pixelY) {
    return { labelX: point.pixelX, labelY: below, labelAnchor: inward };
  }
  return { labelX: point.pixelX - 8, labelY: above, labelAnchor: 'end' };
}

export function placeMarkers(options: {
  markers: readonly ChartMarker[];
  geometry: ChartGeometry;
  hiddenSeriesIds: readonly string[];
  seriesIds: ReadonlySet<string>;
  /** Every point of each visible series, by x key. */
  points: ReadonlyMap<string, ReadonlyMap<string, PlacedPoint>>;
  xKey: (value: ChartXValue) => string;
  labels: (point: PlacedPoint) => { seriesLabel: string; xLabel: string; valueLabel: string };
  isInside: (point: { x: number; y: number }) => boolean;
}): { markers: PlacedMarker[]; rows: ChartAnnotationRow[]; warnings: string[] } {
  const markers: PlacedMarker[] = [];
  const rows: ChartAnnotationRow[] = [];
  const warnings: string[] = [];
  options.markers.forEach((marker, index) => {
    if (options.hiddenSeriesIds.includes(marker.seriesId)) return;
    const point = options.points.get(marker.seriesId)?.get(options.xKey(marker.x));
    if (!point || point.y === null) {
      const missing = options.seriesIds.has(marker.seriesId)
        ? `series "${marker.seriesId}" has no value at its x`
        : `there is no series "${marker.seriesId}"`;
      warnings.push(`marker "${marker.label}" is not drawn: ${missing}.`);
      return;
    }
    const key = JSON.stringify(['marker', index]);
    const { seriesLabel, xLabel, valueLabel } = options.labels(point);
    rows.push({ id: key, header: `Marker: ${marker.label} (${seriesLabel})`, xLabel, valueLabel });
    if (!options.isInside({ x: point.pixelX, y: point.pixelY })) return;
    markers.push({
      key,
      x: point.pixelX,
      y: point.pixelY,
      color: point.color,
      label: marker.label,
      ...markerLabelPlacement(point, options.points.get(marker.seriesId)!, options.geometry),
    });
  });
  return { markers, rows, warnings };
}
