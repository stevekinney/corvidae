/**
 * COR-3235: a Temporal Worker keeps no record of who shaped a run, so a step of a shared workspace
 * recalls only what a person wrote themselves.
 */
import {
  createGovernedMemory,
  createMemoryAuthority,
  createMemoryGovernanceLedger,
  createMemoryGovernancePolicy,
  createMemoryVectorStore,
} from '@lostgradient/memory';
import {
  createInMemoryMemoryRecordStorage,
  createTestEmbedders,
} from '@lostgradient/memory/testing';
import { MemoryStorage } from '@lostgradient/storage';
import { MockActivityEnvironment } from '@temporalio/testing';
import { createToolbox } from 'armorer';
import { describe, expect, it } from 'bun:test';

import { createTemporalSessionActivities } from './activities';
import type { StepRequest } from './contract';

/** What a step is sent when its request states `workspace`, or none. */
async function recalledBy(workspace: boolean): Promise<string> {
  const memory = createGovernedMemory({
    storage: createInMemoryMemoryRecordStorage(),
    ledger: createMemoryGovernanceLedger(new MemoryStorage()),
    ...createTestEmbedders((texts) => texts.map(() => [1, 1]), 2),
    vectors: createMemoryVectorStore(new MemoryStorage()),
    policy: createMemoryGovernancePolicy({ revision: 'governance:shared-workspace' }),
  });
  const owner = createMemoryAuthority({
    principal: { kind: 'user', id: 'alice' },
    tenantId: 'scope',
    ownerId: 'alice',
    purpose: 'test',
    capabilities: ['memory:write'],
    policyRevision: 'bureau:1',
    projection: 'bureau',
  });
  await memory.write(owner, 'The spare key is under the mat.', {
    collection: 'writer',
    source: 'operator',
  });
  await memory.write(owner, 'The spare key is in the shed.', {
    collection: 'writer',
    source: 'conversation',
    runId: 'another-run',
  });
  let sent = '';
  const activities = createTemporalSessionActivities({
    memory,
    resolveAgent: () => ({
      toolbox: createToolbox([]),
      generate: async ({ conversation }) => {
        sent = JSON.stringify(conversation.getMessages());
        return { content: 'Noted.', toolCalls: [] };
      },
    }),
  });
  const request: StepRequest = {
    scope: 'scope',
    principal: 'alice',
    agentName: 'writer',
    revision: 'revision',
    executionId: 'bureau-shared@00000000-0000-4000-8000-000000000000',
    step: 1,
    seed: 'Where is the spare key?',
    pending: [],
    ...(workspace
      ? {
          requestContext: {
            authority: {
              principalId: 'alice',
              tenantId: 'scope',
              ownerId: 'alice',
              capabilities: ['tools:execute'],
              authorizationRevision: 'bureau:1',
              workspace: {
                version: 1,
                workspaceId: 'team',
                actorId: 'alice',
                authorizingOwner: 'alice',
                membershipRevision: '1',
              },
            },
          },
        }
      : {}),
  };
  await new MockActivityEnvironment().run(activities.bureauContextAgentStep, request);
  return sent;
}

describe('what a Temporal step recalls', () => {
  it('is only what a person wrote when the request is a shared workspace’s', async () => {
    const shared = await recalledBy(true);

    expect(shared).toContain('under the mat');
    expect(shared).not.toContain('in the shed');
    expect(await recalledBy(false)).toContain('in the shed');
  });
});
