import type {
  ChartAxisConfiguration,
  ChartCartesianSeries,
  ChartMarker,
  ChartReferenceLine,
  ChartTheme,
  ChartXAxisConfiguration,
} from '../../components/chart.types.ts';
import { placeMarkers, placeReferenceLines, type AxisPlacement } from './chart-annotations.ts';
import {
  assertNoAxisRange,
  assertValidAxisRange,
  createAxisTicks,
  hasAxisRange,
  isInsidePlot,
  rangedTicks,
} from './chart-axis-range.ts';
import { cartesianDomainValues, normalizeCartesianData } from './chart-cartesian-data.ts';
import { renderCartesianSeries } from './chart-cartesian-series.ts';
import { MAXIMUM_RENDERED_SERIES_POINTS } from './chart-decimation.ts';
import { axisLabelStride, createChartGeometry } from './chart-layout.ts';
import {
  assertUniqueSeriesIds,
  assertValidChartNumber,
  assertValidTickCount,
  formatNumericValue,
  formatXValue,
  resolveChartTheme,
  type CartesianChartModel,
  type ChartGeometry,
  type ChartXPosition,
  type ChartXTick,
  type NormalizedXValue,
} from './chart-model-utilities.ts';
import {
  createLinearScale,
  createNumericDomain,
  createPointScale,
  type BandlikeScale,
  type LinearScale,
} from './chart-scale.ts';
import { normalizeAgainstKind } from './chart-x-value.ts';

const DEFAULT_MAXIMUM_X_TICK_COUNT = 8;

