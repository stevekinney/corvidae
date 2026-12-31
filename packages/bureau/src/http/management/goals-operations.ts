/**
 * `bureau.goals.*`: the durable goals of a Bureau (COR-1482), over `bureau.goals`.
 *
 * A goal belongs to the principal that created it. A caller reads and cancels its own goals
 * without any scope; `bureau.goals:read` grants every owner's to `list` and `get`, and
 * `bureau.goals:write` grants `cancel`, and neither implies the other. A goal the caller may not
 * see, or cancel, is answered exactly as a missing one. `create` makes a goal the caller owns, so
 * it needs no scope; the owner comes from the caller's credential and never from a payload.
 *
 * A goal's `revision` advances on every write to its record, a controller transition included.
 * `cancel` takes `expectedRevision`, compared inside the store's compare-and-swap that writes the
 * cancellation marker; a mismatch is a `StaleRevision` fault carrying the revision now current,
 * and nothing is written. `update` (COR-2017) requires it, under the same compare-and-swap, and
 * shares `cancel`'s scope: `bureau.goals:write` changes another owner's goal.
 *
 * What a goal's views leave out: its prompt and instructions (the objective's text, like a task's
 * message), each attempt's validator feedback and evidence, and its audit log. The one exception is
 * `get` for the goal's owner and no one else (COR-2425): it adds the prompt, each attempt's
 * feedback, and the reason a passing attempt met its check, so the goal's edit form and page can
 * show them; `list`, `create` and every other
 * caller's `get` still leave them out. An attempt's
 * feedback and evidence are content, behind their own read (COR-2112): `verdict` serves them, with
 * what judged the attempt, to the goal's owner or to a caller holding `bureau.goals:content`.
 * `bureau.goals:read` does not imply it, and answers as a missing goal does. A view is the
 * goal's control-plane state: where it stands, what its attempts were, what it has used. It does
 * name the goal (`identity`) and the check it runs (`validator`), the pinned name and version each
 * was created with, so a list can title a goal and say what it is trying to make true (COR-2017).
 *
 * `fresh-from-artifact` is not offered over the management plane. That policy seeds a retry from a
 * validated handoff artifact the Bureau's own `resolveFreshAttemptSource` must vouch for, and a
 * JSON caller has no such artifact to name.
 *
 * @module goals-operations
 */

import { sha256HexSync } from '@lostgradient/cryptography';
import { defineOperation, type OperationFault, type Principal } from '@lostgradient/backchannel';
import { z } from 'zod';

import type { BureauGoalCreateOutcome, BureauGoalUpdateOutcome } from '../../goal-types.ts';
import { attemptAgentName, isTerminalGoalStatus, type GoalState } from '../../goal-state.ts';
import { ownerOrLocal } from '../../owner-of-record.ts';
import type { Bureau } from '../../bureau-types/facade.ts';
import {
  isOwnerOfResource,
  mayUseCrossOwnerScope,
  type BureauOwnershipHost,
  ownerOfPrincipal,
} from '../owner-predicate.ts';
import { type SaysHowRunsBegin, starterOf } from '../../run-starter.ts';
import { agentNotFound, type BureauAgentVisibilityHost } from './deployment-operations.ts';
import {
  DEFAULT_PAGE_LIMIT,
  pageFields,
  resourceNotFound,
  unaryTransports as transports,
  unknownKeyPolicy,
} from './management-schemas.ts';
import { authorizeWorkspaceOperation } from '../workspace-authorization.ts';
import { dryRunField, dryRunResult, effect, orDryRun } from './dry-run.ts';

/** What the goal operations read from the handler's `host`. */
export type BureauGoalsOperationHost = BureauOwnershipHost &
  BureauAgentVisibilityHost & {
    readonly goals: SaysHowRunsBegin<
      Pick<Bureau['goals'], 'create' | 'get' | 'list' | 'cancel' | 'update'>,
      'create' | 'update'
    >;
  };

const goalStatus = z.enum([
  'pending',
  'running',
  'evaluating',
  'retrying',
  'succeeded',
  'exhausted',
  'failed',
  'canceled',
]);
const goalIdentifier = z.string().min(1).max(256);

/**
 * The `InvalidParams` fault of a refused request. A configuration the validator's schema refused
 * (COR-2117) names each field, at `validator.configuration` and the field's own path in it, so a
 * client can show the refusal beside the field; any other refusal names the goal.
 */
function invalidParams(outcome: {
  readonly reason: string;
  readonly issues?: readonly {
    readonly path: readonly (string | number)[];
    readonly message: string;
  }[];
}): OperationFault {
  const issues =
    outcome.issues === undefined
      ? [{ path: ['goal'], message: outcome.reason, code: 'custom' }]
      : outcome.issues.map((issue) => ({
          path: ['validator', 'configuration', ...issue.path],
          message: issue.message,
          code: 'custom',
        }));
  return { code: 'InvalidParams', message: outcome.reason, data: { issues } };
}

/**
 * COR-2117 — a validator as a request names it: its identity, and the configuration its schema
 * takes. What the configuration may hold is the validator's own schema, which `bureau.validators.list`
 * serves as JSON Schema, so it is parsed when the goal is created or changed and not here.
 */
const validatorRequest = z.strictObject({
  name: z.string().min(1),
  version: z.string().min(1),
  configuration: z
    .unknown()
    .optional()
    .describe(
      'The validator’s configuration, parsed by its schema (see `bureau.validators.list`). A validator with no schema takes none.',
    ),
});

const usageSchema = z.object({
  steps: z.number(),
  tokens: z.number(),
  costUsd: z.number().nullable(),
});

