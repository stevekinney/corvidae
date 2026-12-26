/**
 * What happened in a run, in order (rows 55s, 06b and 06f): when it started and what set it going,
 * each tool call with how long after the start it was made and how long it ran, what the run asked
 * a person (an approval or a question) and what it does once that is answered, and, for a run that
 * has not replied, that the reply is not there yet. The calls are the run's rows of the chat
 * thread it belongs to (`run-tool-calls.ts`); a row carries the time it was written, and a call's
 * result row records the start and end of the call when the Bureau knew them.
 *
 * Pure: the page reads the thread, and this turns its rows into the entries the section draws.
 */
import { z } from 'zod';

import { RUN_DETAIL_COPY } from '~/src/application/copy/runs.ts';
import { clockTime, clockTimeWithSeconds } from '~/src/lib/format/clock.ts';
import { keyInput, recordedTiming, toolDisplayName } from '~/src/routes/chat/tool-activity.ts';
import { tookWords } from './run-durations.ts';
import { callIdsOfRun, refundNotIssued, toolCallsOfRun } from './run-tool-calls.ts';

/** Where an entry stands: it happened, it is what the run is on now, or it is still to come. */
export type HappenedState = 'done' | 'current' | 'pending';

/** One entry of what happened. */
export type HappenedEntry = {
  /** Distinguishes the entry among the others. */
  readonly key: string;
  /** What happened, in a line. */
  readonly title: string;
  /** How long after the run started it happened, in milliseconds; absent when no time is known. */
  readonly offsetMilliseconds?: number | undefined;
  /** A second, muted line. */
  readonly detail?: string | undefined;
  readonly state: HappenedState;
};

/** A recorded progress milestone a generator attaches to its completed assistant row. */
type RunPhase = {
  /** Stable among repeated phase names and assistant rows of the same run. */
  readonly key: string;
  readonly id: string;
  readonly title: string;
  readonly detail: string;
  readonly offsetMilliseconds: number;
};

/** What the entries are made from. */
export type HappenedInput = {
  readonly runId: string;
  /** The AG-UI messages of the chat thread the run belongs to. */
  readonly messages: readonly unknown[];
  /** When the run started, in epoch milliseconds. */
  readonly startedAt: number;
  /** What started the run, when its durable origin names it more precisely than a chat message. */
  readonly startedDetail?: string | undefined;
  /** What the run waits on a person for, if it does. */
  readonly waiting: 'answer' | 'approval' | null;
  /** Whether the run is over, so nothing is still to come. */
  readonly over: boolean;
  /** The IANA zone the clock is written in; defaults to the viewer's. */
  readonly zone?: string | undefined;
  /**
   * The principal whose decisions read as "you" in a decided approval. Absent, every recorded
   * decision is read as the viewer's own, which is who decides on this page.
   */
  readonly owner?: string | undefined;
  /**
   * A goal's attempt whose agent has finished and whose result is being checked (row 56j): the run
   * is not done until the check says so, so the timeline ends on the check and not on Done.
   */
  readonly checking?: { readonly goal: string; readonly attempt: number } | undefined;
  /** How the run ended and when (epoch milliseconds), for a run that is over: the last entry says it. */
  readonly ended?:
    { readonly outcome: 'done' | 'failed' | 'canceled'; readonly at: number } | undefined;
};

const timeOf = z.string().optional();
const userRow = z.object({ id: z.string(), role: z.literal('user'), createdAt: timeOf });
const assistantRow = z.object({
  id: z.string(),
  role: z.literal('assistant'),
  createdAt: timeOf,
  content: z.unknown().optional(),
  toolCalls: z.array(z.object({ id: z.string() })).optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
});

const runPhaseSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  detail: z.string().min(1),
  offsetMilliseconds: z.number().nonnegative(),
});