export function createCartesianModel(options: {
  componentId: 'line-chart' | 'area-chart';
  series: ChartCartesianSeries[];
  hiddenSeriesIds: string[];
  width: number;
  height: number;
  xAxis?: ChartXAxisConfiguration | undefined;
  yAxis?: ChartAxisConfiguration | undefined;
  stackedArea?: boolean;
  theme?: ChartTheme | undefined;
  measureText?: boolean | undefined;
  measurementElement?: Element | undefined;
  measurementVersion?: number | undefined;
  /** Padding before the first and after the last point, in steps. Area charts run edge to edge with 0. */
  pointPadding?: number | undefined;
  referenceLines?: ChartReferenceLine[] | undefined;
  markers?: ChartMarker[] | undefined;
  /** Least room to keep at the plot's end, for labels drawn past it. */
  minimumEndMargin?: number | undefined;
}): CartesianChartModel {
  const {
    componentId,
    series,
    hiddenSeriesIds,
    width,
    height,
    xAxis,
    yAxis,
    stackedArea = false,
    theme,
    measureText = false,
    measurementElement,
    measurementVersion = 0,
    pointPadding = 0.5,
    referenceLines = [],
    markers = [],
    minimumEndMargin,
  } = options;
  assertUniqueSeriesIds(componentId, series);
  assertValidChartNumber(componentId, 'invalid-height', height, 'height');
  assertValidTickCount(componentId, xAxis);
  assertValidTickCount(componentId, yAxis);
  assertValidAxisRange(componentId, 'xAxis', xAxis);
  assertValidAxisRange(componentId, 'yAxis', yAxis);

  const resolvedTheme = resolveChartTheme(theme);
  let geometry = createChartGeometry(width, height, {
    measureText,
    measurementElement,
    measurementVersion,
  });
  const { normalizedSeries, sortedXValues } = normalizeCartesianData(
    componentId,
    series,
    resolvedTheme.palette,
    stackedArea,
  );
  const xKind = sortedXValues[0]?.kind;
  if (xKind === 'string') assertNoAxisRange(componentId, 'xAxis', xAxis, 'category');
  if (xKind === 'date') assertNoAxisRange(componentId, 'xAxis', xAxis, 'date');
  const domainValues = cartesianDomainValues(
    componentId,
    normalizedSeries,
    sortedXValues,
    hiddenSeriesIds,
    stackedArea,
  );
  // A reference line on the value axis widens an automatic range to include it.
  const lineValues = referenceValues(componentId, referenceLines);
  const { domain: valueDomain, ticks: yTicks } = createAxisTicks(
    lineValues.length > 0 ? domainValues.concat(lineValues) : domainValues,
    yAxis?.tickCount ?? 5,
    yAxis,
  );
  const [yMinimum, yMaximum] = valueDomain;
  const xRange = hasAxisRange(xAxis)
    ? rangedTicks(createNumericDomain(sortedXValues), xAxis?.tickCount ?? 5, xAxis)
    : undefined;
  const tickCount =
    xAxis?.tickCount ?? Math.min(sortedXValues.length, DEFAULT_MAXIMUM_X_TICK_COUNT);
  const tickValues = xRange
    ? xRange.ticks.map((tick) => normalizeAgainstKind(tick, 'number'))
    : sortedXValues;
  const shownTickCount = xRange ? tickValues.length : tickCount;
  const preliminaryXTicks = buildXAxisTicks(tickValues, shownTickCount, xAxis, () => 0);
  geometry = createChartGeometry(width, height, {
    xTickLabels: preliminaryXTicks.map((tick) => tick.label),
    yTickLabels: yTicks.map((tick, index) => formatNumericValue(tick, yAxis, undefined, { index })),
    xAxis,
    yAxis,
    measureText,
    measurementElement,
    measurementVersion,
    minimumEndMargin,
  });

  const { scaleX, yScale } = createCartesianScales(
    sortedXValues,
    geometry,
    [yMinimum, yMaximum],
    pointPadding,
    xRange?.domain,
  );

  // Build x-axis ticks placed at their true scaled positions so labels and
  // points line up for numeric and date domains.
  const allXTicks = buildXAxisTicks(tickValues, shownTickCount, xAxis, scaleX);
  // Labels that would print over each other are thinned. Rotated labels already stand apart.
  const stride = xAxis?.tickLabelRotation
    ? 1
    : axisLabelStride(
        allXTicks.map((tick) => tick.label),
        geometry.plotWidth,
      );
  const xTicks: ChartXTick[] = allXTicks.filter((_, index) => index % stride === 0);

  const { renderedSeries, targets, tableRows, seriesPoints } = renderCartesianSeries({
    normalizedSeries,
    sortedXValues,
    hiddenSeriesIds,
    stackedArea,
    series,
    xAxis,
    yAxis,
    scaleX,
    yScale,
    geometry,
  });

  const xKeys = new Set(sortedXValues.map((value) => value.key));
  const xPositions = reachableXPositions(sortedXValues, seriesPoints, scaleX, geometry);
  const annotations = placeCartesianAnnotations({
    referenceLines,
    markers,
    geometry,
    hiddenSeriesIds,
    series,
    seriesPoints,
    xAxis,
    yAxis,
    xKind,
    xKeys,
    xDomain: xRange?.domain ?? createNumericDomain(sortedXValues),
    yDomain: [yMinimum, yMaximum],
    scaleX,
    yScale,
  });

  return {
    geometry,
    xTicks,
    yTicks,
    normalizedSeries: renderedSeries,
    tableRows: evenlySampleTableRows(tableRows, MAXIMUM_RENDERED_SERIES_POINTS),
    targets: targets.sort((a, b) => a.x - b.x),
    empty: tableRows.length === 0,
    clipped: hasAxisRange(xAxis) || hasAxisRange(yAxis),
    dataPointCount: tableRows.length,
    seriesPoints,
    xPositions,
    xKind,
    xKeys,
    annotations,
    yDomain: [yMinimum, yMaximum],
    theme: resolvedTheme,
    marks: series.map((item) => ({
      seriesId: item.id,
      descriptors:
        componentId === 'line-chart'
          ? [
              { type: 'line' as const, data: item.data },
              { type: 'point' as const, data: item.data },
            ]
          : [
              { type: 'area' as const, data: item.data },
              { type: 'line' as const, data: item.data },
            ],
    })),
  };
}

