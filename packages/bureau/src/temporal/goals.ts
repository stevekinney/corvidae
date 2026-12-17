/**
 * COR-3186: `bureau.goals` for a goal run on Temporal.
 *
 * A goal is a controller Workflow (`bureauGoalController`) whose state is the goal's record: Bureau
 * keeps no index. Its Workflow ID is derived from the Bureau's scope and the goal ID alone, so a goal
 * ID names one goal whoever owns it, as on Weft, and every read describes it directly; the owner is
 * in its memo. A running goal answers its record through a Query, and an ended one through its
 * result, which needs no Worker.
 */

import { createHash } from 'node:crypto';

import { createDefaultRuntimeServices } from '@lostgradient/lifecycle';
import {
  createFreshAttemptSession,
  FreshAttemptArtifactError,
  type FreshAttemptSourceResolver,
  GoalConfigurationError,
} from '@lostgradient/operative';
import {
  type Client,
  WorkflowExecutionAlreadyStartedError,
  type WorkflowHandle,
  WorkflowNotFoundError,
} from '@temporalio/client';
import { z } from 'zod';

import { BureauError } from '../bureau-errors';
import { canonicalJson } from '../canonical-json';
import {
  createGoalState,
  GoalObjectiveTooLargeError,
  GoalRunIdError,
  type GoalState,
  InvalidGoalStateError,
  isTerminalGoalStatus,
} from '../goal-state';
import type {
  BureauGoalActiveWork,
  BureauGoalCancelOutcome,
  BureauGoalCreateOutcome,
  BureauGoalCreateRejectionCode,
  BureauGoalRequest,
} from '../goal-types';
import { configurationOf } from '../goals';
import { ownerOrLocal } from '../owner-of-record';
import { principalAllows } from '../principal-allows';
import type {
  AgentExecutionGoalCreateOptions,
  AgentExecutionGoals,
} from '../weft-execution-driver';
import {
  type GoalAttemptPlan,
  type GoalCancelResult,
  goalCancelUpdate,
  type GoalControllerIdentity,
  type GoalControllerStart,
  goalControllerWorkflowName,
  goalMemoKey,
  goalStateQuery,
  type TemporalAgentDefinition,
} from './contract';
import { endedForDeterminism } from './goal-advance';

/** The aggregate bounds a Weft goal may carry and a Temporal goal refuses by name. */
const AGGREGATE_BOUNDS = [
  'maximumTotalDurationMs',
  'maximumTotalSteps',
  'maximumTotalTokens',
  'maximumTotalCostUsd',
] as const;

/**
 * Weft's record rules require an aggregate bound, which a Temporal goal refuses. A record is built
 * and checked with this one, which no goal reaches, and holds none.
 */
const EVALUATION_BOUND = { maximumTotalSteps: Number.MAX_SAFE_INTEGER } as const;

const identitySchema = z.object({
  version: z.literal(1),
  scope: z.string().min(1),
  principal: z.string().min(1),
  goalRunId: z.string().min(1),
  digest: z.string().regex(/^[0-9a-f]{64}$/),
});

function digest(value: unknown): string {
  return createHash('sha256').update(canonicalJson(value)).digest('hex');
}

export interface TemporalGoalsOptions {
  readonly scope: string;
  readonly client: Pick<Client, 'workflow'>;
  readonly taskQueue: string;
  /** The agent's pinned definition, as the driver resolves it for a session. */
  readonly definitionOf: (agentName: string) => Promise<TemporalAgentDefinition | undefined>;
  /** Vouches for a `fresh-from-artifact` goal's handoff artifact when the goal is created. */
  readonly resolveFreshAttemptSource?: FreshAttemptSourceResolver | undefined;
}

/** The part of `bureau.goals` a goal on Temporal serves, and whether a goal is one. */
export type TemporalGoals = AgentExecutionGoals;

interface FoundGoal {
  readonly identity: GoalControllerIdentity;
  readonly handle: WorkflowHandle;
  readonly running: boolean;
}

