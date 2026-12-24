import GanttChart from './gantt-chart.svelte';

export default GanttChart;
export type {
  GanttAxisConfiguration,
  GanttAxisSchemaConfiguration,
  GanttBar,
  GanttBarSchema,
  GanttBarStatus,
  GanttRow,
  GanttRowSchema,
  GanttValue,
} from '../chart.types.ts';
export type { GanttChartProps, GanttChartSchemaProps } from './gantt-chart.types.ts';
export { GanttChart };
