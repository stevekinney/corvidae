import { afterEach, describe, expect, it, setSystemTime } from 'bun:test';

import { Conversation } from 'conversationalist';

import { rejectionOf } from '@lostgradient/testing/promise-outcome';

import { BureauLedgerConflictError } from '../command-ledger';
import type { AgentExecutionReference, AgentExecutionStart } from '../weft-execution-driver';
import { contextSessionWorkflowName } from './contract';
import { createTemporalBureauExecution } from './driver';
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
  toolApproval: 'unsupported',
  expiringWait: 'unsupported',
  recurringSchedule: 'unsupported',
  childAgents: 'unsupported',
  tasks: 'unsupported',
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

const principal = 'owner';

/**
 * A driver over the fake client whose `echo` agent starts Runs only the test completes. With
 * `hold`, the first continuing Run's start waits, after its claim, until the test releases it.
 */
function harness({ hold = false } = {}) {
  const held = Promise.withResolvers<string>();
  const released = Promise.withResolvers<void>();
  let holding = !hold;
  const temporal = createFakeTemporal({
    beforeStart: async (type, workflowId) => {
      if (type !== contextSessionWorkflowName || holding) return;
      holding = true;
      held.resolve(workflowId);
      await released.promise;
    },
  });
  const driver = createTemporalBureauExecution({
    client: temporal.client,
    taskQueue: 'queue',
    resolveAgent: (name) =>
      name === 'echo' ? { revision: 'echo-r1', maximumSteps: 2 } : undefined,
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
  return { temporal, driver, start, finish, context, held: held.promise, release: released };
}

describe('a start on a context racing an archive', () => {
  afterEach(() => setSystemTime());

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
