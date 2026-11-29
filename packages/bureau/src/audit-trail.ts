/**
 * Audit trail — Layer B (durable append-only trail).
 *
 * Sinks `tool.*`, memory-write, and run-transition events from the bureau's
 * action stream into the KV store as an append-only audit log under the
 * `audit:v1:` prefix. The trail survives process restarts and outlives the
 * in-memory operative/store ring buffer (`maxActions`).
 *
 * Key schema: `audit:v1:<timestamp-padded>:<sequence>` so natural sort order
 * is chronological. Values are JSON-serialized {@link AuditRecord}. Every trail
 * over one store claims `sequence` values from `audit-sequence:v1:high-water`.
 *
 * Layer A (live) is the operative/store; Layer B is this trail. Together they
 * form the glass-box audit surface for the gateway.
 */
import { createDefaultRuntimeServices, type RuntimeServices } from '@lostgradient/lifecycle';
import type {
  Action,
  AgentScheduledEvent,
  ScheduleCancelledEvent,
  SchedulePausedEvent,
  ScheduleResumedEvent,
  SessionDeletedEvent,
} from '@lostgradient/operative';
import type { ConditionalTextValueStore } from '@lostgradient/storage';

import type { AgentDefinitions } from './agent-catalog';
import { notPurgedCondition, runTombstoneKey } from './chat-content-tombstone';
import { eventActorOf } from './event-actor';
import type { EventTimestampResolver } from './event-timestamp';
import type { ScheduleMissedEvent } from './events';
import { SCHEDULER_ACTOR } from './owner-of-record';
import {
  resolveDiagnosticSink,
  serializeActionDetail,
  serializeUnknownError,
} from './serialization';
import type { Bureau } from './bureau-types/facade';
import type { DiagnosticSink } from './bureau-types/options';

// ── Public surface ──────────────────────────────────────────────────

/**
 * Event types that are sunk into the durable audit trail.
 *
 * AB-228 closed the parity gaps AB-87's durability matrix named against the
 * original eight-entry list (`tool.started`/`settled`/`error`,
 * `run.completed`/`error`/`aborted`/`tripwire`, `step.completed`). Two of
 * the new entries below reach this trail through the SAME `'action'`-stream
 * listener the original eight do; three reach it through dedicated
 * bureau-level listeners this file also had to add, because their source
 * events never traverse `'action'` at all:
 *
 * - `session.deleted` — NOT already reachable when this issue started,
 *   despite `SESSION_DURABLE_ACTION_TYPES` in `durable-event-history.ts`
 *   listing it: that array only describes what a producer would forward IF
 *   something dispatched it, and a repo-wide production search (Codex
 *   review, PR #566) found no such dispatch anywhere — `deleteSession`
 *   deleted the session without ever emitting a `session.deleted` fact of
 *   any kind. Fixed as part of closing this gap, not merely worked around:
 *   `deleteSession` (`create-bureau.ts`) now dispatches `SessionDeletedEvent`
 *   directly on the bureau-level emitter once a live session is actually
 *   deleted (no run necessarily exists to anchor an `'action'`-stream
 *   record to, so `store.recordAction` — which silently no-ops for any
 *   runId not currently live — was not an option); this file's dedicated
 *   `sessionDeletedListener` below turns that into a durable record the
 *   same way the schedule-definition listeners do. This closes the gap for
 *   THIS trail only — `durable-event-history.ts`'s own `'action'`-stream
 *   producer still has no listener for a directly-dispatched
 *   `SessionDeletedEvent`, so AB-313's deleted-aggregate detection for
 *   sessions remains synthetic-only in its own tests; that is a separate
 *   file and a separate durable layer, out of this issue's
 *   `AUDIT_EVENT_TYPES` boundary, and is flagged as a follow-up.
 * - `budget.exceeded` — `BudgetExceededEvent`
 *   (`packages/operative/src/events.ts`) is a real `OperativeEventMap`
 *   member and, if ever dispatched, would reach `'action'` the same way.
 *   Verified (`grep -rn "new BudgetExceededEvent" packages`, non-test files
 *   only): NOTHING dispatches THAT SPECIFIC CLASS in production, and that
 *   part is a SETTLED non-gap — AB-231 (merged, `bbfe5178`) considered this
 *   exact question and chose a different path: it reclassifies a
 *   toolbox-level budget rejection to `BudgetExceededError` inside
 *   `run-step.ts`, upstream of `run.completed`'s `finishReason`
 *   classification, specifically so the run terminates with
 *   `finishReason: 'budget-exceeded'` — never by dispatching
 *   `BudgetExceededEvent`. That terminal `run.completed` record is already
 *   durably audited (it was one of the original eight entries). This entry
 *   is listed for allowlist completeness against AB-87's matrix and costs
 *   nothing (there is nothing to filter in), but `BudgetExceededEvent`
 *   itself is orphaned production code post-AB-231 — flagged as a
 *   follow-up (dispatch it for real, since it's still exported public
 *   surface of `@lostgradient/operative`, `packages/operative/src/index.ts`
 *   — removing it would be a breaking change, not a same-PR cleanup)
 *   rather than fixed here, which is out of this child's
 *   `packages/bureau`-only boundary. That verification, though, only
 *   covered the bare operative event class — it MISSED a completely
 *   different, real production path (Codex review finding, PR #566):
 *   armorer's toolbox itself emits its OWN `'budget-exceeded'` event
 *   (`ToolboxBudgetExceededEvent`, `create-toolbox.ts`'s `checkBudget`
 *   rejection) whenever a toolbox call exceeds its configured
 *   calls/time/cost budget — forwarded with the `toolbox.` prefix the same
 *   way `loop-warning`/`loop-blocked` are (see the very next bullet), so
 *   the real wire string is `toolbox.budget-exceeded`, never `budget.exceeded`.
 *   That IS a real, currently-reachable production emission this trail was
 *   missing — see `toolbox.budget-exceeded` below, added alongside the
 *   loop-detection pair for exactly this reason.
 * - `toolbox.loop-warning` / `toolbox.loop-blocked` / `toolbox.budget-exceeded`
 *   — AB-87's prose names the first two `loop-warning`/`loop-blocked`; the
 *   bare type strings `ToolboxLoopWarningEvent`/`ToolboxLoopBlockedEvent`/
 *   `ToolboxBudgetExceededEvent` (`packages/armorer/src/events.ts`) carry
 *   at the armorer layer. But EVERY toolbox event is re-dispatched onto the
 *   run's own emitter with a `toolbox.` prefix (`forwardEvents`,
 *   `packages/operative/src/toolbox-event-forwarding.ts`) before the
 *   operative store turns it into an `Action` — so the strings that
 *   actually reach this trail's `'action'` listener are
 *   `toolbox.loop-warning`/`toolbox.loop-blocked`/`toolbox.budget-exceeded`.
 *   The bare, un-prefixed names would never match a real `action.type` and
 *   were deliberately NOT used here.
 * - `schedule.created` / `schedule.paused` / `schedule.resumed` /
 *   `schedule.cancelled` — the four schedule-DEFINITION lifecycle events
 *   AB-223/`ab90-03` actually built (verified:
 *   `grep -rn "'schedule.deleted'\|ScheduleDeletedEvent" packages` — zero
 *   matches; a `schedule.deleted` event, which AB-87's own summary sentence
 *   never names either ("schedule pause/resume/cancel", three, not four),
 *   does not exist anywhere in the codebase and was NOT invented for this
 *   allowlist). All four are dispatched directly on the bureau-level
 *   emitter (`create-bureau.ts`'s `createSchedule`/`pauseSchedule`/
 *   `resumeSchedule`/`cancelSchedule`) and never traverse `'action'` at
 *   all — see this file's own schedule listeners below, added specifically
 *   to reach them. `schedule.created` is durable via a SECOND mechanism
 *   too (AB-91/AB-320's `FleetEventFeed`-backed `durable-event-history.ts`
 *   already records it under the same `{ kind: 'schedule', id }` owner
 *   shape this file's synthetic `schedule:<id>` runId mirrors) — that does
 *   not make it redundant here: this trail and that one are independent
 *   durable layers with independent retention/query surfaces, and a
 *   schedule's own postmortem page in THIS trail would otherwise carry
 *   pause/resume/cancel with no creation marker.
 *
 * `review.*` (AB-87's "review decisions taken through the live path") is
 * NOT represented here at all, on purpose: every one of the seven
 * `ReviewStatus` outcomes (`approved`/`denied`/`rejected`/`expired`/
 * `revoked`/`canceled`/`superseded`) already reaches this trail's durable
 * write today, via `create-bureau.ts`'s `recordReviewDecision`/
 * `recordReviewStatusTransition` calling `AuditTrail.record()` directly
 * (the SAME out-of-band path `reviews.resolve`'s approve/deny always used) —
 * this bypasses `AUDIT_EVENT_TYPES` entirely, by design (see
 * {@link AuditTrail.record}'s own doc comment). Those durable writes use
 * `review.<kind>.<status>` (kind-namespaced) type strings, never the bare
 * `review.<status>` AB-87's prose uses for the LIVE event family
 * (`ReviewApprovedEvent` et al., AB-224) — so no bare `review.*` string
 * belongs in this array; it would never match a record this trail ever
 * writes. Confirmed durably queryable today for all seven statuses in
 * `create-bureau.test.ts`.
 */
export const AUDIT_EVENT_TYPES = [
  // Tool lifecycle
  'tool.started',
  'tool.settled',
  'tool.error',
  // Run lifecycle transitions
  'run.completed',
  'run.error',
  'run.aborted',
  'run.tripwire',
  // COR-1912 — a validate-mode guardrail that blocked or redacted and let the run go on: the
  // counterpart of `run.tripwire`, which only a halting guardrail writes.
  'run.guardrail',
  // COR-2097 — a hook of a run's plan that threw, with its registration, hook point, who registered
  // it and the error as the run recorded it, so a settled run's failed hooks can be read. The
  // published `hook-plan.failed` event carries none of the error's text; this record does, for an
  // authorized read.
  'hook-plan.failed',
  // COR-625 — the terminal-run checkpoint-retention step's own
  // acknowledgement, written out-of-band by `create-bureau.ts`'s
  // `runTerminalCheckpointCleanup` once per durable run. Distinct from the
  // `run.*` transitions above: those say how the run ENDED, this says
  // whether the cleanup that followed it actually finished.
  'run.cleanup-settled',
  // Step lifecycle
  'step.completed',
  // AB-228 — session lifecycle beyond creation (dispatched via a dedicated
  // listener below, never through 'action').
  'session.deleted',
  // AB-228 — budget accounting (no production emitter; see doc comment).
  'budget.exceeded',
  // COR-1914 — a run crossing one of its agent file's `limits.cost.warn` fractions: dispatched
  // by the run itself, once per fraction (a crash between sending one and saving the step can repeat it). The run ending on the budget itself is a `run.error`
  // and a `run.completed` with the finish reason `budget-exceeded`.
  'budget.threshold',
  // AB-228 — toolbox-level safety events, under their forwarded wire strings.
  'toolbox.loop-warning',
  'toolbox.loop-blocked',
  // AB-228 (Codex P2 review finding, PR #566) — the toolbox's OWN real
  // budget-exceeded emission, distinct from the orphaned bare
  // `budget.exceeded` above; see this array's own doc comment.
  'toolbox.budget-exceeded',
  // AB-228 — schedule-definition lifecycle (dispatched via dedicated
  // listeners below, never through 'action').
  'schedule.created',
  'schedule.paused',
  'schedule.resumed',
  'schedule.cancelled',
  // COR-2545 — a schedule's cadence, target, description, overlap or time zone changed. Written by
  // the update itself (`bureau-seams/schedule-operations.ts`) after its commit, never from an event.
  'schedule.updated',
  // COR-2009 — a schedule's occurrences the Bureau found missed (it was down, or a daylight-saving
  // gap swallowed them), dispatched on the bureau-level emitter as `schedule.missed` and recorded by
  // a dedicated listener below under `schedule:<id>`, with `system:scheduler` as the actor. The
  // audit log reads it as "Noticed 4 missed runs · Daily summary".
  'schedule.missed',
  // COR-718 — one entry per schedule fire, written out-of-band by
  // `create-bureau.ts` when the fire starts, under the fire's run id. The owner
  // of that run is the schedule's owner; the entry's `principal` is the actor,
  // `system:scheduler`.
  'schedule.fired',
  // COR-718 — one entry per run reattached after a restart, on each start,
  // under the run's id. The run keeps its owner; the `principal` is the actor,
  // `system:recovery`.
  'run.recovered',
] as const;

export type AuditEventType = (typeof AUDIT_EVENT_TYPES)[number];

/**
 * AB-388: retention policy for {@link AuditTrail.prune}. `'forever'` (the
 * default everywhere this type is consumed) means no record is ever pruned
 * — today's unbounded behavior, unchanged until an operator opts in.
 * `{ olderThan }` prunes any record whose `timestampMs` is more than
 * `olderThan` milliseconds before the pruning pass's own clock reading —
 * see `create-bureau.ts`'s `pruneAuditTrail` for how that cutoff is further
 * clamped to never remove a record the Weft fleet feed's own retention
 * floor still protects.
 */
export type AuditRetentionOption = 'forever' | { olderThan: number };

/**
 * COR-625: per-bureau checkpoint-retention policy applied by the
 * terminal-run cleanup step. `'keep-all'` (the default) retains every
 * checkpoint — today's behavior, unchanged until an operator opts in — and
 * makes the step a no-op that still records `not-required`.
 *
 * `{ keepLast }` retains the newest `keepLast` checkpoint history entries of
 * a terminal durable run through weft's public
 * `Engine.pruneCheckpoints` (COR-11) and discards the rest.
 *
 * `timeoutMilliseconds` bounds one step. Weft exposes no engine-wide
 * operation timeout to inherit, so a caller who needs `unresolved`/
 * `'timed-out'` to be reachable sets it explicitly; omitted, the step is
 * unbounded and a caller bounds its own wait through `closed({ signal })`.
 * The bound ABORTS the prune rather than merely abandoning the wait, so a
 * timed-out step never leaves unowned deletes running.
 */
export type CheckpointRetentionOption =
  'keep-all' | { keepLast: number; timeoutMilliseconds?: number };

/** The outcome of one {@link AuditTrail.prune} pass. */
export interface AuditPruneResult {
  /** How many records this pass deleted. Zero when nothing qualified. */
  prunedCount: number;
  /** The effective cutoff this pass pruned against (epoch milliseconds). */
  cutoffMs: number;
}

/** A single entry in the durable audit log. */
export interface AuditRecord {
  /** ISO-8601 timestamp. */
  timestamp: string;
  /** Epoch milliseconds (for range queries). */
  timestampMs: number;
  /**
   * AB-370: one monotonic sequence counter shared by every write path this
   * trail has — the action-stream listener below AND every out-of-band write
   * (`record()`, the schedule-definition listeners, `sessionDeletedListener`)
   * all draw the next value from the SAME per-bureau counter (see
   * `reserveSequence` in {@link createAuditTrail}), seeded above the highest
   * sequence already persisted at boot (`computeInitialAuditSequence`, called
   * by `create-bureau.ts` before this factory runs). COR-1390: the values are
   * claimed from a durable high-water mark the store keeps, so two live
   * bureaus over one store never issue the same one. Before this change,
   * action-stream records carried the operative store's own per-process
   * `action.sequence` while out-of-band records carried a deliberately huge,
   * disjoint `manualSequence` — two numbering domains that could never be
   * compared for true relative order, so a `session.deleted` record and a
   * released run's own terminal action landing in the same millisecond had
   * no way to record which one genuinely happened first (see AB-228's
   * `create-bureau.ts` comment this fix replaces). Because every write now
   * reserves its value at the moment it is dispatched (before the
   * fire-and-forget write even starts) and reservations are claimed in that
   * order, the persisted value reflects this bureau's true call order
   * regardless of which write's promise happens to settle first.
   *
   * Optional because a record written before this field existed at all
   * carries none — {@link AuditTrail.query} falls back to timestamp-only
   * ordering for those, exactly as it did before this field was introduced;
   * see the schema-versioning note in `packages/bureau/README.md`.
   */
  sequence?: number;
  /**
   * AB-370: the originating operative-store `Action`'s own per-process
   * `sequence` (`action.sequence`) — present ONLY on records the
   * action-stream listener below writes, never on an out-of-band record
   * (there is no `Action` to draw one from). This is a different number
   * than {@link sequence} above and exists for a different reason: it lets a
   * consumer correlate a durable record back to the live, in-memory
   * `Action` it was sunk from — the gateway's `GET /api/v1/audit` route
   * dedups its merged live+durable view on this field (`packages/gateway/
   * src/routes/audit.ts`), since the live store's own action log still
   * exposes `action.sequence`, not this trail's shared `sequence`.
   *
   * COR-2096: for a `run.guardrail` or `run.tripwire` of a child run, a goal attempt or a workflow
   * step, which are not on the run store, there is no store `Action`: the observer
   * (`recorded-run-events.ts`) numbers that run's observed events from 0, so this is a
   * per-run count that only orders those events within their run, not the store's process-wide
   * counter, and it cannot be matched against a live store action.
   */
  actionSequence?: number;
  /** The originating run id. */
  runId: string;
  /** The event type (one of {@link AuditEventType}). */
  type: string;
  /** Serializable detail snapshot from the operative store's action. */
  detail: unknown;
  /**
   * The authenticated principal attributed with this record (e.g.
   * `api-key:<id>` or `static-token`). Only present on records written via
   * {@link AuditTrail.record} — out-of-band human decisions (AB-20 review
   * queue approve/deny). Bureau-action-stream records (`tool.*`, `run.*`,
   * `step.completed`, `budget.exceeded`,
   * `toolbox.loop-warning`/`loop-blocked`/`budget-exceeded`) have no principal; they are
   * attributed to the run. The AB-228 `schedule.*` listeners below also write
   * through the out-of-band path and carry a principal only when a caller asked for the change
   * (COR-2545: `schedule.created`, `schedule.updated`, `schedule.paused` and `schedule.resumed`
   * from `bureau.schedules.*`, with the host panel's URI as `detail.panelUri` when the call came
   * through one); a change nobody asked for, such as the pause after a timer failure, has none. A
   * `session.deleted` entry carries the principal that asked for the deletion
   * (COR-2018) and none for a session the store expired.
   *
   * The `principal` is the actor (COR-718), never the owner. The owner of the
   * resource an entry concerns is derived from the entry: its `runId` names a
   * run or a schedule, whose owner `Bureau.ownerOf({ kind: 'audit', runId })`
   * reads, and a `session.deleted` entry carries the deleted session's owner as
   * `detail.owner`, captured at deletion because the session is gone by then
   * (`Bureau.ownerOf({ kind: 'audit', runId, detail })`). A service principal
   * (`system:scheduler`, `system:recovery`, `system:expiry`) appears only here.
   */
  principal?: string;
}

