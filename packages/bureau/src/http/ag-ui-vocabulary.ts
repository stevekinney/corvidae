/**
 * What the AG-UI mount says on the wire besides the events themselves: the
 * closed set of `RUN_ERROR` codes it mints, the metadata key every event carries
 * under, and the one function that stamps an event with it.
 *
 * The key and the code set are one-way doors: a client branches on both, so a
 * code or a field added later is additive and one removed or renamed is not.
 *
 * @module ag-ui-vocabulary
 */

import { type BaseEvent, type Event, EventType } from '@ag-ui/core';
import { formatToolId, fromNamespacedToolName } from 'armorer';

/**
 * The `RUN_ERROR` codes the mount itself mints. A native run's own error code
 * passes through on a run that failed (so a client that matches `MAXIMUM_STEPS`
 * still does); these are the ones with no native run behind them.
 */
export const AG_UI_ERROR_CODES = [
  'THREAD_NOT_FOUND',
  'THREAD_BUSY',
  'RUN_NOT_FOUND',
  'INTERRUPT_NOT_FOUND',
  'INTERRUPTS_UNADDRESSED',
  'RUN_CONFLICT',
  'RESUME_CONFLICT',
  'INVALID_INPUT',
  'STREAM_DEADLINE',
  'STREAM_OVERFLOW',
  'RUN_FAILED',
  'CONTINUATION_UNAVAILABLE',
  'REVIEW_ROUND_CHANGED',
  /** COR-1986: the thread was deleted, so a start or resume on its id is refused and stores nothing. */
  'THREAD_DELETED',
  /**
   * COR-2285: the thread is archived, so a start on it is refused and stores nothing, until it is
   * unarchived (`bureau.contexts.unarchive`). Only its owner is told: anyone else is told
   * `THREAD_NOT_FOUND`.
   */
  'THREAD_ARCHIVED',
  /**
   * COR-3702: the start names the run it comes after ({@link AFTER_RUN_FORWARDED_PROP}) and the
   * thread has a later one, so it is refused and stores nothing. The client reads the thread again.
   */
  'THREAD_ADVANCED',
] as const;

export type AgUiErrorCode = (typeof AG_UI_ERROR_CODES)[number];

/**
 * The key of a start's `forwardedProps` that names the run the start comes after, by its native id:
 * a client that sends a message again because that run failed on it. The start is refused with
 * `THREAD_ADVANCED` once the thread has a later run, decided under the thread's lease, so two pages
 * that send it again start one run, unless a host whose clock is behind answered the first (see
 * "Starting" in the README). A start without it is not checked. It is a one-way door.
 */
export const AFTER_RUN_FORWARDED_PROP = 'bureau.afterRunId';

/**
 * The `name` of the `CUSTOM` event that announces one managed asset a message carries. Its `value`
 * is an {@link AssetPartAnnouncement}. A client branches on the name, so it is a one-way door.
 */
export const ASSET_PART_EVENT_NAME = 'bureau.asset-part';

/**
 * The `name` of the `CUSTOM` event that announces one memory record a model wrote with its
 * `memory_store` tool. Its `value` is a {@link MemoryWrittenAnnouncement}. A client branches on the
 * name, so it is a one-way door.
 */
export const MEMORY_WRITTEN_EVENT_NAME = 'bureau.memory-written';

/**
 * The `name` of the `CUSTOM` event that announces a run parked itself until a later time with
 * `scheduleWakeup`. Its `value` is a {@link WakeupScheduledAnnouncement}. A client branches on the
 * name, so it is a one-way door.
 */
export const WAKEUP_SCHEDULED_EVENT_NAME = 'bureau.wakeup-scheduled';

/**
 * The `name` of the `CUSTOM` event that announces a child run started for the run being streamed.
 * Its `value` is a {@link ChildRunStartedAnnouncement}. A client branches on the name, so it is a
 * one-way door.
 */
export const CHILD_RUN_STARTED_EVENT_NAME = 'bureau.child-run-started';