function phasesOfRun(runId: string, messages: readonly unknown[]): readonly RunPhase[] {
  const phases: RunPhase[] = [];
  for (const message of messages) {
    const assistant = assistantRow.safeParse(message);
    if (!assistant.success || !assistant.data.id.startsWith(`${runId}:`)) continue;
    const parsed = z
      .array(runPhaseSchema)
      .safeParse(assistant.data.metadata?.['interborough:runPhases']);
    if (!parsed.success) continue;
    parsed.data.forEach((phase, index) => {
      phases.push({ ...phase, key: `phase:${assistant.data.id}:${phase.id}:${index}` });
    });
  }
  return phases.sort((left, right) => left.offsetMilliseconds - right.offsetMilliseconds);
}
const toolRow = z.object({
  id: z.string(),
  role: z.literal('tool'),
  toolCallId: z.string(),
  createdAt: timeOf,
  metadata: z.record(z.string(), z.unknown()).optional(),
});

/** A time written as text, as epoch milliseconds, or `undefined` when it is not a date. */
function epochOf(text: string | undefined): number | undefined {
  if (text === undefined) return undefined;
  const parsed = Date.parse(text);
  return Number.isFinite(parsed) ? parsed : undefined;
}

/** When each call started and how long it ran, and when the message that started the run was sent. */
function timesOfThread(
  runId: string,
  messages: readonly unknown[],
): {
  readonly callStarts: ReadonlyMap<string, number>;
  /** When each call was asked for, before an approval moved its start to when it ran. */
  readonly callAsked: ReadonlyMap<string, number>;
  readonly callDurations: ReadonlyMap<string, number>;
  readonly messageInAt: number | undefined;
} {
  const callStarts = new Map<string, number>();
  const callAsked = new Map<string, number>();
  const callDurations = new Map<string, number>();
  // A call's outcome may be written by the continuation run an approval starts (row 56l).
  const ownCalls = callIdsOfRun(runId, messages);
  let lastUserAt: number | undefined;
  let messageInAt: number | undefined;
  let seenRun = false;
  for (const message of messages) {
    const user = userRow.safeParse(message);
    if (user.success) {
      lastUserAt = seenRun ? lastUserAt : epochOf(user.data.createdAt);
      continue;
    }
    const assistant = assistantRow.safeParse(message);
    if (assistant.success && assistant.data.id.startsWith(`${runId}:`)) {
      if (!seenRun) messageInAt = lastUserAt;
      seenRun = true;
      const wrote = epochOf(assistant.data.createdAt);
      for (const call of assistant.data.toolCalls ?? []) {
        if (wrote === undefined) continue;
        callStarts.set(call.id, wrote);
        callAsked.set(call.id, wrote);
      }
      continue;
    }
    const tool = toolRow.safeParse(message);
    if (
      tool.success &&
      (tool.data.id.startsWith(`${runId}:`) || ownCalls.has(tool.data.toolCallId))
    ) {
      const timing = recordedTiming(tool.data.metadata);
      if (timing === undefined) continue;
      callStarts.set(tool.data.toolCallId, timing.startedAt);
      callDurations.set(tool.data.toolCallId, timing.endedAt - timing.startedAt);
    }
  }
  return { callStarts, callAsked, callDurations, messageInAt };
}

/**
 * When the run's last assistant row with text was written, or `undefined` when it wrote none: the
 * reply a person reads in the chat (rows 54h, 56o, 56q). A run whose chat ends on a tool outcome
 * has no reply, and its timeline says none.
 */
function lastReplyAt(runId: string, messages: readonly unknown[]): number | null | undefined {
  let found: number | null | undefined;
  for (const message of messages) {
    const assistant = assistantRow.safeParse(message);
    if (!assistant.success || !assistant.data.id.startsWith(`${runId}:`)) continue;
    const content = assistant.data.content;
    if (typeof content !== 'string' || content.trim() === '') continue;
    found = epochOf(assistant.data.createdAt) ?? null;
  }
  return found;
}

/** The offset of an instant from the run's start, or `undefined` when it is not known or is before it. */
function offsetOf(at: number | undefined, startedAt: number): number | undefined {
  return at === undefined || at < startedAt ? undefined : at - startedAt;
}

