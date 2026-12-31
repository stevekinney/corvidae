/**
 * An agent whose turns come from a runner Operative does not drive: a protocol-neutral port an
 * agent runtime such as Codex implements, so a host (Bureau) gives its turns the run, step and
 * review surfaces every other run has. The runner imports Operative only; Operative imports no
 * runner.
 *
 * One turn is one run. Each `message` the runner yields is one step, recorded as `step.started`,
 * `generate.completed` and `step.completed` with an assistant row named
 * {@link assistantMessageIdentifier}`(runId, step)`, so a client that follows the run by id finds
 * the same rows in a later snapshot. The runner's iterator ending is `run.completed`, a throw is
 * `run.error` and then `run.completed`, and an abort is `run.aborted`. No event type is added.
 *
 * @module external-runner
 */

import type { RuntimeClock, RuntimeServices } from '@lostgradient/lifecycle';
import { CompletableEventTarget, createDefaultRuntimeServices } from '@lostgradient/lifecycle';
import type { ToolExecutionResult } from 'armorer';
import type { ToolCall } from 'armorer/protocol';
import type {
  Conversation,
  ConversationHistory,
  MessageInput,
  MultiModalContent,
} from 'conversationalist';
import {
  Conversation as ConversationClass,
  isConversation,
  withMessageId,
} from 'conversationalist';

import { appendAgentInput } from './agent-input';
import { createAgentRun, type AgentRun } from './agent-run';
import type {
  ChildApprovalDecision,
  ChildApprovalGate,
  ChildApprovalOutcome,
  ChildApprovalRequest,
} from './child-approvals';
import { createClosedAcknowledgement } from './closed-acknowledgement';
import type { ActiveRun } from './create-run';
import { runConversationEnvironment } from './display-clock';
import type { CheckpointStore } from './durable/checkpoint-store';
import type { SessionInputDelivery, SessionInputGate, SessionInputPayload } from './durable/types';
import {
  GenerateCompletedEvent,
  RunErrorEvent,
  RunStartedEvent,
  StepCompletedEvent,
  StepStartedEvent,
  ToolsExecutedEvent,
  ToolsExecutingEvent,
  type CombinedOperativeEventMap,
} from './events';
import type { RunIdentifierSeam, StallWatchdogClock } from './liveness';
import { createActiveRunLiveness } from './liveness';
import { createRunState } from './loop';
import {
  appendFinalAssistantMessage,
  assistantMessageIdentifier,
  parseStepRowIdentifier,
  toolResultMessageIdentifier,
} from './message-identifiers';
import type { BillingSource } from './run-accounting';
import { makeAbortResult, makeCompletedResult, makeErrorResult } from './run-lifecycle';
import { accumulateUsage } from './run-step-support';
import type { AgentInput, AgentRunContext, RunnableAgent } from './runnable-agent';
import {
  SESSION_INPUT_COMMAND_ID_METADATA_KEY,
  SESSION_INPUT_ID_METADATA_KEY,
} from './session-input-turns';
import type { JSONValue, RunResult, StepResult } from './types';
import { toRedactedRunResultSummary } from './types';

/**
 * The symbol an external agent carries its runner under. `Symbol.for`, so a host in another
 * package instance finds the same key Operative attaches it under.
 */
export const OPERATIVE_EXTERNAL_RUNNER: unique symbol = Symbol.for(
  '@lostgradient/operative/external-runner',
);

/** What a runner yields while it runs one turn. */
export const EXTERNAL_RUNNER_FORK_POINT = 'operative:externalRunnerForkPoint';

