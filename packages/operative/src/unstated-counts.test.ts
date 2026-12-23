import { MemoryStorage, textValueStore } from '@lostgradient/storage';
import { createToolbox } from 'armorer';
import { describe, expect, it } from 'bun:test';
import { Conversation, tokenUsageSchema, type TokenUsage } from 'conversationalist';

import { noToolCalls } from './conditions/predicates';
import { createActiveRun } from './create-run';
import { addTokenUsage } from './decisions/usage';
import { createCheckpointStore } from './durable/checkpoint-store';
import { createRunEngine } from './durable/create-run-engine';
import { createRunWorkflow } from './durable/run-workflow';
import { createStore } from './store/store';
import { mergeUnstated, unstatedCounts } from './unstated-counts';

const stated: TokenUsage = { prompt: 1, completion: 2, total: 3 };
const partial: TokenUsage = { prompt: 0, completion: 2, total: 2, unstated: ['prompt', 'total'] };

describe('unstated token counts', () => {
  it.each([
    { given: [1, 2, 3], expected: {} },
    { given: [0, 0, 0], expected: {} },
    { given: [undefined, 2, 3], expected: { unstated: ['prompt'] } },
    { given: [1, null, 3], expected: { unstated: ['completion'] } },
    { given: [1, 2, undefined], expected: {} },
    { given: [undefined, 2, undefined], expected: { unstated: ['prompt', 'total'] } },
  ])('names what $given leaves out', ({ given: [prompt, completion, total], expected }) => {
    expect(unstatedCounts(prompt, completion, total)).toEqual(expected as object);
  });

  it('adds no member when neither side of a sum has one', () => {
    expect(mergeUnstated(undefined, undefined)).toEqual({});
    expect(addTokenUsage(stated, stated)).not.toHaveProperty('unstated');
  });

  it('keeps the names through a sum, each once', () => {
    expect(addTokenUsage(stated, partial)?.unstated).toEqual(['prompt', 'total']);
    expect(addTokenUsage(partial, partial)?.unstated).toEqual(['prompt', 'total']);
  });

  it('survives the usage schema a stored message is read through', () => {
    expect(tokenUsageSchema.parse(partial)).toEqual(partial);
    expect(tokenUsageSchema.parse(stated)).not.toHaveProperty('unstated');
  });

  it('survives a saved step, a saved cursor and the durable run’s result', async () => {
    const storage = new MemoryStorage();
    const checkpointStore = createCheckpointStore(textValueStore(storage));
    const { engine } = await createRunEngine({
      storage,
      runWorkflow: createRunWorkflow(checkpointStore),
      checkpointStore,
      recover: false,
    });
    const run = createActiveRun(
      {
        generate: async () => ({ content: 'done', toolCalls: [], usage: partial }),
        toolbox: createToolbox([]),
        conversation: new Conversation(),
        stopWhen: noToolCalls(),
      },
      { engine, checkpointStore, runId: 'durable', sessionId: 'session' },
    );
    const result = await run.result;
    const checkpoint = await checkpointStore.loadCheckpoint('durable');
    expect(result.usage.unstated).toEqual(['prompt', 'total']);
    expect(checkpoint.steps[0]?.usage).toEqual(partial);
    expect(checkpoint.cursor?.totalUsage).toMatchObject({ unstated: ['prompt', 'total'] });
    engine[Symbol.dispose]();
  });

  it('keeps the names in a run’s total and in the store’s', async () => {
    const store = createStore();
    let step = 0;
    const run = createActiveRun({
      generate: async () => {
        step += 1;
        return step === 1
          ? { content: 'more', toolCalls: [{ name: 'absent', arguments: {} }], usage: partial }
          : { content: 'done', toolCalls: [], usage: stated };
      },
      toolbox: createToolbox([]),
      conversation: new Conversation(),
      stopWhen: noToolCalls(),
    });
    store.register(run, 'run');
    const result = await run.result;
    expect(result.usage.unstated).toEqual(['prompt', 'total']);
    expect(store.getState().runs.get('run')?.usage.unstated).toEqual(['prompt', 'total']);
  });
});
