import { createDefaultRuntimeServices, HookRegistry } from '@lostgradient/lifecycle';
import type { GovernedMemory } from '@lostgradient/memory';
import {
  assertGuardrailsBuild,
  createAgent,
  createSessionTaintTracker,
  declaredTaintThreshold,
  DEFAULT_TAINT_THRESHOLD,
  executeValidator,
  hasDefinitionResolver,
  OPERATIVE_RESOLVE_RUN_OPTIONS,
  persistedSessionTaintOf,
  projectValidatorResult,
  resolveAgentGuardrails,
  scanToolResult,
  stopWhen,
  toJsonSafe,
  type GuardrailsOptions,
  type OperativeExecuteOptions,
  type OperativeHookMap,
  type PersistedSessionTaint,
  type RunEvent,
  type RunResult,
  type SessionTaintedEvent,
  type SessionTaintTracker,
  type Validator,
} from '@lostgradient/operative';
import { Context } from '@temporalio/activity';
import { ApplicationFailure } from '@temporalio/client';
import {
  createToolbox,
  hasSignedApprovalState,
  withToolboxIdempotency,
  type AnyToolbox,
  type ApprovalStateStore,
  type ToolExecutionResult,
  type ToolRequestContext,
  type ToolResultCache,
} from 'armorer';
import {
  Conversation,
  materializeToolResultAsync,
  resolveToolResult,
  type ConversationHistory,
} from 'conversationalist';

import { createAssetTools } from '../asset-tools';
import type { AssetService } from '../assets/types';
import type { BureauMemoryAuthorityOptions } from '../bureau-types/options';
import { BUREAU_PLUGIN_NAME, BUREAU_PLUGIN_VERSION } from '../plugins/bureau-plugin';
import { pluginTool } from '../plugins/plugin-tools';
import { type RunErrorObservation, trackRunFailure } from '../run-outcome-details';
import { withDefaultToolboxRequestContext } from '../run-request-context';
import { extendToolbox } from '../toolbox-additions';
import {
  createMemoryPersistHook,
  createMemoryRecallHook,
  createRunMemoryAuthority,
} from '../run-memory';
import { admitOwnMemoryOnly } from '../memory-admission';
import {
  admitStepAttempt,
  callListKey,
  createCallListGuard,
  createStepTaintRecord,
  savedResultTenant,
  STEP_FAILURES,
  type CallListGuard,
} from './step-calls';
import {
  createStepAskRecords,
  fenceApprovedCall,
  isAsk,
  isHeldApproval,
  settlementEnds,
  settleToolApproval,
  unsettleableApproval,
  unsignedApproval,
  withStepAskRecords,
} from './tool-approval';
import {
  SAVED_RESULT_TTL_MILLISECONDS,
  type ApprovalSettlement,
  type ApprovalSettlementRequest,
  type ChildCallsRequest,
  type ChildCallsSettlement,
  type DeferredChildCall,
  type GoalValidationRequest,
  type HeldApproval,
  type SessionActivities,
  type SessionSeed,
  type StepRequest,
  type StoredRunFailure,
  type StoredRunResult,
  type StoredToolResult,
} from './contract';
import { advanceGoal, type GoalAttemptAuthorizer } from './goal-advance';
import {
  checkScheduleWorkerOptions,
  createScheduleActivities,
  type TemporalScheduleWorkerOptions,
} from './schedule-activities';
import type { ScheduleActivities } from './schedule-contract';
import {
  checkChildAgentOptions,
  createDeferredChildTools,
  isChildRunTool,
  prepareChildAgent,
  recordChildAudit,
  releaseChildAgent,
  type TemporalChildAgentOptions,
} from './child-agents';

type AgentOptions = Parameters<typeof createAgent>[0];
type StepAgentOptions = Pick<
  AgentOptions,
  'generate' | 'instructions' | 'toolbox' | 'guardrails' | 'additionalGuardrails'
> & {
  /**
   * The agents the pinned revision may dispatch as children (COR-3187), as Weft reads an agent
   * file's `children`. A step of a Run that can dispatch holds Weft's five child-run tools only
   * when this is set.
   */
  readonly children?: readonly string[];
};

