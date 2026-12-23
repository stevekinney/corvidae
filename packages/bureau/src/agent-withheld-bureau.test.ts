/**
 * COR-3235: an agent on a model withheld from a person is not found by what Bureau starts for them,
 * a turn, a child run or a model's search for agents, and is found by the same for anyone else.
 */
import { createAgent, withBackendDescriptors } from '@lostgradient/operative';
import { rejectionOf } from '@lostgradient/testing/promise-outcome';
import { waitUntil } from '@lostgradient/testing/wait-until';
import { afterEach, describe, expect, test } from 'bun:test';

import { startFileBureau, type Script } from './testing/agent-file-bureau.test-support.ts';
import { agentFileText, KNOWN_MODEL } from './testing/agent-file-fixtures.test-support.ts';
import { createVendorCatalog } from './testing/vendor-catalog.test-support.ts';

const rows = createVendorCatalog().descriptors;
const openai = rows.find((row) => row.provider === 'openai')!;
const PLAN = `openai/${openai.model}`;
const hides = (row: { readonly provider: string }) => row.provider === 'openai';

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

const generate = async () => ({ content: 'done', toolCalls: [] });

/** A Bureau with a code agent and a file agent on the model `bob` is refused. */
async function open(scripts: Readonly<Record<string, Script>> = {}) {
  const harness = await startFileBureau({
    scripts,
    agents: {
      waiting: createAgent({ name: 'waiting', generate: () => new Promise<never>(() => {}) }),
      coded: createAgent({
        name: 'coded',
        generate: withBackendDescriptors(generate, [openai]),
      }),
    },
    overrides: {
      id: 'withheld-lookups',
      hiddenModelsOfOwner: async (owner) => (owner === 'bob' ? hides : undefined),
    },
  });
  cleanups.push(() => harness.dispose());
  await harness.put('filed.md', agentFileText({ name: 'Filed', model: PLAN }));
  await harness.put(
    'finder.md',
    agentFileText({ name: 'Finder', model: KNOWN_MODEL, tools: '[bureau:discover-agents]' }),
  );
  await harness.bureau.agents.refresh();
  return harness;
}

describe('an agent on a model a person is refused', () => {
  test('is unknown to a turn that runs for them', async () => {
    const { bureau } = await open();

    for (const agent of ['filed', 'coded']) {
      const refused = await rejectionOf(bureau.tasks.start(agent, 'Go.', { principal: 'bob' }));
      expect(refused).toMatchObject({ message: `Unknown agent "${agent}"` });
      const run = await bureau.tasks.start(agent, 'Go.', { principal: 'alice' });
      const result = await run.result();
      expect(result.finishReason).not.toBe('error');
    }
  });

  test('is unknown to a child their run dispatches', async () => {
    const { bureau } = await open();
    const outcomes: string[] = [];

    for (const principal of ['bob', 'alice']) {
      const parent = await bureau.tasks.start('waiting', 'Go.', { principal });
      const dispatched = await bureau.children.dispatch({
        parentRunId: parent.id,
        agentName: 'filed',
        input: 'work',
        principal,
      });
      outcomes.push(dispatched.outcome === 'rejected' ? dispatched.code : dispatched.outcome);
      parent.abort();
    }

    expect(outcomes).toEqual(['unknown-agent', 'started']);
  });

  test('is not listed to a model that looks for agents on their behalf', async () => {
    let calls = 0;
    const { bureau } = await open({
      [KNOWN_MODEL.slice(KNOWN_MODEL.indexOf('/') + 1)]: () =>
        calls++ % 2 === 0
          ? { content: '', toolCalls: [{ name: 'bureau__discover-agents', arguments: {} }] }
          : 'done',
    });
    const found: Record<string, string> = {};

    for (const principal of ['bob', 'alice']) {
      const run = await bureau.tasks.start('finder', 'Look.', { principal });
      await run.result();
      await waitUntil(async () => {
        const session = await bureau.contexts.get(run.contextId);
        found[principal] = JSON.stringify(session?.conversationHistory);
        return found[principal].includes('waiting');
      });
    }

    for (const agent of ['filed', 'coded']) {
      expect(found['alice']).toContain(agent);
      expect(found['bob']).not.toContain(agent);
    }
  });
});
