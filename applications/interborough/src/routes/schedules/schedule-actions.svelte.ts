/**
 * Pause, resume, skip a run or undo the skip, run now, and cancel for the schedules list and a schedule's page, sharing one way of
 * answering a write that did not go through. Called while a component initialises, because it
 * creates mutations.
 *
 * A write that named a revision or a hash that is no longer current is refused, and nothing is
 * written. That is not a failure of the person's: the page says the schedule changed since it was
 * loaded, reloads it, and leaves the next move to them. A workflow file's write that reached the
 * file but that the engine could not follow is the same kind of answer. Anything else is a toast.
 */
import { createMutation, useQueryClient } from '@tanstack/svelte-query';

import { SCHEDULE_COPY } from '~/src/application/copy/schedules.ts';
import { dismissToast, showFault } from '~/src/application/toast-host.svelte';
import { agentFaultOf } from '~/src/lib/agent-definitions.ts';
import type { RunNowOutcome } from '~/src/lib/bureau-schedules.ts';
import { getClient } from '~/src/lib/client.ts';
import { faultTreatment } from '~/src/lib/faults.ts';
import { isApplyFailure } from '~/src/lib/workflow-files.ts';
import {
  cancelTarget,
  continueInNewChat,
  pauseTarget,
  resumeTarget,
  runNowTarget,
  skipNextTarget,
  StaleScheduleError,
  unskipTarget,
  type ContinuingTarget,
  type ScheduleTarget,
} from './schedule-writes.ts';

/** What the page says after a write that was refused for being stale, or applied late. */
export type ScheduleNotice = {
  readonly kind: 'stale' | 'unapplied';
  readonly scheduleId: string;
};

export function createScheduleActions(
  options: {
    /** Told what a run now did, so the page can say so and link to the run. */
    readonly onRunNow?: (outcome: RunNowOutcome, target: ScheduleTarget) => void;
    /** Told once a schedule goes on in a new chat and the page has read it again. */
    readonly onNewChat?: () => void;
  } = {},
) {
  const client = getClient();
  const queryClient = useQueryClient();
  let notice = $state<ScheduleNotice | null>(null);

  /** The toast that said the last write was refused, which stays on screen until it is dismissed. */
  let refusal: string | undefined;

  /** What the last write was answered goes when the next one starts, so a page says one thing. */
  function startOver(): void {
    notice = null;
    if (refusal !== undefined) dismissToast(refusal);
    refusal = undefined;
  }

  /** Reads every schedule query again: the list, the page, its runs, and what the Bureau knows. */
  function reload(): void {
    void queryClient.invalidateQueries({ queryKey: ['schedules'] });
  }

  function answer(error: unknown, target: ScheduleTarget, title: string): void {
    if (isApplyFailure(error)) {
      notice = { kind: 'unapplied', scheduleId: target.schedule.id };
      reload();
      return;
    }
    if (error instanceof StaleScheduleError || agentFaultOf(error).kind === 'stale') {
      notice = { kind: 'stale', scheduleId: target.schedule.id };
      reload();
      return;
    }
    refusal = showFault({
      ...faultTreatment(error),
      message: `${title}. ${faultTreatment(error).message}`,
    });
  }

  function writer(write: typeof pauseTarget, title: string) {
    return createMutation(() => ({
      mutationFn: (target: ScheduleTarget) => write(client, target),
      onMutate: startOver,
      onSuccess: reload,
      onError: (error: unknown, target: ScheduleTarget) => answer(error, target, title),
    }));
  }

  const pause = writer(pauseTarget, SCHEDULE_COPY.pauseFailed);
  const resume = writer(resumeTarget, SCHEDULE_COPY.resumeFailed);
  const cancel = writer(cancelTarget, SCHEDULE_COPY.cancelFailed);
  const newChat = createMutation(() => ({
    mutationFn: (target: ContinuingTarget) => continueInNewChat(target),
    onMutate: startOver,
    // It is pending until the page has read the schedule again, so its button stays as it is until
    // the reason it stands beside goes.
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['schedules'] });
      options.onNewChat?.();
    },
    onError: (error: unknown, target: ContinuingTarget) =>
      answer(error, target, SCHEDULE_COPY.newChatFailed),
  }));
  /**
   * A skip, or its undoing, names the run the person saw, which the server compares inside its own
   * write.
   */
  function occurrenceWriter(write: typeof skipNextTarget, title: string) {
    return createMutation(() => ({
      mutationFn: ({ target, occurrence }: { target: ScheduleTarget; occurrence: number }) =>
        write(client, target, occurrence),
      onMutate: startOver,
      onSuccess: reload,
      onError: (error: unknown, { target }: { target: ScheduleTarget; occurrence: number }) =>
        answer(error, target, title),
    }));
  }

  const skip = occurrenceWriter(skipNextTarget, SCHEDULE_COPY.skipFailed);
  const unskip = occurrenceWriter(unskipTarget, SCHEDULE_COPY.unskipFailed);
  const runNow = createMutation(() => ({
    mutationFn: (target: ScheduleTarget) => runNowTarget(client, target),
    onMutate: startOver,
    onSuccess: (outcome: RunNowOutcome, target: ScheduleTarget) => {
      options.onRunNow?.(outcome, target);
      reload();
    },
    onError: (error: unknown, target: ScheduleTarget) =>
      answer(error, target, SCHEDULE_COPY.runNowFailed),
  }));

  return {
    pause,
    resume,
    cancel,
    newChat,
    skip,
    unskip,
    runNow,
    get notice(): ScheduleNotice | null {
      return notice;
    },
    dismiss(): void {
      notice = null;
    },
    get busy(): boolean {
      return (
        pause.isPending ||
        resume.isPending ||
        cancel.isPending ||
        newChat.isPending ||
        skip.isPending ||
        unskip.isPending ||
        runNow.isPending
      );
    },
  };
}
