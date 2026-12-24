import type {
  BarChartDatum,
  BarChartMode,
  BarChartOrientation,
  BarChartSeries,
  ChartAxisConfiguration,
  ChartReferenceLine,
  ChartTheme,
  ChartXAxisConfiguration,
} from '../../components/chart.types.ts';
import { placeReferenceLines, type AxisPlacement } from './chart-annotations.ts';
import {
  assertNoAxisRange,
  assertValidAxisRange,
  createAxisTicks,
  hasAxisRange,
} from './chart-axis-range.ts';
import { normalizeBarData } from './chart-bar-data.ts';
import { renderBarSeries } from './chart-bar-series.ts';
import { createChartGeometry, createHorizontalCategoryLabelLayout } from './chart-layout.ts';
import {
  assertUniqueSeriesIds,
  assertValidChartNumber,
  assertValidTickCount,
  formatNumericValue,
  formatXValue,
  resolveChartTheme,
  type BarChartModel,
  type ChartAnnotations,
  type ChartGeometry,
} from './chart-model-utilities.ts';
import { createLinearScale, createStackedBarDomainValues } from './chart-scale.ts';
import { normalizeAgainstKind } from './chart-x-value.ts';

type BarModelOptions = {
  data: BarChartDatum[];
  categoryKey: string;
  series: BarChartSeries[];
  hiddenSeriesIds: string[];
  width: number;
  height: number;
  orientation: BarChartOrientation;
  mode: BarChartMode;
  xAxis?: ChartXAxisConfiguration | undefined;
  yAxis?: ChartAxisConfiguration | undefined;
  theme?: ChartTheme | undefined;
  measureText?: boolean | undefined;
  measurementElement?: Element | undefined;
  measurementVersion?: number | undefined;
  referenceLines?: ChartReferenceLine[] | undefined;
};

export function createBarModel(options: BarModelOptions): BarChartModel {
  const {
    data,
    categoryKey,
    series,
    hiddenSeriesIds,
    width,
    height,
    orientation,
    mode,
    xAxis,
    yAxis,
    theme,
    measureText = false,
    measurementElement,
    measurementVersion = 0,
    referenceLines = [],
  } = options;
  assertUniqueSeriesIds('bar-chart', series);
  assertValidChartNumber('bar-chart', 'invalid-height', height, 'height');
  assertValidTickCount('bar-chart', xAxis);
  assertValidTickCount('bar-chart', yAxis);
  assertValidAxisRange('bar-chart', 'xAxis', xAxis);
  assertValidAxisRange('bar-chart', 'yAxis', yAxis);
  assertNoAxisRange(
    'bar-chart',
    orientation === 'vertical' ? 'xAxis' : 'yAxis',
    orientation === 'vertical' ? xAxis : yAxis,
    'category',
  );
  const valueAxisName = orientation === 'vertical' ? 'y' : 'x';
  const lineValues = referenceLines
    .filter((line) => line.axis === valueAxisName)
    .map((line) => {
      if (typeof line.value === 'number' && Number.isFinite(line.value)) return line.value;
      throw new Error(
        `[cinder/bar-chart] rule=non-finite-reference-line label="${line.label}": a reference line on the value axis needs a finite number.`,
      );
    });
  const resolvedTheme = resolveChartTheme(theme);
  const normalized = normalizeBarData(data, categoryKey, series, hiddenSeriesIds);
  const categoryAxis = orientation === 'vertical' ? xAxis : yAxis;
  const valueAxis = orientation === 'vertical' ? yAxis : xAxis;
  const axes = createBarAxes(
    {
      width,
      height,
      orientation,
      mode,
      xAxis,
      yAxis,
      categoryAxis,
      valueAxis,
      measureText,
      measurementElement,
      measurementVersion,
      lineValues,
    },
    normalized,
  );
  const { geometry, valueTicks, valueDomain, categoryLabels, horizontalCategoryLabels } = axes;
  const clipped = hasAxisRange(valueAxis);
  if (normalized.categories.length === 0) {
    return {
      geometry,
      categories: [],
      yTicks: valueTicks,
      categoryTicks: [],
      bars: [],
      tableRows: [],
      targets: [],
      empty: true,
      valueDomain,
      theme: resolvedTheme,
      clipped,
      annotations: { referenceLines: [], markers: [], rows: [], warnings: [] },
    };
  }
  const { categoryTicks, bars, targets, tableRows } = renderBarSeries({
    ...normalized,
    series,
    palette: resolvedTheme.palette,
    categoryAxis,
    valueAxis,
    orientation,
    mode,
    geometry,
    valueDomain,
    categoryLabels,
    horizontalCategoryLabels,
  });
  const annotations = placeBarReferenceLines({
    referenceLines,
    geometry,
    orientation,
    categoryAxis,
    valueAxis,
    valueDomain,
    categories: normalized.categories,
    categoryTicks,
  });
  return {
    geometry,
    categories: normalized.categories,
    yTicks: valueTicks,
    categoryTicks,
    bars,
    tableRows,
    targets,
    empty: tableRows.length === 0,
    valueDomain,
    theme: resolvedTheme,
    clipped,
    annotations,
  };
}

