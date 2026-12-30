import type { RuntimeServices } from '@lostgradient/lifecycle';
import type { ToolExecutionResult } from 'armorer';
import type { ToolCall } from 'armorer/protocol';
import { type AppendBatchOptions, Conversation } from 'conversationalist';
import type { ZodType } from 'zod';

import { totalAccumulatedCost } from './cost-budget';
import {
  accumulateReportedCost,
  accumulateRequestCost,
  accumulateUnpricedRequest,
  getModelPricing,
  providerModelPricingKey,
  reportedAccumulatedCost,
} from './cost-estimation';
import { AgentRunError } from './errors';
import {
  ElicitationRequestedEvent,
  ElicitationResolvedEvent,
  ToolSettledBubbleEvent,
  UsageAccumulatedEvent,
} from './events';
import { toolResultMessageIdentifier } from './message-identifiers';
import { addBilling, priorCost, runAccounting } from './run-accounting';
import type { EventDispatcher, RunState, StepDeps } from './run-step';
import type { ToolTimingRecorder } from './tool-timing';
import type {
  ElicitationOptions,
  ElicitationResponse,
  OnElicitation,
  RunOptions,
  TokenUsage,
} from './types';
import { mergeUnstated } from './unstated-counts';

export function createElicitationRequester(
  step: number,
  onElicitation: OnElicitation,
  conversation: Conversation,
  signal: AbortSignal | undefined,
  runtime: RuntimeServices,
  emitter: EventDispatcher | undefined,
) {
  return async <T>(
    message: string,
    schema: ZodType<T>,
    options?: ElicitationOptions,
  ): Promise<ElicitationResponse<T>> => {
    const requestId = runtime.identifiers.next('elicitation');
    // Capture the caller-supplied correlation before invoking the callback.
    // Hooks may mutate their options object while the callback is pending;
    // that must not change which request this invocation owns.
    const toolCallId = options?.toolCallId;
    const request = Object.freeze({
      requestId,
      ...(toolCallId !== undefined ? { toolCallId } : {}),
      message,
      schema,
      context: { conversation, step, signal },
    });
    emitter?.dispatch(new ElicitationRequestedEvent(step, message, requestId, toolCallId));
    const elicitation = onElicitation(request).catch((error) => {
      if (signal?.aborted) return null;
      throw error;
    });
    let removeAbortListener: (() => void) | undefined;
    const aborted = signal
      ? new Promise<null>((resolve) => {
          const onAbort = () => resolve(null);
          signal.addEventListener('abort', onAbort, { once: true });
          removeAbortListener = () => signal.removeEventListener('abort', onAbort);
          if (signal.aborted) onAbort();
        })
      : undefined;
    let response: ElicitationResponse<T>;
    try {
      response = await (aborted ? Promise.race([elicitation, aborted]) : elicitation);
    } finally {
      removeAbortListener?.();
    }
    if (signal?.aborted) {
      emitter?.dispatch(new ElicitationResolvedEvent(step, false, requestId, toolCallId));
      return null;
    }
    if (
      response !== null &&
      (response.requestId !== requestId || response.toolCallId !== toolCallId)
    ) {
      throw new AgentRunError('Elicitation response did not match its request.', {
        kind: 'contract',
        code: 'UNKNOWN',
      });
    }
    const accepted = response !== null;
    emitter?.dispatch(new ElicitationResolvedEvent(step, accepted, requestId, toolCallId));
    return response;
  };
}

/** Projects the shared request lifecycle to the hook's data-or-null contract. */
export function createElicit(...parameters: Parameters<typeof createElicitationRequester>) {
  const request = createElicitationRequester(...parameters);
  return async <T>(
    message: string,
    schema: ZodType<T>,
    options?: ElicitationOptions,
  ): Promise<T | null> => {
    const response = await request(message, schema, options);
    return response === null ? null : response.data;
  };
}

