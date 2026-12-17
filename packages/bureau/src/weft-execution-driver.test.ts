import { createAgent, stopWhen, type GenerateFunction } from '@lostgradient/operative';
import { createTool, createToolbox } from 'armorer';
import { expect, it } from 'bun:test';
import { z } from 'zod';

import type { AgentDefinitions } from './agent-catalog';
import { createBureau } from './create-bureau';
import { createWeftExecutionDriver } from './weft-execution-driver';
import { waitForCondition } from './test';
import { deferred, userTexts } from './test/session-input-fixtures';
import { createSqliteStorageFixture } from './test/storage-fixtures';

const next = createTool({
  name: 'next',
  description: 'Continue to the next step',
  input: z.object({}),
  execute: async () => 'ok',
});

const agent = (generate: GenerateFunction) =>
  createAgent({ generate, toolbox: createToolbox([next]), stopWhen: stopWhen.noToolCalls() });

it('admits a durable agent, routes input to its exact run, and reads the same run result', async () => {
  const database = createSqliteStorageFixture();
  const firstStep = { started: deferred(), release: deferred() };
  const secondStep = { started: deferred(), release: deferred() };
  const bureau = await createBureau<AgentDefinitions>({
    id: 'execution-driver-test',
    agents: {
      scribe: agent(async ({ step, conversation }) => {
        const last = userTexts(conversation).at(-1);
        if (step === 0) {
          const gate = last === 'first' ? firstStep : secondStep;
          gate.started.resolve();
          await gate.release.promise;
          return { content: '', toolCalls: [{ name: 'next', arguments: {} }] };
        }
        return { content: last ?? '', toolCalls: [] };
      }),
    },
    storage: database.storage,
    durable: true,
  });

  try {
    const driver = bureau.execution;
    const request = {
      agentName: 'scribe',
      input: 'first',
      principal: 'alice',
      commandId: 'start-a',
    };
    const first = await driver.start(request);
    if (first.status !== 'admitted') throw new Error('Could not start the first run');
    expect(first.receipt).toBeDefined();
    expect(await driver.start(request)).toMatchObject({
      status: 'admitted',
      reference: first.reference,
    });
    await firstStep.started.promise;

    const second = await driver.start({
      ...request,
      input: 'second',
      commandId: 'start-b',
      contextId: first.reference.session.id,
    });
    if (second.status !== 'admitted') throw new Error('Could not start the second run');
    await secondStep.started.promise;
    const input = {
      id: 'note',
      principal: 'alice',
      deliveryMode: 'queue' as const,
      payload: 'only first',
    };

    expect(await driver.input(first.reference, { ...input, principal: 'bob' })).toEqual({
      status: 'not-found',
    });
    expect(await driver.input(first.reference, input)).toMatchObject({
      status: 'recorded',
      admission: {
        outcome: 'admitted',
        receipt: { id: input.id, state: 'queued', sessionId: first.reference.session.id },
      },
    });
    expect(await driver.input(first.reference, input)).toMatchObject({
      status: 'recorded',
      admission: {
        outcome: 'replayed',
        receipt: { id: input.id, state: 'queued', sessionId: first.reference.session.id },
      },
    });
    expect(await driver.input(second.reference, input)).toMatchObject({
      status: 'recorded',
      admission: {
        outcome: 'conflict',
        conflict: {
          reason: 'target-mismatch',
          originalReceipt: { sessionId: first.reference.session.id },
        },
      },
    });

    secondStep.release.resolve();
    await bureau.tasks.wait(second.reference.run.id);
    expect(await driver.result(second.reference, 'alice')).toMatchObject({
      status: 'completed',
      result: { content: 'second' },
    });
    expect(
      await bureau.contexts.inputsDeliveredBy(second.reference.run.id, second.reference.session.id),
    ).toEqual([]);

    firstStep.release.resolve();
    await bureau.tasks.wait(first.reference.run.id);
    const restored = JSON.parse(JSON.stringify(first.reference)) as typeof first.reference;
    expect(await driver.result(restored, 'alice')).toMatchObject({
      status: 'completed',
      result: { content: input.payload },
    });
    expect(await driver.inputReceipt(restored, 'alice', input.id)).toMatchObject({
      status: 'recorded',
      receipt: { id: input.id, state: 'promoted', sessionId: restored.session.id },
    });
    expect(await driver.inputReceipt(second.reference, 'alice', input.id)).toEqual({
      status: 'not-found',
    });
    expect(
      await bureau.contexts.inputsDeliveredBy(first.reference.run.id, first.reference.session.id),
    ).toEqual([input.id]);
    expect(await driver.result(first.reference, 'bob')).toEqual({ status: 'not-found' });
    expect(
      await driver.result(
        { ...restored, run: { ...restored.run, scope: 'other-bureau' } },
        'alice',
      ),
    ).toEqual({ status: 'not-found' });
  } finally {
    firstStep.release.resolve();
    secondStep.release.resolve();
    await bureau.dispose();
    await database.dispose();
  }
});