/** An event yielded by an external runner during a turn. */
export type ExternalTurnEvent =
  /**
   * COR-3643 — the turn was sent to a model, on `billing`. Yielded once for each model call the
   * runner knows it started, as it is sent. The runtime states no token count or price, so the run
   * records both as unknown. A runner that answers without one is recorded as billing `unknown`.
   */
  | { readonly type: 'call'; readonly billing: BillingSource }
  /** A piece of the answer as it is produced. Carries no durable or wire effect. */
  | { readonly type: 'text-delta'; readonly delta: string }
  /** A finished answer: one step of the run. */
  | { readonly type: 'message'; readonly text: string; readonly forkPoint?: JSONValue }
  /** A native tool began executing. Its result will use the same call id. */
  | { readonly type: 'tool-start'; readonly call: ToolCall }
  /** A tool that the external runtime has already executed. */
  | {
      readonly type: 'tool';
      readonly call: ToolCall;
      readonly outcome: 'success' | 'error';
      readonly output: JSONValue;
    }
  /** The runner's own resume state. The last one a turn yields is kept for the next turn. */
  | { readonly type: 'state'; readonly state: JSONValue };

/** Where a runner puts a question to a person. The run is its own child: ids are bound here. */
export interface ExternalApprovalGate {
  /** Requests a review and waits for its outcome. */
  request(
    input: Omit<ChildApprovalRequest, 'parentRunId' | 'childRunId'>,
  ): Promise<ChildApprovalOutcome>;
  /** Requests a review and returns the decision receipt when supported. */
  requestDecision?(
    input: Omit<ChildApprovalRequest, 'parentRunId' | 'childRunId'>,
  ): Promise<ChildApprovalDecision>;
  /**
   * Whether an answer a person gave for the rest of the chat counts for this run now, and may be
   * offered to it: `ChildApprovalGate.mayRemember`, asked before each use.
   */
  mayRemember?(): Promise<boolean>;
}

/** What a runner is given to run one turn. */
export interface ExternalTurnInput {
  /** Identifier of the run executing this turn. */
  readonly runId: string;
  /** Identifier of the containing session, when available. */
  readonly sessionId?: string | undefined;
  /** The text of the user turn this run answers. */
  readonly message: string;
  /** The conversation as the turn begins, the user turn included. */
  readonly history: ConversationHistory;
  /** The `state` the runner last yielded in an earlier turn of this context, when it had any. */
  readonly state: JSONValue | undefined;
  /** Opens approvals on behalf of this run. */
  readonly approvals: ExternalApprovalGate;
  /** Stores the remote handle before an approval is visible. Clears it once answered. */
  readonly checkpoint?: ((state: JSONValue | undefined) => Promise<void>) | undefined;
  /** Disconnects the host from a parked remote turn without canceling that turn. */
  readonly detaching?: AbortSignal | undefined;
  /**
   * Input a person sent while the turn runs, as user text. An optional delivery function must
   * acknowledge each message before its receipt is promoted. Returning false leaves that message
   * and the rest of the batch pending for the normal end-of-run settlement.
   */
  claimInput(deliver?: (text: string) => Promise<boolean>): Promise<readonly string[]>;
  /** Aborts when the turn is canceled. The runner stops and ends its iterator. */
  readonly signal: AbortSignal;
}

/** The port an agent runtime implements to be an agent the host does not drive. */
export interface ExternalRunner {
  /** Name of the external runtime. */
  readonly name: string;
  /** The folder its turns work in, for a runtime that works in one. */
  readonly directory?: string | undefined;
  /** Executes one turn and yields its events. */
  runTurn(input: ExternalTurnInput): AsyncIterable<ExternalTurnEvent>;
  /** Reattaches to an existing remote turn without issuing new user input. */
  resumeTurn?(input: ExternalTurnInput, checkpoint: JSONValue): AsyncIterable<ExternalTurnEvent>;
  /** Creates the runtime's own fork through the opaque checkpoint recorded on a reply. */
  fork?(point: JSONValue): Promise<JSONValue>;
}

