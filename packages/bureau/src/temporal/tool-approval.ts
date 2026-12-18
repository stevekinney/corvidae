/**
 * COR-3182: what holds a Temporal step's tool call for its owner's approval, and what settles the
 * owner's decision.
 *
 * A step whose call asks for approval returns normally, with the call's signed pending approval in
 * its result, and the Workflow holds it as a wait between steps. So a retry of that step never turns
 * the ask into a second request, the step records each ask in the Worker's saved-result store, and
 * a later attempt answers the same call with the recorded ask instead of asking again.
 *
 * A decision is settled by its own Activity, as Weft's `bureau.reviews.resolve` settles one: an
 * approval runs the call through `resumeApproval`, and a deny or reject revokes the approval and
 * writes an error result carrying the reason. Either outcome replaces the call's waiting row. The
 * approval's binding, in the Worker's cross-process approval state store, is consumed exactly once,
 * and a settlement claims the call, compared and set, before it runs it, so no other attempt runs
 * the call again: one that finds the claim, or loses it, takes the call to have run, whatever the
 * binding reads as. A repeat-safe tool's saved result answers it instead, and any other tool fails
 * with {@link APPROVAL_FAILURES.notRepeatable}.
 *
 * The ask record's and the settlement record's keys and encodings are persisted in a host's store,
 * so they are versioned and change only with a new version.
 *
 * @module tool-approval
 */

import { ApplicationFailure } from '@temporalio/client';
import {
  ApprovalBindingError,
  hasSignedApprovalState,
  namespacedKey,
  type AnyToolbox,
  type ApprovalStateStore,
  type JSONValue,
  type ToolCallInput,
  type ToolExecutionResult,
  type ToolRequestContext,
  type ToolResultCache,
} from 'armorer';
import {
  getOwn,
  materializeToolResultAsync,
  resolveToolResult,
  type ConversationHistory,
} from 'conversationalist';
import { TOOL_TIMING_METADATA_KEY, toJsonSafe } from '@lostgradient/operative';

import {
  approvalDecisionMetadata,
  decisionSurfaceField,
  isApprovalDecisionSurface,
} from '../approval-decision-metadata';
import { resumeRefusedBeforeExecution } from '../bureau-construction-support';
import { canonicalJson } from '../canonical-json';
import type { ApprovalSettlement, ApprovalSettlementRequest, HeldApproval } from './contract';
import { SAVED_RESULT_TTL_MILLISECONDS } from './contract';

/** The name an ask record carries where a saved result carries its tool's. */
const ASK_RECORD_NAME = 'bureau-temporal/step-ask';

/** The failure names a tool approval ends a step or a settlement with; none is retried. */
const APPROVAL_FAILURES = {
  /**
   * A call asked for approval, but the Worker could not sign it with an approval state store that
   * another Worker process can read, so no Worker could run it once approved. A settlement that
   * lands on such a Worker fails retryably under the same name.
   */
  unsigned: 'BUREAU_TOOL_APPROVAL_UNSIGNED',
  /** The approved call may have run in an earlier attempt, and its tool is not repeat-safe. */
  notRepeatable: 'BUREAU_APPROVED_CALL_NOT_REPEATABLE',
  /** The approved repeat-safe call ran in an earlier attempt and saved no result. */
  outcomeUnknown: 'BUREAU_APPROVED_CALL_OUTCOME_UNKNOWN',
} as const;

/** A call as a step's generation asked for it. */
interface AskedCall {
  readonly name: string;
  readonly arguments?: unknown;
}

/** The tool a call reaches, by its id, so a call named as a provider names it is the same call. */
function toolIdOf(toolbox: AnyToolbox | undefined, name: string): string {
  return toolbox?.getTool(name)?.id ?? name;
}

/** Where an ask is recorded: one record per Run, session step, call and its occurrence. */
function askRecordKey(
  tenant: string,
  executionId: string,
  step: number,
  call: string,
  occurrence: number,
): string {
  return canonicalJson([ASK_RECORD_NAME, 1, tenant, executionId, step, call, occurrence]);
}

