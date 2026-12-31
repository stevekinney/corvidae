import { afterEach, describe, expect, it, setSystemTime } from 'bun:test';
import { createHash } from 'node:crypto';

import { SESSION_ARCHIVED_AT_METADATA_KEY } from '@lostgradient/operative';
import { Conversation } from 'conversationalist';

import { rejectionOf } from '@lostgradient/testing/promise-outcome';

import { ContextDeletedError } from '../bureau-errors';
import { BureauLedgerConflictError } from '../command-ledger';
import { canonicalJson } from '../canonical-json';
import type { AgentExecutionReference, AgentExecutionStart } from '../weft-execution-driver';
import {
  contextRecordWorkflowName,
  contextSessionWorkflowName,
  sessionWorkflowName,
  unstartableScheduledRunWorkflowName,
} from './contract';
import { createTemporalBureauExecution, startScheduledRun } from './driver';
import { createFakeTemporal } from './fake-temporal.test-support';

const operations = {
  start: 'supported',
  input: 'supported',
  wait: 'supported',
  cancel: 'supported',
  result: 'supported',
  review: 'supported',
  schedule: 'supported',
  goal: 'supported',
} as const;

const features = {
  memory: 'supported',
  guardrails: 'supported',
  toolApproval: 'supported',
  expiringWait: 'supported',
  recurringSchedule: 'supported',
  childAgents: 'supported',
  tasks: 'supported',
  existingContext: 'supported',
} as const;

// The driver reads its capabilities without calling Temporal, so the client is an empty double.
const client = { workflow: {}, schedule: {} } as never;

it('reports the Temporal driver feature keys and keeps its operation keys', () => {
  const withoutGoals = createTemporalBureauExecution({
    client,
    taskQueue: 'queue',
    resolveAgent: () => undefined,
  })('scope');
  expect(withoutGoals.capabilities).toEqual({
    ...operations,
    goalAttempt: 'unsupported',
    ...features,
  });

  const withGoals = createTemporalBureauExecution({
    client,
    taskQueue: 'queue',
    resolveAgent: () => undefined,
    authorizeGoalAttempt: () => undefined,
  })('scope');
  expect(withGoals.capabilities).toEqual({ ...operations, goalAttempt: 'supported', ...features });
});

it('refuses a review list timeout Temporal cannot use as a deadline when it is constructed', () => {
  const withTimeout = (reviewListTimeoutMilliseconds: number) => () =>
    createTemporalBureauExecution({
      client,
      taskQueue: 'queue',
      resolveAgent: () => undefined,
      reviewListTimeoutMilliseconds,
    });
  // A deadline this far out makes every gRPC call of the listing throw, which would leave each
  // Run out of the list instead of failing here.
  for (const refused of [3_600_001, Number.MAX_SAFE_INTEGER, 0, -1, Number.NaN]) {
    expect(withTimeout(refused)).toThrow(
      'A review list timeout must be a positive number of milliseconds, at most one hour',
    );
  }
  expect(withTimeout(3_600_000)).not.toThrow();
  expect(withTimeout(1)).not.toThrow();
});

const principal = 'owner';

/**
 * A driver over the fake client whose `echo` agent starts Runs only the test completes. With
 * `hold`, the first start of a `holdType` Workflow, by default a continuing Run's after its claim,
 * waits until the test releases it.
 */