/**
 * Query options for {@link AuditTrail.query}.
 *
 * All filters are AND-ed together. Omitting a filter means "no restriction".
 */
export interface AuditQueryOptions {
  /** Only records at or after this epoch-millisecond timestamp. */
  since?: number;
  /** Only records whose `runId` matches this run. */
  runId?: string;
  /** Only records whose `type` equals this string. */
  type?: string;
  /** Only records this predicate accepts; it runs before `limit` counts a record. */
  filter?: (record: AuditRecord) => boolean;
  /** Maximum number of records to return. Defaults to 500. */
  limit?: number;
  /**
   * Which `limit` matches to return when more match: the oldest (the default) or the newest.
   * Records are returned oldest first either way.
   */
  select?: 'oldest' | 'newest';
  /**
   * Only records after this position in the query's own order (COR-1482): later by `timestampMs`,
   * or at the same millisecond with a greater `sequence` (a record with no `sequence` counts as
   * `-1`). Pass the position of the last record a page returned to read the next page, however
   * many records an outside filter dropped between them.
   */
  after?: { readonly timestampMs: number; readonly sequence: number };
  /**
   * Only records before this position: earlier by `timestampMs`, or at the same millisecond with a
   * lesser `sequence` (a record with no `sequence` counts as `-1`). It pages a `select: 'newest'`
   * query the way `after` pages an oldest-first one: pass the position of the oldest record the
   * previous page returned.
   */
  before?: { readonly timestampMs: number; readonly sequence: number };
}

/**
 * The audit trail object returned by {@link createAuditTrail}. Call
 * `dispose()` to unsubscribe from the bureau's action stream.
 */
export interface AuditTrail {
  /**
   * Query the durable trail. Returns records in chronological order (oldest
   * first) matching all supplied filters. Falls back to an empty array when
   * no KV store is available (non-persistent bureau).
   */
  query(options?: AuditQueryOptions): Promise<AuditRecord[]>;
  /**
   * Write an out-of-band record directly into the durable trail, bypassing the
   * bureau action-stream listener. Used by `reviews.resolve` (AB-20 review
   * queue) to attribute a human's approve/deny decision to `entry.principal` —
   * a decision made outside any run's step loop, so it never appears on the
   * bureau's `action` event stream. A no-op when no KV store is configured
   * (ephemeral bureau); the review is still resolved, just not durably
   * recorded — Layer A (live) has no equivalent for out-of-band records.
   */
  record(entry: {
    runId: string;
    type: string;
    detail: unknown;
    principal?: string;
    /**
     * AB-391: the true commit time of the fact this record describes, for a
     * caller replaying a previously-appended `session.attachment` outbox
     * entry (`create-bureau.ts`'s `drainOutbox`) long after that entry was
     * committed — a delayed drain, or a replay after a process restart.
     * Defaults to `runtime.clock.now()`, matching every direct (non-replay)
     * caller.
     */
    timestampMs?: number | undefined;
    /**
     * AB-391 (Codex review finding, PR #601, "Make attachment replay
     * deduplication atomic"): when provided, this write is dedupe-guarded
     * by an atomic storage-level compare-and-swap on a marker key derived
     * from `dedupeKey` — mirroring {@link DurableEventRecordOptions.dedupeKey}
     * (`durable-event-history.ts`) — rather than this trail's own
     * `sequence`, which always mints a fresh value and so can never by
     * itself prevent two callers racing to record the identical fact (this
     * is exactly the case `create-bureau.ts`'s outbox attachment replay
     * needs: two Bureau processes both reclaiming the same outbox entry
     * after a lease renewal race must never BOTH durably record it). A
     * caller supplying `dedupeKey` gets the ATOMICITY, and also opts into
     * this call's returned promise REJECTING on a genuine storage failure
     * (unlike the default best-effort `record()` path, which never
     * rejects) — the caller is expected to leave its own outer unit of
     * work (an outbox entry) unacknowledged and retry on that rejection,
     * exactly the "leave it pending" contract the read-before/verify-after
     * pattern this replaces used to provide, just without the race. This
     * REJECTS on an already-aborted shutdown signal too, rather than
     * silently resolving the way every other out-of-band write does post-
     * shutdown — a silent no-op here would be indistinguishable from
     * "already recorded" to a caller like `drainOutboxAttachmentEntry`,
     * which would then acknowledge an entry whose fact was never actually
     * written, reintroducing the exact durable-record loss this issue
     * exists to close (just at shutdown instead of a crash).
     */
    dedupeKey?: string | undefined;
    /**
     * COR-1926: when `true`, this call's returned promise REJECTS when the record cannot be
     * written (a storage failure, an invalid `timestampMs`, or an already-aborted shutdown
     * signal) instead of resolving after a diagnostic, which is what the default does. It adds
     * no deduplication: every strict call that succeeds appends one record. For a caller that
     * answers a person for the write, such as the host's skill trust route, which must not report
     * a change as recorded when it was not. Callers that omit it keep the best-effort,
     * never-rejecting path. A trail with no KV store still resolves without writing.
     */
    strict?: boolean | undefined;
  }): Promise<void>;
  /**
   * Records a deduplicated fact and says whether this caller committed it.
   * A peer that lost the storage fence must not publish a second live event.
   */
  recordOnce?(entry: {
    runId: string;
    type: string;
    detail: unknown;
    principal?: string;
    dedupeKey: string;
  }): Promise<boolean>;
  /**
   * AB-388: delete every durable record whose `timestampMs` is strictly
   * before `cutoffMs`, EXCEPT one whose `runId` satisfies
   * `pruneOptions.protectRunId` (if supplied) — see that option's own doc
   * comment. The caller (`create-bureau.ts`'s `pruneAuditTrail`) computes
   * `cutoffMs` already clamped to the fleet feed's own global retention
   * floor timestamp, but a single scalar cutoff cannot express "protect
   * THIS owner's entire history" when that owner's only currently-retained
   * durable event is a single, later terminal transition — `protectRunId`
   * closes that gap. A no-op, returning `undefined`, when no KV store is
   * configured (ephemeral bureau, nothing to prune).
   *
   * When at least one record is pruned, persists the highest pruned
   * `sequence` (so {@link computeInitialAuditSequence} seeds correctly
   * after a restart even if every remaining record was itself pruned) and
   * writes one out-of-band `audit.pruned` record naming the count and
   * cutoff — skipped when nothing qualified, so a pass with nothing to do
   * does not itself grow the trail it is pruning.
   */
  prune(
    cutoffMs: number,
    pruneOptions?: {
      /**
       * AB-388 (Codex review, PR #597, "Protect earlier audit records for
       * retained owners"): a record whose `runId` this returns `true` for
       * is never pruned, no matter how old `timestampMs` is —
       * `create-bureau.ts`'s `pruneAuditTrail` passes a predicate backed by
       * `eventHistoryInstance.retainedRunOwnerIdsForAuditRetention()`'s
       * scan, so a run whose durable history retains only its own
       * terminal `run.*` event keeps its EARLIER `tool.*`/`step.completed`
       * audit records too, honoring the README's "a retained run history
       * keeps that run's audit records" promise instead of only
       * protecting records at or after the fleet feed's global floor
       * timestamp.
       *
       * AB-393: ASYNC, and called AGAIN, per candidate, immediately
       * before that candidate's own delete — not only once during
       * listing. `create-bureau.ts`'s `pruneAuditTrail` builds this
       * predicate around `eventHistoryInstance.refreshRetainedRunOwnerIds`,
       * the same cursor-resumed revalidation `pruneStaleRunOwnership`
       * already uses for the identical class of race, so a durable event
       * that starts after this predicate's first call for a candidate but
       * lands before that candidate's delete is still observed.
       *
       * `phase` names WHICH call this is — `'listing'` (candidate
       * collection, best-effort, may see a stale answer) or `'delete'`
       * (immediately before this candidate's `kv.delete()`, MUST see the
       * current answer). `create-bureau.ts`'s own predicate uses this to
       * bound cost (Codex review, PR #600, "Avoid replaying the feed for
       * every unprotected audit record"): a `'listing'` call only
       * consults whatever retained-owner set the pass has already
       * resolved (from its one up-front snapshot, or from a `'delete'`
       * call for an EARLIER candidate that already advanced it) — it
       * never itself triggers a fresh `refreshRetainedRunOwnerIds()` call.
       * `refreshRetainedRunOwnerIds()`'s own cost is a real, if bounded
       * (never a full replay), storage round trip even when nothing new
       * has landed — calling it once per `'listing'` check across a large
       * backlog of never-retained candidates would multiply that cost by
       * roughly the size of the trail for no correctness benefit, since
       * only the check immediately before a candidate's OWN delete needs
       * the current answer. Only a `'delete'` call refreshes, bounding
       * the extra cost to one call per SURVIVING candidate (the ones this
       * pass actually reaches the delete loop for), not per candidate
       * examined during listing.
       */
      protectRunId?:
        ((runId: string, phase: 'listing' | 'delete') => boolean | Promise<boolean>) | undefined;
    },
  ): Promise<AuditPruneResult | undefined>;
  /**
   * COR-1934 — redacts every entry of the given runs, in place, for a chat that was deleted: the
   * answer text of its steps and runs, the parameters and results of its tool calls, the text of
   * its failures, and what its reviews asked and were decided with. An entry keeps its key, `type`,
   * `runId`, `timestamp`, `timestampMs`, `sequence`, `actionSequence` and `principal`; its
   * `detail` becomes `{ redacted: true }` plus the structural fields
   * {@link AUDIT_REDACTION_KEPT_DETAIL_FIELDS} names that hold no authored text (see
   * {@link redactAuditDetail}). An entry of a type in {@link AUDIT_CONTENT_FREE_EVENT_TYPES} is left
   * whole, and so is an entry already redacted, so the call is idempotent and a retry finishes what
   * a failure stopped. The writes of the given runs that are still in flight are awaited first.
   * Resolves how many entries it rewrote. A no-op when no KV store is configured.
   */
  redact(runIds: ReadonlySet<string>): Promise<number>;
  /**
   * Stop listening to bureau events, release the subscription, and await
   * every write already in flight (from the action-stream listener and from
   * {@link record}) before resolving (AB-207). Never rejects — an
   * individual write's own failure is diagnosed by its own `.catch`, not
   * surfaced here. Calling `dispose()` more than once is safe; the second
   * call resolves promptly.
   */
  dispose(): Promise<void>;
}

/** Options for {@link createAuditTrail}. */
export interface AuditTrailOptions {
  /**
   * Owner-issued signal (AB-207/AB-206's same "no `AbortSignal` anywhere"
   * gap, closed for audit writes here). `kv.set` has no cancellation hook,
   * so aborting this signal cannot cancel a write already in flight; once
   * aborted, the listener and {@link AuditTrail.record} refuse to START a
   * new write. `dispose()` still fully awaits every write that was already
   * in flight before the abort.
   */
  signal?: AbortSignal;
  /**
   * AB-370: the value the shared `sequence` counter starts from. Pass
   * {@link computeInitialAuditSequence}'s result (computed by scanning `kv`
   * for the highest already-persisted `sequence`, plus one) so a fresh
   * process never re-issues a value a prior process lifetime already used —
   * the boot test this issue requires. Defaults to `0`, matching a brand
   * new, never-before-persisted trail.
   */
  initialSequence?: number;
  /**
   * AB-388: shared `emittedAtMs` resolver (see `event-timestamp.ts`) — when
   * supplied, the `schedule.*`/`session.deleted` out-of-band listeners
   * below stamp their record with this resolver's reading for the event
   * instance, instead of an independent `runtime.clock.now()` call, so the
   * same event's durable-event-history record (via
   * `createDurableEventProducer`, sharing the SAME resolver instance) never
   * diverges from this audit record's `timestampMs`. Falls back to
   * `runtime.clock.now()` when omitted, matching every prior caller.
   */
  eventTimestamp?: EventTimestampResolver;
  /**
   * COR-718: the owner a deleted session had, by session id and incarnation, or
   * `undefined` when Bureau recorded none. The `session.deleted` entry carries it
   * as `detail.owner`: the session's body is gone by the time the entry is
   * written, so the owner must travel with the deletion and is never read from
   * the live session. An entry written without one has no owner.
   */
  sessionDeletionOwner?: (sessionId: string, incarnation: string) => string | undefined;
  /**
   * COR-2018: who asked for a session's deletion, by session id and incarnation, or `undefined`
   * when nobody did (the store expired it) or Bureau recorded none. The `session.deleted` entry
   * carries it as its `principal`, the actor, so the log can say who deleted the chat.
   */
  sessionDeletionActor?: (sessionId: string, incarnation: string) => string | undefined;
  /**
   * COR-2018: what a deleted session was, by session id and incarnation: its title and how many
   * messages it held, or `undefined` when Bureau recorded none. The `session.deleted` entry carries
   * them as `detail.title` and `detail.messageCount`, because the body is gone by the time the
   * entry is written and the log could otherwise name only a session id.
   */
  sessionDeletionSummary?: (
    sessionId: string,
    incarnation: string,
  ) => { readonly title: string | null; readonly messageCount: number } | undefined;
}

/**
 * AB-370 (Copilot review finding, PR #594): `encodeKey` bakes `sequence` into
 * the key itself (`audit:v1:<ts16>:<seq>:<runId>`), so
 * {@link computeInitialAuditSequence} can read it straight off a `kv.list()`
 * result WITHOUT a `kv.get` round trip per key — the difference between one
 * network call and `1 + keys.length` on a network-backed `kv` (R2, etc.),
 * which otherwise makes bureau boot time scale with total audit history
 * size. Returns `undefined` for any key that doesn't match this exact,
 * fixed-width shape (wrong prefix, a non-16-digit timestamp segment, or no
 * numeric segment before the next `:`) — safe fallback for the hypothetical
 * "record written before `sequence` existed" case {@link AuditRecord.sequence}'s
 * own doc comment describes, and for anything unrelated an unexpected caller
 * ever wrote under this prefix.
 *
 * `runId` is deliberately NOT parsed by position (it can itself contain
 * `:`, e.g. the synthetic `schedule:<id>`/`session:<id>` owners this file's
 * own listeners use) — this only needs the two FIXED-width segments before
 * it, so runId's own content never matters here.
 */
/**
 * AB-388: parses BOTH fixed-width segments `encodeKey` guarantees —
 * timestamp and sequence — directly from a key, with no I/O. Used by
 * {@link AuditTrail.prune} so a well-formed key can be judged against
 * `cutoffMs` and, if pruned, contribute to the highest-pruned-sequence
 * floor WITHOUT a `kv.get` round trip per key — the same "one network call
 * instead of `1 + keys.length`" saving {@link parseSequenceFromKey} gives
 * {@link computeInitialAuditSequence} (Codex review, PR #594), applied to
 * the prune path this issue adds.
 *
 * A separate function from {@link parseSequenceFromKey} rather than a
 * shared refactor: that function tolerates a non-numeric timestamp
 * segment (it never reads timestamp, only sequence, so it doesn't need
 * to validate one) — changing its tolerance would risk an existing,
 * already-tested fast-path boundary for a caller that has nothing to do
 * with pruning. This function validates BOTH segments as digits, since a
 * pruning decision genuinely needs a numeric `timestampMs` to compare
 * against `cutoffMs` — a key whose timestamp segment fails that check
 * safely falls back to {@link AuditTrail.prune}'s own slow
 * `kv.get`-then-`JSON.parse` path, exactly like an unparseable key does
 * for {@link computeInitialAuditSequence}.
 *
 * Returns `undefined` for any key that doesn't match this exact shape —
 * wrong prefix, a non-16-digit or non-numeric timestamp segment, or no
 * numeric sequence segment before the next `:` — safe fallback for the
 * same edge cases {@link parseSequenceFromKey}'s own doc comment covers.
 *
 * AB-388 (Codex review, PR #597, "Protect earlier audit records for
 * retained owners"): also returns `runId` — everything after the sequence
 * segment, exactly as `encodeKey` appended it, colons and all (a
 * `schedule:<id>`/`session:<id>` synthetic owner embeds its own `:`) — so
 * {@link AuditTrail.prune}'s caller can protect a specific owner's records
 * without a `kv.get`/`JSON.parse` round trip on this fast path either.
 */
function parsePruneCandidateFromKey(
  key: string,
): { timestampMs: number; sequence: number; runId: string } | undefined {
  if (!key.startsWith(PREFIX)) return undefined;
  const rest = key.slice(PREFIX.length);
  const TIMESTAMP_WIDTH = 16;
  if (rest.length <= TIMESTAMP_WIDTH + 1 || rest[TIMESTAMP_WIDTH] !== ':') return undefined;
  const timestampSegment = rest.slice(0, TIMESTAMP_WIDTH);
  if (!/^\d+$/.test(timestampSegment)) return undefined;
  const timestampMs = Number(timestampSegment);
  if (!Number.isSafeInteger(timestampMs)) return undefined;
  const afterTimestamp = rest.slice(TIMESTAMP_WIDTH + 1);
  const nextColon = afterTimestamp.indexOf(':');
  if (nextColon === -1) return undefined;
  const sequenceSegment = afterTimestamp.slice(0, nextColon);
  if (!/^\d+$/.test(sequenceSegment)) return undefined;
  const sequence = Number(sequenceSegment);
  if (!Number.isSafeInteger(sequence)) return undefined;
  const runId = afterTimestamp.slice(nextColon + 1);
  return { timestampMs, sequence, runId };
}

/**
 * AB-388 (Codex review, PR #597, "Validate decoded records before
 * pruning"): a narrowing guard for the slow-path decode both
 * {@link AuditTrail.prune} and {@link AuditTrail.query} use — `JSON.parse`
 * on a value under this trail's prefix can succeed while producing
 * something that is not an {@link AuditRecord} at all (`null`, a string, an
 * array, or an object missing/mistyping one of the fields either caller
 * reads). Casting that result straight to `AuditRecord` and reading a field
 * off it would THROW for such a value, aborting the entire pass/query at
 * that one key — including every record after it in `kv.list()`'s order —
 * rather than skipping just the one corrupt record. `prune()` only ever
 * reads `timestampMs`/`sequence` off the result; `query()` additionally
 * reads `runId`/`type`, both validated here too so the same guard serves
 * both callers.
 */
function isPrunableAuditRecordShape(
  value: unknown,
): value is { timestampMs: number; sequence?: number; runId: string; type: string } {
  if (typeof value !== 'object' || value === null) return false;
  if (!('timestampMs' in value) || typeof value.timestampMs !== 'number') return false;
  if (!('runId' in value) || typeof value.runId !== 'string') return false;
  if (!('type' in value) || typeof value.type !== 'string') return false;
  if ('sequence' in value && value.sequence !== undefined && typeof value.sequence !== 'number') {
    return false;
  }
  return true;
}