/** Worker dependencies used to run Temporal session Activities. */
export interface TemporalSessionActivityOptions {
  /**
   * Load the named, pinned definition in the specified scope, or refuse the step. Its `guardrails`
   * and `additionalGuardrails` are the pinned revision's own declaration, with its owner-file and
   * plugin additions, so a revision changes whenever its guardrails change.
   */
  readonly resolveAgent: (
    request: StepRequest,
    signal: AbortSignal,
  ) => StepAgentOptions | undefined | Promise<StepAgentOptions | undefined>;
  /** Load the exact validator revision in the attempt's authorized scope. */
  readonly resolveValidator?: (
    request: GoalValidationRequest,
    signal: AbortSignal,
  ) => Validator | undefined | Promise<Validator | undefined>;
  /**
   * The Worker's guardrail policy for an agent that declares none of its own, as a Weft-backed
   * Bureau's `guardrails` is: a configuration replaces Operative's preset and `false` opts such an
   * agent out. An agent's own declaration takes precedence over it.
   */
  readonly guardrails?: GuardrailsOptions | false;
  /**
   * The governed memory a step recalls from and remembers its answer in, as a Weft-backed Bureau's
   * `memory` is. The host supplies it, built over storage both the host's `bureau.memory` and every
   * Worker process reach. Left out, a step has no memory.
   */
  readonly memory?: GovernedMemory;
  /** The deployment's grant to a step's memory, as a Weft-backed Bureau's `memoryAuthority`. */
  readonly memoryAuthority?: BureauMemoryAuthorityOptions;
  /**
   * The store a step saves its repeat-safe tools' results and its call list in, so it can run again
   * after a lost Activity result without repeating a tool effect. It must compare-and-set across
   * every Worker process and keep entries at least as long as a step's attempts. Left out, a step
   * that may have run any tool keeps one attempt.
   */
  readonly savedResults?: ToolResultCache;
  /**
   * Checks a session's request authority before each of its tool calls, as a Weft-backed Bureau's
   * `requestAuthorityValidator` does (COR-3189). Only an authority Bureau did not issue itself, one
   * whose `authorizationRevision` is neither `bureau:1` nor `bureau:scheduler:1` or that names a
   * workspace, is checked; left out, such an authority runs no tool.
   */
  readonly requestAuthorityValidator?: (context: ToolRequestContext) => boolean | Promise<boolean>;
  /**
   * Checks, before each attempt of a goal run across attempts (COR-3186), that the goal's owner may
   * still run it, and names the validator the owner pinned, as the host's `authorizeGoalAttempt` does
   * for an attempt started on its own. An answer of `undefined`, or another validator, ends the goal
   * before the attempt starts. Left out, the Worker runs no goal's next move; another Worker may.
   */
  readonly authorizeGoalAttempt?: GoalAttemptAuthorizer;
  /**
   * The approval state store a step's held tool calls are bound in (COR-3182): the store the
   * resolved toolbox was built with, with its `approvalSecret`, which must compare and set across
   * every Worker process, so a call one Worker held for approval is settled by any other. Left out,
   * or when the resolved toolbox does not sign approvals in it, a step whose call asks for
   * approval fails with `BUREAU_TOOL_APPROVAL_UNSIGNED`.
   */
  readonly approvalStateStore?: ApprovalStateStore;
  /**
   * The asset service a step's tools publish to (COR-3190): built by the Worker's host over storage
   * that the host's own `bureau.assets` and every Worker process reach, as `memory` is. Each
   * step's toolbox holds Bureau's `bureau:assets-publish` and `bureau:assets-read`, which act as
   * the session's principal; left out, they answer not-found, as on a Weft-backed Bureau built
   * without `assets`.
   */
  readonly assets?: AssetService;
  /**
   * The Worker's child agents (COR-3187): how a child's definition is pinned, Weft's delegation
   * limits, and the ledger every Worker counts a tree's budget in. Left out, a dispatch is
   * refused `unknown-agent`, as no child's definition can be pinned.
   */
  readonly children?: TemporalChildAgentOptions;
  /**
   * The Worker's repeating schedules (COR-3185): the recorder each occurrence is announced through,
   * and the agent definition each occurrence runs. Left out, the Worker runs no schedule's
   * controller Activities, so every Worker of a Bureau with schedules must be given it.
   */
  readonly schedules?: TemporalScheduleWorkerOptions;
}

/**
 * `toolbox` with Bureau's asset tools added, as the built-in plugin contributes them on Weft
 * (COR-3190), with or without an asset service: without one they answer not-found, as they do on
 * a Weft-backed Bureau built without `assets`. An asset they publish or read belongs to the step's
 * principal: the toolbox serves one step of one Run, so that principal is its Run's owner.
 */
function withAssetTools(
  toolbox: AnyToolbox | undefined,
  request: StepRequest,
  assets: AssetService | undefined,
): AnyToolbox {
  const tools = createAssetTools({
    assets: () => assets,
    ownerOfRun: async () => request.principal,
  }).map((tool) => pluginTool(tool, BUREAU_PLUGIN_NAME, BUREAU_PLUGIN_VERSION));
  return toolbox === undefined
    ? createToolbox(tools)
    : extendToolbox(
        toolbox,
        tools.map((tool) => tool.configuration),
      );
}

/** Bureau issues `bureau:1` and `bureau:scheduler:1` itself; any other authority a transport issued. */
function transportIssued(authority: ToolRequestContext['authority']): boolean {
  return (
    authority.workspace !== undefined ||
    (authority.authorizationRevision !== 'bureau:1' &&
      authority.authorizationRevision !== 'bureau:scheduler:1')
  );
}

/**
 * The request authority of a step, from the Workflow's trusted start and never from input. A
 * session whose start carried request authority runs under it, bound to this Run, its context and
 * agent as Weft binds it (COR-3189). Otherwise it is the session's principal acting in the Bureau's
 * scope, with Weft's default grant for a run whose caller states none, and its tenant names both.
 */
function stepRequestContext(request: StepRequest, approvals = false): ToolRequestContext {
  const stated = request.requestContext;
  if (stated !== undefined) {
    return {
      authority: { ...stated.authority, capabilities: [...stated.authority.capabilities] },
      audience: stated.audience ?? 'operator',
      ...(stated.locale === undefined ? {} : { locale: stated.locale }),
      agentId: request.agentName,
      runId: request.executionId,
      sessionId: stepSessionId(request),
    };
  }
  return {
    authority: {
      principalId: request.principal,
      tenantId: savedResultTenant(request.scope, request.principal),
      ownerId: request.principal,
      capabilities: ['tools:execute'],
      authorizationRevision: 'bureau:1',
    },
    // A step that holds approvals binds each to its audience, which is Weft's default for a run
    // whose caller states none (COR-3182).
    ...(approvals ? { audience: 'operator' as const } : {}),
    agentId: request.agentName,
    runId: request.executionId,
  };
}