/** What {@link createExternalActiveRun} needs beyond the runner. */
export interface ExternalActiveRunOptions {
  /** The run's id; minted from the runtime when absent. */
  readonly runId?: string | undefined;
  /** Identifier of the containing session, when available. */
  readonly sessionId?: string | undefined;
  /** Name of the agent executing the turn. */
  readonly agentName?: string | undefined;
  /** The user turn this run answers. */
  readonly message: string;
  /** The transcript the turn extends, the user turn included. A plain history is copied. */
  readonly conversation: Conversation | ConversationHistory;
  /** The runner's saved state for this context, handed to the turn. */
  readonly state?: JSONValue | undefined;
  /** Receives each `state` event the runner yields, as it arrives. */
  readonly onState?: ((state: JSONValue) => void) | undefined;
  /** Saves the remote checkpoint and next step index. */
  readonly onCheckpoint?: (state: JSONValue | undefined, nextStep: number) => Promise<void>;
  /** Saves the runner state and conversation as execution advances. */
  readonly onProgress?: (state: JSONValue | undefined, conversation: Conversation) => Promise<void>;
  /** Index of the first step in this run. */
  readonly firstStep?: number | undefined;
  /** Remote checkpoint used to resume an existing turn. */
  readonly recoveryCheckpoint?: JSONValue | undefined;
  /** Signal for detaching without canceling the remote turn. */
  readonly detaching?: AbortSignal | undefined;
  /** Where the runner's approvals become reviews. Without one, an approval is denied. */
  readonly approvals?: ChildApprovalGate | undefined;
  /**
   * Where input admitted while the turn runs is claimed. Needs {@link checkpointStore} to promote
   * what it delivers; without both, `claimInput` returns nothing.
   */
  readonly sessionInput?: SessionInputGate | undefined;
  /** Store used to commit claimed session input. */
  readonly checkpointStore?: CheckpointStore | undefined;
  /** Signal that cancels the run. */
  readonly signal?: AbortSignal | undefined;
  /** Runtime services used by the run. */
  readonly runtime?: RuntimeServices | undefined;
  /** Clock the run's messages are stamped on; `runtime.clock` when omitted (COR-3319). */
  readonly displayClock?: RuntimeClock | undefined;
  /** Clock used to detect stalls. */
  readonly clock?: StallWatchdogClock | undefined;
  /** Identifier generator used by the run. */
  readonly identifiers?: RunIdentifierSeam | undefined;
  /** Owner associated with the run's liveness records. */
  readonly owner?: string | undefined;
}

/** A run with nobody to ask denies what its runner asks. */
const DENYING_APPROVALS: ChildApprovalGate = { request: async () => 'deny' };

/** The text of a session input payload: its text parts, in order. */
function textOfPayload(payload: SessionInputPayload): string {
  if (typeof payload === 'string') return payload;
  return payload.flatMap((part) => (part.type === 'text' ? [part.text] : [])).join('\n');
}

/** A session input payload as message content, without the `citations` key a text part may hold. */
function messageContentOf(payload: SessionInputPayload): string | MultiModalContent[] {
  if (typeof payload === 'string') return payload;
  return payload.map((part): MultiModalContent => {
    if (part.type !== 'text') return part;
    const { citations: _unusedCitations, ...text } = part;
    return text;
  });
}

/**
 * Creates the {@link ActiveRun} of one external turn. Like `createActiveRun`, it returns before the
 * turn starts: the turn begins on a later microtask, so the caller can subscribe first. `result`
 * never rejects.
 */
