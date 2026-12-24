/** COR-3235: a goal is not moved to an agent that is not found for whoever changes it. */
import { createAgent, withBackendDescriptors } from '@lostgradient/operative';
import { MemoryStorage } from '@lostgradient/storage';
import { expect, it } from 'bun:test';

import { createBureau } from './create-bureau';
import {
  createCheckValidator,
  createLatch,
  goalRequest,
  pollUntil,
  workerAgent,
} from './testing/goal-fixtures.test-support';
import { createVendorCatalog } from './testing/vendor-catalog.test-support';

const openai = createVendorCatalog().descriptors.find((row) => row.provider === 'openai')!;

it('keeps a goal in flight from an agent the person changing it is refused', async () => {
  const latch = createLatch();
  const generate = async () => {
    await latch.promise;
    return { content: 'nope', toolCalls: [] };
  };
  const bureau = await createBureau({
    storage: new MemoryStorage(),
    durable: true,
    validators: [createCheckValidator()],
    agents: {
      worker: workerAgent(generate),
      planned: createAgent({
        name: 'planned',
        generate: withBackendDescriptors(generate, [openai]),
      }),
    },
    hiddenModelsOfOwner: async (owner) =>
      owner === 'bob' ? (row) => row.provider === 'openai' : undefined,
  });
  try {
    const request = goalRequest({ principal: 'bob' });
    await bureau.goals.create(request);
    const answers: string[] = [];
    // The second name is of no agent, which the type of a name does not allow.
    for (const agentName of ['planned', 'absent' as 'planned'] as const) {
      await pollUntil(async () => {
        const goal = await bureau.goals.get('g1');
        return goal?.active?.kind === 'attempt';
      });
      for (;;) {
        const { revision } = (await bureau.goals.get('g1'))!;
        const outcome = await bureau.goals.update('g1', {
          agentName,
          principal: 'bob',
          expectedRevision: revision,
        });
        if (outcome.outcome === 'stale-revision') continue;
        answers.push(outcome.outcome === 'rejected' ? outcome.reason : outcome.outcome);
        break;
      }
    }

    expect(answers).toEqual(['Unknown agent "planned".', 'Unknown agent "absent".']);
  } finally {
    latch.release();
    await bureau.dispose();
  }
});
