/**
 * Resuming a run: the `resume` entries of a `RunAgentInput`, applied as one
 * authorized command.
 *
 * A resume is a new command, never an in-place change to a request the model
 * provider is serving: it resolves the reviews its entries answer, then opens a
 * new AG-UI stream. What the stream attaches to depends on the reviews' kinds.
 * A human wait parks the native run, so answering it signals the same run, and
 * the stream attaches to that run. A tool approval does not park the run (the
 * run settles and the approved tool runs out of band), so answering it ends in a
 * new native run started from the updated conversation, and the stream is that
 * run's. When the policy gates an approved call again, the review stays pending
 * under the same id with its round incremented and no run starts: the stream
 * re-emits the interrupt on the old run.
 *
 * The command is recorded in a command ledger before anything is resolved, keyed
 * by the caller, the thread, and the sorted `[id, round]` pairs of the interrupts it
 * answers (a JSON array, so no id can collide with another), with a digest of each entry's status and payload. Because a resume
 * must answer every interrupt pending on the run, that list identifies the
 * command without a client request id, so a client that mints a new `runId` per
 * retry is still idempotent. An exact retry attaches to the run the first attempt
 * named and touches no review; the same key with different answers is a
 * `RESUME_CONFLICT`; the round makes a resume after a supersession a new command.
 *
 * Several processes can share one store, so nothing here rests on state in one of
 * them. A resume is applied under a lease on its command and a lease on its
 * thread (`ag-ui-lease.ts`), both renewed before each step that cannot be taken
 * back; a process that finds the command's lease held is told it is in progress,
 * and takes over a command whose lease has expired, applying again what the dead
 * attempt did not. What a lease cannot fence is a tool that outlives it. Inside one
 * process Armorer's single-use approval binding stops it running twice, but that
 * binding lives in the process's memory, so across processes only the ledger's
 * compare-and-swap on the exact entry and the idempotent run-creation request id
 * hold (one entry, one run): a tool that outlives its lease can run twice, a
 * documented residual.
 *
 * @module ag-ui-resume
 */

import { type Event, EventType, type ResumeEntry } from '@ag-ui/core';
import type { RuntimeServices } from '@lostgradient/lifecycle';
import { buildSignalContinuationInput, renderSignalContinuation } from '@lostgradient/operative';
import {
  createCommandLedger,
  BureauLedgerConflictError,
  canonicalJson,
  digestCommandPayload,
} from '../command-ledger.ts';
import type { CommandLedger, CommandLedgerIdentity } from '../command-ledger.ts';
import { wasCanceled } from '../canceled-approvals.ts';
import { readContextTombstone } from '../context-tombstone.ts';
import { isApprovalDecisionSurface } from '../approval-decision-metadata.ts';
import { isApproval } from '../approval-authority.ts';
import { ApprovalOutcomeNotWrittenError, ReviewRoundChangedError } from '../bureau-errors.ts';
import { humanWaitAnswerRowIdentifier, humanWaitDenialPayload } from '../human-wait-signal.ts';
import type { PendingReview, ResolveReviewInput, BureauReviews } from '../bureau-types/reviews.ts';
import type { BureauContexts } from '../bureau-types/contexts.ts';
import type { BureauTasks } from '../bureau-types/tasks.ts';
import type { Bureau, BureauInternals } from '../bureau-types/facade.ts';
import {
  answerFromText,
  formatReviewAnswerIssues,
  validateReviewAnswer,
} from '../review-answer.ts';
import {
  gateSecretAnswer,
  secretFieldsOfReview,
  secretReferenceForm,
  secretReferenceFormOfInput,
} from '../secret-answers.ts';
import { type AgUiResumePayload, interruptKey, roundOfEntry } from './ag-ui-interrupts.ts';
import {
  RESUME_ATTEMPT_FAILED_MESSAGES,
  RESUME_ATTEMPT_STILL_GOING_MESSAGES,
  RESUME_ROUND_CHANGED_MESSAGE,
} from './ag-ui-resume-messages.ts';
import { type AgUiLeases, releaseQuietly } from './ag-ui-lease.ts';
import type { AnswerRow } from './ag-ui-messages.ts';
import { readSessionOwnedBy } from './ag-ui-session-owner.ts';
import { eventsResponse } from './ag-ui-sink.ts';
import type { AgUiA2uiDeclaration } from './ag-ui-surface-source.ts';
import {
  interruptibleReviews,
  openRunStream,
  replayCall,
  runIsGoing,
  type AgUiStreamEnvironment,
} from './ag-ui-stream.ts';
import {
  type AgUiErrorCode,
  BUREAU_METADATA_KEY,
  stamp,
  TOOL_GRANT_SETTLED_EVENT_NAME,
  type ToolGrantSettledAnnouncement,
} from './ag-ui-vocabulary.ts';
import { mayReadPolicy } from './bureau-reviews-operations.ts';
import type { OwnerAccessPredicate } from './owner-predicate.ts';
import { getOwn } from 'conversationalist';
import {
  ContinuationOutcomeNotWrittenError,
  startChatContinuation,
} from './review-continuation.ts';

/** The version of the resume command's contract the ledger keys on. */
export const AG_UI_OPERATION_VERSION = 'bureau.ag-ui.v1';

type Principal = Parameters<OwnerAccessPredicate>[0]['principal'];

/** What a claimed resume records, so a retry knows which run its stream is. */
type ResumeClaim = { readonly threadId: string };
type ClaimedEntry = Parameters<CommandLedger<ResumeClaim, ResumeResult>['release']>[0];
type ResumeResult = {
  /** The native run the resume continued (a human wait) or created (a tool approval), or the old run when the policy gated again. */
  readonly runId: string;
  readonly mode: 'continued' | 'created' | 'superseded';
  readonly outcomes: ReadonlyArray<{
    readonly interruptId: string;
    readonly outcome: string;
    /** COR-1990: set when the entry asked to remember the tool: whether the grant was stored with the decision. */
    readonly remembered?: boolean;
    /** COR-1990: set with `remembered`: whether the tool's next ask in the chat will be skipped. */
    readonly loosened?: boolean;
  }>;
  /** Set when a retry found the earlier attempt's effect already in place and finished it. */
  readonly recovered?: true;
  /** Set when this attempt took over a command another attempt had begun, so a `no-op` outcome is that attempt's work. */
  readonly takenOver?: true;
};

/** What a resume came to: an answer to stream, with whether this attempt is the one that applied it. */
type Settled = { readonly result: ResumeResult; readonly applied: boolean };

type Refusal = { readonly code: AgUiErrorCode; readonly message: string };