function parseSequenceFromKey(key: string): number | undefined {
  if (!key.startsWith(PREFIX)) return undefined;
  const rest = key.slice(PREFIX.length);
  const TIMESTAMP_WIDTH = 16;
  if (rest.length <= TIMESTAMP_WIDTH + 1 || rest[TIMESTAMP_WIDTH] !== ':') return undefined;
  const afterTimestamp = rest.slice(TIMESTAMP_WIDTH + 1);
  const nextColon = afterTimestamp.indexOf(':');
  if (nextColon === -1) return undefined;
  const sequenceSegment = afterTimestamp.slice(0, nextColon);
  if (!/^\d+$/.test(sequenceSegment)) return undefined;
  const parsed = Number(sequenceSegment);
  return Number.isSafeInteger(parsed) ? parsed : undefined;
}

/**
 * AB-370: scans every record already persisted under this trail's `kv` and
 * returns the value {@link AuditTrailOptions.initialSequence} should start
 * from — one past the highest `sequence` any record already carries, or `0`
 * when there is no `kv` (ephemeral bureau), no record carries a `sequence`
 * yet, or every scan attempt below fails. `create-bureau.ts` calls this and
 * passes the result into {@link createAuditTrail} BEFORE the trail starts
 * admitting new writes, so the shared counter this issue introduces resumes
 * above anything a prior process lifetime already persisted rather than
 * colliding with it.
 *
 * The fast path ({@link parseSequenceFromKey}) reads every key returned by
 * one `kv.list()` call with no further I/O; a key it cannot parse falls back
 * to reading and JSON-parsing that one record (validated the same way —
 * `Number.isSafeInteger`, non-negative — so a corrupted record whose stored
 * `sequence` is fractional, negative, or astronomically large, e.g. `1e308`,
 * cannot poison the floor: incrementing a value that large no longer even
 * changes it, which would make every write in the same millisecond for the
 * same run collide on the exact same key, Codex P2 review finding, PR
 * #594), mirroring {@link AuditTrail.query}'s own tolerance for a malformed
 * stored record — this is a best-effort scan, not a second source of truth
 * for data integrity.
 *
 * A `kv.get`/`kv.list` failure is retried up to three times (immediate
 * retry, no artificial delay — a genuinely transient blip resolves quickly,
 * and this package's determinism rule rules out a real timer here anyway)
 * before falling back to `0` and diagnosing loudly (Codex review, PR #594,
 * two rounds): the first round's `0` fallback was flagged as unsafe (a scan
 * failure against a store that already holds records could silently
 * reissue a value a prior lifetime used); the fix tried next — seeding from
 * a caller-supplied clock reading instead of `0` — was ALSO flagged as
 * unsafe, correctly: a deployment upgraded from this trail's OWN prior
 * `manualSequence` scheme (seeded near `Number.MAX_SAFE_INTEGER`,
 * ~9×10^15) can already hold out-of-band sequences far ABOVE any real
 * epoch-millisecond clock reading (~1.8×10^12 today), so a clock-based
 * floor is not actually guaranteed to exceed persisted history either —
 * it just LOOKS safe. There is no floor this function can compute or guess
 * that is provably correct without a successful scan, so `0` — the
 * pre-existing, understood fallback every other boot-time KV failure in
 * `create-bureau.ts` already degrades to (diagnose and continue, never
 * hard-fail bureau construction over a single subsystem) — is what it
 * falls back to after retries are exhausted, loudly, rather than a value
 * that merely appears safer. `0` can only misorder two records that
 * collide on the SAME millisecond after a clock rewind — the exact
 * scenario `encodeKey`'s own `runId` segment already guards the append-only
 * invariant against — and never changes order for two records that do not
 * share a millisecond, this issue's own rollback trigger.
 */
export async function computeInitialAuditSequence(
  kv: ConditionalTextValueStore | undefined,
  onDiagnostic?: DiagnosticSink,
): Promise<number> {
  if (!kv) return 0;
  const diagnose = resolveDiagnosticSink(onDiagnostic);
  const MAX_ATTEMPTS = 3;
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    try {
      const keys = await kv.list(PREFIX);
      let highest = -1;
      for (const key of keys) {
        const fromKey = parseSequenceFromKey(key);
        if (fromKey !== undefined) {
          if (fromKey > highest) highest = fromKey;
          continue;
        }

        // Fallback for a key this fast path could not parse — read and
        // decode the record the slow way, same as `query()`.
        const raw = await kv.get(key);
        if (!raw) continue;
        try {
          const record = JSON.parse(raw) as AuditRecord;
          if (
            typeof record.sequence === 'number' &&
            Number.isSafeInteger(record.sequence) &&
            record.sequence >= 0 &&
            record.sequence > highest
          ) {
            highest = record.sequence;
          }
        } catch {
          continue;
        }
      }

      // AB-388: a pruning pass can remove EVERY record this scan above
      // would otherwise have seen (the whole trail is older than the
      // configured cutoff), which would leave `highest` at `-1` and make
      // this function return `0` — reissuing sequence values a prior
      // process lifetime already used, exactly the collision
      // `AuditRecord.sequence`'s own doc comment says this function exists
      // to prevent. `AuditTrail.prune` persists the highest sequence it
      // ever deletes under this separate, non-`PREFIX` key precisely so
      // this scan (which only ever sees SURVIVING records) can still
      // recover that watermark. A key under a different top-level prefix
      // than `PREFIX` so `kv.list(PREFIX)` above — and every other
      // `PREFIX`-scoped scan in this file (`query()`) — never encounters
      // it as a bogus "record".
      const prunedFloorRaw = await kv.get(PRUNE_FLOOR_KEY);
      if (prunedFloorRaw) {
        try {
          const prunedFloor: unknown = JSON.parse(prunedFloorRaw);
          if (
            typeof prunedFloor === 'number' &&
            Number.isSafeInteger(prunedFloor) &&
            prunedFloor >= 0 &&
            prunedFloor > highest
          ) {
            highest = prunedFloor;
          }
        } catch {
          // Malformed meta record — ignore it, same tolerance as every
          // other malformed-record fallback in this function.
        }
      }

      return highest + 1;
    } catch (error: unknown) {
      diagnose({
        level: 'error',
        scope: 'audit-trail',
        message: `[audit-trail] Boot sequence floor scan failed (attempt ${attempt}/${MAX_ATTEMPTS}):`,
        cause: error,
      });
    }
  }
  diagnose({
    level: 'error',
    scope: 'audit-trail',
    message: `[audit-trail] Could not compute the boot sequence floor after ${MAX_ATTEMPTS} attempts; starting the shared counter from 0. This can only misorder two records colliding on the exact same millisecond after a clock rewind — the same residual risk \`encodeKey\`'s own \`runId\` segment already guards the append-only invariant against.`,
  });
  return 0;
}

// ── Key encoding ────────────────────────────────────────────────────

const PREFIX = 'audit:v1:';

/**
 * AB-388: where {@link AuditTrail.prune} persists the highest `sequence` it
 * has ever pruned, so {@link computeInitialAuditSequence} can recover that
 * watermark after a restart even when every record at or below it has since
 * been deleted. Deliberately NOT under {@link PREFIX} — every `PREFIX`-scoped
 * scan in this file (`query()`'s `kv.list(PREFIX)`, `computeInitialAuditSequence`'s
 * own fast-path key parse) must never encounter this key and misread it as a
 * malformed `AuditRecord`.
 */
const PRUNE_FLOOR_KEY = 'audit-retention:v1:highest-pruned-sequence';

/**
 * COR-1390: the highest `sequence` any trail over this store has claimed, so
 * two live trails sharing a store never issue the same value (see
 * `reserveSequence` in {@link createAuditTrail}). Outside {@link PREFIX} for
 * the same reason as {@link PRUNE_FLOOR_KEY}. Pruning never lowers it.
 */
const SEQUENCE_HIGH_WATER_KEY = 'audit-sequence:v1:high-water';

/** How many contended compare-and-swaps one sequence claim tolerates. */
const SEQUENCE_CLAIM_ATTEMPTS = 64;

/**
 * The stored high-water mark, or `-1` when absent or unreadable — a corrupt
 * value is ignored the way {@link computeInitialAuditSequence} ignores a
 * corrupt prune floor, leaving the boot-scan floor to keep values fresh.
 */
function parseSequenceHighWater(raw: string | null): number {
  if (raw === null) return -1;
  const parsed: unknown = Number(raw);
  return typeof parsed === 'number' && Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : -1;
}

/**
 * AB-391 (Codex review finding, PR #601, "Make attachment replay
 * deduplication atomic"): the reserved key prefix for
 * {@link AuditTrail.record}'s `dedupeKey` marker — mirrors
 * `durable-event-history.ts`'s own `DEDUPE_MARKER_PREFIX`. Deliberately NOT
 * under {@link PREFIX}, same reason as {@link PRUNE_FLOOR_KEY}: every
 * `PREFIX`-scoped scan in this file must never encounter one of these
 * markers and misread it as a malformed `AuditRecord`.
 */
const DEDUPE_MARKER_PREFIX = 'audit-dedupe:v1:';

/**
 * AB-388 (Codex review, PR #597, "Commit deletion summaries atomically
 * with deletions"): a durable RECORD OF INTENT, written alongside
 * {@link PRUNE_FLOOR_KEY} before this pass deletes anything, and cleared
 * only after the pass's own `audit.pruned` summary has been durably
 * written. If the process terminates after some `kv.delete()` calls have
 * already committed but before the summary lands, this key survives —
 * the deleted records themselves carry no evidence of their own removal
 * once gone, but this intent record does, letting the NEXT pass emit the
 * missing summary on this pass's behalf before doing any new work of its
 * own. Deliberately NOT under {@link PREFIX}, for the same reason
 * {@link PRUNE_FLOOR_KEY} is not.
 */
const PRUNE_INTENT_KEY = 'audit-retention:v1:prune-intent';

/** The shape persisted at {@link PRUNE_INTENT_KEY}. */
interface PruneIntentValue {
  readonly count: number;
  readonly cutoffMs: number;
}

function isPruneIntentValue(value: unknown): value is PruneIntentValue {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as { count?: unknown }).count === 'number' &&
    typeof (value as { cutoffMs?: unknown }).cutoffMs === 'number'
  );
}

/**
 * AB-388 (Codex review, PR #597, "Coordinate pruning across shared-store
 * instances"): `prunePassQueue` only serializes `prune()` calls made
 * WITHIN one `createAuditTrail()` instance — two Bureau PROCESSES sharing
 * the same KV store (the same supported configuration `SessionStore`
 * already handles via `durableOwnership: { ownership: 'workflow-lease' }`)
 * each construct their OWN queue, so their passes can still overlap: both
 * can list and delete the SAME qualifying keys, and both can race the
 * read-modify-write of {@link PRUNE_FLOOR_KEY}, letting a later-committing
 * pass overwrite a higher watermark with a lower one. A CAS-guarded lease
 * key closes this the same way `SessionStore`'s own leases do: whichever
 * instance's {@link ConditionalTextValueStore.conditionalBatch} commits
 * first holds exclusive pruning rights for the duration of its pass; every
 * other instance's own acquisition attempt fails its precondition and that
 * instance skips this tick entirely (mirroring the in-process overlap
 * guard's own "skip rather than double-run" choice) rather than attempting
 * to merge or partially proceed.
 */
const PRUNE_LEASE_KEY = 'audit-retention:v1:prune-lease';

/**
 * AB-388: how long a held {@link PRUNE_LEASE_KEY} is honored before another
 * instance is allowed to steal it. Set well above
 * `AUTOMATIC_RUN_OWNERSHIP_PRUNE_INTERVAL_MS` (`create-bureau.ts`, 5
 * minutes) so a live pass is never preempted mid-flight by a sibling
 * instance's own next tick, while still bounding how long a crash that
 * left the lease held (the crashed process never reached its `finally`
 * release) can block every future pass indefinitely.
 */
const PRUNE_LEASE_TTL_MS = 900_000;

/** The value {@link PRUNE_LEASE_KEY} is written with while a pass holds it. */
interface PruneLeaseValue {
  acquiredAtMs: number;
  token: string;
}

function isPruneLeaseValue(value: unknown): value is PruneLeaseValue {
  if (typeof value !== 'object' || value === null) return false;
  if (!('acquiredAtMs' in value) || typeof value.acquiredAtMs !== 'number') return false;
  if (!('token' in value) || typeof value.token !== 'string') return false;
  return true;
}

/**
 * Encode a key so chronological sort is lexicographic. Exported so a reader
 * of an already-queried {@link AuditRecord} (AB-263's Bureau-scoped
 * audit-write fault selector, `packages/bureau/src/test/fault-plan.ts`) can
 * reconstruct the exact key a record was written under from its own public
 * fields (`timestampMs`, `sequence`, `runId`) — never a second, drifting
 * reimplementation of this encoding.
 */
export function encodeKey(timestampMs: number, sequence: number, runId: string): string {
  // 16-digit zero-padded timestamp covers dates through year 9999.
  // Append the sequence number (within-millisecond tiebreak) and the runId
  // (cross-process-lifetime tiebreak) so the full key is globally unique.
  //
  // Why runId is required: `sequence` is a per-store-lifetime counter that resets
  // to 0 on every process restart. A clock rewind (NTP step-back, VM snapshot
  // restore, manual clock set) after restart means a new event can share both
  // `timestamp` and `sequence` with a previously-persisted record, silently
  // overwriting it and violating the append-only invariant. Including `runId` —
  // which is derived from sessionId + run-sequence and thus unique across
  // restarts — makes collision impossible: two keys can match only if they share
  // the same runId, which only occurs for the *same* run, whose new events land
  // at strictly later timestamps due to Weft's replay ordering.
  const ts = timestampMs.toString().padStart(16, '0');
  const seq = sequence.toString().padStart(12, '0');
  return `${PREFIX}${ts}:${seq}:${runId}`;
}

/** The timestamp a record's key leads with: `audit:v1:<timestamp, 16 digits>:…`. */
function keyTimestampMilliseconds(key: string): number {
  return Number(key.slice(PREFIX.length, PREFIX.length + 16));
}

/** Whether `record` sorts after `position` in the order `query` returns records in. */
function isAfterPosition(
  record: Pick<AuditRecord, 'timestampMs' | 'sequence'>,
  position: { readonly timestampMs: number; readonly sequence: number },
): boolean {
  if (record.timestampMs !== position.timestampMs) return record.timestampMs > position.timestampMs;
  return (record.sequence ?? -1) > position.sequence;
}

/** Whether `record` sits exactly at `position` in the order `query` returns records in. */
function sameSortPosition(
  record: Pick<AuditRecord, 'timestampMs' | 'sequence'>,
  position: { readonly timestampMs: number; readonly sequence: number },
): boolean {
  return (
    record.timestampMs === position.timestampMs && (record.sequence ?? -1) === position.sequence
  );
}

/** The `runId` prefix of a schedule's synthetic audit owner, `schedule:<id>`. */
export const AUDIT_SCHEDULE_OWNER_PREFIX = 'schedule:';

/** The `runId` prefix of a session's synthetic audit owner, `session:<id>`. */
export const AUDIT_SESSION_OWNER_PREFIX = 'session:';

/** The `runId` prefix of an agent definition's synthetic audit owner, `agent:<id>` (COR-1526). */
export const AUDIT_AGENT_OWNER_PREFIX = 'agent:';

/** The `runId` prefix of a workflow file's synthetic audit owner, `workflow:<id>` (COR-1529). */
export const AUDIT_WORKFLOW_OWNER_PREFIX = 'workflow:';

/** The `runId` prefix of a worker deployment's synthetic audit owner, `worker-deployment:<name>` (COR-1813). */
export const AUDIT_WORKER_DEPLOYMENT_OWNER_PREFIX = 'worker-deployment:';

/** The `runId` prefix of a hook's synthetic audit owner, `hook:<id>` (COR-1939). */
export const AUDIT_HOOK_OWNER_PREFIX = 'hook:';

/** The `runId` prefix of a skill source's synthetic audit owner, `skill-source:<id>` (COR-1818). */
export const AUDIT_SKILL_SOURCE_OWNER_PREFIX = 'skill-source:';

/** The `runId` prefix of a saved tool source's synthetic audit owner, `tool-source:<id>` (COR-1930). */
export const AUDIT_TOOL_SOURCE_OWNER_PREFIX = 'tool-source:';

/**
 * The `runId` of the host's own records, such as `host.started` (COR-2009). The host is not a run
 * and has no owner field: its records belong to the deployment's owner, like an agent file's. It is
 * an exact id rather than a prefix, so `reservedWorkflowIdentifierReason` refuses it by equality.
 */
export const AUDIT_HOST_OWNER_ID = 'host';

/**
 * Every synthetic owner prefix above. A `runId` with one of these prefixes resolves to an owner
 * without a run, so `reservedWorkflowIdentifierReason` refuses each as the start of a run id a
 * caller chooses; `reserved-identifiers.test.ts` fails when an `AUDIT_*_OWNER_PREFIX` is missing.
 */
export const AUDIT_SYNTHETIC_OWNER_PREFIXES: readonly string[] = [
  AUDIT_SCHEDULE_OWNER_PREFIX,
  AUDIT_SESSION_OWNER_PREFIX,
  AUDIT_AGENT_OWNER_PREFIX,
  AUDIT_WORKFLOW_OWNER_PREFIX,
  AUDIT_WORKER_DEPLOYMENT_OWNER_PREFIX,
  AUDIT_SKILL_SOURCE_OWNER_PREFIX,
  AUDIT_HOOK_OWNER_PREFIX,
  AUDIT_TOOL_SOURCE_OWNER_PREFIX,
];

/**
 * The synthetic `runId` a write to an agent definition is filed under, `agent:<id>`: a write to
 * an agent file belongs to no run, and the file's owner is the deployment's. `query({ runId })`
 * with it retrieves one agent's writes, in order.
 */
export function auditTrailAgentOwnerId(agentId: string): string {
  return `${AUDIT_AGENT_OWNER_PREFIX}${agentId}`;
}

/**
 * The synthetic `runId` a write to a workflow file is filed under, `workflow:<id>`: a write to a
 * workflow file belongs to no run, and the file's owner is the deployment's.
 * `query({ runId })` with it retrieves one workflow's writes, in order.
 */
export function auditTrailWorkflowOwnerId(workflowId: string): string {
  return `${AUDIT_WORKFLOW_OWNER_PREFIX}${workflowId}`;
}

/**
 * The synthetic `runId` a rollout move of a worker deployment is filed under,
 * `worker-deployment:<name>`: a ramp, promote, or roll back belongs to no run, and the deployment's
 * owner is the Bureau's. `query({ runId })` with it retrieves one deployment's moves, in order.
 */
export function auditTrailWorkerDeploymentOwnerId(deploymentName: string): string {
  return `${AUDIT_WORKER_DEPLOYMENT_OWNER_PREFIX}${deploymentName}`;
}