/** What names a step's `tool-result` rows: its run and its step number. */
export interface ResultRowScope {
  readonly runId: string | undefined;
  readonly step: number;
}

/**
 * The row ids for appending `results`, derived from the run and step, and each row's record of
 * when its call ran from `timing`. A call that is waiting on a person (`action_required`) has not
 * run, so its row records no time: whoever runs it once it is approved records its own. `undefined`
 * when the run has no id and nothing was timed, so the conversation mints the ids and the rows
 * carry no metadata.
 */
export function resultRowBatch(
  scope: ResultRowScope | undefined,
  results: ReadonlyArray<{ readonly callId: string; readonly outcome?: string }>,
  timing?: ToolTimingRecorder,
): AppendBatchOptions | undefined {
  const runId = scope?.runId;
  const messageIds =
    runId === undefined || scope === undefined
      ? undefined
      : results.map((result) => toolResultMessageIdentifier(runId, scope.step, result.callId)!);
  const metadata =
    timing === undefined
      ? []
      : results.map((result) =>
          result.outcome === 'action_required' ? undefined : timing.metadataOf(result.callId),
        );
  const timed = metadata.some((entry) => entry !== undefined);
  if (messageIds === undefined && !timed) return undefined;
  return { ...(messageIds === undefined ? {} : { messageIds }), ...(timed ? { metadata } : {}) };
}

/**
 * Seals the given tool calls with a synthesized error result. Called on
 * every unrecovered error/abort path that runs after
 * `conversation.appendToolCalls` — a `beforeToolExecution` hook throwing (or
 * legitimately filtering calls out without executing them), unrecovered
 * tool-execution failure, or a `validateToolResult` hook throwing — so a
 * killed or errored run never leaves a dangling `tool-call` message behind.
 * A dangling tool-call breaks replay: every provider adapter requires a
 * `tool_use`/`tool_call` to have a paired result before the conversation can
 * be sent to the model again (durable resume, retry-from-history, etc.).
 *
 * `calls` defaults to every currently-pending tool call in the conversation
 * — the right default once no more tool calls are still awaiting execution
 * (e.g. after a hook throws, or after execution itself fails). Pass an
 * explicit subset when other calls are still legitimately in flight (e.g.
 * calls a `beforeToolExecution` hook filtered out while `callsToExecute`
 * still awaits execution).
 *
 * `reason` is the message every sealed result carries, or a function that answers one call with
 * its own result (COR-2104: a call a guardrail refused carries a `GUARDRAIL_BLOCKED` error).
 */
export async function sealDanglingToolCalls(
  conversation: Conversation,
  collectAsync: boolean,
  reason: string | ((call: ToolCall) => ToolExecutionResult),
  calls: ReadonlyArray<ToolCall> = conversation.getPendingToolCalls(),
  rowScope?: ResultRowScope,
  timing?: ToolTimingRecorder,
): Promise<ToolExecutionResult[]> {
  if (calls.length === 0) return [];

  const danglingResults: ToolExecutionResult[] = calls.map((tc) =>
    typeof reason === 'function'
      ? reason(tc)
      : {
          callId: tc.id,
          toolCallId: tc.id,
          ...(tc.providerCallId === undefined ? {} : { providerCallId: tc.providerCallId }),
          toolName: tc.name,
          outcome: 'error' as const,
          content: reason,
          result: reason,
        },
  );

  timing?.endAll();
  const batch = resultRowBatch(rowScope, danglingResults, timing);
  if (collectAsync) {
    await conversation.appendToolResultsAsync(danglingResults, batch);
  } else {
    conversation.appendToolResults(danglingResults, batch);
  }
  return danglingResults;
}

