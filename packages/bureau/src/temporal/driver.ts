import { createHash, randomUUID } from 'node:crypto';

import {
  parseSessionInputPayload,
  snapshotPayload,
  type DurableRunReading,
} from '@lostgradient/operative';
import {
  type Client,
  type WorkflowExecutionDescription,
  type ScheduleDescription,
  MONTHS,
  ScheduleAlreadyRunning,
  ScheduleNotFoundError,
  type WorkflowHandle,
  WorkflowExecutionAlreadyStartedError,
  WorkflowNotFoundError,
} from '@temporalio/client';
import { Conversation, isConversationHistory } from 'conversationalist';
import { z } from 'zod';

import { BureauError, toBadRequest } from '../bureau-errors';
import { canonicalJson } from '../canonical-json';
import type {
  AgentExecutionDriver,
  AgentExecutionGoalAttempt,
  AgentExecutionReference,
  AgentExecutionStart,
} from '../weft-execution-driver';
import {
  type GoalAttempt,
  type InputCommand,
  type InputReceiptQuery,
  type InputUpdateOutcome,
  type ReviewCommand,
  type ReviewOutcome,
  type ReviewReceiptQuery,
  type SessionIdentity,
  type SessionSeed,
  type SessionStart,
  type SessionState,
  type StoredRunResult,
  type TemporalAgentDefinition,
  sessionInputReceiptQuery,
  sessionInputUpdate,
  sessionMemoKey,
  sessionIdOf,
  sessionReviewUpdate,
  sessionReviewReceiptQuery,
  replayInput,
  replayReview,
  sessionStateQuery,
  sessionWorkflowName,
} from './contract';

export interface TemporalBureauExecutionOptions {
  /** The caller owns the Temporal connection and restricts namespace access to trusted hosts. */
  readonly client: Pick<Client, 'workflow' | 'schedule'>;
  /** A Worker serving the Bureau agent session workflow and its Activities. */
  readonly taskQueue: string;
  /** Only configured definitions can be started. Old revisions must remain available to Workers. */
  readonly resolveAgent: (
    name: string,
  ) => TemporalAgentDefinition | undefined | Promise<TemporalAgentDefinition | undefined>;
  /** Verify the owner and select the pinned validator for an issued goal attempt. */
  readonly authorizeGoalAttempt?: (
    scope: string,
    principal: string,
    goalId: string,
  ) => GoalAttempt['validator'] | undefined | Promise<GoalAttempt['validator'] | undefined>;
}

const missing = { status: 'not-found' } as const;
const unsupported = { status: 'unsupported' } as const;
const identitySchema = z.object({
  version: z.literal(1),
  scope: z.string().min(1),
  principal: z.string().min(1),
  sessionId: z.string().min(1),
  commandId: z.string().min(1),
  digest: z.string().regex(/^[0-9a-f]{64}$/),
  scheduleId: z.string().optional(),
  goalId: z.string().optional(),
});
const definitionSchema = z.object({
  revision: z.string().min(1),
  maximumSteps: z.number().int().min(1).max(64),
  reviewBeforeStart: z.boolean().optional(),
});
const executionPattern = /^(bureau-[0-9a-f]{64}(?:-[^@]+)?)@([0-9a-f-]{36})$/;
const schedulePattern = /^bureau-schedule-[0-9a-f]{64}$/;
const cancelSettled = { status: 'recorded', receipt: { receipt: 'canceled' } } as const;
const cancelClosed = {
  status: 'recorded',
  receipt: { receipt: 'rejected', reason: 'already-terminal' },
} as const;

function digest(value: unknown): string {
  return createHash('sha256').update(canonicalJson(value)).digest('hex');
}

function identityOf(description: WorkflowExecutionDescription): SessionIdentity | undefined {
  if (description.type !== sessionWorkflowName) return undefined;
  const identity = identitySchema.safeParse(description.memo?.[sessionMemoKey]);
  return identity.success ? identity.data : undefined;
}

function initialInput(value: AgentExecutionStart['input']): SessionSeed | undefined {
  if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
    if ('conversation' in value) {
      const conversation = structuredClone(value.conversation);
      if (!isConversationHistory(conversation)) {
        toBadRequest('The input conversation must be valid ConversationHistory');
      }
      return { conversation };
    }
    if ('append' in value || 'continue' in value) return undefined;
  }
  return snapshotPayload(parseSessionInputPayload(value));
}