/** What {@link createStepAskRecords} reads. */
export interface StepAskRecordOptions {
  readonly store: ToolResultCache;
  readonly tenant: string;
  readonly executionId: string;
  readonly step: number;
  /** The step's toolbox, which names the tool each call reaches. */
  readonly toolbox: AnyToolbox | undefined;
  readonly now?: () => number;
}

/** The asks a step's attempts recorded, by call and the call's occurrence among equal calls. */
export interface StepAskRecords {
  /** The ask an earlier attempt recorded for this call, if any. */
  read(call: AskedCall, occurrence: number): Promise<ToolExecutionResult | undefined>;
  /**
   * Records `asked` unless an earlier attempt recorded an ask for the call, and returns the ask
   * that holds: the first one recorded, which is the one the Run offers.
   */
  write(
    call: AskedCall,
    occurrence: number,
    asked: ToolExecutionResult,
  ): Promise<ToolExecutionResult>;
  /** The occurrence of `call` among the calls this attempt passed, from 0. */
  occurrence(call: AskedCall): number;
}

/**
 * The ask records of one step attempt. Each is a started entry claimed by compare-and-set, so the
 * first ask is never replaced, and it carries the ask's result as JSON in `inputDigest`,
 * the free field every store keeps on a started entry.
 */
export function createStepAskRecords({
  store,
  tenant,
  executionId,
  step,
  toolbox,
  now = Date.now,
}: StepAskRecordOptions): StepAskRecords {
  const keyOf = (call: AskedCall, occurrence: number) =>
    askRecordKey(
      tenant,
      executionId,
      step,
      canonicalJson([toolIdOf(toolbox, call.name), call.arguments ?? {}]),
      occurrence,
    );
  const decode = (entry: Awaited<ReturnType<ToolResultCache['getState']>>) => {
    if (
      entry?.status !== 'started' ||
      entry.toolName !== ASK_RECORD_NAME ||
      entry.inputDigest === undefined
    ) {
      return undefined;
    }
    try {
      return JSON.parse(entry.inputDigest) as ToolExecutionResult;
    } catch {
      return undefined;
    }
  };
  const seen = new Map<string, number>();
  return {
    async read(call, occurrence) {
      return decode(await store.getState(keyOf(call, occurrence)));
    },
    async write(call, occurrence, asked) {
      const { stream: _stream, ...settled } = asked;
      const claim = await store.claimStarted(
        keyOf(call, occurrence),
        {
          status: 'started',
          toolName: ASK_RECORD_NAME,
          startedAt: now(),
          ttl: SAVED_RESULT_TTL_MILLISECONDS,
          // In the ask's own key order, so the binding a later attempt answers with is the payload
          // the store issued, byte for byte, for a store that compares it as text.
          inputDigest: JSON.stringify(toJsonSafe(settled)),
        },
        SAVED_RESULT_TTL_MILLISECONDS,
      );
      return claim.outcome === 'claimed' ? asked : (decode(claim.entry) ?? asked);
    },
    occurrence(call) {
      const digest = canonicalJson([toolIdOf(toolbox, call.name), call.arguments ?? {}]);
      const next = seen.get(digest) ?? 0;
      seen.set(digest, next + 1);
      return next;
    },
  };
}

/** Whether a result is a call held for approval, rather than a call that ran or failed. */
export function isAsk(result: ToolExecutionResult): boolean {
  return result.outcome === 'action_required' && result.pendingApproval !== undefined;
}

/**
 * Whether an ask can be settled by any Worker process: the approval is signed and bound, and the
 * toolbox that asked keeps its binding in the Worker's approval state store, which another process
 * can read. A process-local store, the default for a toolbox given a secret and no store, cannot.
 */
export function isHeldApproval(
  result: ToolExecutionResult,
  toolbox: AnyToolbox | undefined,
  approvalStateStore: ApprovalStateStore | undefined,
): boolean {
  const approval = result.pendingApproval;
  return (
    approval?.approvalToken !== undefined &&
    approval.approvalBinding !== undefined &&
    approvalStateStore !== undefined &&
    toolbox !== undefined &&
    hasSignedApprovalState(toolbox, approvalStateStore)
  );
}

