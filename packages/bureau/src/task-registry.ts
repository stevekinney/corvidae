/**
 * COR-1481 — the task registry: the durable record behind `bureau.tasks.*`.
 *
 * A task is the external face of one top-level Bureau run (`documentation/
 * external-control-plane.md`, "Tasks and contexts"). Its id is the run id. A schedule's fire is
 * one too (COR-1482): owned by the schedule's owner, with the scheduler as its `actor`. The
 * run store only holds a run while the process does, so this registry keeps the
 * facts the management plane needs after the run has settled or the process has
 * restarted: the owner, the context and its incarnation, the originating user
 * message, how the run settled, and how its cleanup ended.
 *
 * ## Keys
 *
 * - `bureau-task:v1:<runId>` holds the {@link TaskRecord}.
 * - `bureau-task-context:v1:<contextId>:<runId>` holds the run id, so a context's
 *   tasks are one prefix scan.
 *
 * Both prefixes are disjoint from every other prefix the Bureau stores under
 * (`task-registry.test.ts` pins it). A Bureau with no key-value store keeps the
 * same records in memory.
 *
 * ## What it does not hold
 *
 * The status of a live task is read from the live run, never stored: the record's
 * `settled` is written once the run ends. The originating message is the task's
 * own history, not the session transcript.
 *
 * @module task-registry
 */

import { isDeepStrictEqual } from 'node:util';

import type { RuntimeIdentifiers } from '@lostgradient/lifecycle';
import {
  type AgentInput,
  type BillingSource,
  type JSONValue,
  type CleanupAcknowledgement,
  type CleanupAcknowledgementReason,
  isFailureFinishReason,
  RUN_ENGINE_WORKFLOW_TYPE,
} from '@lostgradient/operative';
import { messageText, getOwn } from 'conversationalist';
import {
  type ConditionalTextValueStore,
  encodeStorageKeyComponent,
  MemoryStorage,
  textValueStore,
  type TextValueStoreBatchOperation,
} from '@lostgradient/storage';
import { yieldToPortableEventLoop } from '@lostgradient/weft';

import {
  compareListingKeys,
  createTaskListingStore,
  decodeListingToken,
  encodeListingToken,
  fitsListingWindow,
  isAfterListingKey,
  listingEntryBytes,
  TASK_LISTING_LIFETIME_MILLISECONDS,
  TaskListingTokenError,
  type TaskListingEntry,
  type TaskListingFilters,
  type TaskListingKey,
  type TaskListingRecord,
  type TaskListingScope,
  type TaskListingSiblings,
} from './task-list-snapshots';
import {
  isTaskUsage,
  sameTaskUsage,
  type TaskUsage,
  taskUsageView,
  withChildSources,
  withInheritedAccounting,
} from './task-usage';
import { isTryAgentName } from './agent-try';
import { isTaskCanceled } from './canceled-approvals';
import { isRunStarter, type RunStarter, startedByField } from './run-starter';
import { runRefusalOf, type RunRefusal } from './run-refusal';
import { runWorkerOf, runWorkerReasonOf, type RunWorker, type RunWorkerEnding } from './run-worker';
import {
  failureViewOf,
  isTaskFailure,
  isTaskRetrying,
  truncateFailureText,
  type TaskFailure,
  type TaskFailureView,
  type TaskRetrying,
} from './task-failure';
import {
  isTaskModelExplanation,
  modelExplanationFenceOf,
  type ModelExplanationFence,
  type TaskModelExplanation,
} from './task-model-explanation';
import { notificationOutboxKey } from './notifications/notification-outbox';
import {
  isStoredTaskOrigin,
  isTopLevelTaskOrigin,
  type StoredTaskOrigin,
  type TaskOrigin,
  type TaskOriginKind,
  taskOriginParentContextOf,
  taskOriginParentOf,
  taskOriginView,
} from './task-origin';
import {
  isStoredTaskWorkflow,
  type StoredTaskWorkflow,
  type TaskWorkflow,
  workflowViewOf,
} from './task-workflow';
import type { CancelDurableRunOutcome } from './bureau-types/runs';
import type { PendingReview } from './bureau-types/reviews';
import { mapBounded } from './map-bounded';

/** How many of a page's execution-engine runs are asked at once whether the engine holds them. */
const EXECUTION_RUN_CHECK_CONCURRENCY = 8;

/** The key prefix of a task's record. */
export const TASK_RECORD_KEY_PREFIX = 'bureau-task:v1:';

/** The key prefix of the index from a context to its tasks. */
export const TASK_CONTEXT_INDEX_KEY_PREFIX = 'bureau-task-context:v1:';

/**
 * What {@link TaskRegistry.onSettled} calls. A promise it returns is awaited by the settlement
 * that announced it, so `flush()` and `idle()` wait for it.
 */
export type SettledListener = (view: TaskView, record: TaskRecord) => unknown;

/** How many event-loop turns {@link TaskRegistry.idle} waits, by default, for acknowledgements that have not arrived. */
const IDLE_MAXIMUM_TURNS = 50;

/** How many times a record update retries a lost compare-and-swap. */
const MAX_UPDATE_ATTEMPTS = 10;

/** The most a task's answer may carry as its artifact. */
export const TASK_ARTIFACT_TEXT_LIMIT = 64 * 1024;

/** The longest status message a task view carries. */
export const TASK_STATUS_MESSAGE_LIMIT = 1000;

/** A task's state, from the decision document's table. */
export type TaskState =
  'submitted' | 'working' | 'input-required' | 'completed' | 'failed' | 'canceled';

/**
 * Where a task's cancellation and cleanup stand. The same vocabulary the
 * `bureau.tasks.cancel` and `bureau.contexts.delete` receipts draw from.
 */
export type TaskCleanupState =
  | 'cancel-requested'
  | 'canceled'
  | 'cleanup-pending'
  | 'cleaned-up'
  | 'cleanup-failed'
  | 'cleanup-unresolved'
  | 'unknown-outcome';

/** The kinds of task that are not ordinary runs. */
export type TaskKind = 'schedule-fire';

/**
 * What a task reads as in the management plane (COR-1689), by how its record was written: a record
 * of the `schedule-fire` kind is `schedule-fire`; otherwise a non-empty incarnation, the session
 * incarnation the run ran in, is `chat`; and anything else is `catalog`. A Bureau without a session store
 * records no incarnation for a task, so that task reads `catalog`: `catalog` means no session
 * incarnation was recorded. The kind a record stores ({@link TaskKind}) is only the fire.
 */
export type TaskViewKind = 'chat' | 'schedule-fire' | 'catalog';

/** The kind a task record reads as. See {@link TaskViewKind}. */
export function taskViewKindOf(record: Pick<TaskRecord, 'kind' | 'incarnation'>): TaskViewKind {
  if (record.kind === 'schedule-fire') return 'schedule-fire';
  return record.incarnation === '' ? 'catalog' : 'chat';
}

/** One message in a task's own history: what the requester said, not the session transcript. */
export interface TaskMessage {
  readonly messageId: string;
  readonly role: 'user';
  readonly text: string;
  readonly createdAt: string;
}

/** How a task ended. */
export interface TaskSettlement {
  readonly at: string;
  readonly status: Extract<TaskState, 'completed' | 'failed' | 'canceled'>;
  readonly finishReason: string | null;
  readonly message: string | null;
  /**
   * The answer of a catalog task that completed (bounded). A session run's answer lives in
   * its durable history; a catalog run records none, so its snapshot reads it from here.
   */
  readonly answer?: { readonly text: string; readonly truncated: boolean } | undefined;
  /**
   * COR-2524 — what the run used and cost in total, written in the same compare-and-swap as the
   * settlement and kept on the record, not in `settled`. Left out by a settlement that does not know
   * it (another process's cancellation), which keeps the last figure the record holds.
   */
  readonly usage?: TaskUsage | undefined;
  /**
   * COR-2531 — why a failed run failed, written in the same compare-and-swap as the settlement and
   * kept on the record, not in `settled`. Left out by a settlement that does not know it (another
   * process's, or one the Bureau wrote), which keeps what the record holds.
   */
  readonly failure?: TaskFailure | undefined;
}

/**
 * COR-2526 — what asks for a person's attention on a task: `stalled` while Operative assesses its
 * run as alive but making no progress outside a declared wait, and `looping` once its toolbox has
 * reported a loop (a warning or a block) until the run settles. COR-2527 — `overspending` once a
 * step found the run's cost over the workspace's spend threshold, which stays after the run settles:
 * it is a fact about what the run cost, not a state the run is in.
 */
export type TaskAttention = 'stalled' | 'looping' | 'overspending';

/** Every {@link TaskAttention}, in the order a view lists them. */
export const TASK_ATTENTION_KINDS: readonly TaskAttention[] = [
  'stalled',
  'looping',
  'overspending',
];

/**
 * COR-2527 — the instant (ISO 8601, on the Bureau's clock) a step found a run's cost over the spend
 * threshold, and the threshold in force then, in US dollars. A later change of the setting never
 * rewrites it: the mark records what was true when the run crossed.
 */
interface TaskOverspending {
  readonly since: string;
  readonly thresholdUsd: number;
}

/**
 * COR-2527 — one task that asks for attention, as {@link TaskRegistry.attentionRuns} reads it for
 * the attention feed: the task's view of it, and the instants its records hold.
 */
export interface TaskAttentionRun {
  readonly taskId: string;
  readonly agentName: string | null;
  readonly status: TaskState;
  /** Which kinds ask for attention now; never empty. */
  readonly attention: readonly TaskAttention[];
  /** When the run stalled, while `attention` holds `stalled`. */
  readonly stalledSince: string | null;
  /** When the run's toolbox first reported a loop, while `attention` holds `looping`. */
  readonly loopingSince: string | null;
  /** The mark a step wrote when the run crossed the spend threshold. */
  readonly overspending: TaskOverspending | null;
  /** What the run cost so far, or in total once it ended; `null` when no request was priced. */
  readonly costUsd: number | null;
  /** When the run settled, or `null` while it has not. */
  readonly settledAt: string | null;
}

/**
 * COR-2526 — the attention kinds a record holds, each with the wall-clock instant (ISO 8601, on the
 * Bureau's clock) the Bureau saw it begin. A stall is cleared when the run's assessment changes; a
 * loop stays until the task settles. The settlement drops both, and a view shows neither for a task
 * that has ended.
 */
export interface StoredTaskAttention {
  readonly stalledSince?: string | undefined;
  readonly loopingSince?: string | undefined;
}

/** The durable record of one task. */
export interface TaskRecord {
  readonly schemaVersion: 1;
  readonly taskId: string;
  /** The session id for a session run; `sessionId ?? runId` for a catalog run. */
  readonly contextId: string;
  /** The session incarnation the task ran in; `''` for a catalog run, which has no session. */
  readonly incarnation: string;
  readonly agentName: string | null;
  readonly owner: string;
  readonly reservationFence?: number | undefined;
  /**
   * The principal that started the work on the owner's behalf, when that is not the owner: a
   * schedule's fire is owned by the schedule's owner and started by the scheduler's service
   * principal, `system:scheduler`. Absent for a task its owner started.
   */
  readonly actor?: string | undefined;
  /**
   * What kind of task this is, when it is not an ordinary run: `schedule-fire` for one fire of a
   * schedule (COR-1482). A fire runs headless on the durable engine: it has no live run in
   * Bureau's run store and writes no `run.*` events to the durable history, so what is known of
   * it is what this registry records. Absent for every other task.
   */
  readonly kind?: TaskKind | undefined;
  /**
   * COR-3134 — `true` for the turn of an agent whose runner Bureau does not drive: it is never a
   * workflow, so this record, not the engine, says whether it still runs, and a Bureau that boots
   * without that agent registered still reads it as external. Absent for every other task and in a
   * record written before it was kept, which reads as not external.
   */
  readonly external?: true | undefined;
  /**
   * Where the task came from (COR-1867): a chat, a person, a schedule's fire, or the API. Absent
   * in a record written before it was kept, which reads as `null`: it is never guessed from the
   * record's other fields. A record whose origin this release cannot read (a kind it does not
   * know) stays readable and keeps the value as stored; the view shows `null`.
   */
  readonly origin?: StoredTaskOrigin | undefined;
  /**
   * How the run began when a person did not begin it ({@link RunStarter}), its own start's or that
   * of the goal, schedule, workflow or run it is part of. Absent for a run a person began and in a
   * record written before it was kept. A value this release does not know leaves the record
   * unreadable, as it decides who answers the run's approvals.
   */
  readonly startedBy?: RunStarter | undefined;
  /**
   * The A2A task the run belongs to: its own id for the run a message started, and that run's id
   * for a run that continues the task after an approval. A record without it is of a run that is an
   * A2A task of its own or none at all: no other run continues it.
   */
  readonly a2aTask?: string | undefined;
  /**
   * COR-3702 — the run whose turn this one was started to go on with, for a Retry or a Continue. The
   * chat names that run again when this one's start is taken back. Written with the admission, so it
   * holds before anything of the run can launch. A record without it is of a run that goes on from no
   * other, or was written before the field.
   */
  readonly continuesRunId?: string | undefined;
  readonly createdAt: string;
  readonly history: readonly TaskMessage[];
  readonly settled?: TaskSettlement | undefined;
  readonly cleanup?: TaskCleanupState | undefined;
  /**
   * The acknowledgement `cleanup` was read from, once one arrived: what A2A's cleanup extension
   * reports beside the state, since the state alone does not say whether cleanup completed or was
   * not required, or why it is unresolved. Absent before an acknowledgement, and in a record
   * written before it was kept.
   */
  readonly cleanupAcknowledgement?: TaskCleanupAcknowledgement | undefined;
  /**
   * How many times the record has changed since it was written (COR-1669); absent in a record
   * written before it was kept, which reads as `0`. A `task.resynced` event carries the revision
   * it described, so a repair that raced a later change is known not to cover it.
   */
  readonly revision?: number | undefined;
  /**
   * Whether a durable event of the task failed to append and the history has not been repaired
   * since (COR-1669). Set before the repair is attempted and cleared only once the
   * `task.resynced` event it appends has committed, so a crash in between leaves the repair owed.
   */
  readonly resyncPending?: boolean | undefined;
  /**
   * The tools the task was granted when it started (COR-1710), read from `bureau.settings` once
   * and never rebuilt: a task resumed after recovery, or answered after it parked, is offered
   * these, whatever the settings say by then. Absent in a record written before it was kept; such
   * a task resumes with the settings at resume, which are then recorded here.
   */
  readonly tools?: TaskToolGrant | undefined;
  /**
   * The id of the Bureau process that admitted the task (COR-1946), stored as a plain string. A
   * run with no durable workflow lives only in that process, so a later boot settles the task as
   * lost when the process's lease (`bureau-process:v1:<id>`, see `process-lease.ts`) is absent or
   * expired. Absent in a record written before it was kept: such a task is never settled by that
   * rule, because nothing says whose it is.
   */
  readonly ownerProcess?: string | undefined;
  readonly externalCheckpoint?:
    | {
        readonly state: JSONValue;
        readonly nextStep: number;
      }
    | undefined;
  /**
   * COR-1987 — when the run said it would wake, if it parked on a `scheduleWakeup` and has not
   * since parked on something else: epoch milliseconds, as the run's own `schedule.wakeup` record
   * dates it. It is kept on the record, not in memory, because a sleeping run outlives the process
   * that announced the wakeup. It is a claim about the future, not a status: the view shows it only
   * while it still holds ({@link TaskView.wakeAt}). Absent for a task that has none, and in a
   * record written before it was kept.
   */
  readonly pendingWakeup?: { readonly wakeAt: number } | undefined;
  /**
   * COR-2423 — what the Bureau recorded of the workflow the task ran on, when the engine told it
   * more than the origin does: the type of a schedule tick or of an instance of a workflow file,
   * and how far the instance got. Absent for every other task and in a record written before it
   * was kept; the view then reads the type from the origin ({@link workflowViewOf}).
   */
  readonly workflow?: StoredTaskWorkflow | undefined;
  /**
   * COR-2524 — what the run has used and cost: written after each step with the figure so far, then
   * with the run's own total in the write that settles it. A settlement written by another process
   * (a cancellation, an owner-lost sweep) leaves the last figure the run recorded. Absent before the
   * run's first step, and in a record written before it was kept; the view then reads `null`.
   *
   * COR-3643 — a {@link TaskUsage} as stored, not judged: figures this build cannot read (a wrong
   * count, or a value a newer build added) must not hide the run they belong to. Read it through
   * the registry's `usageOf`, which answers `undefined` for those.
   */
  readonly usage?: unknown;
  /**
   * COR-3643 — the child runs an approved call started after the task settled that have not
   * finished. Who they bill is not known yet, so the view adds `unknown` while one is here, and
   * `usage` holds only what was billed. A child whose process dies stays here, and so stays
   * unknown. Absent when none is running, and in a record written before it was kept. Stored, not
   * judged, as `usage` is: read it through {@link lateChildrenOf}.
   */
  readonly lateChildren?: unknown;
  /**
   * COR-2526 — whether the task is stalled or looping, kept on the record so a process that does not
   * hold the run reads it. Absent when neither holds, and in a record written before it was kept.
   */
  readonly attention?: StoredTaskAttention | undefined;
  /**
   * COR-2527 — the mark a step wrote when it found the run's cost over the spend threshold. It is
   * written once and kept: the settlement, a cancel and an owner-lost sweep leave it, and a later
   * change of the setting does not touch it. Absent when no step found the run over, and in a
   * record written before it was kept.
   */
  readonly overspending?: TaskOverspending | undefined;
  /**
   * COR-2531 — why the run failed, kept on the record, not in `settled`: written in the same
   * compare-and-swap as the settlement and left standing by a later writer of the settlement that
   * knows none of it. Absent for a task that did not fail, for a failure no live run event
   * described (another process's, or a settlement the Bureau wrote), and in a record written before
   * it was kept.
   */
  readonly failure?: TaskFailure | undefined;
  /**
   * COR-3502 — why the host refused a failed run, a {@link RunRefusal} code, written with the
   * settlement. A plain string here, and not checked when the record is read, so that a damaged or
   * unknown value costs the reason alone: read it through `refusalOf`. Never part of a view.
   */
  readonly refusal?: string | undefined;
  /**
   * COR-3671 — the paired Worker the run's model steps go to, a `RunWorker`, or a `RunWorkerEnding`
   * for a run that was ended before any Worker was looked at. Not checked when the record is read, so that a damaged value costs this field alone: read it through `workerOf`.
   * Never part of a view. Absent for a run on no Worker, and in a record written before it was kept.
   */
  readonly worker?: unknown;
  /**
   * COR-2531 — the model step the run is on a second or later try of, kept on the record so a
   * process that does not hold the run reads it. Absent when no step is retrying, once the task has
   * settled, and in a record written before it was kept.
   */
  readonly retrying?: TaskRetrying | undefined;
  /**
   * COR-2534 — the longer explanation of why the run failed that a model wrote when the owner asked
   * for it, kept so reopening the page costs nothing. Only a failed task holds one, and writing a
   * new one replaces it. It is dropped with the settlement's text when a chat's content is purged,
   * because it was written from the failure's message. Absent for a task nobody asked a model about,
   * and in a record written before it was kept.
   */
  readonly modelExplanation?: TaskModelExplanation | undefined;
}

