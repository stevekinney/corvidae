import type { AnyToolbox, ToolExecutionResult } from 'armorer';
import type { JSONValue, ToolCall } from 'armorer/protocol';
import type {
  ConversationSnapshot,
  MediaContent,
  MultiModalContent,
  TextContent,
  TokenUsage,
} from 'conversationalist';
import type { HumanInputSchema } from '../human-input-schema';

import type { AccumulatedCost } from '../cost-estimation';
import type { EffectiveContextTail, StoredEffectiveContext } from '../effective-context-record';
import type { GeneratedMediaAdmission } from '../generated-media';
import type { PlanReason } from '../providers/plan-reason';
import type { Effort } from '../providers/types';
import type { EventDispatcher } from '../run-step';
import type { RunOptions } from '../types';
import type { CHECKPOINT_RECORD_SCHEMA_VERSION } from './checkpoint-version';

/**
 * The durable cursor for a run. This is the minimal plain-cloneable state the
 * durable workflow generator carries across a `yield*` checkpoint boundary.
 *
 * It deliberately holds NO `Conversation` instance — only the step index plus
 * the run-level accumulators. The conversation transcript is persisted
 * separately as a {@link ConversationSnapshot} (a `structuredClone`-safe tree),
 * because a `Conversation` class instance with prototype methods fails Weft's
 * `validateCloneable` check if it crosses a yield.
 *
 * The accumulators (`totalUsage`, `lastContent`, `schemaAttempts`) mirror the
 * run-scoped locals of the in-memory `executeLoop` so a resumed run continues
 * with the same usage totals and schema-retry budget rather than silently
 * resetting them to zero. They are exactly the plain half of `RunState` (its
 * `steps: StepResult[]` array — which embeds live `Conversation` instances — is
 * never carried across a yield; per-step records are persisted instead).
 */
export interface RunCursor {
  /**
   * The record version (COR-713), stamped on every write. A cursor written before records were
   * versioned has none and fails to load with `UnsupportedCheckpointRecordVersionError`.
   */
  schemaVersion: typeof CHECKPOINT_RECORD_SCHEMA_VERSION;
  /** Zero-based index of the next step to execute. */
  step: number;
  /** Accumulated token usage across all completed steps. */
  totalUsage: { prompt: number; completion: number; total: number };
  /**
   * Cost of every request in `totalUsage`, each priced on its own usage. Absent for a run with no
   * `costEstimation` and for a cursor persisted before costs were accumulated.
   */
  cost?: AccumulatedCost | undefined;
  /**
   * Who the calls so far bill, sorted and unique. Absent on a cursor persisted before billing was
   * recorded.
   */
  billing?: Array<NonNullable<TokenUsage['billing']>> | undefined;
  /** A call so far was made on a customer's own computer. */
  runtime?: TokenUsage['runtime'];
  /** A call so far answered with no usage. */
  callWithoutUsage?: true | undefined;
  /** Content of the most recent assistant turn. */
  lastContent: string;
  /**
   * The parts of the run's final assistant row, set wherever `lastContent` is: the last step's
   * settled parts, or the `onMaximumSteps` replacement row's parts when it replaced it. A
   * recovered run rebuilds the run-wide `RunResult.parts` from the step records' parts followed
   * by these when {@link RunCursor.finalRowIsReplacement}.
   */
  lastParts: readonly MultiModalContent[];
  /** True when the final row is an `onMaximumSteps` replacement rather than the last step's row. */
  finalRowIsReplacement: boolean;
  /** Run-scoped count of structured-output schema retries already consumed. */
  schemaAttempts: number;
  /**
   * The `configVersion` `SteeringAppliedEvent` last fired for, on this run
   * (AB-221). Mirrors `RunState.lastAppliedConfigVersion` across a
   * checkpoint boundary the same way `schemaAttempts` does, so a recovered
   * run does not re-fire `steering.applied` for a `configVersion` an
   * earlier, already-committed step already stamped.
   */
  lastAppliedConfigVersion: number;
  /**
   * COR-1810 — the message count and conversation digest of the last step whose record stored an
   * effective context, so the next step stores its own as a delta from it. Absent before the first
   * such step and in a cursor written before it existed, in which case the next step stores its
   * effective context whole.
   */
  effectiveContextTail?: EffectiveContextTail | undefined;
  /**
   * The workflow version identifier this run was created under (see
   * {@link import('./run-workflow').createRunWorkflow}'s `version` option),
   * stamped once at run creation and carried unchanged across every subsequent
   * cursor update. `undefined` for a run created before workflow versioning
   * existed, or when no version was configured for the engine that started it —
   * always treated as compatible (no mismatch is ever reported when either side
   * of a comparison is unset). See {@link import('./create-run-engine').CreateRunEngineOptions.runWorkflowVersion}
   * for how this is compared against the currently-registered version on
   * recovery.
   */
  workflowVersion?: string | undefined;
}

/**
 * A tool call as a durable step records it (COR-1872). `toolId` is the id of the tool the call's
 * name resolved to when the step recorded it, `namespace:name@version` for a versioned tool, so a
 * later reader can tell which version ran and refuse to run the call again on any other. It is
 * absent when the name resolved to no single tool. Optional, so it adds no record version: a record
 * written before it existed reads as calls that pinned nothing.
 */