/** The failure a step ends with when a call asked for an approval no Worker could settle. */
export function unsignedApproval(toolName: string): ApplicationFailure {
  return ApplicationFailure.nonRetryable(
    `The call to "${toolName}" asked for approval, but the Worker cannot sign it with a ` +
      'cross-process approval state store.',
    APPROVAL_FAILURES.unsigned,
  );
}

/**
 * A settlement that landed on a Worker without the approval state store or the signed toolbox: it
 * ran nothing, so another attempt, perhaps on a Worker that has them, may settle it.
 */
export function unsettleableApproval(toolName: string): ApplicationFailure {
  return ApplicationFailure.retryable(
    `The decision on the call to "${toolName}" cannot be settled on a Worker without its ` +
      'cross-process approval state store.',
    APPROVAL_FAILURES.unsigned,
  );
}

/**
 * The step's toolbox with its asks recorded (COR-3182): a call an earlier attempt of the step held
 * for approval is answered with that attempt's ask, and never runs or asks again, and a call that
 * asks now records its ask before the step returns. It wraps every other layer, so a recorded ask
 * is returned before any of them runs.
 */
export function withStepAskRecords(toolbox: AnyToolbox, records: StepAskRecords): AnyToolbox {
  const one = async (
    execute: (call: ToolCallInput, options?: unknown) => Promise<ToolExecutionResult>,
    call: ToolCallInput,
    options: unknown,
  ): Promise<ToolExecutionResult> => {
    const asked = { name: call.name, arguments: call.arguments };
    const occurrence = records.occurrence(asked);
    const recorded = await records.read(asked, occurrence);
    // The recorded ask answers the call that the conversation holds now: its row carries this
    // attempt's call ID, and the approval keeps the one it was signed with.
    if (recorded !== undefined) {
      return call.id === undefined
        ? recorded
        : { ...recorded, callId: call.id, toolCallId: call.id };
    }
    const result = await execute(call, options);
    if (!isAsk(result)) return result;
    let held: ToolExecutionResult;
    try {
      held = await records.write(asked, occurrence, result);
    } catch {
      // An ask is not an effect, so a step whose ask went unrecorded still returns it. Only a
      // later attempt needs the record, and without it that attempt refuses to run the call.
      return result;
    }
    return held === result || call.id === undefined
      ? held
      : { ...held, callId: call.id, toolCallId: call.id };
  };
  return new Proxy(toolbox, {
    get(target, property, receiver) {
      if (property !== 'execute') return Reflect.get(target, property, receiver) as unknown;
      const execute = (call: ToolCallInput, options?: unknown) =>
        (
          target.execute as (call: ToolCallInput, options?: unknown) => Promise<ToolExecutionResult>
        )(call, options);
      return async (input: ToolCallInput | ToolCallInput[], options?: unknown) =>
        Array.isArray(input)
          ? Promise.all(input.map((call) => one(execute, call, options)))
          : one(execute, input, options);
    },
  });
}

/** What {@link settleToolApproval} reads from the Worker. */
export interface SettlementDependencies {
  /** The step's toolbox, wrapped as a step wraps it, which resumes or revokes the approval. */
  readonly toolbox: AnyToolbox;
  /** The step's toolbox before Bureau wraps it, which decides what is repeat-safe. */
  readonly tools: AnyToolbox;
  readonly approvalStateStore: ApprovalStateStore;
  readonly savedResults: ToolResultCache | undefined;
  readonly tenant: string;
  readonly requestContext: ToolRequestContext;
  /** Re-checks a stated request authority Bureau did not issue, as each tool call does. */
  readonly authorityCurrent: () => Promise<boolean>;
  /** Scans an approved call's result with the agent's guardrails, as Weft does (COR-2299). */
  readonly scan: (result: ToolExecutionResult) => Promise<ToolExecutionResult>;
  /**
   * The settling Activity: its ID, the same in each of its attempts and unique in the Run, this
   * attempt's number, from 1, and the most attempts its retry policy allows, when the server said.
   */
  readonly activity: {
    readonly id: string;
    readonly attempt: number;
    readonly maximumAttempts?: number | undefined;
  };
  readonly now?: () => number;
  /** The attempt's abort signal, read only before the attempt claims the call. */
  readonly signal: AbortSignal;
  /**
   * Answers the approved call again when an earlier attempt may have run it, for a tool whose call
   * runs nothing, such as a child-run tool (COR-3187 correction 1), which saves no result to read
   * back: `undefined` for any other tool, whose saved result is read instead.
   */
  readonly rerun?: (approval: HeldApproval, executed: unknown) => Promise<unknown> | undefined;
}

