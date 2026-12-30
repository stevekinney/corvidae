/**
 * COR-3669: a run's `model` workflows hold its conversation, and go with the run: when its chat is
 * deleted, and when retention removes its task. The runs here never end their `model` workflows
 * themselves, so each case also covers one that is still waiting for a Worker.
 */
import { createAgent } from '@lostgradient/operative';
import { MemoryStorage } from '@lostgradient/storage';
import { waitUntil } from '@lostgradient/testing/wait-until';
import { activity, workflow } from '@lostgradient/weft';
import { afterEach, describe, expect, it } from 'bun:test';

import type { Bureau } from './bureau-types/facade';
import type { BureauOptions } from './bureau-types/options';
import type { AgentDefinitions } from './agent-catalog';
import { createBureau } from './create-bureau';
import { MODEL_WORKFLOW_TYPE, modelWorkflowId, modelWorkflowTag } from './model-workflow';

const PLANTED = 'planted-words-of-the-chat';

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) await cleanup();
});

const call = activity({ name: 'call', execute: async (words: string) => words });
const modelWorkflow: NonNullable<BureauOptions<AgentDefinitions>['modelWorkflow']> = {
  definition: workflow({ name: MODEL_WORKFLOW_TYPE })
    .activities({ call })
    .execute(async function* (context, input: string) {
      return yield* context.run(call, input);
    }),
  interceptor: {},
};

async function open() {
  const storage = new MemoryStorage();
  const bureau = await createBureau<AgentDefinitions>({
    agents: {
      default: createAgent({ generate: async () => ({ content: 'done', toolCalls: [] }) }),
    },
    storage,
    durable: true,
    durableOwnership: { ownership: 'none' },
    retention: { tasks: { olderThan: 0 } },
    modelWorkflow,
  });
  cleanups.push(() => bureau.dispose());
  return { storage, bureau };
}

/** Every stored key and value that holds `words`. */
async function holding(storage: MemoryStorage, words: string): Promise<string[]> {
  const found: string[] = [];
  for await (const [key, value] of storage.scan('')) {
    if (key.includes(words) || new TextDecoder().decode(value).includes(words)) found.push(key);
  }
  return found;
}

const countOf = async (storage: MemoryStorage, words: string): Promise<number> => {
  const found = await holding(storage, words);
  return found.length;
};

/** A finished run, and two `model` workflows of it: one answered and one whose task is waiting. */
async function ranWithModelSteps(bureau: Bureau<AgentDefinitions>, storage: MemoryStorage) {
  const engine = bureau.durableEngine()!;
  const task = await bureau.tasks.start('default', 'Say done');
  await bureau.tasks.wait(task.id);
  // The second run's ID begins with the first one's, as a step's ID of the first would.
  const other = `${task.id}:1`;
  const send = (run: string, step: number, words: string) =>
    engine.start(MODEL_WORKFLOW_TYPE, words, {
      id: modelWorkflowId(run, step),
      tags: [modelWorkflowTag(run)],
    });
  const answered = await send(task.id, 0, `${PLANTED} zero`);
  await send(task.id, 1, `${PLANTED} one`);
  await send(other, 0, 'the words of another run');
  await waitUntil(async () => (await countOf(storage, 'task-ledger:')) >= 3, {
    message: 'three waiting tasks',
  });
  await engine.completeAsyncActivity(
    `async-act:v1:${modelWorkflowId(task.id, 0)}:0:1`,
    `${PLANTED} answer`,
  );
  expect(await answered.result()).toBe(`${PLANTED} answer`);
  return { task, other, engine };
}

describe('the `model` workflows of a run', () => {
  it('go with its chat, and another run whose ID begins with this one’s keeps its own', async () => {
    const { bureau, storage } = await open();
    const { task, other, engine } = await ranWithModelSteps(bureau, storage);
    await bureau.contexts.delete(task.contextId);

    await waitUntil(async () => (await countOf(storage, PLANTED)) === 0, {
      message: 'the planted words to be gone',
    });
    for (const step of [0, 1]) {
      const id = modelWorkflowId(task.id, step);
      expect(await engine.get(id)).toBeNull();
      const operation = `async-act:v1:${id}:0:1`;
      expect(await holding(storage, operation)).toEqual([]);
      expect(await holding(storage, encodeURIComponent(operation))).toEqual([]);
    }
    expect(await engine.get(modelWorkflowId(other, 0))).toMatchObject({ status: 'running' });
  });

  it('go when retention removes its task, which leaves the run’s own workflow', async () => {
    const { bureau, storage } = await open();
    const { task, other, engine } = await ranWithModelSteps(bureau, storage);
    await waitUntil(async () => {
      // A task keeps its run while its creation receipt is held, a day by default.
      await bureau.maintain(Date.now() + 172_800_000);
      return (await bureau.tasks.get(task.id)) === undefined;
    });

    expect(await holding(storage, PLANTED)).toEqual([]);
    expect(await engine.get(modelWorkflowId(task.id, 0))).toBeNull();
    expect(await engine.get(modelWorkflowId(task.id, 1))).toBeNull();
    expect(await engine.get(task.id)).toMatchObject({ status: 'completed' });
    expect(await engine.get(modelWorkflowId(other, 0))).toMatchObject({ status: 'running' });
  });
});