/**
 * The session a step belongs to: the context its Run continues, or else the Run's own Workflow ID,
 * the part of its execution ID before `@`, which names a session the driver started.
 */
function stepSessionId(request: StepRequest): string {
  return request.sessionId ?? request.executionId.slice(0, request.executionId.lastIndexOf('@'));
}

/**
 * A step's memory hooks, as Weft registers them for a run (COR-41, COR-1546): the Bureau's scope is
 * the tenant, the session's principal the owner and the agent the collection. A Temporal step is a
 * one-step run, so each hook reads the session's step: recall runs on the session's first step,
 * the answer of a step with no tool calls is remembered, and the write's dedupe key is the Run and
 * the session step, so a repeated step writes once and a later step is never taken for it. A
 * recall a detector flags at or above the threshold taints the session through `taint`, which
 * `record` stores before the recall hook returns, and every recall guardrail is told whether the
 * session is tainted now (COR-2107, COR-2197).
 */
function memoryHooks(
  memory: GovernedMemory,
  request: StepRequest,
  options: BureauMemoryAuthorityOptions | undefined,
  taint: {
    readonly tracker: SessionTaintTracker;
    readonly threshold: number;
    readonly sessionTainted: () => boolean;
    readonly record: () => Promise<void>;
  },
): HookRegistry<OperativeHookMap> {
  const authority = createRunMemoryAuthority(
    stepRequestContext(request),
    { runId: request.executionId, tenantId: request.scope, ownerId: request.principal },
    options,
  );
  const target = { collection: request.agentName, sessionId: stepSessionId(request) };
  const { tracker, threshold, sessionTainted, record } = taint;
  const recall = createMemoryRecallHook(
    memory,
    authority,
    target,
    async (detection, step) => {
      if (detection.confidence < threshold) return;
      tracker.taint({
        reason: `Recalled memory flagged by ${detection.detector} (${detection.category})`,
        detector: detection.detector,
        category: detection.category,
        confidence: detection.confidence,
        step,
        provenance: 'recalled-memory',
      });
      await tracker.settled();
      // The recall quarantined the flagged record, so a later attempt of this step cannot raise the
      // taint again: it is stored before the hook returns, as Weft stores it (COR-2105).
      await record();
    },
    sessionTainted,
    // A Worker holds no record of who shaped a run (COR-3235).
    stepRequestContext(request).authority.workspace === undefined ? undefined : admitOwnMemoryOnly,
  );
  const persist = createMemoryPersistHook(memory, authority, target, request.executionId);
  const hooks = new HookRegistry<OperativeHookMap>();
  hooks.on('prepareStep', (context) => recall({ ...context, step: request.step - 1 }), {
    id: 'bureau:memory-recall',
    replay: 'effectful',
  });
  hooks.on(
    'onStep',
    async (context) => {
      if (context.toolCalls.length > 0) return;
      await persist({ ...context, step: request.step });
    },
    { id: 'bureau:memory-persist', replay: 'effectful' },
  );
  return hooks;
}

/**
 * The confidence at which a flagged recall taints the session, judged as Weft judges it (COR-2385):
 * the agent's own declared threshold, then the Worker's policy's, then Operative's default.
 */
function recallTaintThreshold(
  definition: StepAgentOptions,
  inherited: GuardrailsOptions | false | undefined,
): number {
  return (
    declaredTaintThreshold(definition) ??
    (inherited === false ? undefined : inherited?.taint?.taintThreshold) ??
    DEFAULT_TAINT_THRESHOLD
  );
}

/**
 * Fails the step before any tool runs when the guardrails resolved for the pinned revision cannot
 * be built: guardrails decide what an agent may do, so a step never runs without them.
 */
function assertStepGuardrails(
  definition: StepAgentOptions,
  inherited: GuardrailsOptions | false | undefined,
): void {
  try {
    const resolved = resolveAgentGuardrails(
      definition.guardrails,
      inherited,
      definition.additionalGuardrails,
    );
    if (resolved !== undefined) assertGuardrailsBuild(resolved);
  } catch (error) {
    throw ApplicationFailure.nonRetryable(
      `The guardrails of the pinned Bureau agent revision cannot be built: ${errorMessage(error)}`,
      'BUREAU_GUARDRAILS_UNAVAILABLE',
    );
  }
}

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

/**
 * What the step's run said of the error that ends it (COR-3188), read from its events as a Weft
 * run's feed reads them (`trackRunFailure`): its `RunErrorEvent`'s code, kind and step, and the
 * call whose error it carries. The run counts its steps from zero and runs this step alone, so its
 * step is the Run's `step`. `undefined` when the run raised no such event.
 */