/** The name a settlement record carries where a saved result carries its tool's. */
const SETTLEMENT_RECORD_NAME = 'bureau-temporal/approved-call-settlement';

/**
 * Whether an earlier attempt of this settlement reached the approved call (COR-3182), kept apart
 * from the approval state store, which may purge a consumed binding once it expires. A settlement
 * records that it started, compared and set in the saved-result store, before the call runs; with
 * no such store, every attempt after the first is taken to have reached it. Its key and encoding
 * are persisted in a host's store, so they are versioned and change only with a new version.
 */
function settlementRecord(
  request: ApprovalSettlementRequest,
  {
    savedResults,
    tenant,
    activity,
    now = Date.now,
  }: Pick<SettlementDependencies, 'savedResults' | 'tenant' | 'activity' | 'now'>,
) {
  if (savedResults === undefined) {
    return { begun: async () => activity.attempt > 1, claim: async () => true };
  }
  const key = canonicalJson([SETTLEMENT_RECORD_NAME, 1, tenant, request.executionId, activity.id]);
  return {
    begun: async () => (await savedResults.getState(key)) !== undefined,
    /** Records the start, and returns whether this attempt was the first to record it. */
    claim: async () => {
      const claim = await savedResults.claimStarted(
        key,
        {
          status: 'started',
          toolName: SETTLEMENT_RECORD_NAME,
          startedAt: now(),
          ttl: SAVED_RESULT_TTL_MILLISECONDS,
        },
        SAVED_RESULT_TTL_MILLISECONDS,
      );
      return claim.outcome === 'claimed';
    },
  };
}

/**
 * Whether Temporal makes no further attempt of the settlement once this one fails with `error`: the
 * failure is non-retryable, or this is the last attempt its retry policy allows. Such a failure
 * answers the approver, so the attempt claims the call before it throws.
 */
export function settlementEnds(error: unknown, activity: SettlementDependencies['activity']) {
  if (error instanceof ApplicationFailure && error.nonRetryable) return true;
  const { attempt, maximumAttempts } = activity;
  return maximumAttempts !== undefined && maximumAttempts > 0 && attempt >= maximumAttempts;
}

function refused(message: string): ApprovalSettlement {
  return { status: 'refused', message };
}

/**
 * Takes this settlement's claim of an approved call that it ends before it claimed the call
 * (B5, carried from COR-3182), so an earlier attempt that stalled before its own claim loses it and
 * never runs the call once the approver has been answered. A settlement that is not an approve, or
 * has no saved-result store to claim in, has nothing to fence.
 */
export async function fenceApprovedCall(
  request: ApprovalSettlementRequest,
  dependencies: Pick<SettlementDependencies, 'savedResults' | 'tenant' | 'activity' | 'now'>,
): Promise<void> {
  if (request.decision.decision !== 'approve' || dependencies.savedResults === undefined) return;
  await settlementRecord(request, dependencies).claim();
}

/**
 * The result an earlier attempt's approved call saved, when it may have run: a repeat-safe tool's
 * saved result, read under the key Armorer's `withToolboxIdempotency` saved it with, for the
 * arguments the call ran with. Any other tool, or a repeat-safe call that saved nothing, fails
 * without another attempt.
 */