export type RecordedToolCall = ToolCall & { readonly toolId?: string | undefined };

/**
 * A plain, cloneable projection of a single completed step.
 *
 * Mirrors the public {@link import('../types').StepResult} shape but OMITS the
 * `conversation: Conversation` field — that instance is not serializable and is
 * persisted once per run as a {@link ConversationSnapshot} rather than per step.
 */
export interface StepRecord {
  /** The record version (COR-713); see {@link RunCursor.schemaVersion}. */
  schemaVersion: typeof CHECKPOINT_RECORD_SCHEMA_VERSION;
  step: number;
  content: string;
  /** The step's settled parts in provider order; generated media is a managed-asset reference. */
  parts: readonly MultiModalContent[];
  /** The id of the assistant row the step committed; absent when it committed none. */
  messageId?: string | undefined;
  /** The step's tool calls, each with the versioned id of the tool it named (COR-1872). */
  toolCalls: readonly RecordedToolCall[];
  results: readonly ToolExecutionResult[];
  usage?: { prompt: number; completion: number; total: number } | undefined;
  metadata?: Record<string, JSONValue> | undefined;
  /**
   * The effective-context epoch the generate attempt that produced the step sealed (COR-581,
   * `StepResult.contextEpochId`); absent when the run seals none. Optional, so it adds no record
   * version: a record written without it reads as a step that named no epoch.
   */
  contextEpochId?: string | undefined;
  /**
   * Why the step's generation ran on the model it did (COR-1810, `StepResult.planReason`). Optional,
   * so it adds no record version: a record written before it existed reads as a step with no reason.
   */
  planReason?: PlanReason | undefined;
  /**
   * What the step's model saw (COR-1810, `StepResult.effectiveContext`), in the versioned stored
   * form: a `delta` of the message digests and ids added since the previous stored step, tied to
   * that step's conversation by `prefixDigest`, when this step's conversation extends it, and the
   * capped record whole (`full`) otherwise, as after a compaction or a redaction. A step's write is
   * therefore the same size however long an append-only conversation grows (COR-1376);
   * `rebuildEffectiveContexts` rebuilds each step's whole record, capped at 256 KiB, from the
   * run's records. Kept with the run's checkpoint and so for as long as the run's checkpoints are.
   * Optional, so it adds no record version: a record written before it existed reads as a step
   * with none.
   */
  effectiveContext?: StoredEffectiveContext | undefined;
  final: boolean;
}

/**
 * The complete durable checkpoint for a run, assembled from the individually
 * persisted pieces (cursor, transcript snapshot, per-step records).
 *
 * This is what {@link import('./checkpoint-store').CheckpointStore.loadCheckpoint}
 * returns and what a recovered run is rehydrated from.
 */
export interface RunCheckpoint {
  runId: string;
  cursor: RunCursor;
  /** Snapshot of the run-scoped conversation transcript, or `null` if none persisted yet. */
  conversation: ConversationSnapshot | null;
  /** Completed step records in step order. */
  steps: StepRecord[];
}

/**
 * A pending self-wakeup registered by the `scheduleWakeup` tool during a run.
 * When present after the main step loop exits, the `agentRun` workflow will
 * `yield* ctx.sleep(duration)` — parking the durable run until the timer
 * fires. Per AB-41's ratified decision record, once the timer fires the
 * workflow CONTINUES the same run with one more agent generation step
 * (AB-45); it never merely delays terminal completion.
 *
 * The `note` is appended to the conversation on wakeup so the agent knows why
 * it resumed (e.g. "Wake me up to check the deploy").
 */
export interface PendingWakeup {
  /**
   * How long to sleep. A Weft {@link Duration}: milliseconds (number) or
   * ISO-8601 / human-readable string (e.g. `'6h'`, `'PT30M'`, `'500ms'`).
   */
  duration: number | string;
  /** Optional note to surface when the run resumes after sleeping. */
  note?: string | undefined;
}

/**
 * A pending human-input gate registered by the `requestHumanInput` tool during
 * a run (F3 — HITL). When present after the main step loop exits, the
 * `agentRun` workflow will `yield* ctx.waitForSignal(signalName)` before
 * continuing — parking the durable run until a human sends the named signal via
 * `session.signal(runId, signalName, payload)`.
 */
export interface PendingHumanWait {
  /**
   * The signal name the run parks on. The human sends the same name when
   * releasing the run (e.g. `'human-response'`).
   */
  signalName: string;
  /** Optional prompt to surface to the human reviewer. */
  prompt?: string | undefined;
  /**
   * The JSON Schema (2020-12) the agent's author configured for this signal, when one is: the
   * shape of the answer the wait expects. It is persisted with the wait, so a restart reads it back.
   */
  inputSchema?: HumanInputSchema | undefined;
  /**
   * COR-2426 — what the agent wrote beside the call in the step that parked: kept with the wait, in
   * the same write, so a review says what the agent said and not only its prompt.
   */
  said?: string | undefined;
}

export interface PendingChildWait {
  readonly schemaVersion: 1;
  readonly parentRunId: string;
  readonly childRunId: string;
  readonly toolCallId: string;
  readonly principal: string;
}

export type DurableChildWaitResolution =
  | { readonly status: 'pending' }
  | { readonly status: 'settled'; readonly child: JSONValue }
  | { readonly status: 'unobservable'; readonly child: JSONValue }
  | { readonly status: 'not-found' };