export function createExternalActiveRun(
  runner: ExternalRunner,
  options: ExternalActiveRunOptions,
): ActiveRun {
  const runtime = options.runtime ?? createDefaultRuntimeServices();
  const emitter = new CompletableEventTarget<CombinedOperativeEventMap>();
  const abortController = new AbortController();
  const signal =
    options.signal === undefined
      ? abortController.signal
      : AbortSignal.any([options.signal, abortController.signal]);
  const conversation = isConversation(options.conversation)
    ? options.conversation
    : new ConversationClass(
        structuredClone(options.conversation),
        runConversationEnvironment({ runtime, displayClock: options.displayClock }),
      );
  const runId = options.runId ?? options.identifiers?.next() ?? runtime.identifiers.next('run');
  const liveness = createActiveRunLiveness({
    id: runId,
    durability: 'process-local',
    clock: options.clock,
    runtime,
    owner: options.owner,
  });

  const cleanups: (() => void)[] = [];
  const turnEnded = new AbortController();
  const approvalGate = options.approvals ?? DENYING_APPROVALS;
  function bindApproval(input: Omit<ChildApprovalRequest, 'parentRunId' | 'childRunId'>) {
    return {
      ...input,
      parentRunId: runId,
      childRunId: runId,
      // A question must stop waiting when its turn or run ends.
      signal: AbortSignal.any([input.signal, signal, turnEnded.signal]),
      detaching: options.detaching,
    };
  }
  const approvals: ExternalApprovalGate = {
    request: (input) => approvalGate.request(bindApproval(input)),
    async requestDecision(input) {
      const bound = bindApproval(input);
      if (approvalGate.requestDecision !== undefined) return approvalGate.requestDecision(bound);
      const outcome = await approvalGate.request(bound);
      return { outcome };
    },
    mayRemember: async () => (await approvalGate.mayRemember?.(runId)) ?? true,
  };

  /** The ids of the inputs claimed since the last step began, which that step announces. */
  let claimedInputIds: string[] = [];
  let claiming: Promise<unknown> = Promise.resolve();
  async function claimNow(
    deliver: ((text: string) => Promise<boolean>) | undefined,
  ): Promise<readonly string[]> {
    const gate = options.sessionInput;
    const store = options.checkpointStore;
    const sessionId = options.sessionId;
    if (gate === undefined || store === undefined || sessionId === undefined) return [];
    const claimed = await gate.claimPending();
    if (claimed.length === 0) return [];
    const deliveries: SessionInputDelivery[] = [];
    const texts: string[] = [];
    let deliveryFailure: { readonly error: unknown } | undefined;
    for (const input of claimed) {
      const text = textOfPayload(input.payload);
      if (deliver !== undefined) {
        try {
          if (!(await deliver(text))) break;
        } catch (error) {
          deliveryFailure = { error };
          break;
        }
      }
      // Hidden rows count: a hidden turn still holds its command and its id.
      const rows = conversation.getMessages({ includeHidden: true });
      let rowId = rows.find(
        (row) => row.metadata?.[SESSION_INPUT_COMMAND_ID_METADATA_KEY] === input.commandId,
      )?.id;
      if (rowId === undefined) {
        const idIsFree = !rows.some((row) => row.id === input.id);
        const turn: MessageInput = {
          role: 'user',
          content: messageContentOf(input.payload),
          metadata: {
            [SESSION_INPUT_ID_METADATA_KEY]: input.id,
            [SESSION_INPUT_COMMAND_ID_METADATA_KEY]: input.commandId,
          },
        };
        conversation.appendMessages(idIsFree ? withMessageId(turn, input.id) : turn);
        rowId = conversation.getMessages().at(-1)?.id;
      }
      if (rowId === undefined) {
        throw new Error(`Session input "${input.id}" was appended but no message was recorded.`);
      }
      deliveries.push({
        id: input.id,
        commandId: input.commandId,
        sessionId,
        deliveredAt: runtime.clock.nowISO(),
        conversationMessageId: rowId,
        providerTurn: runState.steps.length + 1,
      });
      texts.push(text);
      claimedInputIds.push(input.id);
    }
    // The transcript and the promotion commit together, so the receipt reads `promoted` exactly
    // when the conversation holds the turn.
    if (deliveries.length > 0) {
      await store.saveConversation(runId, conversation.snapshot(), { sessionId, deliveries });
      await gate.settle(deliveries);
    }
    if (deliveryFailure !== undefined) throw deliveryFailure.error;
    return texts;
  }
  /** One claim at a time, in the order the runner asked. */
  function claimInput(deliver?: (text: string) => Promise<boolean>): Promise<readonly string[]> {
    const next = claiming.then(() => claimNow(deliver));
    claiming = next.catch(() => undefined);
    return next;
  }

  const runState = createRunState();
  const openToolSteps = new Map<string, number>();
  let nextStep = options.firstStep ?? 1;
  if (options.recoveryCheckpoint !== undefined) {
    for (const id of conversation.current.ids) {
      const step = parseStepRowIdentifier(id);
      if (step?.runId === runId) nextStep = Math.max(nextStep, step.step + 1);
    }
  }
  let cancelRequested = false;

  async function drive(): Promise<RunResult> {
    emitter.dispatch(new RunStartedEvent(conversation));
    let failure: { readonly error: unknown } | undefined;
    let runnerState = options.state;
    try {
      const input: ExternalTurnInput = {
        runId,
        ...(options.sessionId === undefined ? {} : { sessionId: options.sessionId }),
        message: options.message,
        history: structuredClone(conversation.current),
        state: options.state,
        approvals,
        claimInput,
        signal,
        checkpoint:
          options.onCheckpoint === undefined
            ? undefined
            : (state) => options.onCheckpoint!(state, nextStep),
        detaching: options.detaching,
      };
      const turn =
        options.recoveryCheckpoint === undefined
          ? runner.runTurn(input)
          : runner.resumeTurn?.(input, options.recoveryCheckpoint);
      if (turn === undefined)
        throw new Error('This external runner cannot recover an active turn.');
      for await (const event of turn) {
        if (event.type === 'tool-start') {
          assumeCall();
          announceTool(event.call);
          continue;
        }
        if (event.type === 'text-delta') {
          assumeCall();
          continue;
        }
        if (event.type === 'call') {
          recordCall(event.billing);
          continue;
        }
        if (event.type === 'state') {
          runnerState = event.state;
          options.onState?.(runnerState);
        } else if (event.type === 'message') {
          recordMessage(event.text, event.forkPoint);
        } else {
          recordTool(event);
        }
        if (options.onProgress !== undefined) await options.onProgress(runnerState, conversation);
      }
    } catch (error) {
      failure = { error };
    } finally {
      // The turn is over: a question nobody answered is closed.
      turnEnded.abort();
    }
    if (options.detaching?.aborted && !signal.aborted) {
      return makeAbortResult(runState, conversation, undefined, undefined, runState.steps.length);
    }
    // Settled after the runner's iterator ended, never on a timer: a cancel waits for the runner.
    if (signal.aborted) {
      const reason = typeof signal.reason === 'string' ? signal.reason : undefined;
      return makeAbortResult(
        runState,
        conversation,
        undefined,
        emitter,
        runState.steps.length,
        reason,
      );
    }
    if (failure !== undefined) {
      emitter.dispatch(new RunErrorEvent(runState.steps.length, failure.error, 'generate'));
      return makeErrorResult(
        runState,
        conversation,
        undefined,
        emitter,
        failure.error,
        undefined,
        'generate',
      );
    }
    return makeCompletedResult(
      runState,
      conversation,
      undefined,
      emitter,
      'stop-condition',
      runtime.monotonic.now(),
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      runtime,
    );
  }

  /** A model call of the external runtime, whose tokens and price nobody states. */
  function recordCall(billing: BillingSource): void {
    accumulateUsage(
      runState,
      emitter,
      nextStep,
      {
        prompt: 0,
        completion: 0,
        total: 0,
        unstated: ['prompt', 'completion', 'total'],
        billing,
      },
      undefined,
    );
  }

  /** An answer or a tool use, begun or whole, came from some model call, even one never stated. */
  function assumeCall(): void {
    if (runState.billing === undefined || runState.billing.length === 0) recordCall('unknown');
  }

  /** One `message` is one step of the run. */
  function recordMessage(text: string, forkPoint: JSONValue | undefined): void {
    assumeCall();
    const step = nextStep++;
    const started = runtime.monotonic.now();
    emitter.dispatch(new StepStartedEvent(conversation, step, claimedInputIds));
    claimedInputIds = [];
    liveness.recordProviderPulse({ phase: 'started' });
    emitter.dispatch(
      new GenerateCompletedEvent(
        step,
        { content: text, toolCalls: [] },
        runtime.monotonic.now() - started,
      ),
    );
    liveness.recordProviderPulse({ phase: 'completed' });
    const messageId = assistantMessageIdentifier(runId, step);
    if (forkPoint === undefined || messageId === undefined) {
      appendFinalAssistantMessage(conversation, text, runId, step);
    } else {
      conversation.appendMessages(
        withMessageId(
          {
            role: 'assistant',
            content: text,
            metadata: { [EXTERNAL_RUNNER_FORK_POINT]: { runner: runner.name, point: forkPoint } },
          },
          messageId,
        ),
      );
    }
    const parts: readonly MultiModalContent[] = text === '' ? [] : [{ type: 'text', text }];
    const stepResult: StepResult = {
      step,
      runId,
      conversation,
      content: text,
      parts,
      messageId,
      toolCalls: [],
      results: [],
      final: false,
    };
    runState.steps.push(stepResult);
    runState.lastContent = text;
    runState.lastParts = parts;
    emitter.dispatch(new StepCompletedEvent(stepResult));
  }

  // A native process can begin a tool before a reply or another tool completes. Reserve a step
  // for the call so its live row and the stored call share the same message identifier.
  function announceTool(call: ToolCall): void {
    if (openToolSteps.has(call.id)) return;
    const step = nextStep++;
    openToolSteps.set(call.id, step);
    emitter.dispatch(new ToolsExecutingEvent(step, [call]));
  }

  /** Persist an already executed tool as a call and result. Never dispatch it to the toolbox. */
  function recordTool(event: Extract<ExternalTurnEvent, { type: 'tool' }>): void {
    assumeCall();
    const call = event.call;
    const openStep = openToolSteps.get(call.id);
    const step = openStep ?? nextStep++;
    openToolSteps.delete(call.id);
    const result: ToolExecutionResult = {
      callId: call.id,
      toolCallId: call.id,
      toolName: call.name,
      outcome: event.outcome,
      content: event.output,
      result: event.output,
    };
    emitter.dispatch(new StepStartedEvent(conversation, step, claimedInputIds));
    claimedInputIds = [];
    const callMessageId = assistantMessageIdentifier(runId, step)!;
    const resultMessageId = toolResultMessageIdentifier(runId, step, call.id)!;
    conversation.appendToolCalls([call], { messageIds: [callMessageId] });
    conversation.appendToolResults(
      [{ callId: call.id, outcome: event.outcome, content: event.output }],
      { messageIds: [resultMessageId] },
    );
    if (openStep === undefined) emitter.dispatch(new ToolsExecutingEvent(step, [call]));
    emitter.dispatch(new ToolsExecutedEvent(step, [call], [result]));
    const stepResult: StepResult = {
      step,
      runId,
      conversation,
      content: '',
      parts: [],
      messageId: undefined,
      toolCalls: [call],
      results: [result],
      final: false,
    };
    runState.steps.push(stepResult);
    emitter.dispatch(new StepCompletedEvent(stepResult));
  }

  const result = Promise.resolve()
    .then(drive)
    .then(
      (runResult) => {
        liveness.settle(toRedactedRunResultSummary(runResult));
        return runResult;
      },
      (error: unknown) => {
        liveness.setStatus('terminal');
        throw error;
      },
    )
    .finally(complete);

  function abort(reason?: string): void {
    cancelRequested = true;
    liveness.setStatus('aborting');
    abortController.abort(reason);
  }

  // A cancel that arrives through the caller's own signal is a cancel like `abort()`.
  if (signal.aborted) {
    abort(typeof signal.reason === 'string' ? signal.reason : undefined);
  } else {
    const onSignalAbort = (): void => {
      cancelRequested = true;
      liveness.setStatus('aborting');
    };
    signal.addEventListener('abort', onSignalAbort, { once: true });
    cleanups.push(() => signal.removeEventListener('abort', onSignalAbort));
  }

  function complete(): void {
    for (const cleanup of cleanups) cleanup();
    emitter.complete();
  }

  const closed = createClosedAcknowledgement({
    result,
    disqualifiesFastPath: () => cancelRequested || signal.aborted,
    hasInFlightWork: () => false,
    resolveOutcome: async () => ({ status: 'completed' }),
  });

  return {
    runId,
    result,
    abort,
    describeHookPlan: () => undefined,
    closed,
    addEventListener: emitter.addEventListener.bind(emitter),
    removeEventListener: emitter.removeEventListener.bind(emitter),
    on: emitter.on.bind(emitter),
    once: emitter.once.bind(emitter),
    subscribe: emitter.subscribe.bind(emitter),
    events: emitter.events.bind(emitter) as ActiveRun['events'],
    toObservable: emitter.toObservable.bind(emitter),
    complete,
    snapshot: () => liveness.snapshot(),
    subscribeSnapshot: (observer, subscriptionOptions) =>
      liveness.subscribeSnapshot(observer, subscriptionOptions),
    [Symbol.dispose](): void {
      abort();
      complete();
    },
  };
}

