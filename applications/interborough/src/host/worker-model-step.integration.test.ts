/**
 * COR-3669: an agent's model step on the shipped `corvidae-worker`, as a process on a computer of its
 * own, through a real host that stops and starts. A second Worker with the same name, Activity and
 * model runs beside it. What counts is how often the provider was asked.
 */
import { modelWorkflowId } from '@lostgradient/bureau';
import { outcomeOf, rethrow } from '@lostgradient/testing/module-scope-scenario';
import { quietFor, waitUntil } from '@lostgradient/testing/wait-until';
import { describe, expect, spyOn, test } from 'bun:test';

import { openComputers } from './worker-computer.test-support.ts';
import { barrier, SECRET_MARKER, SharedStorage } from './worker-enrollment.test-support.ts';
import { PAST_A_LEASE, withTicks } from './worker-hosts.test-support.ts';
import { modelWorld, taskIn, tasksOf, type ModelWorld } from './worker-model-step.test-support.ts';

const ANSWER = 'The answer of the Worker.';
const LOST =
  'The provider may have answered this, but the answer was lost. Trying again may be charged again.';
const HOST_KEY = 'sk-planted-key-of-the-host';
const FIRST_KEY = 'sk-planted-key-of-the-first-worker';
const SECOND_KEY = 'sk-planted-key-of-the-second-worker';

/** A host whose own OpenAI key is set, and two connected Workers. Steps go to the first. */
async function open<Opened extends ModelWorld = ModelWorld>(
  worldOf: (options: Parameters<typeof modelWorld>[0]) => Promise<Opened> = modelWorld as never,
) {
  const computers = await openComputers();
  const world = await worldOf({ environment: { OPENAI_API_KEY: HOST_KEY } });
  const dispose = async () => {
    await computers[Symbol.asyncDispose]();
    await world.close();
  };
  try {
    const first = await computers.computer(world, 'first', FIRST_KEY);
    const second = await computers.computer(world, 'second', SECOND_KEY);
    first.chosen();
    const stepOf = (run: string) => world.host().engine.get(modelWorkflowId(run, 0));
    /** Holds the provider's next answer until it is released. */
    const held = () => {
      const answer = barrier();
      computers.gate.wait = answer.pause;
      return answer;
    };
    return { ...computers, world, first, second, stepOf, held, [Symbol.asyncDispose]: dispose };
  } catch (error) {
    await dispose();
    throw error;
  }
}

// The scenarios start processes, so they run at module scope, where no per-test timeout applies.
const answered = await outcomeOf(async () => {
  await using opened = await open();
  const { world, first, second, asked, printed, stepOf } = opened;
  await second.run();

  // With its Worker stopped a step waits, and nothing is stored for it (AC4).
  const run = await world.ask('What is two and two?');
  await waitUntil(async () => {
    const task = await world.host().bureau.tasks.get(run);
    return task?.status === 'working';
  });
  expect(await stepOf(run)).toBeNull();
  expect(await tasksOf(world, run)).toEqual([]);
  expect(asked).toEqual([]);
  await first.run();
  expect(await world.ending(run)).toEqual({ status: 'completed', content: ANSWER });
  expect(asked).toHaveLength(1);

  // The next message of the chat goes with the instructions and the earlier messages (AC1).
  const { contextId } = (await world.host().bureau.tasks.get(run))!;
  await waitUntil(async () => {
    const chat = await world.host().bureau.contexts.get(contextId);
    return JSON.stringify(chat).includes(ANSWER);
  });
  const next = await world.ask('And three and one?', { contextId });
  expect(await world.ending(next)).toEqual({ status: 'completed', content: ANSWER });
  expect(asked).toHaveLength(2);
  const sent = JSON.stringify(asked[1]!.body);
  const order = ['Answer in one word.', 'What is two and two?', ANSWER, 'And three and one?'].map(
    (words) => sent.indexOf(words),
  );
  expect(order.every((place) => place >= 0)).toBe(true);
  // Instructions have a field of their own, whose place in the request says nothing.
  expect(order.slice(1)).toEqual(order.slice(1).toSorted((one, other) => one - other));
  // Every call was the first Worker's, with that Worker's own key.
  expect(new Set(asked.map(({ authorization }) => authorization))).toEqual(
    new Set([`Bearer ${FIRST_KEY}`]),
  );

  // No secret is in anything the host stored, said or logged, or that a Worker printed (AC15). The
  // storage holds the tasks with their headers, the workflows with their history and results, the
  // events and the runs.
  const keys = [...(await first.pairingKeys()), ...(await second.pairingKeys())];
  expect(keys).toHaveLength(2);
  const stored: string[] = [];
  for await (const [key, value] of world.storage().scan(''))
    stored.push(key, Buffer.from(value).toString('latin1'));
  const everything = [
    ...stored,
    ...world.logged,
    ...printed,
    JSON.stringify(await world.audit()),
    JSON.stringify(await world.host().bureau.tasks.get(next)),
    JSON.stringify(await stepOf(next)),
    JSON.stringify(await tasksOf(world, next)),
  ].join('\n');
  // The search is of the right things.
  expect(everything).toContain(first.installationId);
  expect(everything).toContain(ANSWER);
  // Compared so that a failure names no secret.
  const planted = [HOST_KEY, FIRST_KEY, SECOND_KEY, SECRET_MARKER, ...keys];
  expect(planted.map((secret) => everything.includes(secret))).toEqual(planted.map(() => false));
});