/**
 * The non-serializable, per-run behavior a durable workflow needs but cannot
 * checkpoint: the `generate` function, the `toolbox`, the hook registry, the
 * event emitter, and the other closures from {@link RunOptions}. Checkpoints
 * persist run *state* (cursor, transcript, step records); this is run *behavior*.
 *
 * It is handed to the durable `agentRun` workflow as Weft's per-run `services`
 * value (`engine.start(type, input, { services })`, read as `ctx.services`),
 * which is never checkpointed and is re-provided on cross-process recovery by
 * the engine's `resolveWorkflowServices` resolver.
 */
export interface DurableRunDeps {
  options: RunOptions;
  toolbox: AnyToolbox;
  /**
   * The event emitter the run's steps dispatch to. Present under inline mode so
   * the durable path emits the same `CombinedOperativeEventMap` events as the
   * in-memory loop (hooks/events parity); `undefined` for a headless durable run
   * with no observable surface.
   */
  emitter?: EventDispatcher | undefined;
  /**
   * Set only by `createRecoveredRunEventSurface`: this run was reattached in
   * this process, so replay may hide its park (COR-121). Gates the human-wait
   * park marker.
   */
  recoveredRun?: boolean | undefined;
  /**
   * AB-239 — invoked twice per step (via `StepDeps.onStepToolbox`, which
   * `runStep` calls at step start and `run-workflow.ts` calls again at step
   * end): with that step's resolved toolbox at start, with the base
   * `toolbox` at end. Lets the driver's `ToolboxEventForwarder` keep
   * `toolbox.*` event forwarding attached to a `selectTools`-swapped step
   * toolbox for exactly that step's duration — including across a park
   * (`ctx.waitForSignal`/`ctx.sleep`) between this step ending and the next
   * one starting. `undefined` for a headless durable run with no `emitter`
   * (nothing to forward to) — see `createToolboxEventForwarder`.
   */
  onStepToolbox?: ((toolbox: AnyToolbox) => void) | undefined;
  /**
   * A pending self-wakeup registered during this run by the `scheduleWakeup`
   * tool. When present after the main step loop exits, the workflow performs
   * `yield* ctx.sleep(duration)` to park until the timer fires.
   *
   * Mutable by the `scheduleWakeup` tool (which runs inside `ctx.memo`). The
   * FIRST request in a step wins (COR-1578): the tool refuses a request made
   * while this slot or `pendingHumanWait` is already set, so a step never
   * overwrites it. The workflow resets it at the start of every step and
   * reads it from the step's memo result.
   */
  pendingWakeup?: PendingWakeup | undefined;
  /**
   * F3 — A pending human-input gate registered by the `requestHumanInput` tool.
   * When present after the main step loop exits, the workflow performs
   * `yield* ctx.waitForSignal(signalName)` to park until a human sends the
   * signal via `session.signal(runId, signalName, payload)`.
   *
   * Mutually exclusive with `pendingWakeup` within a step: the FIRST request
   * (either wakeup or human-wait) wins (COR-1578), because each tool refuses a
   * request made while either slot is already set. Mutable by the
   * `requestHumanInput` tool inside `ctx.memo`.
   */
  pendingHumanWait?: PendingHumanWait | undefined;
  /** Mutable slot for the single child-wait request accepted by this step. */
  pendingChildWait?: PendingChildWait | undefined;
  /** Registers the first authorized child-wait request for the current step. */
  requestChildWait?:
    | ((
        request: Omit<PendingChildWait, 'schemaVersion'>,
      ) => { parked: true } | { parked: false; reason: 'already-parked' | 'unauthorized' })
    | undefined;
  /** Principal bound to the durable child-wait capability for this run. */
  childWaitPrincipal?: string | undefined;
  /** Original tool-call identifiers whose provisional settlement is deferred. */
  deferredChildCallIds?: Set<string> | undefined;
  /** Resolves a recovered child-wait request against the host child topology. */
  resolveChildWait?:
    ((request: PendingChildWait) => Promise<DurableChildWaitResolution>) | undefined;
  /**
   * Optional plain metadata to persist with the committed step record after
   * `runStep` finishes. This runs immediately before `recordStep`, so the
   * returned data shares the step record's commit boundary.
   */
  getStepMetadata?: () => Record<string, JSONValue> | undefined;
  /**
   * COR-713: receives every generated-media admission a step starts, so the run's terminal
   * result and `ActiveRun.closed()` wait for each to settle. Set by the driver that created the
   * run; a step with no tracker still admits, it just cannot be waited on.
   */
  admissionTracker?: ((admission: GeneratedMediaAdmission) => void) | undefined;
}

// AB-42 — session-input admission and delivery semantics. Type-only: these
// types fix the request, receipt, and state-transition shapes for
// `submitSessionInput` (AB-42's illustrative name; the runtime method itself is
// `ab-42-bureau-a`/`ab-42-bureau-b`'s scope, not this file's). No runtime
// behavior is attached here. See AB-42's decision record and
// `documentation/operative-type-safe-api.md`'s "Session input admission"
// section for the full contract these types participate in.

/** How an admitted {@link SessionInputRecord} is delivered to the session. */
export type SessionInputDeliveryMode = 'steer' | 'queue';