it('reports the durable operations unavailable in a process-local composition', async () => {
  const bureau = await createBureau({ durable: false });
  try {
    expect(
      await bureau.execution.start({
        agentName: 'scribe',
        input: 'start',
        principal: 'alice',
        commandId: 'start',
      }),
    ).toEqual({ status: 'unsupported' });
    expect(bureau.execution.capabilities.input).toBe('unsupported');
  } finally {
    await bureau.dispose();
  }
});

it('reports every feature key as supported exactly when the Weft driver can start a run', () => {
  const driver = (readResult: Parameters<typeof createWeftExecutionDriver>[0]['readResult']) =>
    createWeftExecutionDriver({
      scope: 'scope',
      tasks: {} as never,
      submitInput: async () => {
        throw new Error('The capability report never submits input.');
      },
      inputSupported: false,
      readInputReceipt: async () => undefined,
      readResult,
    });
  const features = (value: 'supported' | 'unsupported') => ({
    memory: value,
    guardrails: value,
    toolApproval: value,
    expiringWait: value,
    recurringSchedule: value,
    childAgents: value,
    tasks: value,
    existingContext: value,
  });
  const operations = {
    input: 'unsupported',
    review: 'unsupported',
    goal: 'unsupported',
    goalAttempt: 'unsupported',
    schedule: 'unsupported',
  } as const;

  expect(driver(async () => ({ status: 'not-found' }) as never).capabilities).toEqual({
    ...operations,
    start: 'supported',
    wait: 'supported',
    cancel: 'supported',
    result: 'supported',
    ...features('supported'),
  });
  expect(driver(undefined).capabilities).toEqual({
    ...operations,
    start: 'unsupported',
    wait: 'unsupported',
    cancel: 'unsupported',
    result: 'unsupported',
    ...features('unsupported'),
  });
});

it('identifies the native wait and reports the outcome of canceling its owned run', async () => {
  const database = createSqliteStorageFixture();
  const bureau = await createBureau<AgentDefinitions>({
    id: 'execution-driver-wait-test',
    agents: {
      scribe: agent(async () => ({
        content: '',
        toolCalls: [
          { name: 'requestHumanInput', arguments: { signalName: 'reply', prompt: 'Continue?' } },
        ],
      })),
    },
    storage: database.storage,
    durable: true,
  });
  try {
    const driver = bureau.execution;
    const run = await driver.start({
      agentName: 'scribe',
      input: 'wait for an answer',
      principal: 'alice',
      commandId: 'start-wait',
    });
    if (run.status !== 'admitted') throw new Error('Could not start the waiting run');
    await waitForCondition(async () => {
      const observation = await driver.wait(run.reference, 'alice');
      return observation.status === 'waiting';
    }, 'the execution did not declare its human wait');
    expect(await driver.wait(run.reference, 'alice')).toMatchObject({
      status: 'waiting',
      waits: [{ kind: 'human-wait', signalName: 'reply', reviewId: expect.any(String) }],
    });
    expect(await driver.cancel(run.reference, 'bob')).toEqual({ status: 'not-found' });
    expect(await driver.result(run.reference, 'alice')).toEqual({ status: 'not-terminal' });
    expect(await driver.cancel(run.reference, 'alice')).toMatchObject({ status: 'recorded' });
    await bureau.tasks.wait(run.reference.run.id);
    expect(await driver.result(run.reference, 'alice')).toMatchObject({
      status: 'ended',
      workflowStatus: 'cancelled',
    });
  } finally {
    await bureau.dispose();
    await database.dispose();
  }
});