const attemptViewSchema = z.object({
  /** The agent the attempt ran as, which differs from the goal's `agentName` once the goal's agent changed. */
  agentName: z.string(),
  attemptId: z.string(),
  attemptIndex: z.number().int(),
  runId: z.string(),
  /** The context (session) the attempt ran in, which `bureau.contexts.get` reads. */
  sessionId: z.string(),
  status: z.enum(['running', 'evaluating', 'passed', 'failed', 'aborted']),
  startedAt: z.string(),
  completedAt: z.string().nullable(),
  finishReason: z.string().nullable(),
  usage: usageSchema,
});

const goalViewSchema = z.object({
  goalRunId: z.string(),
  owner: z.string(),
  agentName: z.string(),
  /** The goal's name and version, as it was created with them: what titles it in a list. */
  identity: z.object({ name: z.string(), version: z.string() }),
  /** The check the goal runs, by the exact name and version it was created or last changed with. */
  validator: z.object({ name: z.string(), version: z.string() }),
  /**
   * The configuration the check was parsed with and runs with from now on (COR-2117), as the goal's
   * record stores it: JSON, or `null` when the goal named none. It is the check's own text, so it is
   * part of the check the view already names.
   */
  validatorConfiguration: z.unknown(),
  status: goalStatus,
  terminalReason: z.string().nullable(),
  /** Advances on every write to the goal's record: pass it back as `expectedRevision`. */
  revision: z.number().int(),
  createdAt: z.string(),
  updatedAt: z.string(),
  closedAt: z.string().nullable(),
  cancellation: z.object({ requestedAt: z.string(), reason: z.string().nullable() }).nullable(),
  bounds: z.object({
    maximumAttempts: z.number(),
    maximumTotalDurationMs: z.number().nullable(),
    maximumTotalSteps: z.number().nullable(),
    maximumTotalTokens: z.number().nullable(),
    maximumTotalCostUsd: z.number().nullable(),
  }),
  usage: usageSchema.extend({ attempts: z.number(), durationMs: z.number() }),
  attempts: z.array(attemptViewSchema),
});

type GoalView = z.infer<typeof goalViewSchema>;

/**
 * What `bureau.goals.get` adds to the view for the goal's owner and no one else (COR-2425): the
 * goal's prompt, and each attempt's validator feedback and the reason a passing attempt met its
 * check. A caller that is not the owner (a holder of `bureau.goals:read` included) reads the same
 * view as before, with none of those keys present.
 */
const goalDetailSchema = goalViewSchema.extend({
  prompt: z
    .string()
    .optional()
    .describe('The goal’s prompt, as the owner last set it. Present for the goal’s owner only.'),
  attempts: z.array(
    attemptViewSchema.extend({
      feedback: z
        .string()
        .nullable()
        .optional()
        .describe(
          'What the validator said was wrong with the attempt, `null` when it said nothing. Present for the goal’s owner only.',
        ),
      reason: z
        .string()
        .nullable()
        .optional()
        .describe(
          'Why the attempt met its check, when the validator said (“Reply said hello”); `null` for an attempt that did not pass, one whose validator said nothing, and one checked before a pass could say. Present for the goal’s owner only.',
        ),
    }),
  ),
});

type GoalDetail = z.infer<typeof goalDetailSchema>;

/** The view with the owner-only content: the prompt, and each attempt's validator feedback and pass reason. */
function detailOf(goal: GoalState): GoalDetail {
  const view = viewOf(goal);
  return {
    ...view,
    prompt: goal.objective.prompt,
    attempts: view.attempts.map((attempt, index) => {
      const recorded = goal.attempts[index];
      // The feedback the retry was turned with, else what a failed check said (an attempt that ended
      // the goal is not retried, so no retry's turn carries its feedback).
      const outcome = recorded?.validation?.outcome;
      return {
        ...attempt,
        feedback: recorded?.feedback ?? (outcome?.kind === 'fail' ? outcome.feedback : null),
        // What a met check said, as owner-only as a missed check's feedback (COR-2425, row 67v).
        reason: outcome?.kind === 'pass' ? (outcome.reason ?? null) : null,
      };
    }),
  };
}

function viewOf(goal: GoalState): GoalView {
  const { bounds } = goal;
  return {
    goalRunId: goal.goalRunId,
    owner: ownerOrLocal(goal.principal),
    agentName: goal.objective.agentName,
    identity: { name: goal.identity.name, version: goal.identity.version },
    validator: { name: goal.validator.name, version: goal.validator.version },
    validatorConfiguration: goal.validatorConfiguration ?? null,
    status: goal.status,
    terminalReason: goal.terminalReason ?? null,
    revision: goal.revision,
    createdAt: goal.createdAt,
    updatedAt: goal.updatedAt,
    closedAt: goal.closedAt ?? null,
    cancellation:
      goal.cancellation === undefined
        ? null
        : {
            requestedAt: goal.cancellation.requestedAt,
            reason: goal.cancellation.reason ?? null,
          },
    bounds: {
      maximumAttempts: bounds.maximumAttempts,
      maximumTotalDurationMs: bounds.maximumTotalDurationMs ?? null,
      maximumTotalSteps: bounds.maximumTotalSteps ?? null,
      maximumTotalTokens: bounds.maximumTotalTokens ?? null,
      maximumTotalCostUsd: bounds.maximumTotalCostUsd ?? null,
    },
    usage: {
      attempts: goal.usage.attempts,
      steps: goal.usage.steps,
      tokens: goal.usage.tokens,
      costUsd: goal.usage.costUsd ?? null,
      durationMs: goal.usage.durationMs,
    },
    attempts: goal.attempts.map((attempt) => ({
      agentName: attemptAgentName(goal, attempt.attemptIndex),
      attemptId: attempt.attemptId,
      attemptIndex: attempt.attemptIndex,
      runId: attempt.runId,
      sessionId: attempt.sessionId,
      status: attempt.status,
      startedAt: attempt.startedAt,
      completedAt: attempt.completedAt ?? null,
      finishReason: attempt.finishReason ?? null,
      usage: {
        steps: attempt.usage.steps,
        tokens: attempt.usage.tokens,
        costUsd: attempt.usage.costUsd ?? null,
      },
    })),
  };
}

