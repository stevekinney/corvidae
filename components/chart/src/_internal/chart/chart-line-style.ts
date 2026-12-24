import type { ChartLineStyle } from '../../components/chart.types.ts';

const DASH_ARRAYS: Record<ChartLineStyle, string | undefined> = {
  solid: undefined,
  dashed: '7 4',
  dotted: '2 4',
};

export function lineStyleDash(lineStyle: ChartLineStyle): string | undefined {
  return Object.hasOwn(DASH_ARRAYS, lineStyle) ? DASH_ARRAYS[lineStyle] : undefined;
}

/**
 * A series' own `lineStyle` wins. Otherwise, with more than one series, each line after the first
 * is dashed in a distinct pattern, so two series differ by more than hue.
 */
export function seriesDash(
  series: ReadonlyArray<{ id: string; lineStyle?: ChartLineStyle }>,
  seriesId: string,
): string | undefined {
  const index = series.findIndex((candidate) => candidate.id === seriesId);
  const own = series[index]?.lineStyle;
  if (own) return lineStyleDash(own);
  if (series.length < 2) return undefined;
  const styles = ['solid', 'dashed', 'dotted'] as const;
  return lineStyleDash(styles[index % styles.length]!);
}