/** The subset of `MultiModalContent` (`packages/conversationalist/src/multi-modal.ts`) a caller
 *  may submit as session input: `TextContent` (citation metadata omitted — see below) and every
 *  `MediaContent` member (`ImageContent`, `AudioContent`, `VideoContent`, `DocumentContent`,
 *  `FileContent`), each addressed by a `ContentSource`. An explicit allowlist, not
 *  `Exclude<MultiModalContent, ...>` against the provider-generated/response-only kinds
 *  (`ThinkingContent`, `RedactedThinkingContent`, `ServerToolUseContent`,
 *  `WebSearchToolResultContent`, `ServerToolResultContent`, `ContainerUploadContent`):
 *  `conversationalist` is consumed at a `^` semver range, and a blacklist silently admits any new
 *  `MultiModalContent` variant a future compatible release adds, defeating the deliberate ownership of
 *  widening this union. Every excluded kind is either rejected outright (the
 *  Anthropic adapter throws serializing `container_upload` and the other response-only blocks as
 *  request content; the OpenAI and Gemini adapters reject `container_upload` with an
 *  `UnsupportedContentError`) or misattributed if replayed as if the user had sent it. AB-42's
 *  coordinator amendments (2026-09-02) own this exclusion; COR-716 widened the media members.
 *
 *  The text branch forbids `citations` structurally (`citations?: undefined`), not merely via
 *  `Omit<TextContent, 'citations'>`: because TypeScript is structurally typed, `Omit<>` alone
 *  only drops the property requirement — a caller holding a value already typed as `TextContent`
 *  (with `citations` set) is still assignable to `Omit<TextContent, 'citations'>`, since excess
 *  properties on a non-literal source go unchecked. `citations?: undefined` makes any non-`undefined`
 *  `citations` a type error at every call site, literal or not. */
export type UserAdmissibleContent =
  (Omit<TextContent, 'citations'> & { readonly citations?: undefined }) | MediaContent;

/** The message-shaped subset of the document's `AgentInput` this contract accepts: exactly
 *  what one `Message.content` can hold (`string | ReadonlyArray<MultiModalContent>`, matching
 *  `packages/conversationalist/src/types.ts:140`), narrowed to {@link UserAdmissibleContent} per
 *  AB-42's coordinator amendments (2026-09-02). The `{ conversation }` variant of `AgentInput`
 *  is out of scope for session-input admission; a caller with a full conversation to inject uses
 *  Bureau's conversation-replacement surface. AB-70 owns any future widening of the admissible
 *  content within this message-shaped constraint. */
export type SessionInputPayload = string | ReadonlyArray<UserAdmissibleContent>;

/** Per AB-42's coordinator amendments (2026-09-02): `TPayload` is bounded by
 *  {@link SessionInputPayload} so an explicit type argument can narrow the payload (e.g. to
 *  `string`, or to a single {@link UserAdmissibleContent} member) but never widen it past the
 *  user-admissible union. */
export interface SessionInputRecord<TPayload extends SessionInputPayload = SessionInputPayload> {
  /** Caller-supplied idempotency identity, or server-generated when the caller omits one. */
  readonly id: string;
  readonly idOrigin: 'caller' | 'generated';
  readonly sessionId: string;
  /** Authenticated sender. Required, unlike `StartedWorkIdentity.owner`. */
  readonly principal: string;
  readonly deliveryMode: SessionInputDeliveryMode;
  readonly payload: TPayload;
  /** Content-addressed digest of the canonicalized payload; part of the idempotency binding. */
  readonly payloadDigest: string;
  readonly admittedAt: string; // ISO
  /** The record's own eligibility deadline. Absent means no deadline. Distinct from
   *  post-terminal retention, which the document's line 569 rule governs separately. */
  readonly expiresAt?: string | undefined; // ISO
  /** Present only when admitted as an explicit successor to a still-pending input. Never inferred. */
  readonly supersedes?: string | undefined;
}

/** Caller-facing admission request. `SessionInputRecord` is the persisted, server-computed shape
 *  (`idOrigin`, `payloadDigest`, `admittedAt` are assigned by admission). `principal` is included
 *  here, matching `BureauRunOptions.principal`'s placement; the calling layer (the gateway's
 *  `resolvePrincipal(context)`, `hooks.ts:152`) attaches it from the authenticated request. The
 *  gateway body schema for `POST /sessions/:id/input` is `Omit<SessionInputAdmissionRequest,
 *  'principal'>`; a body-supplied `principal` is never trusted. Per AB-42's coordinator
 *  amendments (2026-09-02), `TPayload` is bounded by {@link SessionInputPayload}, matching
 *  {@link SessionInputRecord}. */
export interface SessionInputAdmissionRequest<
  TPayload extends SessionInputPayload = SessionInputPayload,
> {
  readonly id?: string | undefined;
  readonly principal: string;
  readonly deliveryMode: SessionInputDeliveryMode;
  readonly payload: TPayload;
  /** ISO. The input is not delivered at a step boundary after this instant (COR-1661). */
  readonly expiresAt?: string | undefined;
  readonly supersedes?: string | undefined;
  /**
   * The incarnation of the session the caller checked the input against. A session deleted and
   * created again under the same id is a new incarnation, and input naming an earlier one is
   * answered `not-found`, never admitted to the new one. Omitted, the session as it is now.
   */
  readonly incarnation?: string | undefined;
}

