import type {
  ChartAxisConfiguration,
  ChartTheme,
  ChartXAxisConfiguration,
  DotPlotEstimate,
  DotPlotObservation,
  DotPlotSeries,
  ResolvedChartTheme,
} from '../../components/chart.types.ts';
import { assertNoAxisRange, assertValidAxisRange, createAxisTicks } from './chart-axis-range.ts';
import {
  assertUniqueSeriesIds,
  assertValidChartNumber,
  assertValidTickCount,
  chartPaletteColor,
  chartResourceId,
  formatNumericValue,
  resolveChartTheme,
  type ChartTarget,
} from './chart-model-utilities.ts';
import { createBandScale, createLinearScale } from './chart-scale.ts';

/** A dot's diameter in pixels; tied dots sit at most this far plus one apart. */
export const DOT_DIAMETER = 8;
/** The share of a category's width its series take, leaving a gap between categories. */
const CATEGORY_FILL = 0.8;

/** A drawn dot. `x` and `y` are percentages of the plot. */
export type DotPlotMark = {
  id: string;
  seriesId: string;
  category: string;
  color: string;
  x: number;
  y: number;
};

export type DotPlotLink = {
  id: string;
  seriesId: string;
  color: string;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
};

/** A drawn interval. An end beyond the axis stops at the plot's edge and has no cap. */
export type DotPlotInterval = {
  id: string;
  seriesId: string;
  category: string;
  color: string;
  x: number;
  lowY: number;
  highY: number;
  lowCut: boolean;
  highCut: boolean;
  /** The point's height, or `null` when the value itself is off the axis. */
  y: number | null;
};

export type DotPlotModel = {
  ticks: Array<{ value: number; y: number; label: string }>;
  dots: DotPlotMark[];
  links: DotPlotLink[];
  intervals: DotPlotInterval[];
  /** Focus targets from the start of the plot; `x` and `y` are percentages of it. */
  targets: ChartTarget[];
  rows: Array<{ id: string; category: string; seriesLabel: string; valueLabel: string }>;
  empty: boolean;
  theme: ResolvedChartTheme;
};

type DotPlotModelOptions = {
  categories: string[];
  series: DotPlotSeries[];
  hiddenSeriesIds: string[];
  /** The plot's width in pixels, which limits how far apart tied dots sit. */
  width: number;
  height: number;
  xAxis?: ChartXAxisConfiguration | undefined;
  yAxis?: ChartAxisConfiguration | undefined;
  theme?: ChartTheme | undefined;
};

function fail(rule: string, detail: string): never {
  throw new Error(`[cinder/dot-plot] rule=${rule} ${detail}`);
}

/** Checks every series, hidden ones included, so a legend toggle never reveals bad data. */
function assertValidData(categories: string[], series: DotPlotSeries[]): void {
  const known = new Set<string>();
  for (const category of categories) {
    if (known.has(category)) {
      fail('duplicate-category', `category="${category}": categories must be unique.`);
    }
    known.add(category);
  }
  const assertKnown = (seriesId: string, category: string): void => {
    if (known.has(category)) return;
    fail(
      'unknown-category',
      `series="${seriesId}" category="${category}": not one of the chart's categories.`,
    );
  };
  for (const item of series) {
    const paired = new Set<string>();
    for (const { category, value, pairId } of item.observations ?? []) {
      assertKnown(item.id, category);
      if (!Number.isFinite(value)) {
        fail(
          'non-finite-value',
          `series="${item.id}" category="${category}": values must be finite numbers.`,
        );
      }
      if (pairId === undefined) continue;
      const key = JSON.stringify([pairId, category]);
      if (paired.has(key)) {
        fail(
          'duplicate-pair',
          `series="${item.id}" category="${category}" pairId="${pairId}": a pair holds one value per category.`,
        );
      }
      paired.add(key);
    }
    const estimated = new Set<string>();
    for (const { category, value, low, high } of item.estimates ?? []) {
      assertKnown(item.id, category);
      const finite = [value, low, high].every((number) => Number.isFinite(number));
      if (!finite || !(low <= value && value <= high)) {
        fail(
          'invalid-interval',
          `series="${item.id}" category="${category}" low="${low}" value="${value}" high="${high}": expected finite numbers with low <= value <= high.`,
        );
      }
      if (estimated.has(category)) {
        fail(
          'duplicate-estimate',
          `series="${item.id}" category="${category}": a series has one estimate per category.`,
        );
      }
      estimated.add(category);
    }
  }
}

