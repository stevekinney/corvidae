import type {
  GanttAxisConfiguration,
  GanttBar,
  GanttBarStatus,
  GanttRow,
} from '../../components/chart.types.ts';
import { chartResourceId } from './chart-model-utilities.ts';
import { createElapsedAxis, createTimeAxis, type GanttAxis } from './gantt-axis.ts';

/** The statuses in legend order, with the word each is read as. */
export const GANTT_STATUS_LABELS: ReadonlyMap<GanttBarStatus, string> = new Map([
  ['pending', 'Pending'],
  ['running', 'Running'],
  ['succeeded', 'Succeeded'],
  ['failed', 'Failed'],
  ['skipped', 'Skipped'],
]);

/** A date-time with its offset. Without one it would be read in the host's own time zone. */
const ISO_DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})$/;

export type GanttPlacedBar = {
  /** Unique in the chart: the row's id with the bar's. */
  targetId: string;
  label: string;
  rowLabel: string;
  status: GanttBarStatus;
  statusLabel: string;
  lane: number;
  /** Percentages of the track, from its inline start. */
  start: number;
  size: number;
  startText: string;
  endText: string;
};

export type GanttModel = {
  rows: Array<{ id: string; label: string; laneCount: number; bars: GanttPlacedBar[] }>;
  ticks: Array<{ value: number; position: number; label: string }>;
  /** Every bar, row by row and in start order within each. */
  bars: GanttPlacedBar[];
  statuses: GanttBarStatus[];
  empty: boolean;
};

type Span = { bar: GanttBar; start: number; end: number };

type GanttModelOptions = {
  rows: GanttRow[];
  scale: 'elapsed' | 'time';
  timeZone: string;
  xAxis?: GanttAxisConfiguration | undefined;
  /** The language the `time` scale writes its dates in. */
  locale?: string | undefined;
};

function fail(rule: string, detail: string): never {
  throw new Error(`[cinder/gantt-chart] rule=${rule} ${detail}`);
}

function readValue(value: unknown, scale: 'elapsed' | 'time'): number | undefined {
  if (scale === 'elapsed') {
    return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined;
  }
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? undefined : value.getTime();
  if (typeof value !== 'string' || !ISO_DATE_TIME.test(value)) return undefined;
  const instant = Date.parse(value);
  return Number.isNaN(instant) ? undefined : instant;
}

function readSpan(row: GanttRow, bar: GanttBar, scale: 'elapsed' | 'time'): Span {
  const name = `row="${row.id}" bar="${bar.id}" label="${bar.label}"`;
  if (!GANTT_STATUS_LABELS.has(bar.status)) {
    fail('unknown-status', `${name} status="${bar.status}": not a status the chart knows.`);
  }
  if (bar.end === undefined || bar.end === null) {
    fail('missing-end', `${name}: end is required. For work still running, pass the current time.`);
  }
  const expected =
    scale === 'elapsed'
      ? 'a finite number of milliseconds, zero or more'
      : 'a Date or an ISO 8601 date-time with an offset';
  const start = readValue(bar.start, scale);
  if (start === undefined) fail('invalid-start', `${name}: start must be ${expected}.`);
  const end = readValue(bar.end, scale);
  if (end === undefined) fail('invalid-end', `${name}: end must be ${expected}.`);
  if (end < start) fail('end-before-start', `${name}: the bar ends before it starts.`);
  return { bar, start, end };
}

/**
 * The lane of each span, in the same order. Spans are half-open, so one that starts where another
 * ends shares its lane. Two instants at one time would hide each other, so they do not.
 */
export function assignLanes(spans: ReadonlyArray<{ start: number; end: number }>): number[] {
  const lanes: Array<{ start: number; end: number }> = [];
  return spans.map((span) => {
    const instant = span.start === span.end;
    let lane = lanes.findIndex(
      (last) =>
        span.start >= last.end &&
        !(instant && last.start === last.end && last.start === span.start),
    );
    if (lane < 0) lane = lanes.length;
    lanes[lane] = span;
    return lane;
  });
}

function assertUnique(rule: string, kind: string, items: ReadonlyArray<{ id: string }>): void {
  const seen = new Set<string>();
  for (const { id } of items) {
    if (seen.has(id)) fail(rule, `${kind}="${id}": ids must be unique.`);
    seen.add(id);
  }
}

export function createGanttModel(options: GanttModelOptions): GanttModel {
  const { rows, scale, timeZone, xAxis, locale } = options;
  if (scale !== 'elapsed' && scale !== 'time') {
    fail('unknown-scale', `scale="${String(scale)}": expected "elapsed" or "time".`);
  }
  assertUnique('duplicate-row-id', 'row', rows);
  const read = rows.map((row) => {
    if (row.bars.length === 0) fail('empty-row', `row="${row.id}": a row holds one or more bars.`);
    assertUnique('duplicate-bar-id', 'bar', row.bars);
    // Array sorting is stable, so bars with the same times keep the caller's order.
    const spans = row.bars
      .map((bar) => readSpan(row, bar, scale))
      .sort((first, second) => first.start - second.start || first.end - second.end);
    return { row, spans };
  });
  const values = read.flatMap(({ spans }) => spans.flatMap(({ start, end }) => [start, end]));
  const model: GanttModel = {
    rows: [],
    ticks: [],
    bars: [],
    statuses: [],
    empty: rows.length === 0,
  };
  if (model.empty) return model;

  let first = values[0]!;
  let last = values[0]!;
  for (const value of values) {
    if (value < first) first = value;
    if (value > last) last = value;
  }
  let axis: GanttAxis;
  try {
    axis =
      scale === 'elapsed'
        ? createElapsedAxis(last)
        : createTimeAxis(first, last, timeZone, values, locale);
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
    fail('invalid-time-zone', `timeZone="${timeZone}": ${error.message}`);
  }
  const span = axis.maximum - axis.minimum;
  const position = (value: number): number => ((value - axis.minimum) / span) * 100;
  model.ticks = axis.ticks.map(({ value, label }, index) => ({
    value,
    position: position(value),
    label: xAxis?.format
      ? xAxis.format(scale === 'time' ? new Date(value) : value, { index })
      : label,
  }));
  for (const { row, spans } of read) {
    const lanes = assignLanes(spans);
    const bars = spans.map(({ bar, start, end }, index): GanttPlacedBar => ({
      targetId: chartResourceId(row.id, 'bar', bar.id),
      label: bar.label,
      rowLabel: row.label,
      status: bar.status,
      statusLabel: GANTT_STATUS_LABELS.get(bar.status)!,
      lane: lanes[index]!,
      start: position(start),
      size: position(end) - position(start),
      startText: axis.formatValue(start),
      endText: axis.formatValue(end),
    }));
    model.rows.push({ id: row.id, label: row.label, laneCount: Math.max(...lanes) + 1, bars });
    model.bars.push(...bars);
  }
  const used = new Set(model.bars.map((bar) => bar.status));
  model.statuses = [...GANTT_STATUS_LABELS.keys()].filter((status) => used.has(status));
  return model;
}