/** Whether `principal` holds an operator scope (an unauthenticated principal holds none). */
/**
 * The goal `goalRunId` when `principal` may use `operatorScope` on it, and `NotFound` otherwise:
 * a goal the caller may not see and one that does not exist are the same answer. The read is the
 * Bureau's trusted one, because the predicate is what decides who may see a goal.
 */
async function goalFor(
  host: BureauGoalsOperationHost,
  principal: Principal,
  goalRunId: string,
  operatorScope: 'bureau.goals:read' | 'bureau.goals:write' | 'bureau.goals:content',
): Promise<GoalState> {
  const goal = await host.goals.get(goalRunId);
  if (
    goal === undefined ||
    !host.ownership.mayAccess({
      principal,
      resourceOwner: ownerOrLocal(goal.principal),
      operatorScope,
    })
  ) {
    throw resourceNotFound('goal', goalRunId);
  }
  return goal;
}

const listInput = z.object({
  status: goalStatus.optional().describe('Only the goals in this status.'),
  ...pageFields,
});
const listOutput = z.object({
  goals: z.array(goalViewSchema),
  nextOffset: z.number().int().nullable(),
});

export const goalsListOperation = defineOperation<
  typeof listInput,
  typeof listOutput,
  BureauGoalsOperationHost
>({
  name: 'bureau.goals.list',
  authorize: authorizeWorkspaceOperation('bureau.goals.list'),
  mcpExposable: true,
  summary: 'List goals',
  description:
    'Lists the caller’s own goals, oldest first, ended ones included; a caller holding `bureau.goals:read` lists every owner’s. `status` narrows to one status. Pages with `limit` (1 to 100, default 50) and `offset`; `nextOffset` is `null` on the last page. A view carries the goal’s `revision` and its attempts, and never its prompt or instructions.',
  destructive: false,
  tags: ['Goals'],
  inputSchema: listInput,
  outputSchema: listOutput,
  producibleFaults: ['InvalidParams'],
  access: { kind: 'authenticated' },
  discoverable: true,
  transports,
  unknownKeyPolicy,
  invoke: async ({ input, host, principal }) => {
    const everyOwner = mayUseCrossOwnerScope(principal, 'bureau.goals:read');
    const caller = ownerOfPrincipal(principal);
    if (!everyOwner && caller === undefined) return { goals: [], nextOffset: null };
    const goals = await host.goals.list({
      ...(everyOwner || caller === undefined ? {} : { principal: caller }),
      ...(input.status === undefined ? {} : { status: input.status }),
    });
    const limit = input.limit ?? DEFAULT_PAGE_LIMIT;
    const start = input.offset ?? 0;
    return {
      goals: goals.slice(start, start + limit).map(viewOf),
      nextOffset: goals.length > start + limit ? start + limit : null,
    };
  },
});

const getInput = z.object({
  goalRunId: goalIdentifier.describe('The identifier of the goal to read.'),
});

export const goalsGetOperation = defineOperation<
  typeof getInput,
  typeof goalDetailSchema,
  BureauGoalsOperationHost
>({
  name: 'bureau.goals.get',
  authorize: authorizeWorkspaceOperation('bureau.goals.get'),
  mcpExposable: true,
  summary: 'Read one goal',
  description:
    'Returns one of the caller’s own goals; a caller holding `bureau.goals:read` reads any owner’s. Another owner’s goal answers as a missing one does. The view carries the goal’s `revision`, to pass back as `expectedRevision`, its `validator`, and its attempts. For the goal’s owner, and no one else (`bureau.goals:read` and `bureau.goals:content` do not widen it), it also carries the goal’s `prompt`, each attempt’s validator `feedback`, which an edit form shows, and each attempt’s `reason`, why a passing attempt met its check when the validator said; every other caller reads the view without those three keys. It never carries the goal’s instructions.',
  destructive: false,
  tags: ['Goals'],
  inputSchema: getInput,
  outputSchema: goalDetailSchema,
  producibleFaults: ['InvalidParams', 'NotFound'],
  access: { kind: 'authenticated' },
  discoverable: true,
  transports,
  unknownKeyPolicy,
  invoke: async ({ input, host, principal }) => {
    const goal = await goalFor(host, principal, input.goalRunId, 'bureau.goals:read');
    return isOwnerOfResource(principal, ownerOrLocal(goal.principal))
      ? detailOf(goal)
      : viewOf(goal);
  },
});

const verdictInput = z.object({
  goalRunId: goalIdentifier.describe('The identifier of the goal whose attempt is read.'),
  attemptIndex: z
    .number()
    .int()
    .min(0)
    .describe('The attempt’s `attemptIndex`, as the goal’s view lists it.'),
});