function harness({ hold = false, holdType = contextSessionWorkflowName as string } = {}) {
  const held = Promise.withResolvers<string>();
  const released = Promise.withResolvers<void>();
  let holding = !hold;
  let recordHold:
    | {
        readonly held: PromiseWithResolvers<string>;
        readonly released: PromiseWithResolvers<void>;
      }
    | undefined;
  const temporal = createFakeTemporal({
    beforeStart: async (type, workflowId) => {
      if (type === contextRecordWorkflowName && workflowId.includes('-record-') && recordHold) {
        const armed = recordHold;
        recordHold = undefined;
        armed.held.resolve(workflowId);
        await armed.released.promise;
        return;
      }
      if (type !== holdType || holding) return;
      holding = true;
      held.resolve(workflowId);
      await released.promise;
    },
  });
  /**
   * Holds the next write of a context's revision before it is started, until the test releases it;
   * every later write goes through.
   */
  const holdNextRecord = () => {
    recordHold = {
      held: Promise.withResolvers<string>(),
      released: Promise.withResolvers<void>(),
    };
    return { held: recordHold.held.promise, release: recordHold.released };
  };
  const driver = createTemporalBureauExecution({
    client: temporal.client,
    taskQueue: 'queue',
    resolveAgent: (name) =>
      name === 'echo' || name === 'renamed' ? { revision: 'echo-r1', maximumSteps: 2 } : undefined,
  })('scope');
  const start = (commandId: string, contextId?: string) =>
    driver.start({
      principal,
      agentName: 'echo',
      commandId,
      input: commandId,
      ...(contextId === undefined ? {} : { contextId }),
    } satisfies AgentExecutionStart);
  /** Closes a Run with a turn that answers what it was asked. */
  const finish = (reference: AgentExecutionReference) => {
    const conversation = new Conversation();
    conversation.appendMessages({ role: 'user', content: reference.run.id });
    conversation.appendMessages({ role: 'assistant', content: 'done' });
    temporal.complete(reference.run.id.split('@')[0] ?? '', {
      conversation: conversation.current,
    });
  };
  /** A context whose root Run has ended. */
  const context = async (commandId: string) => {
    const root = await start(commandId);
    if (root.status !== 'admitted') throw new Error('the root did not start');
    finish(root.reference);
    return root.reference.session.id;
  };
  return {
    temporal,
    driver,
    start,
    finish,
    context,
    held: held.promise,
    release: released,
    holdNextRecord,
  };
}