/** What {@link createExternalAgent} takes. */
export interface CreateExternalAgentOptions {
  /** The agent name exposed to callers. */
  readonly name: string;
  /** A description of the agent's purpose. */
  readonly description?: string | undefined;
  /** The external runtime that executes the agent's turns. */
  readonly runner: ExternalRunner;
}

/** An agent that carries its runner under {@link OPERATIVE_EXTERNAL_RUNNER}. */
export interface ExternalAgent extends RunnableAgent {
  /** Runner used to execute this external agent. */
  readonly [OPERATIVE_EXTERNAL_RUNNER]: ExternalRunner;
}

/** The text a standalone turn answers: the input's text, or the last user turn of a conversation. */
function standaloneTurn(
  input: AgentInput,
  runtime: RuntimeServices,
): { readonly conversation: Conversation; readonly message: string } {
  if (typeof input === 'object' && !Array.isArray(input) && 'conversation' in input) {
    const conversation = new ConversationClass(structuredClone(input.conversation), { runtime });
    const lastUser = conversation.getMessages().findLast((row) => row.role === 'user');
    const content = lastUser?.content;
    const message =
      typeof content === 'string'
        ? content
        : (content ?? []).flatMap((part) => (part.type === 'text' ? [part.text] : [])).join('\n');
    return { conversation, message };
  }
  const payload = input as SessionInputPayload;
  const conversation = new ConversationClass(undefined, { runtime });
  appendAgentInput(conversation, payload);
  return { conversation, message: textOfPayload(payload) };
}

/**
 * Creates a {@link RunnableAgent} whose turns come from `options.runner`. Registered where an
 * agent is (`createBureau({ agents })`), a host that knows the symbol runs it as a session's own
 * run; `run()` drives one turn standalone, with nobody to answer the runner's approvals.
 */
export function createExternalAgent(options: CreateExternalAgentOptions): ExternalAgent {
  const { runner } = options;
  return {
    name: options.name,
    ...(options.description === undefined ? {} : { description: options.description }),
    hasOutput: false,
    [OPERATIVE_EXTERNAL_RUNNER]: runner,
    run(input: AgentInput, context?: AgentRunContext): AgentRun<never, false> {
      const runtime = createDefaultRuntimeServices();
      const turn = standaloneTurn(input, runtime);
      const activeRun = createExternalActiveRun(runner, {
        runtime,
        ...(context?.runId === undefined ? {} : { runId: context.runId }),
        ...(context?.signal === undefined ? {} : { signal: context.signal }),
        agentName: context?.agentName ?? options.name,
        ...(context?.principal === undefined ? {} : { owner: context.principal }),
        message: turn.message,
        conversation: turn.conversation,
      });
      return createAgentRun<never, false>(activeRun);
    },
  };
}