/**
 * What happened in the run, in order. The first entry is always the start.
 *
 * Bureau persists the run's assistant and tool rows, including tool timings. A generator can
 * attach completed progress phases to its committed assistant row, which this view renders as
 * recorded work rather than inferring prose work from a terminal state. A cancellation must not
 * create an inferred drafting entry.
 */
export function happenedOfRun(input: HappenedInput): HappenedEntry[] {
  const copy = RUN_DETAIL_COPY.happened;
  const { startedAt, startedDetail, waiting, over, zone } = input;
  const times = timesOfThread(input.runId, input.messages);
  const calls = toolCallsOfRun(input.runId, input.messages);
  const endOffset =
    input.over && input.ended !== undefined ? offsetOf(input.ended.at, startedAt) : undefined;
  const phases = phasesOfRun(input.runId, input.messages).filter(
    (phase) => endOffset === undefined || phase.offsetMilliseconds <= endOffset,
  );

  const entries: HappenedEntry[] = [
    {
      key: 'started',
      // To the second, so the offsets after it add up (rows 55s, 06b, 06f: "Started 10:42:11 AM").
      title: copy.started(clockTimeWithSeconds(startedAt, zone)),
      detail:
        startedDetail ??
        (input.checking !== undefined
          ? copy.attemptBegan(input.checking.goal, input.checking.attempt)
          : times.messageInAt === undefined
            ? undefined
            : copy.startedByMessage(clockTime(times.messageInAt, zone))),
      state: 'done',
    },
  ];

  const activity: HappenedEntry[] = phases.map((phase) => ({
    key: phase.key,
    title: phase.title,
    detail: phase.detail,
    offsetMilliseconds: phase.offsetMilliseconds,
    state: 'done',
  }));

  let askedApproval = false;
  for (const call of calls) {
    const offsetMilliseconds = offsetOf(times.callStarts.get(call.callId), startedAt);
    if (call.state === 'needs-you') {
      askedApproval = true;
      activity.push({
        key: `call:${call.callId}`,
        title: copy.askedApproval,
        offsetMilliseconds,
        detail: copy.waitingForApproval,
        state: 'current',
      });
      continue;
    }
    const decision = call.decision;
    const decidedWords =
      decision === undefined
        ? undefined
        : copy.decided(
            decision.outcome,
            input.owner === undefined || decision.decidedBy === input.owner
              ? RUN_DETAIL_COPY.happened.you
              : decision.decidedBy,
            decision.decisionSurface === 'reviews' ? RUN_DETAIL_COPY.happened.reviews : undefined,
            clockTime(decision.decidedAt, zone),
          );
    const decidedEntry =
      decision === undefined || decidedWords === undefined
        ? undefined
        : ({
            key: `decided:${call.callId}`,
            title: decision.outcome === 'approved' ? copy.approvedTitle : copy.deniedTitle,
            offsetMilliseconds: offsetOf(decision.decidedAt, startedAt),
            detail:
              decision.reason === undefined
                ? decidedWords
                : `${decidedWords}. ${copy.yourNote(decision.reason)}`,
            state: 'done',
          } satisfies HappenedEntry);
    if (decision?.outcome === 'denied' && decidedEntry !== undefined) {
      // A refusal ran nothing: the entries are the ask, and what the person answered.
      activity.push(
        {
          key: `call:${call.callId}`,
          title: copy.askedApproval,
          offsetMilliseconds,
          detail: decision.asked,
          state: 'done',
        },
        decidedEntry,
      );
      continue;
    }
    const name = toolDisplayName(call.name);
    const subject = keyInput(call.arguments);
    const duration = times.callDurations.get(call.callId);
    if (decidedEntry !== undefined) {
      // An approved call reads as it happened: asked first, then answered, then run (row 56l).
      if (decision?.asked !== undefined) {
        activity.push({
          key: `asked:${call.callId}`,
          title: copy.askedApproval,
          offsetMilliseconds: offsetOf(times.callAsked.get(call.callId), startedAt),
          detail: decision.asked,
          state: 'done',
        });
      }
      activity.push(decidedEntry);
    }
    const ran =
      duration === undefined
        ? decidedEntry === undefined
          ? undefined
          : copy.usedTool(name)
        : copy.ranIn(name, tookWords(duration));
    // What an approved call answered is its caption: the person did not see it run.
    const said =
      call.state === 'done' && decidedEntry !== undefined
        ? call.summary.trim().replace(/\.+$/, '')
        : '';
    activity.push({
      key: `call:${call.callId}`,
      title: subject === '' ? name : `${name} ${subject}`,
      offsetMilliseconds,
      detail: ran === undefined ? undefined : said === '' ? ran : `${ran}. ${said}`,
      state: call.state === 'running' ? 'current' : 'done',
    });
  }

  activity.sort(
    (left, right) =>
      (left.offsetMilliseconds ?? Number.POSITIVE_INFINITY) -
      (right.offsetMilliseconds ?? Number.POSITIVE_INFINITY),
  );
  entries.push(...activity);

  if (waiting === 'approval' && !askedApproval) {
    entries.push({
      key: 'asked',
      title: copy.askedApproval,
      detail: copy.waitingForApproval,
      state: 'current',
    });
  } else if (waiting === 'answer') {
    entries.push({
      key: 'asked',
      title: copy.askedAnswer,
      detail: copy.waitingForAnswer,
      state: 'current',
    });
  }

  if (waiting !== null) {
    entries.push({
      key: 'next',
      title: copy.nextSteps,
      detail: waiting === 'approval' ? copy.nextApprovalWords : copy.nextAnswerWords,
      state: 'pending',
    });
  } else if (!over) {
    entries.push({ key: 'replied', title: copy.replied, detail: copy.notRun, state: 'pending' });
  }
  // A run that finished and wrote a reply says so before it says Done (rows 54h, 56o, 56q).
  if (over && input.ended?.outcome === 'done') {
    const repliedAt = lastReplyAt(input.runId, input.messages);
    if (repliedAt !== undefined) {
      entries.push({
        key: 'replied',
        title: copy.replied,
        offsetMilliseconds: offsetOf(repliedAt ?? undefined, startedAt),
        detail: copy.repliedDelivered,
        state: 'done',
      });
    }
  }
  // A goal's attempt whose agent has finished is not done until its check says so (row 56j).
  if (over && input.checking !== undefined) {
    entries.push({
      key: 'checking',
      title: copy.checkingTheResult,
      detail: copy.checkingDetail,
      state: 'current',
    });
    return entries;
  }
  // A run that is over ends on how it ended, so the sequence never stops at "Started".
  if (over && input.ended !== undefined) {
    // A decision recorded after the run's last update (an approval written into a settled run's
    // chat) still comes before Done: the run is not done earlier than what it records (row 56l).
    const recordedUntil = Math.max(0, ...entries.map((entry) => entry.offsetMilliseconds ?? 0));
    const endOffsetMilliseconds = offsetOf(input.ended.at, startedAt);
    const offsetMilliseconds =
      endOffsetMilliseconds === undefined
        ? undefined
        : Math.max(endOffsetMilliseconds, recordedUntil);
    if (input.ended.outcome === 'done' && refundNotIssued(calls)) {
      // A denied refund finished the run but not its task, so it is never a plain Done (54k, 56q).
      entries.push({
        key: 'ended',
        title: copy.doneRefundNotIssued,
        offsetMilliseconds,
        detail: copy.finishedWithoutRefund,
        state: 'done',
      });
      return entries;
    }
    const failedCalls = calls.filter(
      (call) => call.state === 'failed' && call.decision?.outcome !== 'denied',
    ).length;
    entries.push({
      key: 'ended',
      title: copy.ended[input.ended.outcome](
        clockTime(
          offsetMilliseconds === undefined ? input.ended.at : startedAt + offsetMilliseconds,
          zone,
        ),
      ),
      offsetMilliseconds,
      detail:
        input.ended.outcome !== 'done'
          ? undefined
          : failedCalls > 0
            ? copy.finishedWithFailedCalls(failedCalls)
            : copy.finishedWithoutErrors,
      state: 'done',
    });
  }
  return entries;
}