// Illustrative: submitSessionInput(sessionId: string, request: SessionInputAdmissionRequest): Promise<SessionInputAdmissionOutcome>

export interface SessionInputReceipt {
  readonly id: string;
  readonly sessionId: string;
  readonly deliveryMode: SessionInputDeliveryMode;
  /** Server-assigned per-session FIFO position, distinct from `revision`. */
  readonly admissionSequence: number;
  readonly revision: number;
  readonly state: SessionInputState;
  readonly admittedAt: string;
}

export interface SessionInputConflict {
  readonly id: string;
  /** `'id-owned-by-other-principal'` is per AB-42's coordinator amendments (2026-09-02): a
   *  session-input `id` is unique within its `sessionId` regardless of principal. A different
   *  `principal` submitting an `id` that already exists in the session gets this reason, and the
   *  existing record is untouched; the idempotency key stays `(principal, 'session-input', id)`
   *  for replay detection by the same principal. */
  readonly reason:
    | 'session-mismatch'
    | 'target-mismatch'
    | 'delivery-mode-mismatch'
    | 'payload-mismatch'
    | 'id-owned-by-other-principal';
  readonly originalReceipt: SessionInputReceipt;
}

export type SessionInputAdmissionOutcome =
  | { readonly outcome: 'admitted'; readonly receipt: SessionInputReceipt }
  | { readonly outcome: 'replayed'; readonly receipt: SessionInputReceipt }
  | { readonly outcome: 'conflict'; readonly conflict: SessionInputConflict }
  | { readonly outcome: 'not-found' }
  | { readonly outcome: 'session-terminal'; readonly sessionId: string }
  | { readonly outcome: 'unsupported-capability'; readonly reason: string }
  | {
      readonly outcome: 'backlog-exhausted';
      readonly scope: 'session' | 'principal';
      readonly limit: number;
    };

/**
 * A caller's request to take back one input it admitted and the run has not taken yet: a
 * follow-up the person removes before the run reaches it. `principal` is the authenticated
 * caller, attached by the calling layer as for {@link SessionInputAdmissionRequest}; only the
 * principal that admitted the input may retract it.
 */
export interface SessionInputRetractionRequest {
  /** The caller-facing id the input was admitted under. */
  readonly id: string;
  /** The authenticated caller. An input another principal admitted is answered `not-found`. */
  readonly principal: string;
  /**
   * The incarnation of the session the caller checked the input against. An input naming an
   * earlier incarnation is answered `not-found`. Omitted, the session as it is now.
   */
  readonly incarnation?: string | undefined;
}

/**
 * What retracting an input settled:
 *
 * - `retracted`: the input will never be delivered. It was cancelled before any run took it, or
 *   it had already ended undelivered (cancelled, expired, failed); `receipt` says which.
 * - `delivered`: too late. The run already took the input into the conversation, or holds it at
 *   the step boundary that is appending it; the turn stands, and `receipt` reads `promoted`, or
 *   `accepted` until the step that holds it commits.
 * - `not-found`: no such input in the session for this caller, or no such session.
 * - `unsupported-capability`: the host keeps no durable mailbox to retract from.
 */
export type SessionInputRetractionOutcome =
  | { readonly outcome: 'retracted'; readonly receipt: SessionInputReceipt }
  | { readonly outcome: 'delivered'; readonly receipt: SessionInputReceipt }
  | { readonly outcome: 'not-found' }
  | { readonly outcome: 'unsupported-capability'; readonly reason: string };

export type SessionInputState =
  | 'accepted' // admitted, `steer` mode, waiting for the next safe boundary
  | 'queued' // admitted, `queue` mode, waiting for FIFO turn
  | 'promoted' // terminal-success: model-visible message and record committed together
  | 'rejected' // terminal-failure: authorization revoked, or session went terminal, after admission
  | 'expired' // terminal-failure: the input's own eligibility deadline passed before promotion
  | 'superseded' // terminal-failure: explicitly replaced by a named successor before promotion
  | 'canceled' // terminal-failure: caller or session-owner canceled before promotion
  | 'failed'; // terminal-failure: promotion was attempted and the session could not consume it

export interface SessionInputPromotion {
  readonly promotedAt: string; // ISO
  readonly conversationMessageId: string; // the message this input became
  /** Ordinal of the provider-turn boundary this input was consumed at. AB-67 owns the boundary's definition. */
  readonly providerTurn: number;
}

/** Populated on every terminal-failure `SessionInputState`. */
export interface SessionInputFailure {
  readonly failedAt: string; // ISO
  readonly reason:
    | 'session-terminal'
    | 'authorization-revoked'
    | 'deadline-passed'
    | 'superseded-by' // pairs with `SessionInputRecord.supersedes` on the successor
    | 'caller-canceled'
    | 'promotion-failed';
}

/**
 * One admitted session input a run's step boundary received from its
 * {@link SessionInputGate} (COR-1476). Plain data: it is read inside a step's
 * memo and nothing live crosses a checkpoint.
 */