/**
 * COR-1946 — the finish reason of a task settled because the process that owned its run is gone.
 * It is an inference (the owner's lease lapsed), not an observation: if the owner was only stalled
 * and ends its run later, its real settlement replaces this one and announces itself as a first
 * settlement. It is the only settlement a later one replaces as though it were the first; any other
 * terminal state keeps the first-wins treatment {@link TaskRegistry.recordSettled} describes.
 */
export const TASK_OWNER_LOST_FINISH_REASON = 'owner-lost';

/** COR-1710 — the tools a task was granted at start: `tools.*` of `bureau.settings` at that moment. */
export interface TaskToolGrant {
  /** `false`, or the grant of `requestHumanInput` with its answer schemas per signal. */
  readonly humanInput:
    false | { readonly inputSchemas?: Readonly<Record<string, Readonly<Record<string, unknown>>>> };
  readonly wakeup: boolean;
  readonly decide: boolean;
}

/** A cleanup acknowledgement as a task record keeps it: its status and, when unresolved, why. */
export type TaskCleanupAcknowledgement =
  | { readonly status: 'not-required' | 'completed' | 'failed' }
  | { readonly status: 'unresolved'; readonly reason: CleanupAcknowledgementReason };

/** What a task is created from. */
export interface TaskAdmission {
  readonly taskId: string;
  readonly contextId: string;
  readonly incarnation: string;
  readonly agentName: string | null;
  readonly owner: string;
  readonly reservationFence?: number | undefined;
  /** See {@link TaskRecord.actor}. */
  readonly actor?: string | undefined;
  /** See {@link TaskRecord.kind}. */
  readonly kind?: TaskKind | undefined;
  /** See {@link TaskRecord.external}. */
  readonly external?: true | undefined;
  /**
   * See {@link TaskRecord.origin}. Required so that a site that admits a task has to decide what
   * it is; `undefined` records none, as a schedule fire does when its schedule is not known. A
   * subordinate task is admitted with the origin its run's claim stores, which may be of a kind
   * this release does not know ({@link StoredTaskOrigin}); it is kept as written.
   */
  readonly origin: StoredTaskOrigin | undefined;
  /** See {@link TaskRecord.startedBy}. */
  readonly startedBy?: RunStarter | undefined;
  /** See {@link TaskRecord.a2aTask}. */
  readonly a2aTask?: string | undefined;
  /** See {@link TaskRecord.continuesRunId}. */
  readonly continuesRunId?: string | undefined;
  /** The originating user message's text, when the request had one. */
  readonly message: string | undefined;
  /** See {@link TaskRecord.tools}. */
  readonly tools?: TaskToolGrant | undefined;
  /** When the work began, if that was before this record was written (ISO 8601). */
  readonly createdAt?: string | undefined;
  /**
   * An internal negative admission fence. When present, a stale creator may write this task only
   * while the fence remains absent. Continuation recovery uses it to retire a run whose process
   * died after saving its session marker but before it admitted the task.
   */
  readonly admissionFence?: string | undefined;
}

/** What the live run of a task reports. */
export interface LiveTask {
  readonly phase: 'submitted' | 'running' | 'aborting' | 'completed' | 'error' | 'aborted';
  readonly finishReason: string | undefined;
  readonly error: string | undefined;
  /** Epoch milliseconds of the run's latest recorded action, when it has one. */
  readonly updatedAt: number | undefined;
}

/** An open wait on a task, by identifier only. */
export type TaskOpenWait =
  | { readonly kind: 'human-wait'; readonly reviewId: string; readonly signalName: string }
  | { readonly kind: 'tool-approval'; readonly reviewId: string; readonly callId: string };

/** A task as the management plane shows it. */
export interface TaskView {
  readonly id: string;
  readonly contextId: string;
  readonly agentName: string | null;
  readonly owner: string;
  /** The service principal that started the task for its owner, or `null` when its owner did. */
  readonly actor: string | null;
  /** What `contextId` names. See {@link TaskViewKind}. */
  readonly kind: TaskViewKind;
  /** Where the task came from, or `null` for a task recorded before origins were kept. */
  readonly origin: TaskOrigin | null;
  readonly status: TaskState;
  readonly finishReason: string | null;
  readonly statusMessage: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly cleanup: TaskCleanupState | null;
  readonly openWaits: readonly TaskOpenWait[];
  /**
   * COR-1987 — when the run is due to wake, as an ISO 8601 instant, while it is parked on a
   * `scheduleWakeup`: the task is `working`, the time is still ahead on the registry's clock, and
   * no human wait is open. `null` otherwise, and always for a settled task, so a reader never
   * shows a wakeup that has fired, been replaced by a wait for a person, or been overtaken by the
   * end of the run. It carries no note: a view never holds message text.
   */
  readonly wakeAt: string | null;
  /**
   * COR-2423 — the workflow the task ran on: its type (the one `bureau.tasks.list` filters by),
   * its schedule, what a schedule tick recorded, and how far an instance of a workflow file got.
   * Always present; see {@link TaskWorkflow}.
   */
  readonly workflow: TaskWorkflow;
  /**
   * COR-2524 — what the run has used and cost so far, or in total once it ended; `null` for a task
   * whose run has recorded none (it has not taken a step, or its record predates the field). Its
   * `costUsd` is `null` when no request was priced from the model catalog, never `0`.
   */
  readonly usage: TaskUsage | null;
  /**
   * COR-2526 — what asks for attention: `stalled` while the run is alive but making no progress
   * outside a declared wait (Operative's own `alive-but-stalled` assessment, which the Bureau
   * stores and applies no threshold to), and `looping` once the run's toolbox reported a loop.
   * Neither of those is listed for a task that has ended, so a settled task is never listed as
   * stuck; `stalled` is empty too while a person is asked something, which is a wait and not a
   * stall. COR-2527 — `overspending` is the exception: once a step found the run's cost over the
   * spend threshold it stays, running or settled, because the cost does not go away.
   */
  readonly attention: readonly TaskAttention[];
  /** COR-2526 — the instant the Bureau saw the run stall, while `attention` holds `stalled`; else `null`. */
  readonly stalledSince: string | null;
  /**
   * COR-2531 — why a failed task failed (see {@link TaskFailure}), read from its record in any
   * process and after a restart, or from the engine for a workflow run; `null` for a task that did
   * not fail and for a failure nothing described, except a completed Temporal Run whose result was
   * not read, which carries `{ errorCode: 'RESULT_UNREAD' }`. Each field of it is `null` when not
   * known.
   */
  readonly failure: TaskFailureView | null;
  /**
   * COR-2531 — the step the run is on a second or later try of, while it runs: `model` and the
   * attempt, or for a workflow run the engine's retrying activity and attempt. `null` when no step
   * is retrying and for a task that has ended.
   */
  readonly retrying: TaskRetrying | null;
}

/** What a context is doing, from its latest live task. */
export type ContextActivity = 'running' | 'awaiting-input' | 'idle';

/** What the registry reads from the Bureau around it. */
export interface TaskRegistryHost {
  /** The task's live run, or `undefined` when this process holds none. */
  readonly liveTask: (taskId: string) => LiveTask | undefined;
  /**
   * The live runs of the given contexts, grouped by context. One call answers a
   * whole page, which is what keeps `activity` from costing a query per row.
   */
  readonly liveTasksOfContexts: (
    contextIds: readonly string[],
  ) => ReadonlyMap<
    string,
    readonly { readonly taskId: string; readonly phase: LiveTask['phase'] }[]
  >;
  readonly pendingReviews: () => readonly PendingReview[];
  readonly pendingPeerReviews?: (taskId: string) => Promise<readonly PendingReview[]>;
  readonly filterSettledApprovals?: (reviews: readonly PendingReview[]) => Promise<PendingReview[]>;
  /** The incarnation of the context's live session, or `undefined` when it has none. */
  readonly currentIncarnation: (contextId: string) => Promise<string | undefined>;
  /**
   * Requests cancellation of a live task. Idempotent. `requested` when the run is being stopped,
   * `already-terminal` when it had ended before the request could take effect, `not-found` when
   * this process holds no such run.
   */
  readonly abort: (taskId: string) => 'requested' | 'already-terminal' | 'not-found';
  /** Cancels a durable run this process holds no live run for. */
  readonly cancelDurable: (taskId: string) => Promise<CancelDurableRunOutcome>;
  /**
   * Resolves once the tool approvals of a live task whose abort was requested here are closed in its
   * chat, so no host lists or answers them. Rejects when that could not be recorded, and is
   * `undefined` when it waits on none.
   */
  readonly approvalsClosed?: (taskId: string) => Promise<unknown> | undefined;
  /**
   * Cancels the tool approvals a task still waits on after its invocation has settled, whichever
   * host ran it. They are closed before this resolves, so an answer racing this request either came
   * first or runs nothing.
   */
  readonly cancelParkedToolApproval?: (taskId: string) => Promise<ParkedApprovalCancel>;
  /**
   * Whether canceling a schedule's fire that waits on a tool approval closes the approval. Otherwise
   * only a tried agent's does, and every other such fire has already ended.
   */
  readonly cancelsParkedTasks?: boolean | undefined;
  /**
   * Cancels the child run a task of origin `agent` stands for, through the topology that owns it
   * (`children.cancel`), which is the one cancel a child has (COR-1868). `requested` when the
   * child is being stopped, `already-terminal` when it had ended, `not-found` when the topology
   * holds no such child. A refusal of the cancel itself rejects.
   */
  readonly cancelChild: (child: {
    readonly parentRunId: string;
    readonly childRunId: string;
  }) => Promise<'requested' | 'already-terminal' | 'not-found'>;
  /**
   * Drops this process's own copy of a review another process closed (COR-1613): the durable
   * history says it was decided or expired, so what this process still lists for it is stale.
   */
  readonly releaseClosedReview?:
    ((taskId: string, reviewId: string, eventKind: string) => Promise<void>) | undefined;
  /** Resolves after `milliseconds` on the Bureau's runtime timers. */
  readonly sleep: (milliseconds: number) => Promise<void>;
  /**
   * COR-2423 — the engine's own runs (schedule ticks, instances of workflow files) as task views,
   * which have no record. `bureau.tasks.list` shows them beside the tasks that do; no other
   * operation reaches one. Absent for a Bureau without a durable engine.
   */
  readonly engineRuns?:
    ((filter?: TaskEngineRunFilter) => Promise<readonly TaskView[]>) | undefined;
  /** COR-2423 — whether the engine still holds `runId` as one of those runs, so a page keeps it. */
  readonly holdsEngineRun?: ((runId: string) => Promise<boolean>) | undefined;
  /**
   * COR-3188 — the runs of the Bureau's selected execution engine, such as Temporal's, as task
   * views that may match `filter`, which have no record. `bureau.tasks.list` shows them beside the
   * tasks that do, under any filter a view of one can match; the views are judged again here.
   * Absent for a Bureau whose runs are all Weft's.
   */
  readonly executionRuns?:
    ((filter: TaskExecutionRunFilter) => Promise<readonly TaskView[]>) | undefined;
  /** COR-3188 — whether `taskId` has the shape of a run of the execution engine. */
  readonly ownsExecutionRun?: ((taskId: string) => boolean) | undefined;
  /**
   * COR-3188 — whether the execution engine still holds the run `taskId` names, which a page then
   * keeps: a run deleted since the listing started is skipped, as a task removed since is.
   */
  readonly holdsExecutionRun?: ((taskId: string) => Promise<boolean>) | undefined;
  /**
   * COR-2526 — the state of the workflow claim of `taskId`'s run, read for a live write of the
   * run's usage, stall or loop, which only the run's current holder may make. `elsewhere` is
   * whether another process now holds the live claim (this process was deposed and the run runs
   * there); `holder` is the claim's holder record as it was read, which the write's
   * compare-and-swap requires to be unchanged, so a takeover between this read and the write
   * fails the write, and the retry reads the claim again. The record is read before `elsewhere` is
   * judged. `elsewhere` is `false` when no claim record exists, the claim has lapsed, or the Bureau
   * has no `workflow-lease` ownership; the function is absent for a Bureau without a durable
   * engine. A rejection propagates to the write's caller.
   */
  readonly claimFence?: ((taskId: string) => Promise<TaskClaimFence>) | undefined;
}

/**
 * COR-2531 — what a listing asks the engine to match, beside the runs it lists: the engine's own
 * `ListFilter.failedStep` and `ListFilter.retrying`, so a type's newest runs are not read first and
 * filtered after, which would hide a match behind the page limit.
 */
export interface TaskEngineRunFilter {
  readonly failedStep?: string | undefined;
  readonly retrying?: boolean | undefined;
}

/**
 * COR-3188 — what a listing asks the execution engine to match ({@link TaskRegistryHost.executionRuns}).
 * The engine may narrow its read by them; the registry judges each view it answers again.
 */
export interface TaskExecutionRunFilter {
  readonly owner?: string | undefined;
  readonly contextId?: string | undefined;
  readonly agentName?: string | undefined;
  readonly status?: TaskState | undefined;
}

/** The claim a live write is fenced on ({@link TaskRegistryHost.claimFence}). */
export interface TaskClaimFence {
  readonly elsewhere: boolean;
  readonly holder: { readonly key: string; readonly expectedValue: string | null };
}

/**
 * What canceling the tool approvals of an ended task came to: they are `closed`, one was answered
 * first and its call is being carried out (`deciding`), or the task waits on `none`.
 */
export type ParkedApprovalCancel = 'closed' | 'deciding' | 'none';

/** The receipt `bureau.tasks.cancel` answers with. */
export type TaskCancelReceipt = TaskCleanupState | 'rejected';

/** What `cancel` found and did. */
export interface TaskCancelOutcome {
  readonly receipt: TaskCancelReceipt;
  /**
   * Why a `rejected` receipt was given: the task had `already-terminal`, or it is `owned-by-goal`
   * (a goal attempt, cancelled by cancelling the goal) or `owned-by-workflow` (a workflow step,
   * cancelled with its instance), so no cancel of its own reaches the run (COR-1868).
   */
  readonly reason?: TaskCancelRejection;
}

/** Why a task's cancel was rejected. See {@link TaskCancelOutcome.reason}. */
export type TaskCancelRejection = 'already-terminal' | 'owned-by-goal' | 'owned-by-workflow';

/** A page of tasks, by offset: what {@link TaskRegistry.enumerate} answers. */
export interface TaskPage {
  readonly tasks: readonly TaskView[];
  readonly nextOffset: number | null;
}

/** A page of a snapshot-consistent listing (COR-1304). */
export interface TaskListPage<T = TaskView> {
  readonly tasks: readonly T[];
  /** Opaque; `null` when no entries remain. */
  readonly nextPageToken: string | null;
  /**
   * How many tasks matched when the listing's first page was read: the snapshot's size before
   * windowing, the same on every page. A task removed since is still counted.
   */
  readonly totalSize: number;
}