async function runFailureOf(
  run: AsyncIterable<RunEvent>,
  runId: string,
  step: number,
): Promise<StoredRunFailure | undefined> {
  let observed: RunErrorObservation | undefined;
  const failure = trackRunFailure(runId, {
    record: (_runId, event) => {
      observed = event;
    },
  });
  try {
    for await (const event of run) {
      const fields = event as unknown as Record<string, unknown>;
      if (event.type === 'tool.settled') failure.toolSettled(fields);
      else if (event.type === 'run.error') failure.runError(fields);
    }
  } catch {
    // A run whose events end in an error still answers its result, which the step reads.
  }
  if (observed === undefined) return undefined;
  const { code, kind } = observed.error;
  if (typeof code !== 'string' || typeof kind !== 'string') return undefined;
  return {
    code,
    kind,
    step: step - 1 + observed.step,
    ...(observed.toolCall === undefined
      ? {}
      : { toolCall: { name: observed.toolCall.name, callId: observed.toolCall.callId } }),
  };
}

function storeResult(
  result: RunResult,
  request: StepRequest,
  failure: StoredRunFailure | undefined,
): StoredRunResult {
  const { conversation, steps, error, schemaValidation, ...data } = result;
  return {
    ...data,
    conversation: conversation.current,
    steps: steps.map(({ conversation: _conversation, ...step }) => ({
      ...step,
      step: request.step,
      runId: request.executionId,
      results: step.results.map(({ result: rawValue, stream: _stream, ...settled }) => ({
        ...settled,
        result: toJsonSafe(rawValue),
      })),
    })),
    ...(error === undefined ? {} : { error: errorMessage(error) }),
    // Only a result that ends in an error carries why, as only a failed Weft task keeps a failure.
    ...(error === undefined || failure === undefined ? {} : { failure }),
    ...(schemaValidation === undefined
      ? {}
      : {
          schemaValidation: {
            success: schemaValidation.success,
            ...(schemaValidation.error === undefined
              ? {}
              : { error: errorMessage(schemaValidation.error) }),
          },
        }),
  };
}

/**
 * Admits one attempt of a step before it does anything else that can fail or take effect, such as
 * resolving its agent (COR-3179): the attempt records itself, and a later attempt runs only when
 * every earlier one recorded itself too. An attempt that fails after it is admitted and before it
 * generates leaves its record, so the next attempt runs. Without a store, a later attempt fails
 * before anything runs, since nothing shows what an earlier attempt did. Returns the attempt.
 */
async function admitAttempt(
  request: StepRequest,
  savedResults: ToolResultCache | undefined,
): Promise<number> {
  const { attempt } = Context.current().info;
  if (savedResults === undefined) {
    if (attempt > 1) {
      throw ApplicationFailure.nonRetryable(
        'A step run without a saved-result store cannot run again.',
        STEP_FAILURES.notRepeatable,
      );
    }
    return attempt;
  }
  await admitStepAttempt({
    store: savedResults,
    tenant: savedResultTenant(request.scope, request.principal),
    executionId: request.executionId,
    step: request.step,
    attempt,
  });
  return attempt;
}

/**
 * How one admitted attempt of a step runs its tools (COR-3179). With a saved-result store, Bureau
 * wraps the resolved toolbox itself, so its repeat-safe tools save their results under the
 * principal's own tenant, and the attempt's calls pass the call-list guard before any runs; a
 * toolbox the host wrapped is not trusted as repeat-safe.
 */
function stepTools(
  request: StepRequest,
  definition: StepAgentOptions,
  savedResults: ToolResultCache | undefined,
  attempt: number,
  validator: TemporalSessionActivityOptions['requestAuthorityValidator'],
  approvals = false,
  delegating = false,
): {
  readonly guard?: CallListGuard;
  readonly options: { toolbox?: AnyToolbox; executeOptions?: OperativeExecuteOptions };
} {
  const requestContext = stepRequestContext(request, approvals);
  const toolbox = wrappedTools(request, definition.toolbox, savedResults, validator, approvals);
  const options = {
    ...(toolbox === undefined ? {} : { toolbox }),
    executeOptions: { requestContext },
  };
  if (savedResults === undefined) {
    // A step that holds approvals always states its request, which binds each approval.
    return request.requestContext === undefined && !approvals ? { options: {} } : { options };
  }
  const tenant = savedResultTenant(request.scope, request.principal);
  const asks = approvals
    ? createStepAskRecords({
        store: savedResults,
        tenant,
        executionId: request.executionId,
        step: request.step,
        toolbox: definition.toolbox,
      })
    : undefined;
  const guard = createCallListGuard({
    store: savedResults,
    key: callListKey(tenant, request.executionId, request.step),
    attemptId: `${request.executionId}/${request.step}/${attempt}`,
    toolbox: definition.toolbox,
    ...(asks === undefined && !delegating
      ? {}
      : {
          // A child-run call runs nothing in the step: the Workflow answers it, once, from the
          // committed result, so a later attempt may make it again (COR-3187).
          asked: async (call, occurrence) =>
            (delegating && isChildRunTool(definition.toolbox, call.name)) ||
            (asks !== undefined && (await asks.read(call, occurrence)) !== undefined),
        }),
  });
  return {
    guard,
    options:
      asks === undefined || toolbox === undefined
        ? options
        : { ...options, toolbox: withStepAskRecords(toolbox, asks) },
  };
}

/**
 * The step's toolbox as Bureau wraps it: with a saved-result store, its repeat-safe tools save
 * their results under the principal's own tenant, and a session's stated authority is checked
 * before each call, outside the saved results, so a call it no longer allows neither runs nor
 * returns a saved result (COR-3189). An approved call resumes through the same toolbox
 * (COR-3182).
 */