function runResult(
  stored: StoredRunResult | undefined,
  reason: 'aborted' | 'error' | 'elicitation-denied',
) {
  const conversation = new Conversation(stored?.conversation);
  if (stored === undefined) {
    return {
      conversation,
      steps: [],
      content: '',
      parts: [],
      usage: { prompt: 0, completion: 0, total: 0 },
      finishReason: reason,
    };
  }
  return {
    ...stored,
    conversation,
    steps: stored.steps.map((step) => ({ ...step, conversation })),
  };
}

export function createTemporalBureauExecution({
  client,
  taskQueue,
  resolveAgent,
  authorizeGoalAttempt,
}: TemporalBureauExecutionOptions): (scope: string) => AgentExecutionDriver {
  if (taskQueue.trim().length === 0) toBadRequest('A Temporal task queue is required');
  return (scope) => {
    const workflows = client.workflow;
    const capabilities = Object.freeze({
      start: 'supported',
      input: 'supported',
      wait: 'supported',
      cancel: 'supported',
      result: 'supported',
      review: 'supported',
      goal: 'unverified',
      goalAttempt: authorizeGoalAttempt === undefined ? 'unsupported' : 'supported',
      schedule: 'supported',
      memory: 'unsupported',
      guardrails: 'unsupported',
      toolApproval: 'unsupported',
      expiringWait: 'unsupported',
      recurringSchedule: 'unsupported',
      childAgents: 'unsupported',
      tasks: 'unsupported',
      existingContext: 'unsupported',
    } as const);

    async function describe(handle: WorkflowHandle) {
      try {
        return await handle.describe();
      } catch (error) {
        if (error instanceof WorkflowNotFoundError) return undefined;
        throw error;
      }
    }

    async function owned(reference: AgentExecutionReference, principal: string) {
      const run = reference?.run;
      const session = reference?.session;
      if (
        reference?.version !== 1 ||
        run?.kind !== 'agent-run' ||
        session?.kind !== 'session' ||
        run.scope !== scope ||
        session.scope !== scope ||
        typeof run.id !== 'string' ||
        typeof session.id !== 'string' ||
        typeof principal !== 'string' ||
        principal.trim().length === 0
      ) {
        return undefined;
      }
      const sessionId = session.id;
      const execution = executionPattern.exec(run.id);
      const workflowId = execution?.[1];
      const runId = execution?.[2];
      if (workflowId === undefined || runId === undefined) return undefined;
      const handle = workflows.getHandle(workflowId, runId, {
        firstExecutionRunId: runId,
        followRuns: false,
      });
      const description = await describe(handle);
      if (description === undefined || description.runId !== runId) return undefined;
      const identity = identityOf(description);
      return identity?.scope === scope &&
        identity.principal === principal &&
        sessionIdOf(identity, description.workflowId) === sessionId
        ? { handle, description, sessionId, identity }
        : undefined;
    }

    function referenceOf(description: WorkflowExecutionDescription, identity: SessionIdentity) {
      return {
        version: 1,
        run: { kind: 'agent-run', scope, id: `${description.workflowId}@${description.runId}` },
        session: { kind: 'session', scope, id: sessionIdOf(identity, description.workflowId) },
      } as const;
    }

    async function readSchedule(id: string): Promise<ScheduleDescription | undefined> {
      try {
        return await client.schedule.getHandle(id).describe();
      } catch (error) {
        if (error instanceof ScheduleNotFoundError) return undefined;
        throw error;
      }
    }

    function admitted(description: WorkflowExecutionDescription, identity: SessionIdentity) {
      const prior = identityOf(description);
      if (
        prior?.scope !== identity.scope ||
        prior.principal !== identity.principal ||
        prior.commandId !== identity.commandId ||
        prior.digest !== identity.digest
      ) {
        throw new BureauError('The start command already names a different request', 'CONFLICT');
      }
      const reference = referenceOf(description, prior);
      return {
        status: 'admitted',
        reference,
        receipt: {
          runId: reference.run.id,
          requestId: prior.commandId,
          createdAt: description.startTime.toISOString(),
          status: 'submitted',
        },
      } as const;
    }

    function validateCommand(principal: string, commandId: string) {
      if (typeof principal !== 'string' || principal.trim().length === 0) {
        toBadRequest('"principal" must identify the caller');
      }
      if (typeof commandId !== 'string' || commandId.trim().length === 0) {
        toBadRequest('"commandId" must be a non-empty string');
      }
    }

    async function startSession(
      {
        agentName,
        commandId,
        contextId,
        input,
        principal,
        requestContext,
        signal,
      }: AgentExecutionStart,
      goal?: Pick<AgentExecutionGoalAttempt, 'goalId' | 'attemptIndex'>,
    ): ReturnType<AgentExecutionDriver['start']> {
      validateCommand(principal, commandId);
      if (contextId !== undefined || requestContext !== undefined) return unsupported;
      const seed = initialInput(input);
      if (seed === undefined) return unsupported;
      signal?.throwIfAborted();
      const workflowId = `bureau-${digest([goal?.goalId, scope, principal, commandId])}`;
      const identity: SessionIdentity = {
        version: 1,
        scope,
        principal,
        commandId,
        sessionId: workflowId,
        digest: digest([agentName, seed]),
        ...(goal === undefined ? {} : { goalId: goal.goalId }),
      };
      const existing = await describe(workflows.getHandle(workflowId));
      if (existing !== undefined) return admitted(existing, identity);
      const registered = await resolveAgent(agentName);
      if (registered === undefined) return missing;
      const definition = definitionSchema.parse(registered) as TemporalAgentDefinition;
      let goalAttempt: GoalAttempt | undefined;
      if (goal !== undefined) {
        const validator = await authorizeGoalAttempt?.(scope, principal, goal.goalId);
        if (validator === undefined) return missing;
        if (
          typeof validator.name !== 'string' ||
          typeof validator.version !== 'string' ||
          validator.name.trim().length === 0 ||
          validator.version.trim().length === 0
        ) {
          toBadRequest('The goal attempt requires a named, pinned validator');
        }
        goalAttempt = { ...goal, validator: { name: validator.name, version: validator.version } };
      }
      const start: SessionStart = {
        identity,
        agentName,
        definition,
        input: seed,
        ...(goalAttempt === undefined ? {} : { goalAttempt }),
      };
      signal?.throwIfAborted();
      let handle: WorkflowHandle;
      try {
        const started = await workflows.start(sessionWorkflowName, {
          workflowId,
          taskQueue,
          args: [start],
          memo: { [sessionMemoKey]: identity },
          workflowIdReusePolicy: 'REJECT_DUPLICATE',
        });
        handle = workflows.getHandle(workflowId, started.firstExecutionRunId);
      } catch (cause) {
        if (!(cause instanceof WorkflowExecutionAlreadyStartedError)) {
          return { status: 'unknown', cause };
        }
        handle = workflows.getHandle(workflowId);
      }
      const accepted = await describe(handle);
      return accepted === undefined ? { status: 'unknown' } : admitted(accepted, identity);
    }

    return {
      capabilities,
      start: startSession,
      async startGoalAttempt({ agentName, input, principal, signal, goalId, attemptIndex }) {
        if (authorizeGoalAttempt === undefined || attemptIndex !== 0) return unsupported;
        if (typeof goalId !== 'string' || goalId.trim().length === 0) {
          toBadRequest('The goal attempt must identify its goal');
        }
        return startSession(
          { agentName, input, principal, signal, commandId: `goal/${goalId}/${attemptIndex}` },
          { goalId, attemptIndex },
        );
      },
      async goalAttemptVerdict(reference, principal) {
        if (authorizeGoalAttempt === undefined) return unsupported;
        const execution = await owned(reference, principal);
        if (execution === undefined || execution.identity.goalId === undefined) return missing;
        if (execution.description.status.name === 'RUNNING') return { status: 'not-terminal' };
        try {
          const { verdict } = await execution.handle.query<SessionState>(sessionStateQuery);
          return verdict === undefined ? { status: 'no-verdict' } : { status: 'recorded', verdict };
        } catch (cause) {
          return { status: 'unknown', cause };
        }
      },
      async input(reference, request) {
        const payload = snapshotPayload(parseSessionInputPayload(request.payload));
        const { principal, deliveryMode, expiresAt, supersedes, incarnation } = request;
        const id = request.id ?? randomUUID();
        if (typeof id !== 'string' || id.trim().length === 0) {
          toBadRequest('An input command ID must be a non-empty string');
        }
        if (deliveryMode !== 'queue' && deliveryMode !== 'steer') {
          toBadRequest('Unknown session input delivery mode');
        }
        if (expiresAt !== undefined && !Number.isFinite(Date.parse(expiresAt))) {
          toBadRequest('An input expiry must be a valid instant');
        }
        if (supersedes !== undefined || incarnation !== undefined) return unsupported;
        const command: InputCommand = {
          id,
          payload,
          deliveryMode,
          payloadDigest: digest(payload),
          ...(expiresAt === undefined ? {} : { expiresAt }),
        };
        const execution = await owned(reference, principal);
        if (execution === undefined) return missing;
        const { handle, description, sessionId } = execution;
        const observe = () =>
          handle.query<InputReceiptQuery, [string]>(sessionInputReceiptQuery, id);
        const terminal = {
          status: 'recorded',
          admission: { outcome: 'session-terminal', sessionId },
        } as const;
        try {
          const prior = await observe();
          if (prior !== undefined) {
            return { status: 'recorded', admission: replayInput(prior, command) };
          }
          if (description.status.name !== 'RUNNING') return terminal;
          const admission = await handle.executeUpdate<InputUpdateOutcome, [InputCommand]>(
            sessionInputUpdate,
            { args: [command], updateId: digest([sessionInputUpdate, command]) },
          );
          return { status: 'recorded', admission };
        } catch (cause) {
          try {
            const prior = await observe();
            if (prior !== undefined) {
              return { status: 'recorded', admission: replayInput(prior, command) };
            }
            const current = await describe(handle);
            if (current === undefined) return missing;
            if (current.status.name !== 'RUNNING') return terminal;
          } catch {
            return { status: 'unknown', cause };
          }
          return { status: 'unknown', cause };
        }
      },
      async inputReceipt(reference, principal, commandId) {
        const execution = await owned(reference, principal);
        if (execution === undefined) return missing;
        try {
          const prior = await execution.handle.query<InputReceiptQuery, [string]>(
            sessionInputReceiptQuery,
            commandId,
          );
          return prior === undefined ? missing : { status: 'recorded', receipt: prior.receipt };
        } catch (cause) {
          return { status: 'unknown', cause };
        }
      },
      async wait(reference, principal) {
        const execution = await owned(reference, principal);
        if (execution === undefined) return missing;
        if (execution.description.status.name !== 'RUNNING') return { status: 'not-waiting' };
        const { review } = await execution.handle.query<SessionState>(sessionStateQuery);
        return review === undefined
          ? { status: 'not-waiting' }
          : {
              status: 'waiting',
              waits: [
                { kind: 'human-wait', reviewId: review.reviewId, signalName: sessionReviewUpdate },
              ],
              wakeAt: null,
              review,
            };
      },
      async review(reference, principal, request) {
        const command = { ...request };
        if (
          typeof command.id !== 'string' ||
          command.id.trim().length === 0 ||
          typeof command.reviewId !== 'string' ||
          !Number.isSafeInteger(command.revision) ||
          (command.decision !== 'approve' && command.decision !== 'deny')
        ) {
          toBadRequest('The review decision must identify an exact review and revision');
        }
        const execution = await owned(reference, principal);
        if (execution === undefined) return missing;
        const { handle, description } = execution;
        const observe = () =>
          handle.query<ReviewReceiptQuery, [string]>(sessionReviewReceiptQuery, command.id);
        try {
          const prior = await observe();
          if (prior !== undefined) return replayReview(prior, command);
          if (description.status.name !== 'RUNNING') return { status: 'closed' };
          return await handle.executeUpdate<ReviewOutcome, [ReviewCommand]>(sessionReviewUpdate, {
            args: [command],
            updateId: digest([sessionReviewUpdate, command]),
          });
        } catch (cause) {
          try {
            const prior = await observe();
            if (prior !== undefined) return replayReview(prior, command);
            const current = await describe(handle);
            if (current === undefined) return missing;
            if (current.status.name !== 'RUNNING') return { status: 'closed' };
          } catch {
            return { status: 'unknown', cause };
          }
          return { status: 'unknown', cause };
        }
      },
      async schedule({ agentName, commandId, input, principal, at }) {
        validateCommand(principal, commandId);
        const time = new Date(at);
        const month = MONTHS[time.getUTCMonth()];
        if (month === undefined || time.getUTCMilliseconds() !== 0) {
          toBadRequest('A schedule requires a valid whole-second instant');
        }
        const seed = initialInput(input);
        if (seed === undefined) return unsupported;
        const key = digest([scope, principal, commandId]);
        const scheduleId = `bureau-schedule-${key}`;
        const workflowId = `bureau-${key}`;
        const identity: SessionIdentity = {
          version: 1,
          scope,
          principal,
          commandId,
          scheduleId,
          sessionId: workflowId,
          digest: digest([agentName, seed, time.toISOString()]),
        };
        const acknowledged = { status: 'scheduled', scheduleId } as const;
        const checkExisting = (description: ScheduleDescription) => {
          const saved = identitySchema.safeParse(description.memo?.[sessionMemoKey]);
          if (!saved.success || canonicalJson(saved.data) !== canonicalJson(identity)) {
            throw new BureauError(
              'The schedule command already names a different request',
              'CONFLICT',
            );
          }
          return acknowledged;
        };
        const existing = await readSchedule(scheduleId);
        if (existing !== undefined) return checkExisting(existing);
        const registered = await resolveAgent(agentName);
        if (registered === undefined) return missing;
        const definition = definitionSchema.parse(registered) as TemporalAgentDefinition;
        const start: SessionStart = { identity, agentName, definition, input: seed };
        try {
          await client.schedule.create({
            scheduleId,
            memo: { [sessionMemoKey]: identity },
            spec: {
              calendars: [
                {
                  year: time.getUTCFullYear(),
                  month,
                  dayOfMonth: time.getUTCDate(),
                  hour: time.getUTCHours(),
                  minute: time.getUTCMinutes(),
                  second: time.getUTCSeconds(),
                },
              ],
              timezone: 'UTC',
            },
            state: { remainingActions: 1 },
            action: {
              type: 'startWorkflow',
              workflowType: sessionWorkflowName,
              taskQueue,
              workflowId,
              args: [start],
              memo: { [sessionMemoKey]: identity },
            },
          });
          return acknowledged;
        } catch (cause) {
          if (!(cause instanceof ScheduleAlreadyRunning)) return { status: 'unknown', cause };
          const raced = await readSchedule(scheduleId);
          return raced === undefined ? { status: 'unknown', cause } : checkExisting(raced);
        }
      },
      async scheduleOccurrence(scheduleId, principal) {
        if (!schedulePattern.test(scheduleId)) return missing;
        const schedule = await readSchedule(scheduleId);
        const saved = identitySchema.safeParse(schedule?.memo?.[sessionMemoKey]);
        if (
          schedule === undefined ||
          !saved.success ||
          saved.data.scope !== scope ||
          saved.data.principal !== principal ||
          saved.data.scheduleId !== scheduleId
        ) {
          return missing;
        }
        const occurrence = schedule.info.recentActions.at(-1)?.action.workflow;
        if (occurrence === undefined) return { status: 'pending' };
        const native = await describe(
          workflows.getHandle(occurrence.workflowId, occurrence.firstExecutionRunId),
        );
        const identity = native === undefined ? undefined : identityOf(native);
        if (
          identity === undefined ||
          native === undefined ||
          canonicalJson(identity) !== canonicalJson(saved.data)
        )
          return missing;
        return { status: 'started', reference: referenceOf(native, identity) };
      },
      async cancel(reference, principal) {
        const execution = await owned(reference, principal);
        if (execution === undefined) return missing;
        const { handle, description } = execution;
        if (description.status.name === 'CANCELLED') return cancelSettled;
        if (description.status.name !== 'RUNNING') return cancelClosed;
        try {
          await handle.cancel();
          return { status: 'recorded', receipt: { receipt: 'cancel-requested' } };
        } catch (cause) {
          const current = await describe(handle);
          if (current === undefined) return missing;
          if (current.status.name === 'CANCELLED') return cancelSettled;
          if (current.status.name !== 'RUNNING') return cancelClosed;
          return { status: 'unknown', cause };
        }
      },
      async result(reference, principal) {
        const execution = await owned(reference, principal);
        if (execution === undefined) return missing;
        const { description, handle } = execution;
        const status = description.status.name;
        if (status === 'RUNNING') return { status: 'not-terminal' };
        try {
          if (status === 'COMPLETED') {
            const stored: StoredRunResult | undefined = await handle.result();
            return { status: 'completed', result: runResult(stored, 'elicitation-denied') };
          }
          const { result } = await handle.query<SessionState>(sessionStateQuery);
          const workflowStatus: Extract<DurableRunReading, { status: 'ended' }>['workflowStatus'] =
            status === 'CANCELLED' ? 'cancelled' : status === 'TIMED_OUT' ? 'timed-out' : 'failed';
          const finishReason = status === 'CANCELLED' ? 'aborted' : 'error';
          return {
            status: 'ended',
            workflowStatus,
            finishReason,
            detail: undefined,
            result: { ...runResult(result, finishReason), finishReason },
          };
        } catch (cause) {
          return { status: 'unknown', cause };
        }
      },
    };
  };
}
