/**
 * The builder's read-back: the whole workflow in one plain-words sentence, what starts it and then
 * each step, as the footer says it (board PageWorkflowBuilder): "On weekdays at 9:00 AM CST, ask
 * Assistant to summarize what happened yesterday, wait for a person to review it, then wait 15
 * minutes." A step the builder cannot read is said as one it cannot describe, never dropped.
 */
import { humanizeIdentifier } from '@lostgradient/cinder';

import { WORKFLOW_COPY } from '~/src/application/copy/workflows.ts';
import { agentLabel } from '~/src/lib/agent-label.ts';
import type {
  BuilderStep,
  BuilderTrigger,
  DurationView,
  WaitParts,
  WaitUnit,
} from './workflow-builder-model.ts';

/** What the read-back needs besides the file: how agents are named, and the clock. */
export interface ReadBackOptions {
  /**
   * The name a person reads for an agent's identifier ("Tool runner" for `tool-runner`). Defaults
   * to the identifier in words.
   */
  readonly agentName?: (identifier: string) => string;
  /** The name a person reads for an activity (its catalog `title`). Defaults to its `id` in words. */
  readonly activityName?: (identifier: string) => string;
  /** The name a person reads for a code workflow (its listed `title`). Defaults to its `id` in words. */
  readonly workflowName?: (identifier: string) => string;
  /** The instant whose zone abbreviation a schedule names (CST in winter, CDT in summer). Defaults to now. */
  readonly now?: number;
  /**
   * Whether the person can start the workflow themselves: it is a saved workflow, not a new one,
   * and not paused. A sentence whose trigger starts it on its own then says they can too (row 65j).
   */
  readonly canStart?: boolean;
}

const copy = WORKFLOW_COPY.builder.readBack;

const WEEKDAYS = [
  'Sunday',
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
  'Sunday',
] as const;

/** The unit an interval letter counts, as `{ one, many }`. */
const INTERVAL_UNITS: Readonly<Record<string, { one: string; many: string }>> = {
  s: { one: 'second', many: 'seconds' },
  m: { one: 'minute', many: 'minutes' },
  h: { one: 'hour', many: 'hours' },
  d: { one: 'day', many: 'days' },
};

