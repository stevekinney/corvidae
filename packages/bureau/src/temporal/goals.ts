/**
 * COR-3186: `bureau.goals` for a goal run on Temporal.
 *
 * A goal is a controller Workflow (`bureauGoalController`) whose state is the goal's record: Bureau
 * keeps no index. Its Workflow ID is derived from the Bureau's scope, the owner and the goal ID, so
 * the owner's reads describe it directly, and a trusted read without a principal finds it by a
 * visibility query on the scope's prefix. A running goal answers its record through a Query, and an
 * ended one through its result, which needs no Worker.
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
  BureauGoals,
} from '../goal-types';
import { ownerOrLocal } from '../owner-of-record';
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
export interface TemporalGoals {
  /** Whether the goal is held on Temporal, by an owner this query may read. */
  holds(goalRunId: string, principal: string | undefined): Promise<boolean>;
  create: BureauGoals['create'];
  get: BureauGoals['get'];
  list: BureauGoals['list'];
  active: BureauGoals['active'];
  cancel: BureauGoals['cancel'];
}

interface FoundGoal {
  readonly identity: GoalControllerIdentity;
  readonly handle: WorkflowHandle;
  readonly running: boolean;
}

export function createTemporalGoals(options: TemporalGoalsOptions): TemporalGoals {
  const { scope, client, taskQueue, definitionOf, resolveFreshAttemptSource } = options;
  const workflows = client.workflow;
  const scopePrefix = `bureau-goal-${digest([scope])}-`;
  const controllerId = (principal: string, goalRunId: string) =>
    `${scopePrefix}${digest([principal, goalRunId])}`;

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
      if (
        identity !== undefined &&
        info.workflowId === controllerId(identity.principal, identity.goalRunId)
      ) {
        found.push({
          identity,
          handle: workflows.getHandle(info.workflowId),
          running: info.status.name === 'RUNNING',
        });
      }
    }
    return found;
  }

  /** The goal `goalRunId`, owned by `principal`; a trusted read without one finds any owner's. */
  async function find(goalRunId: string, principal: string | undefined) {
    if (typeof goalRunId !== 'string' || goalRunId.length === 0) return undefined;
    if (principal !== undefined) {
      const found = await describeController(controllerId(principal, goalRunId));
      return found?.identity.goalRunId === goalRunId && found.identity.principal === principal
        ? found
        : undefined;
    }
    // A goal created with no owner is read by its Workflow ID, so it is found as soon as it
    // exists; any other owner's is found through visibility, which can trail its start.
    const local = await describeController(controllerId(ownerOrLocal(undefined), goalRunId));
    if (local?.identity.goalRunId === goalRunId) return local;
    const all = await controllers();
    return all.find(({ identity }) => identity.goalRunId === goalRunId);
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
        conversationPolicy: request.conversationPolicy ?? { kind: 'continue' },
        retryPolicy: request.retryPolicy,
        bounds: { ...request.bounds, ...EVALUATION_BOUND },
        principal,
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
    if (request.validator?.configuration !== undefined) {
      throw new BureauError(
        'A goal on Temporal passes its validator no configuration.',
        'UNSUPPORTED_CAPABILITY',
      );
    }
    if (request.requireDeterministicValidation === true) {
      throw new BureauError(
        'A goal on Temporal cannot require deterministic validation.',
        'UNSUPPORTED_CAPABILITY',
      );
    }
    if (request.validatorTimeoutMs !== undefined) {
      throw new BureauError(
        'A goal on Temporal takes no validator timeout.',
        'UNSUPPORTED_CAPABILITY',
      );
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

  async function existing(
    goalRunId: string,
    principal: string,
    requestDigest: string,
  ): Promise<BureauGoalCreateOutcome> {
    const found = await find(goalRunId, principal);
    const goal = found === undefined ? undefined : await recordOf(found);
    if (found === undefined || goal === undefined) {
      return { outcome: 'conflict' };
    }
    if (found.identity.digest !== requestDigest) return { outcome: 'conflict', goal };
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

    async create(requested) {
      // The caller owns the request, and it is read again after this call's first await.
      const request = structuredClone(requested);
      refuseUnsupported(request);
      const principal = ownerOrLocal(request.principal);
      const goalRunId = request.goalRunId ?? crypto.randomUUID();
      const state = recordFor(request, goalRunId, principal);
      if ('outcome' in state) return state;
      const requestDigest = digest({
        agentName: state.objective.agentName,
        prompt: state.objective.prompt,
        instructions: state.objective.instructions ?? null,
        identity: state.identity,
        validator: state.validator,
        bounds: state.bounds,
        conversationPolicy: state.conversationPolicy,
        retryPolicy: state.retryPolicy ?? null,
      });
      if ((await find(goalRunId, principal)) !== undefined) {
        return existing(goalRunId, principal, requestDigest);
      }
      const plan = await planFor(request, state);
      if ('outcome' in plan) return plan;
      const identity: GoalControllerIdentity = {
        version: 1,
        scope,
        principal,
        goalRunId,
        digest: requestDigest,
      };
      const start: GoalControllerStart = { identity, state, plan };
      try {
        await workflows.start(goalControllerWorkflowName, {
          workflowId: controllerId(principal, goalRunId),
          taskQueue,
          args: [start],
          memo: { [goalMemoKey]: identity },
          workflowIdReusePolicy: 'REJECT_DUPLICATE',
        });
      } catch (error) {
        if (!(error instanceof WorkflowExecutionAlreadyStartedError)) throw error;
        return existing(goalRunId, principal, requestDigest);
      }
      return { outcome: 'created', goal: state, controller: { status: 'started' } };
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
              principal: found.identity.principal,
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