export type ResumeBureau = {
  readonly tasks: Pick<BureauTasks, 'detail' | 'receipt' | 'start'>;
} & {
  readonly reviews: Pick<BureauReviews, 'get' | 'list' | 'pendingOf' | 'resolve'>;
} & {
  readonly contexts: Pick<BureauContexts, 'get'>;
} & {
  readonly internals: Pick<
    BureauInternals,
    'approvals' | 'kv' | 'reviewPolicy' | 'reviewedProvenance' | 'runStarter' | 'taskRegistry'
  > & {
    readonly taskContinuations?: Pick<BureauInternals['taskContinuations'], 'runAfter'> | undefined;
  };
} & Pick<Bureau, 'displayClock'>;

export type ResumeContext = {
  readonly bureau: ResumeBureau;
  readonly environment: AgUiStreamEnvironment;
  readonly runtime: Pick<RuntimeServices, 'clock' | 'identifiers'>;
  readonly mayWrite: (principal: Principal, resourceOwner: string | undefined) => boolean;
  /** The durable leases a start's admission and this command are fenced by. */
  readonly leases: AgUiLeases;
  readonly ownerOfReview: (reviewId: string) => Promise<string | undefined>;
  readonly refuse: (code: AgUiErrorCode, message: string) => Response;
};

export type ResumeRequest = {
  readonly threadId: string;
  readonly runId: string;
  readonly agentName: string;
  readonly entries: ReadonlyArray<ResumeEntry>;
  readonly principal: Principal;
  readonly owner: string;
  /** Set when the client opted into A2UI surface events (COR-837). */
  readonly a2ui?: AgUiA2uiDeclaration | undefined;
  /**
   * The owner of the thread's session when the caller may read the thread, by the predicate the
   * attach route uses (its owner, or `bureau.tasks:read`), or `undefined` when it may not. A
   * caller who may only write answers a human wait and is told no more than that the answer was
   * applied. The owner is the one the decision was made on, and the stream reads the thread and
   * the run only as that owner's. Asked once, after the interrupts are decided.
   */
  readonly readableAs: () => Promise<string | undefined>;
};

const CANCELLED_REASON = 'cancelled by the client';

/** The fields a resume payload may hold, as the interrupt's `responseSchema` advertises (`additionalProperties: false`). */
const RESUME_PAYLOAD_KEYS = new Set([
  'decision',
  'reason',
  'arguments',
  'answer',
  'remember',
  'decisionSurface',
]);

function isPayload(value: unknown): value is AgUiResumePayload {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const payload = value as Record<string, unknown>;
  // COR-1920: a field the schema does not define is refused, so the digest covers only what is judged.
  if (Object.keys(payload).some((key) => !RESUME_PAYLOAD_KEYS.has(key))) return false;
  if (
    payload['decision'] !== 'approve' &&
    payload['decision'] !== 'deny' &&
    payload['decision'] !== 'reject'
  ) {
    return false;
  }
  if (payload['reason'] !== undefined && typeof payload['reason'] !== 'string') return false;
  // COR-1990: `remember` is a boolean, and `true` is the approval of a tool, so a deny or a reject
  // that asks for it is refused here rather than resolved without the grant it asked for.
  if (payload['remember'] !== undefined && typeof payload['remember'] !== 'boolean') return false;
  if (payload['remember'] === true && payload['decision'] !== 'approve') return false;
  // COR-2292: where the person decided is one of a closed set, spelled exactly; any other value is
  // refused rather than recorded as unknown.
  if (
    payload['decisionSurface'] !== undefined &&
    !isApprovalDecisionSurface(payload['decisionSurface'])
  ) {
    return false;
  }
  if (payload['decision'] === 'reject') {
    return typeof payload['reason'] === 'string' && payload['reason'].trim() !== '';
  }
  return true;
}

/**
 * How one entry is resolved: the call `reviews.resolve` takes. A tool approval's entry that names the
 * round it was made on is fenced on it, so a review gated again since is not decided (COR-1714).
 */
function resolutionFor(
  entry: ResumeEntry,
  review: PendingReview,
  owner: string,
): ResolveReviewInput {
  const round = review.kind === 'tool-approval' ? roundOfEntry(entry) : undefined;
  const fence = typeof round === 'number' ? { round } : {};
  if (entry.status === 'cancelled') {
    return {
      id: review.id,
      decision: 'deny',
      principal: owner,
      reason: CANCELLED_REASON,
      ...fence,
    };
  }
  const payload = entry.payload as AgUiResumePayload;
  // The note rides every decision, an approval's included: the person's own words belong in the
  // audit trail and the conversation row whichever way they decided, and a reject's is required.
  const note = payload.reason === undefined ? {} : { reason: payload.reason };
  const base = {
    id: review.id,
    decision: payload.decision,
    principal: owner,
    ...note,
    ...fence,
  } as const;
  if (payload.decision === 'approve') {
    if (review.kind === 'tool-approval') {
      // COR-1990: the grant joins the chat in the same commit as the decision, so the continuation
      // the resume starts already holds it. Only `true` is forwarded: `false` is the same as absent.
      const withGrant = payload.remember === true ? { ...base, remember: true as const } : base;
      const withSurface = withDecisionSurface(withGrant, payload);
      return Object.prototype.hasOwnProperty.call(payload, 'arguments')
        ? { ...withSurface, arguments: payload.arguments }
        : withSurface;
    }
    return { ...base, payload: payload.answer };
  }
  return review.kind === 'tool-approval' ? withDecisionSurface(base, payload) : base;
}

/**
 * COR-2292 — `input` with the surface the payload names, which a tool approval records with its
 * decision as display provenance. A payload that names none leaves the surface unknown.
 */
function withDecisionSurface<Input extends ResolveReviewInput>(
  input: Input,
  payload: AgUiResumePayload,
): Input {
  return payload.decisionSurface === undefined
    ? input
    : { ...input, decisionSurface: payload.decisionSurface };
}