async function savedApprovedResult(
  approval: HeldApproval,
  executed: unknown,
  { tools, savedResults, tenant }: SettlementDependencies,
): Promise<ToolExecutionResult> {
  const tool = tools
    .tools()
    .find((candidate) => candidate.id === approval.approvalBinding.toolDefinitionRevision);
  const keyOf = (tool as { idempotencyKey?: unknown } | undefined)?.idempotencyKey;
  if (tool === undefined || typeof keyOf !== 'function' || savedResults === undefined) {
    throw ApplicationFailure.nonRetryable(
      `The approved call to "${approval.toolName}" may already have run, and it is not repeat-safe.`,
      APPROVAL_FAILURES.notRepeatable,
    );
  }
  const key = canonicalJson([
    tenant,
    tool.id,
    namespacedKey(tool.id, (keyOf as (input: unknown) => string)(executed)),
  ]);
  const saved = await savedResults.get(key);
  if (saved === undefined) {
    throw ApplicationFailure.nonRetryable(
      `The approved call to "${approval.toolName}" started earlier and saved no result.`,
      APPROVAL_FAILURES.outcomeUnknown,
    );
  }
  return {
    callId: approval.callId,
    toolCallId: approval.callId,
    toolName: saved.toolName,
    outcome: 'success',
    content: typeof saved.result === 'string' ? saved.result : JSON.stringify(saved.result),
    result: saved.result,
    idempotency: { key, outcome: 'deduped' },
  };
}

/**
 * Runs an approved call once, with the arguments the decision names, as Weft does: through
 * `resumeApproval` while its binding is issued, and from the saved result once an earlier attempt
 * may have run it. A request authority no longer current, a binding no longer issued, and a call
 * the toolbox refused before it ran each leave the approval open, as Weft leaves the review
 * pending.
 *
 * The settlement record's compare-and-set is the fence between attempts: an attempt that finds a
 * claim, or loses it, takes the call to have run, whatever its binding reads as, and never reaches
 * the binding, so two attempts alive at once never both run the call, and none answers `Cannot
 * approve` for a call another attempt may have run. An attempt claims the call before every
 * refusal, the request authority's included, so an earlier attempt that stalled before its own
 * claim loses it to the attempt that answered `Cannot approve`, and never runs the call that answer
 * left held. It asks whether the request authority is current before it claims, so a check that
 * throws on an attempt Temporal retries leaves no claim and the retry can still run the call that
 * never ran, and answers the refusal only once it holds the claim. A check that throws on the last
 * attempt, or throws a non-retryable failure, claims the call before it throws, since that failure
 * answers the approver. Once this attempt holds the claim it reads no abort signal, as Weft's resolve passes
 * `resumeApproval` none: a Run's cancel never reaches it, and a timeout reaches it only through a
 * later heartbeat's answer, so the signal is checked only before the claim, where it ends an
 * attempt that has run nothing.
 */
async function runApproved(
  request: ApprovalSettlementRequest,
  dependencies: SettlementDependencies,
): Promise<ToolExecutionResult | ApprovalSettlement> {
  const { approval, decision } = request;
  const { toolbox, approvalStateStore, requestContext, signal } = dependencies;
  // Weft passes the reviewer's arguments to `resumeApproval` whenever the decision names them.
  const edited = Object.hasOwn(decision, 'arguments');
  const executed = edited ? decision.arguments : approval.arguments;
  const mayHaveRun = async (): Promise<ToolExecutionResult> => {
    const again = dependencies.rerun?.(approval, executed);
    if (again === undefined) return savedApprovedResult(approval, executed, dependencies);
    const answer = await again;
    return {
      callId: approval.callId,
      toolCallId: approval.callId,
      toolName: approval.toolName,
      outcome: 'success',
      content: typeof answer === 'string' ? answer : JSON.stringify(answer),
      result: answer,
    };
  };
  const record = settlementRecord(request, dependencies);
  // An earlier attempt claimed the call, and may have run it.
  if (await record.begun()) return mayHaveRun();
  // Asked before the claim, so a validator that throws leaves the call unclaimed for the retry,
  // and answered after it, so the attempt that refuses still fences one that stalled. A throw no
  // later attempt retries answers the approver, so it claims the call first, as a refusal does.
  let authorized: boolean;
  try {
    authorized = await dependencies.authorityCurrent();
  } catch (error) {
    if (settlementEnds(error, dependencies.activity)) await record.claim();
    throw error;
  }
  signal.throwIfAborted();
  // Another attempt claimed the call first, and may have run it.
  if (!(await record.claim())) return mayHaveRun();
  if (!authorized) {
    return refused('Cannot approve: the request authority is no longer current.');
  }
  const state = await approvalStateStore.state(approval.approvalBinding);
  // A binding consumed with no earlier claim of this settlement was consumed by a call that ran.
  if (state === 'consumed') return mayHaveRun();
  if (state !== 'issued') {
    return refused(`Cannot approve: the approval binding is ${state ?? 'not issued'}.`);
  }
  let result: ToolExecutionResult;
  try {
    result = await toolbox.resumeApproval(approval, {
      requestContext,
      ...(edited ? { arguments: executed } : {}),
    });
  } catch (error) {
    if (!(error instanceof ApprovalBindingError)) throw error;
    // The binding was consumed after this attempt read it, so a call ran with it.
    if (error.code === 'already-consumed') return mayHaveRun();
    return refused(`Cannot approve: ${error.message}`);
  }
  if (isAsk(result)) {
    if (!isHeldApproval(result, dependencies.tools, approvalStateStore)) {
      throw unsignedApproval(approval.toolName);
    }
    return { status: 'asked-again', approval: result.pendingApproval as HeldApproval };
  }
  if (result.outcome === 'error' && resumeRefusedBeforeExecution(result)) {
    return refused(
      `Cannot approve: ${result.error?.message ?? result.errorMessage ?? 'the call was refused before it ran.'}`,
    );
  }
  return result;
}