/**
 * The synthetic `runId` a change to a hook, or an exhausted delivery of one, is filed under,
 * `hook:<id>` (COR-1939). The entry's `detail.owner` is the hook's owner, read from the entry and
 * never from the hook, which may be gone. `query({ runId })` with it retrieves one hook's entries.
 */
export function auditTrailHookOwnerId(hookId: string): string {
  return `${AUDIT_HOOK_OWNER_PREFIX}${hookId}`;
}

/**
 * The synthetic `runId` a trust change of a skill source is filed under, `skill-source:<id>`: the
 * change belongs to no run. `query({ runId })` with it retrieves one source's changes, in order.
 * The record's type is `skill.source.trusted` or `skill.source.untrusted`, its `principal` is the
 * owner who made the change, and its detail names the source (`sourceId`) and the decision
 * (`trusted`).
 */
export function auditTrailSkillSourceOwnerId(sourceId: string): string {
  return `${AUDIT_SKILL_SOURCE_OWNER_PREFIX}${sourceId}`;
}

/**
 * The synthetic `runId` a change to a saved tool source is filed under, `tool-source:<id>`: the
 * change belongs to no run. `query({ runId })` with it retrieves one source's changes, in order.
 * The record's `principal` is the owner who made the change and its detail names the source
 * (`sourceId`) and the owner; a local-command MCP source's record also holds its `commandLine`,
 * and a removal's holds `affectedAgents` (comma-joined agent identifiers) and `affectedAgentCount`.
 * It never holds a credential or an environment value.
 */
export function auditTrailToolSourceOwnerId(sourceId: string): string {
  return `${AUDIT_TOOL_SOURCE_OWNER_PREFIX}${sourceId}`;
}

/** The `owner` field of a deletion entry's detail, or nothing when no owner was recorded. */
function ownerDetail(owner: string | undefined): { owner?: string } {
  return owner === undefined ? {} : { owner };
}

function principalOf(actor: string | undefined): { principal?: string } {
  return actor === undefined ? {} : { principal: actor };
}

function summaryDetail(
  summary: { readonly title: string | null; readonly messageCount: number } | undefined,
): { title?: string; messageCount?: number } {
  if (summary === undefined) return {};
  return {
    ...(summary.title === null ? {} : { title: summary.title }),
    messageCount: summary.messageCount,
  };
}

/**
 * The synthetic `runId` a session deletion's out-of-band audit record is
 * filed under — there is no run to attribute a session deletion to, so the
 * session id is encoded the same way a schedule's own definition events
 * are (`schedule:<id>`). `query({ runId: auditTrailSessionOwnerId(id) })`
 * retrieves one session's own durable deletion record — exported so
 * `create-bureau.ts`'s outbox drain (AB-389) can verify a `session.deleted`
 * replay's audit write actually persisted before acknowledging the outbox
 * entry, using the SAME encoding this module's own listener writes under,
 * rather than a second, drifting literal.
 */
export function auditTrailSessionOwnerId(sessionId: string): string {
  return `${AUDIT_SESSION_OWNER_PREFIX}${sessionId}`;
}

// ── Redaction (COR-1934) ────────────────────────────────────────────

/**
 * The audit entry types whose `detail` holds no text a user or an agent wrote, so redaction keeps
 * them whole. Every other type of a deleted chat's runs is redacted, so a type a later version
 * adds is redacted by default and has to be listed here to be kept.
 */
export const AUDIT_CONTENT_FREE_EVENT_TYPES: ReadonlySet<string> = new Set([
  'run.cleanup-settled',
  // COR-2009: who started the run, its agent and its session; ids only.
  'run.started',
]);

/**
 * The top-level `detail` fields a redacted entry keeps when they hold a string, number or boolean:
 * counters, flags, ids and names that hold no authored text. Every other field is dropped, whatever
 * it holds: `content`, `parts`, `toolCalls`, `results`, `steps`, `result`, `params`, `reason`,
 * `planReason`, `effectiveContext`, and any field a later version adds. A list of what to keep, and
 * not of what to drop, so a new text-bearing field is redacted by default.
 */
export const AUDIT_REDACTION_KEPT_DETAIL_FIELDS: readonly string[] = [
  'isTrusted',
  'step',
  'final',
  'finishReason',
  'messageId',
  'agentName',
  'runId',
  'toolName',
  'toolCallId',
  // COR-2009: the review an approved call ran under, an id.
  'reviewId',
  'status',
  'startedAt',
  'decision',
  'owner',
  'inputForm',
  // COR-2420: the supervisor routing step a `decision.made` record was asked for, an id.
  'routingId',
  // COR-2097: which registration of a run's hook plan threw, on which hook point and who registered it.
  'hookId',
  'hookName',
  'source',
];

/** The fields of a review snapshot (`detail.review`) a redacted entry keeps: ids, kind and status. */
const AUDIT_REDACTION_KEPT_REVIEW_FIELDS: readonly string[] = [
  'id',
  'kind',
  'runId',
  'sessionId',
  'agentName',
  'status',
  'round',
  'requestedAt',
  'signalName',
  'toolName',
];

/** The fields of a failure (`detail.error`) a redacted entry keeps: its class, not its message. */
const AUDIT_REDACTION_KEPT_ERROR_FIELDS: readonly string[] = ['code', 'category', 'retryable'];

function isScalar(value: unknown): value is string | number | boolean {
  return (
    typeof value === 'string' ||
    typeof value === 'boolean' ||
    (typeof value === 'number' && Number.isFinite(value))
  );
}

function isFiniteNumberRecord(value: unknown): value is Record<string, number> {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    Object.values(value).every((entry) => typeof entry === 'number' && Number.isFinite(entry))
  );
}

/** The scalar fields of `source` named in `fields`, in that order. */
function pickScalars(source: object, fields: readonly string[]): Record<string, unknown> {
  const picked: Record<string, unknown> = {};
  for (const field of fields) {
    if (!Object.hasOwn(source, field)) continue;
    const value: unknown = Reflect.get(source, field);
    if (isScalar(value)) picked[field] = value;
  }
  return picked;
}

/**
 * What an entry's `detail` becomes once it is redacted: `{ redacted: true }` and the
 * {@link AUDIT_REDACTION_KEPT_DETAIL_FIELDS} that hold a string, number or boolean, `usage` when it
 * is an object of numbers, the class of a failure (`error.code`, `error.category`,
 * `error.retryable`: never its message, which can quote what was said), and the identity of a
 * review (`review.id`, kind, run, session, agent, status, round, `toolName`: never what it asked,
 * its arguments or the reason it was decided with). Anything else is dropped, so the projection is
 * its own fixed point: redacting a redacted detail changes nothing. An entry of a type in
 * {@link AUDIT_CONTENT_FREE_EVENT_TYPES} is kept whole.
 */
export function redactAuditDetail(type: string, detail: unknown): unknown {
  if (AUDIT_CONTENT_FREE_EVENT_TYPES.has(type)) return detail;
  const redacted: Record<string, unknown> = { redacted: true };
  if (typeof detail !== 'object' || detail === null) return redacted;
  Object.assign(redacted, pickScalars(detail, AUDIT_REDACTION_KEPT_DETAIL_FIELDS));
  const usage: unknown = Reflect.get(detail, 'usage');
  if (isFiniteNumberRecord(usage)) redacted['usage'] = usage;
  const error: unknown = Reflect.get(detail, 'error');
  if (typeof error === 'object' && error !== null) {
    const kept = pickScalars(error, AUDIT_REDACTION_KEPT_ERROR_FIELDS);
    if (Object.keys(kept).length > 0) redacted['error'] = kept;
  }
  const review: unknown = Reflect.get(detail, 'review');
  if (typeof review === 'object' && review !== null) {
    const kept = pickScalars(review, AUDIT_REDACTION_KEPT_REVIEW_FIELDS);
    // A tool approval names its tool inside `approval`; a redacted one carries it flat.
    const approval: unknown = Reflect.get(review, 'approval');
    if (typeof approval === 'object' && approval !== null) {
      Object.assign(kept, pickScalars(approval, ['toolName']));
    }
    redacted['review'] = kept;
  }
  return redacted;
}

// ── Audit trail factory ─────────────────────────────────────────────

/**
 * Creates an audit trail attached to the given bureau.
 *
 * When `kv` is provided (bureau has `storage`), sinks qualifying
 * action events into the KV store. When `kv` is absent, the trail still
 * subscribes (so `dispose()` is always safe) but writes nowhere — the
 * glass-box audit surface is Layer A only.
 *
 * @param bureau - The bureau to observe.
 * @param kv - The KV store to persist audit records into. `undefined` when
 *   the bureau has no persistence configured.
 * @param onDiagnostic - Host sink for operational diagnostics (persistence
 *   failures). Omit to log to the console, matching prior behavior.
 */
