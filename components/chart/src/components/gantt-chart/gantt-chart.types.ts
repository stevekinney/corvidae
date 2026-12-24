import type { HTMLAttributes } from 'svelte/elements';

import type {
  ChartDataTableVisibility,
  ChartSharedProps,
  GanttAxisConfiguration,
  GanttAxisSchemaConfiguration,
  GanttRow,
  GanttRowSchema,
} from '../chart.types.ts';

type GanttSharedProps = Omit<HTMLAttributes<HTMLElement>, 'class'> &
  Pick<
    ChartSharedProps,
    | 'label'
    | 'description'
    | 'loading'
    | 'loadingContent'
    | 'empty'
    | 'dataTableCaption'
    | 'dataTableVisibility'
    | 'tooltip'
    | 'class'
  >;

/** The properties of `GanttChart`. */
export type GanttChartProps = GanttSharedProps & {
  /** The rows, in drawing order. */
  rows: GanttRow[];
  /**
   * `elapsed` reads starts and ends as milliseconds and labels the axis from zero. `time` reads
   * them as instants and labels the axis in `timeZone`.
   */
  scale: 'elapsed' | 'time';
  /** The IANA time zone of the `time` scale. Default `UTC`. */
  timeZone?: string;
  /** The time axis: a title and a tick format. The axis always spans every bar. */
  xAxis?: GanttAxisConfiguration;
};

/** The JSON-safe subset of `GanttChart`'s properties. */
export type GanttChartSchemaProps = {
  /** Accessible label for the chart. Required for screen readers. */
  label: string;
  /** Optional description rendered below the label. */
  description?: string;
  /** The rows, in drawing order. */
  rows: GanttRowSchema[];
  /** `elapsed` for milliseconds from zero, `time` for ISO 8601 instants. */
  scale: 'elapsed' | 'time';
  /** The IANA time zone of the `time` scale. Default `UTC`. */
  timeZone?: string;
  /** The title of the time axis. */
  xAxis?: GanttAxisSchemaConfiguration;
  /** Whether the chart is in a loading state. Default `false`. */
  loading?: boolean;
  /** Custom data table caption; falls back to `label`. */
  dataTableCaption?: string;
  /** Controls data table visibility. Default `screen-reader-only`. */
  dataTableVisibility?: ChartDataTableVisibility;
  /** Show the default readout for the focused or hovered bar. On by default. */
  tooltip?: boolean;
  /** Custom class applied to the root element. */
  class?: string;
};
