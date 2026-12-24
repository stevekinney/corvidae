import type {
  ChartAxisSchemaConfiguration,
  ChartDataTableVisibility,
  ChartLegendPosition,
  ChartSharedProps,
  ChartThemeSchema,
  DotPlotAxisSchemaConfiguration,
  DotPlotSchemaSeries,
  DotPlotSeries,
} from '../chart.types.ts';

/** The properties of `DotPlot`. */
export type DotPlotProps = Omit<ChartSharedProps<DotPlotSeries>, 'mark' | 'xAxis'> & {
  /** The title under the categories. */
  xAxis?: DotPlotAxisSchemaConfiguration;
  /** The categories along the x-axis, in drawing order. Each must be unique. */
  categories: string[];
  /** The series. Several series in one category sit side by side. */
  series: DotPlotSeries[];
};

/** The JSON-safe subset of `DotPlot`'s properties. */
export type DotPlotSchemaProps = {
  /** Accessible label for the chart. Required for screen readers. */
  label: string;
  /** Optional description rendered below the label. */
  description?: string;
  /** Pixel height of the plot, above its category labels. Default `280`. */
  height?: number;
  /** The title under the categories. */
  xAxis?: DotPlotAxisSchemaConfiguration;
  /** Configuration for the value axis: title, tick count and limits. */
  yAxis?: ChartAxisSchemaConfiguration;
  /** Where to render the series legend relative to the chart. Default `top`. */
  legendPosition?: ChartLegendPosition;
  /** IDs of series currently hidden from the chart. Can be two-way bound with `bind:hiddenSeriesIds`. */
  hiddenSeriesIds?: string[];
  /** Whether the chart is in a loading state. Default `false`. */
  loading?: boolean;
  /** Custom data table caption; falls back to `label`. */
  dataTableCaption?: string;
  /** Controls data table visibility. Default `screen-reader-only`. */
  dataTableVisibility?: ChartDataTableVisibility;
  /** Maximum number of interactive focus targets before keyboard navigation is disabled. Default `500`. */
  maximumInteractivePoints?: number;
  /** Partial visual theme override. Omitted fields inherit the surrounding application. */
  theme?: ChartThemeSchema;
  /** Show the default readout for the focused or hovered mark. On by default. */
  tooltip?: boolean;
  /** Custom class applied to the root element. */
  class?: string;
  /** The categories along the x-axis, in drawing order. Each must be unique. */
  categories: string[];
  /** The series, each with observations, estimates or both. */
  series: DotPlotSchemaSeries[];
};
