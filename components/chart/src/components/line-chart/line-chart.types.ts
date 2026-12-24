import type {
  ChartAxisSchemaConfiguration,
  ChartCartesianSeries,
  ChartDataTableVisibility,
  ChartInteractionMode,
  ChartInteractionProps,
  ChartJsonXValue,
  ChartLegendPosition,
  ChartMarker,
  ChartMarkerSchema,
  ChartReferenceLine,
  ChartReferenceLineSchema,
  ChartSharedProps,
  ChartThemeSchema,
  ChartXAxisSchemaConfiguration,
  ChartXValue,
} from '../chart.types.ts';

export type LineChartProps = Omit<ChartSharedProps, 'tooltip'> &
  ChartInteractionProps & {
    /** Series to render as one or more connected line paths. */
    series: ChartCartesianSeries[];
    /** Lines at fixed values or x positions, listed in the data table with their labels. */
    referenceLines?: ChartReferenceLine[];
    /** Labelled points on a series. A marker whose series or x is not in the data is not drawn. */
    markers?: ChartMarker[];
    /** The chosen x value in `scrub` mode. Can be two-way bound with `bind:selectedX`. */
    selectedX?: ChartXValue | undefined;
    /** Called when the reader selects an x value with Enter or a click in `scrub` mode. */
    onSelectedXChange?: (selectedX: ChartXValue) => void;
    /**
     * Label each line at its last point, moving colliding labels apart. When a label is too long
     * and is shortened, the legend shows even with `legendPosition="none"`.
     */
    endLabelsVisible?: boolean;
  };

/** @schemaObject */
export type LineChartSchemaPoint = {
  x: ChartJsonXValue;
  y?: number | null;
};

/** @schemaObject */
export type LineChartSchemaSeries = {
  id: string;
  label: string;
  data: LineChartSchemaPoint[];
  color?: string;
  lineStyle?: 'solid' | 'dashed' | 'dotted';
};

export type LineChartSchemaProps = {
  /** Accessible label for the chart. Required for screen readers. */
  label: string;
  /** Optional description rendered below the label. */
  description?: string;
  /** Pixel height of the chart viewport. Default `280`. */
  height?: number;
  /** Configuration for the x-axis label and tick count. */
  xAxis?: ChartXAxisSchemaConfiguration;
  /** Configuration for the y-axis label and tick count. */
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
  /** Enable the default visual tooltip. Custom snippet tooltips are available in the TypeScript API. */
  tooltip?: boolean;
  /** Lines at fixed values or x positions. Dates are ISO 8601 strings. */
  referenceLines?: ChartReferenceLineSchema[];
  /** Labelled points on a series. */
  markers?: ChartMarkerSchema[];
  /** How the plot is explored. Default `point`. */
  interactionMode?: ChartInteractionMode;
  /** The chosen x value in `scrub` mode. */
  selectedX?: ChartJsonXValue;
  /** Label each line at its last point. Default `false`. */
  endLabelsVisible?: boolean;
  /** Custom class applied to the root element. */
  class?: string;
  /** Series to render as one or more connected line paths. */
  series: LineChartSchemaSeries[];
};