/** The sentence the tool asked with, when it wrote one other than the policy's reason. */
function askedOf(approval: HeldApproval): string | undefined {
  const action = approval.action;
  const message = action?.type === 'approval' ? action.message : undefined;
  return message === undefined || message.trim() === '' || message === approval.reason
    ? undefined
    : message.trim();
}

/**
 * Settles a decided approval (COR-3182), as Weft's `bureau.reviews.resolve` does: an approval runs
 * the call once and its result replaces the waiting row, scanned with the agent's guardrails; a
 * deny or reject revokes the approval and writes an error result carrying the reason. The row
 * records who decided and when.
 */
export async function settleToolApproval(
  request: ApprovalSettlementRequest,
  dependencies: SettlementDependencies,
): Promise<ApprovalSettlement> {
  const { approval, decision, callId } = request;
  let outcome: ToolExecutionResult;
  if (decision.decision === 'approve') {
    const ran = await runApproved(request, dependencies);
    if ('status' in ran) return ran;
    outcome = await dependencies.scan({ ...ran, callId, toolCallId: callId });
  } else {
    try {
      await dependencies.toolbox.revokeApproval(approval);
    } catch (error) {
      // A refusal stands whether or not its binding could still be revoked.
      if (!(error instanceof ApprovalBindingError)) throw error;
    }
    const refusal = decision.decision === 'reject' ? 'Tool call rejected' : 'Tool call denied';
    const message = decision.reason === undefined ? refusal : `${refusal}: ${decision.reason}`;
    outcome = {
      callId,
      toolCallId: callId,
      toolName: approval.toolName,
      outcome: 'error',
      content: message,
      result: message,
    };
  }
  const history: ConversationHistory = request.seed.conversation;
  const waiting = history.ids
    .map((id) => getOwn(history.messages, id))
    .find((row) => row?.toolResult?.callId === callId);
  const { [TOOL_TIMING_METADATA_KEY]: _asked, ...kept } = (waiting?.metadata ?? {}) as Record<
    string,
    JSONValue
  >;
  const asked = askedOf(approval);
  const conversation = resolveToolResult(
    history,
    callId,
    await materializeToolResultAsync(outcome),
    {
      metadata: {
        ...kept,
        ...approvalDecisionMetadata({
          decision: decision.decision,
          decidedBy: decision.decidedBy,
          decidedAt: decision.decidedAt,
          ...(decision.reason === undefined ? {} : { reason: decision.reason }),
          ...(asked === undefined ? {} : { asked }),
          // Where the person decided, when the decision said, as Weft's row keeps it (COR-3188).
          ...decisionSurfaceField(
            isApprovalDecisionSurface(decision.decisionSurface)
              ? decision.decisionSurface
              : undefined,
          ),
        }),
      },
    },
  );
  return { status: 'settled', conversation };
}