const verdictOutput = z.object({
  goalRunId: z.string(),
  attemptId: z.string(),
  attemptIndex: z.number().int(),
  outcome: z
    .enum(['pass', 'fail', 'error', 'unavailable', 'canceled', 'indeterminate'])
    .describe('The kind of verdict the validator gave.'),
  feedback: z
    .string()
    .nullable()
    .describe('What the validator said was wrong, for a `fail` verdict; `null` otherwise.'),
  retryable: z.boolean().nullable().describe('Whether a `fail` verdict is worth another attempt.'),
  evidence: z
    .array(z.object({ source: z.string(), detail: z.unknown() }))
    .describe('What the validator showed for a `pass` or `fail`; empty for the other kinds.'),
  reason: z
    .string()
    .nullable()
    .describe(
      'Why the verdict is `unavailable` or `indeterminate`, or why a `pass` met the check when the validator said (absent from a verdict recorded before a pass could say); `null` otherwise.',
    ),
  error: z
    .object({ kind: z.string(), code: z.string(), message: z.string() })
    .nullable()
    .describe('The validator’s error for an `error` or `unavailable` verdict, without its cause.'),
  validator: z
    .object({ name: z.string(), version: z.string() })
    .describe('The validator that gave the verdict, as it was named when it ran.'),
  configuration: z
    .unknown()
    .describe(
      'The configuration the validator was passed; `null` when it was passed none, and for a record written before the verdict kept it.',
    ),
  judgedBy: z
    .object({
      validator: z.object({ name: z.string(), version: z.string() }),
      source: z.object({
        kind: z.enum(['bureau', 'plugin', 'bungalow']),
        name: z.string(),
        version: z.string(),
      }),
      configuration: z.unknown(),
    })
    .nullable()
    .describe(
      'What judged the attempt, captured when the validator ran and never read again from the goal; `null` for a record written before it, and when no validator ran.',
    ),
  startedAt: z.string(),
  completedAt: z.string(),
});

/** The fault for an attempt the caller may read the goal of, but that has nothing to read. */
function noVerdict(
  goalRunId: string,
  attemptIndex: number,
  reason: 'no-such-attempt' | 'no-verdict-yet',
): OperationFault {
  return {
    code: 'NotFound',
    message:
      reason === 'no-such-attempt'
        ? `Goal "${goalRunId}" has no attempt ${attemptIndex}`
        : `Attempt ${attemptIndex} of goal "${goalRunId}" has no verdict yet`,
    // `NotFound` carries a `resource` and an `identifier` and nothing more, so the two cases are
    // told apart by the resource: no such `attempt`, or an attempt with no `verdict` yet.
    data: {
      resource: reason === 'no-such-attempt' ? 'attempt' : 'verdict',
      identifier: `${goalRunId}/${attemptIndex}`,
    },
  };
}

export const goalsVerdictOperation = defineOperation<
  typeof verdictInput,
  typeof verdictOutput,
  BureauGoalsOperationHost
>({
  name: 'bureau.goals.verdict',
  authorize: authorizeWorkspaceOperation('bureau.goals.verdict'),
  mcpExposable: false,
  summary: 'Read an attempt’s verdict',
  description:
    'Returns what the goal’s validator said about one attempt: the `outcome` kind, the `feedback` and `evidence` it gave, the `validator` that ran, the `configuration` it was passed, `judgedBy` (the validator, its `source`, and the configuration, captured when it ran and never read again from the goal, `null` for a record written before it), and when it started and finished. These are content, which goal views leave out: the goal’s owner reads their own, and another caller needs `bureau.goals:content`. `bureau.goals:read` alone answers as a missing goal does. An attempt that does not exist and an attempt with no verdict yet are both `NotFound`, told apart by `data.resource` (`attempt` or `verdict`, with `data.identifier` `goalRunId/attemptIndex`).',
  destructive: false,
  tags: ['Goals'],
  inputSchema: verdictInput,
  outputSchema: verdictOutput,
  producibleFaults: ['InvalidParams', 'NotFound'],
  access: { kind: 'authenticated' },
  discoverable: true,
  transports,
  unknownKeyPolicy,
  invoke: async ({ input, host, principal }) => {
    const goal = await goalFor(host, principal, input.goalRunId, 'bureau.goals:content');
    const attempt = goal.attempts[input.attemptIndex];
    if (attempt === undefined) {
      throw noVerdict(input.goalRunId, input.attemptIndex, 'no-such-attempt');
    }
    const { validation } = attempt;
    if (validation === undefined) {
      throw noVerdict(input.goalRunId, input.attemptIndex, 'no-verdict-yet');
    }
    const { outcome, judgedBy } = validation;
    const error =
      outcome.kind === 'error' || outcome.kind === 'unavailable'
        ? { kind: outcome.error.kind, code: outcome.error.code, message: outcome.error.message }
        : null;
    return {
      goalRunId: goal.goalRunId,
      attemptId: attempt.attemptId,
      attemptIndex: attempt.attemptIndex,
      outcome: outcome.kind,
      feedback: outcome.kind === 'fail' ? outcome.feedback : null,
      retryable: outcome.kind === 'fail' ? outcome.retryable : null,
      evidence:
        outcome.kind === 'pass' || outcome.kind === 'fail'
          ? outcome.evidence.map(({ source, detail }) => ({ source, detail }))
          : [],
      reason:
        outcome.kind === 'unavailable' || outcome.kind === 'indeterminate'
          ? outcome.reason
          : outcome.kind === 'pass'
            ? (outcome.reason ?? null)
            : null,
      error,
      validator: { name: validation.identity.name, version: validation.identity.version },
      configuration: judgedBy?.configuration ?? null,
      judgedBy:
        judgedBy === undefined
          ? null
          : {
              validator: { name: judgedBy.validator.name, version: judgedBy.validator.version },
              source: {
                kind: judgedBy.source.kind,
                name: judgedBy.source.name,
                version: judgedBy.source.version,
              },
              configuration: judgedBy.configuration,
            },
      startedAt: validation.startedAt,
      completedAt: validation.completedAt,
    };
  },
});