describe('a start on a context racing an archive', () => {
  afterEach(() => setSystemTime());

  it('starts a distinct failed occurrence after an archive overtakes its command reservation', async () => {
    const { driver, temporal, context, holdNextRecord } = harness();
    const contextId = await context('root');
    const hold = holdNextRecord();
    const request = {
      scheduleId: 'schedule',
      agentName: 'echo',
      input: 'report',
      principal,
      commandId: 'fire',
      contextId,
      manual: false,
    };
    const pending = startScheduledRun(driver, request);
    await hold.held;
    expect(await driver.contexts!.archive(contextId)).toMatchObject({ changed: true });
    hold.release.resolve();
    const outcome = await pending;
    expect(outcome.status).toBe('started');
    if (outcome.status !== 'started') throw new Error('missing failed run');
    expect(outcome.unstartable).toBe(true);
    const id = outcome.runId.split('@')[0]!;
    expect(temporal.executions.get(id)?.type).toBe(unstartableScheduledRunWorkflowName);
    expect(await startScheduledRun(driver, request)).toEqual(outcome);
  });

  it('does not adopt an unrelated execution occupying a failed occurrence ID', async () => {
    const { driver, temporal } = harness();
    const commandId = 'collision';
    const digest = createHash('sha256')
      .update(canonicalJson(['unstartable-scheduled-run', 'scope', principal, commandId]))
      .digest('hex');
    await temporal.workflow.start(contextRecordWorkflowName, { workflowId: `bureau-${digest}` });
    const outcome = await startScheduledRun(driver, {
      scheduleId: 'schedule',
      agentName: 'missing',
      input: 'report',
      principal,
      commandId,
      manual: false,
    });
    expect(outcome.status).toBe('unknown');
  });

  it('permits a saved-agent schedule to retain its historical context without widening public starts', async () => {
    const { driver, context } = harness();
    const contextId = await context('root');
    const publicStart = await rejectionOf(
      driver.start({
        principal,
        agentName: 'renamed',
        commandId: 'public',
        input: 'hi',
        contextId,
      }),
    );
    expect(publicStart).toMatchObject({ code: 'BAD_REQUEST' });
    const scheduled = await startScheduledRun(driver, {
      scheduleId: 'schedule',
      agentName: 'renamed',
      renamedSessionAgentName: 'echo',
      input: 'hi',
      principal,
      commandId: 'retained',
      contextId,
      manual: false,
    });
    expect(scheduled).toMatchObject({
      status: 'started',
      unstartable: false,
      sessionId: contextId,
    });
  });

  it('keeps an archive busy while any start that claimed the context has not started its Run', async () => {
    const { driver, start, finish, context, held, release } = harness({ hold: true });
    const contextId = await context('root');
    const pending = start('a', contextId);
    await held;
    const other = await start('b', contextId);
    if (other.status !== 'admitted') throw new Error('the second start was not admitted');
    finish(other.reference);

    expect(await rejectionOf(driver.contexts!.archive(contextId))).toMatchObject({
      reason: 'context-busy',
    });
    release.resolve();
    const admitted = await pending;
    expect(admitted.status).toBe('admitted');
  });

  it('refuses a start that stalled past its claim before its Run starts, and every retry of it', async () => {
    const { temporal, driver, start, finish, context, held, release } = harness({ hold: true });
    const contextId = await context('root');
    const pending = start('a', contextId);
    const stalled = await held;
    const other = await start('b', contextId);
    if (other.status !== 'admitted') throw new Error('the second start was not admitted');
    finish(other.reference);
    // The stalled start's claim lapses, so the archive wins the context.
    setSystemTime(new Date(Date.now() + 6 * 60 * 1000));
    expect(await driver.contexts!.archive(contextId)).toMatchObject({ changed: true });

    release.resolve();
    expect(await rejectionOf(pending)).toMatchObject({ reason: 'context-archived' });
    expect(await rejectionOf(start('a', contextId))).toMatchObject({ reason: 'context-archived' });
    // Its Run never started, so it ran no step.
    expect(temporal.executions.get(stalled)?.type).not.toBe(contextSessionWorkflowName);

    // Once the context is unarchived, a retry of the refused command is admitted, as on Weft,
    expect(await driver.contexts!.unarchive(contextId)).toMatchObject({ changed: true });
    const retried = await start('a', contextId);
    if (retried.status !== 'admitted') throw new Error('the retry was not admitted');
    expect(retried.reference.run.id.split('@')[0]).toBe(`${stalled}-1`);
    finish(retried.reference);
    // and once retention removes the refusal before its Run, a retry still answers with that Run.
    temporal.executions.delete(stalled);
    expect(await start('a', contextId)).toEqual(retried);
  });

  it('admits a stalled start whose refusal came from an archive that lost the context to another start', async () => {
    const { driver, start, finish, context, held, release, holdNextRecord } = harness({
      hold: true,
    });
    const contextId = await context('root');
    const pending = start('a', contextId);
    await held;
    // The stalled start's claim lapses, and an archive takes its Run's Workflow ID for a refusal,
    setSystemTime(new Date(Date.now() + 6 * 60 * 1000));
    const record = holdNextRecord();
    const archiving = rejectionOf(driver.contexts!.archive(contextId));
    await record.held;
    // but another start claims the context before the archive writes its revision.
    const other = await start('b', contextId);
    if (other.status !== 'admitted') throw new Error('the second start was not admitted');
    record.release.resolve();
    expect(await archiving).toMatchObject({ reason: 'context-busy' });
    finish(other.reference);

    // The archive never committed, so the context is open, and the stalled start runs.
    release.resolve();
    const admitted = await pending;
    expect(admitted.status).toBe('admitted');
    expect(await start('a', contextId)).toEqual(admitted);
    const read = await driver.contexts!.get(contextId);
    expect(read?.metadata[SESSION_ARCHIVED_AT_METADATA_KEY]).toBeUndefined();
  });
});

describe('a change naming an incarnation', () => {
  for (const change of ['archive', 'rename', 'delete'] as const) {
    it(`leaves the context restarted under its command untouched when a stale ${change} loses a revision`, async () => {
      const { temporal, driver, context, holdNextRecord } = harness();
      const contexts = driver.contexts!;
      const contextId = await context('root');
      const read = await contexts.get(contextId);
      const stale = read?.incarnation;
      const record = holdNextRecord();
      const changing =
        change === 'archive'
          ? contexts.archive(contextId, { incarnation: stale })
          : change === 'rename'
            ? contexts.rename(contextId, 'stale', { incarnation: stale })
            : contexts.delete(contextId, { incarnation: stale });
      await record.held;
      // While the change waits to write its revision, the context is deleted, Temporal's retention
      // removes the record of that, and the command starts the context again.
      expect(await contexts.delete(contextId)).toMatchObject({ deleted: true });
      expect(temporal.executions.delete(`${contextId}-deleted`)).toBe(true);
      expect(await context('root')).toBe(contextId);
      const restarted = await contexts.get(contextId);
      expect(restarted?.incarnation).not.toBe(stale);

      record.release.resolve();
      expect(await changing).toEqual(
        change === 'delete' ? { deleted: false, tasks: [] } : undefined,
      );
      const after = await contexts.get(contextId);
      expect(after?.incarnation).toBe(restarted?.incarnation);
      expect(after?.metadata).toEqual(restarted?.metadata);
    });
  }
});