export interface ClaimedSessionInput {
  /** The input's caller-facing identity, unique within its session while the mailbox retains it. */
  readonly id: string;
  /**
   * The immutable identity of the admitted command. Unlike {@link id}, which a
   * caller may legitimately reuse once the mailbox has retired the record, this
   * names exactly one admission, so delivery and promotion are keyed by it.
   */
  readonly commandId: string;
  readonly deliveryMode: SessionInputDeliveryMode;
  readonly payload: SessionInputPayload;
}

/** An input a step boundary appended to the conversation, handed to {@link SessionInputGate.settle}. */
export interface SessionInputDelivery {
  readonly id: string;
  readonly commandId: string;
  /** The session the input was admitted to. */
  readonly sessionId: string;
  /** When the step delivered it, from the run's clock, recorded in the step's memo. */
  readonly deliveredAt: string;
  /** The conversation message the input became. */
  readonly conversationMessageId: string;
  /** The step index of the provider-turn boundary the input was consumed at. */
  readonly providerTurn: number;
}

/**
 * The seam through which a durable run receives session input admitted while it
 * is live (COR-1476). The run workflow consults it at every step boundary,
 * before the step generates, and once more if the step would otherwise end the
 * run (while the run has steps left): whatever {@link SessionInputGate.claimPending}
 * returns is appended to the conversation as user messages, in the order
 * returned, as part of the same memoized step. The step's checkpoint write then
 * promotes each input in the SAME atomic write as the transcript that holds it,
 * and {@link SessionInputGate.settle} retires the inputs' mailbox commands.
 *
 * Operative owns the contract and Bureau supplies the implementation over its
 * session-input mailbox, exactly as `SteeringGate` is supplied. Supplied via
 * `RunOptions.sessionInput`; a run without one receives no session input.
 *
 * Exactly-once delivery rests on what the implementation keeps: a durable record
 * of which run is delivering each command, written before the input is appended,
 * honored by every other live run, and released or taken over only when its owner
 * is no longer live.
 */
export interface SessionInputGate {
  /**
   * The inputs to deliver at this boundary, in admission order. Never returns
   * an input out of order, and never an input another live run is delivering.
   */
  claimPending(): Promise<readonly ClaimedSessionInput[]>;
  /**
   * Retires the mailbox commands of inputs whose promotion already committed
   * with the run's transcript. Writes nothing durable, is idempotent, and a
   * failure to retire one is retried by the next boundary rather than failing the run.
   */
  settle(deliveries: readonly SessionInputDelivery[]): Promise<void>;
  /**
   * Releases everything the gate holds: stops keeping its claims alive and
   * returns each unretired lease to the mailbox. Called when the run ends,
   * however it ends. Optional.
   */
  dispose?(): void | Promise<void>;
}

// AB-67 — the runtime steering contract (decision record, ratified
// 2026-09-01). Type-only export; no runtime behavior attached. See
// `documentation/operative-type-safe-api.md`'s "## Steering commands"
// section for the full contract these types are drawn from verbatim.

/**
 * The permission modes a chat can be set to (COR-1936): how readily its tool calls ask a person.
 * Operative only carries the value through steering; Bureau decides what each one does to a call.
 *
 * - `on-changes`: the default; each tool asks as its own approval setting says.
 * - `always`: every call asks.
 * - `read-only`: a call to a tool that is not read-only is denied.
 * - `allow-all`: a tool that would ask because of `on-changes` runs without asking.
 */
export const PERMISSION_MODES = ['always', 'on-changes', 'allow-all', 'read-only'] as const;

/** A permission mode a chat can be set to; see {@link PERMISSION_MODES}. */
export type PermissionMode = (typeof PERMISSION_MODES)[number];

/**
 * The eight configuration-facing operations `SteeringCommand` covers. Agent,
 * provider, model, route, and effort changes apply no earlier than the entry
 * of the next `runStep` call; agent-identity applies at step 0 of the
 * session's next `bureau.run` call; pause and resume gate that same
 * `runStep` entry. See AB-67's decision record, "Decisions by acceptance
 * criterion", for the per-operation authority, validation boundary,
 * application boundary, acknowledgement, rejection, supersession, and
 * terminal-behavior table.
 */
export type SteeringTargetKind =
  | 'agent-identity'
  | 'route'
  | 'model'
  | 'provider'
  | 'effort'
  | 'permission-mode'
  | 'pause'
  | 'resume';

/**
 * Discriminated by `target`. `pause`/`resume` carry no value: the target
 * itself is the instruction. Every other target carries exactly one of
 * `policyRef` (a named, pre-approved policy the AB-66 selector resolves) or
 * `override` (an exact value), encoded as an exclusive pair — `policyRef?:
 * never` on the `override` arm and `override?: undefined` on the `policyRef`
 * arm — rather than two same-discriminant variants, so a literal supplying
 * both fields with non-`undefined` values, or neither field, is rejected by
 * the type checker at compile time (AB-67's 2026-09-02 coordinator
 * amendments). This package's `exactOptionalPropertyTypes: false` means an
 * explicit `override: undefined` alongside `policyRef` still type-checks —
 * semantically indistinguishable from omitting `override` — so the runtime
 * admission check that exactly one is *present* (not merely non-`undefined`
 * in the type) stays load-bearing, not just defense in depth.
 */
