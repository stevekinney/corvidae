import { expect, it } from 'bun:test';

import { WorkflowNotFoundError } from '@temporalio/client';

import { sessionMemoKey, sessionWorkflowName, contextSessionWorkflowName } from './contract';
import { createTemporalContexts, type WorkflowExecutionInfo } from './contexts';

const scope = 'scope';
const contextId = `bureau-${'a'.repeat(64)}`;
const continuingId = `${contextId}-run-${'b'.repeat(64)}`;

function identity(sessionId: string, commandId: string, incarnation?: string) {
  return {
    version: 1,
    scope,
    principal: 'owner',
    sessionId,
    commandId,
    digest: 'c'.repeat(64),
    agentName: 'agent',
    ...(incarnation === undefined ? {} : { incarnation }),
  };
}

function info(
  type: string,
  workflowId: string,
  status: string,
  startedAt: number,
  memo: Record<string, unknown>,
): WorkflowExecutionInfo {
  return {
    type,
    workflowId,
    runId: `${workflowId}-run`,
    status: { name: status } as WorkflowExecutionInfo['status'],
    startTime: new Date(startedAt),
    ...(status === 'RUNNING' ? {} : { closeTime: new Date(startedAt + 1) }),
    memo,
  };
}

function conversation(text: string) {
  return { messages: {}, ids: [], text } as never;
}

it('reads a continuing Run that visibility still lists as running by its own description', async () => {
  const root = info(sessionWorkflowName, contextId, 'COMPLETED', 1, {
    [sessionMemoKey]: identity(contextId, 'first'),
  });
  const memo = { [sessionMemoKey]: identity(contextId, 'second', root.runId) };
  // Visibility indexed the continuing Run when it started and has not caught up with its close.
  const stale = info(contextSessionWorkflowName, continuingId, 'RUNNING', 10, memo);
  const closed = info(contextSessionWorkflowName, continuingId, 'COMPLETED', 10, memo);
  const described = new Map([
    [contextId, root],
    [continuingId, closed],
  ]);
  const results = new Map([
    [contextId, { conversation: conversation('root') }],
    [continuingId, { conversation: conversation('continued') }],
  ]);
  const client = {
    workflow: {
      getHandle: (workflowId: string) => ({
        describe: async () => {
          const found = described.get(workflowId);
          if (found === undefined)
            throw new WorkflowNotFoundError('missing', workflowId, undefined);
          return found;
        },
        result: async () => results.get(workflowId),
        query: async () => {
          throw new Error(`a running Run was queried: ${workflowId}`);
        },
      }),
      list: ({ query }: { query: string }) =>
        (async function* () {
          if (query.includes(`${contextId}-run-`)) yield stale;
        })(),
    },
  } as never;
  const contexts = createTemporalContexts({ scope, client, taskQueue: 'queue' });
  const context = await contexts.resolve(contextId);
  expect(context?.runs.map(({ info: run }) => run.status.name)).toEqual(['COMPLETED', 'COMPLETED']);
  expect(context === undefined ? undefined : await contexts.conversationOf(context)).toEqual(
    conversation('continued'),
  );
});