function wrappedTools(
  request: StepRequest,
  tools: AnyToolbox | undefined,
  savedResults: ToolResultCache | undefined,
  validator: TemporalSessionActivityOptions['requestAuthorityValidator'],
  approvals: boolean,
): AnyToolbox | undefined {
  if (tools === undefined) return undefined;
  const saving =
    savedResults === undefined
      ? tools
      : withToolboxIdempotency(tools, {
          cache: savedResults,
          tenantId: savedResultTenant(request.scope, request.principal),
          defaultTTL: SAVED_RESULT_TTL_MILLISECONDS,
          createAttemptId: () => crypto.randomUUID(),
        });
  return request.requestContext === undefined
    ? saving
    : withDefaultToolboxRequestContext(
        saving,
        stepRequestContext(request, approvals),
        () => validator,
        createDefaultRuntimeServices(),
      );
}

/** The deferred child-run calls in the order the step asked for them, which the Workflow answers in. */
function inCallOrder(
  deferred: readonly DeferredChildCall[],
  calls: readonly { readonly id: string }[],
): DeferredChildCall[] {
  const order = new Map(calls.map(({ id }, index) => [id, index]));
  return deferred.toSorted(
    (left, right) =>
      (order.get(left.callId) ?? Number.MAX_SAFE_INTEGER) -
      (order.get(right.callId) ?? Number.MAX_SAFE_INTEGER),
  );
}

/** Whether a tool started in an earlier attempt and recorded no result. */
function unknownOutcome(result: RunResult): boolean {
  return result.steps.some((step) =>
    step.results.some(
      (settled: ToolExecutionResult) => settled.idempotency?.outcome === 'unknown-outcome',
    ),
  );
}

function addPendingInput(request: StepRequest, instructions: StepAgentOptions['instructions']) {
  const { seed, pending } = request;
  if (pending.length === 0) return seed;
  const history =
    typeof seed === 'object' && 'conversation' in seed ? seed.conversation : undefined;
  const conversation = new Conversation(history);
  const append = (payload: Exclude<SessionSeed, { conversation: unknown }>) => {
    conversation.appendMessages({
      role: 'user',
      content:
        typeof payload === 'string'
          ? payload
          : payload.map((part) =>
              part.type === 'text' ? { type: 'text', text: part.text } : part,
            ),
    });
  };
  if (history === undefined) {
    if (typeof instructions === 'string') {
      conversation.appendMessages({ role: 'system', content: instructions });
    }
    if (typeof seed === 'string' || !('conversation' in seed)) append(seed);
  }
  for (const payload of pending) append(payload);
  return { conversation: conversation.current };
}