export function dispatchSettledResults(
  emitter: EventDispatcher | undefined,
  deps: StepDeps,
  step: number,
  calls: ReadonlyArray<ToolCall>,
  results: ReadonlyArray<ToolExecutionResult>,
  emittedCallIds: Set<string>,
): void {
  if (!emitter) return;
  const callsById = new Map(calls.map((call) => [call.id, call]));
  for (const result of results) {
    const callId = result.toolCallId;
    if (emittedCallIds.has(callId)) continue;
    const call = callsById.get(callId);
    if (!call) continue;
    emittedCallIds.add(callId);
    emitter.dispatch(
      new ToolSettledBubbleEvent(
        { agentName: deps.agentName ?? '', runId: deps.runId ?? '', step },
        {
          toolName: call.name,
          toolCallId: call.id,
          status: result.outcome === 'success' ? 'success' : 'error',
          result: result.result,
          error: result.outcome === 'success' ? undefined : (result.error ?? result.result),
        },
      ),
    );
  }
}

/** The model a session was switched to, as a step's steering names it. */
export interface SteeredModel {
  /** The model name; absent for a session that was never switched. */
  readonly model?: string | undefined;
  /** The provider the switch named, absent when it named none. */
  readonly modelProvider?: string | undefined;
}

/**
 * The key of `costEstimation.pricing` that prices a step, or `undefined` when the model a session
 * was switched to has no price (COR-1921). A session switched to a model runs a step on it, and
 * that step must cost what that model charges, not what the agent's default charges, or a budget
 * could be spent at a rate it never counted. A switch that names a provider is priced by that
 * provider's entry ({@link providerModelPricingKey}) when the pricing has one, since two providers
 * can serve one model name at different prices, or one of them at none. A step that is not
 * switched is priced at the run's own `costEstimation.model`.
 */
export function switchedPricingKey(
  costEstimation: NonNullable<RunOptions['costEstimation']>,
  steered: SteeredModel | undefined,
): string | undefined {
  const model = steered?.model;
  if (model === undefined) return costEstimation.model;
  const provider = steered?.modelProvider;
  const custom = costEstimation.pricing?.customPricing;
  const providerKey = provider === undefined ? undefined : providerModelPricingKey(provider, model);
  const key =
    providerKey !== undefined && custom !== undefined && Object.hasOwn(custom, providerKey)
      ? providerKey
      : model;
  return getModelPricing(key, costEstimation.pricing) === undefined ? undefined : key;
}

/** The model name a step's cost is reported under: the switched model when it is priced, else the run's own. */
export function pricedModelNameOfStep(
  costEstimation: NonNullable<RunOptions['costEstimation']>,
  steered: SteeredModel | undefined,
): string {
  return switchedPricingKey(costEstimation, steered) === undefined
    ? costEstimation.model
    : (steered?.model ?? costEstimation.model);
}

/**
 * Folds a step's token usage into `runState.totalUsage` and dispatches
 * `UsageAccumulatedEvent`. Extracted so the validate-response tripwire path
 * (which returns an error result before the main usage-accumulation block)
 * can still record usage for a response the provider already billed —
 * otherwise a tripwire fired by the default output guardrail would report
 * zero usage/cost for a completed, metered generate call.
 */