/** The host stops while the provider works, and starts again before or after it has answered. */
const stoppedDuring = (answersFirst: boolean) =>
  outcomeOf(async () => {
    await using opened = await open();
    const { world, first, asked, stepOf, held } = opened;
    await first.run();
    const answer = held();
    const run = await world.ask();
    await answer.entered;
    if (answersFirst) {
      // The Worker has its answer, and nobody to give it to.
      await world.restart(undefined, async () => {
        answer.release();
        await quietFor(500);
      });
    } else {
      await world.restart();
      await first.becomes('connected');
      answer.release();
    }
    expect(await world.ending(run)).toEqual({ status: 'completed', content: ANSWER });
    expect(await stepOf(run)).toMatchObject({ status: 'completed' });
    expect(asked).toHaveLength(1);
  });
const stoppedBefore = await stoppedDuring(false);
const stoppedAfter = await stoppedDuring(true);

const bothRestarted = await outcomeOf(async () => {
  await using opened = await open();
  const { world, first, asked, held } = opened;
  const running = await first.run();
  const answer = held();
  const run = await world.ask();
  await answer.entered;
  await world.restart(undefined, async () => {
    await running.kill();
    answer.release();
  });
  await first.run();
  expect(await world.ending(run)).toEqual({ status: 'completed', error: LOST });
  expect(world.codes.at(-1)).toBe('ambiguous');
  expect(asked).toHaveLength(1);
});

/** Refuses to store the provider's answer, as a store does for a value over its limit. */
class RefusesTheAnswer extends SharedStorage {
  refused = 0;

  override async conditionalBatch(
    ...parameters: Parameters<SharedStorage['conditionalBatch']>
  ): Promise<boolean> {
    const words = (value: Uint8Array) => new TextDecoder().decode(value);
    if (parameters[1].some((each) => each.type === 'put' && words(each.value).includes(ANSWER))) {
      this.refused += 1;
      throw new Error('The planted value is too large.');
    }
    return super.conditionalBatch(...parameters);
  }
}

const refusedByTheStore = await outcomeOf(async () => {
  const storage = new RefusesTheAnswer();
  await using opened = await open((options) =>
    withTicks(() => modelWorld({ ...options, storage })),
  );
  const { world, first, asked, stepOf } = opened;
  const worker = await first.run();
  const run = await world.ask();
  await waitUntil(() => storage.refused > 0);
  // The task is offered again each time its lease has run out.
  const now = Date.now;
  const later = spyOn(Date, 'now').mockImplementation(() => now() + storage.refused * PAST_A_LEASE);
  try {
    // The Worker gives the answer it kept, and asks for no other.
    await waitUntil(
      () => {
        world.tick(60_000);
        return storage.refused >= 3;
      },
      { message: 'the answer to be refused after several leases' },
    );
    expect(await stepOf(run)).toMatchObject({ status: 'running' });
    expect(asked).toHaveLength(1);
    // Once restarted it has none, and knows only that the call may have been sent.
    await worker.kill();
    await first.run();
    await waitUntil(
      async () => {
        world.tick(60_000);
        const task = await world.host().bureau.tasks.get(run);
        return task?.status === 'completed' || task?.status === 'failed';
      },
      { message: 'the step to end' },
    );
  } finally {
    later.mockRestore();
  }
  expect(await world.ending(run)).toEqual({ status: 'completed', error: LOST });
  expect(world.codes.at(-1)).toBe('ambiguous');
  expect(asked).toHaveLength(1);
});

/** The most that Weft takes in one message, in which an answer has company. */
const MESSAGE = 4 * 1024 * 1024;

/** A step whose answer has `length` letters, and an ordinary one that waits behind it. */
const besideAnswerOf = async (length: number) => {
  await using opened = await open();
  const { world, first, asked, gate, held } = opened;
  await first.run();
  const text = 'a'.repeat(length);
  gate.says = { question: 'Tell me everything.', text };
  const answer = held();
  const long = await world.ask('Tell me everything.');
  await answer.entered;
  // The Worker takes one step at a time, so this one is queued until the other has ended.
  const ordinary = await world.ask('What is two and two?');
  await taskIn(world, ordinary, 'queued');
  gate.wait = undefined;
  answer.release();
  for (const run of [long, ordinary])
    await waitUntil(
      async () => {
        const task = await world.host().bureau.tasks.get(run);
        return task?.status === 'completed' || task?.status === 'failed';
      },
      { message: `the ${run === long ? 'long' : 'ordinary'} step to end` },
    );
  expect(await world.ending(ordinary)).toEqual({ status: 'completed', content: ANSWER });
  expect(asked).toHaveLength(2);
  // Compared here, so that a failure does not print the letters.
  const ending = JSON.stringify(await world.ending(long));
  return ending.replace(text, 'all of it');
};
const underTheLimit = await outcomeOf(async () => {
  const ending = JSON.parse(await besideAnswerOf(MESSAGE - 5 * 1024)) as unknown;
  expect(ending).toEqual({ status: 'completed', content: 'all of it' });
});
const overTheLimit = await outcomeOf(async () => {
  const ending = JSON.parse(await besideAnswerOf(MESSAGE)) as unknown;
  expect(ending).toEqual({ status: 'completed', error: LOST });
});

describe('a model step on the shipped Worker', () => {
  test('waits for its Worker, is answered by it alone after one request, and shows no secret', () => {
    rethrow(answered);
  });
  test('the host stops during the call and is back before the provider answers', () => {
    rethrow(stoppedBefore);
  });
  test('the host stops during the call and is back after the provider answered', () => {
    rethrow(stoppedAfter);
  });
  test('the host and the Worker both restart during the call, which is not made again', () => {
    rethrow(bothRestarted);
  });
  test('the store refuses the answer for its size, and the call is not made again', () => {
    rethrow(refusedByTheStore);
  });
  test('an answer that just fits in one message arrives, and so does the one behind it', () => {
    rethrow(underTheLimit);
  });
  test('an answer too large for one message ends its step once, and the one behind it arrives', () => {
    rethrow(overTheLimit);
  });
});