/** Register the certified single Operative step and its cancellation with a Temporal Worker. */
export function createTemporalSessionActivities({
  resolveAgent,
  resolveValidator,
  guardrails,
  memory,
  memoryAuthority,
  savedResults,
  requestAuthorityValidator,
  authorizeGoalAttempt,
  approvalStateStore,
  assets,
  children,
  schedules,
}: TemporalSessionActivityOptions): SessionActivities & Partial<ScheduleActivities> {
  checkChildAgentOptions(children);
  checkScheduleWorkerOptions(schedules);
  // Initialized once per Worker, as a Weft-backed Bureau initializes its memory once; a failed
  // initialization is tried again by the next step.
  let memoryReady: Promise<void> | undefined;
  const initializeMemory = (governed: GovernedMemory) => {
    memoryReady ??= governed.init().catch((error: unknown) => {
      memoryReady = undefined;
      throw error;
    });
    return memoryReady;
  };
  // A step carries a context or request authority only as `bureauContextAgentStep`, which a Worker
  // from before contexts does not register, so no Worker runs such a step without them.
  const agentStep =
    (
      contextual: boolean,
      approvals = false,
      delegating = false,
    ): SessionActivities['bureauAgentStep'] =>
    async (request) =>
      runCancellableActivity(async (signal) => {
        if (!contextual && (request.requestContext ?? request.sessionId) !== undefined) {
          throw ApplicationFailure.nonRetryable(
            'The step carries a context or request authority its Activity type does not take.',
            'BUREAU_CONTEXT_STEP_MISMATCH',
          );
        }
        return runStep(request, signal, approvals, delegating);
      });
  /**
   * The pinned definition a step or settlement runs, whose guardrails can be built, and the agents
   * it may dispatch as children (COR-3187), which are no option of the agent itself.
   */
  async function pinnedAgent(request: StepRequest, signal: AbortSignal) {
    const resolved = await resolveAgent(request, signal);
    if (resolved === undefined) {
      throw ApplicationFailure.nonRetryable(
        'The pinned Bureau agent definition is unavailable.',
        'BUREAU_DEFINITION_UNAVAILABLE',
      );
    }
    assertStepGuardrails(resolved, guardrails);
    const { children: allowed, ...definition } = resolved;
    return {
      definition: { ...definition, toolbox: withAssetTools(definition.toolbox, request, assets) },
      allowed,
    };
  }
  async function pinnedDefinition(request: StepRequest, signal: AbortSignal) {
    const pinned = await pinnedAgent(request, signal);
    return pinned.definition;
  }
  /**
   * The pinned definition a step of a Run that can dispatch runs, with Weft's child-run tools when
   * its agent names its children (COR-3187), and those tools. They run nothing: each leaves its
   * call for the Workflow to answer. A settlement of such a Run's approval resumes the call through
   * the same toolbox, so an approved child-run call is found there (correction 1).
   */
  async function delegatingAgent(request: StepRequest, signal: AbortSignal, delegating: boolean) {
    const pinned = await pinnedAgent(request, signal);
    const childTools =
      delegating && pinned.allowed !== undefined
        ? createDeferredChildTools({
            allowed: pinned.allowed,
            principal: request.principal,
            assets,
          })
        : undefined;
    const definition =
      childTools === undefined
        ? pinned.definition
        : {
            ...pinned.definition,
            toolbox: extendToolbox(
              pinned.definition.toolbox,
              childTools.tools.map((tool) => tool.configuration),
            ),
          };
    return { definition, childTools };
  }
  async function runStep(
    request: StepRequest,
    signal: AbortSignal,
    approvals: boolean,
    delegating: boolean,
  ): ReturnType<SessionActivities['bureauAgentStep']> {
    const attempt = await admitAttempt(request, savedResults);
    const { definition, childTools } = await delegatingAgent(request, signal, delegating);
    const { guard, options } = stepTools(
      request,
      definition,
      savedResults,
      attempt,
      requestAuthorityValidator,
      approvals,
      delegating,
    );
    // The session's taint starts each step's tracker, and a taint this step raises is carried
    // to the next by the Workflow, as Weft carries it in session metadata. With a saved-result
    // store, a taint a flagged recall raised in an earlier attempt of this step holds for this
    // one too; without one, a step makes one attempt and the taint lives in this closure alone.
    const taintRecord =
      savedResults === undefined
        ? undefined
        : createStepTaintRecord({
            store: savedResults,
            tenant: savedResultTenant(request.scope, request.principal),
            executionId: request.executionId,
            step: request.step,
          });
    const recorded = await taintRecord?.read();
    let raised: PersistedSessionTaint | undefined = recorded;
    const raise = (event: SessionTaintedEvent) => {
      raised ??= persistedSessionTaintOf(event, Date.now(), request.executionId);
    };
    let taintFailure: ApplicationFailure | undefined;
    let taintStored = recorded !== undefined;
    const recordTaint = async () => {
      if (taintRecord === undefined || raised === undefined || taintStored) return;
      taintStored = true;
      try {
        raised = await taintRecord.write(raised);
      } catch (error) {
        taintFailure =
          error instanceof ApplicationFailure
            ? error
            : ApplicationFailure.nonRetryable(errorMessage(error), STEP_FAILURES.taintUnrecorded);
      }
    };
    if (memory !== undefined) await initializeMemory(memory);
    const sessionTaint = request.taint ?? recorded;
    const hooks =
      memory === undefined
        ? undefined
        : memoryHooks(memory, request, memoryAuthority, {
            tracker: createSessionTaintTracker({
              ...(sessionTaint === undefined ? {} : { initial: sessionTaint }),
              onTainted: raise,
              runId: request.executionId,
            }),
            threshold: recallTaintThreshold(definition, guardrails),
            // Tainted from an earlier step or attempt, or by any check of this one.
            sessionTainted: () => request.taint !== undefined || raised !== undefined,
            record: recordTaint,
          });
    const { generate } = definition;
    const agent = createAgent({
      ...definition,
      ...options,
      ...(hooks === undefined ? {} : { hooks }),
      // The calls a generation asks for pass the guard before any of them runs, and a step whose
      // taint could not be recorded generates nothing.
      generate: async (context) => {
        if (taintFailure !== undefined) throw taintFailure;
        if (guard?.failure !== undefined) throw guard.failure;
        const response = await generate({ ...context, step: request.step - 1 });
        await guard?.admit(response.toolCalls ?? []);
        return response;
      },
      maximumSteps: 1,
      stopWhen: stopWhen.maximumSteps(1),
    });
    const input = addPendingInput(request, definition.instructions);
    const run = agent.run(input, {
      agentName: request.agentName,
      signal,
      ...(guardrails === undefined ? {} : { inheritedGuardrails: guardrails }),
      sessionTaint: {
        ...(request.taint === undefined ? {} : { initial: request.taint }),
        onTainted: raise,
      },
    });
    // Read from the run's first event, before anything is awaited, so no event is missed.
    const failure = runFailureOf(run, run.id, request.step);
    const result = await run.result();
    signal.throwIfAborted();
    if (taintFailure !== undefined) throw taintFailure;
    // An earlier attempt still running after Temporal gave up on it can flag the recall, and
    // quarantine its record, after this attempt read the step's taint: read it again, so the
    // step reports every taint recorded before the re-read. An earlier attempt that stalls past
    // it can still record one later.
    raised ??= await taintRecord?.read();
    if (guard?.failure !== undefined) throw guard.failure;
    if (guard !== undefined && unknownOutcome(result)) {
      throw ApplicationFailure.nonRetryable(
        'A tool the step started earlier recorded no result, so its effect is unknown.',
        STEP_FAILURES.outcomeUnknown,
      );
    }
    // A call held for approval waits for its owner, whichever Worker settles the decision, so its
    // approval must be one any of them can resume (COR-3182).
    const unheld = approvals
      ? result.steps
          .flatMap((step) => step.results)
          .find(
            (settled) =>
              isAsk(settled) && !isHeldApproval(settled, definition.toolbox, approvalStateStore),
          )
      : undefined;
    if (unheld !== undefined) throw unsignedApproval(unheld.toolName);
    const stored = storeResult(result, request, await failure);
    const last = stored.steps.at(-1);
    return {
      result: stored,
      finished: stored.error !== undefined || last === undefined || last.toolCalls.length === 0,
      ...(raised === undefined ? {} : { taint: raised }),
      ...(childTools === undefined
        ? {}
        : { childCalls: inCallOrder(childTools.deferred(), last?.toolCalls ?? []) }),
    };
  }
  /**
   * Settles a decided tool approval (COR-3182) with the toolbox, request authority and guardrails
   * the step that asked had, so the approval's binding matches and a guardrail scans the approved
   * call's result as Weft's does.
   */
  async function settleApproval(
    request: ApprovalSettlementRequest,
    signal: AbortSignal,
    delegating = false,
  ): Promise<ApprovalSettlement> {
    const { activityId, attempt, retryPolicy } = Context.current().info;
    const activity = { id: activityId, attempt, maximumAttempts: retryPolicy?.maximumAttempts };
    const tenant = savedResultTenant(request.scope, request.principal);
    const settleable = async () => {
      const { definition: pinned, childTools } = await delegatingAgent(request, signal, delegating);
      const pinnedTools = pinned.toolbox;
      if (
        approvalStateStore === undefined ||
        pinnedTools === undefined ||
        !hasSignedApprovalState(pinnedTools, approvalStateStore)
      ) {
        throw unsettleableApproval(request.approval.toolName);
      }
      return { definition: pinned, tools: pinnedTools, approvalStateStore, childTools };
    };
    let prepared: Awaited<ReturnType<typeof settleable>>;
    try {
      prepared = await settleable();
    } catch (error) {
      // A failure no later attempt retries, non-retryable or on the last attempt, answers the
      // approver, so this attempt claims the call first: an earlier attempt that stalled before
      // its own claim then never runs it. A failure Temporal retries leaves the claim to the
      // attempt that settles.
      if (settlementEnds(error, activity)) {
        await fenceApprovedCall(request, { savedResults, tenant, activity });
      }
      throw error;
    }
    const { definition, tools, childTools } = prepared;
    const toolbox = wrappedTools(request, tools, savedResults, requestAuthorityValidator, true);
    const requestContext = stepRequestContext(request, true);
    const scanner = resultScanner(definition, request);
    const settled = await settleToolApproval(request, {
      activity,
      toolbox: toolbox ?? tools,
      tools,
      approvalStateStore: prepared.approvalStateStore,
      savedResults,
      tenant,
      requestContext,
      authorityCurrent: async () =>
        request.requestContext === undefined ||
        !transportIssued(requestContext.authority) ||
        (requestAuthorityValidator !== undefined &&
          (await requestAuthorityValidator(requestContext))),
      // The approved call has run, so its scan reads no abort signal, as Weft's passes none. At
      // step 0, as Weft scans an approved call, which runs outside any step of the run.
      scan: (executed) =>
        scanner.scan(executed, 0, 'A guardrail refused the result of an approved call'),
      signal,
      // An approved child-run call ran nothing, so a later attempt answers it again.
      ...(childTools === undefined
        ? {}
        : {
            rerun: (approval: HeldApproval, executed: unknown) => {
              const id = tools.getTool(approval.toolName)?.id;
              return id === undefined ? undefined : childTools.rerun(id, executed, approval.callId);
            },
          }),
    });
    // Its outcome stands whatever the attempt's signal reads now: once the call is claimed, the
    // settlement runs to its end, as Weft's resolve does.
    const raised = scanner.raised();
    const withTaint =
      settled.status === 'settled' && raised !== undefined
        ? { ...settled, taint: raised }
        : settled;
    if (withTaint.status !== 'settled' || request.decision.decision !== 'approve') {
      return withTaint;
    }
    // The approved child-run call the Workflow answers, under the call ID of the waiting row.
    const childCall = childTools
      ?.deferred()
      .find(({ callId }) => callId === request.approval.callId);
    return childCall === undefined
      ? withTaint
      : { ...withTaint, childCall: { callId: request.callId, request: childCall.request } };
  }
  /**
   * Scans results with the guardrails of the pinned definition a session runs, and keeps the first
   * taint a scan raises: one a guardrail raised itself, or, when a guardrail refused a result and
   * raised none, one for the refusal, as Weft taints a session whose answer a guardrail refused
   * (COR-2299, COR-2387).
   */
  function resultScanner(
    definition: StepAgentOptions,
    request: StepRequest & { readonly seed: { readonly conversation: ConversationHistory } },
  ) {
    let raised: PersistedSessionTaint | undefined;
    const raise = (event: SessionTaintedEvent) => {
      raised ??= persistedSessionTaintOf(event, Date.now(), request.executionId);
    };
    const agent = createAgent({ ...definition, maximumSteps: 1 });
    const conversation = request.seed.conversation;
    return {
      raised: () => raised,
      async scan(executed: ToolExecutionResult, step: number, refusal: string) {
        if (!hasDefinitionResolver(agent)) return executed;
        const resolved = await agent[OPERATIVE_RESOLVE_RUN_OPTIONS]('', {
          agentName: request.agentName,
          ...(guardrails === undefined ? {} : { inheritedGuardrails: guardrails }),
          sessionTaint: {
            ...(request.taint === undefined ? {} : { initial: request.taint }),
            onTainted: raise,
          },
        });
        const scanned = await scanToolResult(executed, {
          hooks: resolved.hooks,
          conversation: new Conversation(conversation),
          step,
        });
        if (scanned.blocked && request.taint === undefined) {
          raise({
            reason: refusal,
            detector: scanned.tripwire?.guardrailName ?? 'tool-result-scan',
            category:
              scanned.tripwire?.category ??
              (scanned.failed === true ? 'detector-failure' : 'blocked-tool-result'),
            confidence: scanned.tripwire?.confidence ?? 1,
            step,
            provenance: 'tool-result',
          });
        }
        return scanned.result;
      },
    };
  }
  /**
   * Writes the Workflow's answers to a step's child-run calls over their pending rows (COR-3187),
   * each scanned first with the parent's guardrails at the asking step, as Weft scans a child's
   * answer at the step that parked. It reads no store and starts, waits on or cancels nothing, so
   * every attempt writes the same rows.
   */
  async function settleChildCalls(
    request: ChildCallsRequest,
    signal: AbortSignal,
  ): Promise<ChildCallsSettlement> {
    const definition = await pinnedDefinition(request, signal);
    const scanner = resultScanner(definition, request);
    let history = request.seed.conversation;
    const results: { callId: string; result: StoredToolResult }[] = [];
    for (const { callId, toolName, answer } of request.answers) {
      const executed: ToolExecutionResult = {
        callId,
        toolCallId: callId,
        toolName,
        outcome: 'success',
        content: answer,
        result: answer,
      };
      // An approved call's answer is scanned as Weft scans an approved call's result: at step 0,
      // outside any step of the Run (correction 1).
      const scanned = await scanner.scan(
        executed,
        request.approved === true ? 0 : request.step - 1,
        request.approved === true
          ? 'A guardrail refused the result of an approved call'
          : 'A guardrail refused the answer of a durable child wait',
      );
      history = resolveToolResult(history, callId, await materializeToolResultAsync(scanned));
      const { stream: _stream, result: raw, ...settled } = scanned;
      results.push({ callId, result: { ...settled, result: toJsonSafe(raw) } });
    }
    signal.throwIfAborted();
    const raised = scanner.raised();
    return { conversation: history, results, ...(raised === undefined ? {} : { taint: raised }) };
  }
  return {
    // A repeating schedule's controller (COR-3185), on a Worker that runs schedules.
    ...(schedules === undefined ? {} : createScheduleActivities(schedules)),
    bureauAgentStep: agentStep(false),
    bureauRetryingAgentStep: agentStep(false),
    bureauContextAgentStep: agentStep(true),
    bureauApprovalAgentStep: agentStep(true, true),
    bureauDelegatingAgentStep: agentStep(true, true, true),
    bureauSettleToolApproval: (request) =>
      runCancellableActivity((signal) => settleApproval(request, signal)),
    bureauSettleDelegatingToolApproval: (request) =>
      runCancellableActivity((signal) => settleApproval(request, signal, true)),
    bureauPrepareChildAgent: (request) =>
      runCancellableActivity((signal) => prepareChildAgent(request, children, signal)),
    bureauReleaseChildAgent: (request) => releaseChildAgent(request, children?.ledger),
    bureauRecordChildAudit: (request) => recordChildAudit(request, children?.audit),
    bureauSettleChildCalls: (request) =>
      runCancellableActivity((signal) => settleChildCalls(request, signal)),
    bureauAdvanceGoal: (request) => advanceGoal(request, authorizeGoalAttempt),
    async bureauValidateGoalAttempt(request) {
      return runCancellableActivity(async (signal) => {
        const validator = await resolveValidator?.(request, signal);
        const {
          validator: pinned,
          goalId,
          attemptIndex,
          configuration,
          timeoutMs,
        } = request.attempt;
        if (
          validator?.identity.name !== pinned.name ||
          validator.identity.version !== pinned.version
        ) {
          throw ApplicationFailure.nonRetryable(
            'The pinned Bureau goal validator is unavailable.',
            'BUREAU_VALIDATOR_UNAVAILABLE',
          );
        }
        const conversation = new Conversation(request.result.conversation);
        const execution = await executeValidator(
          validator,
          {
            goalRunId: goalId,
            attemptId: request.attemptId,
            attemptIndex,
            principal: request.principal,
            history: [],
            result: {
              ...request.result,
              conversation,
              steps: request.result.steps.map((step) => ({ ...step, conversation })),
            },
            // A goal's configuration, which the Bureau's catalog parsed when it was created.
            ...(configuration === undefined ? {} : { configuration }),
          },
          signal,
          { runtime: createDefaultRuntimeServices(), timeoutMs },
        );
        signal.throwIfAborted();
        return projectValidatorResult({ identity: pinned, ...execution });
      });
    },
  };
}

async function runCancellableActivity<T>(run: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const context = Context.current();
  context.heartbeat();
  const pulse = setInterval(() => context.heartbeat(), 1000);
  try {
    return await run(context.cancellationSignal);
  } finally {
    clearInterval(pulse);
  }
}
