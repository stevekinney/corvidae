import type { ChartAxisConfiguration } from '../../components/chart.types.ts';
import type { ChartGeometry } from './chart-model-utilities.ts';
import { createNiceTicks, createPaddedDomain } from './chart-scale.ts';

export type ChartAxisName = 'xAxis' | 'yAxis';

export function hasAxisRange(axis: ChartAxisConfiguration | undefined): boolean {
  return axis?.minimum !== undefined || axis?.maximum !== undefined;
}

/** Throws on a limit that is not finite, or a minimum that is not below its maximum. */
export function assertValidAxisRange(
  componentId: string,
  axisName: ChartAxisName,
  axis: ChartAxisConfiguration | undefined,
): void {
  for (const bound of ['minimum', 'maximum'] as const) {
    const value = axis?.[bound];
    if (value === undefined || Number.isFinite(value)) continue;
    throw new Error(
      `[cinder/${componentId}] rule=invalid-axis-range axis=${axisName} ${bound}="${value}": expected a finite number.`,
    );
  }
  const { minimum, maximum } = axis ?? {};
  if (minimum !== undefined && maximum !== undefined && !(minimum < maximum)) {
    throw new Error(
      `[cinder/${componentId}] rule=invalid-axis-range axis=${axisName} minimum="${minimum}" maximum="${maximum}": minimum must be below maximum.`,
    );
  }
}

/** Throws when a range is set on an axis that holds dates or categories. */
export function assertNoAxisRange(
  componentId: string,
  axisName: ChartAxisName,
  axis: ChartAxisConfiguration | undefined,
  kind: 'date' | 'category',
): void {
  if (!hasAxisRange(axis)) return;
  throw new Error(
    `[cinder/${componentId}] rule=axis-range-on-${kind}-axis axis=${axisName}: minimum and maximum apply only to a numeric axis.`,
  );
}

/**
 * The domain and ticks of a numeric axis. A caller's limit is used exactly; the other end stays
 * automatic. Without limits this is the round domain the charts have always used.
 */
export function createAxisTicks(
  values: number[],
  tickCount: number,
  axis: ChartAxisConfiguration | undefined,
): { domain: [number, number]; ticks: number[] } {
  return rangedTicks(createPaddedDomain(values), tickCount, axis);
}

export function rangedTicks(
  automatic: [number, number],
  tickCount: number,
  axis: ChartAxisConfiguration | undefined,
): { domain: [number, number]; ticks: number[] } {
  if (!hasAxisRange(axis)) return createNiceTicks(automatic, tickCount);
  const minimum = axis?.minimum;
  const maximum = axis?.maximum;
  let low = minimum ?? automatic[0];
  let high = maximum ?? automatic[1];
  // One limit beyond all the data leaves the automatic end on the wrong side of it: a legend
  // toggle must not turn that into an error, so the automatic end moves one unit past the limit.
  if (!(low < high)) {
    if (minimum === undefined) low = high - 1;
    else high = low + 1;
  }
  const nice = createNiceTicks([low, high], tickCount);
  const domain: [number, number] = [minimum ?? nice.domain[0], maximum ?? nice.domain[1]];
  // A limit the caller set is a tick, and a round tick within half a step of it gives way.
  const limits = [minimum, maximum].filter((limit) => limit !== undefined);
  const halfStep = ((nice.ticks[1] ?? domain[1]) - (nice.ticks[0] ?? domain[0])) / 2;
  const round = nice.ticks.filter(
    (tick) =>
      tick >= domain[0] &&
      tick <= domain[1] &&
      limits.every((limit) => Math.abs(tick - limit) >= halfStep),
  );
  const ticks = [...limits, ...round].sort((first, second) => first - second);
  return { domain, ticks: ticks.length >= 2 ? ticks : [...domain] };
}

/** How far outside the plot a coordinate may round to and still count as inside it. */
const PLOT_EDGE_TOLERANCE = 0.5;

export function isInsidePlot(point: { x: number; y: number }, geometry: ChartGeometry): boolean {
  return (
    point.x >= -PLOT_EDGE_TOLERANCE &&
    point.x <= geometry.plotWidth + PLOT_EDGE_TOLERANCE &&
    point.y >= -PLOT_EDGE_TOLERANCE &&
    point.y <= geometry.plotHeight + PLOT_EDGE_TOLERANCE
  );
}

/** Extra room around the plot's clip, so a line that runs along a limit keeps its full width. */
export const PLOT_CLIP_BLEED = 2;