export function createTemporalGoals(options: TemporalGoalsOptions): TemporalGoals {
  const { scope, client, taskQueue, definitionOf, resolveFreshAttemptSource } = options;
  const workflows = client.workflow;
  const scopePrefix = `bureau-goal-${digest([scope])}-`;
  const controllerId = (goalRunId: string) => `${scopePrefix}${digest([goalRunId])}`;

  function identityOf(memo: Record<string, unknown> | undefined) {
    const identity = identitySchema.safeParse(memo?.[goalMemoKey]);
    return identity.success && identity.data.scope === scope ? identity.data : undefined;
  }

  async function describeController(workflowId: string): Promise<FoundGoal | undefined> {
    const handle = workflows.getHandle(workflowId);
    try {
      const description = await handle.describe();
      if (description.type !== goalControllerWorkflowName) return undefined;
      const identity = identityOf(description.memo);
      if (identity === undefined) return undefined;
      return { identity, handle, running: description.status.name === 'RUNNING' };
    } catch (error) {
      if (error instanceof WorkflowNotFoundError) return undefined;
      throw error;
    }
  }

  async function controllers(): Promise<FoundGoal[]> {
    const found: FoundGoal[] = [];
    const query = `WorkflowType = '${goalControllerWorkflowName}' AND WorkflowId STARTS_WITH '${scopePrefix}'`;
    for await (const info of workflows.list({ query })) {
      const identity = identityOf(info.memo);
      if (identity !== undefined && info.workflowId === controllerId(identity.goalRunId)) {
        found.push({
          identity,
          handle: workflows.getHandle(info.workflowId),
          running: info.status.name === 'RUNNING',
        });
      }
    }
    return found;
  }

  /** The goal `goalRunId`, when `principal` may read it; a trusted read without one reads any. */
  async function find(goalRunId: string, principal: string | undefined) {
    if (typeof goalRunId !== 'string' || goalRunId.length === 0) return undefined;
    const found = await describeController(controllerId(goalRunId));
    return found?.identity.goalRunId === goalRunId &&
      principalAllows(principal, found.identity.principal)
      ? found
      : undefined;
  }

  /** The record a controller holds: queried while it runs, its result once it has ended. */
  async function recordOf(found: FoundGoal): Promise<GoalState | undefined> {
    if (!found.running) {
      try {
        const ended: GoalState | undefined = await found.handle.result();
        if (ended !== undefined) return ended;
      } catch {
        // A controller that failed has no result; its last record is still answered by a Query.
      }
    }
    return found.handle.query<GoalState>(goalStateQuery);
  }

  const rejected = (
    code: BureauGoalCreateRejectionCode,
    reason: string,
  ): BureauGoalCreateOutcome => ({ outcome: 'rejected', code, reason });

  /** The record the request describes, or the refusal it earns, by Weft's own record rules. */
  function recordFor(
    request: BureauGoalRequest,
    goalRunId: string,
    principal: string,
    settled: AgentExecutionGoalCreateOptions | undefined,
  ): GoalState | BureauGoalCreateOutcome {
    try {
      const built = createGoalState({
        goalRunId,
        identity: request.identity,
        objective: {
          agentName: request.agentName,
          prompt: request.prompt,
          ...(request.instructions === undefined ? {} : { instructions: request.instructions }),
        },
        validator: { name: request.validator.name, version: request.validator.version },
        // The configuration as the Bureau's catalog parsed it, as Weft records it.
        validatorConfiguration: settled?.validatorConfiguration,
        requireDeterministicValidation: request.requireDeterministicValidation,
        validatorTimeoutMs: request.validatorTimeoutMs,
        conversationPolicy: request.conversationPolicy ?? { kind: 'continue' },
        retryPolicy: request.retryPolicy,
        bounds: { ...request.bounds, ...EVALUATION_BOUND },
        principal,
        ...(settled?.source === undefined ? {} : { source: settled.source }),
        now: new Date().toISOString(),
      });
      // The record keeps Weft's own `workflowId`, which its rules require; the controller's
      // Workflow ID is derived from the scope, the owner and the goal ID.
      const { maximumTotalSteps: _evaluation, ...bounds } = built.bounds;
      return { ...built, bounds };
    } catch (error) {
      if (error instanceof GoalObjectiveTooLargeError) {
        return rejected('objective-too-large', error.message);
      }
      if (error instanceof GoalRunIdError) return rejected('invalid-goal-run-id', error.message);
      if (error instanceof GoalConfigurationError) {
        return rejected('invalid-configuration', `${error.reason}: ${error.message}`);
      }
      if (error instanceof InvalidGoalStateError) {
        return rejected('invalid-configuration', error.message);
      }
      throw error;
    }
  }

  /** Refuses by name what a goal on Temporal does not do; the goal is then not created. */
  function refuseUnsupported(request: BureauGoalRequest): void {
    for (const bound of AGGREGATE_BOUNDS) {
      if (request.bounds?.[bound] !== undefined) {
        throw new BureauError(
          `A goal on Temporal takes no ${bound} budget: only maximumAttempts bounds it.`,
          'UNSUPPORTED_CAPABILITY',
        );
      }
    }
  }

  async function planFor(
    request: BureauGoalRequest,
    state: GoalState,
  ): Promise<GoalAttemptPlan | BureauGoalCreateOutcome> {
    const definition = await definitionOf(request.agentName);
    if (definition === undefined) {
      return rejected('agent-not-found', `The agent "${request.agentName}" is not registered.`);
    }
    const policy = state.conversationPolicy;
    if (policy.kind === 'fork-from-baseline' && policy.throughRun !== 0) {
      // As on Weft: a goal's first session holds attempt 0 and nothing before it.
      return rejected(
        'invalid-configuration',
        'A fork-from-baseline goal forks through run 0, the only run its first session holds.',
      );
    }
    if (policy.kind !== 'fresh-from-artifact') return { definition };
    try {
      const fresh = await createFreshAttemptSession({
        artifact: policy.artifact,
        instructions: state.objective.instructions ?? '',
        agentName: request.agentName,
        runtime: createDefaultRuntimeServices(),
        resolveSource: resolveFreshAttemptSource ?? (() => undefined),
      });
      return { definition, freshConversation: fresh.conversationHistory };
    } catch (error) {
      if (error instanceof FreshAttemptArtifactError) {
        return rejected('invalid-configuration', error.message);
      }
      throw error;
    }
  }

  /**
   * What a create answers for a goal ID already taken, as Weft answers it: the same request is
   * `existing`, and any other, another owner's included, is a `conflict` that shows the goal only
   * to a caller that may read it.
   */
  async function existing(
    goalRunId: string,
    requester: string | undefined,
    requestDigest: string,
  ): Promise<BureauGoalCreateOutcome> {
    const found = await find(goalRunId, undefined);
    const goal = found === undefined ? undefined : await recordOf(found);
    if (found === undefined || goal === undefined) {
      return { outcome: 'conflict' };
    }
    if (found.identity.digest !== requestDigest) {
      return principalAllows(requester, found.identity.principal)
        ? { outcome: 'conflict', goal }
        : { outcome: 'conflict' };
    }
    return {
      outcome: 'existing',
      goal,
      controller: isTerminalGoalStatus(goal.status)
        ? { status: 'not-needed' }
        : { status: 'started' },
    };
  }

  return {
    async holds(goalRunId, principal) {
      return (await find(goalRunId, principal)) !== undefined;
    },

    async create(requested, settled) {
      // The caller owns the request, and it is read again after this call's first await.
      const request = structuredClone(requested);
      refuseUnsupported(request);
      const principal = ownerOrLocal(request.principal);
      const goalRunId = request.goalRunId ?? crypto.randomUUID();
      const state = recordFor(request, goalRunId, principal, settled);
      if ('outcome' in state) return state;
      // A repeat is told from a conflict by what Weft compares (COR-3186).
      const requestDigest = digest(configurationOf(state));
      if ((await find(goalRunId, undefined)) !== undefined) {
        return existing(goalRunId, request.principal, requestDigest);
      }
      const plan = await planFor(request, state);
      if ('outcome' in plan) return plan;
      // A goal whose validator cannot give the determinism it requires ends `failed` before any
      // attempt, as on Weft; its controller holds the ended record and starts no attempt.
      const ended = await endedForDeterminism(state, settled?.validatorDeterminism, Date.now());
      const identity: GoalControllerIdentity = {
        version: 1,
        scope,
        principal,
        goalRunId,
        digest: requestDigest,
      };
      const start: GoalControllerStart = { identity, state: ended ?? state, plan };
      try {
        await workflows.start(goalControllerWorkflowName, {
          workflowId: controllerId(goalRunId),
          taskQueue,
          args: [start],
          memo: { [goalMemoKey]: identity },
          workflowIdReusePolicy: 'REJECT_DUPLICATE',
        });
      } catch (error) {
        if (!(error instanceof WorkflowExecutionAlreadyStartedError)) throw error;
        return existing(goalRunId, request.principal, requestDigest);
      }
      return ended === undefined
        ? { outcome: 'created', goal: state, controller: { status: 'started' } }
        : { outcome: 'created', goal: ended, controller: { status: 'not-needed' } };
    },

    async get(goalRunId, query) {
      const found = await find(goalRunId, query?.principal);
      return found === undefined ? undefined : recordOf(found);
    },

    async list(listOptions) {
      const statuses =
        listOptions?.status === undefined
          ? undefined
          : new Set(
              typeof listOptions.status === 'string' ? [listOptions.status] : listOptions.status,
            );
      const goals: GoalState[] = [];
      for (const found of await controllers()) {
        if (
          listOptions?.principal !== undefined &&
          found.identity.principal !== listOptions.principal
        ) {
          continue;
        }
        const goal = await recordOf(found);
        if (goal !== undefined && (statuses === undefined || statuses.has(goal.status))) {
          goals.push(goal);
        }
      }
      return goals.toSorted(
        (left, right) =>
          left.createdAt.localeCompare(right.createdAt) ||
          left.goalRunId.localeCompare(right.goalRunId),
      );
    },

    async active(goalRunId, query): Promise<BureauGoalActiveWork | undefined> {
      const found = await find(goalRunId, query?.principal);
      const goal = found === undefined ? undefined : await recordOf(found);
      const active = goal?.active;
      if (goal === undefined || active === undefined) return undefined;
      const attemptIndex = goal.attempts.findIndex(
        ({ attemptId }) => attemptId === active.attemptId,
      );
      if (active.kind === 'validation') return { ...active, attemptIndex };
      const [workflowId, runId] = active.runId.split('@');
      let runStatus: string | null = null;
      let runStatusError: string | undefined;
      try {
        const description = await workflows.getHandle(workflowId ?? '', runId).describe();
        runStatus = description.status.name;
      } catch (error) {
        runStatusError = error instanceof Error ? error.message : String(error);
      }
      return {
        ...active,
        attemptIndex,
        runStatus,
        ...(runStatusError === undefined ? {} : { runStatusError }),
      };
    },

    async cancel(goalRunId, cancelOptions): Promise<BureauGoalCancelOutcome> {
      const found = await find(goalRunId, cancelOptions?.principal);
      if (found === undefined) return { outcome: 'not-found' };
      if (!found.running) {
        const goal = await recordOf(found);
        if (goal === undefined) return { outcome: 'record-unreadable' };
        if (
          cancelOptions?.expectedRevision !== undefined &&
          cancelOptions.expectedRevision !== goal.revision
        ) {
          return { outcome: 'stale-revision', goal };
        }
        return goal.status === 'canceled'
          ? { outcome: 'canceled', goal }
          : { outcome: 'already-terminal', goal };
      }
      // The Update answers once the goal has ended and its running attempt with it.
      const answer = await found.handle.executeUpdate<GoalCancelResult, [unknown]>(
        goalCancelUpdate,
        {
          args: [
            {
              // The caller, as Weft records it; a trusted cancel names none (COR-3186).
              ...(cancelOptions?.principal === undefined
                ? {}
                : { principal: cancelOptions.principal }),
              ...(cancelOptions?.reason === undefined ? {} : { reason: cancelOptions.reason }),
              ...(cancelOptions?.expectedRevision === undefined
                ? {}
                : { expectedRevision: cancelOptions.expectedRevision }),
            },
          ],
        },
      );
      return { outcome: answer.outcome, goal: answer.goal };
    },
  };
}