const positiveInteger = z.number().int().positive();

/**
 * The goal id an owner's `idempotencyKey` names: the key under a digest of the owner. Ids are
 * global, so a key the caller chose must not be able to meet another owner's goal: that would
 * answer a `Conflict` for an id the caller does not own, and tell it the id is taken. Under the
 * owner's digest, one owner's key can only ever meet that owner's own goal.
 */
function goalRunIdFor(owner: string, idempotencyKey: string): string {
  return `${sha256HexSync(owner).slice(0, 16)}-${idempotencyKey}`;
}

const createInput = z.object({
  idempotencyKey: z
    .string()
    .regex(/^[A-Za-z0-9._-]{1,64}$/)
    .optional()
    .describe(
      'Makes `create` idempotent for the caller: the same request under the same key is the same goal. The goal’s id is derived from the key and the caller, so it is never another owner’s. Omitted, the Bureau mints the id.',
    ),
  agentName: z.string().min(1).max(256).describe('The catalog agent that runs each attempt.'),
  prompt: z.string().min(1).max(100_000).describe('The goal the agent works toward.'),
  instructions: z
    .string()
    .max(100_000)
    .optional()
    .describe('Instructions the agent follows in each attempt.'),
  identity: z
    .strictObject({ name: z.string().min(1), version: z.string().min(1) })
    .describe('The name and version that identify this goal in its events.'),
  validator: validatorRequest.describe(
    'A validator this Bureau was configured with, by exact name and version, with the configuration its schema takes.',
  ),
  bounds: z
    .strictObject({
      maximumAttempts: positiveInteger,
      maximumTotalDurationMs: positiveInteger.optional(),
      maximumTotalSteps: positiveInteger.optional(),
      maximumTotalTokens: positiveInteger.optional(),
      maximumTotalCostUsd: z.number().positive().optional(),
    })
    .describe(
      'The limits the goal runs within: `maximumAttempts`, and at least one of `maximumTotalDurationMs`, `maximumTotalSteps`, `maximumTotalTokens` and `maximumTotalCostUsd`.',
    ),
  conversationPolicy: z
    .discriminatedUnion('kind', [
      z.strictObject({ kind: z.literal('continue') }),
      z.strictObject({
        kind: z.literal('fork-from-baseline'),
        throughRun: z.number().int().min(0),
      }),
    ])
    .optional()
    .describe(
      'How a later attempt obtains its conversation: `continue` appends to the goal’s session, and `fork-from-baseline` forks it at the history through run `throughRun`. Defaults to `continue`.',
    ),
  retryPolicy: z
    .strictObject({
      retryOn: z.array(
        z.enum(['validator-fail-retryable', 'validator-unavailable', 'validator-canceled']),
      ),
    })
    .optional()
    .describe(
      'The validator outcomes that start another attempt. Omitted, the goal never retries.',
    ),
  validatorTimeoutMs: positiveInteger
    .optional()
    .describe('A validator running longer than this many milliseconds ends as a timeout error.'),
  requireDeterministicValidation: z
    .boolean()
    .optional()
    .describe(
      'When `true`, a goal whose validator is stochastic ends as `failed` instead of accepting the judge. Defaults to `false`.',
    ),
});

const createOutput = z.object({
  /** `created` for a new goal, `existing` for the same request repeated. */
  outcome: z.enum(['created', 'existing']),
  goal: goalViewSchema,
  /**
   * How the goal's controller stood once the call returned. The goal is committed whatever this
   * says: `started` (the controller runs), `not-needed` (the goal has ended, or a cancellation is
   * recorded), or `start-failed` (the record exists, no controller does, so the goal stays
   * `pending` until the Bureau recovers it; `reason` says why). `null` for an `existing` goal the
   * call did not look at.
   */
  controller: z
    .object({
      status: z.enum(['started', 'not-needed', 'start-failed']),
      reason: z.string().nullable(),
    })
    .nullable(),
});

/** The fault a refused creation is answered with. */
function refusal(
  outcome: Extract<BureauGoalCreateOutcome, { outcome: 'rejected' }>,
  agentName: string,
): OperationFault {
  switch (outcome.code) {
    case 'durable-unavailable':
      return {
        code: 'UnsupportedCapability',
        message: outcome.reason,
        data: { capability: 'durable-goals' },
      };
    case 'shutdown':
      return { code: 'Unavailable', message: outcome.reason, data: { reason: 'shutdown' } };
    case 'agent-not-found':
      return resourceNotFound('agent', agentName);
    case 'invalid-configuration':
    case 'invalid-goal-run-id':
    case 'objective-too-large':
      return invalidParams(outcome);
    case 'record-unreadable':
      return {
        code: 'Unavailable',
        message: outcome.reason,
        data: { reason: 'goal-record-unreadable' },
      };
    default:
      return { code: 'Unprocessable', message: outcome.reason, data: { reason: outcome.code } };
  }
}

export const goalsCreateOperation = defineOperation<
  typeof createInput,
  typeof createOutput,
  BureauGoalsOperationHost
