/**
 * What a schedule's page says, worked out from what the engine and the Bureau say of the schedule,
 * with no DOM in it (COR-2018, the heading and the details card of `ScheduleDetail`): the sentence
 * under the heading, what Run now is called and why it is off, the rows of the details card, and
 * the input it sends. The words a row of the Schedules list
 * already says (the status word, the blockers, the agents, the workflow's name) come from
 * `scheduleRowOf`, so the list and the page never disagree about one schedule.
 */
import {
  describeScheduleFields,
  formatTimeZoneLabel,
  humanizeIdentifier,
  type ScheduleFieldSummary,
} from '@lostgradient/cinder';

import type { ScheduleSummary, WorkflowSummary } from '@lostgradient/weft';

import { SCHEDULE_COPY } from '~/src/application/copy/schedules.ts';
import { AGENT_RUN_TYPE, type ScheduleKind } from '~/src/lib/schedule-kinds.ts';
import type { WorkflowFileListing } from '~/src/lib/workflow-files.ts';
import { cadenceToScheduleValue, describeCadence } from './cadence.ts';
import { cadenceText } from './schedule-cadence-text.ts';
import { cadenceClause } from './schedule-presentation.ts';
import type { RowBlocker, ScheduleRow } from './schedule-row-model.ts';

/** The cadence as the end of the sentence under the heading: "every day at 3:00 AM (9:00 AM UTC)". */
export function sentenceCadence(schedule: ScheduleSummary, now: number): string {
  const text = cadenceText(schedule, now);
  // A cadence with no single clock time is said in `describeCadence`'s words, as the sentence always has.
  if (text.full === describeCadence(schedule)) return cadenceClause(schedule);
  return `${text.full.charAt(0).toLowerCase()}${text.full.slice(1)}`;
}

/** Whether nothing more will run, though the schedule is not paused (which its status says). */
export function hasNoNextRun(
  schedule: Pick<ScheduleSummary, 'nextFireAt'>,
  row: Pick<ScheduleRow, 'status'>,
): boolean {
  return row.status !== 'paused' && (row.status !== 'active' || schedule.nextFireAt === null);
}

/**
 * What Run now is called. While a run is going it says what pressing it does to that run, which
 * follows how the schedule handles overlapping runs: it starts beside it, waits for it or replaces
 * it. A schedule that skips an overlapping run is still "Run now" here: the page turns the button off
 * while it waits for that run ({@link runGoingReason}). A workflow's file is started directly, whatever its trigger says of
 * overlap.
 */
export function runNowLabel(
  overlap: ScheduleSummary['overlap'],
  kind: ScheduleKind['kind'],
  going: boolean,
): string {
  const { runNow, runNowWhileGoing } = SCHEDULE_COPY.detail;
  if (!going) return runNow;
  if (kind === 'workflow-file') return runNowWhileGoing.second;
  switch (overlap) {
    case 'allow':
      return runNowWhileGoing.second;
    case 'queue':
      return runNowWhileGoing.queue;
    case 'cancel-running':
      return runNowWhileGoing.replace;
    case 'skip':
      return runNow;
  }
}

/**
 * The line a JSON parser stopped at, from what it said: Chrome and Firefox name it ("line 12
 * column 3") or the position it stopped at ("at position 289"), which counts the lines before it.
 * A parser that names neither (Safari's) leaves it unsaid.
 */
export function lineOfParseError(message: string, text: string): number | undefined {
  const named = /\bline (\d+)\b/i.exec(message)?.[1];
  if (named !== undefined) return Number(named);
  const position = /\bposition (\d+)\b/i.exec(message)?.[1];
  if (position === undefined) return undefined;
  return text.slice(0, Number(position)).split('\n').length;
}

/** The line a workflow file's text stops parsing at, or `undefined` when it parses or the parser does not say. */
export function jsonProblemLine(text: string): number | undefined {
  try {
    JSON.parse(text);
    return undefined;
  } catch (error) {
    return error instanceof Error ? lineOfParseError(error.message, text) : undefined;
  }
}

/**
 * Where a workflow's file went wrong, as the blocker list says it: "order-refund.json, line 12",
 * or the type alone when no line is known.
 */
export function problemLocation(workflowType: string, line: number | undefined): string {
  return line === undefined ? workflowType : `${workflowType}.json, line ${String(line)}`;
}

/** The reason one blocker gives for Run now being off, in a sentence. */
function blockerReason(blocker: RowBlocker): string {
  switch (blocker.kind) {
    case 'cannot-load':
      return SCHEDULE_COPY.detail.runNowOff.cannotLoad(blocker.label);
    case 'deleted':
      return SCHEDULE_COPY.detail.runNowOff.deleted(blocker.workflowType);
    case 'provider':
      return SCHEDULE_COPY.detail.runNowOff.provider;
  }
}