const UNIT_WORDS: Readonly<Record<WaitUnit, { one: string; many: string }>> = {
  seconds: { one: 'second', many: 'seconds' },
  minutes: { one: 'minute', many: 'minutes' },
  hours: { one: 'hour', many: 'hours' },
  days: { one: 'day', many: 'days' },
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The zone's short name at `now` ("CST"), or the zone itself where the runtime does not know it. */
function zoneAbbreviation(zone: string, now: number): string {
  try {
    return (
      new Intl.DateTimeFormat('en-US', { timeZone: zone, timeZoneName: 'short' })
        .formatToParts(now)
        .find((part) => part.type === 'timeZoneName')?.value ?? zone
    );
  } catch {
    return zone;
  }
}

/** An hour and a minute on a twelve-hour clock: "9:00 AM". */
function clockOf(hour: number, minute: number): string {
  const twelve = hour % 12 === 0 ? 12 : hour % 12;
  return `${String(twelve)}:${String(minute).padStart(2, '0')}\u00a0${hour < 12 ? 'AM' : 'PM'}`;
}

/**
 * A cron spec in words, for the shapes a person sets in the builder: every day, weekdays, weekends
 * or one weekday, at one time, in the trigger's zone (UTC when it names none, as Bureau runs it).
 */
function cronPhrase(spec: string, zone: string, now: number): string | undefined {
  const fields = spec.trim().split(/\s+/);
  if (fields.length !== 5) return undefined;
  const [minute, hour, day, month, weekday] = fields;
  if (!/^\d{1,2}$/.test(minute ?? '') || !/^\d{1,2}$/.test(hour ?? '')) return undefined;
  if (day !== '*' || month !== '*') return undefined;
  const hours = Number(hour);
  const minutes = Number(minute);
  if (hours > 23 || minutes > 59) return undefined;
  const at = `${clockOf(hours, minutes)} ${zoneAbbreviation(zone, now)}`;
  if (weekday === '*') return copy.everyDay(at);
  if (weekday === '1-5') return copy.weekdays(at);
  if (weekday === '0,6' || weekday === '6,0') return copy.weekends(at);
  if (/^[0-7]$/.test(weekday ?? '')) return copy.weekly(WEEKDAYS[Number(weekday)] ?? '', at);
  return undefined;
}

/** An interval spec in words: "Every hour", "Every 15 minutes". */
function intervalPhrase(spec: string): string | undefined {
  const match = /^(\d+)\s*(s|m|h|d)$/.exec(spec.trim());
  const unit = match === null ? undefined : INTERVAL_UNITS[match[2] ?? ''];
  if (match === null || unit === undefined) return undefined;
  const count = Number(match[1]);
  return copy.every(count === 1 ? unit.one : `${String(count)} ${unit.many}`);
}

function schedulePhrase(spec: string, rawTrigger: unknown, now: number): string {
  if (spec.trim() === '') return copy.anySchedule;
  const zone =
    isRecord(rawTrigger) && typeof rawTrigger['timezone'] === 'string'
      ? rawTrigger['timezone']
      : 'UTC';
  return cronPhrase(spec, zone, now) ?? intervalPhrase(spec) ?? copy.onSchedule(spec);
}

/** What starts the workflow, as the sentence opens: "On weekdays at 9:00 AM CST". */
function leadOf(rawTrigger: unknown, trigger: BuilderTrigger | null, now: number): string {
  switch (trigger?.kind) {
    case 'manual':
      return copy.manual;
    case 'schedule':
      return schedulePhrase(trigger.spec, rawTrigger, now);
    case 'signal':
      return trigger.name === '' ? copy.anySignal : copy.signal(trigger.name);
    case 'contributed':
      return copy.contributed(trigger.id);
    default:
      return '';
  }
}

/** A message as the task in "ask Assistant to …": its first letter lowered, its last stop dropped. */
function taskOf(message: string): string {
  const trimmed = message.trim().replace(/[.!?]+$/, '');
  if (trimmed === '') return '';
  const second = trimmed.charAt(1);
  // "API keys" keeps its capitals; "Summarize" reads "summarize".
  return second !== '' && second === second.toUpperCase() && second !== second.toLowerCase()
    ? trimmed
    : `${trimmed.charAt(0).toLowerCase()}${trimmed.slice(1)}`;
}

/** How long a wait lasts in words: "15 minutes", "5000 ms", or the duration as written. */
function durationWords(step: {
  readonly duration: string;
  readonly parts: WaitParts | null;
}): string {
  if (step.parts !== null) {
    // An empty "For" is written as its unit's letter alone, which says no length yet.
    if (step.parts.amount === '') return '';
    const words = UNIT_WORDS[step.parts.unit];
    return `${step.parts.amount} ${step.parts.amount === '1' ? words.one : words.many}`;
  }
  return /^\d+$/.test(step.duration) ? `${step.duration} ms` : step.duration;
}

/** The words that say a person's review waits, with its limit when it has one. */
function reviewPhrase(timeout: DurationView | null): string {
  const limit = timeout === null ? '' : durationWords(timeout);
  return limit === '' ? copy.person : copy.personWithin(limit);
}

/** The words that say a signal is waited for, with its limit when it has one. */
function signalPhrase(signal: string, timeout: DurationView | null): string {
  const limit = timeout === null ? '' : durationWords(timeout);
  if (limit === '') return signal === '' ? copy.anySignalWait : copy.waitForSignal(signal);
  return signal === '' ? copy.anySignalWithin(limit) : copy.signalWithin(signal, limit);
}

/**
 * A step's name as a clause of the sentence: its first word in lower case when it is an ordinary
 * capitalized word ("Find" reads "find"), and as written when it is a name ("GitHub", "API").
 */
function asClause(title: string): string {
  const [first = '', ...rest] = title.split(' ');
  const ordinary = /^\p{Lu}\p{Ll}*$/u.test(first);
  return ordinary ? [first.toLocaleLowerCase(), ...rest].join(' ') : title;
}

/** What a step reads as in its own words. A control-flow step is one clause that never says what it holds. */
function stepPhrase(step: BuilderStep, names: ReadBackNames): string {
  switch (step.kind) {
    case 'agent':
      // A step the file names reads as its name: "find the last release" (row 65j).
      if (step.title.trim() !== '') return asClause(step.title.trim());
      return copy.ask(
        step.agent === '' ? copy.anAgent : names.agentName(step.agent),
        taskOf(step.message),
      );
    case 'person':
      return reviewPhrase(step.timeout);
    case 'signal':
      return signalPhrase(step.signal, step.timeout);
    case 'wait':
      return copy.wait(durationWords(step));
    case 'activity':
      return copy.runActivity(names.activityName(step.handler));
    case 'workflow':
      return step.workflow === ''
        ? copy.anyWorkflow
        : copy.runWorkflow(names.workflowName(step.workflow));
    case 'branch':
      return copy.choosePath(step.on, step.cases.length);
    case 'parallel':
      return copy.sideBySide(step.branches.length);
    case 'map':
      return copy.repeat(step.steps.length, step.over);
    case 'other':
      return copy.other;
  }
}

/** How a step's names read: agents, activities and workflows by their titles. */
interface ReadBackNames {
  readonly agentName: (identifier: string) => string;
  readonly activityName: (identifier: string) => string;
  readonly workflowName: (identifier: string) => string;
}

/**
 * The read-back sentence for a file's trigger (as written, and as the builder reads it) and its
 * steps. With no steps, or with an agent step still empty, it says what to do first instead.
 */
export function readBackOf(
  rawTrigger: unknown,
  trigger: BuilderTrigger | null,
  steps: readonly BuilderStep[],
  options: ReadBackOptions = {},
): string {
  if (steps.length === 0) return copy.noSteps;
  const unfilled = steps.findIndex(
    (step) => step.kind === 'agent' && step.agent === '' && step.message.trim() === '',
  );
  if (unfilled !== -1) return copy.fillIn(unfilled + 1);
  const inWords = (identifier: string) => humanizeIdentifier(identifier, { casing: 'sentence' });
  const names: ReadBackNames = {
    agentName: options.agentName ?? ((identifier) => agentLabel(identifier, undefined)),
    activityName: options.activityName ?? inWords,
    workflowName: options.workflowName ?? inWords,
  };
  const now = options.now ?? Date.now();
  const phrases = steps.map((step, index) => {
    const phrase = stepPhrase(step, names);
    const last = index > 0 && index === steps.length - 1;
    // A manual start reads "Run it when you press Start run, then ask …".
    const afterManual = index === 0 && trigger?.kind === 'manual';
    return last || afterManual ? `${copy.next} ${phrase}` : phrase;
  });
  const sentence = [leadOf(rawTrigger, trigger, now), ...phrases]
    .filter((part) => part !== '')
    .join(', ');
  const said = `${sentence.charAt(0).toUpperCase()}${sentence.slice(1)}.`;
  // A trigger that starts it on its own leaves a person able to start a saved workflow too, which
  // the sentence then says (row 65j); a new one has nothing to start yet (rows 64r, 65m), and a
  // manual start already says how.
  const startsItself = trigger !== null && trigger.kind !== 'manual';
  return startsItself && options.canStart === true ? `${said} ${copy.startItYourself}` : said;
}