/** What {@link TaskRegistry.list} filters and pages by. */
export interface TaskListQuery<T = TaskView> {
  /**
   * Who is listing: the caller's identity, which owns the listing's snapshot and counts toward
   * the per-principal cap. It is the caller's owner key when it has one.
   */
  readonly principal: string;
  /** Only this owner's tasks; omit for the every-owner reach (`bureau.tasks:read`). */
  readonly owner?: string | undefined;
  readonly contextId?: string | undefined;
  readonly agentName?: string | undefined;
  readonly status?: TaskState | undefined;
  /** Only tasks recorded with an origin of this kind; a task with no recorded origin matches none. */
  readonly origin?: TaskOriginKind | undefined;
  /** Only the subordinate tasks of this run (COR-1868); see {@link taskOriginParentOf}. */
  readonly parentRunId?: string | undefined;
  /**
   * Only the child runs started from a run in this context (COR-1987): tasks of origin `agent`
   * whose recorded `parentContextId` is this. A reloaded chat reads the children of every run in
   * its thread this way. Matches no other kind of task, and no child whose parent had no context.
   */
  readonly parentContextId?: string | undefined;
  /**
   * Only the tasks that share a parent run with this task, this task excluded. Matches nothing
   * when the task is absent, outside the caller's reach (`owner`), or has no parent run. It is
   * resolved once, when the listing starts.
   */
  readonly siblingsOf?: string | undefined;
  /** Only top-level tasks ({@link isTopLevelTaskOrigin}). Internal: A2A's listing sets it. */
  readonly topLevelOnly?: boolean | undefined;
  /** COR-2423 — only tasks that ran on this workflow type ({@link TaskWorkflow.type}). */
  readonly workflow?: string | undefined;
  /** COR-2526 — only tasks whose view lists this attention; an engine run lists none. */
  readonly attention?: TaskAttention | undefined;
  /**
   * COR-2531 — only tasks that failed at the step with this label (`failure.step.label`): a tool's
   * name, `model`, or for a workflow run the engine's `failedStep.label`. A label longer than
   * 200 characters is compared as the characters kept. The engine is
   * asked for it too, so its page limit cannot hide a match.
   */
  readonly failedStep?: string | undefined;
  /**
   * COR-2531 — `true`: only tasks with a step on a second or later try; `false`: only tasks with
   * none. The engine is asked for it too.
   */
  readonly retrying?: boolean | undefined;
  /**
   * COR-2423 — whether the engine's own runs (schedule ticks, instances of workflow files) are
   * listed beside the tasks that have records. Defaults to `true`; the management operation sets it
   * to whether the caller may read the deployment's workflows.
   */
  readonly engineRuns?: boolean | undefined;
  /** Only tasks whose status timestamp is strictly after this ISO 8601 instant. */
  readonly statusTimestampAfter?: string | undefined;
  /** Entries per page. It is not bound to the snapshot, so it may vary between pages. */
  readonly limit: number;
  readonly pageToken?: string | undefined;
  /**
   * COR-3664 — the caller's own view of a task that has a record, applied before the filters judge
   * it, so a listing by status answers with the status its caller reads. A task it answers
   * `undefined` for is not listed. A2A's listing sets it.
   */
  readonly viewAs?:
    | ((view: TaskView, record: TaskRecord) => TaskView | undefined | Promise<TaskView | undefined>)
    | undefined;
  /**
   * What each entry is, computed once from the entry's view when the snapshot is built and
   * returned from the snapshot on every later page. It must return JSON-serializable data.
   * Omitted, an entry is its {@link TaskView}.
   */
  readonly project?: ((view: TaskView) => T | Promise<T>) | undefined;
  /**
   * Which wire projection the entries are in; a token is valid only for the projection it was
   * issued for. Defaults to `'task-view'`, the native listing; an A2A `ListTasks` names `'a2a'`.
   */
  readonly projection?: string | undefined;
}

/** What `enumerate` filters and pages by. */
export interface TaskQuery {
  /** Only this owner's tasks; omit for every owner's. */
  readonly owner?: string | undefined;
  readonly contextId?: string | undefined;
  readonly agentName?: string | undefined;
  readonly status?: TaskState | undefined;
  /** See {@link TaskListQuery.origin}. */
  readonly origin?: TaskOriginKind | undefined;
  /** See {@link TaskListQuery.parentRunId}. */
  readonly parentRunId?: string | undefined;
  /** See {@link TaskListQuery.parentContextId}. */
  readonly parentContextId?: string | undefined;
  /** See {@link TaskListQuery.siblingsOf}. */
  readonly siblingsOf?: string | undefined;
  /** See {@link TaskListQuery.topLevelOnly}. */
  readonly topLevelOnly?: boolean | undefined;
  /** See {@link TaskListQuery.workflow}. */
  readonly workflow?: string | undefined;
  /** See {@link TaskListQuery.attention}. */
  readonly attention?: TaskAttention | undefined;
  /** See {@link TaskListQuery.failedStep}. */
  readonly failedStep?: string | undefined;
  /** See {@link TaskListQuery.retrying}. */
  readonly retrying?: boolean | undefined;
  readonly limit: number;
  readonly offset: number;
}

/** The task registry a Bureau exposes as `Bureau.tasks`. */
export interface TaskRegistry {
  /**
   * Lists tasks, most recently changed first (`TaskView.updatedAt` descending, then id
   * ascending), as a snapshot-consistent listing (COR-1304). The first page that has a next page
   * records the ordered listing; its `nextPageToken` names that record, and every later page is
   * read from it, so a task that changes or is created mid-enumeration neither moves nor repeats.
   * A task removed since is skipped, so a page may hold fewer than `limit` entries. A refused
   * token throws a {@link TaskListingTokenError}.
   */
  list<T = TaskView>(query: TaskListQuery<T>): Promise<TaskListPage<T>>;
  /**
   * Every task matching `query`, newest first by creation, by offset. For the Bureau's own
   * enumerations: it records no snapshot and counts toward no cap.
   */
  enumerate(query: TaskQuery): Promise<TaskPage>;
  /** Deletes the expired task-listing snapshots without reading them. Resolves how many keys. */
  expireListings(): Promise<number>;
  /** Writes the record of a task about to start. */
  recordAdmission(admission: TaskAdmission): Promise<void>;
  /**
   * COR-1710 — records `tools` on a task whose record has none, and returns the grant the record
   * holds afterwards: the one it already had, or `tools`. `undefined` when there is no record.
   */
  recordToolGrant(taskId: string, tools: TaskToolGrant): Promise<TaskToolGrant | undefined>;
  /**
   * COR-1987 — records when a task's run said it would wake (`wakeAt`, epoch milliseconds), or
   * clears it with `null`, which a run parking on something other than a wakeup does. It replaces
   * any earlier time, writes nothing for a task with no record, and does not count as a change of
   * the record: it moves no `revision`, and no listing key. {@link TaskView.wakeAt} decides
   * whether the recorded time still shows.
   */
  recordWakeup(taskId: string, wakeAt: number | null): Promise<void>;
  /**
   * COR-2524 — records what a run has used and cost so far, after one of its steps. It writes only
   * a task that has a record and has not settled (the settlement carries the run's own total, and a
   * later step figure must never replace it), applies in the order it was asked for the task, and
   * does not count as a change of the record: it moves no `revision`.
   */
  recordUsage(taskId: string, usage: TaskUsage): Promise<void>;
  /**
   * COR-3643 — adds a child run that started after its task settled, which only an approved call
   * dispatches, to who the task billed: it reads `unknown` while the child runs, then who it
   * `billed`. It writes only a settled record that holds a usage, and does not count as a change of
   * the record. The children of one run may be recorded by several processes, in any order.
   * Resolves whether the task was one.
   */
  recordLateChildBilling(
    taskId: string,
    childRunId: string,
    billed?: readonly BillingSource[],
  ): Promise<boolean>;
  /**
   * COR-2534 — stores the text a model wrote about why a task failed, replacing the one it held. It
   * writes only a task that has failed, and does not count as a change of the record: it moves no
   * `revision` and leaves the run's `usage` as it was. The write is fenced on `fence`, the identity
   * of the failure the model was asked about (`modelExplanationFenceOf`, read before the model was
   * called): the model call takes time, and a purge of the chat's content, or the real end of a run
   * inferred `owner-lost`, can land in it. Resolves `stored` when the explanation is stored, and
   * `stale` when it is not: no record, a task that has not failed, or a record that changed since
   * the fence was read. A stale explanation is never stored.
   */
  recordModelExplanation(
    taskId: string,
    explanation: TaskModelExplanation,
    fence: ModelExplanationFence,
  ): Promise<'stored' | 'stale'>;
  /**
   * COR-2526 — records that the Bureau saw a task's run stall (`stalledAt`, an ISO 8601 instant on
   * the Bureau's clock), or that it no longer does (`null`). It writes only a task that has a record
   * and has not settled, so a stall never outlives or resurrects a terminal state, applies in the
   * order it was asked for the task, and does not count as a change of the record. Resolves `true`
   * when the record changed: a stall that begins, or one that clears. A stall already recorded
   * resolves `false` and keeps the instant it began at.
   */
  recordStall(taskId: string, stalledAt: string | null): Promise<boolean>;
  /**
   * COR-2526 — records that the run's toolbox reported a loop (`at`, an ISO 8601 instant on the
   * Bureau's clock). It writes only a task that has a record and has not settled, and resolves
   * `true` only the first time: a task is `looping` from then until it settles, and a repeated
   * report changes nothing.
   */
  recordLooping(taskId: string, at: string): Promise<boolean>;
  /**
   * COR-2527 — records that a step found a run's cost over the spend threshold. Unlike a stall or a
   * loop it is written to a task that has settled too, because a run's last step can be judged
   * after its settlement landed. It is the run's holder's write, applies in the order it was asked
   * for the task, does not count as a change of the record, and resolves `true` only the first
   * time: a task is `overspending` from then on, and a repeated report changes nothing.
   */
  recordOverspending(taskId: string, overspending: TaskOverspending): Promise<boolean>;
  /**
   * COR-2527 — every task that asks for attention now (`stalled`, `looping` or `overspending`), for
   * the attention feed. The tasks of a tried agent are left out, as a listing leaves them out.
   */
  attentionRuns(): Promise<readonly TaskAttentionRun[]>;
  /**
   * COR-2531 — records the step the task's run is on a second or later try of, or that none is
   * (`null`). It writes only a task that has a record and has not settled (the settlement drops it),
   * only for the process that holds the run, and applies in the order it was asked for the task; it
   * does not count as a change of the record. Resolves `true` when the record changed.
   */
  recordRetrying(taskId: string, retrying: TaskRetrying | null): Promise<boolean>;
  /** Removes a record whose task never started. */
  discard(taskId: string, reservationFence?: number): Promise<void>;
  /**
   * Binds a task to the session incarnation its run turned out to run in (COR-1482). A schedule's
   * fire is written before the session it runs in exists, and a fresh session gets its
   * incarnation when the fire first saves it, so the record is written unbound (`''`, a context
   * that is only a run) and bound here once the incarnation is known. A task already bound
   * keeps the incarnation it has. Resolves `false`, writing nothing, when the task has no record
   * or is already bound.
   */
  bindIncarnation(taskId: string, incarnation: string): Promise<boolean>;
  /**
   * The records of a context's schedule fires that have not been settled: the fires running, as
   * far as this registry knows. They are not in Bureau's run store, so they are what makes a
   * context live (and what deleting it must cancel) beside the runs the store holds. A fire
   * not yet bound to a session incarnation is the context's whichever incarnation it has; a
   * bound one belongs to `incarnation` like any task, so a context recreated under the same id
   * does not inherit its predecessor's fire.
   */
  unsettledFiresOfContext(
    contextId: string,
    incarnation: string | undefined,
  ): Promise<readonly TaskRecord[]>;
  /**
   * The ids of every task record of one incarnation of a context, read from the durable context
   * index, so it names tasks of runs this process no longer holds (COR-1911). A task not yet
   * bound to an incarnation is the context's whichever incarnation it has, as for
   * {@link unsettledFiresOfContext}.
   */
  taskIdsOfContext(contextId: string, incarnation: string | undefined): Promise<readonly string[]>;
  /**
   * Calls `listener` with the task's view once it is settled, and once only, whether the
   * settlement was recorded by the run's end or by a cancellation. Returns the function that
   * stops listening. A task already settled is not announced: read it with {@link get}.
   */
  onSettled(taskId: string, listener: SettledListener): () => void;
  /**
   * Calls `listener` with the task's view each time {@link announceChanged} finds it changed, for
   * as long as it listens (COR-1596). Returns the function that stops listening.
   */
  onChanged(taskId: string, listener: (view: TaskView) => void): () => void;
  /**
   * Tells the task's listeners that a review of it opened or closed, which changes what its view
   * says without a write to its record. Those waiting for it to settle are told too, once the
   * closing of its last review is what lets a settled task read as over. Does nothing when no one
   * listens.
   */
  announceChanged(taskId: string): Promise<void>;
  /**
   * Tells the registry that a review of the task was closed by another process (COR-1613): its
   * stale copy here is dropped, then those following the task are told, as for a review closed
   * here, so the task's end reaches a stream this process serves.
   */
  reviewClosedElsewhere(taskId: string, reviewId: string, eventKind: string): Promise<void>;
  /**
   * Records how a task ended. The latest settlement wins, with the answer kept, and only the first
   * is announced as a settlement, except that a settlement with
   * {@link TASK_OWNER_LOST_FINISH_REASON} (COR-1946) is an inference, so the one that replaces it is
   * announced as the first. Resolves `false`, writing nothing, when the task has no record.
   */
  recordSettled(taskId: string, settlement: TaskSettlement): Promise<boolean>;
  /**
   * COR-1946 — settles a task whose owning process is gone. Writes only when the task is still
   * unsettled, is still owned by `ownerProcess`, and `lease.key` still holds exactly
   * `lease.expected` (`null` for no record): a renewal of the lease, or any settlement, that lands
   * first defeats it. One attempt. Resolves `'written'`; `'lost-race'` when the record or the lease
   * changed between the reads and the write (worth judging again); or `'not-applicable'` when the
   * task is gone, already settled, unreadable or owned by another process (nothing to judge).
   */
  saveExternalCheckpoint(
    taskId: string,
    checkpoint: TaskRecord['externalCheckpoint'],
  ): Promise<void>;
  claimExternalTask(
    record: TaskRecord,
    lease: { readonly key: string; readonly expected: string | null },
  ): Promise<boolean>;
  settleAbandoned(
    taskId: string,
    ownerProcess: string,
    lease: { readonly key: string; readonly expected: string | null },
    settlement: TaskSettlement,
  ): Promise<'written' | 'lost-race' | 'not-applicable'>;
  /**
   * A bound, not a barrier. Waits up to `maximumTurns` event-loop turns (default 50; by turn, not
   * by clock) for the cleanup acknowledgements the registry is following to arrive, then waits
   * for every write it started to land. An acknowledgement that arrives within the bound is
   * recorded before this resolves; one that arrives later is not waited for, so after a shutdown
   * it is not recorded and its task keeps `cleanup-pending`: nothing here can know that an
   * acknowledgement is never coming. A
   * shutdown awaits it after the runs have been ended, so the cleanup of a run that ended as the
   * engine was disposed is recorded when the engine acknowledges it promptly, before storage
   * closes.
   */
  idle(maximumTurns?: number): Promise<void>;
  /**
   * Resolves once every settlement and cleanup write now in flight has landed (or failed),
   * including any that begin while it waits. A shutdown awaits it before storage closes.
   */
  flush(): Promise<void>;
  /**
   * COR-3643 — resolves once a settlement this process is writing for the task has landed or failed,
   * and at once when there is none. A run's end reaches its streams in the turn the write starts, so
   * a stream that serves the record's usage waits here. Unlike {@link flush} it waits for no other
   * task, and for nothing the settlement is announced to.
   */
  settlementWritten(taskId: string): Promise<void>;
  /** The records of tasks that have not been settled: the ones a crash may have left so. */
  unsettled(): Promise<readonly TaskRecord[]>;
  /**
   * The records of schedule fires that have been settled (COR-1594). A boot reads them to append the
   * history event of a fire whose process died between writing the settlement and appending it.
   */
  settledFires(): Promise<readonly TaskRecord[]>;
  /**
   * The records a history repair may owe (COR-1669): every session run's record that is marked
   * resync-pending or has settled. A schedule fire and a catalog task write no `run.*` events and
   * are never listed.
   */
  resyncCandidates(): Promise<readonly TaskRecord[]>;
  /**
   * Marks a task resync-pending without counting it as a change of the task. Resolves `false`
   * when the task has no record.
   */
  markResyncPending(taskId: string): Promise<boolean>;
  /**
   * Clears the mark, but only while the record is still at `revision`: a change that landed since
   * the repair read the task keeps the repair owed. Resolves whether the mark is clear.
   */
  clearResyncPending(taskId: string, revision: number): Promise<boolean>;
  /**
   * Follows a task's `closed()` acknowledgement and records where its cleanup
   * ended. A second call for a task already followed returns the first.
   */
  watchCleanup(taskId: string, closed: Promise<CleanupAcknowledgement>): Promise<TaskCleanupState>;
  /** Deletes a task's record, as its run is deleted. */
  remove(taskId: string): Promise<void>;
  /**
   * The ids in `keep`, with every run of each A2A task that has a run of its own to keep: one that
   * has not settled, settled since `cutoffMs`, waits on a review, or is in `keep`. `isOwed` says
   * whether a task waits for its next run to start, which keeps it too. A task's runs end together,
   * so its caller reads it under its first id until the last of them is due.
   */
  withWholeA2ATasks(
    cutoffMs: number,
    keep: ReadonlySet<string>,
    isOwed: (contextId: string, taskId: string) => Promise<boolean>,
  ): Promise<ReadonlySet<string>>;
  /**
   * Deletes the record of every task that settled before `cutoffMs` and whose run
   * this process no longer holds, except the ids in `keep` and the tasks with a review
   * still pending. A run the Bureau still
   * holds is deleted through `deleteRun`, which removes its record. Resolves how
   * many records it removed. `onRemoved` hears each record it removed, once it is gone, so
   * state kept for a task past its settling can end with it; a listener that throws is its own
   * failure, never the removal's. `beforeRemove` runs first, for state that must be gone
   * before the record is: when it throws, the failure is diagnosed and the record is kept,
   * so a later pass retries it.
   */
  expire(
    cutoffMs: number,
    keep: ReadonlySet<string>,
    onRemoved?: (record: TaskRecord) => Promise<void> | void,
    beforeRemove?: (record: TaskRecord) => Promise<void>,
  ): Promise<number>;
  /**
   * Empties the history of every task of one incarnation of a context, keeping
   * its status and cleanup. Resolves how many records it changed.
   */
  clearHistory(contextId: string, incarnation: string): Promise<number>;
  /**
   * COR-1934 — drops the text of a task, for a chat whose content is purged: its settlement's
   * failure message (which can quote what was said), a catalog task's recorded answer, and the
   * history of a task that is a context of its own (a delegated child's input). The settlement's
   * time, status and finish reason stay. Resolves whether the record changed; a record with
   * nothing to drop, or none, is left as it is.
   */
  redactSettlement(taskId: string): Promise<boolean>;
  /**
   * Reports where the cleanup of each given task stands, waiting up to
   * `waitMilliseconds` (none, at zero) for acknowledgements still outstanding. A
   * cleanup that has not been acknowledged by then is `cleanup-pending`.
   */
  settleCleanup(
    tasks: readonly { readonly taskId: string; readonly closed: Promise<CleanupAcknowledgement> }[],
    waitMilliseconds: number,
  ): Promise<readonly { readonly taskId: string; readonly cleanup: TaskCleanupState }[]>;
  get(
    taskId: string,
    readOptions?: { readonly refreshReviews?: boolean },
  ): Promise<TaskView | undefined>;
  /** A task's own message history; `undefined` for a task this registry does not hold. */
  history(taskId: string): Promise<readonly TaskMessage[] | undefined>;
  /** The owner of record of a task, or `undefined` when no record exists. */
  ownerOf(taskId: string): Promise<string | undefined>;
  /** A task's record, as stored. */
  record(taskId: string): Promise<TaskRecord | undefined>;
  /**
   * COR-3502 — holds why the host refused a run that is still going, until its settlement is
   * written: a failed one keeps it. A run that settles in another process keeps none.
   */
  noteRefusal(taskId: string, refusal: RunRefusal): void;
  /**
   * COR-3502 — why the host refused a failed task, or `undefined`. Says nothing about who may read
   * it: that is the caller's to decide.
   */
  refusalOf(taskId: string): Promise<RunRefusal | undefined>;
  /**
   * COR-3671 — writes which Worker the run uses, in place of what the record held. Resolves once it
   * is stored. Written by the run's holder alone, and for an id with no task not at all.
   */
  recordWorker(taskId: string, worker: RunWorker | RunWorkerEnding): Promise<void>;
  /**
   * COR-3671 — the Worker a task's run uses, or `undefined`. Says nothing about who may read it:
   * that is the caller's to decide.
   */
  workerOf(taskId: string): Promise<RunWorker | undefined>;
  /** COR-3671 — the host's code for why a step on the Worker ended, or `undefined` for none. */
  workerReasonOf(taskId: string): Promise<string | undefined>;
  /**
   * What each context is doing, answered for the whole set in one query, from the context's
   * latest task alone. Only the tasks of the context's incarnation count (see
   * {@link belongsToIncarnation}): `incarnations` names the one a caller has authorized for a
   * context, and a context it does not name is read at the incarnation it has now.
   */
  activityOf(
    contextIds: readonly string[],
    incarnations?: ReadonlyMap<string, string>,
  ): Promise<ReadonlyMap<string, ContextActivity>>;
  /**
   * Cancels a task and reports where its cleanup stands. With `waitMilliseconds`
   * above zero it waits that long for the acknowledgement; at zero it does not
   * wait, and `tasks.get().cleanup` carries the receipt later.
   */
  cancel(taskId: string, waitMilliseconds: number): Promise<TaskCancelOutcome | undefined>;
}

