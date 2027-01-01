/**
 * COR-3671: the shipped `corvidae-worker`, started after a run stopped waiting for it. The run said
 * that nothing was sent, so the Worker must find nothing to do, whenever it comes. What counts is
 * how often the provider was asked.
 */
import { modelWorkflowId } from '@lostgradient/bureau';
import { outcomeOf, rethrow } from '@lostgradient/testing/module-scope-scenario';
import { describe, expect, test } from 'bun:test';

import { openComputers } from './worker-computer.test-support.ts';
import { barrier } from './worker-enrollment.test-support.ts';
import { modelWorld, taskIn, tasksOf } from './worker-model-step.test-support.ts';
import { ask, createTurns, TURNS, waitingFor } from './worker-waiting.test-support.ts';

const ANSWER = 'The answer of the Worker.';
const EXPIRED = "Its Worker didn't connect within 10 minutes. Nothing was sent.";
const LATE = 'Is anybody there?';

/** A host and a Worker's computer, on which the Worker is not running. */
async function open() {
  const turns = createTurns();
  const computers = await openComputers();
  const world = await modelWorld({ timers: turns.timers });
  const dispose = async () => {
    await computers[Symbol.asyncDispose]();
    await world.close();
  };
  try {
    const computer = await computers.computer(world, 'first', 'sk-planted-key-of-the-worker');
    computer.chosen();
    return { ...computers, turns, world, computer, [Symbol.asyncDispose]: dispose };
  } catch (error) {
    await dispose();
    throw error;
  }
}

type Opened = Awaited<ReturnType<typeof open>>;

/** What the provider was asked about the run that stopped waiting. */
const askedOf = ({ asked }: Opened) =>
  asked.filter(({ body }) => JSON.stringify(body).includes(LATE));

/** Every step that failed is offered to be tried again, as an operator does, and none of them is. */
async function retriedInBulk({ world }: Opened, run: string): Promise<void> {
  const before = await tasksOf(world, run);
  expect(before.filter(({ state }) => state !== 'terminal')).toEqual([]);
  const method = 'weft.workflows.bulk.retryfailed';
  const looked = await ask(world, method, { type: 'model', dryRun: true });
  expect(looked.matched).toBe(0);
  const retried = await ask(world, method, {
    type: 'model',
    confirmationToken: looked.confirmationToken,
  });
  expect(JSON.stringify([looked, retried])).not.toContain(run);
  expect(await tasksOf(world, run)).toEqual(before);
}

// The scenarios start processes, so they run at module scope, where no per-test timeout applies.
const neverStarted = await outcomeOf(async () => {
  await using opened = await open();
  const { world, computer, turns, asked } = opened;
  const run = await world.ask(LATE);
  await waitingFor(world, run, 'worker-offline');
  await turns.pass(TURNS);
  expect(await world.ending(run)).toEqual({ status: 'completed', error: EXPIRED });
  expect(await world.host().engine.get(modelWorkflowId(run, 0))).toBeNull();

  await computer.run();
  await retriedInBulk(opened, run);
  // The Worker is there and takes work, and the run that stopped is none of it.
  expect(await world.ending(await world.ask('What is two and two?'))).toEqual({
    status: 'completed',
    content: ANSWER,
  });
  expect(asked).toHaveLength(1);
  expect(askedOf(opened)).toEqual([]);
  expect(await tasksOf(world, run)).toEqual([]);
});

const leftBeforeTaking = await outcomeOf(async () => {
  await using opened = await open();
  const { world, computer, turns, asked, gate } = opened;
  const answer = barrier();
  gate.wait = answer.pause;
  const worker = await computer.run();
  // The Worker takes one step at a time, so the second is queued for it, and never taken.
  await world.ask('What is two and two?');
  await answer.entered;
  const run = await world.ask(LATE);
  await taskIn(world, run, 'queued');
  await waitingFor(world, run, 'worker-busy');
  await worker.kill();
  await turns.pass(TURNS);
  expect(await world.ending(run)).toEqual({ status: 'completed', error: EXPIRED });
  expect(await world.host().engine.get(modelWorkflowId(run, 0))).toMatchObject({
    status: 'completed',
    result: { status: 'failed', code: 'worker-wait-expired' },
  });

  gate.wait = undefined;
  answer.release();
  await computer.run();
  await retriedInBulk(opened, run);
  expect(await world.ending(await world.ask('And three and one?'))).toEqual({
    status: 'completed',
    content: ANSWER,
  });
  // The one it was asked as its Worker was killed, and the later one.
  expect(asked).toHaveLength(2);
  expect(askedOf(opened)).toEqual([]);
  expect(await tasksOf(world, run)).toMatchObject([{ state: 'terminal' }]);
});

describe('the shipped Worker, started after a run stopped waiting for it', () => {
  test('is given nothing of a step that had no workflow', () => {
    rethrow(neverStarted);
  });
  test('is given nothing of a step it left in its queue', () => {
    rethrow(leftBeforeTaking);
  });
});