type Placed = DotPlotMark & { observation: DotPlotObservation };
type ValueScale = {
  scale: (value: number) => number;
  inside: (value: number) => boolean;
  clamp: (value: number) => number;
};

export function createDotPlotModel(options: DotPlotModelOptions): DotPlotModel {
  const { categories, series, hiddenSeriesIds, width, height, xAxis, yAxis, theme } = options;
  assertUniqueSeriesIds('dot-plot', series);
  assertValidChartNumber('dot-plot', 'invalid-height', height, 'height');
  assertValidTickCount('dot-plot', yAxis);
  assertNoAxisRange('dot-plot', 'xAxis', xAxis, 'category');
  assertValidAxisRange('dot-plot', 'yAxis', yAxis);
  assertValidData(categories, series);

  const resolvedTheme = resolveChartTheme(theme);
  const visible = series
    .map((item, index) => ({
      item,
      color: item.color ?? chartPaletteColor(index, resolvedTheme.palette),
    }))
    .filter(({ item }) => !hiddenSeriesIds.includes(item.id));
  const values = visible.flatMap(({ item }) => [
    ...(item.observations ?? []).map((observation) => observation.value),
    ...(item.estimates ?? []).flatMap(({ value, low, high }) => [value, low, high]),
  ]);
  const { domain, ticks } = createAxisTicks(values, yAxis?.tickCount ?? 5, yAxis);
  const [minimum, maximum] = domain;
  const valueScale: ValueScale = {
    scale: createLinearScale(domain, [100, 0]),
    inside: (value) => value >= minimum && value <= maximum,
    clamp: (value) => Math.min(maximum, Math.max(minimum, value)),
  };
  const model: DotPlotModel = {
    ticks: ticks.map((value, index) => ({
      value,
      y: valueScale.scale(value),
      label: formatNumericValue(value, yAxis, undefined, { index }),
    })),
    dots: [],
    links: [],
    intervals: [],
    targets: [],
    rows: [],
    empty: values.length === 0,
    theme: resolvedTheme,
  };
  if (model.empty) return model;

  const categoryWidth = 100 / categories.length;
  const seriesScale = createBandScale(
    visible.map(({ item }) => item.id),
    [0, categoryWidth * CATEGORY_FILL],
    0.1,
  );
  const bandWidth = seriesScale.bandwidth();
  const largestStep = ((DOT_DIAMETER + 1) / Math.max(1, width)) * 100;

  for (const { item, color } of visible) {
    const observations = item.observations ?? [];
    const estimates = item.estimates ?? [];
    // A series with both shares its band: dots toward the start, the estimate toward the end.
    const shared = observations.length > 0 && estimates.length > 0;
    const format = (value: number, index: number): string =>
      formatNumericValue(value, yAxis, item.valueFormatter, {
        seriesId: item.id,
        seriesLabel: item.label,
        index,
      });
    const placed: Placed[] = [];
    categories.forEach((category, categoryIndex) => {
      const bandStart =
        categoryIndex * categoryWidth +
        (categoryWidth * (1 - CATEGORY_FILL)) / 2 +
        seriesScale(item.id)!;
      const dotCenter = bandStart + bandWidth * (shared ? 0.3 : 0.5);
      const spreadWidth = bandWidth * (shared ? 0.5 : 1);
      const here = observations.filter((observation) => observation.category === category);
      const ties = new Map<number, number>();
      for (const { value } of here) ties.set(value, (ties.get(value) ?? 0) + 1);
      const seen = new Map<number, number>();
      here.forEach((observation, position) => {
        const { value } = observation;
        const count = ties.get(value)!;
        const order = seen.get(value) ?? 0;
        seen.set(value, order + 1);
        const step = Math.min(largestStep, spreadWidth / count);
        const id = chartResourceId(item.id, category, String(position));
        const x = dotCenter + (order - (count - 1) / 2) * step;
        const y = valueScale.scale(value);
        const valueLabel = format(value, position);
        model.rows.push({ id, category, seriesLabel: item.label, valueLabel });
        placed.push({ id, seriesId: item.id, category, color, x, y, observation });
        if (!valueScale.inside(value)) return;
        model.dots.push({ id, seriesId: item.id, category, color, x, y });
        model.targets.push({
          id,
          seriesId: item.id,
          seriesLabel: item.label,
          xLabel: category,
          valueLabel,
          x,
          y,
          color,
        });
      });
      const estimate = estimates.find((entry) => entry.category === category);
      if (!estimate) return;
      addEstimate(model, valueScale, {
        item,
        color,
        estimate,
        x: bandStart + bandWidth * (shared ? 0.75 : 0.5),
        valueLabel: `${format(estimate.value, categoryIndex)} (low ${format(estimate.low, categoryIndex)}, high ${format(estimate.high, categoryIndex)})`,
      });
    });
    addLinks(model, valueScale, placed, categories, domain);
  }
  // The shared keyboard handling walks targets in order: from the start of the plot, low values
  // before high ones in one column.
  model.targets.sort((first, second) => first.x - second.x || second.y - first.y);
  return model;
}