/** What {@link createTaskRegistry} needs. */
export interface CreateTaskRegistryOptions {
  /** The Bureau's key-value store; omitted for an ephemeral Bureau, which keeps records in memory. */
  readonly kv: ConditionalTextValueStore | undefined;
  readonly clock: { readonly nowISO: () => string };
  readonly identifiers: RuntimeIdentifiers;
  readonly host: TaskRegistryHost;
  readonly diagnose: (message: string, cause?: unknown) => void;
  /**
   * COR-1946 — this process's id, stamped on every record the registry admits as
   * {@link TaskRecord.ownerProcess}. Omitted for a Bureau with no persistent store, which has no
   * second process and so no owner to tell apart.
   */
  readonly processId?: string | undefined;
  /**
   * Told, after {@link TaskRegistry.recordSettled} has written the settlement and announced it
   * here, of each schedule fire it settled (COR-1594). The Bureau records the fire's end in the
   * durable history from here, which is how a stream another process serves learns of it. A
   * rejection is diagnosed, never thrown into the settlement.
   */
  readonly onFireSettled?: ((record: TaskRecord) => Promise<void>) | undefined;
  /** Told once after a task's first terminal state is committed. */
  readonly onSettled?: ((record: TaskRecord) => Promise<void>) | undefined;
  /**
   * Told once per followed task after its cleanup acknowledgement has been written to its record
   * (COR-1721), with the cleanup state the record now holds. Not told when the write fails or the
   * record is gone. A throw is diagnosed, never thrown into the watcher.
   */
  readonly onCleanupAcknowledged?:
    ((taskId: string, cleanup: TaskCleanupState) => void) | undefined;
}

/** The task state a settled run maps to. */
export function settledTaskState(
  status: 'completed' | 'error' | 'aborted',
  finishReason: string | undefined,
): TaskSettlement['status'] {
  if (status === 'aborted') return 'canceled';
  if (status === 'error') return 'failed';
  if (finishReason === 'aborted') return 'canceled';
  return isFailureFinishReason(finishReason) ? 'failed' : 'completed';
}

/** The cleanup state an acknowledgement stands for. */
export function cleanupStateOf(acknowledgement: CleanupAcknowledgement): TaskCleanupState {
  switch (acknowledgement.status) {
    case 'not-required':
    case 'completed':
      return 'cleaned-up';
    case 'failed':
      return 'cleanup-failed';
    case 'unresolved':
      return acknowledgement.reason === 'unknown-effect' ? 'unknown-outcome' : 'cleanup-unresolved';
  }
}

/** Least settled first: the order an aggregate over several tasks resolves by. */
const CLEANUP_SETTLEDNESS: readonly TaskCleanupState[] = [
  'cancel-requested',
  'cleanup-pending',
  'canceled',
  'cleanup-unresolved',
  'unknown-outcome',
  'cleanup-failed',
  'cleaned-up',
];

/**
 * The aggregate of several tasks' cleanup states: the least settled wins, so a
 * pending cleanup on any task is `cleanup-pending`. A request still outstanding
 * reads as pending, and a stop with no acknowledgement behind it reads as
 * unresolved, so the aggregate never claims cleanup nothing supports.
 */
export function aggregateCleanup(
  states: readonly TaskCleanupState[],
): Exclude<TaskCleanupState, 'cancel-requested' | 'canceled'> | undefined {
  let least: TaskCleanupState | undefined;
  for (const state of states) {
    if (
      least === undefined ||
      CLEANUP_SETTLEDNESS.indexOf(state) < CLEANUP_SETTLEDNESS.indexOf(least)
    ) {
      least = state;
    }
  }
  if (least === undefined) return undefined;
  if (least === 'cancel-requested') return 'cleanup-pending';
  if (least === 'canceled') return 'cleanup-unresolved';
  return least;
}

/**
 * The text of the user message that started a catalog run, for the task's own
 * history: the text input itself, the text parts of a part-array input, or the
 * latest visible user row of a conversation input. `undefined` when there is none.
 */
export function originatingMessageText(input: AgentInput): string | undefined {
  if (typeof input === 'string') return input;
  if (Array.isArray(input)) {
    const text = input.flatMap((part) => (part.type === 'text' ? [part.text] : [])).join('\n');
    return text === '' ? undefined : text;
  }
  const { conversation } = input as Exclude<AgentInput, string | readonly unknown[]>;
  for (const id of [...conversation.ids].toReversed()) {
    const message = getOwn(conversation.messages, id);
    if (message?.role === 'user' && !message.hidden) return messageText(message);
  }
  return undefined;
}

/**
 * Whether a task belongs to one incarnation of its context: the one predicate every per-context
 * task read answers by (`list` with a `contextId`, `activityOf`, `clearHistory`), so they cannot
 * disagree. A context deleted and created again under the same id is a new one, and its
 * predecessor's tasks are not its own. A catalog record has `incarnation: ''`, so it belongs to
 * a context with no session and to none that has one; `incarnation` is `undefined` for a context
 * with no live session.
 */
export function belongsToIncarnation(
  record: Pick<TaskRecord, 'incarnation'>,
  incarnation: string | undefined,
): boolean {
  return record.incarnation === (incarnation ?? '');
}

function recordKey(taskId: string): string {
  return `${TASK_RECORD_KEY_PREFIX}${encodeStorageKeyComponent(taskId)}`;
}

function contextIndexPrefix(contextId: string): string {
  return `${TASK_CONTEXT_INDEX_KEY_PREFIX}${encodeStorageKeyComponent(contextId)}:`;
}

