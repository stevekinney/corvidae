import { ownEntry } from '@lostgradient/tokens/own-entry';
import type {
  BarChartDatum,
  BarChartSeries,
  ChartNumericValue,
} from '../../components/chart.types.ts';
import type { NormalizedXValue } from './chart-model-utilities.ts';

export function normalizeNumericValue(
  componentId: string,
  seriesId: string,
  xLabel: string,
  value: ChartNumericValue,
): number | null {
  if (value === null || value === undefined) return null;
  if (!Number.isFinite(value)) {
    throw new Error(
      `[cinder/${componentId}] rule=non-finite-y series="${seriesId}" x="${xLabel}": y values must be finite numbers.`,
    );
  }
  return value;
}

export function sortXValues(values: NormalizedXValue[]): NormalizedXValue[] {
  if (values[0]?.kind === 'string') return values;
  const sortedValues = [...values];
  sortedValues.sort((a, b) => Number(a.comparable) - Number(b.comparable));
  return sortedValues;
}

export function createPaddedDomain(values: number[]): [number, number] {
  if (values.length === 0) return [-1, 1];
  // Avoid spread-call argument-limit cliffs on large arrays.
  let minimum = values[0]!;
  let maximum = values[0]!;
  for (let index = 1; index < values.length; index++) {
    const value = values[index]!;
    if (value < minimum) minimum = value;
    if (value > maximum) maximum = value;
  }
  if (minimum === maximum) return [minimum - 1, maximum + 1];
  return [Math.min(0, minimum), Math.max(0, maximum)];
}

export type LinearScale = ((value: number) => number) & {
  ticks: (count: number) => number[];
};

export type BandlikeScale = ((value: string) => number | undefined) & {
  bandwidth?: () => number;
};

export type BandScale = ((value: string) => number | undefined) & {
  bandwidth: () => number;
};

export function createLinearScale(domain: [number, number], range: [number, number]): LinearScale {
  const [domainMinimum, domainMaximum] =
    domain[0] === domain[1] ? [domain[0] - 1, domain[1] + 1] : domain;
  const [rangeMinimum, rangeMaximum] = range;
  const domainSpan = domainMaximum - domainMinimum;
  const rangeSpan = rangeMaximum - rangeMinimum;
  // Build the scale by composing the call signature with the `ticks` method
  // up front, so the intersection type holds without an `as` cast.
  const scale = Object.assign(
    (value: number): number => rangeMinimum + ((value - domainMinimum) / domainSpan) * rangeSpan,
    {
      ticks: (count: number): number[] => createTicks([domainMinimum, domainMaximum], count),
    },
  ) satisfies LinearScale;
  return scale;
}

export function createPointScale(
  domain: string[],
  range: [number, number],
  padding: number,
): BandlikeScale {
  const positions = new Map<string, number>();

  const [rangeMinimum, rangeMaximum] = range;
  if (domain.length === 1) {
    positions.set(domain[0] ?? '', rangeMinimum + (rangeMaximum - rangeMinimum) / 2);
  } else {
    const step = (rangeMaximum - rangeMinimum) / Math.max(1, domain.length - 1 + padding * 2);
    const start = rangeMinimum + step * padding;
    domain.forEach((value, index) => positions.set(value, start + step * index));
  }

  return (value: string) => positions.get(value);
}

export function createBandScale(
  domain: string[],
  range: [number, number],
  padding: number,
  maximumBandWidth = Number.POSITIVE_INFINITY,
): BandScale {
  const positions = new Map<string, number>();
  const [rangeMinimum, rangeMaximum] = range;
  const availableSize = Math.max(0, rangeMaximum - rangeMinimum);
  // Bands sit `step` apart and are `step * (1 - padding)` wide, so the last band ends at
  // `step * (n - padding)`. Solving that for the available size makes the bands fill the range
  // exactly; the earlier `n + padding * (n - 1)` divisor left the final fifth of a wide plot empty.
  const step =
    domain.length === 0 ? 0 : availableSize / Math.max(1 - padding, domain.length - padding);
  const fullBandWidth = Math.max(0, step * (1 - padding));
  // A cap keeps a chart with few categories from drawing slabs: the band narrows to the cap and
  // stays centred where the full band would have been, so tick labels still sit under their bars.
  const bandWidth = Math.min(fullBandWidth, maximumBandWidth);
  const inset = (fullBandWidth - bandWidth) / 2;
  domain.forEach((value, index) => positions.set(value, rangeMinimum + step * index + inset));

  // Same Object.assign + satisfies pattern as createLinearScale — the
  // intersection type is satisfied at construction, not asserted after.
  const scale = Object.assign((value: string) => positions.get(value), {
    bandwidth: (): number => bandWidth,
  }) satisfies BandScale;
  return scale;
}

