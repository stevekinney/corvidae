import { expect, it } from 'bun:test';

import { historyThroughMessage } from '@lostgradient/operative';
import { WorkflowNotFoundError } from '@temporalio/client';
import { Conversation, type ConversationHistory } from 'conversationalist';

import { sessionMemoKey, sessionWorkflowName, contextSessionWorkflowName } from './contract';
import { createTemporalContexts, type WorkflowExecutionInfo } from './contexts';
import { createFakeTemporal } from './fake-temporal.test-support';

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

/** `history` with a user row and the echo of it appended. */
function turn(history: ConversationHistory, said: string): ConversationHistory {
  const conversation = new Conversation(history);
  conversation.appendMessages({ role: 'user', content: said });
  conversation.appendMessages({ role: 'assistant', content: `echo:${said}` });
  return conversation.current;
}

function asked(history: ConversationHistory, said: string): ConversationHistory {
  const conversation = new Conversation(history);
  conversation.appendMessages({ role: 'user', content: said });
  return conversation.current;
}

function rows(history: ConversationHistory): unknown[] {
  return history.ids.map((id) => history.messages[id]?.content);
}

it('reads a continuing Run that visibility still lists as running by its own description', async () => {
  const rooted = turn(new Conversation().current, 'root');
  const continued = turn(rooted, 'continued');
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
    [contextId, { conversation: rooted }],
    [continuingId, { conversation: continued }],
  ]);
  const seeds = new Map([[continuingId, { input: { conversation: asked(rooted, 'continued') } }]]);
  const client = {
    workflow: {
      options: {
        namespace: 'default',
        loadedDataConverter: {
          payloadCodecs: [],
          payloadConverter: { fromPayload: (payload: { value: unknown }) => payload.value },
        },
      },
      workflowService: {
        getWorkflowExecutionHistory: async ({
          execution,
        }: {
          execution: { workflowId: string };
        }) => ({
          history: {
            events: [
              {
                workflowExecutionStartedEventAttributes: {
                  input: { payloads: [{ value: seeds.get(execution.workflowId) }] },
                },
              },
            ],
          },
        }),
      },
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
    continued,
  );
});

/** A context whose root said `hello`, then Runs `a` and `b` that both started after it, `a` closing first. */
async function concurrentRuns() {
  const temporal = createFakeTemporal();
  const rooted = turn(new Conversation().current, 'hello');
  const started = await temporal.workflow.start(sessionWorkflowName, {
    workflowId: contextId,
    args: [{ input: 'hello' }],
    memo: { [sessionMemoKey]: identity(contextId, 'first') },
  });
  temporal.complete(contextId, { conversation: rooted }, new Date(1));
  // Both Runs start from the context as it stood after the root, and `a` closes first.
  const runs = [
    { id: `${contextId}-run-${'1'.repeat(64)}`, said: 'a', closedAt: 3 },
    { id: `${contextId}-run-${'2'.repeat(64)}`, said: 'b', closedAt: 5 },
  ];
  for (const { id, said } of runs) {
    await temporal.workflow.start(contextSessionWorkflowName, {
      workflowId: id,
      args: [{ input: { conversation: asked(rooted, said) } }],
      memo: { [sessionMemoKey]: identity(contextId, said, started.firstExecutionRunId) },
    });
  }
  // `b` is completed first here, so only the close times order the fold.
  const committed = new Map<string, ConversationHistory>();
  for (const { id, said, closedAt } of runs.toReversed()) {
    committed.set(said, turn(rooted, said));
    temporal.complete(id, { conversation: committed.get(said) }, new Date(closedAt));
  }
  const contexts = createTemporalContexts({ scope, client: temporal.client, taskQueue: 'queue' });
  return { contexts, rooted, committed };
}

it("keeps every concurrent Run's turns, in the order the Runs closed, as Weft commits them", async () => {
  const { contexts, rooted } = await concurrentRuns();
  const context = await contexts.resolve(contextId);
  expect(context).toBeDefined();
  const conversation = await contexts.conversationOf(context!);
  expect(rows(conversation)).toEqual(['hello', 'echo:hello', 'a', 'echo:a', 'b', 'echo:b']);
  // The context keeps its own conversation, not one of its Runs'.
  expect(conversation.id).toBe(rooted.id);
});

it('lists only the contexts a caller’s own test of their summaries takes', async () => {
  const { contexts, committed } = await concurrentRuns();
  const fork = await contexts.fork(contextId, {
    owner: 'owner',
    commandId: 'fork-listed',
    throughMessageId: committed.get('a')!.ids.at(-1)!,
  });
  const idsOf = (listed: readonly { readonly id: string }[]) => listed.map(({ id }) => id);
  const all = await contexts.list();
  expect(idsOf(all).toSorted()).toEqual([contextId, fork.contextId].toSorted());
  const taken = await contexts.list({ matches: ({ id }) => id === fork.contextId });
  expect(idsOf(taken)).toEqual([fork.contextId]);
  expect(await contexts.list({ matches: () => false })).toEqual([]);
});

it("forks through a concurrent Run's last reply with the context's merged conversation, as Weft cuts it", async () => {
  const { contexts, committed } = await concurrentRuns();
  const parent = await contexts.get(contextId);
  expect(parent).toBeDefined();
  for (const said of ['b', 'a']) {
    const through = committed.get(said)?.ids.at(-1);
    expect(through).toBeDefined();
    const fork = await contexts.fork(contextId, {
      owner: 'owner',
      commandId: `fork-${said}`,
      throughMessageId: through!,
    });
    const forked = await contexts.get(fork.contextId);
    // Weft cuts the session's history at the message, every Run's turns before it included.
    expect(forked?.conversationHistory).toEqual(historyThroughMessage(parent!, through!));
  }
  const throughB = await contexts.get(
    `bureau-${contexts.digest(['fork', scope, 'owner', 'fork-b'])}`,
  );
  expect(rows(throughB!.conversationHistory)).toEqual([
    'hello',
    'echo:hello',
    'a',
    'echo:a',
    'b',
    'echo:b',
  ]);
});
