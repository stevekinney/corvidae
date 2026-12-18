import { expect, it } from 'bun:test';

import type { GenerateFunction } from '@lostgradient/operative';
import { MockActivityEnvironment } from '@temporalio/testing';
import { createTool, createToolbox } from 'armorer';
import { z } from 'zod';

import { createAssetService } from '../assets/asset-service';
import { createMemoryAssetStorage } from '../assets/storage';
import type { AssetService } from '../assets/types';
import { createTemporalSessionActivities } from './activities';

/**
 * The tools a step's generation is offered, by name, with or without a Worker asset service, and
 * what the step's call to `bureau:assets-publish` answered.
 */
async function offeredTools(assets: AssetService | undefined) {
  let offered: string[] = [];
  const generate: GenerateFunction = async ({ toolbox }) => {
    offered = toolbox.tools().map((tool) => tool.id);
    return {
      content: '',
      toolCalls: [
        {
          name: 'bureau__assets-publish',
          arguments: { text: 'Published from a step.', mediaType: 'text/plain' },
        },
      ],
    };
  };
  const activities = createTemporalSessionActivities({
    resolveAgent: () => ({
      generate,
      toolbox: createToolbox([
        createTool({
          name: 'lookup',
          description: 'Reads a record.',
          input: z.object({}),
          execute: async () => 'record',
        }),
      ]),
    }),
    ...(assets === undefined ? {} : { assets }),
  });
  const outcome = await new MockActivityEnvironment().run(activities.bureauApprovalAgentStep, {
    scope: 'scope',
    principal: 'owner',
    agentName: 'agent',
    revision: 'r1',
    executionId: 'run@1',
    step: 1,
    seed: 'Hello.',
    pending: [],
  });
  const [published] = outcome.result.steps.flatMap((step) => step.results);
  return { offered, published: published?.result };
}

it('offers Bureau’s asset tools to every step, which answer not-found without an asset service, as on Weft', async () => {
  const assetTools = ['bureau:assets-publish@1.0.0', 'bureau:assets-read@1.0.0'];
  expect(await offeredTools(undefined)).toEqual({
    offered: ['default:lookup', ...assetTools],
    published: { status: 'not-found' },
  });
  const assets = await createAssetService({ storage: createMemoryAssetStorage() });
  try {
    const served = await offeredTools(assets);
    expect(served.offered).toEqual(['default:lookup', ...assetTools]);
    expect(served.published).toEqual({ status: 'ok', assetId: expect.any(String) });
  } finally {
    await assets.shutdown();
  }
});