function addEstimate(
  model: DotPlotModel,
  { scale, inside, clamp }: ValueScale,
  options: {
    item: DotPlotSeries;
    color: string;
    estimate: DotPlotEstimate;
    x: number;
    valueLabel: string;
  },
): void {
  const { item, color, estimate, x, valueLabel } = options;
  const { category, value, low, high } = estimate;
  const id = chartResourceId(item.id, category, 'estimate');
  model.rows.push({ id, category, seriesLabel: item.label, valueLabel });
  // Nothing of an interval wholly beyond one limit is drawn; its table row stays.
  if (!inside(value) && clamp(low) === clamp(high)) return;
  const y = inside(value) ? scale(value) : null;
  model.intervals.push({
    id,
    seriesId: item.id,
    category,
    color,
    x,
    lowY: scale(clamp(low)),
    highY: scale(clamp(high)),
    lowCut: !inside(low),
    highCut: !inside(high),
    y,
  });
  if (y === null) return;
  model.targets.push({
    id,
    seriesId: item.id,
    seriesLabel: item.label,
    xLabel: category,
    valueLabel,
    x,
    y,
    color,
  });
}

/** One line for each pair with a value in two neighboring categories, cut at the axis limits. */
function addLinks(
  model: DotPlotModel,
  { scale }: ValueScale,
  placed: Placed[],
  categories: string[],
  domain: [number, number],
): void {
  const byPair = new Map<string, Map<string, Placed>>();
  for (const mark of placed) {
    const { pairId } = mark.observation;
    if (pairId === undefined) continue;
    let pair = byPair.get(pairId);
    if (!pair) byPair.set(pairId, (pair = new Map()));
    pair.set(mark.category, mark);
  }
  for (const [pairId, pair] of byPair) {
    for (let index = 0; index + 1 < categories.length; index++) {
      const from = pair.get(categories[index]!);
      const to = pair.get(categories[index + 1]!);
      if (!from || !to) continue;
      const first = from.observation.value;
      const second = to.observation.value;
      const cut = cutToDomain(first, second, domain);
      if (!cut) continue;
      const xAt = (share: number): number => from.x + (to.x - from.x) * share;
      const yAt = (share: number): number => scale(first + (second - first) * share);
      model.links.push({
        id: JSON.stringify([from.seriesId, pairId, index]),
        seriesId: from.seriesId,
        color: from.color,
        x1: xAt(cut[0]),
        y1: yAt(cut[0]),
        x2: xAt(cut[1]),
        y2: yAt(cut[1]),
      });
    }
  }
}

/** The shares of a segment from `first` to `second` that lie inside the domain, if any. */
function cutToDomain(
  first: number,
  second: number,
  [minimum, maximum]: [number, number],
): [number, number] | undefined {
  if (first === second) return first >= minimum && first <= maximum ? [0, 1] : undefined;
  const atMinimum = (minimum - first) / (second - first);
  const atMaximum = (maximum - first) / (second - first);
  const start = Math.max(0, Math.min(atMinimum, atMaximum));
  const end = Math.min(1, Math.max(atMinimum, atMaximum));
  return start < end ? [start, end] : undefined;
}