export function createAuditTrail<D extends AgentDefinitions = AgentDefinitions>(
  bureau: Bureau<D>,
  kv: ConditionalTextValueStore | undefined,
  onDiagnostic?: DiagnosticSink,
  auditTrailOptions?: AuditTrailOptions,
  // AB-260: the bureau's single composed `RuntimeServices` instance. Defaults
  // to the real-globals runtime so every pre-existing direct caller of this
  // exported factory (including this package's own test suite) is
  // unaffected by construction.
  // COR-89: an omitted-`runtime` caller has no handle on that default
  // instance, so its `deferred` ledger is never the only path to the work
  // tracked on it: every promise passed to `runtime.deferred.track` below is
  // also held in `activeWrites`, which `dispose()` awaits.
  runtime: RuntimeServices = createDefaultRuntimeServices(),
): AuditTrail {
  const diagnose = resolveDiagnosticSink(onDiagnostic);
  const signal = auditTrailOptions?.signal;
  // AB-388: see `event-timestamp.ts` — shared with `createDurableEventProducer`
  // so a `schedule.*`/`session.deleted` event stamped by whichever
  // subsystem's listener runs first is reused by the other, instead of each
  // independently calling `runtime.clock.now()`. Falls back to a
  // per-instance resolver (still `runtime.clock`-backed) when the caller
  // supplies none, so every pre-existing direct caller of this factory is
  // unaffected.
  const eventTimestamp: EventTimestampResolver =
    auditTrailOptions?.eventTimestamp ?? (() => runtime.clock.now());
  // Determine which event types qualify as audit events.
  const auditEventSet = new Set<string>(AUDIT_EVENT_TYPES);

  // Every write kicked off by the listener or by `record()`, so `dispose()`
  // can await terminal state deterministically (AB-207) rather than leaving
  // an in-flight write (a plain `kv.set`, or the key-fenced
  // `conditionalBatch` every writer in this file uses as of AB-391)
  // unobserved.
  const activeWrites = new Set<Promise<void>>();
  // AB-228 (Codex P2 review finding, PR #566, "Avoid blocking every audit
  // query on unrelated writes"): `query()` needs read-your-writes against
  // the SPECIFIC owner (`runId`, or the synthetic `schedule:<id>`/
  // `session:<id>` owner) a caller is asking about, not against every
  // write in flight anywhere in the process. Draining the global
  // `activeWrites` set (the first cut of this fix) made one unrelated
  // stalled write — a slow storage backend, any run's own write — hang
  // every other `query()` call, including the gateway's public
  // `GET /api/v1/audit` endpoint, indefinitely. Tracking writes ALSO by
  // their owning `runId` lets `query({ runId })` await only the writes
  // that could actually affect ITS OWN result, so a hung write for a
  // different owner no longer blocks it. A query with no `runId` filter
  // (a full/paginated scan) does not wait on anything here — narrowing
  // that case to "only wait for writes matching every constituent owner in
  // the store" would need iterating live owners, which is out of scope for
  // this fix; a caller that needs read-your-writes for a specific owner
  // already gets it by filtering on that owner's `runId`.
  const activeWritesByRunId = new Map<string, Set<Promise<void>>>();
  function trackWrite(promise: Promise<void>, ownerRunId?: string): void {
    activeWrites.add(promise);
    void promise.finally(() => activeWrites.delete(promise));
    if (ownerRunId !== undefined) {
      let owned = activeWritesByRunId.get(ownerRunId);
      if (!owned) {
        owned = new Set();
        activeWritesByRunId.set(ownerRunId, owned);
      }
      owned.add(promise);
      void promise.finally(() => {
        const stillOwned = activeWritesByRunId.get(ownerRunId);
        if (!stillOwned) return;
        stillOwned.delete(promise);
        if (stillOwned.size === 0) activeWritesByRunId.delete(ownerRunId);
      });
    }
    // AB-260: layered on top of `activeWrites` (never replacing it) — every
    // audit write also registers with the bureau's composed
    // `RuntimeServices.deferred`, so `deferred.drain()` reports it under the
    // stable `'audit-write'` label alongside every other subsystem's
    // fire-and-forget work.
    runtime.deferred.track(promise, 'audit-write');
  }

  // AB-370: ONE monotonic counter shared by the action-stream listener below
  // AND every out-of-band write (`record()`, the schedule-definition
  // listeners, `sessionDeletedListener`) — see `AuditRecord.sequence`'s own
  // doc comment for why this replaced two disjoint numbering domains.
  // Seeded from `auditTrailOptions.initialSequence`
  // (`computeInitialAuditSequence`, called by `create-bureau.ts` before this
  // factory runs) so a fresh process resumes above anything a prior process
  // lifetime already persisted rather than reissuing a value. Each call
  // reserves the next value — queued synchronously, at the moment a write is
  // DISPATCHED (before its underlying storage call starts), so the assigned
  // value reflects true call order regardless of which write's
  // fire-and-forget promise happens to settle first. Also
  // called again, mid-flight, by `attemptKeyFencedWrite`'s own retry on a
  // key collision — each retry mints a genuinely fresh sequence/key rather
  // than reusing the one that just collided.
  //
  // COR-1390: the counter is the store's, not this instance's. Two live
  // bureaus over one store (the `workflow-lease` deployment) both seed from
  // the same boot scan, so a run handed from one to the other mid-flight used
  // to receive the same sequence from each. A reservation is queued
  // synchronously at dispatch and the queue claims sequences in order from
  // the durable high-water mark `SEQUENCE_HIGH_WATER_KEY` by compare-and-swap,
  // one block per drain, so values stay in this instance's call order and are
  // never issued twice across instances. `initialSequence` remains the floor
  // for a store whose records predate the high-water mark.
  let sequenceFloor = auditTrailOptions?.initialSequence ?? 0;
  const queuedReservations: Array<PromiseWithResolvers<number>> = [];
  let drainingReservations = false;
  function reserveSequence(store: ConditionalTextValueStore): Promise<number> {
    const reservation = Promise.withResolvers<number>();
    queuedReservations.push(reservation);
    if (!drainingReservations) {
      drainingReservations = true;
      void drainSequenceReservations(store);
    }
    return reservation.promise;
  }

  async function drainSequenceReservations(store: ConditionalTextValueStore): Promise<void> {
    try {
      while (queuedReservations.length > 0) {
        const batch = queuedReservations.splice(0);
        try {
          const first = await claimSequenceBlock(store, batch.length);
          batch.forEach((reservation, offset) => reservation.resolve(first + offset));
        } catch (error: unknown) {
          for (const reservation of batch) reservation.reject(error);
        }
      }
    } finally {
      drainingReservations = false;
    }
  }

  async function claimSequenceBlock(
    store: ConditionalTextValueStore,
    count: number,
  ): Promise<number> {
    // Every failed compare-and-swap means another instance claimed a block,
    // so the bound only stops a pathological storm, never a healthy race.
    for (let attempt = 0; attempt < SEQUENCE_CLAIM_ATTEMPTS; attempt++) {
      const observed = await store.get(SEQUENCE_HIGH_WATER_KEY);
      const first = Math.max(parseSequenceHighWater(observed) + 1, sequenceFloor);
      const last = first + count - 1;
      const claimed = await store.conditionalBatch(
        [{ key: SEQUENCE_HIGH_WATER_KEY, expectedValue: observed }],
        [{ type: 'set', key: SEQUENCE_HIGH_WATER_KEY, value: String(last) }],
      );
      if (claimed) {
        sequenceFloor = last + 1;
        return first;
      }
    }
    throw new Error(
      `[audit-trail] Could not claim an audit sequence after ${SEQUENCE_CLAIM_ATTEMPTS} contended attempts.`,
    );
  }

  // AB-391 (Codex P1 review findings, PR #601, "Guard the audit record key
  // against cross-instance collisions" and "Fence ordinary writes against
  // deduplicated audit keys"): shared by EVERY writer in this file — the
  // action-stream listener immediately below, and every out-of-band write
  // in `writeOutOfBandRecord` further down (`record()`, the schedule-
  // definition listeners, `sessionDeletedListener`). `key` is derived from
  // `sequence`, a LOCAL per-instance counter seeded from a scan at boot —
  // two `AuditTrail` instances booting from the same persisted floor,
  // before either has written anything, can independently allocate the
  // SAME `sequence` for the SAME `runId`/`timestampMs`, so any two writers
  // (dedupe-guarded or ordinary, action-stream or out-of-band) can collide
  // on the same derived key. A plain `kv.set` has no precondition at all
  // and would silently let the second writer overwrite the first — for a
  // `dedupeKey` write specifically, that overwrite is permanent and
  // undetectable, since the surviving marker makes a later replay treat
  // the record as already durably recorded. Fencing every write (with an
  // OPTIONAL `markerKey` for the dedupe case) on the key itself turns a
  // silent overwrite into a detected collision: `committed === false` with
  // the marker absent (or no marker at all) means the KEY collided with an
  // unrelated record, so mint a fresh `sequence`/`key` and retry — bounded,
  // since an unresolvable collision must fail loudly (or, for a
  // best-effort caller, drop loudly) rather than loop forever. Takes
  // `store` explicitly (rather than closing over `kv`) so every call site
  // can narrow `kv` non-null however it needs to before calling in.
  //
  // COR-1390: each attempt reserves its own sequence (see `reserveSequence`)
  // and asks `buildRecord` for the record carrying it.
  //
  // COR-1934: the write also carries the run's purge tombstone as a precondition
  // (`notPurgedCondition`). A run whose chat was deleted has its content purged
  // and its tombstone written before anything else goes; an entry its process
  // writes afterwards is then written with its content redacted, in a second
  // attempt without the fence, so the trail still shows the run happened and
  // nothing it said comes back.
  async function attemptKeyFencedWrite(
    store: ConditionalTextValueStore,
    buildRecord: (sequence: number) => AuditRecord,
    markerKey: string | undefined,
    attemptsRemaining: number,
    fenced = true,
  ): Promise<boolean> {
    const built = buildRecord(await reserveSequence(store));
    const attemptRecord = fenced
      ? built
      : { ...built, detail: redactAuditDetail(built.type, built.detail) };
    const attemptKey = encodeKey(
      attemptRecord.timestampMs,
      attemptRecord.sequence as number,
      attemptRecord.runId,
    );
    const preconditions = [
      ...(markerKey ? [{ key: markerKey, expectedValue: null }] : []),
      { key: attemptKey, expectedValue: null },
      ...(fenced ? [notPurgedCondition(attemptRecord.runId)] : []),
    ];
    const operations = markerKey
      ? [
          { type: 'set' as const, key: markerKey, value: attemptKey },
          { type: 'set' as const, key: attemptKey, value: JSON.stringify(attemptRecord) },
        ]
      : [{ type: 'set' as const, key: attemptKey, value: JSON.stringify(attemptRecord) }];
    const committed = await store.conditionalBatch(preconditions, operations);
    if (committed) return true;
    // `committed === false` — distinguish WHICH precondition failed: the
    // marker (benign — this exact fact was already recorded, by this call
    // or a peer's) or the key (a collision with an UNRELATED record,
    // needing a fresh key). Writes with no marker have only the key
    // precondition, so any failure here is always a key collision.
    if (markerKey && (await store.has(markerKey))) return false;
    // The run's content was purged: the entry is written redacted instead.
    if (fenced && (await store.has(runTombstoneKey(attemptRecord.runId)))) {
      return attemptKeyFencedWrite(store, buildRecord, markerKey, attemptsRemaining, false);
    }
    if (attemptsRemaining <= 0) {
      const target = markerKey
        ? `dedupeKey "${markerKey.slice(DEDUPE_MARKER_PREFIX.length)}"`
        : `run "${attemptRecord.runId}"`;
      throw new Error(
        `[audit-trail] Exhausted retries resolving an audit-record key collision for ${target}.`,
      );
    }
    return attemptKeyFencedWrite(store, buildRecord, markerKey, attemptsRemaining - 1, fenced);
  }

  // Subscribe to the bureau's action stream. The bureau re-emits every
  // operative store action as an ActionEvent, so we don't need to reach into
  // the store directly — the event surface is the intended integration point.
  const recordAction = (action: Action): void => {
    if (!auditEventSet.has(action.type)) return;
    if (!kv) return;
    const store = kv;
    // AB-207: once the owner-issued signal aborts (Bureau's shutdown() has
    // begun), refuse new writes — a write already in flight (tracked below)
    // still runs to completion and `dispose()` still awaits it.
    if (signal?.aborted) return;

    // Serialize the detail through the same pipeline used for WebSocket frames:
    // strips Conversation instances, serializes Error objects, and removes
    // other non-JSON-safe values so the record is safe to JSON.stringify.
    const serializedDetail = serializeActionDetail(action.type, action.detail);

    const buildRecord = (sequence: number): AuditRecord => ({
      timestamp: new Date(action.timestamp).toISOString(),
      timestampMs: action.timestamp,
      sequence,
      // AB-370: the operative store's own per-process sequence, kept
      // separately from the shared `sequence` above — see
      // `AuditRecord.actionSequence`'s own doc comment.
      actionSequence: action.sequence,
      runId: action.runId,
      type: action.type,
      detail: serializedDetail,
    });

    // Fire-and-forget from the run's perspective: a write failure must never
    // crash the run, so nothing here is awaited inline. Tracked in
    // `activeWrites` so `dispose()` can await it (AB-207) instead of racing
    // storage closure against a write still in flight. AB-391: routed
    // through the SAME key-fenced, collision-retry path as every other
    // writer in this file (see `attemptKeyFencedWrite`'s own doc comment) —
    // this was the last remaining plain `kv.set` write.
    trackWrite(
      attemptKeyFencedWrite(store, buildRecord, undefined, 3)
        .then(() => undefined)
        .catch((error: unknown) => {
          diagnose({
            level: 'error',
            scope: 'audit-trail',
            message: `[audit-trail] Failed to persist the "${action.type}" audit record for run "${action.runId}":`,
            cause: error,
          });
        }),
      action.runId,
    );
  };

  // COR-2096: a guardrail's trip reaches this trail from its own event, which a run in the store
  // raises and so does a child, a goal attempt or a workflow step (none of which is on the store,
  // so `'action'` never carries their actions). A run in the store raises both, so the `'action'`
  // listener leaves these kinds to the event and each is recorded once. A schedule fire and a
  // catalog run resumed after a restart raise neither. COR-2097 adds a hook of the run's plan that threw.
  const RECORDED_FROM_THEIR_OWN_EVENT = new Set<string>([
    'run.guardrail',
    'run.tripwire',
    'hook-plan.failed',
  ]);
  const listener = (event: import('./events').ActionEvent) => {
    if (RECORDED_FROM_THEIR_OWN_EVENT.has(event.action.type)) return;
    recordAction(event.action);
  };
  const ownEventListener = (
    event:
      | import('./events').RunGuardrailRecordedEvent
      | import('./events').RunTripwireRecordedEvent
      | import('./events').HookPlanFailedRecordedEvent,
  ) => {
    recordAction(event.action);
  };

  bureau.addEventListener('action', listener);
  bureau.addEventListener('run.guardrail', ownEventListener);
  bureau.addEventListener('run.tripwire', ownEventListener);
  bureau.addEventListener('hook-plan.failed', ownEventListener);

  // Shared write path behind both the public out-of-band `record()` below
  // and the schedule-definition listeners further down (AB-228) — the same
  // manual-sequence-numbered, out-of-band key encoding, since neither has an
  // operative-store `Action` to draw a `sequence`/`timestamp` from. Returns
  // the write promise (already tracked in `activeWrites`) so both callers
  // can await it.
  //
  // `writeOptions.bypassAbortCheck` (AB-388, Codex review PR #597, "Finish
  // the prune summary after shutdown begins") skips the `signal?.aborted`
  // refusal above — used ONLY by `prune()`'s own summary write, for a pass
  // that was already admitted (passed ITS OWN abort check) before
  // `shutdown()` aborted the shared signal partway through deleting
  // records. Every other caller of this function keeps the default refusal.
  //
  // `writeOptions.strict` (AB-388, Codex review PR #597, "Propagate
  // failures to persist the prune summary") makes the RETURNED promise
  // reject on a write failure, instead of the default best-effort
  // swallow-and-diagnose every other caller relies on (an approve/deny
  // decision or a schedule pause/resume/cancel must never fail because the
  // audit trail happened to be unavailable). The write is STILL tracked in
  // `activeWrites`/`activeWritesByRunId` through a separate, never-rejecting
  // derived promise, so this rejection can never surface as an unhandled
  // rejection through that internal bookkeeping — only through the promise
  // this call returns, which `prune()` awaits directly.
  function writeOutOfBandRecord(
    entry: {
      runId: string;
      type: string;
      detail: unknown;
      principal?: string;
    },
    writeOptions?: {
      strict?: boolean;
      bypassAbortCheck?: boolean;
      timestampMs?: number | undefined;
      dedupeKey?: string | undefined;
    },
  ): Promise<boolean> {
    if (!kv) return Promise.resolve(true);
    // Narrowed once, right after the guard above, so every call below
    // keeps `kv` typed non-null without repeating the check. `attemptKeyFencedWrite`
    // (defined once, above, shared with the action-stream listener) takes
    // it explicitly as `store`.
    const store = kv;
    if (!writeOptions?.bypassAbortCheck && signal?.aborted) {
      // AB-391: a `dedupeKey` caller opted into this call's promise
      // REJECTING on a genuine failure (see `dedupeKey`'s own doc
      // comment) so it can leave its own outer unit of work — an outbox
      // entry — unacknowledged and retry later. Resolving silently here,
      // the way every OTHER out-of-band write does post-shutdown, would
      // let `drainOutboxAttachmentEntry` acknowledge an entry whose audit
      // write never actually happened: a late `SessionOutboxAppendedEvent`
      // trigger (that listener carries no admission check of its own) can
      // still reach this function after `shutdown()` aborts `signal`,
      // and a silent no-write-no-error resolve here is indistinguishable
      // from "already recorded, nothing to do" to that caller — exactly
      // the durable-record loss this issue exists to close, just moved to
      // a shutdown race instead of a crash. Every other caller (no
      // `dedupeKey`) keeps the original silent-resolve behavior.
      if (writeOptions?.dedupeKey !== undefined) {
        return Promise.reject(
          new Error(
            `[audit-trail] Refusing dedupeKey-guarded write for "${writeOptions.dedupeKey}": the audit trail's shutdown signal is already aborted.`,
          ),
        );
      }
      // COR-1926: a `strict` caller asked to be told when the record is not written.
      if (writeOptions?.strict) {
        return Promise.reject(
          new Error(
            `[audit-trail] Refusing strict write of the "${entry.type}" record for "${entry.runId}": the audit trail's shutdown signal is already aborted.`,
          ),
        );
      }
      return Promise.resolve(false);
    }

    // AB-388: `writeOptions.timestampMs` lets the schedule-definition and
    // session-deletion listeners below stamp with the shared
    // `eventTimestamp` resolver's reading for THEIR event instance, instead
    // of a fresh `runtime.clock.now()` call here — see `event-timestamp.ts`.
    // Every other caller (the action-stream listener writes its own record
    // directly; `record()` and `prune()`'s summary have no event to share a
    // reading with) keeps the original per-write clock reading.
    const timestampMs = writeOptions?.timestampMs ?? runtime.clock.now();
    // AB-391 (Codex P2 review finding, PR #601, "Reject invalid replay
    // timestamps before formatting"): a caller-supplied `timestampMs` (the
    // public `record()` option, or an `eventTimestamp` resolver reading) is
    // typed `number`, which permits `NaN`, `Infinity`/`-Infinity`, or a
    // finite value outside `Date`'s supported range. Forwarding any of
    // those straight to `new Date(timestampMs).toISOString()` below throws
    // — for the default best-effort path that breaks the documented
    // never-rejects contract, and for a `dedupeKey`-guarded replay it fails
    // identically on every retry, leaving the outbox entry pending forever
    // with no way to self-heal. Caught here, before any write begins, and
    // handled the same way every other caller-input validation boundary in
    // this file does: a `strict`/`dedupeKey` write rejects with a clear
    // error (mirroring the shutdown-abort rejection above); every other
    // caller gets the default best-effort drop-and-diagnose.
    if (!Number.isFinite(timestampMs) || Number.isNaN(new Date(timestampMs).getTime())) {
      // `JSON.stringify` prints `null` for NaN/Infinity, which is exactly
      // the confusing value this diagnostic exists to surface — `String()`
      // prints "NaN"/"Infinity"/"-Infinity" as written.
      const message = `[audit-trail] Refusing to record an audit entry with an invalid timestampMs (${String(timestampMs)}) for run "${entry.runId}".`;
      if (writeOptions?.strict || writeOptions?.dedupeKey !== undefined) {
        return Promise.reject(new Error(message));
      }
      diagnose({ level: 'error', scope: 'audit-trail', message });
      return Promise.resolve(false);
    }
    const buildRecord = (sequence: number): AuditRecord => ({
      timestamp: new Date(timestampMs).toISOString(),
      timestampMs,
      sequence,
      runId: entry.runId,
      type: entry.type,
      detail: entry.detail,
      ...(entry.principal !== undefined ? { principal: entry.principal } : {}),
    });

    // AB-391 (Codex review finding, PR #601, "Make attachment replay
    // deduplication atomic"): `dedupeKey` routes this write through an
    // atomic storage-level compare-and-swap instead of a plain `kv.set` —
    // two callers racing to record the SAME `dedupeKey` (two Bureau
    // processes both believing they hold the claim on one outbox entry
    // after a lease-renewal race) can never both durably write, unlike a
    // plain `kv.set` under a freshly minted `sequence`, which has no
    // precondition at all. `conditionalBatch`'s own atomicity guarantee
    // (the SAME guarantee `durable-event-history.ts`'s `dedupeKey` and
    // this codebase's session outbox `claim()` both already rely on) means
    // a caller that gets `committed: true` back knows the write already
    // durably landed — no separate read-your-writes query needed. A
    // caller that gets `committed: false` back knows a DIFFERENT writer
    // (an earlier attempt by this same caller, or a peer) already recorded
    // this exact fact; this function treats that as a successful no-op,
    // never a duplicate write. This path REJECTS on a genuine storage
    // failure — deliberately, unlike the default best-effort path below —
    // because the one caller that supplies `dedupeKey`
    // (`create-bureau.ts`'s `drainOutboxAttachmentEntry`) needs to know a
    // write failed so it can leave its own outbox entry pending for a
    // later retry, rather than silently swallowing it the way a
    // fire-and-forget schedule/session out-of-band write does.
    if (writeOptions?.dedupeKey !== undefined) {
      const markerKey = `${DEDUPE_MARKER_PREFIX}${writeOptions.dedupeKey}`;
      // See `attemptKeyFencedWrite`'s own doc comment above for the
      // key-collision fencing this shares with the ordinary write path
      // below.
      const dedupedWrite = attemptKeyFencedWrite(store, buildRecord, markerKey, 3);
      // AB-391 (Codex P2 review finding, PR #601, "Track deduplicated audit
      // writes before returning"): unlike every other write path in this
      // function, this branch used to return its write promise directly
      // without ever calling `trackWrite` — a caller that started this call
      // and then, without awaiting it, called `query({ runId })`,
      // `runtime.deferred.drain()`, or `dispose()` could miss the in-flight
      // write (a query racing ahead of it) or have storage torn down while
      // `conditionalBatch` was still running. Tracked here via a
      // NEVER-REJECTING derivative — mirroring the `strict` path just below
      // — while the REJECTING promise itself is still what this function
      // returns to the `dedupeKey` caller, which needs to observe a
      // genuine failure (see this branch's own doc comment above).
      trackWrite(
        dedupedWrite.then(
          () => undefined,
          () => undefined,
        ),
        entry.runId,
      );
      return dedupedWrite;
    }

    // AB-391 (Codex P1 review finding, PR #601, "Fence ordinary writes
    // against deduplicated audit keys"): the collision fence above only
    // protects a `dedupeKey`-guarded write from ANOTHER `dedupeKey`-guarded
    // write racing on the same derived `key` — this ordinary path used to
    // call the unconditional `kv.set(key, ...)` regardless, which can still
    // silently overwrite a record a `dedupeKey` write already committed
    // (two AuditTrail instances sharing the same sequence floor derive the
    // same key for the same run/timestamp) while that write's dedupe
    // marker survives untouched. A later replay then reads the marker as
    // proof the fact was already recorded and never rewrites it —
    // permanently losing the review audit while looking successful. Every
    // ordinary write now goes through the SAME key-fenced, collision-retry
    // path as a `dedupeKey` write (with no marker key of its own, so the
    // fence is solely "is this exact key already occupied") — best-effort
    // callers still never reject: retry exhaustion here degrades to
    // diagnose-and-drop below, exactly like any other storage failure,
    // rather than looping forever or silently overwriting.
    const rawWrite = attemptKeyFencedWrite(store, buildRecord, undefined, 3);

    // Best-effort observability path: never rejects. This is what gets
    // tracked in `activeWrites`/`activeWritesByRunId` — `dispose()` awaits
    // that set with `Promise.allSettled`, so nothing here needs to reject
    // to be observed there.
    const observedWrite = rawWrite.catch((error: unknown) => {
      // Best-effort, matching the action-stream listener above: a write
      // failure must never fail the caller (an approve/deny decision, or a
      // schedule pause/resume/cancel) UNLESS `writeOptions.strict` asked
      // for the failure to propagate — handled separately below so this
      // shared, tracked promise itself never rejects.
      diagnose({
        level: 'error',
        scope: 'audit-trail',
        message: `[audit-trail] Failed to persist the "${entry.type}" audit record for run "${entry.runId}":`,
        cause: error,
      });
      return false;
    });
    // Tracked (AB-207) in addition to being returned: a caller that does not
    // await the result must not strand this write past `dispose()`. Also
    // tracked by `entry.runId` (AB-228) so a `query({ runId: entry.runId })`
    // immediately following this write observes it without waiting on any
    // OTHER owner's in-flight write.
    trackWrite(
      observedWrite.then(() => undefined),
      entry.runId,
    );

    if (writeOptions?.strict) {
      return rawWrite.catch((error: unknown) => {
        // Already diagnosed via `observedWrite` above — this second
        // `.catch` on the SAME underlying `rawWrite` only re-raises for
        // the strict caller, it does not diagnose a second time.
        throw error;
      });
    }
    return observedWrite;
  }

  // AB-228 — schedule-DEFINITION lifecycle listeners. `pauseSchedule`/
  // `resumeSchedule`/`cancelSchedule` (`create-bureau.ts`) dispatch these
  // directly on the bureau-level emitter; they never traverse the `'action'`
  // stream the listener above subscribes through (same reason `schedule.*`
  // needs its own listeners in `durable-event-history.ts`'s producer), so
  // without a dedicated subscription here they would never reach this
  // trail no matter what `AUDIT_EVENT_TYPES` lists. Each is still gated on
  // `auditEventSet` so the array stays the single source of truth for what
  // this trail durably records. There is no run for a schedule DEFINITION
  // event to attribute to, so the schedule id is encoded into `runId` as
  // `schedule:<scheduleId>` — `AuditRecord.runId` and `encodeKey` require a
  // string but never validate that it names a real run; `query({ runId:
  // \`schedule:${id}\` })` is how a caller retrieves one schedule's own
  // durable definition history.
  function scheduleOwnerId(scheduleId: string): string {
    return `${AUDIT_SCHEDULE_OWNER_PREFIX}${scheduleId}`;
  }
  const scheduleCreatedListener = (event: AgentScheduledEvent): void => {
    if (!auditEventSet.has('schedule.created')) return;
    // COR-2545: a caller who asked for the schedule is the entry's principal, and the host panel
    // they asked through is in its detail.
    const actor = eventActorOf(event);
    void writeOutOfBandRecord(
      {
        runId: scheduleOwnerId(event.scheduleId),
        type: 'schedule.created',
        ...principalOf(actor?.principal),
        detail: {
          scheduleId: event.scheduleId,
          ...(actor?.panelUri === undefined ? {} : { panelUri: actor.panelUri }),
          // COR-2546: a schedule of a workflow runs no agent, so it has no `agentName`.
          ...(event.agentName !== undefined ? { agentName: event.agentName } : {}),
          target: event.scheduleTarget,
          spec: event.spec,
          ...(event.sessionId !== undefined ? { sessionId: event.sessionId } : {}),
        },
      },
      { timestampMs: eventTimestamp(event) },
    );
  };
  // COR-194 — a transition Bureau committed through its schedule-transition outbox carries the
  // outbox's dedupe key and commit time. Bureau has already recorded it under that key before
  // dispatching, so this write is a no-op for Bureau's own trail; another trail subscribed to the
  // same bureau records it once. A keyed write rejects on failure, so the failure is diagnosed
  // here rather than left unhandled.
  const scheduleTransitionListener = (
    event: SchedulePausedEvent | ScheduleResumedEvent | ScheduleCancelledEvent,
  ): void => {
    if (!auditEventSet.has(event.type)) return;
    writeOutOfBandRecord(
      {
        runId: scheduleOwnerId(event.scheduleId),
        type: event.type,
        detail: { scheduleId: event.scheduleId },
      },
      { timestampMs: event.committedAtMs ?? eventTimestamp(event), dedupeKey: event.dedupeKey },
    ).catch((error: unknown) => {
      diagnose({
        level: 'error',
        scope: 'audit-trail',
        message: `[audit-trail] Failed to persist the "${event.type}" audit record for schedule "${event.scheduleId}":`,
        cause: error,
      });
    });
  };
  // COR-2009 — what the Bureau noticed a schedule miss: the count and why, filed under the schedule
  // like its definition changes, and attributed to the scheduler, which noticed it.
  const scheduleMissedListener = (event: ScheduleMissedEvent): void => {
    if (!auditEventSet.has('schedule.missed')) return;
    void writeOutOfBandRecord(
      {
        runId: scheduleOwnerId(event.scheduleId),
        type: 'schedule.missed',
        principal: SCHEDULER_ACTOR,
        detail: {
          scheduleId: event.scheduleId,
          missedCount: event.missedCount,
          // Not `reason`: a review decision's `reason` is a person's note and is never projected.
          missedReason: event.reason,
        },
      },
      { timestampMs: eventTimestamp(event) },
    );
  };
  bureau.addEventListener('schedule.missed', scheduleMissedListener);
  bureau.addEventListener('schedule.created', scheduleCreatedListener);
  bureau.addEventListener('schedule.paused', scheduleTransitionListener);
  bureau.addEventListener('schedule.resumed', scheduleTransitionListener);
  bureau.addEventListener('schedule.cancelled', scheduleTransitionListener);

  // AB-228 (Codex P1 review finding, PR #566) — session-deletion listener.
  // `deleteSession` (`create-bureau.ts`) dispatches `SessionDeletedEvent`
  // directly on the bureau-level emitter, never through `'action'` (a
  // deleted session may own zero live runs, and `store.recordAction`
  // silently no-ops for any runId not currently in `store.runs`), so this
  // needs the same dedicated-listener treatment as the schedule-definition
  // events above. There is no run to attribute a session deletion to
  // either, so the session id is encoded into `runId` via the module-level
  // `auditTrailSessionOwnerId` — `query({ runId: auditTrailSessionOwnerId(id) })`
  // retrieves one session's own durable deletion record.
  const sessionOwnerId = auditTrailSessionOwnerId;
  const sessionDeletedListener = (event: SessionDeletedEvent): void => {
    if (!auditEventSet.has('session.deleted')) return;
    void writeOutOfBandRecord(
      {
        runId: sessionOwnerId(event.sessionId),
        type: 'session.deleted',
        ...principalOf(
          auditTrailOptions?.sessionDeletionActor?.(event.sessionId, event.incarnation),
        ),
        // AB-384 (Codex P2 review finding, PR #592, "Preserve the incarnation
        // in deletion audit records"): `SessionDeletedEvent` now carries the
        // deleted record's own `incarnation` — omitting it here would leave a
        // consumer of `bureau.auditTrail` unable to tell WHICH live body a
        // deletion removed when a session id was deleted, recreated, and
        // deleted again, even though that identity is available.
        detail: {
          sessionId: event.sessionId,
          incarnation: event.incarnation,
          ...ownerDetail(
            auditTrailOptions?.sessionDeletionOwner?.(event.sessionId, event.incarnation),
          ),
          ...summaryDetail(
            auditTrailOptions?.sessionDeletionSummary?.(event.sessionId, event.incarnation),
          ),
        },
      },
      // AB-389: `event.committedAtMs` — the session outbox entry's own
      // authoritative commit time — is used directly here rather than the
      // shared `eventTimestamp` resolver the schedule-definition listeners
      // above use: this event is dispatched by a REPLAYED outbox drain,
      // possibly long after its real commit, so a fresh clock read at
      // dispatch time would misdate it. `durable-event-history.ts`'s own
      // `sessionDeletedListener` reads the SAME `event.committedAtMs` for
      // the identical reason, so the two records still never diverge —
      // just by each independently reading the same event field, rather
      // than through the shared resolver.
      { timestampMs: event.committedAtMs },
    );
  };
  bureau.addEventListener('session.deleted', sessionDeletedListener);

  // AB-388 (Codex review, PR #597, "Serialize concurrent audit-pruning
  // passes"): two overlapping `prune()` calls on THIS instance — e.g. an
  // explicit `maintain()` call landing while the automatic
  // timer's own tick is still running, or two manual calls racing — could
  // both list the SAME qualifying key before either deletion completes,
  // double-counting `prunedCount` and writing two competing `audit.pruned`
  // summaries. `create-bureau.ts`'s own
  // `automaticRunOwnershipPruneCurrentPass` guard only prevents the
  // AUTOMATIC timer's own ticks from overlapping EACH OTHER — it says
  // nothing about a concurrent manual call reaching this method while that
  // tick is still in flight. Serializing every `prune()` call through one
  // promise chain, at the SOURCE, closes the gap regardless of which
  // caller races which. (Two SEPARATE bureau processes sharing the same KV
  // store is a distinct, cross-process race this in-process queue cannot
  // and does not attempt to solve.)
  let prunePassQueue: Promise<AuditPruneResult | undefined> = Promise.resolve(undefined);

  async function runPrunePass(
    cutoffMs: number,
    protectRunId?: (runId: string, phase: 'listing' | 'delete') => boolean | Promise<boolean>,
  ): Promise<AuditPruneResult | undefined> {
    if (!kv) return undefined;
    // AB-207: once the owner-issued signal aborts (shutdown() has
    // begun), refuse to START a new pruning pass — same rule the
    // action-stream listener and `writeOutOfBandRecord` already apply to
    // new writes. A pass already in flight when the signal aborts still
    // runs to completion, including its own summary write below, which
    // bypasses this same check (AB-388, Codex review PR #597, "Finish the
    // prune summary after shutdown begins").
    if (signal?.aborted) return undefined;

    // AB-388 (Codex review, PR #597, "Reject non-finite and negative
    // retention durations"): a non-finite `cutoffMs` (`NaN`, `Infinity`,
    // `-Infinity`) reaching here would make every comparison below either
    // always-false (pruning the ENTIRE trail — `NaN` compares false
    // against anything) or always-true (silently pruning nothing),
    // depending on sign — neither is a safe default for a destructive
    // operation. `create-bureau.ts` already validates
    // `options.retention.audit.olderThan` at construction time, but this
    // method is part of the PUBLIC `AuditTrail` surface — a caller
    // reaching it directly must get the same protection.
    if (!Number.isFinite(cutoffMs)) {
      diagnose({
        level: 'error',
        scope: 'audit-trail',
        message: `[audit-trail] prune() called with a non-finite cutoffMs (${cutoffMs}); refusing to prune anything.`,
      });
      return undefined;
    }

    // AB-388 (Codex review, PR #597, "Coordinate pruning across
    // shared-store instances"): acquire the cross-process lease BEFORE
    // reading anything else — see `PRUNE_LEASE_KEY`'s own doc comment.
    // Failure to acquire (another instance currently holds it, and it is
    // not yet stale) skips this pass entirely, exactly like the
    // in-process overlap guard (`prunePassQueue`) skips an overlapping
    // call within one instance — never a partial or merged attempt.
    const leaseToken = runtime.identifiers.next('audit-prune-lease');
    const acquired = await acquirePruneLease(leaseToken);
    if (!acquired) return undefined;

    try {
      return await runPrunePassLocked(cutoffMs, protectRunId, leaseToken);
    } finally {
      await releasePruneLease(leaseToken);
    }
  }

  /**
   * AB-388 (Codex review, PR #597, "Coordinate pruning across shared-store
   * instances"): attempt to write {@link PRUNE_LEASE_KEY} via
   * `conditionalBatch`, so the write only commits when no OTHER instance
   * currently holds a live lease. Two cases both count as "no live lease
   * to respect": the key is genuinely absent (`expectedValue: null`), or
   * the existing value is malformed/older than {@link PRUNE_LEASE_TTL_MS}
   * (a prior holder crashed before releasing) — in the second case the
   * CAS precondition targets the STALE value exactly, so a THIRD instance
   * racing the same takeover cannot also succeed against a precondition
   * that already changed.
   */
  async function acquirePruneLease(token: string): Promise<boolean> {
    if (!kv) return false;
    const existingRaw = await kv.get(PRUNE_LEASE_KEY);
    if (existingRaw === null) {
      return kv.conditionalBatch(
        [{ key: PRUNE_LEASE_KEY, expectedValue: null }],
        [
          {
            type: 'set',
            key: PRUNE_LEASE_KEY,
            value: JSON.stringify({ acquiredAtMs: runtime.clock.now(), token }),
          },
        ],
      );
    }

    let existing: unknown;
    try {
      existing = JSON.parse(existingRaw);
    } catch {
      existing = undefined;
    }
    const isStale =
      !isPruneLeaseValue(existing) ||
      runtime.clock.now() - existing.acquiredAtMs >= PRUNE_LEASE_TTL_MS;
    if (!isStale) return false;

    return kv.conditionalBatch(
      [{ key: PRUNE_LEASE_KEY, expectedValue: existingRaw }],
      [
        {
          type: 'set',
          key: PRUNE_LEASE_KEY,
          value: JSON.stringify({ acquiredAtMs: runtime.clock.now(), token }),
        },
      ],
    );
  }

  /**
   * Release the lease ONLY if it still names THIS pass's own `token` — a
   * lease this pass's own acquisition already lost (stolen by another
   * instance after this one's TTL expired, which can only happen if this
   * pass ran unexpectedly long) must never be released out from under
   * whichever instance now legitimately holds it.
   */
  async function releasePruneLease(token: string): Promise<void> {
    if (!kv) return;
    const existingRaw = await kv.get(PRUNE_LEASE_KEY);
    if (existingRaw === null) return;
    let existing: unknown;
    try {
      existing = JSON.parse(existingRaw);
    } catch {
      existing = undefined;
    }
    if (!isPruneLeaseValue(existing) || existing.token !== token) return;
    await kv.conditionalBatch(
      [{ key: PRUNE_LEASE_KEY, expectedValue: existingRaw }],
      [{ type: 'delete', key: PRUNE_LEASE_KEY }],
    );
  }

  /**
   * AB-388 (Codex review, PR #597, "Renew or fence the prune lease"):
   * standard lease-renewal — extends THIS pass's own lease with a fresh
   * `acquiredAtMs`, but ONLY if the lease still names `token` (a CAS
   * precondition on the exact current value, mirroring
   * {@link releasePruneLease}'s own token check). Called right before the
   * potentially-slow delete loop below, so a pass whose listing/decoding
   * phase alone already consumed a meaningful fraction of
   * {@link PRUNE_LEASE_TTL_MS} gets a fresh full TTL for the deletes and
   * summary write that remain — a pass that is still genuinely running
   * (not crashed) is never preempted mid-flight by a sibling instance's
   * own stale-lease takeover.
   *
   * This still assumes every instance's clock is reasonably synchronized
   * (the same assumption {@link acquirePruneLease}'s own staleness check
   * already makes) — a lease is a lightweight, best-effort coordination
   * primitive here, not a fenced, monotonic-counter-backed lock; a
   * pathologically skewed clock on another instance remains a known,
   * accepted residual, consistent with this codebase's existing
   * cross-process residuals (see `create-bureau.ts`'s own
   * `drainOutbox` doc comment for an analogous ACCEPTED RESIDUAL).
   *
   * AB-388 (Codex review, PR #597, "Abort pruning when lease renewal
   * loses its CAS"): returns whether THIS pass still holds the lease
   * after the call, rather than silently tolerating a lost renewal — a
   * `false` return (the token no longer matches, the lease key is gone,
   * or the `conditionalBatch` itself lost its CAS to a concurrent
   * takeover) means another instance now owns the lease, and every
   * caller MUST abort the pass immediately rather than continue deleting
   * candidates that instance could be deleting or has already deleted,
   * or racing its own watermark/summary writes.
   */
  async function renewPruneLease(token: string): Promise<boolean> {
    if (!kv) return true;
    const existingRaw = await kv.get(PRUNE_LEASE_KEY);
    if (existingRaw === null) return false;
    let existing: unknown;
    try {
      existing = JSON.parse(existingRaw);
    } catch {
      return false;
    }
    if (!isPruneLeaseValue(existing) || existing.token !== token) return false;
    return kv.conditionalBatch(
      [{ key: PRUNE_LEASE_KEY, expectedValue: existingRaw }],
      [
        {
          type: 'set',
          key: PRUNE_LEASE_KEY,
          value: JSON.stringify({ acquiredAtMs: runtime.clock.now(), token }),
        },
      ],
    );
  }

  /**
   * AB-388 (Codex review, PR #597, "Commit deletion summaries atomically
   * with deletions"): recovers a pass whose deletions committed but whose
   * `audit.pruned` summary never landed — a crash between the two. Reads
   * {@link PRUNE_INTENT_KEY}; if present, emits the missing summary from
   * the intent's own recorded `count`/`cutoffMs` (the deleted records
   * themselves are long gone by now and carry no evidence of their own
   * removal — the intent is the only surviving account of what happened),
   * then clears the intent key. Called at the very start of every pass,
   * BEFORE that pass does any new listing or deleting of its own, so a
   * missed summary is reconciled at the first opportunity rather than
   * waiting for some unrelated future trigger.
   *
   * AB-388 (Codex review, PR #597, "Make prune-summary recovery
   * idempotent"): the summary write and the intent clear commit through
   * ONE `kv.conditionalBatch` call, CAS-guarded on the intent's own raw
   * value — never two separate calls. Without this, a crash (or a
   * rejected delete) between a successful summary write and the
   * following `kv.delete(PRUNE_INTENT_KEY)` would leave the intent
   * behind even though its summary is already durable, and the NEXT
   * pass's own call to this function would emit a SECOND, duplicate
   * `audit.pruned` record for the same already-accounted-for deletions —
   * inflating any consumer aggregating `detail.count`. The CAS
   * precondition also makes two instances racing this same reconciliation
   * safe: only the first commits, and it doesn't matter WHICH one — the
   * loser's own conditionalBatch simply reports `false` and this function
   * returns without emitting anything, exactly as if nothing needed
   * reconciling. Deliberately bypasses `writeOutOfBandRecord` (and its
   * `activeWrites` bookkeeping) for this one write — this call is always
   * awaited as the first step of `runPrunePassLocked`, itself awaited the
   * whole way up through `prune()`, so it is already covered by that
   * chain's own tracking; see `writeOutOfBandRecord`'s own doc comment for
   * what that bookkeeping is for.
   */
  async function reconcileOrphanedPruneIntent(): Promise<void> {
    if (!kv) return;
    const raw = await kv.get(PRUNE_INTENT_KEY);
    if (raw === null) return;
    let intent: unknown;
    try {
      intent = JSON.parse(raw);
    } catch {
      // Malformed intent record — nothing recoverable from it; clear it
      // so it does not block every future pass forever.
      await kv.delete(PRUNE_INTENT_KEY);
      return;
    }
    if (!isPruneIntentValue(intent)) {
      await kv.delete(PRUNE_INTENT_KEY);
      return;
    }

    const timestampMs = runtime.clock.now();
    const sequence = await reserveSequence(kv);
    const record: AuditRecord = {
      timestamp: new Date(timestampMs).toISOString(),
      timestampMs,
      sequence,
      runId: 'bureau:audit-retention',
      type: 'audit.pruned',
      detail: { count: intent.count, cutoffMs: intent.cutoffMs, recovered: true },
    };
    const summaryKey = encodeKey(timestampMs, sequence, 'bureau:audit-retention');

    // A `false` result means the intent no longer matches what was just
    // read — another instance already reconciled it (or a fresh pass
    // already overwrote it with a new intent of its own) — either way,
    // there is nothing left for THIS call to do.
    await kv.conditionalBatch(
      [{ key: PRUNE_INTENT_KEY, expectedValue: raw }],
      [
        { type: 'set', key: summaryKey, value: JSON.stringify(record) },
        { type: 'delete', key: PRUNE_INTENT_KEY },
      ],
    );
  }

  async function runPrunePassLocked(
    cutoffMs: number,
    protectRunId?: (runId: string, phase: 'listing' | 'delete') => boolean | Promise<boolean>,
    leaseToken?: string,
  ): Promise<AuditPruneResult | undefined> {
    if (!kv) return undefined;

    await reconcileOrphanedPruneIntent();

    // AB-388: list once, then judge each key against `cutoffMs` from the
    // KEY alone via `parsePruneCandidateFromKey` wherever possible — no
    // `kv.get`/`JSON.parse` per record, the same "one network call
    // instead of `1 + keys.length`" saving `computeInitialAuditSequence`
    // already applies to the boot scan (Codex review, PR #594). A key
    // this fast path cannot parse falls back to reading and decoding the
    // record the slow way, same tolerance `query()` uses for a
    // corrupted stored record: skip it, never crash the pass over it.
    const keys = await kv.list(PREFIX);

    // AB-388 (Codex review, PR #597, "Persist the sequence watermark
    // before deleting records"): collect every qualifying key FIRST,
    // without deleting anything yet, so the highest-pruned-sequence floor
    // can be durably raised BEFORE any `kv.delete()` runs. Deleting first
    // and persisting the floor last (the original order) left a window
    // where a crash after one or more deletes but before the floor write
    // loses track of those sequences entirely: the next boot's
    // `computeInitialAuditSequence` scan sees neither the deleted keys nor
    // an updated floor, and can reissue an already-used sequence.
    const candidates: { key: string; sequence: number | undefined; runId: string }[] = [];
    for (const key of keys) {
      const fromKey = parsePruneCandidateFromKey(key);
      if (fromKey) {
        if (fromKey.timestampMs >= cutoffMs) continue;
        // AB-388 (Codex review, PR #597, "Protect earlier audit records
        // for retained owners"): checked on the fast path too, so a
        // protected run's records never even reach the slow decode path.
        // AB-393: `protectRunId` may be async — passed `'listing'` here,
        // a best-effort check against whatever retained-owner set this
        // pass has already resolved (never itself the trigger for a
        // fresh feed read; see this option's own doc comment on
        // `AuditTrail.prune` for why). A "not protected" answer here is
        // not the last word — see this candidate's own `'delete'`-phase
        // re-check immediately before its delete below.
        if (await protectRunId?.(fromKey.runId, 'listing')) continue;
        candidates.push({ key, sequence: fromKey.sequence, runId: fromKey.runId });
        continue;
      }

      const raw = await kv.get(key);
      if (!raw) continue;

      let decoded: unknown;
      try {
        decoded = JSON.parse(raw);
      } catch {
        continue;
      }

      // AB-388 (Codex review, PR #597, "Validate decoded records before
      // pruning"): a syntactically valid JSON value that is not an
      // `AuditRecord` at all (`null`, an array, an object with no
      // numeric `timestampMs`) must be skipped like any other corrupt
      // record, never cast and dereferenced — the same tolerance
      // `query()` extends to its own decode. Without this, one such value
      // throws on `.timestampMs` access and aborts the ENTIRE pass at
      // that key, never reaching any subsequent key `kv.list()` returned.
      if (!isPrunableAuditRecordShape(decoded)) continue;

      if (decoded.timestampMs >= cutoffMs) continue;
      if (await protectRunId?.(decoded.runId, 'listing')) continue;
      candidates.push({ key, sequence: decoded.sequence, runId: decoded.runId });
    }

    // AB-391 (Codex P2 review finding, PR #601, "Prune dedupe markers with
    // expired audit records"): every `record({ dedupeKey })` write
    // (`writeOutOfBandRecord`'s `dedupeKey` branch) leaves a permanent
    // `audit-dedupe:v1:<dedupeKey>` marker behind — nothing else in this
    // file ever deletes one, so without this, retention bounds the audit
    // records themselves but not this marker family, which grows forever.
    // RECONCILIATION, not a filter over this pass's own `candidates`: a
    // marker's value is the key of the record it guards, so a marker whose
    // named record no longer exists is orphaned regardless of whether THIS
    // pass's delete loop below just removed that record, or an EARLIER
    // pass crashed between deleting the record and deleting its marker —
    // the latter could never be found again by matching against this
    // pass's own candidate list, since an already-deleted record is gone
    // from the `kv.list(PREFIX)` scan above and so never becomes a
    // candidate a second time. Called from BOTH the "nothing qualified"
    // early return just below AND after the delete loop further down —
    // an orphan from an earlier pass can be the only work a pass has to do,
    // so this must not be skipped just because `candidates` is empty here.
    // Listing every marker every call matches this function's own existing
    // cost profile (it already lists every `PREFIX` audit-record key every
    // call, regardless of the retention floor). Best-effort and isolated in
    // its own try/catch: a marker-cleanup failure must never turn an
    // otherwise-successful record prune into a rejected pass, and marker
    // deletions are deliberately never added to `prunedCount` — that count,
    // and the `audit.pruned` summary it feeds, describe audit RECORDS
    // pruned, not markers.
    // AB-393 (Codex review, PR #600, "Renew the prune lease before
    // deleting after async checks"): `RENEW_INTERVAL_MS` — a THIRD of the
    // lease TTL — is declared here (rather than at its original site
    // further below, next to the delete loop it was written for) so
    // `reconcileOrphanedDedupeMarkers` can share the SAME elapsed-time
    // renewal cadence (AB-391, Codex P2 review finding, PR #601, "Renew
    // the prune lease during marker reconciliation") — one clock, one
    // interval, for every unbounded loop this pass runs, rather than a
    // count-based cadence that (as AB-393's own doc comment on the delete
    // loop below explains) says nothing about actual wall-clock time when
    // per-iteration work can itself be slow.
    const RENEW_INTERVAL_MS = PRUNE_LEASE_TTL_MS / 3;

    // AB-391 (Codex P2 review finding, PR #601, "Renew the prune lease
    // during marker reconciliation"): this loop, like the record-delete
    // loop further below, can run long enough on a trail with many
    // markers to outlast the lease's TTL — without renewal, another
    // instance could steal the lease mid-reconciliation, and this pass
    // would carry on regardless (never re-checking), risking two
    // instances both writing summaries, or this pass later blindly
    // clearing the NEWER holder's own `PRUNE_INTENT_KEY`. Renewal is
    // keyed off ELAPSED TIME since this call's own last successful
    // renewal (`lastRenewalAtMs`, seeded fresh on EVERY call — this
    // function can run before the delete loop's own lease-renewal clock
    // even exists, from the "nothing qualified" early return below),
    // matching AB-393's own rationale for the delete loop: a fixed marker
    // count says nothing about how long a single `kv.get`/`kv.has` pair
    // actually took. Returns `false` the moment a renewal loses its CAS,
    // mirroring the delete loop's own "abort, do not proceed" contract —
    // the caller decides what "abort" means for its own point in the
    // pass (see both call sites below).
    const reconcileOrphanedDedupeMarkers = async (): Promise<boolean> => {
      try {
        const markerKeys = await kv.list(DEDUPE_MARKER_PREFIX);
        let lastRenewalAtMs = runtime.clock.now();
        for (const markerKey of markerKeys) {
          if (
            leaseToken !== undefined &&
            runtime.clock.now() - lastRenewalAtMs >= RENEW_INTERVAL_MS
          ) {
            if (!(await renewPruneLease(leaseToken))) {
              return false;
            }
            lastRenewalAtMs = runtime.clock.now();
          }
          const recordKey = await kv.get(markerKey);
          if (recordKey === null) continue;
          if (await kv.has(recordKey)) continue;
          await kv.delete(markerKey);
        }
        return true;
      } catch (error: unknown) {
        diagnose({
          level: 'error',
          scope: 'audit-trail',
          message: '[audit-trail] Failed to reconcile orphaned dedupe markers during a prune pass:',
          cause: error,
        });
        return true;
      }
    };

    // Nothing qualified — deliberately no `audit.pruned` record and no
    // floor update, so a pass that prunes nothing does not itself grow
    // the trail it exists to bound. Marker reconciliation still runs,
    // independent of that guarantee. A lost lease here means nothing else
    // to protect — no `PRUNE_INTENT_KEY` has been written yet — so this
    // simply stops rather than reporting an error.
    if (candidates.length === 0) {
      await reconcileOrphanedDedupeMarkers();
      return { prunedCount: 0, cutoffMs };
    }

    let highestPrunedSequence = -1;
    for (const candidate of candidates) {
      if (typeof candidate.sequence === 'number' && candidate.sequence > highestPrunedSequence) {
        highestPrunedSequence = candidate.sequence;
      }
    }

    if (highestPrunedSequence >= 0) {
      // Read-modify-max, never a blind overwrite: a record with no
      // `sequence` at all (legacy, pre-AB-370) never raises this floor,
      // and a floor already persisted by an earlier pass never regresses.
      const existingRaw = await kv.get(PRUNE_FLOOR_KEY);
      let existing = -1;
      if (existingRaw) {
        try {
          const parsed: unknown = JSON.parse(existingRaw);
          if (typeof parsed === 'number' && Number.isSafeInteger(parsed)) existing = parsed;
        } catch {
          // Malformed meta record — treat as absent, same as
          // `computeInitialAuditSequence`'s own tolerance.
        }
      }
      if (highestPrunedSequence > existing) {
        await kv.set(PRUNE_FLOOR_KEY, JSON.stringify(highestPrunedSequence));
      }
    }

    // AB-388 (Codex review, PR #597, "Renew or fence the prune lease"):
    // renewed HERE, right before the potentially-slow delete loop — the
    // listing/decoding phase above (candidate collection, floor read) can
    // itself consume a meaningful fraction of the lease's TTL for a large
    // trail, so this gives the deletes and summary write that remain a
    // fresh full TTL rather than racing whatever budget was left over.
    //
    // AB-388 (Codex review, PR #597, "Abort pruning when lease renewal
    // loses its CAS"): a `false` return means another instance now holds
    // the lease — abort BEFORE the delete loop below even starts, rather
    // than proceeding to delete candidates that instance could be
    // deleting (or has already deleted) concurrently. The watermark write
    // just above already landed durably, so aborting here loses nothing
    // — the NEXT pass (this instance's retry, or the new holder's own
    // pass) simply re-lists and re-deletes the same still-present keys.
    if (leaseToken !== undefined && !(await renewPruneLease(leaseToken))) {
      throw new Error(
        'Aborting audit-trail prune pass: lost the prune lease before the delete phase',
      );
    }
    // AB-393 (Codex review, PR #600, "Renew the prune lease before
    // deleting after async checks"): seeds the elapsed-time renewal
    // clock the delete loop below checks BEFORE every delete — see that
    // check's own doc comment for why elapsed time, not a candidate
    // count, is what actually bounds lease-holding time when the
    // `'delete'`-phase `protectRunId` check itself can be slow.
    let lastLeaseRenewalAtMs = runtime.clock.now();

    // AB-388 (Codex review, PR #597, "Commit deletion summaries atomically
    // with deletions"): declares this pass's intent to delete UP TO
    // `candidates.length` records under `cutoffMs`, right before the
    // delete loop below actually starts — never before the lease-renewal
    // check above, which can still abort with NOTHING deleted; writing
    // the intent before that check would falsely claim deletions that
    // never happened. See `PRUNE_INTENT_KEY`'s own doc comment for why
    // this exists and `reconcileOrphanedPruneIntent`'s own doc comment
    // for why `count` here is an upper bound, not a guarantee, for the
    // one case this recovers: a process that terminates mid-delete-loop
    // with no code left to run to record what actually committed.
    //
    // ACCEPTED RESIDUAL (Codex review, PR #600, "Update prune intent when
    // delete-time protection skips records"): AB-393's own `'delete'`
    // -phase `protectRunId` re-check below can also make `prunedCount`
    // fall short of `candidates.length` for a reason OTHER than a crash
    // or a delete failure — a candidate newly protected between listing
    // and its own delete is deliberately, correctly SKIPPED, not deleted.
    // If this pass then crashes (or its strict summary write rejects)
    // before reaching its own summary write, the NEXT pass's
    // `reconcileOrphanedPruneIntent()` recovers `candidates.length` —
    // which now overstates the true `prunedCount` by however many
    // candidates were skipped for protection, not only by however many
    // were still pending when the crash landed. This is the SAME class
    // of imprecision `reconcileOrphanedPruneIntent`'s own doc comment
    // already names and accepts (the intent is deliberately an upper
    // bound, "not a guarantee," because a crash mid-loop leaves no
    // evidence of what actually committed) — AB-393 adds a second,
    // non-crash reason the same upper bound can be inexact, rather than
    // introducing a new failure mode. Recomputing the intent's `count`
    // to reflect ONLY candidates not yet known to be protected would
    // require re-running every remaining candidate's `'delete'`-phase
    // check BEFORE writing the intent — reopening the exact
    // listing-vs-delete staleness window this issue exists to close for
    // whichever candidates are checked early, and adding a second
    // `protectRunId` call for every one of them. `detail.count` on the
    // recovered `audit.pruned` record remains an upper bound on records
    // REMOVED, never a claim that a still-present, still-protected
    // record was deleted — no audit record is ever incorrectly deleted
    // by this residual, only the recovered SUMMARY's own count can read
    // high.
    // Cleared once THIS pass's own summary write below lands, whether
    // that summary reports a full or partial `prunedCount`.
    await kv.set(PRUNE_INTENT_KEY, JSON.stringify({ count: candidates.length, cutoffMs }));

    // Only NOW, after the watermark durably reflects every sequence this
    // pass is about to remove, actually delete the qualifying records.
    //
    // AB-388 (Codex review, PR #597, "Record successful deletions when a
    // later delete fails"): if `kv.delete()` rejects partway through (a
    // later candidate, after one or more earlier deletions already
    // committed), the loop below stops immediately rather than continuing
    // past a failure the caller needs to know about — but `deleteError`
    // is captured, not rethrown yet, so the summary write further down
    // still runs and records the PARTIAL `prunedCount` that actually
    // committed. Without this, those already-deleted records would be
    // permanently gone with no `audit.pruned` evidence naming them, and a
    // retry would only see the remaining keys — no future summary could
    // reconstruct what this pass actually removed.
    //
    // AB-388 (Codex review, PR #597, "Renew or fence the prune lease"):
    // also renewed periodically DURING a large delete loop — the same
    // TTL-refresh rationale as the renewal above, for a pass whose delete
    // phase alone is long enough to approach the lease's TTL.
    //
    // AB-393 (Codex review, PR #600, "Renew the lease while skipping
    // protected candidates" / "Renew the prune lease before deleting
    // after async checks"): renewal below is keyed off ELAPSED TIME since
    // the last successful renewal (`lastLeaseRenewalAtMs`, seeded above,
    // before this loop), not a candidate count and not `prunedCount`. Two
    // independent gaps a count-based check left open: (1) a run of
    // candidates the `'delete'`-phase `protectRunId` re-check APPROVES
    // (skipped, never deleted) never advanced a `prunedCount`-keyed
    // counter at all, so a long stretch of skips could run past the
    // lease's TTL completely undetected; (2) even counting every
    // candidate PROCESSED (deleted or skipped), a fixed-count interval
    // says nothing about wall-clock time — a single slow `protectRunId`
    // call (network-backed `refreshRetainedRunOwnerIds`, or many merely
    // adequate ones) can burn the entire TTL well before candidate 200.
    // Checking elapsed time directly closes both: it doesn't matter how
    // many candidates were examined or how many were deleted, only how
    // long it has actually been since the lease was last confirmed held.
    // Renewed at a THIRD of the TTL (`RENEW_INTERVAL_MS`, declared above
    // — hoisted, AB-391, Codex P2 review finding PR #601, so
    // `reconcileOrphanedDedupeMarkers` can share the same interval), not
    // the whole TTL, so a check that fires right at the boundary still
    // leaves real margin before the lease could actually expire.
    let prunedCount = 0;
    let deleteError: Error | undefined;
    // AB-393 (Codex review, PR #600, "Preserve the successor's intent
    // after losing the lease"): distinct from `deleteError` — a plain
    // `kv.delete()` failure (the `catch` block below) means THIS pass
    // still legitimately holds the lease (nothing here contested it), so
    // clearing `PRUNE_INTENT_KEY` afterward is still correct. Losing the
    // LEASE ITSELF mid-delete is different: by the time this pass's own
    // post-loop cleanup runs, another Bureau instance may have already
    // acquired the now-available lease, reconciled (and cleared) this
    // pass's orphaned intent, and written its OWN fresh intent for its
    // OWN, still-in-progress pass. This pass's unconditional
    // `kv.delete(PRUNE_INTENT_KEY)` cannot tell the difference between
    // "my own intent, safe to clear" and "a successor's intent I have no
    // business touching" — so `leaseLost` gates that cleanup below,
    // skipping it entirely rather than guessing.
    let leaseLost = false;
    for (const candidate of candidates) {
      try {
        // AB-393: the listing phase above judged this candidate against
        // the retained-owner set as it stood WHEN THIS KEY WAS LISTED —
        // for a large trail, the delete loop can reach this candidate a
        // meaningful time later, during which a durable event that makes
        // this run newly retained (a concurrent `deleteRun()` appending
        // its own retained `run.removed`, for example) can land. Re-check
        // `protectRunId` here, `'delete'`-phase, immediately before the
        // delete that would otherwise remove this run's earlier audit
        // records, so that race is closed rather than only narrowed.
        // `'delete'`-phase calls are the ONLY ones this pass's predicate
        // (see `create-bureau.ts`'s `pruneAuditTrail`) ever refreshes
        // against `refreshRetainedRunOwnerIds` for — bounded to one
        // refresh call per SURVIVING candidate, never one per candidate
        // examined during listing (Codex review, PR #600, "Avoid
        // replaying the feed for every unprotected audit record"; see
        // this option's own doc comment on `AuditTrail.prune` for why).
        const stillProtected = await protectRunId?.(candidate.runId, 'delete');

        // AB-393 (Codex review, PR #600, "Renew the prune lease before
        // deleting after async checks"): checked HERE — immediately
        // AFTER the (potentially slow) async `protectRunId` call above
        // settles, but BEFORE the `kv.delete()` below — never after a
        // delete already committed. A pass that lost its lease while
        // `protectRunId` was resolving must never proceed to delete on
        // an expired lease just because the check that would have caught
        // it was scheduled for "after this delete" instead of "before
        // it."
        if (
          leaseToken !== undefined &&
          runtime.clock.now() - lastLeaseRenewalAtMs >= RENEW_INTERVAL_MS
        ) {
          if (!(await renewPruneLease(leaseToken))) {
            // AB-388 (Codex review, PR #597, "Abort pruning when lease
            // renewal loses its CAS"): treated exactly like a
            // `kv.delete()` failure below — stop deleting further
            // candidates immediately, but still let the partial summary
            // write (further down) record what THIS pass already
            // committed before another instance took over the lease.
            deleteError = new Error(
              'Aborting audit-trail prune pass: lost the prune lease mid-delete',
            );
            leaseLost = true;
            break;
          }
          lastLeaseRenewalAtMs = runtime.clock.now();
        }

        if (!stillProtected) {
          await kv.delete(candidate.key);
          prunedCount += 1;
        }
      } catch (error: unknown) {
        // Normalized to a real `Error` here (never re-thrown as `unknown`)
        // so the eventual `throw deleteError` below satisfies
        // `@typescript-eslint/only-throw-error` — the ORIGINAL cause is
        // still preserved via `Error.cause`, not lost.
        deleteError = error instanceof Error ? error : new Error(serializeUnknownError(error));
        break;
      }
    }

    // See `reconcileOrphanedDedupeMarkers`'s own doc comment above — called
    // again here (not just from the early-return branch) so a marker for a
    // record THIS pass's own delete loop just removed is also caught. Only
    // when the delete loop above did not already lose the lease — that
    // failure already stops this pass; running reconciliation against a
    // lease this pass no longer holds would just risk the same collision
    // its own renewal exists to prevent.
    if (deleteError === undefined && !(await reconcileOrphanedDedupeMarkers())) {
      // AB-391 (Codex P2 review finding, PR #601, "Renew the prune lease
      // during marker reconciliation"): mirrors the delete loop's own
      // "Abort pruning when lease renewal loses its CAS" handling
      // (AB-388, Codex review, PR #597) — the watermark and any deletions
      // already committed stay durable; only the summary write below is
      // skipped this pass, exactly as a lost lease mid-delete-loop does.
      deleteError = new Error(
        'Aborting audit-trail prune pass: lost the prune lease during dedupe-marker reconciliation',
      );
    }

    // AB-388 (Codex review, PR #597, "Skip summaries when no deletion
    // committed"): if the very FIRST candidate's `kv.delete()` rejects,
    // `prunedCount` stays `0` — this must be treated the same as the
    // "nothing qualified" early return above and write no summary. A
    // zero-progress pass under automatic maintenance (e.g. a persistent
    // delete-path outage) must not add a fresh zero-count `audit.pruned`
    // record on every tick while retaining every original record — that
    // violates the documented "a pass that prunes nothing writes no
    // summary" guarantee and would itself grow the trail unboundedly. The
    // delete failure is still surfaced via the `throw` below either way;
    // only the summary write is skipped.
    if (prunedCount > 0) {
      // Out-of-band, through the same shared-sequence-counter path every
      // other manual write in this file uses — this record's own
      // `sequence` is allocated from the SAME counter `computeInitialAuditSequence`
      // seeded, so it never collides with a surviving or future record.
      // Attributed to a synthetic, non-run owner (mirrors the
      // `schedule:<id>`/`session:<id>` convention above) since a retention
      // pass belongs to no single run.
      //
      // AB-388 (Codex review, PR #597, "Give prune summaries
      // cross-instance-unique keys"): the owner also embeds THIS pass's
      // own `leaseToken` — two `AuditTrail` instances over the same
      // shared store can each start their own local `sequence` counter
      // from the same value (e.g. both booting before either has ever
      // written), so a bare constant owner risks two SEQUENTIAL passes
      // (never concurrent ones — the lease already prevents that)
      // producing the identical encoded key at the same millisecond, with
      // the later summary silently overwriting the earlier one.
      // `leaseToken` (`runtime.identifiers.next(...)`) is unique per
      // pass, closing that gap the same way `encodeKey`'s own doc comment
      // already relies on a unique `runId` to guarantee global uniqueness.
      //
      // `bypassAbortCheck` (Codex review PR #597, "Finish the prune summary
      // after shutdown begins"): this pass was already admitted (passed the
      // `signal?.aborted` check above) before starting — if `shutdown()`
      // aborts the shared signal while the deletions above were still
      // running, this summary write must still land; the deletions already
      // happened, so losing the summary would report success with no
      // corresponding audit evidence. `strict` (Codex review PR #597,
      // "Propagate failures to persist the prune summary") makes a write
      // failure here reject this pass, rather than the best-effort swallow
      // every other out-of-band caller relies on — reporting success after
      // permanently deleting records without the promised evidence would be
      // worse than surfacing the failure to whatever called `prune()`.
      await writeOutOfBandRecord(
        {
          runId:
            leaseToken !== undefined
              ? `bureau:audit-retention:${leaseToken}`
              : 'bureau:audit-retention',
          type: 'audit.pruned',
          detail: {
            count: prunedCount,
            cutoffMs,
            ...(deleteError !== undefined ? { partial: true } : {}),
          },
        },
        { strict: true, bypassAbortCheck: true },
      );
    }

    // AB-388 (Codex review, PR #597, "Commit deletion summaries atomically
    // with deletions"): reaching this line means either the summary above
    // was durably written, or there was nothing to summarize
    // (`prunedCount === 0`) — either way THIS pass's own outcome is now
    // fully accounted for, so the intent recorded before the delete loop
    // no longer needs recovering. A `strict` `writeOutOfBandRecord`
    // failure above throws out of this function before reaching here,
    // deliberately leaving the intent in place for the NEXT pass's
    // `reconcileOrphanedPruneIntent` to recover.
    //
    // ACCEPTED RESIDUAL (Codex review, PR #597, "Make prune-summary
    // recovery idempotent"): unlike `reconcileOrphanedPruneIntent`'s own
    // summary-write-plus-clear (made atomic via `conditionalBatch` for
    // exactly this reason), this `kv.delete()` is a SEPARATE call from the
    // `writeOutOfBandRecord` above it — a crash (or a rejected delete)
    // between the two would leave this intent behind even though its
    // summary already landed, and the next pass's own reconciliation
    // would then emit ONE duplicate `audit.pruned` record for it. Left
    // as-is rather than rewritten onto the same raw `conditionalBatch`
    // primitive: that write's `strict`/`bypassAbortCheck` behavior and its
    // `activeWrites` tracking are exercised by several existing tests
    // (this pass's shutdown-race and summary-failure-propagation
    // coverage), and this window is narrower than the recovery path's own
    // — no listing/decoding/deleting happens between this summary write
    // succeeding and this line, unlike the gap between a crash mid-delete-
    // loop and a LATER pass's reconciliation. A future fix that also
    // closes this specific window should extend the SAME idempotency
    // guarantee here, not silently duplicate the accepted-residual pattern
    // without documenting it, consistent with this file's existing
    // residuals (see `pruneAuditTrail`'s own cross-process write-race
    // doc comment in `create-bureau.ts`).
    //
    // AB-393 (Codex review, PR #600, "Preserve the successor's intent
    // after losing the lease"): skipped entirely when `leaseLost` — by
    // the time this line runs, a DIFFERENT Bureau instance may have
    // already acquired the lease this pass just lost, reconciled (and
    // cleared) THIS pass's own orphaned intent on its own, and written
    // its OWN fresh `PRUNE_INTENT_KEY` for its OWN in-progress pass. This
    // pass has no CAS-guarded way to tell "still my own intent" from "a
    // successor's intent" from here (unlike `reconcileOrphanedPruneIntent`,
    // which reads and re-checks the raw value before clearing it) — so
    // rather than risk erasing a successor's real, in-progress intent
    // (which would leave THAT successor's own eventual deletions
    // unrecoverable if it later crashes before its own summary write),
    // this pass simply leaves `PRUNE_INTENT_KEY` untouched and lets
    // whoever legitimately owns it — this pass's own next attempt, or the
    // successor's own pass — account for it normally.
    if (!leaseLost) {
      await kv.delete(PRUNE_INTENT_KEY);
    }

    // Surfaced only AFTER the partial summary above has been durably
    // written — a caller (`pruneAuditTrail`'s `maintain`
    // wrapper) still learns the pass did not fully complete, but the
    // records it DID remove are never silently unaccounted for.
    if (deleteError !== undefined) {
      throw deleteError;
    }

    return { prunedCount, cutoffMs };
  }

  return {
    async record(entry: {
      runId: string;
      type: string;
      detail: unknown;
      principal?: string;
      timestampMs?: number | undefined;
      dedupeKey?: string | undefined;
      strict?: boolean | undefined;
    }): Promise<void> {
      await writeOutOfBandRecord(entry, {
        timestampMs: entry.timestampMs,
        dedupeKey: entry.dedupeKey,
        ...(entry.strict === true ? { strict: true } : {}),
      });
    },

    recordOnce(entry: {
      runId: string;
      type: string;
      detail: unknown;
      principal?: string;
      dedupeKey: string;
    }): Promise<boolean> {
      return writeOutOfBandRecord(entry, { dedupeKey: entry.dedupeKey });
    },

    prune(
      cutoffMs: number,
      pruneOptions?: {
        protectRunId?:
          ((runId: string, phase: 'listing' | 'delete') => boolean | Promise<boolean>) | undefined;
      },
    ): Promise<AuditPruneResult | undefined> {
      // AB-388 (Codex review, PR #597, "Serialize concurrent audit-pruning
      // passes"): chained onto the shared queue (declared above, outside
      // this returned object) so this call only starts once every
      // previously queued pass has settled. `prunePassQueue` is always
      // reassigned through its own `.catch(() => undefined)` below, so it
      // never itself rejects — a single `onFulfilled` handler is enough,
      // no `onRejected` branch would ever run.
      const scheduled = prunePassQueue.then(() =>
        runPrunePass(cutoffMs, pruneOptions?.protectRunId),
      );
      // Keep the queue alive even when this pass rejects (a strict
      // summary-write failure) — a future call must still run rather than
      // being stuck forever behind a permanently-rejected link. This
      // catch is on a SEPARATE derived promise from `scheduled`, which is
      // what the caller actually awaits and sees the rejection through.
      prunePassQueue = scheduled.catch(() => undefined);
      return scheduled;
    },

    async redact(runIds: ReadonlySet<string>): Promise<number> {
      if (!kv || runIds.size === 0) return 0;
      // The terminal entries of a run that just ended are written after its terminal event, so
      // the writes in flight for these runs are awaited first, as `query({ runId })` does.
      for (const runId of runIds) {
        const owned = activeWritesByRunId.get(runId);
        if (owned && owned.size > 0) await Promise.allSettled(owned);
      }
      let rewritten = 0;
      for (const key of await kv.list(PREFIX)) {
        const candidate = parsePruneCandidateFromKey(key);
        if (candidate === undefined || !runIds.has(candidate.runId)) continue;
        // Read, rewritten only if the text is still what was read: an entry another pass pruned
        // is not written back, and one another process redacted first is left as it is.
        const text = await kv.get(key);
        if (text === null) continue;
        let record: unknown;
        try {
          record = JSON.parse(text);
        } catch {
          continue;
        }
        if (!isPrunableAuditRecordShape(record) || record.runId !== candidate.runId) continue;
        const detail: unknown = Reflect.get(record, 'detail');
        const redactedDetail = redactAuditDetail(record.type, detail);
        // A fixed point: an entry already redacted, or one that holds no text, is left as it is.
        if (JSON.stringify(redactedDetail) === JSON.stringify(detail)) continue;
        const redacted = { ...record, detail: redactedDetail };
        const committed = await kv.conditionalBatch(
          [{ key, expectedValue: text }],
          [{ type: 'set', key, value: JSON.stringify(redacted) }],
        );
        if (committed) rewritten += 1;
      }
      return rewritten;
    },

    async query(options: AuditQueryOptions = {}): Promise<AuditRecord[]> {
      if (!kv) return [];

      const { since, runId, type, filter, limit = 500, after, before, select = 'oldest' } = options;

      // AB-228 (Codex P2 review findings, PR #566: "Wait for schedule audit
      // writes before returning success", then "Avoid blocking every audit
      // query on unrelated writes"): every out-of-band write
      // (`writeOutOfBandRecord`, backing the schedule-definition and
      // session-deletion listeners) is fire-and-forget from its
      // dispatching caller's perspective — `pauseSchedule`/
      // `resumeSchedule`/`cancelSchedule`/`deleteSession` all return as
      // soon as the synchronous event dispatch completes, not once the
      // underlying `kv.set` actually commits. A `TextValueStore` whose
      // `set()` resolves asynchronously (the controllable-KV test helper
      // demonstrates this is a real, supported shape, not a hypothetical
      // one) can then have a query immediately following a successful
      // schedule transition or session deletion observe no record at all,
      // even though the write is genuinely in flight.
      //
      // The first cut of this fix drained the ENTIRE `activeWrites` set —
      // correct for read-your-writes, but it made any one unrelated stalled
      // write (a different run, a slow backend) hang every OTHER
      // `query()` call too, including the gateway's public
      // `GET /api/v1/audit` endpoint. Scoped instead: when the caller
      // filters by `runId` (which every schedule/session caller chasing
      // read-your-writes for ITS OWN just-issued write does — schedules and
      // deletions are recorded under the synthetic `schedule:<id>`/
      // `session:<id>` owner), only that owner's own in-flight writes are
      // awaited — a snapshot, not a loop until empty, so this can't
      // livelock under continuous writes to the same owner. `trackWrite`
      // registers synchronously inside the listener, so anything a
      // caller's own synchronous dispatch triggered is already present by
      // the time that caller's `await` reaches here. A query with no
      // `runId` filter (a broad scan) does not wait on anything — it has
      // no single owner to scope the wait to, and waiting on every writer
      // in the process would reopen the exact unrelated-write hang this
      // fix closes.
      if (runId !== undefined) {
        const owned = activeWritesByRunId.get(runId);
        if (owned && owned.size > 0) {
          await Promise.allSettled(owned);
        }
      }

      // List all audit keys under the prefix, then filter. For large logs a
      // range-prefix trick could narrow further (the timestamp is the first
      // segment after the prefix), but correctness-first: list all, filter in
      // memory. Suitable for per-run/per-session audit volumes.
      //
      // AB-370 (Codex P2 review finding, PR #594, "Sort keys before
      // stopping at the query limit"): `kv.list()`'s contract only
      // promises "the underlying storage's natural scan order" — NOT
      // lexicographic — so the early break below could otherwise select
      // an arbitrary `limit`-sized subset from a backend that doesn't
      // happen to return keys pre-sorted, rather than genuinely the
      // oldest matches. Sorting the keys here is in-memory string
      // comparison with no I/O (`kv.list` already materialized every key
      // into this array), and since `encodeKey` embeds
      // `<timestamp16>:<sequence>` right after the prefix, lexicographic
      // key order IS chronological order for SELECTION purposes — the
      // early break below can then safely stop at `limit` matches. The
      // explicit `sequence`-tiebreak sort further down still runs
      // afterward, over the (already limit-bounded) collected records, to
      // handle a same-millisecond tie precisely and a legacy
      // no-`sequence` record's `-1` mapping — this key sort alone is not
      // enough for that (a `sequence`'s decimal-digit WIDTH can vary,
      // e.g. a boot floor inherited from the old, much larger
      // `manualSequence` scheme, so `<sequence>` segments of different
      // lengths do not always compare correctly as plain strings).
      const unsortedKeys = await kv.list(PREFIX);
      const keys = unsortedKeys.toSorted();
      if (select === 'newest') keys.reverse();

      const records: AuditRecord[] = [];
      for (const key of keys) {
        // The key leads with its record's zero-padded timestamp, so a record that is earlier than
        // `after` is skipped without being read.
        if (after !== undefined && keyTimestampMilliseconds(key) < after.timestampMs) continue;
        if (before !== undefined && keyTimestampMilliseconds(key) > before.timestampMs) continue;
        const raw = await kv.get(key);
        if (!raw) continue;

        let decoded: unknown;
        try {
          decoded = JSON.parse(raw);
        } catch {
          continue;
        }

        // A syntactically valid JSON value that is not an `AuditRecord` at
        // all (`null`, a string, an array) must be skipped like any other
        // corrupt record — casting it straight to `AuditRecord` and reading
        // `.timestampMs`/`.runId` off it would THROW here and abort this
        // entire query at that one key, same failure class `prune()`'s own
        // decode had (AB-388, Codex review PR #597, "Validate decoded
        // records before pruning").
        if (!isPrunableAuditRecordShape(decoded)) continue;
        // `isPrunableAuditRecordShape` has already validated every field
        // this function reads (`timestampMs`, `runId`, `type`, `sequence`);
        // the remaining `AuditRecord` fields (`timestamp`, `detail`,
        // `principal`, `actionSequence`) are carried through unread and
        // untyped-checked here, same as before this validation existed.
        const record = decoded as AuditRecord;

        if (since !== undefined && record.timestampMs < since) continue;
        if (after !== undefined && !isAfterPosition(record, after)) continue;
        if (before !== undefined && isAfterPosition(record, before)) continue;
        if (before !== undefined && sameSortPosition(record, before)) continue;
        if (runId !== undefined && record.runId !== runId) continue;
        if (type !== undefined && record.type !== type) continue;
        if (filter !== undefined && !filter(record)) continue;

        records.push(record);

        // Apply the limit AFTER filtering so we count only records that match all
        // predicates. Stopping before filtering would cause the loop to break on
        // non-matching records and miss in-range entries later in the key scan.
        // AB-370 (Copilot review finding, PR #594): keeping this early break —
        // rather than scanning every matching key before ever truncating —
        // is what keeps this call's `kv.get`/`JSON.parse` cost bounded by
        // `limit` instead of by total audit history size, which matters for
        // the gateway's `GET /api/v1/audit` route calling `query({ limit })`
        // on every request.
        if (records.length >= limit) break;
      }

      // AB-370: explicit, timestamp-primary sort over the (already
      // limit-bounded) collected records, rather than trusting the KV
      // backend's raw key-scan order alone for the same-millisecond
      // tiebreak. `encodeKey` still embeds `sequence` in the key for
      // uniqueness (via the trailing `runId` tiebreak) and for backends
      // whose scan order already happens to be lexicographic, but this
      // sort is what actually GUARANTEES "sequence breaks a timestamp tie"
      // for every backend.
      //
      // Deliberately timestamp-first, sequence only as the tiebreak — NOT
      // sequence-first — so a query's order for two records that do NOT
      // share a millisecond never changes by this fix (this issue's own
      // rollback trigger). The shared counter only disambiguates a genuine
      // same-millisecond collision; it is not a replacement for the
      // timestamp as the primary ordering key.
      //
      // A record with no `sequence` (written before this field existed)
      // maps to `-1` for this comparison — NOT a `0`-returning special
      // case (Codex P2 review finding, PR #594: a comparator that returns
      // `0` for any pair involving an undefined `sequence` is not
      // transitive — A vs legacy and legacy vs B can both compare "equal"
      // even when A and B themselves compare unequal, and `Array.sort` is
      // only required to produce the claimed order for a genuinely
      // transitive comparator; some engines' sort algorithms can leave a
      // non-transitive comparator's inputs in their original scan order
      // instead). `-1` sorts a sequence-less record before every real
      // `sequence` (which is always `>= 0`) within the same millisecond —
      // a reasonable default (older code wrote it, before this field
      // existed) — while keeping the comparator a genuine, transitive
      // total order: two sequence-less records both map to `-1` and
      // compare equal to each other, exactly as intended.
      records.sort((a, b) => {
        if (a.timestampMs !== b.timestampMs) return a.timestampMs - b.timestampMs;
        return (a.sequence ?? -1) - (b.sequence ?? -1);
      });

      return records;
    },

    async dispose(): Promise<void> {
      bureau.removeEventListener('action', listener);
      bureau.removeEventListener('run.guardrail', ownEventListener);
      bureau.removeEventListener('run.tripwire', ownEventListener);
      bureau.removeEventListener('hook-plan.failed', ownEventListener);
      bureau.removeEventListener('schedule.created', scheduleCreatedListener);
      bureau.removeEventListener('schedule.paused', scheduleTransitionListener);
      bureau.removeEventListener('schedule.resumed', scheduleTransitionListener);
      bureau.removeEventListener('schedule.cancelled', scheduleTransitionListener);
      bureau.removeEventListener('session.deleted', sessionDeletedListener);
      bureau.removeEventListener('schedule.missed', scheduleMissedListener);
      // Await every write already in flight (AB-207) — `kv.set` has no
      // cancellation hook, so there is nothing for the owner-issued `signal`
      // to bound here beyond refusing new writes (above); a write already
      // started runs to completion and `dispose()` waits for it.
      await Promise.allSettled(activeWrites);
      // AB-388 (Codex review, PR #597, "Await manual pruning before storage
      // teardown"): `activeWrites` only tracks individual `kv.set` calls —
      // a `prune()` pass's `kv.list()`/`kv.delete()` sequence and its
      // watermark write are NOT writes tracked there until the very last
      // summary write starts. `prunePassQueue` (declared below, closed over
      // here) resolves only once every `prune()` call ever chained onto it
      // — including one still in flight right now — has settled, so
      // awaiting it here (in addition to `activeWrites` above) means a
      // caller reaching `bureau.auditTrail.prune()` directly, with no
      // `maintain()` in between, is also fully drained before
      // this trail is disposed. No `.catch()` needed here: `prunePassQueue`
      // is always reassigned through its OWN `.catch(() => undefined)`
      // inside `prune()` below, so the reference closed over here can
      // never itself reject.
      await prunePassQueue;
    },
  };
}