export type SteeringRequestedValue =
  | { readonly target: 'pause' }
  | { readonly target: 'resume' }
  | {
      readonly target: 'agent-identity';
      readonly policyRef: string;
      readonly override?: undefined;
    }
  | {
      readonly target: 'agent-identity';
      readonly override: string;
      readonly policyRef?: undefined;
    } // a catalog agent name; must be a key of Bureau<D>'s agents map
  | { readonly target: 'route'; readonly policyRef: string; readonly override?: undefined }
  | { readonly target: 'route'; readonly override: string; readonly policyRef?: undefined } // must name a configured RoutingOptions.routes entry
  | {
      readonly target: 'model';
      readonly policyRef: string;
      readonly override?: undefined;
      readonly provider?: undefined;
    }
  | {
      readonly target: 'model';
      readonly override: string;
      /**
       * The catalog provider the model is served by (COR-1559), for a deployment whose
       * catalog lists one model name under more than one provider. When present, admission
       * and step selection match the model and the provider; absent (every record written
       * before this field existed), they match the model name alone. It is not the
       * `provider` target: that one is a separate coordinate of its own.
       */
      readonly provider?: string | undefined;
      readonly policyRef?: undefined;
    }
  | {
      readonly target: 'provider';
      readonly policyRef: string;
      readonly override?: undefined;
    }
  | {
      readonly target: 'provider';
      readonly override: string;
      readonly policyRef?: undefined;
    }
  | { readonly target: 'effort'; readonly policyRef: string; readonly override?: undefined }
  | {
      readonly target: 'effort';
      readonly override: Effort;
      readonly policyRef?: undefined;
    } // packages/operative/src/providers/types.ts
  // COR-1936: a chat's permission mode. Not a generation coordinate, so it has no `policyRef`
  // form (no policy profile names one) and no step selection reads it.
  | {
      readonly target: 'permission-mode';
      readonly override: PermissionMode;
      readonly policyRef?: undefined;
    };

/**
 * A versioned steering command: a caller's request to change one of
 * agent-identity, route, model, provider, effort, pause, or resume, admitted
 * against a Bureau session. Parent-owned and addressable on its owning
 * session, matching AB-42's classification of session input.
 */
export interface SteeringCommand {
  readonly id: string;
  readonly idOrigin: 'caller' | 'generated'; // same idempotency shape as AB-42's SessionInputRecord
  readonly sessionId: string; // steering is a Bureau session verb (AB-39's ratified placement), never on AgentRun
  readonly principal: string;
  readonly requestedValue: SteeringRequestedValue;
  /** Optimistic concurrency against the session's own `configVersion` (see
   *  `SteeringDesiredState` below). Absent means "apply regardless of
   *  current desired state"; present means "reject as a conflict if
   *  configVersion has moved past this value." */
  readonly expectedRevision?: number | undefined;
  readonly requestedAt: string; // ISO
  readonly deadline?: string | undefined; // ISO, same semantics as AB-42's SessionInputRecord.expiresAt
  /** `pause`/`resume` only (AB-67's 2026-09-02 coordinator amendments). When
   *  present, must name a non-terminal run owned by `sessionId`, or
   *  admission fails with `SteeringCommandFailure.reason: 'run-terminal'`.
   *  When absent and the session has exactly one non-terminal run, the
   *  command binds to that run and the effective `runId` is recorded on the
   *  accepted command; when absent and the session has zero or more than
   *  one non-terminal run, admission fails with `'run-ambiguous'`.
   *  Configuration-targeting commands (`model`, `provider`, `route`,
   *  `effort`, `agent-identity`) remain session-scoped desired state and
   *  ignore `runId`. */
  readonly runId?: string | undefined;
}

/**
 * One non-`'superseded-by'` member of {@link SteeringCommandFailure} —
 * factored out so each of the six reasons below is its own union member
 * (not grouped into one member with a six-literal `reason`), which is what
 * lets `Extract<SteeringCommandFailure, { reason: R }>` narrow correctly
 * for both a single reason and a subset of reasons (see
 * `events.ts`'s `SteeringFailureReason`).
 *
 * Declares `supersededBy?: undefined` rather than omitting the field entirely —
 * the two catch DIFFERENT malformed shapes, and this one guards the more
 * consequential case. `?: never` rejects a KNOWN, definite `supersededBy:
 * string` reaching this type through a non-literal value (a builder
 * function's return, an intermediate variable, anything not a fresh object
 * literal checked directly against this type) — the shape a real bug looks
 * like: a successor command's id genuinely attached to the wrong `reason`.
 * Omitting the field instead only strengthens the LITERAL case (TypeScript
 * excess-property-checks a fresh object literal against every key the
 * matched member declares — declared as `never`, an object literal
 * supplying a real string still gets caught) but weakens the non-literal
 * one: `Omit`-free structural assignability does not excess-property-check
 * an intermediate value, so a definite `{ supersededBy: string }`-shaped
 * value assigned through a variable would slip through undetected if the
 * field weren't declared at all. The one gap `?: never` cannot close, given
 * this package's repo-wide `exactOptionalPropertyTypes: false`
 * (`tsconfig.base.json`): a literal explicit `supersededBy: undefined`
 * still type-checks — behaviorally identical to omitting the field, so not
 * a real invariant violation — matching `SteeringRequestedValue`'s
 * identical `override?: undefined`/`policyRef?: undefined` caveat
 * (`steering-types.check.ts`).
 */