/**
 * The `name` of the `CUSTOM` event that announces a child run of the run being streamed reached an
 * end. Its `value` is a {@link ChildRunSettledAnnouncement}. A client branches on the name, so it
 * is a one-way door.
 */
export const CHILD_RUN_PROGRESS_EVENT_NAME = 'bureau.child-run-progress';

export const CHILD_RUN_SETTLED_EVENT_NAME = 'bureau.child-run-settled';

/**
 * The `name` of the `CUSTOM` event that settles a tool approval answered with `remember` (Allow for
 * the rest of this chat, COR-1990). Its `value` is a {@link ToolGrantSettledAnnouncement}. A client
 * branches on the name, so it is a one-way door.
 */
export const TOOL_GRANT_SETTLED_EVENT_NAME = 'bureau.tool-grant-settled';

/**
 * The `name` of the `CUSTOM` event that announces the step of the run being streamed took input the
 * client sent while it was working (`bureau.contexts.input`) into the conversation, so a client that
 * holds those inputs as queued rows shows them as sent from then on (B06, row 18k). Its `value` is
 * an {@link InputsDeliveredAnnouncement}. A client branches on the name, so it is a one-way door.
 */
export const INPUTS_DELIVERED_EVENT_NAME = 'bureau.inputs-delivered';

/**
 * The `value` of an {@link INPUTS_DELIVERED_EVENT_NAME} event, sent when a step starts that took
 * input in. The run's terminal `MESSAGES_SNAPSHOT` still places the turns in the thread; this says
 * only that the run reached them, so they can no longer be retracted.
 */
export type InputsDeliveredAnnouncement = {
  /** The native `AgentRun.id` whose step took the input. */
  readonly runId: string;
  /** The ids the inputs were sent under, oldest first: the ids a client holds their rows by. */
  readonly inputIds: readonly string[];
};

/**
 * The `value` of a {@link MEMORY_WRITTEN_EVENT_NAME} event, sent once for each `memory_store` call
 * of the run whose result says the record was stored (`stored: true`). It is derived from that
 * call's result, which names the record, the collection it went to, and its memory class.
 * Content is never sent: the Memory page is where a record is read.
 */
export type MemoryWrittenAnnouncement = {
  /**
   * The assistant row the `memory_store` call belongs to (`<runId>:step:<n>`, the `parentMessageId`
   * of its `TOOL_CALL_START`), so a client draws the note under the message that wrote it.
   */
  readonly messageId: string;
  /** The memory record's id: the `id` the call's result returned. */
  readonly recordId: string;
  /** The collection the record was written to. */
  readonly collection: string;
  /** The record's memory class, for example `episodic`. */
  readonly class: string;
  /** The native `AgentRun.id` the write belongs to. */
  readonly runId: string;
  /** The Bureau session, which is the AG-UI thread. */
  readonly sessionId: string;
};

/**
 * The `value` of a {@link WAKEUP_SCHEDULED_EVENT_NAME} event, sent once for each `scheduleWakeup`
 * call the run accepted (a refused call, made after the step already parked, sends none).
 */
export type WakeupScheduledAnnouncement = {
  /** The native `AgentRun.id` that parked. */
  readonly runId: string;
  /** The duration the run asked to sleep, as it asked: milliseconds, or a duration string such as `6h`. */
  readonly duration: number | string;
  /** The note the run left for itself, when it left one. */
  readonly note?: string;
  /** When the run is due to wake, in milliseconds since the Unix epoch, on Bureau's clock. */
  readonly wakeAt: number;
};

/** The `value` of a {@link CHILD_RUN_STARTED_EVENT_NAME} event. */
export type ChildRunStartedAnnouncement = {
  /** The native id of the run being streamed. */
  readonly parentRunId: string;
  /** The child's own native run id, which a client attaches to at `GET <prefix>/runs/<childRunId>`. */
  readonly childRunId: string;
  /** The catalog agent the child runs as. */
  readonly childAgentName: string;
  /** Whether the child is a durable workflow rather than an in-process call. */
  readonly durable: boolean;
  /** The parent's tool-call id, when the child belongs under that call. */
  readonly toolCallId?: string;
};

