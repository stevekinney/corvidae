import type {
  ChartDataTableVisibility,
  ChartLegendPosition,
  ChartSharedProps,
  ChartThemeSchema,
  ChartValueFormatter,
} from '../chart.types.ts';

/** One spoke of the radar chart. */
export type RadarChartAxis = {
  /** Unique within the chart. Series `values` are keyed by it. */
  id: string;
  /** Text drawn outside the plot at the end of the spoke and used as the data table row header. */
  label: string;
};

/** One polygon on the radar chart. */
export type RadarChartSeries = {
  /** Unique within the chart. */
  id: string;
  /** Legend text, data table column header and tooltip heading. */
  label: string;
  /**
   * Values keyed by axis id. Keys that match no axis are ignored. A missing, `null`, `undefined`,
   * `NaN` or infinite value plots at the centre without a vertex marker and reads as an em dash
   * in the data table. A negative value plots at the centre; a value above `max` plots on the
   * outer ring. The data table always reports the true value.
   */
  values: Record<string, number | null | undefined>;
  /** CSS colour. Defaults to the chart palette colour at the series' index. */
  color?: string;
  /** Formats this series' values in the data table and tooltip. */
  valueFormatter?: ChartValueFormatter;
};

/**
 * Props for `RadarChart`. Shares height, legend, hidden-series, theme, tooltip, loading, empty
 * and data table behaviour with the cartesian charts, minus their axes and mark overrides.
 */
export type RadarChartProps = Omit<
  ChartSharedProps,
  'xAxis' | 'yAxis' | 'mark' | 'maximumInteractivePoints'
> & {
  /** Spokes of the chart, first axis at 12 o'clock and running clockwise. Fewer than three shows the empty state. */
  axes: RadarChartAxis[];
  /** Polygons to compare across the axes. */
  series: RadarChartSeries[];
  /**
   * Value at the outer ring. Defaults to a nice rounded maximum of the largest visible value.
   * Must be a positive finite number.
   */
  max?: number;
  /**
   * Number of concentric grid rings. A positive integer.
   * @default 4
   */
  levels?: number;
  /**
   * Pixel height of the chart viewport; the plot is sized to fit it and the container width.
   * @default 320
   */
  height?: number;
  /**
   * Where to render the series legend. It is hidden for a single series.
   * @default 'bottom'
   */
  legendPosition?: ChartLegendPosition;
  /**
   * Controls data table visibility.
   * @default 'screen-reader-only'
   */
  dataTableVisibility?: ChartDataTableVisibility;
};

/**
 * JSON-safe series for `RadarChartSchemaProps`.
 * @schemaObject
 */
export type RadarChartSchemaSeries = {
  /** Unique within the chart. */
  id: string;
  /** Legend text and data table column header. */
  label: string;
  /** Values keyed by axis id; `null` marks a missing value. */
  values: Record<string, number | null>;
  /** CSS colour. Defaults to the chart palette colour at the series' index. */
  color?: string;
};

/** JSON-safe props for `RadarChart`; function and snippet props are available only in the TypeScript API. */
export type RadarChartSchemaProps = {
  /** Accessible label for the chart. Required for screen readers. */
  label: string;
  /** Optional description rendered below the label. */
  description?: string;
  /** Pixel height of the chart viewport. Default `320`. */
  height?: number;
  /** Where to render the series legend relative to the chart. Default `bottom`. */
  legendPosition?: ChartLegendPosition;
  /** IDs of series currently hidden from the chart. Can be two-way bound with `bind:hiddenSeriesIds`. */
  hiddenSeriesIds?: string[];
  /** Whether the chart is in a loading state. Default `false`. */
  loading?: boolean;
  /** Custom data table caption; falls back to `label`. */
  dataTableCaption?: string;
  /** Controls data table visibility. Default `screen-reader-only`. */
  dataTableVisibility?: ChartDataTableVisibility;
  /** Partial visual theme override. Omitted fields inherit the surrounding application. */
  theme?: ChartThemeSchema;
  /** Enable the default visual tooltip. */
  tooltip?: boolean;
  /** Custom class applied to the root element. */
  class?: string;
  /** Spokes of the chart. */
  axes: RadarChartAxis[];
  /** Polygons to compare across the axes. */
  series: RadarChartSchemaSeries[];
  /** Value at the outer ring. Defaults to a nice rounded maximum of the data. */
  max?: number;
  /** Number of concentric grid rings. Default `4`. */
  levels?: number;
};
