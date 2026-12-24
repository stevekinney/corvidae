import type { ChartAxisConfiguration, ChartCartesianSeries } from '../../components/chart.types.ts';
import { hasAxisRange, isInsidePlot } from './chart-axis-range.ts';
import {
  createStackedRenderSelection,
  type NormalizedCartesianSeries,
  type StackedRenderSelection,
} from './chart-cartesian-data.ts';
import { decimatePlacedPoints } from './chart-decimation.ts';
import {
  formatNumericValue,
  formatXValue,
  type CartesianChartModel,
  type ChartGeometry,
  type ChartTarget,
  type NormalizedPoint,
  type NormalizedXValue,
  type PlacedPoint,
} from './chart-model-utilities.ts';
import { createAreaPath, createLinePath } from './chart-paths.ts';
import type { LinearScale } from './chart-scale.ts';

type CartesianRenderingOptions = {
  normalizedSeries: NormalizedCartesianSeries[];
  sortedXValues: NormalizedXValue[];
  hiddenSeriesIds: string[];
  stackedArea: boolean;
  series: ChartCartesianSeries[];
  xAxis: ChartAxisConfiguration | undefined;
  yAxis: ChartAxisConfiguration | undefined;
  scaleX: (value: NormalizedXValue) => number;
  yScale: LinearScale;
  geometry: ChartGeometry;
};

export function renderCartesianSeries(options: CartesianRenderingOptions) {
  const { normalizedSeries, sortedXValues, hiddenSeriesIds, stackedArea, geometry } = options;
  // String domains retain insertion order; numeric and date domains are sorted.
  const orderByKey = new Map(sortedXValues.map((value, index) => [value.key, index]));
  const stackedOffsetsByKey = new Map(sortedXValues.map((value) => [value.key, 0]));
  const stackedSelection = createStackedRenderSelection(
    normalizedSeries,
    sortedXValues,
    hiddenSeriesIds,
    stackedArea,
  );
  const targets: ChartTarget[] = [];
  const tableRows: CartesianChartModel['tableRows'] = [];
  const seriesPoints = new Map<string, Map<string, PlacedPoint>>();
  const renderedSeries = normalizedSeries.map((item) => {
    const hidden = hiddenSeriesIds.includes(item.id);
    const points = [...item.points];
    points.sort((a, b) => (orderByKey.get(a.x.key) ?? 0) - (orderByKey.get(b.x.key) ?? 0));
    const placedPoints = placeCartesianPoints(points, stackedOffsetsByKey, options);
    const renderPoints = selectRenderPoints(
      item,
      placedPoints,
      stackedSelection,
      stackedOffsetsByKey,
      options,
    );
    const coordinates = renderPoints.map((placed) => ({
      x: placed.pixelX,
      y: placed.y === null ? null : placed.pixelY,
      y0: placed.pixelY0,
    }));
    if (!hidden) {
      appendVisibleData(item, placedPoints, targets, tableRows, options);
      seriesPoints.set(item.id, new Map(placedPoints.map((point) => [point.x.key, point])));
      if (stackedArea) {
        for (const placed of placedPoints) {
          stackedOffsetsByKey.set(
            placed.x.key,
            (stackedOffsetsByKey.get(placed.x.key) ?? 0) + (placed.y ?? 0),
          );
        }
      }
    }
    return {
      ...item,
      hidden,
      points: hidden ? [] : renderPoints,
      path: hidden ? '' : createLinePath(coordinates),
      areaPath: hidden
        ? ''
        : createAreaPath(coordinates, stackedArea ? undefined : geometry.plotHeight),
    };
  });
  return { renderedSeries, targets, tableRows, seriesPoints };
}

function placeCartesianPoints(
  points: NormalizedPoint[],
  stackedOffsetsByKey: Map<string, number>,
  options: CartesianRenderingOptions,
): PlacedPoint[] {
  const { stackedArea, scaleX, yScale } = options;
  return points.map((point) => {
    const lowerValue = stackedArea ? (stackedOffsetsByKey.get(point.x.key) ?? 0) : 0;
    const upperValue = lowerValue + (point.y ?? 0);
    return {
      ...point,
      pixelX: scaleX(point.x),
      pixelY: yScale(stackedArea ? upperValue : (point.y ?? 0)),
      pixelY0: yScale(stackedArea ? lowerValue : 0),
    };
  });
}

function selectRenderPoints(
  item: NormalizedCartesianSeries,
  placedPoints: PlacedPoint[],
  stackedSelection: StackedRenderSelection | undefined,
  stackedOffsetsByKey: Map<string, number>,
  options: CartesianRenderingOptions,
): PlacedPoint[] {
  const { scaleX, yScale } = options;
  if (!stackedSelection) return decimatePlacedPoints(withinPlotWindow(placedPoints, options));
  const placedPointsByKey = new Map(placedPoints.map((point) => [point.x.key, point]));
  return stackedSelection.selections.map(({ sourceIndex, forceGapLayerIndices }) => {
    const x = stackedSelection.domain[sourceIndex]!;
    const layerIndex = stackedSelection.layerIndexBySeriesId.get(item.id);
    const forceGap = layerIndex !== undefined && forceGapLayerIndices.includes(layerIndex);
    if (!forceGap) {
      const placedPoint = placedPointsByKey.get(x.key);
      if (placedPoint) return placedPoint;
    }
    return {
      seriesId: item.id,
      seriesLabel: item.label,
      color: item.color,
      x,
      y: null,
      originalY: null,
      index: -1,
      pixelX: scaleX(x),
      pixelY: 0,
      pixelY0: yScale(stackedOffsetsByKey.get(x.key) ?? 0),
    };
  });
}

/**
 * With a limited x axis, only the points across the plot (and one beyond each side, so the line
 * still runs off it) are drawn, so decimation spends its detail on what shows.
 */
function withinPlotWindow(
  points: PlacedPoint[],
  { xAxis, geometry }: CartesianRenderingOptions,
): PlacedPoint[] {
  if (!hasAxisRange(xAxis)) return points;
  const first = points.findIndex((point) => point.pixelX >= 0);
  if (first < 0) return [];
  const after = points.findIndex((point) => point.pixelX > geometry.plotWidth);
  return points.slice(Math.max(0, first - 1), after < 0 ? points.length : after + 1);
}

function appendVisibleData(
  item: NormalizedCartesianSeries,
  placedPoints: PlacedPoint[],
  targets: ChartTarget[],
  tableRows: CartesianChartModel['tableRows'],
  options: CartesianRenderingOptions,
) {
  const { xAxis, yAxis, series, geometry } = options;
  // A point clipped out of the plot keeps its table row but is no focus target.
  const clipped = hasAxisRange(xAxis) || hasAxisRange(yAxis);
  for (const placed of placedPoints) {
    if (placed.y === null) continue;
    const xLabel = formatXValue(placed.x, xAxis, {
      seriesId: item.id,
      seriesLabel: item.label,
      index: placed.index,
    });
    const valueLabel = formatNumericValue(
      placed.y,
      yAxis,
      series.find((entry) => entry.id === item.id)?.valueFormatter,
      { seriesId: item.id, seriesLabel: item.label, index: placed.index },
    );
    const row = {
      id: `${item.id}-${placed.x.key}`,
      seriesId: item.id,
      seriesLabel: item.label,
      xLabel,
      valueLabel,
    };
    if (!clipped || isInsidePlot({ x: placed.pixelX, y: placed.pixelY }, geometry)) {
      targets.push({ ...row, x: placed.pixelX, y: placed.pixelY, color: item.color });
    }
    tableRows.push(row);
  }
}