function evenlySampleTableRows(
  rows: CartesianChartModel['tableRows'],
  maximumRows: number,
): CartesianChartModel['tableRows'] {
  if (rows.length <= maximumRows) return rows;
  if (maximumRows <= 0) return [];

  const rowsBySeriesId = new Map<string, CartesianChartModel['tableRows']>();
  for (const row of rows) {
    const seriesRows = rowsBySeriesId.get(row.seriesId);
    if (seriesRows) seriesRows.push(row);
    else rowsBySeriesId.set(row.seriesId, [row]);
  }
  const seriesGroups = [...rowsBySeriesId.values()];
  if (seriesGroups.length >= maximumRows) {
    return seriesGroups.slice(0, maximumRows).map((group) => group[0]!);
  }

  const remainingRows = maximumRows - seriesGroups.length;
  const capacities = seriesGroups.map((group) => group.length - 1);
  const totalCapacity = capacities.reduce((total, capacity) => total + capacity, 0);
  const exactShares = capacities.map((capacity) => (remainingRows * capacity) / totalCapacity);
  const allocations = exactShares.map((share) => 1 + Math.floor(share));
  let undistributedRows = maximumRows - allocations.reduce((total, count) => total + count, 0);
  const allocationOrder = exactShares.map((share, index) => ({
    index,
    remainder: share - Math.floor(share),
  }));
  allocationOrder.sort((a, b) => b.remainder - a.remainder || a.index - b.index);
  for (const { index } of allocationOrder) {
    if (undistributedRows === 0) break;
    if (allocations[index]! >= seriesGroups[index]!.length) continue;
    allocations[index]! += 1;
    undistributedRows -= 1;
  }

  return seriesGroups.flatMap((group, index) => evenlySampleRows(group, allocations[index]!));
}

function evenlySampleRows<T>(rows: T[], requestedRows: number): T[] {
  if (rows.length <= requestedRows) return rows;
  if (requestedRows <= 1) return rows[0] === undefined ? [] : [rows[0]];
  return Array.from({ length: requestedRows }, (_, index) => {
    const sourceIndex = Math.round((index * (rows.length - 1)) / (requestedRows - 1));
    return rows[sourceIndex]!;
  });
}

function buildXAxisTicks(
  sortedXValues: NormalizedXValue[],
  tickCount: number,
  xAxis: ChartAxisConfiguration | undefined,
  scaleX: (value: NormalizedXValue) => number,
): ChartXTick[] {
  if (sortedXValues.length === 0) return [];
  const safeTickCount = Math.max(1, Math.min(tickCount, sortedXValues.length));
  if (safeTickCount >= sortedXValues.length) {
    return sortedXValues.map((value, index) => ({
      key: value.key,
      label: formatXValue(value, xAxis, { index }),
      x: scaleX(value),
    }));
  }
  if (safeTickCount === 1) {
    const value = sortedXValues[0];
    if (!value) return [];
    const label = formatXValue(value, xAxis, { index: 0 });
    return [{ key: value.key, label, x: scaleX(value) }];
  }
  // Sample evenly across the sorted x values.
  const step = (sortedXValues.length - 1) / (safeTickCount - 1);
  const ticks: ChartXTick[] = [];
  for (let i = 0; i < safeTickCount; i++) {
    const sourceIndex = Math.round(i * step);
    const value = sortedXValues[sourceIndex];
    if (!value) continue;
    ticks.push({
      key: value.key,
      label: formatXValue(value, xAxis, { index: sourceIndex }),
      x: scaleX(value),
    });
  }
  return ticks;
}

function referenceValues(componentId: string, lines: ChartReferenceLine[]): number[] {
  return lines
    .filter((line) => line.axis === 'y')
    .map((line) => {
      if (typeof line.value === 'number' && Number.isFinite(line.value)) return line.value;
      throw new Error(
        `[cinder/${componentId}] rule=non-finite-reference-line label="${line.label}": a reference line on the value axis needs a finite number.`,
      );
    });
}

/** The x values a reader can be on: held by a visible series and inside the plot. */
function reachableXPositions(
  sortedXValues: NormalizedXValue[],
  seriesPoints: CartesianChartModel['seriesPoints'],
  scaleX: (value: NormalizedXValue) => number,
  geometry: ChartGeometry,
): ChartXPosition[] {
  const visible = [...seriesPoints.values()];
  return sortedXValues.flatMap((value, index) => {
    if (!visible.some((points) => points.has(value.key))) return [];
    const x = scaleX(value);
    return isInsidePlot({ x, y: 0 }, geometry) ? [{ value, x, index }] : [];
  });
}

