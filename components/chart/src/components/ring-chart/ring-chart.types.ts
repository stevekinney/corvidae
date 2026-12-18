import type { HTMLAttributes } from 'svelte/elements';

import type {
  ChartDataTableVisibility,
  ChartTheme,
  ChartThemeSchema,
  ChartValueFormatter,
} from '../chart.types.ts';

/** Diameter of the ring graphic: `sm` is 8rem, `md` 12rem and `lg` 16rem. */
export type RingChartSize = 'sm' | 'md' | 'lg';
/** Stroke width of each ring: `thin`, `regular` or `thick`. Shrinks automatically when many rings would not fit. */
export type RingChartThickness = 'thin' | 'regular' | 'thick';
/** Spacing between adjacent rings: `none`, `sm` or `md`. */
export type RingChartGap = 'none' | 'sm' | 'md';
/** Where the legend sits: `bottom` under the rings, `end` beside them, or `none`. */
export type RingChartLegendPosition = 'bottom' | 'end' | 'none';

/** One ring of the chart. */
export type RingChartSeries = {
  /** Unique within the chart. */
  id: string;
  /** Legend text and data table row header. */
  label: string;
  /**
   * Progress toward `max`. A negative, `NaN` or infinite value renders as `0`. A value above the
   * maximum fills the ring, while the legend, summary and table still report the true value.
   */
  value: number;
  /** This ring's own denominator. Defaults to the chart's `max`. Must be a positive finite number. */
  max?: number;
  /** CSS colour. Defaults to the chart palette colour at the series' index. */
  color?: string;
};

/**
 * Props for `RingChart`: concentric activity rings. Series are ordered outermost first, and
 * about five rings or fewer stay legible.
 */
export type RingChartProps = Omit<HTMLAttributes<HTMLDivElement>, 'class'> & {
  /** Names the chart, its image and its data table fallback. */
  label: string;
  /** Optional visible description, read with the summary. */
  description?: string;
  /** The rings, outermost first. */
  series: RingChartSeries[];
  /**
   * Denominator for any series without its own `max`.
   * @default 100
   */
  max?: number;
  /** Text in the middle, below `centerValue`. Hidden when the hole is too small for it. */
  centerLabel?: string;
  /** Larger text in the middle, such as an already formatted `1,000`. Hidden when the hole is too small for it. */
  centerValue?: string;
  /**
   * Ring graphic diameter.
   * @default 'md'
   */
  size?: RingChartSize;
  /**
   * Ring stroke width.
   * @default 'regular'
   */
  thickness?: RingChartThickness;
  /**
   * Spacing between rings.
   * @default 'sm'
   */
  gap?: RingChartGap;
  /**
   * Where the legend sits.
   * @default 'bottom'
   */
  legendPosition?: RingChartLegendPosition;
  /** Formats values in the legend, summary and data table. */
  valueFormatter?: ChartValueFormatter;
  /** Custom data table caption; falls back to `label`. */
  dataTableCaption?: string;
  /**
   * Controls data table visibility.
   * @default 'screen-reader-only'
   */
  dataTableVisibility?: ChartDataTableVisibility;
  /** Partial visual theme override; only `palette` applies to this chart. */
  theme?: ChartTheme;
  /** Additional class merged with the component's root class. */
  class?: string;
};

/**
 * JSON-safe series for `RingChartSchemaProps`.
 * @schemaObject
 */
export type RingChartSchemaSeries = {
  /** Unique within the chart. */
  id: string;
  /** Legend text and data table row header. */
  label: string;
  /** Progress toward `max`; a negative, `NaN` or infinite value renders as `0`. */
  value: number;
  /** This ring's own denominator. Defaults to the chart's `max`. */
  max?: number;
  /** CSS colour. Defaults to the chart palette colour at the series' index. */
  color?: string;
};

/** JSON-safe props for `RingChart`; the value formatter is available only in the TypeScript API. */
export type RingChartSchemaProps = {
  /** Names the chart, its image and its data table fallback. */
  label: string;
  /** Optional visible description, read with the summary. */
  description?: string;
  /** The rings, outermost first. */
  series: RingChartSchemaSeries[];
  /** Denominator for any series without its own `max`. Default `100`. */
  max?: number;
  /** Text in the middle, below `centerValue`. */
  centerLabel?: string;
  /** Larger text in the middle. */
  centerValue?: string;
  /** Ring graphic diameter. Default `md`. */
  size?: RingChartSize;
  /** Ring stroke width. Default `regular`. */
  thickness?: RingChartThickness;
  /** Spacing between rings. Default `sm`. */
  gap?: RingChartGap;
  /** Where the legend sits. Default `bottom`. */
  legendPosition?: RingChartLegendPosition;
  /** Custom data table caption; falls back to `label`. */
  dataTableCaption?: string;
  /** Controls data table visibility. Default `screen-reader-only`. */
  dataTableVisibility?: ChartDataTableVisibility;
  /** Partial visual theme override; only `palette` applies to this chart. */
  theme?: ChartThemeSchema;
  /** Additional class merged with the component's root class. */
  class?: string;
};