describe('the ID of a deleted context', () => {
  it('stays taken for the start command that made it, and only its owner is told why', async () => {
    const { temporal, driver, start, context } = harness();
    const contextId = await context('root');
    expect(await driver.contexts!.delete(contextId)).toMatchObject({ deleted: true });

    for (const refused of [start('root'), start('next', contextId)]) {
      const error = await rejectionOf(refused);
      expect(error).toBeInstanceOf(ContextDeletedError);
      expect(error).toMatchObject({ contextId, reason: 'context-deleted' });
    }
    expect(
      await driver.start({
        principal: 'another',
        agentName: 'echo',
        commandId: 'next',
        input: 'hi',
        contextId,
      }),
    ).toEqual({ status: 'not-found' });
    expect(temporal.executions.has(contextId)).toBe(false);
    expect(await driver.contexts!.get(contextId)).toBeUndefined();
  });

  it('stays taken for a start that a deletion overtakes before its first Run exists', async () => {
    const { temporal, driver, start, context, held, release } = harness({
      hold: true,
      holdType: sessionWorkflowName,
    });
    const pending = start('root');
    const contextId = await held;
    // The same command starts the context meanwhile, and its owner deletes it.
    expect(await context('root')).toBe(contextId);
    expect(await driver.contexts!.delete(contextId)).toMatchObject({ deleted: true });

    release.resolve();
    expect(await rejectionOf(pending)).toBeInstanceOf(ContextDeletedError);
    expect(temporal.executions.has(contextId)).toBe(false);
  });

  it('stays taken for the command that branched it', async () => {
    const { temporal, driver, context } = harness();
    const contexts = driver.contexts!;
    const parent = await context('root');
    const branch = () =>
      contexts.fork(parent, { owner: principal, commandId: 'branch', throughMessageId: null });
    const { contextId } = await branch();
    expect(await contexts.delete(contextId)).toMatchObject({ deleted: true });
    expect(await rejectionOf(branch())).toBeInstanceOf(ContextDeletedError);
    expect(temporal.executions.has(contextId)).toBe(false);
  });

  it('stays taken for a schedule, whose occurrence fails and makes no context', async () => {
    const { temporal, driver, finish } = harness();
    const occurrence = (commandId: string, contextId?: string) =>
      startScheduledRun(driver, {
        scheduleId: 'schedule',
        agentName: 'echo',
        input: 'report',
        principal,
        commandId,
        manual: false,
        ...(contextId === undefined ? { chatCommandId: 'chat' } : { contextId }),
      });
    const made = await occurrence('first');
    if (made.status !== 'started') throw new Error('the first occurrence did not start');
    finish({ session: { id: made.sessionId }, run: { id: made.runId } } as never);
    const contextId = made.sessionId;
    expect(await driver.contexts!.delete(contextId)).toMatchObject({ deleted: true });

    for (const after of [await occurrence('second'), await occurrence('third', contextId)]) {
      if (after.status !== 'started') throw new Error('the occurrence was not recorded');
      expect(after.unstartable).toBe(true);
      expect(temporal.executions.get(after.runId.split('@')[0]!)?.args).toMatchObject([
        { reason: expect.stringContaining(`names session "${contextId}", which was not found`) },
      ]);
    }
    expect(temporal.executions.has(contextId)).toBe(false);
  });
});

describe('a command ID', () => {
  it('names one start across every context and new session, as Weft refuses another', async () => {
    const { start, finish, context } = harness();
    const first = await context('x');
    const second = await context('other');

    // A new session's command ID on a context.
    expect(await rejectionOf(start('x', second))).toBeInstanceOf(BureauLedgerConflictError);
    // A context's command ID on another context, and for a new session.
    const continued = await start('y', first);
    if (continued.status !== 'admitted') throw new Error('the continuing start was not admitted');
    finish(continued.reference);
    expect(await rejectionOf(start('y', second))).toBeInstanceOf(BureauLedgerConflictError);
    expect(await rejectionOf(start('y'))).toBeInstanceOf(BureauLedgerConflictError);
    // On its own context, it is the original receipt.
    expect(await start('y', first)).toEqual(continued);
  });
});