>({
  name: 'bureau.goals.create',
  authorize: authorizeWorkspaceOperation('bureau.goals.create'),
  mcpExposable: false,
  summary: 'Create a goal',
  description:
    'Creates a durable goal that runs the catalog agent `agentName` on `prompt` until the validator named by `validator` passes, within `bounds`. The caller owns it, so no scope is needed. `idempotencyKey` makes the call idempotent for the caller: the same request under the same key answers `existing`, and a different request under it is a `Conflict`. The goal’s id is derived from the key and the caller, so a key can never meet another owner’s goal. An agent that is not in the catalog is `NotFound`; a validator the Bureau lacks, or an agent that cannot run durably, is `Unprocessable` (`data.reason` says which); a bound or policy the goal rules refuse is `InvalidParams`. The `fresh-from-artifact` conversation policy is not offered here.',
  destructive: true,
  tags: ['Goals'],
  inputSchema: createInput,
  outputSchema: createOutput,
  producibleFaults: [
    'InvalidParams',
    'Forbidden',
    'NotFound',
    'Conflict',
    'Unprocessable',
    'Unavailable',
    'UnsupportedCapability',
  ],
  access: { kind: 'authenticated' },
  discoverable: true,
  transports,
  unknownKeyPolicy,
  invoke: async ({ input, host, principal }) => {
    const owner = ownerOfPrincipal(principal);
    if (owner === undefined) {
      throw {
        code: 'Forbidden',
        message: 'A goal needs an owner, and this credential names none',
        data: { reason: 'no owner of record' },
      } satisfies OperationFault;
    }
    // Before anything else is learned about the goal: an agent the caller may not name
    // (COR-1904) is as unknown to it as one the catalog lacks.
    if (!host.agentVisibility.mayName(principal, input.agentName)) {
      throw resourceNotFound('agent', input.agentName);
    }
    const { bounds } = input;
    const outcome = await host.goals.create({
      agentName: input.agentName,
      prompt: input.prompt,
      ...(input.instructions === undefined ? {} : { instructions: input.instructions }),
      identity: input.identity,
      validator: input.validator,
      bounds: {
        maximumAttempts: bounds.maximumAttempts,
        ...(bounds.maximumTotalDurationMs === undefined
          ? {}
          : { maximumTotalDurationMs: bounds.maximumTotalDurationMs }),
        ...(bounds.maximumTotalSteps === undefined
          ? {}
          : { maximumTotalSteps: bounds.maximumTotalSteps }),
        ...(bounds.maximumTotalTokens === undefined
          ? {}
          : { maximumTotalTokens: bounds.maximumTotalTokens }),
        ...(bounds.maximumTotalCostUsd === undefined
          ? {}
          : { maximumTotalCostUsd: bounds.maximumTotalCostUsd }),
      },
      ...(input.conversationPolicy === undefined
        ? {}
        : { conversationPolicy: input.conversationPolicy }),
      ...(input.retryPolicy === undefined ? {} : { retryPolicy: input.retryPolicy }),
      ...(input.validatorTimeoutMs === undefined
        ? {}
        : { validatorTimeoutMs: input.validatorTimeoutMs }),
      ...(input.requireDeterministicValidation === undefined
        ? {}
        : { requireDeterministicValidation: input.requireDeterministicValidation }),
      ...(input.idempotencyKey === undefined
        ? {}
        : { goalRunId: goalRunIdFor(owner, input.idempotencyKey) }),
      principal: owner,
      startedBy: starterOf(principal),
    });
    switch (outcome.outcome) {
      case 'created':
      case 'existing': {
        const { controller } = outcome;
        return {
          outcome: outcome.outcome,
          goal: viewOf(outcome.goal),
          controller:
            controller === undefined
              ? null
              : {
                  status: controller.status,
                  reason: controller.status === 'start-failed' ? controller.reason : null,
                },
        };
      }
      case 'conflict':
        throw {
          code: 'Conflict',
          message: 'A goal with this id already exists and is not this request',
          data: { reason: 'goal-run-id-taken' },
        } satisfies OperationFault;
      case 'rejected':
        throw outcome.code === 'agent-not-found'
          ? await agentNotFound(host, principal, input.agentName)
          : refusal(outcome, input.agentName);
    }
  },
});

const cancelInput = z.object({
  goalRunId: goalIdentifier.describe('The identifier of the goal to cancel.'),
  reason: z
    .string()
    .max(1_000)
    .optional()
    .describe('Why the goal is canceled, recorded with the cancellation.'),
  expectedRevision: z
    .number()
    .int()
    .min(0)
    .optional()
    .describe(
      'The goal’s `revision` the caller read; when it has changed since, the call is a `StaleRevision` fault and nothing is written.',
    ),
  dryRun: dryRunField,
});

const cancelOutput = z.object({
  goalRunId: z.string(),
  /**
   * `canceled`: the goal, its controller, and its attempt’s run are read back as stopped.
   * `cancellation-pending`: the cancellation is recorded and will finish; cancel again, or read
   * the goal. `already-terminal`: the goal had ended for another reason. `contended`: the
   * cancellation could not be recorded against concurrent writers; call again.
   */
  outcome: z.enum(['canceled', 'cancellation-pending', 'already-terminal', 'contended']),
  status: goalStatus,
  /** The goal’s revision after the call, for the next `expectedRevision`. */
  revision: z.number().int(),
});

const cancelAnswer = orDryRun(cancelOutput);

/** The fault a goal answers when its `revision` is not the one the caller expected. */
function staleGoalFault(
  goalRunId: string,
  currentRevision: number,
  expectedRevision: number | undefined,
): OperationFault {
  return {
    code: 'StaleRevision',
    message: `Goal "${goalRunId}" is at revision ${currentRevision}, not the expected revision ${String(expectedRevision)}`,
    data: {
      ...(expectedRevision === undefined ? {} : { expectedRevision }),
      currentRevision,
    },
  };
}