export function accumulateUsage(
  runState: RunState,
  emitter: EventDispatcher | undefined,
  step: number,
  usage: TokenUsage | undefined,
  costEstimation: RunOptions['costEstimation'],
  steered?: SteeredModel,
  /** A `generate` call answered this step; a `prepareStep` answer is not a call. */
  answered = true,
): void {
  // A call that answered with no usage adds no tokens and no cost, and both are unknown.
  if (!usage && answered) {
    runState.billing = addBilling(runState.billing, 'unknown');
    runState.callWithoutUsage = true;
    if (costEstimation) {
      runState.cost = accumulateUnpricedRequest(
        runState.cost ?? priorCost(runState.totalUsage, costEstimation),
      );
    }
  }
  if (usage && !answered && costEstimation) {
    // No call was made, so there is nothing to price. The accumulator has to exist all the same,
    // or these tokens would be priced from the run's totals later.
    runState.cost ??= priorCost(runState.totalUsage, costEstimation) ?? {
      promptCost: 0,
      completionCost: 0,
      cacheWriteCost: 0,
      cacheReadCost: 0,
    };
  }
  if (usage) {
    if (answered) runState.billing = addBilling(runState.billing, usage.billing);
    if (answered && usage.runtime !== undefined) runState.runtime = usage.runtime;
    // Priced per request here, where the request's own usage is still separate from the sum.
    if (costEstimation && answered) {
      // A step on a model with no price adds no cost: it is unknown, and counting it at another
      // model would report a spend the run never made. A run with a cost budget stops before such
      // a switched step ({@link checkSwitchedModelPriced}).
      const model = switchedPricingKey(costEstimation, steered);
      // The accumulator must always cover all of `totalUsage`. Usage that arrived with no cost
      // (a checkpoint from before costs were accumulated) is seeded at the base tier first, or
      // the terminal estimate would count only the requests made after the resume.
      runState.cost ??= priorCost(runState.totalUsage, costEstimation);
      // What the provider reported replaces the estimate for this request, priced or not.
      if (usage.reportedCost !== undefined) {
        runState.cost = accumulateReportedCost(runState.cost, usage.reportedCost);
      } else {
        // Every stated count is priced. A count the provider left out is a placeholder zero, so
        // the cost is incomplete; with nothing stated at all there is no cost to price. A cache
        // count cannot be named as unstated: absent is how a provider with no caching reads.
        const missing = usage.unstated?.some((count) => count !== 'total') === true;
        const nothingStated =
          usage.unstated?.includes('prompt') === true &&
          usage.unstated.includes('completion') &&
          (usage.cacheCreationTokens ?? 0) + (usage.cacheReadTokens ?? 0) === 0;
        if (model === undefined || getModelPricing(model, costEstimation.pricing) === undefined) {
          runState.callOnUnpricedModel = true;
          runState.cost = accumulateUnpricedRequest(runState.cost);
        } else if (nothingStated) {
          runState.cost = accumulateUnpricedRequest(runState.cost);
        } else {
          runState.cost = accumulateRequestCost(
            runState.cost,
            usage,
            model,
            costEstimation.pricing,
          );
          if (missing) runState.cost = accumulateUnpricedRequest(runState.cost);
        }
      }
    }
    runState.totalUsage.prompt += usage.prompt;
    runState.totalUsage.completion += usage.completion;
    runState.totalUsage.total += usage.total;
    // Cache fields are provider-neutral but not universally reported. Only
    // accumulate when this step's usage actually carried the field, and only
    // materialize it on the run total once a step has reported it — an
    // absent field must never be fabricated as `0`.
    if (usage.cacheCreationTokens !== undefined) {
      runState.totalUsage.cacheCreationTokens =
        (runState.totalUsage.cacheCreationTokens ?? 0) + usage.cacheCreationTokens;
    }
    if (usage.cacheReadTokens !== undefined) {
      runState.totalUsage.cacheReadTokens =
        (runState.totalUsage.cacheReadTokens ?? 0) + usage.cacheReadTokens;
    }
    if (usage.reportedCost !== undefined && answered) {
      runState.totalUsage.reportedCost =
        (runState.totalUsage.reportedCost ?? 0) + usage.reportedCost;
    }
    Object.assign(runState.totalUsage, mergeUnstated(runState.totalUsage.unstated, usage.unstated));
  }
  emitter?.dispatch(
    new UsageAccumulatedEvent(
      step,
      { ...runState.totalUsage },
      usage,
      // Absent, never `0`, until a request has been priced: an unpriced run is not a free one.
      reportedAccumulatedCost(runState.cost) === undefined
        ? undefined
        : totalAccumulatedCost(runState.cost),
      runAccounting(runState, costEstimation),
    ),
  );
}