type SteeringCommandFailureOf<R extends string> = {
  readonly failedAt: string; // ISO
  readonly reason: R;
  readonly supersededBy?: undefined;
};

/**
 * Populated on every terminal-failure `SteeringCommandState` (`rejected`,
 * `superseded`, `failed`), mirroring AB-42's `SessionInputFailure`.
 *
 * AB-236 tightens this to a discriminated union on `reason` (AB-67's
 * 2026-09-02 coordinator amendments fixed `supersededBy` as "present exactly
 * when `reason` is `'superseded-by'` and absent otherwise" in prose; this
 * makes that exclusivity a type error instead of a runtime-only invariant).
 * The `'superseded-by'` member requires `supersededBy`; every other member
 * carries `supersededBy?: undefined` (see `SteeringCommandFailureOf`'s doc
 * comment for the tradeoff that shape makes), so a literal or non-literal
 * value that supplies a real `supersededBy` alongside a different reason,
 * or omits it alongside `'superseded-by'`, fails to type-check. See
 * `steering-types.check.ts` for both malformed shapes pinned with
 * `@ts-expect-error`.
 *
 * A consumer that previously wrote `interface LoggedFailure extends
 * SteeringCommandFailure { traceId: string }` needs an intersection
 * instead — `type LoggedFailure = SteeringCommandFailure & { traceId:
 * string }` — since a TypeScript `interface` cannot `extends` a type
 * containing a union, matching `RunOptions`'s identical migration note.
 */
export type SteeringCommandFailure =
  | SteeringCommandFailureOf<'session-terminal'> // the owning session itself went terminal (closed) before application
  | SteeringCommandFailureOf<'run-terminal'> // pause/resume only: the run it targeted ended (aborted or completed) before its gate could apply
  | SteeringCommandFailureOf<'run-ambiguous'> // pause/resume only: no runId given and the session has zero or more than one non-terminal run (AB-67's 2026-09-02 coordinator amendments)
  | SteeringCommandFailureOf<'authorization-revoked'>
  | SteeringCommandFailureOf<'policy-denied'>
  | SteeringCommandFailureOf<'model-not-allowed'> // a `model` override the session's agent does not allow, decided at admission (COR-1559)
  | SteeringCommandFailureOf<'stale-revision'> // `expectedRevision` is behind the session's `configVersion` (COR-1559)
  | SteeringCommandFailureOf<'shutting-down'> // Bureau was closing admission, so nothing was decided (COR-1559); never logged
  | SteeringCommandFailureOf<'deadline-passed'>
  | {
      readonly failedAt: string; // ISO
      readonly reason: 'superseded-by'; // pairs with a successor command's id, same target
      /** The `id` of the successor `SteeringCommand` (AB-67's 2026-09-02
       *  coordinator amendments). */
      readonly supersededBy: string;
    };

/**
 * `SteeringCommand`'s state machine. `requested` is never persisted on its
 * own: admission is synchronous validate-then-accept-or-reject, so it exists
 * only as the pre-admission moment, satisfied by the transition into
 * `accepted` or a pre-admission rejection outcome.
 */
export type SteeringCommandState =
  | 'requested' // received, not yet validated; exists only as the pre-admission moment, never persisted on its own
  | 'accepted' // validated, written into desired state, waiting for the next boundary
  | 'applied' // terminal-success: consumed at a step boundary, effective state stamped
  | 'rejected' // terminal-failure: invalidated post-admission (authorization revoked, policy denial)
  | 'superseded' // terminal-failure: a later command for the same target was admitted first
  | 'failed'; // terminal-failure: SteeringCommandFailure.reason is 'session-terminal' or, pause/resume only, 'run-terminal'

/**
 * The desired configuration a `SteeringCommand`, once `accepted`, writes
 * into. `configVersion` increments by exactly one on every command that
 * reaches `accepted`, whether or not it has been applied yet; it never
 * decrements and never skips, and is the value `SteeringCommand.expectedRevision`
 * checks optimistic concurrency against.
 */
export interface SteeringDesiredState {
  readonly agentName?: string | undefined;
  readonly route?: string | undefined;
  readonly model?: string | undefined;
  /**
   * The provider the latest `model` override named, or absent when it named none
   * (COR-1559). Kept apart from `provider`, which only a `provider` command sets: a
   * provider command never rewrites it, and a later `model` override replaces it.
   */
  readonly modelProvider?: string | undefined;
  readonly provider?: string | undefined;
  readonly effort?: Effort | undefined;
  /** The chat's permission mode (COR-1936); absent until one is set, which is `on-changes`. */
  readonly permissionMode?: PermissionMode | undefined;
  readonly paused: boolean;
  readonly configVersion: number;
}

/**
 * What the step boundary reads out of `SteeringDesiredState` and stamps onto
 * a step. A separate type from `SteeringDesiredState`, not one type with an
 * "is this applied yet" flag, because a caller inspecting desired state
 * mid-flight must not be told a stale `appliedAtStep`.
 */
export interface SteeringEffectiveState extends SteeringDesiredState {
  /** The step index (`loop.ts`'s `step`) whose boundary last consumed this
   *  state; identical numbering to AB-42's SessionInputPromotion.providerTurn. */
  readonly appliedAtStep: number;
  readonly appliedAtRunId: string;
  readonly appliedAt: string; // ISO
}