export const goalsCancelOperation = defineOperation<
  typeof cancelInput,
  typeof cancelAnswer,
  BureauGoalsOperationHost
>({
  name: 'bureau.goals.cancel',
  authorize: authorizeWorkspaceOperation('bureau.goals.cancel'),
  mcpExposable: false,
  supportsDryRun: true,
  summary: 'Cancel a goal',
  description:
    'Cancels one of the caller’s own goals; a caller holding `bureau.goals:write` cancels any owner’s, and anyone else is answered `NotFound`. The goal’s controller and its attempt’s run are stopped, and the receipt’s `outcome` says how far that has got: it is an answer about durable state read back, never about a request merely sent. `expectedRevision`, when given, is compared inside the store’s compare-and-swap that records the cancellation: a goal that has changed since is a `StaleRevision` fault whose `currentRevision` is the revision now current, and nothing is written. The write scope does not imply the read scope, so the receipt carries the status and revision and nothing else of the goal. A repeated cancel has the same effect. With `dryRun: true` nothing is cancelled and no event or audit entry is written: the answer is `{ dryRun: true, target, effects }`, whose `runs-in-progress` effect counts the attempt runs the cancel would stop, and a goal that is missing, not the caller’s, or at another `revision` than `expectedRevision` answers the fault the real call answers.',
  destructive: true,
  tags: ['Goals'],
  inputSchema: cancelInput,
  outputSchema: cancelAnswer,
  producibleFaults: ['InvalidParams', 'NotFound', 'StaleRevision', 'Unavailable'],
  access: { kind: 'authenticated' },
  discoverable: true,
  transports,
  unknownKeyPolicy,
  invoke: async ({ input, host, principal }) => {
    const goal = await goalFor(host, principal, input.goalRunId, 'bureau.goals:write');
    if (input.dryRun === true) {
      if (input.expectedRevision !== undefined && input.expectedRevision !== goal.revision) {
        throw staleGoalFault(input.goalRunId, goal.revision, input.expectedRevision);
      }
      // An attempt that has not completed is a run the cancel stops; a goal that ended has none.
      const running = isTerminalGoalStatus(goal.status)
        ? 0
        : goal.attempts.filter((attempt) => attempt.completedAt === undefined).length;
      return dryRunResult({ kind: 'goal', id: input.goalRunId }, [
        effect('runs-in-progress', running),
      ]);
    }
    // The predicate has decided who may cancel, so the Bureau's trusted call is used.
    const outcome = await host.goals.cancel(input.goalRunId, {
      ...(input.reason === undefined ? {} : { reason: input.reason }),
      ...(input.expectedRevision === undefined ? {} : { expectedRevision: input.expectedRevision }),
    });
    switch (outcome.outcome) {
      case 'not-found':
        throw resourceNotFound('goal', input.goalRunId);
      case 'record-unreadable':
        throw {
          code: 'Unavailable',
          message: `The record of goal "${input.goalRunId}" cannot be read`,
          data: { reason: 'goal-record-unreadable' },
        } satisfies OperationFault;
      case 'stale-revision':
        throw staleGoalFault(input.goalRunId, outcome.goal.revision, input.expectedRevision);
      default:
        return {
          goalRunId: input.goalRunId,
          outcome: outcome.outcome,
          status: outcome.goal.status,
          revision: outcome.goal.revision,
        };
    }
  },
});

const updateInput = z.object({
  goalRunId: goalIdentifier.describe('The identifier of the goal to change.'),
  expectedRevision: z
    .number()
    .int()
    .min(0)
    .describe(
      'The goal’s `revision` the caller read; when it has changed since, the call is a `StaleRevision` fault and nothing is written.',
    ),
  prompt: z
    .string()
    .min(1)
    .max(100_000)
    .optional()
    .describe('The prompt each attempt the goal opens from now on is given.'),
  agentName: z
    .string()
    .min(1)
    .max(256)
    .optional()
    .describe(
      'The catalog agent that runs the attempts the goal opens from now on; an attempt already opened keeps the agent it ran as. It must be in the catalog and able to run durably, and it changes only while an attempt is in flight.',
    ),
  validator: validatorRequest
    .optional()
    .describe(
      'The validator each check from now on runs: one this Bureau was configured with, by exact name and version. A different validator clears the goal’s stored configuration, so name the one it takes; the same validator keeps its configuration unless one is named.',
    ),
  maximumAttempts: positiveInteger
    .optional()
    .describe(
      'How many attempts the goal may make in all, at most 256. It must leave room for an attempt beyond those already opened.',
    ),
});

const updateOutput = z.object({
  goalRunId: z.string(),
  /** `updated`: the change is committed. `unchanged`: the goal already said so; nothing was written. */
  outcome: z.enum(['updated', 'unchanged']),
  status: goalStatus,
  /** The goal’s revision after the call, for the next `expectedRevision`. */
  revision: z.number().int(),
});

/** The fault a refused update is answered with. */
function updateRefusal(
  outcome: Extract<BureauGoalUpdateOutcome, { outcome: 'rejected' }>,
  agentName: string | undefined,
): OperationFault {
  switch (outcome.code) {
    case 'agent-not-found':
      return resourceNotFound('agent', agentName ?? '');
    case 'invalid-configuration':
    case 'objective-too-large':
      return invalidParams(outcome);
    case 'terminal':
    case 'cancellation-requested':
    case 'agent-between-attempts':
    case 'attempt-limit-fixed':
    case 'attempt-limit-too-low':
      return { code: 'Conflict', message: outcome.reason, data: { reason: outcome.code } };
    default:
      return { code: 'Unprocessable', message: outcome.reason, data: { reason: outcome.code } };
  }
}

