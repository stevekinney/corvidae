import { expect, it } from 'bun:test';

import type { GenerateFunction } from '@lostgradient/operative';
import { MockActivityEnvironment } from '@temporalio/testing';
import { createTool, createToolbox } from 'armorer';
import { z } from 'zod';

import { createAssetService } from '../assets/asset-service';
import { createMemoryAssetStorage } from '../assets/storage';
import type { AssetService } from '../assets/types';
import { createTemporalSessionActivities } from './activities';

/** The tools a step's generation is offered, by name, with or without a Worker asset service. */
async function offeredTools(assets: AssetService | undefined) {
  let offered: string[] = [];
  const generate: GenerateFunction = async ({ toolbox }) => {
    offered = toolbox.tools().map((tool) => tool.id);
    return { content: 'Done.', toolCalls: [] };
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
  await new MockActivityEnvironment().run(activities.bureauApprovalAgentStep, {
    scope: 'scope',
    principal: 'owner',
    agentName: 'agent',
    revision: 'r1',
    executionId: 'run@1',
    step: 1,
    seed: 'Hello.',
    pending: [],
  });
  return offered;
}

it('offers Bureau’s asset tools to a step only on a Worker given an asset service', async () => {
  expect(await offeredTools(undefined)).toEqual(['default:lookup']);
  const assets = await createAssetService({ storage: createMemoryAssetStorage() });
  try {
    expect(await offeredTools(assets)).toEqual([
      'default:lookup',
      'bureau:assets-publish@1.0.0',
      'bureau:assets-read@1.0.0',
    ]);
  } finally {
    await assets.shutdown();
  }
});