/** How a child run ended: the terminal statuses a child run records. */
export type ChildRunSettledStatus = 'completed' | 'failed' | 'aborted';

/** The `value` of a {@link CHILD_RUN_SETTLED_EVENT_NAME} event. */
export type ChildRunSettledAnnouncement = {
  readonly childRunId: string;
  readonly status: ChildRunSettledStatus;
};

/**
 * The `value` of a {@link TOOL_GRANT_SETTLED_EVENT_NAME} event, sent once for each tool approval a
 * resume answered with `remember` and applied, whether or not the grant took hold. It sits in the
 * opening events of the resume's stream, after the snapshots and before the replayed call, and it is
 * live only: a run's recorded history never holds it, so a reload does not show it. A resume that
 * took over another attempt's work (a recovered command) sends none.
 */
export type ToolGrantSettledAnnouncement = {
  /** The interrupt the person answered: the tool approval's review id. */
  readonly interruptId: string;
  /** The tool call the approval was for. */
  readonly toolCallId: string;
  /** The name the call reports the tool by. */
  readonly toolName: string;
  /** The native `AgentRun.id` that raised the approval (not the continuation the resume starts). */
  readonly runId: string;
  /** Whether the grant was stored with the decision. `false` when the decision did not store it. */
  readonly remembered: boolean;
  /**
   * Whether the next ask for the tool in this chat will be skipped. `false` when the tool always
   * asks (its agent's `approvals` says `always`, or the chat's permission mode is `always`) or is
   * held to a read-only mode, because those answer `ask` or `deny` whatever the grant says, and
   * `false` for a code agent or a plugin agent, whose next call asks again because the Bureau does
   * not wire the chat's grants into its toolbox. A file agent and a tried agent are weighed. Always
   * `false` when `remembered` is.
   */
  readonly loosened: boolean;
};

/**
 * Whether `event` is one of the live-only announcements: a memory record written, a wakeup
 * scheduled, a child run started or settled, a tool grant settled, input delivered. A stream announces them when
 * they happen and never reads them back out of a run's recorded history. (`bureau.asset-part` is
 * not one: it names a part of a message a replay shows.)
 */
export function isLiveAnnouncement(event: Event): boolean {
  return (
    event.type === EventType.CUSTOM &&
    (event.name === MEMORY_WRITTEN_EVENT_NAME ||
      event.name === INPUTS_DELIVERED_EVENT_NAME ||
      event.name === WAKEUP_SCHEDULED_EVENT_NAME ||
      event.name === CHILD_RUN_STARTED_EVENT_NAME ||
      event.name === CHILD_RUN_PROGRESS_EVENT_NAME ||
      event.name === CHILD_RUN_SETTLED_EVENT_NAME ||
      event.name === TOOL_GRANT_SETTLED_EVENT_NAME)
  );
}

/**
 * Whether `event` is one of the `REASONING_*` family. Reasoning is the model's chain of thought:
 * it goes to the run's owner, live, and to no one else, and no snapshot or replay holds it.
 */
export function isReasoningEvent(event: Event): boolean {
  return (
    event.type === EventType.REASONING_START ||
    event.type === EventType.REASONING_MESSAGE_START ||
    event.type === EventType.REASONING_MESSAGE_CONTENT ||
    event.type === EventType.REASONING_MESSAGE_END ||
    event.type === EventType.REASONING_MESSAGE_CHUNK ||
    event.type === EventType.REASONING_END ||
    event.type === EventType.REASONING_ENCRYPTED_VALUE
  );
}

/**
 * The `provider` of the `file` part source an AG-UI message names a managed asset with: `value` is
 * the asset's id. A client that sends or reads an attachment branches on it.
 */
export const ASSET_FILE_PROVIDER = 'bureau';

/**
 * Where an assistant row of a `MESSAGES_SNAPSHOT` keeps the managed assets it carries, in its
 * `metadata`, as a list of {@link AssetPartReference}. An AG-UI assistant message holds text only,
 * so the assets ride beside it, the way Conversationalist keeps cited text parts under
 * `conversationalist:textParts`. A client reads it by name, so it is a one-way door.
 */