function contextIndexKey(contextId: string, taskId: string): string {
  return `${contextIndexPrefix(contextId)}${encodeStorageKeyComponent(taskId)}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const SETTLED_STATES: ReadonlySet<unknown> = new Set(['completed', 'failed', 'canceled']);
const CLEANUP_STATES: ReadonlySet<unknown> = new Set<TaskCleanupState>([
  'cancel-requested',
  'canceled',
  'cleanup-pending',
  'cleaned-up',
  'cleanup-failed',
  'cleanup-unresolved',
  'unknown-outcome',
]);

function isTimestamp(value: unknown): value is string {
  return typeof value === 'string' && Number.isFinite(Date.parse(value));
}

function isStringOrNull(value: unknown): boolean {
  return value === null || typeof value === 'string';
}

function isTaskMessage(value: unknown): boolean {
  return (
    isRecord(value) &&
    typeof value['messageId'] === 'string' &&
    value['role'] === 'user' &&
    typeof value['text'] === 'string' &&
    isTimestamp(value['createdAt'])
  );
}

function isTaskSettlement(value: unknown): boolean {
  if (!isRecord(value)) return false;
  const answer = value['answer'];
  return (
    isTimestamp(value['at']) &&
    SETTLED_STATES.has(value['status']) &&
    isStringOrNull(value['finishReason']) &&
    isStringOrNull(value['message']) &&
    (answer === undefined ||
      (isRecord(answer) &&
        typeof answer['text'] === 'string' &&
        typeof answer['truncated'] === 'boolean'))
  );
}

const ACKNOWLEDGEMENT_STATUSES: ReadonlySet<unknown> = new Set([
  'not-required',
  'completed',
  'failed',
  'unresolved',
]);

const UNRESOLVED_REASONS: ReadonlySet<unknown> = new Set([
  'timed-out',
  'unreachable',
  'persistence-failed',
  'unknown-effect',
]);

function isCleanupAcknowledgement(value: unknown): boolean {
  if (!isRecord(value) || !ACKNOWLEDGEMENT_STATUSES.has(value['status'])) return false;
  return value['status'] !== 'unresolved' || UNRESOLVED_REASONS.has(value['reason']);
}

function isPendingWakeup(value: unknown): boolean {
  return isRecord(value) && typeof value['wakeAt'] === 'number' && Number.isFinite(value['wakeAt']);
}

function isStoredTaskAttention(value: unknown): boolean {
  return (
    isRecord(value) &&
    (value['stalledSince'] === undefined || isTimestamp(value['stalledSince'])) &&
    (value['loopingSince'] === undefined || isTimestamp(value['loopingSince']))
  );
}

function isTaskOverspending(value: unknown): boolean {
  return (
    isRecord(value) &&
    isTimestamp(value['since']) &&
    typeof value['thresholdUsd'] === 'number' &&
    Number.isFinite(value['thresholdUsd'])
  );
}

/** Whether a stored value is a task record in every field a reader depends on. */
function isTaskRecord(value: unknown): value is TaskRecord {
  return (
    isRecord(value) &&
    value['schemaVersion'] === 1 &&
    typeof value['taskId'] === 'string' &&
    typeof value['contextId'] === 'string' &&
    typeof value['incarnation'] === 'string' &&
    isStringOrNull(value['agentName']) &&
    typeof value['owner'] === 'string' &&
    (value['reservationFence'] === undefined ||
      (typeof value['reservationFence'] === 'number' &&
        Number.isSafeInteger(value['reservationFence']) &&
        value['reservationFence'] > 0)) &&
    (value['actor'] === undefined || typeof value['actor'] === 'string') &&
    (value['kind'] === undefined || value['kind'] === 'schedule-fire') &&
    (value['external'] === undefined || value['external'] === true) &&
    (value['startedBy'] === undefined || isRunStarter(value['startedBy'])) &&
    (value['a2aTask'] === undefined || typeof value['a2aTask'] === 'string') &&
    (value['continuesRunId'] === undefined || typeof value['continuesRunId'] === 'string') &&
    (value['ownerProcess'] === undefined || typeof value['ownerProcess'] === 'string') &&
    (value['pendingWakeup'] === undefined || isPendingWakeup(value['pendingWakeup'])) &&
    (value['attention'] === undefined || isStoredTaskAttention(value['attention'])) &&
    (value['overspending'] === undefined || isTaskOverspending(value['overspending'])) &&
    (value['failure'] === undefined || isTaskFailure(value['failure'])) &&
    (value['retrying'] === undefined || isTaskRetrying(value['retrying'])) &&
    (value['modelExplanation'] === undefined ||
      isTaskModelExplanation(value['modelExplanation'])) &&
    (value['workflow'] === undefined || isStoredTaskWorkflow(value['workflow'])) &&
    (value['origin'] === undefined || isStoredTaskOrigin(value['origin'])) &&
    isTimestamp(value['createdAt']) &&
    Array.isArray(value['history']) &&
    value['history'].every(isTaskMessage) &&
    (value['settled'] === undefined || isTaskSettlement(value['settled'])) &&
    (value['cleanup'] === undefined || CLEANUP_STATES.has(value['cleanup'])) &&
    (value['cleanupAcknowledgement'] === undefined ||
      isCleanupAcknowledgement(value['cleanupAcknowledgement']))
  );
}

/**
 * The late children a record says are running. A damaged list does not hide the run: it reads as one
 * child nobody can name, which never finishes, because nothing says that those it held have.
 */
function lateChildrenOf(record: TaskRecord): readonly string[] {
  const stored = record.lateChildren;
  if (stored === undefined) return [];
  const readable =
    Array.isArray(stored) && stored.every((child): child is string => typeof child === 'string');
  return readable ? stored : ['unreadable'];
}

function parseRecord(key: string, raw: string): TaskRecord {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw new Error(`The task record at "${key}" is not valid JSON.`, { cause: error });
  }
  if (!isTaskRecord(parsed)) throw new Error(`The value at "${key}" is not a task record.`);
  return parsed;
}

/**
 * Whether a view passes the `failedStep` and `retrying` filters (COR-2531). A label is compared as
 * the characters a failure keeps (`truncateFailureText`), as the engine compares its own.
 */
function matchesFailureFilters(
  view: Pick<TaskView, 'failure' | 'retrying'>,
  query: Pick<TaskQuery, 'failedStep' | 'retrying'>,
): boolean {
  return (
    (query.failedStep === undefined ||
      view.failure?.step?.label === truncateFailureText(query.failedStep)) &&
    (query.retrying === undefined || (view.retrying !== null) === query.retrying)
  );
}

function truncate(text: string, limit: number): string {
  return text.length <= limit ? text : text.slice(0, limit);
}

/** Builds the registry over `options.kv`, or over memory when the Bureau has none. */
export function createTaskRegistry(options: CreateTaskRegistryOptions): TaskRegistry {
  const { clock, identifiers, host, diagnose } = options;
  const kv = options.kv ?? textValueStore(new MemoryStorage());
  const watchers = new Map<string, Promise<TaskCleanupState>>();
  /** Where each followed task's cleanup stands, set as soon as its acknowledgement arrives. */
  const observed = new Map<string, TaskCleanupState>();
  /** The latest wakeup write queued for each task, so a task's wakeup writes apply in order (COR-1987). */
  const wakeupWrites = new Map<string, Promise<void>>();
  /** COR-3502 — the refusal noted for each run whose settlement is not yet written. */
  const notedRefusals = new Map<string, RunRefusal>();
  /** Who is waiting to be told a task has settled (COR-1482). */
  const settledListeners = new Map<string, Set<SettledListener>>();
  /** Who is waiting to be told a task's view changed (COR-1596). */
  const changedListeners = new Map<string, Set<(view: TaskView) => void>>();

  /**
   * The record at `key`, or `undefined` when its value cannot be read: another version, or
   * not a record at all. It is diagnosed and skipped, never thrown, so one bad value cannot
   * fail listing, retention or deletion for every other task (as the command ledger does).
   */
  function readable(key: string, raw: string): TaskRecord | undefined {
    try {
      return parseRecord(key, raw);
    } catch (error) {
      diagnose(`Skipped an unreadable task record at "${key}"`, error);
      return undefined;
    }
  }

  /** Settlement and cleanup writes in flight, so a shutdown can wait for them. */
  const inFlight = new Set<Promise<unknown>>();
  function track<T>(write: Promise<T>): Promise<T> {
    inFlight.add(write);
    const finished = () => void inFlight.delete(write);
    write.then(finished, finished);
    return write;
  }

  /** The settlement being written for each task, for {@link TaskRegistry.settlementWritten}. */
  const settlementWrites = new Map<string, Promise<unknown>>();
  function trackSettlement<T>(taskId: string, write: Promise<T>): Promise<T> {
    settlementWrites.set(taskId, write);
    const finished = (): void => {
      if (settlementWrites.get(taskId) === write) settlementWrites.delete(taskId);
    };
    write.then(finished, finished);
    return track(write);
  }

  /**
   * The latest usage, stall or loop write queued for each task (COR-2524, COR-2526), so a task's
   * live writes apply in the order they were asked: two compare-and-swap loops racing would otherwise
   * let the earlier figure commit last.
   */
  const liveWrites = new Map<string, Promise<unknown>>();

  /** Runs `write` after the task's earlier live writes, tracked so a shutdown waits for it. */
  function queueLiveWrite<T>(taskId: string, write: () => Promise<T>): Promise<T> {
    const queued = (liveWrites.get(taskId) ?? Promise.resolve()).then(write);
    const release = (): void => {
      if (liveWrites.get(taskId) === chain) liveWrites.delete(taskId);
    };
    const chain: Promise<unknown> = queued.then(release, release);
    liveWrites.set(taskId, chain);
    return track(queued);
  }

  /** The record with `attention` as given, left out of the record altogether when it holds nothing. */
  function withAttention(record: TaskRecord, attention: StoredTaskAttention): TaskRecord {
    const { attention: _previous, ...rest } = record;
    const kept: StoredTaskAttention = {
      ...(attention.stalledSince === undefined ? {} : { stalledSince: attention.stalledSince }),
      ...(attention.loopingSince === undefined ? {} : { loopingSince: attention.loopingSince }),
    };
    return Object.keys(kept).length === 0 ? rest : { ...rest, attention: kept };
  }

  /**
   * COR-3643 — what each task's record held before this process first wrote its usage: `undefined`
   * for a run this process started, and what an earlier process learned for one it took over. Kept
   * once that first write commits, so a source that no longer holds (a child still running when a
   * step was written) is not carried from this process's own writes.
   */
  const inheritedUsage = new Map<string, TaskUsage | undefined>();

  /** The record's usage, or `undefined` when it has none or holds one this build cannot read. */
  function usageOf(record: TaskRecord): TaskUsage | undefined {
    if (record.usage === undefined || isTaskUsage(record.usage)) return record.usage;
    diagnose(
      `Ignored the unreadable usage of task "${record.taskId}"`,
      new Error(`The usage of task "${record.taskId}" is not one this version can read.`),
    );
    return undefined;
  }

  /** `usage` with what the task's record held before this process, and a way to keep that. */
  function usageWrite(taskId: string, usage: TaskUsage) {
    let inherited: TaskUsage | undefined;
    return {
      over(record: TaskRecord): TaskUsage {
        inherited = inheritedUsage.has(taskId) ? inheritedUsage.get(taskId) : usageOf(record);
        return withInheritedAccounting(inherited, usage);
      },
      committed: () => void inheritedUsage.set(taskId, inherited),
    };
  }

  async function read(taskId: string): Promise<TaskRecord | undefined> {
    const key = recordKey(taskId);
    const raw = await kv.get(key);
    return raw === null ? undefined : readable(key, raw);
  }

  /**
   * Applies `mutate` to the stored record with a compare-and-swap; no record, no write. With
   * `fenced`, the write is the run's holder's alone (COR-2526). Under `workflow-lease` a process
   * that loses its claim (its renewal failed after a pause) keeps driving the run until it
   * settles, so its liveness watchdog goes on writing usage, stalls and loops, which would land on
   * the successor's record. The claim is read before each attempt; a run another process holds
   * writes nothing (and `mutate` is never called); and the swap also requires the claim's holder
   * record to be unchanged ({@link TaskRegistryHost.claimFence}), so a takeover after the read fails
   * the swap and the retry sees the successor.
   */
  async function update(
    taskId: string,
    mutate: (record: TaskRecord) => TaskRecord | undefined,
    counted = true,
    alsoWrite?: (next: TaskRecord) => readonly TextValueStoreBatchOperation[],
    fenced = false,
  ): Promise<boolean> {
    const key = recordKey(taskId);
    for (let attempt = 0; attempt < MAX_UPDATE_ATTEMPTS; attempt += 1) {
      const claim = fenced ? await host.claimFence?.(taskId) : undefined;
      if (claim?.elsewhere === true) return false;
      const raw = await kv.get(key);
      if (raw === null) return false;
      const current = readable(key, raw);
      // A record this build cannot read is left as it is.
      if (current === undefined) return false;
      const next = mutate(current);
      if (next === undefined) return true;
      const committed = await kv.conditionalBatch(
        [{ key, expectedValue: raw }, ...(claim === undefined ? [] : [claim.holder])],
        [
          {
            type: 'set',
            key,
            value: JSON.stringify(
              counted ? { ...next, revision: (current.revision ?? 0) + 1 } : next,
            ),
          },
          ...(alsoWrite?.(next) ?? []),
        ],
      );
      if (committed) return true;
    }
    throw new Error(`Could not update the task record for "${taskId}" after repeated conflicts.`);
  }

  function reviewsByRun(reviews: readonly PendingReview[]): Map<string, PendingReview[]> {
    const grouped = new Map<string, PendingReview[]>();
    for (const review of reviews) {
      const held = grouped.get(review.runId) ?? [];
      held.push(review);
      grouped.set(review.runId, held);
    }
    return grouped;
  }

  function viewOf(record: TaskRecord, reviews: readonly PendingReview[] | undefined): TaskView {
    const live = host.liveTask(record.taskId);
    const usage = usageOf(record);
    const openWaits: TaskOpenWait[] = (reviews ?? []).map((review) =>
      review.kind === 'human-wait'
        ? { kind: 'human-wait', reviewId: review.id, signalName: review.signalName }
        : { kind: 'tool-approval', reviewId: review.id, callId: review.approval.callId },
    );
    let status: TaskState;
    let finishReason: string | null;
    let statusMessage: string | null;
    if (live?.phase === 'submitted') {
      status = 'submitted';
      finishReason = null;
      statusMessage = null;
    } else if (live === undefined || live.phase === 'running' || live.phase === 'aborting') {
      if (live === undefined && record.settled !== undefined) {
        status = record.settled.status;
        finishReason = record.settled.finishReason;
        statusMessage = record.settled.message;
      } else {
        status = 'working';
        finishReason = null;
        statusMessage = null;
      }
    } else {
      status = settledTaskState(live.phase, live.finishReason);
      finishReason = live.finishReason ?? null;
      statusMessage =
        status === 'failed'
          ? truncate(
              live.error ?? live.finishReason ?? 'The task failed.',
              TASK_STATUS_MESSAGE_LIMIT,
            )
          : null;
    }
    // A parked tool approval can outlive the invocation that requested it. When Stop closes that
    // approval, its task record is canceled even though the invocation itself remains completed.
    // The task outcome is authoritative for the task view in that narrow state.
    if (record.settled?.status === 'canceled') {
      status = 'canceled';
      finishReason = record.settled.finishReason;
      statusMessage = record.settled.message;
    }
    // A pending review holds a task open: it is waiting on its requester, even when
    // the run that raised it has already ended its steps. A task that failed or was
    // canceled is that, whatever is still open.
    if (
      openWaits.length > 0 &&
      (status === 'completed' || status === 'working' || status === 'submitted')
    ) {
      status = 'input-required';
    }
    let cleanup: TaskCleanupState | null = record.cleanup ?? null;
    if (cleanup === null && live?.phase === 'aborting') cleanup = 'cancel-requested';
    if (cleanup === null && live?.phase === 'aborted' && watchers.has(record.taskId)) {
      cleanup = 'cleanup-pending';
    }
    const updatedAt =
      record.settled?.at ??
      (live?.updatedAt === undefined ? record.createdAt : new Date(live.updatedAt).toISOString());
    // COR-1987 — a recorded wakeup is shown only while it still holds.
    const wakeAt =
      status === 'working' &&
      record.pendingWakeup !== undefined &&
      record.pendingWakeup.wakeAt > Date.parse(clock.nowISO())
        ? new Date(record.pendingWakeup.wakeAt).toISOString()
        : null;
    // COR-2526 — attention shows only for a task that has not ended, and a stall only while no
    // person is asked anything: a run parked on a review is waiting, not stalled.
    const open =
      record.settled === undefined &&
      (status === 'working' || status === 'submitted' || status === 'input-required');
    const stalledSince =
      open && status !== 'input-required' ? (record.attention?.stalledSince ?? null) : null;
    const attention: TaskAttention[] = [
      ...(stalledSince === null ? [] : (['stalled'] as const)),
      ...(open && record.attention?.loopingSince !== undefined ? (['looping'] as const) : []),
      // COR-2527 — a cost over the threshold stays after the run ends.
      ...(record.overspending === undefined ? [] : (['overspending'] as const)),
    ];
    // COR-2531 — a step on its second or later try shows only while the task runs, and why a task
    // failed only once it has: a settled task is never retrying, and a running one has not failed.
    const retrying = open && status === 'working' ? (record.retrying ?? null) : null;
    const failure = status === 'failed' ? failureViewOf(record.failure) : null;
    return {
      id: record.taskId,
      contextId: record.contextId,
      agentName: record.agentName,
      owner: record.owner,
      actor: record.actor ?? null,
      kind: taskViewKindOf(record),
      origin: taskOriginView(record.origin),
      status,
      finishReason,
      statusMessage,
      createdAt: record.createdAt,
      updatedAt,
      cleanup,
      openWaits,
      wakeAt,
      workflow: workflowViewOf(
        record,
        status === 'completed' || status === 'failed' || status === 'canceled',
      ),
      // COR-3643 — a late child still running bills someone not yet known.
      usage:
        usage === undefined
          ? null
          : taskUsageView(
              withChildSources(usage, lateChildrenOf(record).length === 0 ? [] : ['unknown']),
            ),
      attention,
      stalledSince,
      failure,
      retrying,
    };
  }

  async function recordsOfContext(contextId: string): Promise<TaskRecord[]> {
    const records: TaskRecord[] = [];
    for (const key of await kv.list(contextIndexPrefix(contextId))) {
      const taskId = await kv.get(key);
      if (taskId === null) continue;
      const record = await read(taskId);
      if (record !== undefined) records.push(record);
    }
    return records;
  }

  async function allRecords(): Promise<TaskRecord[]> {
    const records: TaskRecord[] = [];
    for (const key of await kv.list(TASK_RECORD_KEY_PREFIX)) {
      const raw = await kv.get(key);
      const record = raw === null ? undefined : readable(key, raw);
      if (record !== undefined) records.push(record);
    }
    return records;
  }

  /**
   * What a `siblingsOf` filter names right now (callers skip the call without one, so a listing
   * without the filter awaits exactly what it did before): the task's parent run, or `null` for a listing
   * that matches nothing (the task is absent, outside `owner`'s reach, or has no parent run).
   */
  async function resolveSiblings(
    owner: string | undefined,
    siblingsOf: string,
  ): Promise<TaskListingSiblings> {
    const named = await read(siblingsOf);
    const reachable = named !== undefined && (owner === undefined || named.owner === owner);
    return { of: siblingsOf, parent: reachable ? taskOriginParentOf(named.origin) : null };
  }

  async function matchingViews(
    query: Pick<
      TaskQuery,
      | 'owner'
      | 'contextId'
      | 'agentName'
      | 'status'
      | 'origin'
      | 'parentRunId'
      | 'parentContextId'
      | 'topLevelOnly'
      | 'workflow'
      | 'attention'
      | 'failedStep'
      | 'retrying'
    > &
      Pick<TaskListQuery, 'viewAs'>,
    siblings: TaskListingSiblings | null,
  ): Promise<TaskView[]> {
    let records =
      query.contextId === undefined ? await allRecords() : await recordsOfContext(query.contextId);
    if (query.contextId !== undefined) {
      // Only the context's current incarnation: a context deleted and recreated
      // under the same id is a new one, and its predecessor's tasks are not its own.
      const current = await host.currentIncarnation(query.contextId);
      records = records.filter((record) => belongsToIncarnation(record, current));
    }
    if (query.owner !== undefined) {
      records = records.filter((record) => record.owner === query.owner);
    }
    if (query.agentName !== undefined) {
      records = records.filter((record) => record.agentName === query.agentName);
    } else if (query.contextId === undefined) {
      // COR-1911: the runs of a tried agent are listed when they are asked for, by their context
      // or their agent, and not among the deployment's own work.
      records = records.filter((record) => !isTryAgentName(record.agentName ?? ''));
    }
    if (query.origin !== undefined) {
      records = records.filter((record) => record.origin?.kind === query.origin);
    }
    if (query.parentRunId !== undefined) {
      records = records.filter((record) => taskOriginParentOf(record.origin) === query.parentRunId);
    }
    if (query.parentContextId !== undefined) {
      records = records.filter(
        (record) => taskOriginParentContextOf(record.origin) === query.parentContextId,
      );
    }
    if (siblings !== null) {
      const { of, parent } = siblings;
      records = records.filter(
        (record) =>
          parent !== null && record.taskId !== of && taskOriginParentOf(record.origin) === parent,
      );
    }
    if (query.topLevelOnly === true) {
      records = records.filter((record) => isTopLevelTaskOrigin(record.origin));
    }
    const grouped = reviewsByRun(host.pendingReviews());
    const own = records.map((record) => viewOf(record, grouped.get(record.taskId)));
    const { viewAs } = query;
    const views =
      viewAs === undefined
        ? own
        : await Promise.all(records.map(async (record, index) => viewAs(own[index]!, record)));
    return views.filter(
      (view): view is TaskView =>
        view !== undefined &&
        (query.status === undefined || view.status === query.status) &&
        (query.workflow === undefined || view.workflow.type === query.workflow) &&
        (query.attention === undefined || view.attention.includes(query.attention)) &&
        matchesFailureFilters(view, query),
    );
  }

  /**
   * COR-2423 — the engine's own runs (schedule ticks and instances of workflow files) that match
   * `query`, listed beside the tasks that have records. They have no agent, context or parent run,
   * so a filter on one of those matches none of them, and an A2A listing (`topLevelOnly`) never
   * holds one. The reviews a run waits on make it `input-required` as they do for a task.
   */
  const TASK_RECORD_WORKFLOW_TYPES: ReadonlySet<string> = new Set([
    RUN_ENGINE_WORKFLOW_TYPE.agentRun,
    RUN_ENGINE_WORKFLOW_TYPE.goalRun,
    RUN_ENGINE_WORKFLOW_TYPE.durableHeartbeatTick,
  ]);

  async function engineRunViews(query: TaskListQuery<unknown>): Promise<TaskView[]> {
    if (
      host.engineRuns === undefined ||
      query.topLevelOnly === true ||
      query.engineRuns === false ||
      // The engine is not asked for a type no engine run has: those are the types of a task record.
      (query.workflow !== undefined && TASK_RECORD_WORKFLOW_TYPES.has(query.workflow)) ||
      query.contextId !== undefined ||
      query.agentName !== undefined ||
      query.parentRunId !== undefined ||
      query.parentContextId !== undefined ||
      query.siblingsOf !== undefined ||
      // An engine run has no record to hold an attention, so it lists none (COR-2526).
      query.attention !== undefined
    ) {
      return [];
    }
    const grouped = reviewsByRun(host.pendingReviews());
    const views: TaskView[] = [];
    // The engine matches `failedStep` and `retrying` itself, beside its own page limit; the same
    // judgement is made again below, on the views, so the two can never disagree about a run.
    const engineFilter: TaskEngineRunFilter = {
      ...(query.failedStep === undefined ? {} : { failedStep: query.failedStep }),
      ...(query.retrying === undefined ? {} : { retrying: query.retrying }),
    };
    for (const run of await host.engineRuns(engineFilter)) {
      if (query.owner !== undefined && run.owner !== query.owner) continue;
      if (query.origin !== undefined && run.origin?.kind !== query.origin) continue;
      if (query.workflow !== undefined && run.workflow.type !== query.workflow) continue;
      const reviews = grouped.get(run.id) ?? [];
      const held = reviews.length > 0 && ['working', 'submitted', 'completed'].includes(run.status);
      const view: TaskView = held
        ? {
            ...run,
            status: 'input-required',
            openWaits: reviews.map((review) =>
              review.kind === 'human-wait'
                ? { kind: 'human-wait', reviewId: review.id, signalName: review.signalName }
                : { kind: 'tool-approval', reviewId: review.id, callId: review.approval.callId },
            ),
          }
        : run;
      if (
        (query.status === undefined || view.status === query.status) &&
        matchesFailureFilters(view, query)
      ) {
        views.push(view);
      }
    }
    return views;
  }

  /**
   * COR-3188 — the runs of the selected execution engine that match `query`, listed beside the
   * tasks that have records. A goal's attempt has the goal's origin, as on Weft, and no other run
   * records one. An A2A listing (`topLevelOnly`) never holds one, A2A being Weft's alone, and no
   * sibling filter does, its task being resolved from the records. The engine is asked for the
   * owner, context, agent and status, and every filter a view can match is judged again here.
   */
  async function executionRunViews(query: TaskListQuery<unknown>): Promise<TaskView[]> {
    if (
      host.executionRuns === undefined ||
      query.topLevelOnly === true ||
      query.siblingsOf !== undefined
    ) {
      return [];
    }
    const filter: TaskExecutionRunFilter = {
      ...(query.owner === undefined ? {} : { owner: query.owner }),
      ...(query.contextId === undefined ? {} : { contextId: query.contextId }),
      ...(query.agentName === undefined ? {} : { agentName: query.agentName }),
      ...(query.status === undefined ? {} : { status: query.status }),
    };
    const views = await host.executionRuns(filter);
    return views.filter(
      (view) =>
        (query.owner === undefined || view.owner === query.owner) &&
        (query.contextId === undefined || view.contextId === query.contextId) &&
        (query.agentName === undefined || view.agentName === query.agentName) &&
        (query.status === undefined || view.status === query.status) &&
        (query.origin === undefined || view.origin?.kind === query.origin) &&
        (query.parentRunId === undefined ||
          taskOriginParentOf(view.origin) === query.parentRunId) &&
        (query.parentContextId === undefined ||
          taskOriginParentContextOf(view.origin) === query.parentContextId) &&
        (query.workflow === undefined || view.workflow.type === query.workflow) &&
        (query.attention === undefined || view.attention.includes(query.attention)) &&
        matchesFailureFilters(view, query),
    );
  }

  const listings = createTaskListingStore({
    kv,
    now: () => Date.parse(clock.nowISO()),
  });

  /**
   * The key a view sorts by in a snapshotted listing. The status timestamp is `updatedAt`: the
   * settlement's time once the task settled, otherwise the time of the run's latest recorded
   * action, otherwise its creation. A working task's timestamp therefore also moves on actions
   * that are not status changes, and a review opening or closing moves the status without moving
   * it; no separate status-change time is persisted.
   */
  function listingKeyOf(view: TaskView): TaskListingKey {
    return { at: Date.parse(view.updatedAt), id: view.id };
  }

  function filtersOf(query: TaskListQuery<unknown>): TaskListingFilters {
    return {
      contextId: query.contextId ?? null,
      agentName: query.agentName ?? null,
      status: query.status ?? null,
      origin: query.origin ?? null,
      parentRunId: query.parentRunId ?? null,
      parentContextId: query.parentContextId ?? null,
      siblingsOf: query.siblingsOf ?? null,
      topLevelOnly: query.topLevelOnly === true,
      workflow: query.workflow ?? null,
      attention: query.attention ?? null,
      failedStep: query.failedStep ?? null,
      retrying: query.retrying ?? null,
      engineRuns: query.engineRuns !== false && query.topLevelOnly !== true,
      statusTimestampAfter:
        query.statusTimestampAfter === undefined ? null : Date.parse(query.statusTimestampAfter),
    };
  }

  /** One fresh window: the matching views strictly after `after`, projected, within the bounds. */
  async function buildWindow<T>(
    query: TaskListQuery<T>,
    scope: TaskListingScope,
    after: TaskListingKey | null,
    siblings: TaskListingSiblings | null,
  ): Promise<{
    entries: TaskListingEntry<T>[];
    continuation: TaskListingKey | null;
    matched: number;
  }> {
    const { statusTimestampAfter } = scope.filters;
    const views = [
      ...(await matchingViews(query, siblings)),
      ...(await engineRunViews(query)),
      ...(await executionRunViews(query)),
    ];
    const keyed = views
      .map((view) => ({ view, key: listingKeyOf(view) }))
      .filter(
        ({ key }) =>
          (statusTimestampAfter === null || key.at > statusTimestampAfter) &&
          (after === null || isAfterListingKey(key, after)),
      )
      .toSorted((left, right) => compareListingKeys(left.key, right.key));
    const entries: TaskListingEntry<T>[] = [];
    let bytes = 0;
    for (const { view, key } of keyed) {
      const value = query.project === undefined ? (view as T) : await query.project(view);
      const entry = { ...key, value };
      const entryBytes = listingEntryBytes(entry);
      if (!fitsListingWindow(entries.length, bytes, entryBytes)) {
        const last = entries.at(-1);
        return {
          entries,
          continuation: last === undefined ? null : { at: last.at, id: last.id },
          matched: keyed.length,
        };
      }
      entries.push(entry);
      bytes += entryBytes;
    }
    return { entries, continuation: null, matched: keyed.length };
  }

  /**
   * The page of `record` starting at `position`, skipping tasks removed since the snapshot. A page
   * of a window built just now (`fresh`) was read from the execution engine this call, so its runs
   * are not asked about again.
   */
  async function pageOf<T>(
    record: TaskListingRecord<T>,
    position: number,
    limit: number,
    fresh: boolean,
  ): Promise<TaskListPage<T>> {
    const end = position + limit;
    const entries = record.entries.slice(position, end);
    // COR-3188 — whether the execution engine still holds each of its runs on the page, asked a
    // few at a time, each under the engine's own deadline, so one slow run does not hold up the
    // rest; `undefined` for an entry that is not the engine's.
    const owns = host.ownsExecutionRun;
    const engineHeld =
      owns === undefined
        ? []
        : await mapBounded(entries, EXECUTION_RUN_CHECK_CONCURRENCY, async (entry) =>
            owns(entry.id)
              ? fresh || (await host.holdsExecutionRun?.(entry.id)) !== false
              : undefined,
          );
    const tasks: T[] = [];
    for (const [index, entry] of entries.entries()) {
      // An entry is a task with a record, an engine run the engine still holds (COR-2423), or a
      // run the execution engine still holds (COR-3188), which keeps no record here.
      const held =
        engineHeld[index] ??
        ((await kv.has(recordKey(entry.id))) || (await host.holdsEngineRun?.(entry.id)) === true);
      if (held) tasks.push(entry.value);
    }
    let nextPageToken: string | null = null;
    if (end < record.entries.length || record.continuation !== null) {
      nextPageToken = encodeListingToken({
        listingId: record.listingId,
        window: record.window,
        expiresAt: record.expiresAt,
        position: Math.min(end, record.entries.length),
      });
    }
    return { tasks, nextPageToken, totalSize: record.total };
  }

  async function startListing<T>(
    query: TaskListQuery<T>,
    scope: TaskListingScope,
  ): Promise<TaskListPage<T>> {
    const incarnation =
      query.contextId === undefined
        ? null
        : ((await host.currentIncarnation(query.contextId)) ?? '');
    const createdAt = Date.parse(clock.nowISO());
    const siblings =
      query.siblingsOf === undefined ? null : await resolveSiblings(query.owner, query.siblingsOf);
    const window = await buildWindow(query, scope, null, siblings);
    const record: TaskListingRecord<T> = {
      ...scope,
      listingId: identifiers.next('task-listing'),
      window: 0,
      incarnation,
      siblings,
      createdAt,
      expiresAt: createdAt + TASK_LISTING_LIFETIME_MILLISECONDS,
      entries: window.entries,
      continuation: window.continuation,
      total: window.matched,
    };
    const page = await pageOf(record, 0, query.limit, true);
    // A listing that fits its first page has no next page and leaves nothing behind.
    if (page.nextPageToken !== null) await listings.save(record);
    return page;
  }

  /**
   * The window after `previous`, built once: a retried token finds the one already stored. `fresh`
   * says whether it was built now.
   */
  async function nextWindow<T>(
    query: TaskListQuery<T>,
    scope: TaskListingScope,
    previous: TaskListingRecord<T>,
  ): Promise<{ record: TaskListingRecord<T>; fresh: boolean }> {
    const window = previous.window + 1;
    const stored = await listings.find<T>(scope, previous.listingId, previous.expiresAt, window);
    if (stored !== undefined) return { record: stored, fresh: false };
    const built = await buildWindow(query, scope, previous.continuation, previous.siblings);
    // A later window keeps the listing's total, counted once when its first page was read.
    const record: TaskListingRecord<T> = {
      ...previous,
      window,
      entries: built.entries,
      continuation: built.continuation,
    };
    await listings.save(record);
    return { record, fresh: true };
  }

  async function continueListing<T>(
    query: TaskListQuery<T>,
    scope: TaskListingScope,
    pageToken: string,
  ): Promise<TaskListPage<T>> {
    const token = decodeListingToken(pageToken);
    let record = await listings.load<T>(token, scope);
    if (query.contextId !== undefined) {
      const current = (await host.currentIncarnation(query.contextId)) ?? '';
      if (current !== record.incarnation) throw new TaskListingTokenError('context-changed');
    }
    let { position } = token;
    let fresh = false;
    if (position >= record.entries.length) {
      // The window is spent: the token after its last entry starts the next window.
      if (record.continuation === null) {
        return { tasks: [], nextPageToken: null, totalSize: record.total };
      }
      ({ record, fresh } = await nextWindow(query, scope, record));
      position = 0;
    }
    return pageOf(record, position, query.limit, fresh);
  }

  async function listSnapshotted<T = TaskView>(query: TaskListQuery<T>): Promise<TaskListPage<T>> {
    const scope: TaskListingScope = {
      principal: query.principal,
      reach: query.owner === undefined ? 'every-owner' : 'own',
      projection: query.projection ?? 'task-view',
      filters: filtersOf(query),
    };
    return query.pageToken === undefined
      ? startListing(query, scope)
      : continueListing(query, scope, query.pageToken);
  }

  /** Tells {@link CreateTaskRegistryOptions.onCleanupAcknowledged}; a throw is diagnosed. */
  function announceCleanup(taskId: string, cleanup: TaskCleanupState): void {
    try {
      options.onCleanupAcknowledged?.(taskId, cleanup);
    } catch (error) {
      diagnose(`Could not announce the cleanup of task "${taskId}"`, error);
    }
  }

  async function watchCleanup(
    taskId: string,
    closed: Promise<CleanupAcknowledgement>,
  ): Promise<TaskCleanupState> {
    const existing = watchers.get(taskId);
    if (existing !== undefined) return existing;
    const watcher = closed.then(async (acknowledgement) => {
      const state = cleanupStateOf(acknowledgement);
      observed.set(taskId, state);
      let written = false;
      try {
        written = await track(
          update(taskId, (record) => ({
            ...record,
            cleanup: state,
            // The error an acknowledgement may carry is the run's own detail, never stored.
            cleanupAcknowledgement:
              acknowledgement.status === 'unresolved'
                ? { status: 'unresolved', reason: acknowledgement.reason }
                : { status: acknowledgement.status },
          })),
        );
      } catch (error) {
        diagnose(`Could not record the cleanup of task "${taskId}"`, error);
      }
      if (written) announceCleanup(taskId, state);
      return state;
    });
    watchers.set(taskId, watcher);
    return watcher;
  }

  async function getView(
    taskId: string,
    readOptions?: { readonly refreshReviews?: boolean },
  ): Promise<TaskView | undefined> {
    let record = await read(taskId);
    if (record === undefined) return undefined;
    const listed = host.pendingReviews().filter((review) => review.runId === taskId);
    if (readOptions?.refreshReviews !== true) return viewOf(record, listed);
    const local = (await host.filterSettledApprovals?.(listed)) ?? listed;
    const peer = (await host.pendingPeerReviews?.(taskId)) ?? [];
    record = await read(taskId);
    if (record === undefined) return undefined;
    const seen = new Set(local.map((review) => review.id));
    const grouped = reviewsByRun([...local, ...peer.filter((review) => !seen.has(review.id))]);
    return viewOf(record, grouped.get(taskId));
  }

  /**
   * Tells {@link CreateTaskRegistryOptions.onFireSettled} that a schedule fire's settlement has been
   * written, wherever it was written (COR-1594). Other kinds of task are not announced. A rejection
   * is diagnosed and not thrown into the settlement: the boot pass over settled fires appends an
   * event that never landed.
   */
  async function recordFireSettled(record: TaskRecord): Promise<void> {
    if (record.kind !== 'schedule-fire' || options.onFireSettled === undefined) return;
    try {
      await options.onFireSettled(record);
    } catch (error) {
      diagnose(`Could not record in the history how schedule fire "${record.taskId}" ended`, error);
    }
  }

  async function announceRecordedSettlement(
    taskId: string,
    record: TaskRecord,
    newlySettled: boolean,
  ): Promise<void> {
    await announceSettled(taskId);
    await recordFireSettled(record);
    if (newlySettled) await options.onSettled?.(record);
  }

  /**
   * Tells whoever waits that the task has settled. A listener is told once, however many
   * settlements are written back to back, and a task not yet settled (a write that changed
   * something else) tells no one. A listener that throws is its
   * own failure, never the write's.
   */
  async function recordSettlement(
    taskId: string,
    settlement: Parameters<TaskRegistry['recordSettled']>[1],
  ): Promise<boolean> {
    const captured: { settled?: TaskRecord; newlySettled: boolean; replacedInference: boolean } = {
      newlySettled: false,
      replacedInference: false,
    };
    const recorded = await trackSettlement(
      taskId,
      update(
        taskId,
        (record) => {
          // A run can end after its task was canceled, on this host or another. What it used counts,
          // and the task stays canceled. A run that its host left can still be settled elsewhere.
          const canceled =
            isTaskCanceled(record) && settlement.status !== 'canceled' ? record.settled : undefined;
          const next = withSettlement(record, { ...settlement, ...canceled });
          // COR-1946 — `owner-lost` is an inference, so the owner's real settlement of the task
          // replaces it and is announced as the settlement; any other earlier one is not.
          captured.replacedInference =
            record.settled?.finishReason === TASK_OWNER_LOST_FINISH_REASON;
          captured.newlySettled = record.settled === undefined || captured.replacedInference;
          captured.settled = next;
          return next;
        },
        true,
        () =>
          captured.newlySettled && captured.settled !== undefined
            ? settlementOutbox(taskId, settlement, captured.replacedInference)
            : [],
      ),
    );
    if (recorded && captured.settled !== undefined) {
      // Written with this settlement, or dropped by one that is not a failure. A run with no task
      // record, and one a cancellation settles, keeps its note until the Bureau is disposed: at
      // most one small entry for each such refused run.
      notedRefusals.delete(taskId);
      if (settlement.usage !== undefined) inheritedUsage.delete(taskId);
      await announceRecordedSettlement(taskId, captured.settled, captured.newlySettled);
    }
    return recorded;
  }

  /**
   * The record with `settlement` written. A task has more than one writer of its settlement (the
   * action that ended the run, and the catalog hook that carries the answer), so the answer is
   * never lost to whichever lands last. Only a catalog task and a schedule fire record one: a
   * session run's answer lives in its durable history, and a fire writes none there.
   */
  function withSettlement(record: TaskRecord, settlement: TaskSettlement): TaskRecord {
    const answer =
      record.incarnation === '' || record.kind === 'schedule-fire'
        ? (settlement.answer ?? record.settled?.answer)
        : undefined;
    const { answer: _ignored, usage: ownUsage, failure, ...rest } = settlement;
    const usage =
      ownUsage === undefined ? undefined : usageWrite(record.taskId, ownUsage).over(record);
    // COR-2526: an ended task is neither stalled nor looping, so the settlement drops both. COR-2531:
    // nor is it retrying, and a failure the record held belongs to the settlement it replaces.
    const {
      externalCheckpoint: _externalEnded,
      attention: _ended,
      retrying: _stopped,
      failure: held,
      refusal: heldRefusal,
      modelExplanation: heldExplanation,
      ...kept
    } = record;
    // COR-2534: a model's explanation is of the failure it was written for. A later writer of the
    // same failed settlement (the catalog hook) leaves it; a settlement that replaces the failure
    // with another end, such as the real end of a run that was inferred `owner-lost`, drops it.
    const keptExplanation =
      rest.status === 'failed' &&
      record.settled?.status === 'failed' &&
      record.settled.finishReason === rest.finishReason
        ? heldExplanation
        : undefined;
    // COR-2531: the failure the settlement carries, else the one an earlier writer of a failed
    // settlement left (the later writer, such as the catalog hook, knows none of it). A settlement
    // that is not a failure, such as the real end that replaces an `owner-lost` inference, has none.
    const keptFailure = rest.status === 'failed' ? (failure ?? held) : undefined;
    // COR-3502: and so for why the host refused it.
    const keptRefusal =
      rest.status === 'failed' ? (notedRefusals.get(record.taskId) ?? heldRefusal) : undefined;
    return {
      ...kept,
      // COR-2524: the run's own total replaces the last per-step figure in the same write as the
      // settlement; a settlement that carries none (another process's) leaves the figure standing.
      ...(usage === undefined ? {} : { usage }),
      ...(keptFailure === undefined ? {} : { failure: keptFailure }),
      ...(keptRefusal === undefined ? {} : { refusal: keptRefusal }),
      ...(keptExplanation === undefined ? {} : { modelExplanation: keptExplanation }),
      settled: { ...rest, ...(answer === undefined ? {} : { answer }) },
    };
  }

  /**
   * COR-1945 — a run that ends `failed` owes a notification. The entry commits with the settlement
   * or not at all, so a process that dies before the notification is written finds the debt at its
   * next boot. COR-1946: so does a settlement that replaces `owner-lost` (`replacedInference`),
   * whatever it says: a failure was notified for the inference, and the repair reads the task and
   * dismisses that notification when the real result was not a failure. Only a store that outlives
   * the process is written to.
   */
  function settlementOutbox(
    taskId: string,
    settlement: TaskSettlement,
    replacedInference = false,
  ): readonly TextValueStoreBatchOperation[] {
    return (settlement.status === 'failed' || replacedInference) && options.kv !== undefined
      ? [{ type: 'set', key: notificationOutboxKey(taskId), value: '1' }]
      : [];
  }

  async function settleAbandoned(
    taskId: string,
    ownerProcess: string,
    lease: { readonly key: string; readonly expected: string | null },
    settlement: TaskSettlement,
  ): Promise<'written' | 'lost-race' | 'not-applicable'> {
    const key = recordKey(taskId);
    const raw = await kv.get(key);
    if (raw === null) return 'not-applicable';
    const current = readable(key, raw);
    if (current === undefined || current.settled !== undefined) return 'not-applicable';
    if (current.ownerProcess !== ownerProcess) return 'not-applicable';
    const next = withSettlement(current, settlement);
    // One attempt, conditioned on the record as read and the lease as it was judged: a renewal
    // or any other write since either read makes this a no-op, and the next sweep decides again.
    const committed = await track(
      kv.conditionalBatch(
        [
          { key, expectedValue: raw },
          { key: lease.key, expectedValue: lease.expected },
        ],
        [
          {
            type: 'set',
            key,
            value: JSON.stringify({ ...next, revision: (current.revision ?? 0) + 1 }),
          },
          ...settlementOutbox(taskId, settlement),
        ],
      ),
    );
    if (!committed) return 'lost-race';
    await announceRecordedSettlement(taskId, next, true);
    return 'written';
  }

  async function announceSettled(taskId: string): Promise<void> {
    const waiting = settledListeners.get(taskId);
    if (waiting === undefined || waiting.size === 0) return;
    const record = await read(taskId);
    const view = await getView(taskId);
    if (record === undefined || view === undefined) return;
    if (view.status !== 'completed' && view.status !== 'failed' && view.status !== 'canceled') {
      return;
    }
    // A settlement written while this call awaited was announced by its own call, which took
    // these listeners: two back-to-back settlements tell each listener once, not twice.
    if (settledListeners.get(taskId) !== waiting) return;
    settledListeners.delete(taskId);
    // A listener that returns a promise is awaited, so settlement work it starts (a reply fold)
    // is tracked with the write that announced it and a shutdown's `idle()` waits for it.
    await Promise.all(
      [...waiting].map(async (listener) => {
        try {
          await listener(view, record);
        } catch (error) {
          diagnose(`A listener of task "${taskId}" failed`, error);
        }
      }),
    );
  }

  /** The receipt a cleanup state is reported as. */
  function receiptFor(
    view: TaskView,
    observedState: TaskCleanupState | undefined,
    followed: boolean,
  ): TaskCancelReceipt {
    if (observedState !== undefined) return observedState;
    if (view.cleanup !== null) return view.cleanup;
    if (view.status !== 'canceled') return 'cancel-requested';
    // A cleanup this process follows is pending until it is acknowledged. One nothing follows
    // (a stop recorded before a restart) has no evidence behind it, so it claims only the stop.
    return followed ? 'cleanup-pending' : 'canceled';
  }

  return {
    async recordAdmission(admission) {
      // The reader's own rule, applied before anything is written: a record this registry
      // stores is a record it can read back.
      if (admission.origin !== undefined && !isStoredTaskOrigin(admission.origin)) {
        throw new TypeError('A task admission\'s "origin" must be an object with a "kind"');
      }
      const createdAt = admission.createdAt ?? clock.nowISO();
      const history: TaskMessage[] =
        admission.message === undefined
          ? []
          : [
              {
                messageId: identifiers.next('task-message'),
                role: 'user',
                text: admission.message,
                createdAt,
              },
            ];
      const record: TaskRecord = {
        schemaVersion: 1,
        taskId: admission.taskId,
        contextId: admission.contextId,
        incarnation: admission.incarnation,
        agentName: admission.agentName,
        owner: admission.owner,
        ...(admission.reservationFence === undefined
          ? {}
          : { reservationFence: admission.reservationFence }),
        ...(admission.actor === undefined ? {} : { actor: admission.actor }),
        ...(admission.kind === undefined ? {} : { kind: admission.kind }),
        ...(admission.external === undefined ? {} : { external: admission.external }),
        ...(admission.origin === undefined ? {} : { origin: admission.origin }),
        ...startedByField(admission.startedBy),
        ...(admission.a2aTask === undefined ? {} : { a2aTask: admission.a2aTask }),
        ...(admission.continuesRunId === undefined
          ? {}
          : { continuesRunId: admission.continuesRunId }),
        ...(options.processId === undefined ? {} : { ownerProcess: options.processId }),
        createdAt,
        history,
        ...(admission.tools === undefined ? {} : { tools: admission.tools }),
      };
      const key = recordKey(admission.taskId);
      const indexKey = contextIndexKey(admission.contextId, admission.taskId);
      if (admission.reservationFence !== undefined) {
        for (let attempt = 0; attempt < MAX_UPDATE_ATTEMPTS; attempt += 1) {
          const raw = await kv.get(key);
          if (raw === null) {
            if (
              await kv.conditionalBatch(
                [
                  { key, expectedValue: null },
                  { key: indexKey, expectedValue: null },
                ],
                [
                  { type: 'set', key, value: JSON.stringify(record) },
                  { type: 'set', key: indexKey, value: admission.taskId },
                ],
              )
            )
              return;
            if ((await kv.get(key)) === null && (await kv.get(indexKey)) !== null)
              throw new Error(`Reserved task index for "${admission.taskId}" has no record.`);
            continue;
          }
          const existing = parseRecord(key, raw);
          if (
            existing.contextId !== admission.contextId ||
            existing.incarnation !== admission.incarnation ||
            existing.agentName !== admission.agentName ||
            existing.owner !== admission.owner ||
            JSON.stringify(existing.origin) !== JSON.stringify(admission.origin) ||
            existing.startedBy !== admission.startedBy ||
            existing.history[0]?.text !== admission.message ||
            existing.reservationFence === undefined ||
            existing.reservationFence > admission.reservationFence
          )
            throw new Error(`Reserved task admission for "${admission.taskId}" was fenced off.`);
          if (existing.reservationFence === admission.reservationFence) return;
          if (
            await kv.conditionalBatch(
              [{ key, expectedValue: raw }],
              [
                {
                  type: 'set',
                  key,
                  value: JSON.stringify({
                    ...existing,
                    reservationFence: admission.reservationFence,
                  }),
                },
              ],
            )
          )
            return;
        }
        throw new Error(`Could not atomically admit reserved task "${admission.taskId}".`);
      }
      // Written once: a second admission of the same run id leaves the first.
      const admitted = await kv.conditionalBatch(
        [
          { key, expectedValue: null },
          { key: indexKey, expectedValue: null },
          ...(admission.admissionFence === undefined
            ? []
            : [{ key: admission.admissionFence, expectedValue: null }]),
        ],
        [
          { type: 'set', key, value: JSON.stringify(record) },
          { type: 'set', key: indexKey, value: admission.taskId },
        ],
      );
      if (!admitted && admission.admissionFence !== undefined) {
        throw new Error(`Task admission for "${admission.taskId}" was fenced off.`);
      }
    },

    async recordToolGrant(taskId, tools) {
      let held: TaskToolGrant | undefined;
      await update(
        taskId,
        (record) => {
          held = record.tools ?? tools;
          return record.tools === undefined ? { ...record, tools } : undefined;
        },
        false,
      );
      return held;
    },

    async recordWakeup(taskId, wakeAt) {
      // One task's wakeup writes apply in the order they were asked: a run's `schedule.wakeup` and
      // the human-wait park that clears it can arrive within one step, and two compare-and-swap
      // loops racing would otherwise let the earlier one commit last.
      const write = (wakeupWrites.get(taskId) ?? Promise.resolve()).then(() =>
        update(
          taskId,
          (record) => {
            if (wakeAt === null) {
              if (record.pendingWakeup === undefined) return undefined;
              const { pendingWakeup: _cleared, ...rest } = record;
              return rest;
            }
            return record.pendingWakeup?.wakeAt === wakeAt
              ? undefined
              : { ...record, pendingWakeup: { wakeAt } };
          },
          false,
        ),
      );
      const release = (): void => {
        if (wakeupWrites.get(taskId) === settled) wakeupWrites.delete(taskId);
      };
      const settled: Promise<void> = write.then(release, release);
      wakeupWrites.set(taskId, settled);
      await track(write);
    },

    recordUsage(taskId, usage) {
      return queueLiveWrite(taskId, async () => {
        const write = usageWrite(taskId, usage);
        let live = false;
        const recorded = await update(
          taskId,
          (record) => {
            // The settlement carries the run's own total: a step figure that lands after it is stale.
            live = record.settled === undefined;
            if (!live) return undefined;
            const next = write.over(record);
            return sameTaskUsage(usageOf(record), next) ? undefined : { ...record, usage: next };
          },
          false,
          undefined,
          true,
        );
        if (recorded && live) write.committed();
      });
    },

    recordLateChildBilling(taskId, childRunId, billed) {
      return queueLiveWrite(taskId, async () => {
        // The settlement of the run the approval belongs to may still be landing.
        await settlementWrites.get(taskId)?.catch(() => undefined);
        let settled = false;
        await update(
          taskId,
          (record) => {
            const usage = usageOf(record);
            settled = record.settled !== undefined && usage !== undefined;
            // A live run's own next figure counts the child.
            if (record.settled === undefined || usage === undefined) return undefined;
            // Each write changes only what it knows, from the stored record: another process may be
            // recording another child of the same run.
            const { lateChildren: _stored, ...rest } = record;
            const running = lateChildrenOf(record).filter((child) => child !== childRunId);
            if (billed === undefined) running.push(childRunId);
            return {
              ...rest,
              ...(running.length === 0 ? {} : { lateChildren: running }),
              usage: withChildSources(usage, billed ?? []),
            };
          },
          false,
        );
        return settled;
      });
    },

    async recordModelExplanation(taskId, explanation, fence) {
      let stored = false;
      await update(
        taskId,
        (record) => {
          // Re-judged on every compare-and-swap attempt: only the attempt that commits counts. The
          // record must still be the failure the model was asked about: a purge or a replacing end
          // changes its revision, and a message a purge emptied is no longer what was read.
          const now = modelExplanationFenceOf(record);
          stored =
            now !== undefined &&
            now.revision === fence.revision &&
            now.settledAt === fence.settledAt &&
            now.finishReason === fence.finishReason &&
            now.message === fence.message;
          return stored ? { ...record, modelExplanation: { ...explanation } } : undefined;
        },
        false,
      );
      return stored ? 'stored' : 'stale';
    },

    recordStall(taskId, stalledAt) {
      return queueLiveWrite(taskId, async () => {
        let changed = false;
        const committed = await update(
          taskId,
          (record) => {
            // Re-judged on every compare-and-swap attempt: only the attempt that commits counts.
            changed = false;
            if (record.settled !== undefined) return undefined;
            const held = record.attention?.stalledSince;
            if (stalledAt === null ? held === undefined : held !== undefined) return undefined;
            changed = true;
            return withAttention(record, {
              ...record.attention,
              stalledSince: stalledAt ?? undefined,
            });
          },
          false,
          undefined,
          true,
        );
        // A takeover can fail the swap after the mutation judged a change: report only a committed one.
        return committed && changed;
      });
    },

    recordLooping(taskId, at) {
      return queueLiveWrite(taskId, async () => {
        let changed = false;
        const committed = await update(
          taskId,
          (record) => {
            changed = false;
            if (record.settled !== undefined || record.attention?.loopingSince !== undefined) {
              return undefined;
            }
            changed = true;
            return withAttention(record, { ...record.attention, loopingSince: at });
          },
          false,
          undefined,
          true,
        );
        return committed && changed;
      });
    },

    recordOverspending(taskId, overspending) {
      return queueLiveWrite(taskId, async () => {
        let changed = false;
        const committed = await update(
          taskId,
          (record) => {
            // Re-judged on every compare-and-swap attempt: only the attempt that commits counts.
            // A task that has settled is marked too: the settlement can land before the run's last
            // step is judged, and the cost it carries is the run's own.
            changed = false;
            if (record.overspending !== undefined) return undefined;
            changed = true;
            return { ...record, overspending };
          },
          false,
          undefined,
          true,
        );
        return committed && changed;
      });
    },

    async attentionRuns() {
      const grouped = reviewsByRun(host.pendingReviews());
      const runs: TaskAttentionRun[] = [];
      for (const record of await allRecords()) {
        if (isTryAgentName(record.agentName ?? '')) continue;
        const view = viewOf(record, grouped.get(record.taskId));
        if (view.attention.length === 0) continue;
        runs.push({
          taskId: record.taskId,
          agentName: record.agentName,
          status: view.status,
          attention: view.attention,
          stalledSince: view.stalledSince,
          loopingSince: view.attention.includes('looping')
            ? (record.attention?.loopingSince ?? null)
            : null,
          overspending: record.overspending ?? null,
          costUsd: view.usage?.costUsd ?? null,
          settledAt: record.settled?.at ?? null,
        });
      }
      return runs;
    },

    recordRetrying(taskId, retrying) {
      return queueLiveWrite(taskId, async () => {
        let changed = false;
        const committed = await update(
          taskId,
          (record) => {
            // Re-judged on every compare-and-swap attempt: only the attempt that commits counts.
            changed = false;
            // The settlement drops a retry in progress, so one that lands after it is stale.
            if (record.settled !== undefined) return undefined;
            const held = record.retrying;
            if (retrying === null) {
              if (held === undefined) return undefined;
              changed = true;
              const { retrying: _cleared, ...rest } = record;
              return rest;
            }
            if (held?.label === retrying.label && held.attempt === retrying.attempt) {
              return undefined;
            }
            changed = true;
            return { ...record, retrying: { label: retrying.label, attempt: retrying.attempt } };
          },
          false,
          undefined,
          true,
        );
        // A takeover can fail the swap after the mutation judged a change: report only a committed one.
        return committed && changed;
      });
    },

    async discard(taskId, reservationFence) {
      if (reservationFence === undefined) return this.remove(taskId);
      const key = recordKey(taskId);
      const raw = await kv.get(key);
      if (raw === null) return;
      const record = parseRecord(key, raw);
      if (record.reservationFence !== reservationFence) return;
      if (
        await kv.conditionalBatch(
          [{ key, expectedValue: raw }],
          [
            { type: 'delete', key },
            { type: 'delete', key: contextIndexKey(record.contextId, taskId) },
          ],
        )
      ) {
        watchers.delete(taskId);
        observed.delete(taskId);
      }
    },

    async bindIncarnation(taskId, incarnation) {
      if (incarnation === '') return false;
      let bound = false;
      await track(
        update(taskId, (record) => {
          if (record.incarnation !== '') return undefined;
          bound = true;
          return { ...record, incarnation };
        }),
      );
      return bound;
    },

    recordSettled(taskId, settlement) {
      // The whole settlement is tracked, its announcement included, so `flush()` (and so
      // `idle()`) also waits for what a settlement listener starts, such as a surface freeze.
      return track(recordSettlement(taskId, settlement));
    },

    async taskIdsOfContext(contextId, incarnation) {
      const records = await recordsOfContext(contextId);
      return records
        .filter((record) => record.incarnation === '' || belongsToIncarnation(record, incarnation))
        .map((record) => record.taskId);
    },

    async unsettledFiresOfContext(contextId, incarnation) {
      const records = await recordsOfContext(contextId);
      return records.filter(
        (record) =>
          record.kind === 'schedule-fire' &&
          record.settled === undefined &&
          (record.incarnation === '' || belongsToIncarnation(record, incarnation)),
      );
    },

    onSettled(taskId, listener) {
      const waiting = settledListeners.get(taskId) ?? new Set();
      waiting.add(listener);
      settledListeners.set(taskId, waiting);
      return () => {
        const held = settledListeners.get(taskId);
        held?.delete(listener);
        if (held?.size === 0) settledListeners.delete(taskId);
      };
    },

    onChanged(taskId, listener) {
      const waiting = changedListeners.get(taskId) ?? new Set();
      waiting.add(listener);
      changedListeners.set(taskId, waiting);
      return () => {
        const held = changedListeners.get(taskId);
        held?.delete(listener);
        if (held?.size === 0) changedListeners.delete(taskId);
      };
    },

    async reviewClosedElsewhere(taskId, reviewId, eventKind) {
      await host.releaseClosedReview?.(taskId, reviewId, eventKind);
      await this.announceChanged(taskId);
    },

    async announceChanged(taskId) {
      const waiting = changedListeners.get(taskId);
      if (waiting !== undefined && waiting.size > 0) {
        const view = await getView(taskId);
        if (view !== undefined) {
          for (const listener of waiting) {
            try {
              listener(view);
            } catch (error) {
              diagnose(`A listener of task "${taskId}" failed`, error);
            }
          }
        }
      }
      await announceSettled(taskId);
    },

    async idle(maximumTurns = IDLE_MAXIMUM_TURNS) {
      // Wait, by event-loop turn rather than by clock, for every cleanup acknowledgement being
      // followed to arrive. One that has not arrived after `maximumTurns` is abandoned, as a
      // shutdown abandons any other cleanup that is stuck, and the task keeps `cleanup-pending`.
      for (let turn = 0; turn < maximumTurns; turn += 1) {
        if ([...watchers.keys()].every((taskId) => observed.has(taskId))) break;
        await yieldToPortableEventLoop();
      }
      await this.flush();
    },

    async saveExternalCheckpoint(taskId, externalCheckpoint) {
      const saved = await update(taskId, (record) => {
        if (
          record.external !== true ||
          record.settled ||
          record.ownerProcess !== options.processId
        ) {
          throw new Error('The process no longer owns the external task.');
        }
        return { ...record, externalCheckpoint };
      });
      if (!saved) throw new Error('The external task could not record its checkpoint.');
    },

    async claimExternalTask(record, lease) {
      if (options.processId === undefined || record.ownerProcess === undefined) return false;
      const key = recordKey(record.taskId);
      const raw = await kv.get(key);
      if (raw === null) return false;
      const current = readable(key, raw);
      if (
        current?.external !== true ||
        current.settled !== undefined ||
        current.externalCheckpoint === undefined ||
        current.revision !== record.revision ||
        current.ownerProcess !== record.ownerProcess
      )
        return false;
      return kv.conditionalBatch(
        [
          { key, expectedValue: raw },
          { key: lease.key, expectedValue: lease.expected },
        ],
        [
          {
            type: 'set',
            key,
            value: JSON.stringify({
              ...current,
              ownerProcess: options.processId,
              revision: (current.revision ?? 0) + 1,
            }),
          },
        ],
      );
    },

    settleAbandoned,

    async settlementWritten(taskId) {
      await settlementWrites.get(taskId)?.catch(() => undefined);
    },

    async flush() {
      while (inFlight.size > 0) await Promise.allSettled(inFlight);
    },

    async unsettled() {
      const records = await allRecords();
      return records.filter((record) => record.settled === undefined);
    },

    async resyncCandidates() {
      const records = await allRecords();
      return records.filter(
        (record) =>
          record.kind !== 'schedule-fire' &&
          record.incarnation !== '' &&
          (record.resyncPending === true || record.settled !== undefined),
      );
    },

    async markResyncPending(taskId) {
      const marked = await update(
        taskId,
        (record) =>
          record.resyncPending === true ? undefined : { ...record, resyncPending: true },
        false,
      );
      return marked;
    },

    async clearResyncPending(taskId, revision) {
      let clear = false;
      await update(
        taskId,
        (record) => {
          if (record.resyncPending !== true) {
            clear = true;
            return undefined;
          }
          if ((record.revision ?? 0) !== revision) return undefined;
          clear = true;
          const { resyncPending: _cleared, ...rest } = record;
          return rest;
        },
        false,
      );
      return clear;
    },

    async settledFires() {
      const records = await allRecords();
      return records.filter(
        (record) => record.kind === 'schedule-fire' && record.settled !== undefined,
      );
    },

    watchCleanup,

    async remove(taskId) {
      const record = await read(taskId);
      watchers.delete(taskId);
      observed.delete(taskId);
      if (record === undefined) return;
      await kv.conditionalBatch(
        [],
        [
          { type: 'delete', key: recordKey(taskId) },
          { type: 'delete', key: contextIndexKey(record.contextId, taskId) },
        ],
      );
    },

    async withWholeA2ATasks(cutoffMs, keep, isOwed) {
      const held = reviewsByRun(host.pendingReviews());
      const tasks = new Map<string, TaskRecord[]>();
      for (const record of await allRecords()) {
        if (record.a2aTask === undefined) continue;
        tasks.set(record.a2aTask, [...(tasks.get(record.a2aTask) ?? []), record]);
      }
      const kept = new Set(keep);
      for (const [taskId, records] of tasks) {
        const stays =
          records.some(
            ({ taskId: runId, settled }) =>
              settled === undefined ||
              keep.has(runId) ||
              held.has(runId) ||
              Date.parse(settled.at) >= cutoffMs,
          ) || (await isOwed(records[0]!.contextId, taskId));
        if (stays) for (const record of records) kept.add(record.taskId);
      }
      return kept;
    },

    async expire(cutoffMs, keep, onRemoved, beforeRemove) {
      let removed = 0;
      // A review still open holds its task: it is waiting on its requester, and removing the
      // record would make `get` and `respond` not-found while the review holds the context open.
      const held = reviewsByRun(host.pendingReviews());
      for (const record of await allRecords()) {
        if (record.settled === undefined || keep.has(record.taskId)) continue;
        if (held.has(record.taskId)) continue;
        if (Date.parse(record.settled.at) >= cutoffMs) continue;
        if (host.liveTask(record.taskId) !== undefined) continue;
        try {
          await beforeRemove?.(record);
        } catch (error) {
          diagnose(`The cleanup before removing task "${record.taskId}" failed; it is kept`, error);
          continue;
        }
        await this.remove(record.taskId);
        removed += 1;
        try {
          await onRemoved?.(record);
        } catch (error) {
          diagnose(`A listener of the removal of task "${record.taskId}" failed`, error);
        }
      }
      return removed;
    },

    async redactSettlement(taskId) {
      let changed = false;
      await update(taskId, (current) => {
        const settled = current.settled;
        // A task that has not settled is still being written to: its text is not dropped.
        if (settled === undefined) return undefined;
        // A chat's own tasks have their history emptied with the context (COR-1481); a delegated
        // child's task is a context of its own, so it is emptied here. A model's explanation was
        // written from the failure's message, so it goes with it (COR-2534).
        if (
          settled.message === null &&
          settled.answer === undefined &&
          current.history.length === 0 &&
          current.modelExplanation === undefined
        ) {
          return undefined;
        }
        changed = true;
        const { modelExplanation: _dropped, ...kept } = current;
        return {
          ...kept,
          history: [],
          settled: {
            at: settled.at,
            status: settled.status,
            finishReason: settled.finishReason,
            message: null,
          },
        };
      });
      return changed;
    },

    async clearHistory(contextId, incarnation) {
      let cleared = 0;
      for (const record of await recordsOfContext(contextId)) {
        if (!belongsToIncarnation(record, incarnation) || record.history.length === 0) continue;
        await update(record.taskId, (current) => ({ ...current, history: [] }));
        cleared += 1;
      }
      return cleared;
    },

    get: getView,

    async history(taskId) {
      const record = await read(taskId);
      return record?.history;
    },

    async ownerOf(taskId) {
      const record = await read(taskId);
      return record?.owner;
    },

    record: read,

    noteRefusal(taskId, refusal) {
      notedRefusals.set(taskId, refusal);
    },

    async refusalOf(taskId) {
      const record = await read(taskId);
      return record?.settled?.status === 'failed' ? runRefusalOf(record.refusal) : undefined;
    },

    async recordWorker(taskId, worker) {
      const stored = 'installationId' in worker ? runWorkerOf(worker) : { reason: worker.reason };
      await queueLiveWrite(taskId, () =>
        update(
          taskId,
          (record) =>
            isDeepStrictEqual(record.worker, stored) ? undefined : { ...record, worker: stored },
          false,
          undefined,
          true,
        ),
      );
    },

    async workerOf(taskId) {
      const record = await read(taskId);
      return runWorkerOf(record?.worker);
    },

    async workerReasonOf(taskId) {
      const record = await read(taskId);
      return runWorkerReasonOf(record?.worker);
    },

    enumerate: async (query) => {
      const views = await matchingViews(
        query,
        query.siblingsOf === undefined
          ? null
          : await resolveSiblings(query.owner, query.siblingsOf),
      );
      views.sort((left, right) =>
        left.createdAt === right.createdAt
          ? left.id < right.id
            ? 1
            : -1
          : left.createdAt < right.createdAt
            ? 1
            : -1,
      );
      const page = views.slice(query.offset, query.offset + query.limit);
      const nextOffset =
        query.offset + query.limit < views.length ? query.offset + query.limit : null;
      return { tasks: page, nextOffset };
    },

    list: listSnapshotted,

    expireListings: () => listings.expire(),

    async activityOf(contextIds, incarnations) {
      const live = host.liveTasksOfContexts(contextIds);
      const waiting = new Set(host.pendingReviews().map((review) => review.runId));
      const activity = new Map<string, ContextActivity>();
      for (const contextId of contextIds) {
        const incarnation =
          incarnations?.get(contextId) ?? (await host.currentIncarnation(contextId));
        // A schedule fire is live while it is unsettled, though it holds no run in the run store.
        const fires = await this.unsettledFiresOfContext(contextId, incarnation);
        // A fire whose run settled while a review of it is still open reads as input-required in
        // its task view, so the context agrees with it: the review holds the fire open (COR-1613).
        const contextRecords = await recordsOfContext(contextId);
        const reviewHeld = contextRecords.filter(
          (record) =>
            record.kind === 'schedule-fire' &&
            record.settled !== undefined &&
            waiting.has(record.taskId) &&
            (record.incarnation === '' || belongsToIncarnation(record, incarnation)),
        );
        const held = [
          ...(live.get(contextId) ?? []),
          ...[...fires, ...reviewHeld].map((record) => ({
            taskId: record.taskId,
            phase: 'running' as const,
          })),
        ];
        if (held.length === 0) {
          activity.set(contextId, 'idle');
          continue;
        }
        const owned: { task: (typeof held)[number]; createdAt: string }[] = [];
        for (const task of held) {
          const record = await read(task.taskId);
          if (
            record !== undefined &&
            (record.kind === 'schedule-fire' || belongsToIncarnation(record, incarnation))
          ) {
            owned.push({ task, createdAt: record.createdAt });
          }
        }
        // Oldest first, the runs of the store and the fires together, so the latest is the latest.
        owned.sort((left, right) =>
          left.createdAt < right.createdAt ? -1 : left.createdAt > right.createdAt ? 1 : 0,
        );
        // The context's latest task alone decides: an older parked or working task does not.
        const latest = owned.at(-1)?.task;
        activity.set(
          contextId,
          latest === undefined
            ? 'idle'
            : waiting.has(latest.taskId)
              ? 'awaiting-input'
              : latest.phase === 'running' ||
                  latest.phase === 'aborting' ||
                  latest.phase === 'submitted'
                ? 'running'
                : 'idle',
        );
      }
      return activity;
    },

    async settleCleanup(tasks, waitMilliseconds) {
      const watched = tasks.map(({ taskId, closed }) => ({
        taskId,
        watcher: watchCleanup(taskId, closed),
      }));
      const pending = Symbol('pending');
      const timeout =
        waitMilliseconds > 0
          ? host.sleep(waitMilliseconds).then(() => pending)
          : Promise.resolve(pending);
      const settled: { taskId: string; cleanup: TaskCleanupState }[] = [];
      for (const { taskId, watcher } of watched) {
        const state = observed.get(taskId) ?? (await Promise.race([watcher, timeout]));
        settled.push({ taskId, cleanup: typeof state === 'symbol' ? 'cleanup-pending' : state });
      }
      return settled;
    },

    async cancel(taskId, waitMilliseconds) {
      const record = await read(taskId);
      if (record === undefined) return undefined;
      // A goal attempt and a workflow step belong to the goal and the instance that own them: the
      // goal stops its attempt in an order of its own (tombstone, then cancel), and a cancelled
      // step fails its instance. No engine cancel is reached from here, for either (COR-1868).
      if (record.origin?.kind === 'goal') {
        return { receipt: 'rejected', reason: 'owned-by-goal' };
      }
      if (record.origin?.kind === 'parent') {
        return { receipt: 'rejected', reason: 'owned-by-workflow' };
      }
      const reviews = host.pendingReviews().filter((review) => review.runId === taskId);
      const before = viewOf(record, reviews);
      // A child run is stopped by the topology that owns it, the same stop `children.cancel` makes.
      if (record.origin?.kind === 'agent' && record.settled === undefined) {
        // An origin this release cannot read names no parent, so there is no child to stop.
        const parentRunId = taskOriginParentOf(record.origin);
        const stopped =
          parentRunId === null
            ? 'not-found'
            : await host.cancelChild({ parentRunId, childRunId: taskId });
        if (stopped !== 'requested') return { receipt: 'rejected', reason: 'already-terminal' };
        const watched = watchers.get(taskId);
        if (watched === undefined || waitMilliseconds <= 0) {
          const view = (await this.get(taskId)) ?? before;
          return { receipt: receiptFor(view, observed.get(taskId), watchers.has(taskId)) };
        }
        const settled = await Promise.race([
          watched,
          host.sleep(waitMilliseconds).then(() => undefined),
        ]);
        const view = (await this.get(taskId)) ?? before;
        return { receipt: receiptFor(view, settled, true) };
      }
      const live = host.liveTask(taskId);
      const isLive =
        live?.phase === 'submitted' || live?.phase === 'running' || live?.phase === 'aborting';
      if (!isLive) {
        // A tool approval can outlive the invocation that requested it. The invocation is then
        // terminal, but the approval still keeps this task actionable. Close it through the
        // review lifecycle before committing the task's cancellation; this is deliberately not
        // used for a human wait, whose live workflow is stopped by `abort` above.
        const cancelParked = async (): Promise<TaskCancelOutcome | undefined> => {
          const closed = (await host.cancelParkedToolApproval?.(taskId)) ?? 'none';
          if (closed === 'none' || record.settled?.status === 'canceled') return undefined;
          const canceled: { record?: TaskRecord; newlySettled: boolean } = {
            newlySettled: false,
          };
          const recorded = await update(taskId, (current) => {
            // A parked approval deliberately reads as input-required even after its invocation
            // recorded `completed`, so that older settlement is what this cancellation replaces.
            // A different terminal outcome wins instead.
            if (current.settled !== undefined && current.settled.status !== 'completed')
              return undefined;
            canceled.newlySettled = current.settled === undefined;
            const {
              attention: _ended,
              retrying: _stopped,
              failure: _replaced,
              refusal: _refused,
              ...kept
            } = current;
            const next: TaskRecord = {
              ...kept,
              settled: {
                at: clock.nowISO(),
                status: 'canceled',
                finishReason: 'aborted',
                message: null,
              },
              cleanup: 'canceled',
            };
            canceled.record = next;
            return next;
          });
          if (recorded && canceled.record !== undefined) {
            // The call that was answered first may have been refused and asked again since.
            if (closed === 'deciding') await host.cancelParkedToolApproval?.(taskId);
            await announceRecordedSettlement(taskId, canceled.record, canceled.newlySettled);
            return { receipt: 'canceled' };
          }
          return { receipt: 'rejected', reason: 'already-terminal' };
        };
        const isFire = record.kind === 'schedule-fire';
        if (
          isFire &&
          (host.cancelsParkedTasks === true || isTryAgentName(record.agentName ?? '')) &&
          before.status === 'input-required' &&
          reviews.some((review) => review.kind === 'tool-approval')
        ) {
          const parked = await cancelParked();
          if (parked !== undefined) return parked;
        }
        if (live === undefined && record.settled === undefined) {
          // A durable run this process holds no live run for.
          const outcome = await host.cancelDurable(taskId);
          if (outcome.status === 'requested') {
            const canceled: { record?: TaskRecord; newlySettled: boolean } = {
              newlySettled: false,
            };
            const recorded = await update(taskId, (current) => {
              canceled.newlySettled = current.settled === undefined;
              // COR-2526: a stop is an end, so the stall the holder recorded goes with it, and
              // COR-2531: so does a retry in progress and a failure the record held.
              const {
                attention: _ended,
                retrying: _stopped,
                failure: _replaced,
                refusal: _refused,
                ...kept
              } = current;
              const next: TaskRecord = {
                ...kept,
                settled: {
                  at: clock.nowISO(),
                  status: 'canceled',
                  finishReason: 'aborted',
                  message: null,
                },
                // A stop with no acknowledgement behind it: a repeat answers the same.
                cleanup: 'canceled',
              };
              canceled.record = next;
              return next;
            });
            if (recorded && canceled.record !== undefined) {
              await announceRecordedSettlement(taskId, canceled.record, canceled.newlySettled);
            }
            // The holder can have asked, or asked again, until the record said so.
            if (!isFire) await host.cancelParkedToolApproval?.(taskId);
            return { receipt: 'canceled' };
          }
          if (outcome.status === 'failed') throw outcome.error;
          // The run has ended and its host has not recorded that yet; it may have ended on an
          // approval.
          const parked = isFire ? undefined : await cancelParked();
          return parked ?? { receipt: 'rejected', reason: 'already-terminal' };
        }
        if (live?.phase === 'aborted') {
          // It was stopped here, so what it still waits on is listed here.
          const closing = host.approvalsClosed?.(taskId);
          if (closing !== undefined) await closing;
        } else if (!isFire && record.settled?.status !== 'failed') {
          // Read from the chat, not from the reviews listed here: another host may have asked. A
          // task that failed is over, whatever it asked before.
          const parked = await cancelParked();
          if (parked !== undefined) return parked;
        }
        if (before.status === 'canceled') {
          // The same bound a first cancel has: what the cleanup has reported by now, or what it
          // reports within the wait, and `cleanup-pending` when it has not.
          const watched = watchers.get(taskId);
          let state = observed.get(taskId);
          if (state === undefined && watched !== undefined && waitMilliseconds > 0) {
            state = await Promise.race([
              watched,
              host.sleep(waitMilliseconds).then(() => undefined),
            ]);
          }
          return { receipt: receiptFor(before, state, watched !== undefined) };
        }
        return { receipt: 'rejected', reason: 'already-terminal' };
      }
      // The run can end between the check above and the abort; then nothing was canceled.
      if (host.abort(taskId) === 'already-terminal') {
        return { receipt: 'rejected', reason: 'already-terminal' };
      }
      const closing = host.approvalsClosed?.(taskId);
      if (closing !== undefined) await closing;
      const watched = watchers.get(taskId);
      if (watched === undefined || waitMilliseconds <= 0) {
        const view = (await this.get(taskId)) ?? before;
        return {
          receipt: receiptFor(view, observed.get(taskId), watchers.has(taskId)),
        };
      }
      const settled = await Promise.race([
        watched,
        host.sleep(waitMilliseconds).then(() => undefined),
      ]);
      const view = (await this.get(taskId)) ?? before;
      return { receipt: receiptFor(view, settled, true) };
    },
  };
}