export const goalsUpdateOperation = defineOperation<
  typeof updateInput,
  typeof updateOutput,
  BureauGoalsOperationHost
>({
  name: 'bureau.goals.update',
  authorize: authorizeWorkspaceOperation('bureau.goals.update'),
  mcpExposable: false,
  summary: 'Change a goal',
  description:
    'Changes one of the caller’s own goals for the attempts it has not yet made (COR-2017); a caller holding `bureau.goals:write` changes any owner’s, and anyone else is answered `NotFound`. It names at least one of `prompt`, `agentName`, `validator`, and `maximumAttempts`, and `expectedRevision`, which is compared inside the store’s compare-and-swap that writes the change: a goal that has changed since is a `StaleRevision` fault whose `currentRevision` is the revision now current, and nothing is written. An attempt already made keeps the validator it was checked against, an attempt in flight keeps the prompt it started with, and no attempt is started. Under the default `continue` conversation the first retry opened after a prompt change is turned with the new prompt and then the validator’s feedback, and every later retry is the feedback alone, because the transcript then holds the prompt. `agentName` is the agent the attempts opened from now on run as: an attempt already opened keeps the agent it was opened under, which its record carries, and the ownership, fence and session checks read that agent. It changes only while an attempt is in flight, because a controller starting an attempt reads the agent and claims its run before the record says the attempt exists. A goal that has ended, or whose cancellation is recorded, is a `Conflict`; so is another agent while no attempt is in flight (`agent-between-attempts`), a limit that leaves no room for another attempt, and a new limit while the goal’s last allowed attempt is in flight (`data.reason` says which). An agent the caller may not name, or the catalog lacks, is `NotFound`; an agent that cannot run durably, a validator the Bureau lacks, or one that cannot supply the determinism the goal requires, is `Unprocessable`. The write scope does not imply the read scope, so the receipt carries the status and revision and nothing else of the goal.',
  destructive: true,
  tags: ['Goals'],
  inputSchema: updateInput,
  outputSchema: updateOutput,
  producibleFaults: [
    'InvalidParams',
    'NotFound',
    'Conflict',
    'StaleRevision',
    'Unprocessable',
    'Unavailable',
  ],
  access: { kind: 'authenticated' },
  discoverable: true,
  transports,
  unknownKeyPolicy,
  invoke: async ({ input, host, principal }) => {
    await goalFor(host, principal, input.goalRunId, 'bureau.goals:write');
    if (
      input.prompt === undefined &&
      input.agentName === undefined &&
      input.validator === undefined &&
      input.maximumAttempts === undefined
    ) {
      const message =
        'An update must name at least one of prompt, agentName, validator, and maximumAttempts.';
      throw {
        code: 'InvalidParams',
        message,
        data: { issues: [{ path: ['goal'], message, code: 'custom' }] },
      } satisfies OperationFault;
    }
    // An agent the caller may not name (COR-1904) is as unknown to it as one the catalog lacks.
    if (
      input.agentName !== undefined &&
      !host.agentVisibility.mayName(principal, input.agentName)
    ) {
      throw resourceNotFound('agent', input.agentName);
    }
    // The predicate has decided who may change the goal, so the Bureau's trusted call is used.
    const outcome = await host.goals.update(input.goalRunId, {
      expectedRevision: input.expectedRevision,
      // COR-3422: who is changing it, for the record alone.
      editedBy: principal.method === 'unauthenticated' ? undefined : ownerOfPrincipal(principal),
      startedBy: starterOf(principal),
      ...(input.prompt === undefined ? {} : { prompt: input.prompt }),
      ...(input.agentName === undefined ? {} : { agentName: input.agentName }),
      ...(input.validator === undefined ? {} : { validator: input.validator }),
      ...(input.maximumAttempts === undefined ? {} : { maximumAttempts: input.maximumAttempts }),
    });
    switch (outcome.outcome) {
      case 'not-found':
        throw resourceNotFound('goal', input.goalRunId);
      case 'record-unreadable':
        throw {
          code: 'Unavailable',
          message: `The record of goal "${input.goalRunId}" cannot be read`,
          data: { reason: 'goal-record-unreadable' },
        } satisfies OperationFault;
      case 'contended':
        throw {
          code: 'Unavailable',
          message: `Goal "${input.goalRunId}" changed under every try to write the update; read it and call again`,
          data: { reason: 'goal-record-contended' },
        } satisfies OperationFault;
      case 'stale-revision':
        throw {
          code: 'StaleRevision',
          message: `Goal "${input.goalRunId}" is at revision ${outcome.goal.revision}, not the expected revision ${input.expectedRevision}`,
          data: {
            expectedRevision: input.expectedRevision,
            currentRevision: outcome.goal.revision,
          },
        } satisfies OperationFault;
      case 'rejected':
        throw outcome.code === 'agent-not-found'
          ? await agentNotFound(host, principal, input.agentName ?? '')
          : updateRefusal(outcome, input.agentName);
      default:
        return {
          goalRunId: input.goalRunId,
          outcome: outcome.outcome,
          status: outcome.goal.status,
          revision: outcome.goal.revision,
        };
    }
  },
});

/** The goal operations, in the order the handler serves them. */
export const bureauGoalsOperations = [
  goalsListOperation,
  goalsGetOperation,
  goalsVerdictOperation,
  goalsCreateOperation,
  goalsCancelOperation,
  goalsUpdateOperation,
] as const;