/**
 * Why Run now is off, or `null` when it is on. A run cannot start while the workflow's file cannot
 * load or was deleted, or while no model provider is connected and an agent it runs needs a model;
 * a schedule on Assistant, which is scripted, is never held by a provider. Several reasons are said
 * in the order the row says them.
 */
export function runNowOffReason(row: Pick<ScheduleRow, 'allBlockers'>): string | null {
  if (row.allBlockers.length === 0) return null;
  return row.allBlockers.map(blockerReason).join(' ');
}

/**
 * Why Run now is off while a run is going, or `null` when a press would start or queue one. The
 * engine skips a press only for the schedule's own current run, so another run of it that is going
 * holds nothing. The runs list says when that run ends, sooner than the schedule stops naming it.
 */
export function runGoingReason(
  schedule: Pick<ScheduleSummary, 'overlap' | 'currentWorkflowId'>,
  kind: ScheduleKind['kind'],
  runs: readonly Pick<WorkflowSummary, 'id' | 'status'>[],
): string | null {
  if (schedule.overlap !== 'skip' || kind === 'workflow-file') return null;
  const current = runs.find((run) => run.id === schedule.currentWorkflowId);
  return current?.status === 'running' ? SCHEDULE_COPY.detail.runNowOff.going : null;
}

/** The rows of the When group: Repeats, At and Time zone, as the New schedule form words them. */
export function whenRows(schedule: ScheduleSummary): readonly ScheduleFieldSummary[] {
  return describeScheduleFields(cadenceToScheduleValue(schedule));
}

/**
 * The sentence under When that says the same time in the viewer's zone: "That is 3:00 AM in
 * Central time." It says nothing for a schedule with no clock time, or one whose own zone reads
 * the same clock as the viewer's: the cadence's words carry the viewer's reading in front of the
 * schedule's own in parentheses only when the two differ.
 */
export function viewerClockNote(schedule: ScheduleSummary, now: number): string | null {
  const own = / at (\d{1,2}:\d{2}\s[AP]M) \(/.exec(cadenceText(schedule, now).full)?.[1];
  if (own === undefined) return null;
  return SCHEDULE_COPY.detail.card.viewerClock(own, formatTimeZoneLabel(now, { style: 'long' }));
}

/** The fixed values a workflow file's trigger sends on every fire, or `undefined` when it sends none. */
export function triggerInput(
  file: WorkflowFileListing,
): Readonly<Record<string, unknown>> | undefined {
  const input: unknown = file.trigger?.['input'];
  return typeof input === 'object' && input !== null && !Array.isArray(input)
    ? Object.fromEntries(Object.entries(input))
    : undefined;
}

/**
 * Whether a schedule is defined by its workflow's file: the file's trigger fixes the values it
 * sends each time, so the file is the only place to change it. A trigger that sends no input is
 * a schedule made for the workflow, which Edit opens.
 */
export function isFileDefined(file: WorkflowFileListing): boolean {
  return triggerInput(file) !== undefined;
}

/** What each fire sends, as the details card shows it: the values as labelled fields, and as JSON. */
export type ScheduleInput = {
  readonly fields: readonly { readonly label: string; readonly value: string }[];
  /** The payload, for the JSON view and the copy button. */
  readonly payload: Readonly<Record<string, unknown>>;
};

function fieldText(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value === null || value === undefined) return '';
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  if (typeof value === 'number') return String(value);
  return JSON.stringify(value);
}

/**
 * The input a schedule sends, or `undefined` when the workflow has none to show: the message of a
 * chat the Bureau says the start of, and the fixed values of a workflow file's trigger.
 */
export function scheduleInput(
  schedule: Pick<ScheduleSummary, 'workflowType'>,
  message: string | undefined,
  file: WorkflowFileListing | undefined,
): ScheduleInput | undefined {
  if (schedule.workflowType === AGENT_RUN_TYPE) {
    if (message === undefined) return undefined;
    return {
      fields: [{ label: SCHEDULE_COPY.detail.card.messageLabel, value: message }],
      payload: { message },
    };
  }
  const values = file === undefined ? undefined : triggerInput(file);
  if (values === undefined) return undefined;
  return {
    fields: Object.entries(values).map(([key, value]) => ({
      label: humanizeIdentifier(key, { casing: 'sentence' }),
      value: fieldText(value),
    })),
    payload: values,
  };
}