function placeBarReferenceLines(options: {
  referenceLines: ChartReferenceLine[];
  geometry: ChartGeometry;
  orientation: BarChartOrientation;
  categoryAxis: ChartAxisConfiguration | undefined;
  valueAxis: ChartAxisConfiguration | undefined;
  valueDomain: [number, number];
  categories: BarChartModel['categories'];
  categoryTicks: BarChartModel['categoryTicks'];
}): ChartAnnotations {
  const { orientation, geometry, categories, valueDomain } = options;
  const vertical = orientation === 'vertical';
  const scale = createLinearScale(
    valueDomain,
    vertical ? [geometry.plotHeight, 0] : [0, geometry.plotWidth],
  );
  const placeValue: AxisPlacement = (raw) => {
    const value = Number(raw);
    const label = formatNumericValue(value, options.valueAxis, undefined, { index: 0 });
    return value >= valueDomain[0] && value <= valueDomain[1]
      ? { label, pixel: scale(value) }
      : { label, problem: 'its value is outside the value axis range' };
  };
  const placeCategory: AxisPlacement = (raw) => {
    const category = normalizeAgainstKind(raw, categories[0]?.kind);
    const label = formatXValue(category, options.categoryAxis, { index: 0 });
    const tick = options.categoryTicks.find((entry) => entry.categoryKey === category.key);
    return tick
      ? { label, pixel: vertical ? tick.x : tick.y }
      : { label, problem: 'its category is not in the data' };
  };
  const category = { place: placeCategory, holdsValues: false };
  const value = { place: placeValue, holdsValues: true };
  const { lines, rows, warnings } = placeReferenceLines({
    lines: options.referenceLines,
    geometry,
    x: vertical ? category : value,
    y: vertical ? value : category,
  });
  return { referenceLines: lines, markers: [], rows, warnings };
}

type BarAxisOptions = {
  width: number;
  height: number;
  orientation: BarChartOrientation;
  mode: BarChartMode;
  xAxis: ChartXAxisConfiguration | undefined;
  yAxis: ChartAxisConfiguration | undefined;
  categoryAxis: ChartAxisConfiguration | undefined;
  valueAxis: ChartAxisConfiguration | undefined;
  measureText: boolean;
  measurementElement: Element | undefined;
  measurementVersion: number;
  lineValues: number[];
};

function createBarAxes(options: BarAxisOptions, normalized: ReturnType<typeof normalizeBarData>) {
  const {
    width,
    height,
    orientation,
    mode,
    xAxis,
    yAxis,
    categoryAxis,
    valueAxis,
    measureText,
    measurementElement,
    measurementVersion,
    lineValues,
  } = options;
  const { categories, datumByKey, visibleSeries, visibleValues } = normalized;
  const categoryLabels = categories.map((category, index) =>
    formatXValue(category, categoryAxis, { index }),
  );
  const horizontalCategoryLabelLayout =
    orientation === 'horizontal'
      ? createHorizontalCategoryLabelLayout(categoryLabels, width, {
          measureText,
          measurementElement,
          measurementVersion,
        })
      : undefined;
  // Only visible series contribute to the value domain.
  const dataValues =
    mode === 'stacked'
      ? createStackedBarDomainValues(datumByKey, categories, visibleSeries)
      : visibleValues;
  const { domain: valueDomain, ticks: valueTicks } = createAxisTicks(
    lineValues.length > 0 ? dataValues.concat(lineValues) : dataValues,
    valueAxis?.tickCount ?? 5,
    valueAxis,
  );
  const valueTickLabels = valueTicks.map((tick, index) =>
    formatNumericValue(tick, valueAxis, undefined, { index }),
  );
  const geometry = createChartGeometry(width, height, {
    xTickLabels: orientation === 'vertical' ? categoryLabels : valueTickLabels,
    yTickLabels: orientation === 'vertical' ? valueTickLabels : categoryLabels,
    xAxis,
    yAxis,
    measureText,
    measurementElement,
    measurementVersion,
    marginLeft: horizontalCategoryLabelLayout?.marginLeft,
  });
  return {
    geometry,
    valueTicks,
    valueDomain,
    categoryLabels,
    horizontalCategoryLabels: horizontalCategoryLabelLayout?.labels,
  };
}