export function createResume(context: ResumeContext) {
  const { bureau, environment, runtime } = context;
  /** The time an event is stamped with; the command ledger keeps the runtime's own clock. */
  const shownNow = (): number => (bureau.displayClock ?? runtime.clock).now();
  const ledger: CommandLedger<ResumeClaim, ResumeResult> = createCommandLedger({
    kv: bureau.internals.kv!,
    keyPrefix: 'command-ledger:ag-ui-resume:v1',
    clock: runtime.clock,
    nextConflictId: () => runtime.identifiers.next('ag-ui-resume-conflict'),
  });
  /** Attempts this process is still settling, by command key, so a duplicate joins them. */
  const inFlight = new Map<
    string,
    { readonly digest: string; readonly work: Promise<Refusal | Settled> }
  >();

  /**
   * What a caller who may write but not read is told: its answer was applied, and nothing of
   * the thread or the run. Only the ids the caller supplied, and the end of the command.
   */
  function acknowledgement(request: ResumeRequest): Response {
    const stampContext = { now: shownNow };
    return eventsResponse([
      stamp(
        { type: EventType.RUN_STARTED, threadId: request.threadId, runId: request.runId },
        stampContext,
        { durable: false },
      ),
      stamp(
        {
          type: EventType.RUN_FINISHED,
          threadId: request.threadId,
          runId: request.runId,
          outcome: { type: 'success' },
        },
        stampContext,
        { durable: false },
      ),
    ]);
  }

  /**
   * The `bureau.tool-grant-settled` events of a resume (COR-1990): one for each tool approval it
   * applied that asked to remember, read from the command's recorded outcomes, so an exact retry
   * sends the same event again (a client tells it by `interruptId`). A superseded approval stored no
   * grant and a no-op was another attempt's, so neither sends one; a recovered command recorded no
   * outcomes, so it sends none either, a residual of taking over an attempt that died.
   */
  function grantEventsOf(
    request: ResumeRequest,
    reviews: ReadonlyMap<string, PendingReview>,
    result: ResumeResult,
  ): Event[] {
    const stampContext = {
      nativeRunId: result.runId,
      sessionId: request.threadId,
      now: shownNow,
    };
    return result.outcomes.flatMap((outcome) => {
      const review = reviews.get(outcome.interruptId);
      if (
        outcome.outcome !== 'applied' ||
        outcome.remembered === undefined ||
        review?.kind !== 'tool-approval'
      ) {
        return [];
      }
      const value: ToolGrantSettledAnnouncement = {
        interruptId: review.id,
        toolCallId: review.approval.callId,
        toolName: review.approval.toolName,
        runId: review.runId,
        remembered: outcome.remembered,
        loosened: outcome.remembered && outcome.loosened === true,
      };
      return [
        stamp(
          { type: EventType.CUSTOM, name: TOOL_GRANT_SETTLED_EVENT_NAME, value },
          stampContext,
          { durable: false },
        ),
      ];
    });
  }

  /**
   * The stream for a resume that has an answer. A run the resume just created is
   * the client's to read from its first event, behind a replay of the call it
   * approved; any other stream, a retry's included, attaches to the run as it
   * stands. Either opens with the grants the resume settled, ahead of the replayed call.
   */
  function streamFor(
    request: ResumeRequest,
    readableAs: string | undefined,
    result: ResumeResult,
    reviews: ReadonlyMap<string, PendingReview>,
    fresh?: {
      readonly prelude?: () => Event[];
      readonly answerRows?: ReadonlyArray<AnswerRow>;
    },
  ): Response {
    if (readableAs === undefined) return acknowledgement(request);
    const started = fresh?.prelude !== undefined;
    const granted = result.outcomes.some((outcome) => outcome.remembered !== undefined);
    return openRunStream(environment, {
      threadId: request.threadId,
      runId: request.runId,
      nativeRunId: result.runId,
      owner: readableAs,
      // The caller's own owner is `request.owner`; `readableAs` is the owner of the thread it reads.
      viewerIsOwner: request.owner === readableAs,
      readsPlan: () => environment.readsPlan(request.principal),
      reader: request.principal,
      replay: started ? 'beginning' : 'open-step',
      messagesSnapshot: !started,
      ...(!granted && fresh?.prelude === undefined
        ? {}
        : {
            preludeEvents: () => [
              ...grantEventsOf(request, reviews, result),
              ...(fresh?.prelude?.() ?? []),
            ],
          }),
      ...(fresh?.answerRows === undefined ? {} : { answerRows: fresh.answerRows }),
      answered: request.entries.map((entry) => entry.interruptId),
      ...(request.a2ui === undefined ? {} : { a2ui: request.a2ui }),
    });
  }

  /**
   * The reviews of a run a client can be asked to answer now. A run this process holds, or whose
   * reviews it lists, answers from that state; a run another process holds answers from durable
   * state, where only a human wait it is parked on is pending (COR-1580).
   */
  async function interruptibleReviewsOf(runId: string): Promise<PendingReview[]> {
    const local = interruptibleReviews(bureau, runId);
    if (local.length > 0 || bureau.tasks.detail(runId) !== undefined) return local;
    return bureau.reviews.pendingOf(runId);
  }

  /**
   * The user rows a human's answers append to the run's conversation, as the
   * continuation will hold them: the id the park gives each (its review id carries
   * the ordinal the run names the row by) and the text the run renders. The run
   * appends them itself when it wakes; this says what they will be, so the stream
   * that resumed it can show them first. `delivered` says which entries' answers
   * this attempt or an attempt it took over put on the signal.
   */
  function answerRowsOf(
    request: ResumeRequest,
    reviews: ReadonlyMap<string, PendingReview>,
    delivered: (entry: ResumeEntry) => boolean,
  ): AnswerRow[] {
    const rows: AnswerRow[] = [];
    for (const entry of request.entries) {
      const review = reviews.get(entry.interruptId);
      if (review?.kind !== 'human-wait' || !delivered(entry)) continue;
      const id = humanWaitAnswerRowIdentifier(review);
      if (id === undefined) continue;
      const resolution = resolutionFor(entry, review, request.owner);
      // COR-1920: the row shows each secret as the reference the run was given, as the run's own
      // conversation does: a value the schema read is in its reference form, and text a retry
      // carries (read without the schema) is read the way the command's digest reads it.
      const fields = secretFieldsOfReview(review);
      const answer =
        fields.length === 0
          ? resolution.payload
          : typeof resolution.payload === 'string' && !fields.includes('')
            ? secretReferenceFormOfInput(resolution.payload, fields, review.id)
            : secretReferenceForm(resolution.payload, fields, review.id);
      const payload =
        resolution.decision === 'approve'
          ? answer
          : humanWaitDenialPayload(resolution.decision, resolution.reason);
      rows.push({
        id,
        content: renderSignalContinuation(
          buildSignalContinuationInput(review.signalName, payload, runtime.clock.nowISO()),
        ),
      });
    }
    return rows;
  }

  /** Whether `BureauOptions.approvalAuthority`, when the Bureau has one, lets `principal` decide. */
  async function mayDecideApproval(review: PendingReview, principal: Principal): Promise<boolean> {
    try {
      await bureau.internals.approvals?.assertMayDecide(
        { id: review.id, reviewer: principal },
        review,
      );
      return true;
    } catch {
      return false;
    }
  }

  async function resume(received: ResumeRequest): Promise<Response> {
    const { threadId, owner, entries } = received;

    // 1. What the entries say, and whether the caller may answer them. Nothing
    //    here depends on whether a review is still pending, so a retry of a resume
    //    that already took effect gets the same answers it did.
    if (new Set(entries.map((entry) => entry.interruptId)).size !== entries.length) {
      return context.refuse('INVALID_INPUT', 'A resume must answer each interrupt once');
    }
    for (const entry of entries) {
      if (entry.status === 'resolved' && !isPayload(entry.payload)) {
        return context.refuse(
          'INVALID_INPUT',
          'A resolved entry needs a payload with a decision (and a reason, to reject); "remember" is a boolean, and true only to approve',
        );
      }
      if (roundOfEntry(entry) === null) {
        return context.refuse(
          'INVALID_INPUT',
          `The round an entry names in its metadata ("${BUREAU_METADATA_KEY}") must be a non-negative integer`,
        );
      }
    }
    // COR-1986: a deleted chat is not resumed, and that is told before any review is looked up. A
    // delete purges the chat's review records, so past this point every interrupt of it reads as
    // one that does not exist. The tombstone is permanent and written before anything is removed,
    // so a read that finds it needs no lease; the read under the thread's lease in `settle` is the
    // one a delete cannot interleave with, and decides whatever this one did not see.
    const deletedEarly = await deletedThreadRefusal(threadId, owner);
    if (deletedEarly !== undefined) return context.refuse(deletedEarly.code, deletedEarly.message);
    const reviews = new Map<string, PendingReview>();
    const sessionAgentNames = new Map<string, Promise<string | undefined>>();
    const sessionAgent = (reviewOwner: string | undefined): Promise<string | undefined> => {
      if (reviewOwner === undefined) return Promise.resolve(undefined);
      // The session is the review's owner's own. A session that cannot be read, or that another
      // owner created under the same id, names no agent, so the route is refused as an
      // interrupt that does not exist there rather than throwing out of the resume.
      let agentName = sessionAgentNames.get(reviewOwner);
      if (agentName === undefined) {
        agentName = readSessionOwnedBy(bureau, threadId, reviewOwner)
          .then((session) => session?.agentName)
          .catch(() => undefined);
        sessionAgentNames.set(reviewOwner, agentName);
      }
      return agentName;
    };
    for (const entry of entries) {
      const review = await bureau.reviews.get(entry.interruptId);
      const reviewOwner =
        review === undefined ? undefined : await context.ownerOfReview(entry.interruptId);
      // An approval is the owner's alone: it authorizes a tool or a child to act, so a write
      // scope that lets an operator answer a human's question does not reach it, and
      // `approvalAuthority` may keep it from the owner's own key. The refusal is the one a
      // missing interrupt gets, and nothing has been resolved yet.
      const mayAnswer =
        review !== undefined && isApproval(review)
          ? reviewOwner !== undefined &&
            reviewOwner === owner &&
            (await mayDecideApproval(review, received.principal))
          : context.mayWrite(received.principal, reviewOwner);
      // An approval of a run that is still going has not been offered: the run has not
      // stored its conversation, so the outcome could not be written into it. It is
      // answered once the run has settled, and until then it is not found.
      const notYetOffered =
        review?.kind === 'tool-approval' &&
        review.status === 'pending' &&
        runIsGoing(bureau, review.runId);
      // The continuation is the agent's that raised the interrupt: it runs under that
      // agent's route, so a resume through another agent's route is refused as
      // an interrupt that does not exist there, and nothing is resolved.
      // A review with no agent recorded (one read back after a restart) is the session's;
      // with neither, nothing says which agent's it is, so no route is let through.
      const raisedBy =
        review === undefined ? undefined : (review.agentName ?? (await sessionAgent(reviewOwner)));
      const otherAgents = review !== undefined && raisedBy !== received.agentName;
      if (
        review === undefined ||
        review.sessionId !== threadId ||
        !mayAnswer ||
        notYetOffered ||
        otherAgents
      ) {
        // A delete that began after the read above has purged the review: the tombstone it wrote
        // first is told as such, not as an interrupt that does not exist.
        if (review === undefined) {
          const deletedMeanwhile = await deletedThreadRefusal(threadId, owner);
          if (deletedMeanwhile !== undefined) {
            return context.refuse(deletedMeanwhile.code, deletedMeanwhile.message);
          }
        }
        return context.refuse(
          'INTERRUPT_NOT_FOUND',
          `Interrupt "${entry.interruptId}" was not found`,
        );
      }
      // An approval gated again since the client showed it keeps its id and advances its round,
      // so an entry made on the round before is not an answer to it. Asked only once the caller
      // may answer the review, so the refusal says nothing to a caller who may not (COR-1714).
      const round = roundOfEntry(entry);
      if (review.kind === 'tool-approval' && round !== undefined && round !== review.round) {
        return context.refuse('REVIEW_ROUND_CHANGED', RESUME_ROUND_CHANGED_MESSAGE);
      }
      reviews.set(entry.interruptId, review);
    }

    // An approval of a question that has a schema carries an answer that satisfies it (COR-1804).
    // Checked here, with the same function the core of `reviews.resolve` uses, so a bad answer is
    // refused before the command is claimed and before any entry of the resume is applied: a
    // resume of several interrupts is all-or-nothing in what it refuses, never half applied. A
    // client that can only type (the chat) sends the answer as text, which is read as the value
    // the schema asks for (`answerFromText`); the value is what is delivered. The command's
    // digest covers the entries as received, not as converted: a retry of a resume that
    // has completed reads its review without the schema (the audit record omits it), so it could
    // not convert, and the two attempts must still be the same command.
    // COR-1920: a payload carries only what its interrupt's kind defines (a question's `answer`, an
    // approval's `arguments`), so nothing is digested that no check judged.
    for (const entry of entries) {
      const review = reviews.get(entry.interruptId);
      const payload = entry.payload as AgUiResumePayload | undefined;
      if (entry.status !== 'resolved' || payload === undefined || review === undefined) continue;
      // COR-1990: a human wait takes neither `arguments` nor `remember`, a tool approval no `answer`.
      // COR-2292: only a tool approval records where it was decided.
      const foreign =
        review.kind === 'human-wait' ? ['arguments', 'remember', 'decisionSurface'] : ['answer'];
      for (const key of foreign) {
        if (Object.hasOwn(payload, key)) {
          return context.refuse(
            'INVALID_INPUT',
            `The answer to interrupt "${entry.interruptId}" carries "${key}", which its kind does not take`,
          );
        }
      }
    }
    const fitted: ResumeEntry[] = [];
    for (const entry of entries) {
      const review = reviews.get(entry.interruptId);
      const payload = entry.payload as AgUiResumePayload;
      if (
        entry.status !== 'resolved' ||
        review?.kind !== 'human-wait' ||
        payload.decision !== 'approve' ||
        review.inputSchema === undefined
      ) {
        fitted.push(entry);
        continue;
      }
      const answer =
        typeof payload.answer === 'string'
          ? answerFromText(review.inputSchema, payload.answer)
          : payload.answer;
      const issues = validateReviewAnswer(review.inputSchema, answer);
      if (issues.length > 0) {
        return context.refuse(
          'INVALID_INPUT',
          `The answer to interrupt "${entry.interruptId}" does not fit its question: ${formatReviewAnswerIssues(issues)}`,
        );
      }
      fitted.push(
        answer === payload.answer ? entry : { ...entry, payload: { ...payload, answer } },
      );
    }
    const request = fitted.every((entry, index) => entry === entries[index])
      ? received
      : { ...received, entries: fitted };

    // 2. The command: its key and its digest.
    const identity: CommandLedgerIdentity = {
      callerId: owner,
      target: `ag-ui:resume:${threadId}`,
      requestId: interruptKey([...reviews.values()]),
      operationVersion: AG_UI_OPERATION_VERSION,
    };
    // The shared gate (COR-1920): each entry names the one interrupt it answers, and this path
    // seals for it, so it passes; it is asked here so that every answer path asks it before writing.
    for (const entry of entries) {
      await gateSecretAnswer({
        candidates: [entry.interruptId],
        read: async (reviewId) => reviews.get(reviewId),
        seals: true,
      });
    }
    // COR-1920: the answer to a question that asks for a secret is digested in reference form, read
    // from the fields its review marks secret (which a closed review still names), so a retry
    // digests alike and no digest of a secret's plaintext is kept.
    // COR-2292: where a decision was made is provenance, not part of the decision, so it is left out
    // of the digest: the same decision resumed from another surface is the same command, and the
    // first attempt's surface stands.
    const digestedPayload = (entry: ResumeEntry): unknown => {
      if (entry.status !== 'resolved') return null;
      const review = reviews.get(entry.interruptId);
      const fields = review?.kind === 'human-wait' ? secretFieldsOfReview(review) : [];
      const { decisionSurface: _surface, ...payload } = entry.payload as AgUiResumePayload;
      if (review === undefined || fields.length === 0 || payload.answer === undefined) {
        return payload;
      }
      return { ...payload, answer: secretReferenceFormOfInput(payload.answer, fields, review.id) };
    };
    const digest = digestCommandPayload({
      entries: canonicalJson(
        entries
          .map((entry) => ({
            interruptId: entry.interruptId,
            status: entry.status,
            payload: digestedPayload(entry),
          }))
          .toSorted((left, right) => (left.interruptId < right.interruptId ? -1 : 1)),
      ),
    });
    const key = `${identity.callerId}\u0000${identity.target}\u0000${identity.requestId}`;

    // An attempt this process is settling: an exact retry gets that attempt's answer,
    // and the same interrupts answered differently are a conflict, not a join (the
    // other answer must not take effect on the strength of this one's request).
    const running = inFlight.get(key);
    if (running !== undefined) {
      if (running.digest !== digest) {
        return context.refuse(
          'RESUME_CONFLICT',
          'These interrupts were already answered differently',
        );
      }
      const answered = await running.work;
      if ('code' in answered) return context.refuse(answered.code, answered.message);
      return streamForRetry(request, await request.readableAs(), reviews, answered.result);
    }
    const work = settle(request, reviews, identity, digest, key);
    inFlight.set(key, { digest, work });
    try {
      const outcome = await work;
      if ('code' in outcome) return context.refuse(outcome.code, outcome.message);
      return await streamForSettled(request, await request.readableAs(), reviews, outcome);
    } finally {
      inFlight.delete(key);
    }
  }

  /** Whether an attempt, or an attempt it took over, put an entry's answer to work. */
  function deliveredBy(result: ResumeResult): (entry: ResumeEntry) => boolean {
    return (entry) =>
      result.recovered === true ||
      result.outcomes.some(
        (outcome) =>
          outcome.interruptId === entry.interruptId &&
          (outcome.outcome === 'applied' ||
            (result.takenOver === true && outcome.outcome === 'no-op')),
      );
  }

  /**
   * The stream of a retry, which attaches to the run as it stands: one that joined the attempt
   * applying the answer, or found its command already completed. Such a stream can open before the
   * run has appended its answer row, so it carries the rows the command's recorded result names,
   * as the stream of the attempt itself does (the snapshot never adds a row the conversation holds).
   */
  function streamForRetry(
    request: ResumeRequest,
    readableAs: string | undefined,
    reviews: ReadonlyMap<string, PendingReview>,
    result: ResumeResult,
  ): Response {
    if (result.mode !== 'continued') return streamFor(request, readableAs, result, reviews);
    return streamFor(request, readableAs, result, reviews, {
      answerRows: answerRowsOf(request, reviews, deliveredBy(result)),
    });
  }

  /** The stream of an answer: a fresh one gets what the client has not seen, any other attaches to the run as it stands. */
  async function streamForSettled(
    request: ResumeRequest,
    readableAs: string | undefined,
    reviews: ReadonlyMap<string, PendingReview>,
    { result, applied }: Settled,
  ): Promise<Response> {
    if (!applied) return streamForRetry(request, readableAs, reviews, result);
    const delivered = deliveredBy(result);
    if (result.mode === 'continued') {
      return streamFor(request, readableAs, result, reviews, {
        answerRows: answerRowsOf(request, reviews, delivered),
      });
    }
    if (result.mode !== 'created' || result.recovered === true)
      return streamFor(request, readableAs, result, reviews);
    // The prelude replays rows of the conversation to the reader, so it reads the session as the
    // owner the reader was authorized on, and a caller who may not read gets no rows at all.
    const session =
      readableAs === undefined
        ? undefined
        : await readSessionOwnedBy(bureau, request.threadId, readableAs);
    const executed = executedArguments(request, reviews, delivered);
    return streamFor(request, readableAs, result, reviews, {
      prelude: () =>
        [...reviews.values()].flatMap((review) =>
          review.kind === 'tool-approval'
            ? replayCall(
                session?.conversationHistory,
                review.approval.callId,
                {
                  nativeRunId: result.runId,
                  sessionId: request.threadId,
                  now: shownNow,
                },
                executed.get(review.approval.callId),
              )
            : [],
        ),
    });
  }

  /**
   * The arguments each approved call was run with, by call id, for the calls whose
   * approval overrode them: the conversation holds the call as the model proposed it,
   * and the client is shown the call that ran.
   */
  function executedArguments(
    request: ResumeRequest,
    reviews: ReadonlyMap<string, PendingReview>,
    delivered: (entry: ResumeEntry) => boolean,
  ): Map<string, { readonly arguments: unknown }> {
    const executed = new Map<string, { readonly arguments: unknown }>();
    for (const entry of request.entries) {
      const review = reviews.get(entry.interruptId);
      if (review?.kind !== 'tool-approval' || !delivered(entry)) continue;
      const resolution = resolutionFor(entry, review, request.owner);
      if (resolution.decision === 'approve' && 'arguments' in resolution) {
        executed.set(review.approval.callId, { arguments: resolution.arguments });
      }
    }
    return executed;
  }

  /**
   * The refusal for a thread that was deleted (COR-1986): `THREAD_DELETED` for its owner of
   * record, `THREAD_NOT_FOUND` for anyone else or a record that cannot be read, and `THREAD_BUSY`
   * when the store fails, like a session that cannot be read.
   */
  async function deletedThreadRefusal(
    threadId: string,
    owner: string,
  ): Promise<Refusal | undefined> {
    let tombstone: Awaited<ReturnType<typeof readContextTombstone>>;
    try {
      tombstone = await readContextTombstone(bureau.internals.kv!, threadId);
    } catch {
      return { code: 'THREAD_BUSY', message: `Thread "${threadId}" has a run in progress` };
    }
    if (tombstone === undefined) return undefined;
    return tombstone !== 'unreadable' && tombstone.owner === owner
      ? { code: 'THREAD_DELETED', message: `Thread "${threadId}" was deleted` }
      : { code: 'THREAD_NOT_FOUND', message: `Thread "${threadId}" was not found` };
  }

  /**
   * Takes the command's lease, claims it in the ledger, and applies it under the
   * thread's lease: the one place a resume does anything. A command whose lease
   * another attempt holds is in progress, and one the ledger already completed is
   * its recorded answer.
   */
  async function settle(
    request: ResumeRequest,
    reviews: ReadonlyMap<string, PendingReview>,
    identity: CommandLedgerIdentity,
    digest: string,
    key: string,
  ): Promise<Refusal | Settled> {
    const { threadId } = request;
    // Entries past their retention window go when the next resume comes, as the
    // run-creation ledger's do on the Bureau's own maintenance pass.
    await ledger.prune().catch(() => undefined);
    const commandLease = await context.leases.acquire('resume', key);
    if (commandLease === undefined) {
      const stored = await ledger.read(identity).catch(() => undefined);
      if (stored?.state === 'completed' && stored.payloadDigest === digest) {
        return { result: stored.result, applied: false };
      }
      return {
        code: 'RUN_FAILED',
        message: RESUME_ATTEMPT_STILL_GOING_MESSAGES.stillBeingApplied,
      };
    }
    try {
      let claim;
      try {
        claim = await ledger.claim(identity, digest, { threadId });
      } catch (error) {
        if (error instanceof BureauLedgerConflictError) {
          return {
            code: 'RESUME_CONFLICT',
            message: 'These interrupts were already answered differently',
          };
        }
        throw error;
      }
      const held = claim.entry;
      if (held.state === 'completed') return { result: held.result, applied: false };

      // A resume creates a run on the thread, so it is admitted the way a start is.
      const threadLease = await context.leases.acquire('thread', threadId);
      if (threadLease === undefined) {
        if (claim.outcome === 'claimed') await ledger.release(held).catch(() => false);
        return { code: 'THREAD_BUSY', message: `Thread "${threadId}" has a run in progress` };
      }
      try {
        // COR-1986: a deleted chat is not resumed. Read under the thread's lease, before the
        // command is applied, and the claim this attempt made is given back, as for a busy thread.
        const refused = await deletedThreadRefusal(threadId, request.owner);
        if (refused !== undefined) {
          if (claim.outcome === 'claimed') await ledger.release(held).catch(() => false);
          return refused;
        }
        const holds = async (): Promise<boolean> =>
          (await commandLease.renew()) && (await threadLease.renew());
        const outcome =
          claim.outcome === 'claimed'
            ? await apply(request, reviews, held, false, holds)
            : await takeOver(request, reviews, held, identity, digest, holds);
        return 'code' in outcome ? outcome : { result: outcome, applied: true };
      } finally {
        await releaseQuietly(threadLease);
      }
    } finally {
      await releaseQuietly(commandLease);
    }
  }

  /**
   * A pending entry whose lease has expired, or is free: its attempt is dead or
   * finished without saying so, and which the answered reviews say. While any is
   * still pending the attempt did not finish, so the entry is released, claimed
   * afresh, and applied again (a review resolved twice is refused by the Bureau,
   * so nothing runs twice). Once every one is resolved the attempt applied them
   * and died before it said so: the run that continues from them is found (or
   * started, under the request id that makes starting it idempotent) and the
   * entry completed.
   */
  async function takeOver(
    request: ResumeRequest,
    reviews: ReadonlyMap<string, PendingReview>,
    entry: ClaimedEntry,
    identity: CommandLedgerIdentity,
    digest: string,
    holds: () => Promise<boolean>,
  ): Promise<ResumeResult | Refusal> {
    const answered = [...reviews.values()];
    const interruptible = await interruptibleReviewsOf(answered[0]!.runId);
    const stillPending = new Set(interruptible.map((review) => review.id));
    for (const review of bureau.reviews.list()) stillPending.add(review.id);
    if (answered.some((review) => stillPending.has(review.id))) {
      const released = await ledger.release(entry);
      const retaken = released
        ? await ledger.claim(identity, digest, { threadId: request.threadId })
        : undefined;
      if (retaken?.outcome === 'claimed')
        return apply(request, reviews, retaken.entry, true, holds);
      return {
        code: 'RUN_FAILED',
        message: RESUME_ATTEMPT_STILL_GOING_MESSAGES.inProgress,
      };
    }
    if (!(await holds())) return LEASE_LOST;
    const toolApprovals = answered.some((review) => review.kind === 'tool-approval');
    let result: ResumeResult;
    if (
      toolApprovals &&
      !approvesTool(request.entries, reviews) &&
      !(await conversationAnswerable(request.threadId, request.owner))
    ) {
      // Every tool approval was refused and no run can start from the conversation, as
      // when the attempt that died first saw it: the refusals are written, the command is
      // complete, and the settled run is shown.
      result = { runId: answered[0]!.runId, mode: 'superseded', outcomes: [], recovered: true };
    } else if (toolApprovals) {
      let created: string;
      try {
        created = await continuationRun(request, reviews);
      } catch (error) {
        await ledger.release(entry).catch(() => false);
        return error instanceof ContinuationOutcomeNotWrittenError
          ? OUTCOME_NOT_WRITTEN
          : CONTINUATION_NOT_STARTED;
      }
      result = { runId: created, mode: 'created', outcomes: [], recovered: true };
    } else {
      result = { runId: answered[0]!.runId, mode: 'continued', outcomes: [], recovered: true };
    }
    return completed(entry, result);
  }

  /** Records the answer. A completion that cannot be recorded does not undo what it records: the answer is still streamed. */
  async function completed(entry: ClaimedEntry, result: ResumeResult): Promise<ResumeResult> {
    await ledger.complete(entry, result).catch(() => undefined);
    return result;
  }

  /**
   * The run that continues from resolved approvals (`review-continuation.ts`). Its command id is
   * the decided run's, the one `bureau.reviews.resolve` continues under too, so asking twice, or a
   * decision made in Reviews racing this resume, starts one. It starts from the conversation as it
   * stands, so it is refused while that conversation still shows any call this resume answered as
   * waiting on approval: the run would be asked the same question again. The run of an A2A task is
   * continued by the Bureau itself, as that task, so this follows the run it starts.
   */
  async function continuationRun(
    request: ResumeRequest,
    reviews: ReadonlyMap<string, PendingReview>,
  ): Promise<string> {
    const approvals = [...reviews.values()].filter((review) => review.kind === 'tool-approval');
    const decidedRunId = approvals[0]!.runId;
    const { taskRegistry, taskContinuations } = bureau.internals;
    const decidedRun = await taskRegistry.record(decidedRunId);
    const a2aTask = decidedRun?.a2aTask;
    if (a2aTask !== undefined && taskContinuations !== undefined) {
      const next = await taskContinuations.runAfter(request.threadId, a2aTask, decidedRunId);
      if (next === undefined) throw new Error('The run that continues the task has not started.');
      return next;
    }
    // A tool approval is the owner's alone, so the session is the caller's own.
    const session = await readSessionOwnedBy(bureau, request.threadId, request.owner);
    if (session !== undefined && wasCanceled(session.metadata, decidedRunId, decidedRun))
      throw new Error('The run was canceled while the call was going.');
    const startedBy = await bureau.internals.runStarter(decidedRunId);
    return startChatContinuation(bureau, {
      sessionId: request.threadId,
      runId: decidedRunId,
      agentName: request.agentName,
      owner: request.owner,
      startedBy,
      callIds: approvals.map((review) => review.approval.callId),
    });
  }

  /** Whether any entry approves a tool call: the one answer that runs a tool. */
  function approvesTool(
    entries: ReadonlyArray<ResumeEntry>,
    reviews: ReadonlyMap<string, PendingReview>,
  ): boolean {
    return entries.some(
      (entry) =>
        reviews.get(entry.interruptId)?.kind === 'tool-approval' &&
        entry.status === 'resolved' &&
        (entry.payload as AgUiResumePayload).decision === 'approve',
    );
  }

  /** Whether a run can start from the thread's conversation: it ends in a user or tool-result row, as `tasks.start` requires of `{ continue: true }`. */
  async function conversationAnswerable(threadId: string, owner: string): Promise<boolean> {
    // Only a tool approval asks this, and a tool approval is the owner's alone.
    const session = await readSessionOwnedBy(bureau, threadId, owner);
    const history = session?.conversationHistory;
    const last = history?.ids.at(-1);
    const role =
      last === undefined || history === undefined
        ? undefined
        : getOwn(history.messages, last)?.role;
    return role === 'user' || role === 'tool-result';
  }

  async function apply(
    request: ResumeRequest,
    reviews: ReadonlyMap<string, PendingReview>,
    pendingEntry: ClaimedEntry,
    takeover: boolean,
    holds: () => Promise<boolean>,
  ): Promise<ResumeResult | Refusal> {
    const { entries } = request;
    const refuse = async (code: AgUiErrorCode, message: string): Promise<Refusal> => {
      await ledger.release(pendingEntry);
      return { code, message };
    };
    /** Why `review` takes no answer: that a cancel closed it is told to who may read it. */
    const goneMessage = async (review: PendingReview): Promise<string> =>
      review.status === 'canceled' &&
      (await mayReadPolicy(bureau.internals, request.principal, review))
        ? `Interrupt "${review.id}" was closed when its run was canceled`
        : `Interrupt "${review.id}" was not found`;

    // The reviews of the run these answers belong to that a client can be asked
    // to answer now, all of which a resume must answer.
    const runIds = new Set([...reviews.values()].map((review) => review.runId));
    if (runIds.size !== 1) {
      return refuse('INVALID_INPUT', 'A resume must answer the interrupts of one run');
    }
    const [runId] = runIds;
    const pending = await interruptibleReviewsOf(runId!);
    const pendingIds = new Set(pending.map((review) => review.id));

    const unaddressed = pending.filter(
      (review) => !entries.some((entry) => entry.interruptId === review.id),
    );
    if (unaddressed.length > 0) {
      return refuse(
        'INTERRUPTS_UNADDRESSED',
        `The resume leaves interrupts unanswered: ${unaddressed.map((review) => review.id).join(', ')}`,
      );
    }
    for (const entry of entries) {
      // A cancelled answer to what is no longer pending is a no-op; a resolved one is not an answer to anything,
      // unless an earlier attempt at this very resume is what resolved it.
      if (!takeover && !pendingIds.has(entry.interruptId) && entry.status === 'resolved') {
        return refuse('INTERRUPT_NOT_FOUND', await goneMessage(reviews.get(entry.interruptId)!));
      }
    }

    // Approving a tool approval runs the tool, and the run that continues from it
    // starts from the conversation as it stands. If no run can start from that
    // conversation, nothing is approved: the tool must not run to a dead end. A cancel,
    // a deny, or a reject runs no tool, so it always resolves; with no run to start it
    // writes the refusal as the outcome, completes the command with no run, and frees
    // the thread, which is the only way out of that state through this mount.
    const hasToolApproval = entries.some(
      (entry) => reviews.get(entry.interruptId)?.kind === 'tool-approval',
    );
    const canContinue = hasToolApproval
      ? await conversationAnswerable(request.threadId, request.owner)
      : true;
    if (!canContinue && approvesTool(entries, reviews)) {
      return refuse('CONTINUATION_UNAVAILABLE', CONTINUATION_UNAVAILABLE_MESSAGE);
    }

    const outcomes: Array<{
      interruptId: string;
      outcome: string;
      remembered?: boolean;
      loosened?: boolean;
    }> = [];
    let continued = false;
    let executed = false;
    let superseded = false;
    let failures = 0;
    let leaseLost = false;
    let notWritten: ApprovalOutcomeNotWrittenError | undefined;
    let roundChanged = false;
    /** The approval a cancel closed on another host before this one could answer it. */
    let closed: PendingReview | undefined;
    for (const entry of entries) {
      const review = reviews.get(entry.interruptId)!;
      if (!pendingIds.has(entry.interruptId)) {
        outcomes.push({ interruptId: entry.interruptId, outcome: 'no-op' });
        continue;
      }
      // Nothing below can be taken back, so it is not begun without the leases.
      if (!(await holds())) {
        leaseLost = true;
        break;
      }
      try {
        const resolved = await bureau.reviews.resolve({
          ...resolutionFor(entry, review, request.owner),
          // An approval a review policy protects is decided through `bureau.reviews.resolve`, which
          // shows the reviewer what the policy says; without a reviewer it is refused here.
          ...(bureau.internals.reviewPolicy?.matches(review) === true
            ? {}
            : { reviewer: request.principal }),
        });
        outcomes.push({
          interruptId: entry.interruptId,
          outcome: resolved.superseded === true ? 'superseded' : 'applied',
          // COR-1990: what the grant came to, kept in the command's result so a retry re-sends it.
          ...(resolved.remembered === undefined
            ? {}
            : { remembered: resolved.remembered, loosened: resolved.loosened === true }),
        });
        if (resolved.superseded === true) superseded = true;
        else if (review.kind === 'tool-approval') executed = true;
        else continued = true;
      } catch (error) {
        // Another resolver won, or the review changed: the pending set decides what the stream shows.
        failures += 1;
        if (error instanceof ApprovalOutcomeNotWrittenError) notWritten = error;
        // Gated again between the read above and this decision: the fence refused it.
        if (error instanceof ReviewRoundChangedError) roundChanged = true;
        if (entry.status === 'resolved') {
          const now = await bureau.reviews.get(entry.interruptId);
          if (now?.status === 'canceled') closed = now;
        }
        outcomes.push({
          interruptId: entry.interruptId,
          outcome: error instanceof Error ? error.name : 'failed',
        });
      }
    }

    // The entry is left as it is: another attempt holds the command now. A lease
    // lost while the last call ran means what it did may have been done twice over.
    if (leaseLost || !(await holds())) return LEASE_LOST;
    if (notWritten !== undefined) {
      // The approval was decided and its tool ran, but the conversation still shows
      // it as pending, so a run that continued from it would be asked the same
      // question again. No run starts; the failure is told to the client.
      return refuse('RUN_FAILED', OUTCOME_NOT_WRITTEN.message);
    }
    const appliedAny = continued || executed || superseded;
    if (closed !== undefined && !appliedAny) {
      return refuse('INTERRUPT_NOT_FOUND', await goneMessage(closed));
    }
    if (failures > 0) {
      // A review that could not be resolved is still pending: continuing, or
      // recording the command as done, would strand it. Nothing applied means
      // the command can start over; a part applied means the entry stays, and
      // the retry that takes it over applies the rest.
      const addressed = new Set(entries.map((entry) => entry.interruptId));
      const stranded = [...bureau.reviews.list(), ...(await interruptibleReviewsOf(runId!))].some(
        (review) => review.runId === runId && addressed.has(review.id),
      );
      if (stranded) {
        if (!appliedAny) {
          return roundChanged
            ? refuse('REVIEW_ROUND_CHANGED', RESUME_ROUND_CHANGED_MESSAGE)
            : refuse('RUN_FAILED', RESUME_ATTEMPT_FAILED_MESSAGES.answersNotApplied);
        }
        return {
          code: 'RUN_FAILED',
          message: RESUME_ATTEMPT_FAILED_MESSAGES.someAnswersNotApplied,
        };
      }
    }

    const takenOver = takeover ? { takenOver: true as const } : {};
    if (continued) {
      return completed(pendingEntry, { runId: runId!, mode: 'continued', outcomes, ...takenOver });
    }
    if (executed && !superseded && !canContinue) {
      // No tool approval was approved (an approve is refused above when no run can start
      // from the conversation, a takeover's included): the denials are written, the command
      // is complete, and the settled run is shown.
      return completed(pendingEntry, { runId: runId!, mode: 'superseded', outcomes, ...takenOver });
    }
    if (executed && !superseded) {
      // The conversation now ends in the executed results, so a run with no new
      // message starts from them. Its request id is the decided run's
      // (`review-continuation.ts`), so a retry that finds the claim after a
      // restart, or a decision in Reviews that settled the run, finds the run too.
      if (!(await holds())) return LEASE_LOST;
      let created;
      try {
        created = await continuationRun(request, reviews);
      } catch (error) {
        // The approvals are resolved, so a retry of this resume finds nothing pending.
        // The thread is not stuck: a start with a new message continues from the
        // conversation as it stands.
        return error instanceof ContinuationOutcomeNotWrittenError
          ? refuse('RUN_FAILED', OUTCOME_NOT_WRITTEN.message)
          : refuse('RUN_FAILED', CONTINUATION_NOT_STARTED.message);
      }
      return completed(pendingEntry, { runId: created, mode: 'created', outcomes, ...takenOver });
    }
    return completed(pendingEntry, { runId: runId!, mode: 'superseded', outcomes, ...takenOver });
  }

  return resume;
}

const CONTINUATION_UNAVAILABLE_MESSAGE =
  'No run can continue from this thread’s conversation as it stands (it does not end in a user or tool-result message), so this approval cannot be approved. Deny or cancel it, which frees the thread; a new message is refused while it is pending';
const LEASE_LOST: Refusal = {
  code: 'RUN_FAILED',
  message: RESUME_ATTEMPT_STILL_GOING_MESSAGES.leaseLost,
};
const OUTCOME_NOT_WRITTEN: Refusal = {
  code: 'RUN_FAILED',
  message: RESUME_ATTEMPT_FAILED_MESSAGES.outcomeNotWritten,
};
const CONTINUATION_NOT_STARTED: Refusal = {
  code: 'RUN_FAILED',
  message: RESUME_ATTEMPT_FAILED_MESSAGES.continuationNotStarted,
};