export const ASSET_PARTS_METADATA_KEY = 'bureau:assetParts';

/** One managed asset an assistant message carries: its position in the message's parts, and what it is. */
export type AssetPartReference = {
  /** The part's position among the message's parts, as the run's `partIndex` counts them. */
  readonly index: number;
  readonly assetId: string;
  /** The asset's media type; `application/octet-stream` when the part declared none. */
  readonly mediaType: string;
};

/** The `value` of a {@link ASSET_PART_EVENT_NAME} event. */
export type AssetPartAnnouncement = AssetPartReference & { readonly messageId: string };

/** The key every event's `metadata` carries Bureau's own fields under, as `@ag-ui/client` namespaces its own. */
export const BUREAU_METADATA_KEY = '@lostgradient/bureau';

/**
 * What Bureau adds to an event.
 *
 * `durable` is defined by provenance, not by AG-UI type: it is `true` exactly
 * when the event is the projection of one record in Bureau's durable event
 * history, and `cursor` is then that record's opaque cursor. A live-only delta
 * is `durable: false` and carries no cursor, so it can never advance a durable
 * replay cursor. A snapshot is `durable: false` and carries the cursor of the
 * last durable record at the moment it was taken, which is where the durable
 * tail resumes.
 */
export type BureauEventMetadata = {
  /** The native `AgentRun.id`. Absent on an event with no native run behind it (a door refusal). */
  readonly runId?: string;
  /** The Bureau session, which is the AG-UI thread. Absent when `runId` is. */
  readonly sessionId?: string;
  readonly durable: boolean;
  readonly cursor?: string | undefined;
  /** Set on a terminal event when the run ended on a guardrail tripwire. */
  readonly tripwire?: true | undefined;
};

/** Which run an event belongs to, and the clock that dates it. */
export type EventStamp = {
  readonly nativeRunId?: string | undefined;
  readonly sessionId?: string | undefined;
  readonly now: () => number;
  /**
   * The name a client is shown for a tool call the model named `name` (COR-1879): a plugin's tool
   * as `plugin:tool`, the name its result and approval report it by, rather than the provider's
   * `plugin__tool` ({@link pluginToolCallName}). Absent, the model's name.
   */
  readonly toolCallName?: ((name: string) => string) | undefined;
};

/**
 * COR-1879 — the {@link EventStamp.toolCallName} of a Bureau whose running plugins are `running()`:
 * a call the model named `plugin__tool` is shown as `plugin:tool` when `plugin` is running. Only
 * then: a host tool keyed `plugin__tool` clashes with that plugin's tool, so while the plugin runs
 * the name is its tool's; a tool source's `source__tool`, with no plugin of that name, keeps its
 * own name.
 */
export function pluginToolCallName(running: () => ReadonlySet<string>): (name: string) => string {
  return (name) => {
    const parsed = fromNamespacedToolName(name);
    return parsed !== undefined && running().has(parsed.namespace) ? formatToolId(parsed) : name;
  };
}

/**
 * Dates `event` and attaches Bureau's metadata. The event is built as a member of
 * `@ag-ui/core`'s `Event` union by its caller, which is what keeps the mount from
 * emitting a shape the protocol does not define; the conformance suite parses
 * every event it receives with the package's own schema as well.
 */
export function stamp<TEvent extends Event>(
  event: TEvent,
  context: EventStamp,
  label: Pick<BureauEventMetadata, 'durable' | 'cursor' | 'tripwire'>,
): TEvent {
  const metadata: BureauEventMetadata = {
    ...(context.nativeRunId === undefined ? {} : { runId: context.nativeRunId }),
    ...(context.sessionId === undefined ? {} : { sessionId: context.sessionId }),
    durable: label.durable,
    ...(label.cursor === undefined ? {} : { cursor: label.cursor }),
    ...(label.tripwire === undefined ? {} : { tripwire: label.tripwire }),
  };
  const base: BaseEvent = {
    type: event.type,
    timestamp: context.now(),
    metadata: { ...event.metadata, [BUREAU_METADATA_KEY]: metadata },
  };
  return { ...event, ...base };
}