export function createNumericDomain(values: NormalizedXValue[]): [number, number] {
  if (values.length === 0) return [0, 1];
  let minimum = Number(values[0]!.comparable);
  let maximum = minimum;
  for (let index = 1; index < values.length; index++) {
    const numeric = Number(values[index]!.comparable);
    if (numeric < minimum) minimum = numeric;
    if (numeric > maximum) maximum = numeric;
  }
  return minimum === maximum ? [minimum - 1, maximum + 1] : [minimum, maximum];
}

function createTicks(domain: [number, number], count: number): number[] {
  const safeCount = Math.max(1, Math.floor(count));
  if (safeCount === 1) return [domain[0]];
  const step = (domain[1] - domain[0]) / (safeCount - 1);
  return Array.from({ length: safeCount }, (_, index) => domain[0] + step * index);
}

/** Snaps a raw step to the nearest 1, 2, 5 or 10 times a power of ten (the d3 thresholds). */
function niceStep(rawStep: number): number {
  const magnitude = 10 ** Math.floor(Math.log10(rawStep));
  const fraction = rawStep / magnitude;
  let niceFraction = 1;
  if (fraction >= Math.sqrt(50)) niceFraction = 10;
  else if (fraction >= Math.sqrt(10)) niceFraction = 5;
  else if (fraction >= Math.sqrt(2)) niceFraction = 2;
  return niceFraction * magnitude;
}

/** Strips floating-point noise (0.30000000000000004) from a computed tick. */
function cleanTick(value: number): number {
  return Number.parseFloat(value.toPrecision(12));
}

/**
 * Extends a value domain outwards to round tick values and returns the ticks. The step is the
 * 1, 2, 5 or 10 times a power of ten nearest the requested tick count, so a data
 * maximum of 41 reads 0, 10, 20, 30, 40, 50 rather than 0, 10.25, 20.5, 30.75, 41. The tick
 * count is a target, not a guarantee: the nearest round step wins.
 */
export function createNiceTicks(
  domain: [number, number],
  count: number,
): { domain: [number, number]; ticks: number[] } {
  const [minimum, maximum] = domain;
  const intervals = Math.max(1, Math.floor(count) - 1);
  if (!(maximum > minimum) || !Number.isFinite(minimum) || !Number.isFinite(maximum)) {
    return { domain, ticks: createTicks(domain, count) };
  }
  const step = niceStep((maximum - minimum) / intervals);
  const niceMinimum = cleanTick(Math.floor(minimum / step) * step);
  const niceMaximum = cleanTick(Math.ceil(maximum / step) * step);
  const ticks: number[] = [];
  const total = Math.round((niceMaximum - niceMinimum) / step);
  for (let index = 0; index <= total; index++) ticks.push(cleanTick(niceMinimum + step * index));
  return { domain: [niceMinimum, niceMaximum], ticks };
}

export function createStackedBarDomainValues(
  datumByKey: Map<string, BarChartDatum>,
  categories: NormalizedXValue[],
  series: BarChartSeries[],
): number[] {
  const values = [0];
  for (const category of categories) {
    const datum = datumByKey.get(category.key);
    if (!datum) continue;
    let positiveTotal = 0;
    let negativeTotal = 0;
    for (const item of series) {
      const value = ownEntry(datum, item.valueKey);
      if (typeof value !== 'number') continue;
      if (value >= 0) positiveTotal += value;
      else negativeTotal += value;
    }
    values.push(positiveTotal, negativeTotal);
  }
  return values;
}