function placeCartesianAnnotations(options: {
  referenceLines: ChartReferenceLine[];
  markers: ChartMarker[];
  geometry: ChartGeometry;
  hiddenSeriesIds: string[];
  series: ChartCartesianSeries[];
  seriesPoints: CartesianChartModel['seriesPoints'];
  xAxis: ChartXAxisConfiguration | undefined;
  yAxis: ChartAxisConfiguration | undefined;
  xKind: NormalizedXValue['kind'] | undefined;
  xKeys: ReadonlySet<string>;
  xDomain: [number, number];
  yDomain: [number, number];
  scaleX: (value: NormalizedXValue) => number;
  yScale: LinearScale;
}): CartesianChartModel['annotations'] {
  const { geometry, series, seriesPoints, xAxis, yAxis, xKind, scaleX, yScale } = options;
  const placeX: AxisPlacement = (raw) => {
    const value = normalizeAgainstKind(raw, xKind);
    const label = formatXValue(value, xAxis, { index: 0 });
    if (value.kind !== xKind) return { label, problem: 'its value does not match the x values' };
    if (xKind === 'string') {
      return options.xKeys.has(value.key)
        ? { label, pixel: scaleX(value) }
        : { label, problem: 'its category is not in the data' };
    }
    const position = Number(value.comparable);
    const [low, high] = options.xDomain;
    return position >= low && position <= high
      ? { label, pixel: scaleX(value) }
      : { label, problem: 'its value is outside the x axis range' };
  };
  const placeY: AxisPlacement = (raw) => {
    const value = Number(raw);
    const label = formatNumericValue(value, yAxis, undefined, { index: 0 });
    const [low, high] = options.yDomain;
    return value >= low && value <= high
      ? { label, pixel: yScale(value) }
      : { label, problem: 'its value is outside the y axis range' };
  };
  const referenceLines = placeReferenceLines({
    lines: options.referenceLines,
    geometry,
    x: { place: placeX, holdsValues: false },
    y: { place: placeY, holdsValues: true },
  });
  const markers = placeMarkers({
    markers: options.markers,
    geometry,
    hiddenSeriesIds: options.hiddenSeriesIds,
    seriesIds: new Set(series.map((item) => item.id)),
    points: seriesPoints,
    xKey: (raw) => normalizeAgainstKind(raw, xKind).key,
    labels: (point) => {
      const context = {
        seriesId: point.seriesId,
        seriesLabel: point.seriesLabel,
        index: point.index,
      };
      return {
        seriesLabel: point.seriesLabel,
        xLabel: formatXValue(point.x, xAxis, context),
        valueLabel: formatNumericValue(
          point.y ?? 0,
          yAxis,
          series.find((item) => item.id === point.seriesId)?.valueFormatter,
          context,
        ),
      };
    },
    isInside: (point) => isInsidePlot(point, geometry),
  });
  return {
    referenceLines: referenceLines.lines,
    markers: markers.markers,
    rows: [...referenceLines.rows, ...markers.rows],
    warnings: [...referenceLines.warnings, ...markers.warnings],
  };
}

function createCartesianScales(
  sortedXValues: NormalizedXValue[],
  geometry: ChartGeometry,
  yDomain: [number, number],
  pointPadding: number,
  xDomain: [number, number] | undefined,
) {
  const xStringScale: BandlikeScale | undefined =
    sortedXValues[0]?.kind === 'string'
      ? createPointScale(
          sortedXValues.map((value) => value.key),
          [0, geometry.plotWidth],
          pointPadding,
        )
      : undefined;
  const xNumericScale: LinearScale | undefined =
    sortedXValues[0] && sortedXValues[0].kind !== 'string'
      ? createLinearScale(xDomain ?? createNumericDomain(sortedXValues), [0, geometry.plotWidth])
      : undefined;
  const yScale = createLinearScale(yDomain, [geometry.plotHeight, 0]);

  function scaleX(value: NormalizedXValue): number {
    if (value.kind === 'string') return xStringScale?.(value.key) ?? 0;
    return xNumericScale?.(Number(value.comparable)) ?? 0;
  }

  return { scaleX, yScale };
}
