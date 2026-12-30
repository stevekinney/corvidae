/**
 * What an A2A caller sees of a task on a Bureau with `BureauOptions.approvalAuthority`.
 *
 * Someone other than the caller answers the task's approvals, so an approval is not a thing the
 * caller waits on: a task whose only open waits are approvals is *held*, and reads as working, with
 * no word of the call. A question the agent asks (`requestHumanInput`) stays the caller's to answer.
 *
 * {@link forA2ACallers} gives every A2A surface a Bureau whose registry and interactive surfaces
 * already answer that way, so a read, a listing, a stream and a push notification cannot disagree,
 * and nothing downstream decides it again. What needs the task as it is (a cancel, the fold of its
 * durable events) asks for it by name, through {@link HeldTasks}.
 *
 * @module a2a-caller-view
 */

import { isApprovalId } from '../approval-authority.ts';
import type { Bureau, BureauInternals } from '../bureau-types/facade.ts';
import type { InteractiveSurfaces } from '../interactive-surface/store.ts';
import type { InteractiveSurface } from '../interactive-surface/types.ts';
import type { TaskRegistry, TaskView } from '../task-registry.ts';
import type { createTaskEventProjector, TaskEvent } from './management/tasks-events-operation.ts';

/** The tasks as they are, for the few places that must know an approval waits. */
export type HeldTasks = {
  /** The task with every wait open on it, approvals included. */
  view(taskId: string): Promise<TaskView | undefined>;
  /** Closes the task's waiting approvals and cancels it. Answers whether any waited. */
  close(taskId: string): Promise<boolean>;
};

const isQuestion = (reviewId: string): boolean => !isApprovalId(reviewId);

/** Whether a task of `status` is held: nothing its caller can answer is among its open reviews. */
function isHeld(status: string, openReviewIds: readonly string[]): boolean {
  return status === 'input-required' && !openReviewIds.some(isQuestion);
}

/** The task as its caller sees it: its approvals left out, and working while they alone hold it. */
export function callerView(view: TaskView): TaskView {
  const open = view.openWaits.map(({ reviewId }) => reviewId);
  if (isHeld(view.status, open)) {
    return { ...view, openWaits: [], status: 'working', finishReason: null, statusMessage: null };
  }
  return open.every(isQuestion)
    ? view
    : { ...view, openWaits: view.openWaits.filter(({ reviewId }) => isQuestion(reviewId)) };
}

/** Whether an interactive surface decides an approval, which no A2A caller is shown. */
function decidesApproval(surface: InteractiveSurface): boolean {
  return surface.actions.some(
    ({ continuation }) => continuation.type === 'review' && isApprovalId(continuation.reviewId),
  );
}

type Projector = ReturnType<typeof createTaskEventProjector>;

/**
 * A task's event projector as its caller sees it. The projector underneath still follows every
 * review, because an open approval is what keeps a run that has finished its steps from being done;
 * only what it says is translated, and an event that changes nothing the caller sees says nothing.
 */
export function forCaller(projector: Projector): Projector {
  const questions = () => projector.openReviewIds().filter(isQuestion);
  const shownAs = (status: string) => JSON.stringify([status, questions().toSorted()]);
  let shown = JSON.stringify(['working', []]);
  return {
    get ended() {
      return projector.ended;
    },
    openReviewIds: questions,
    project(event): TaskEvent | undefined {
      const element = projector.project(event);
      if (element?.kind !== 'task.status' && element?.kind !== 'task.resynced') return element;
      const held = isHeld(element.status, projector.openReviewIds());
      const seen: TaskEvent = held
        ? { ...element, status: 'working', finishReason: null, message: null, artifact: null }
        : element;
      const next = shownAs(held ? 'working' : element.status);
      if (next === shown) return undefined;
      shown = next;
      return seen;
    },
  };
}

/** `base` with some of its members answered by `own`; every other is still `base`'s, read live. */
function overlaid<T extends object>(base: T, own: Partial<T>): T {
  return Object.create(base, Object.getOwnPropertyDescriptors(own)) as T;
}

type A2ACallerBureau = Partial<Pick<Bureau, 'surfaces'>> & {
  readonly internals: { readonly taskRegistry: TaskRegistry } & Pick<BureauInternals, 'approvals'>;
};

/**
 * `bureau` as A2A reads it. Without the option it is `bureau` itself. With it, everything but its
 * task registry and its surfaces is `bureau`'s own.
 */
export function forA2ACallers<B extends A2ACallerBureau>(
  bureau: B,
): B & { readonly heldTasks?: HeldTasks } {
  const { approvals, taskRegistry } = bureau.internals;
  if (approvals === undefined) return bureau;
  const registry = overlaid<TaskRegistry>(taskRegistry, {
    get: async (taskId) => {
      const view = await taskRegistry.get(taskId);
      return view === undefined ? undefined : callerView(view);
    },
    list: (query) => taskRegistry.list({ ...query, viewAs: callerView }),
    onChanged: (taskId, listener) =>
      taskRegistry.onChanged(taskId, (view) => listener(callerView(view))),
    onSettled: (taskId, listener) =>
      taskRegistry.onSettled(taskId, (view, record) => listener(callerView(view), record)),
  });
  const { surfaces } = bureau;
  const shownSurfaces =
    surfaces === undefined
      ? undefined
      : overlaid<InteractiveSurfaces>(surfaces, {
          list: async (taskId, authorization) => {
            const found = await surfaces.list(taskId, authorization);
            return found.filter((surface) => !decidesApproval(surface));
          },
          snapshot: async (query, authorization) => {
            const found = await surfaces.snapshot(query, authorization);
            return found.outcome === 'found' && decidesApproval(found.surface)
              ? {
                  contractVersion: found.contractVersion,
                  outcome: 'rejected',
                  reason: 'not-found',
                }
              : found;
          },
        });
  const heldTasks: HeldTasks = {
    view: (taskId) => taskRegistry.get(taskId),
    close: (taskId) => approvals.close(taskId),
  };
  return overlaid<B & { readonly heldTasks?: HeldTasks }>(bureau, {
    heldTasks,
    internals: overlaid(bureau.internals, { taskRegistry: registry }),
    surfaces: shownSurfaces,
  } as Partial<B & { readonly heldTasks?: HeldTasks }>);
}
