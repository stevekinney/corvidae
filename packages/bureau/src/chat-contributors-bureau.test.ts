/**
 * COR-3235: who `bureau.contributorsOfContext` says shaped the chat a run sends, through a real
 * Bureau: everyone who has written in it, never fewer, and unknown whenever that cannot be said.
 */
import {
  type BackendDescriptor,
  createAgent,
  withBackendDescriptors,
} from '@lostgradient/operative';
import { rejectionOf } from '@lostgradient/testing/promise-outcome';
import { waitUntil } from '@lostgradient/testing/wait-until';
import { createTool } from 'armorer';
import { afterEach, describe, expect, it } from 'bun:test';
import { z } from 'zod';

import type { RunContributors } from './run-contributors.ts';
import {
  agentDefinition,
  ALICE,
  BOB,
  type EditorWorld,
  openEditorWorld,
} from './testing/definition-editor-bureau.test-support.ts';
import {
  deleteUnrecorded,
  dropDeletionRecord,
} from './testing/unrecorded-deletion.test-support.ts';
import { createVendorCatalog } from './testing/vendor-catalog.test-support.ts';

const CAROL = 'api-key:carol';
const CHATS = 'bureau-run-contributors:v1:context:';
const UNKNOWN = { known: false } satisfies RunContributors;
const known = (...people: string[]): RunContributors => ({
  known: true,
  people: people.toSorted(),
});

const worlds: EditorWorld[] = [];
async function start(...options: Parameters<typeof openEditorWorld>) {
  const world = await openEditorWorld(...options);
  worlds.push(world);
  return world;
}
afterEach(async () => {
  for (const world of worlds.splice(0)) await world.dispose();
});

/** One turn of `writer` for `principal`, in `contextId` or in a new chat. */
async function turn(world: EditorWorld, principal: string, contextId?: string) {
  const task = await world.bureau.tasks.start('writer', 'go', {
    principal,
    ...(contextId === undefined ? {} : { contextId }),
  });
  await task.result();
  await waitUntil(async () => {
    const session = await world.bureau.contexts.get(task.contextId);
    return session?.metadata['lastRunStatus'] !== 'running';
  });
  return {
    run: task.id,
    chat: task.contextId,
    answer: () => world.bureau.contributorsOfContext(task.id),
  };
}

/** Changes `writer` as `by`, so the next run of it was shaped by them too. */
async function changeWriter(world: EditorWorld, by: string) {
  const { hash } = (await world.bureau.agents.overrides.get('writer'))!;
  await world.bureau.agents.overrides.save(
    'writer',
    { instructions: `by ${by}` },
    { expectedHash: hash, savedBy: by },
  );
}

const failing = {
  agents: {
    writer: createAgent({
      name: 'writer',
      generate: async (context) => {
        if (context.conversation.getMessages().at(-1)?.content === 'fail') {
          throw new Error('the model failed');
        }
        return { content: 'done', toolCalls: [] };
      },
    }),
  },
};

/** A `writer` held at its first step, which calls a tool and then answers. */
function waiting() {
  const release = Promise.withResolvers<void>();
  const reached = Promise.withResolvers<void>();
  let steps = 0;
  const writer = createAgent({
    name: 'writer',
    tools: {
      noop: createTool({
        name: 'noop',
        description: 'Does nothing',
        input: z.object({}),
        execute: async () => 'ok',
      }),
    },
    generate: async () => {
      if (++steps > 1) return { content: 'written', toolCalls: [] };
      reached.resolve();
      await release.promise;
      return { content: '', toolCalls: [{ name: 'noop', arguments: {} }] };
    },
  });
  return { overrides: { agents: { writer } }, reached: reached.promise, release: release.resolve };
}

describe('who shaped a chat', () => {
  it('is everyone who has written in it, seen from any of its runs', async () => {
    const world = await start();
    const first = await turn(world, ALICE);
    expect(await first.answer()).toEqual(known(ALICE));
    await changeWriter(world, BOB);
    const second = await turn(world, ALICE, first.chat);

    expect(await second.answer()).toEqual(known(ALICE, BOB));
    expect(await first.answer()).toEqual(known(ALICE, BOB));
    expect(await world.bureau.contributorsOf(first.run)).toEqual(known(ALICE));
  });

  it('keeps someone whose run failed, and someone whose run was removed', async () => {
    const world = await start({ overrides: failing });
    const first = await turn(world, ALICE);
    await changeWriter(world, BOB);
    const failed = await world.bureau.tasks.start('writer', 'fail', {
      principal: ALICE,
      contextId: first.chat,
    });
    await failed.result().catch(() => undefined);
    // As removing the run does to its record.
    await world.storage.delete(`bureau-run-contributors:v1:${failed.id}`);

    expect(await world.bureau.contributorsOf(failed.id)).toEqual(UNKNOWN);
    expect(await first.answer()).toEqual(known(ALICE, BOB));
  });

  it('is not known for a chat with words and no record, however often it is written in', async () => {
    const world = await start();
    const first = await turn(world, ALICE);
    // As a chat made before these records, or imported.
    await world.storage.delete(`${CHATS}${encodeURIComponent(first.chat)}`);
    const second = await turn(world, ALICE, first.chat);

    expect(await second.answer()).toEqual(UNKNOWN);
  });

  it('goes with the chat, and a chat made again under its id starts over', async () => {
    const world = await start();
    await changeWriter(world, BOB);
    const first = await turn(world, ALICE, 'again');
    expect(await first.answer()).toEqual(known(ALICE, BOB));
    await changeWriter(world, ALICE);
    await world.bureau.contexts.delete(first.chat);
    expect(await world.storage.get(`${CHATS}again`)).toBeNull();
    // The id is used again only in a store without a record of the deletion.
    await dropDeletionRecord(world.bureau, first.chat);

    const second = await turn(world, ALICE, 'again');

    expect(await second.answer()).toEqual(known(ALICE));
  });

  it('is not known for a run Bureau cannot place', async () => {
    const world = await start();
    expect(await world.bureau.contributorsOfContext('no-such-run')).toEqual(UNKNOWN);
  });

  it('refuses a start whose chat was replaced while its people were being recorded', async () => {
    const world = await start();
    const first = await turn(world, ALICE, 'replaced');
    const storage = world.storage;
    const write = storage.conditionalBatch.bind(storage);
    let replaced = false;
    storage.conditionalBatch = async (...parameters: Parameters<typeof write>) => {
      if (!replaced && parameters[1].some(({ key }) => key === `${CHATS}replaced`)) {
        replaced = true;
        await deleteUnrecorded(world.bureau, first.chat);
        await turn(world, ALICE, 'replaced');
      }
      return write(...parameters);
    };
    await changeWriter(world, BOB);

    const refused = await rejectionOf(turn(world, ALICE, 'replaced'));

    expect(replaced).toBe(true);
    expect(refused).toMatchObject({ message: 'The session was replaced while the run started.' });
  });

  it('is copied to a branch of it, whose own writers join only the branch', async () => {
    const world = await start();
    const first = await turn(world, ALICE);
    await changeWriter(world, BOB);
    await turn(world, ALICE, first.chat);
    const branch = await world.bureau.contexts.fork(first.chat, {
      owner: ALICE,
      commandId: 'branch',
      throughMessageId: null,
    });
    await changeWriter(world, CAROL);
    const next = await turn(world, ALICE, branch.contextId);

    expect(await next.answer()).toEqual(known(ALICE, BOB, CAROL));
    expect(await first.answer()).toEqual(known(ALICE, BOB));
  });

  it('gains whoever asks for an answer again', async () => {
    const world = await start();
    const first = await turn(world, ALICE);
    const session = await world.bureau.contexts.get(first.chat);
    await world.bureau.contexts.regenerate(first.chat, {
      owner: ALICE,
      commandId: 'again',
      messageId: session!.conversationHistory.ids.at(-1)!,
    });

    expect(await first.answer()).toEqual(known(ALICE));
  });

  it('gains whoever changed the agent that was asked for the new answer', async () => {
    const world = await start();
    const first = await turn(world, ALICE);
    const session = await world.bureau.contexts.get(first.chat);
    await changeWriter(world, BOB);
    await world.bureau.contexts.regenerate(first.chat, {
      owner: ALICE,
      commandId: 'again',
      messageId: session!.conversationHistory.ids.at(-1)!,
    });

    expect(await first.answer()).toEqual(known(ALICE, BOB));
  });

  it('is not known to a run of an earlier chat under the same id', async () => {
    const world = await start();
    const first = await turn(world, ALICE, 'remade');
    await deleteUnrecorded(world.bureau, 'remade');
    await turn(world, ALICE, 'remade');

    expect(await first.answer()).toEqual(UNKNOWN);
  });

  it('takes whom an input adds to the run that takes it', async () => {
    const held = waiting();
    const world = await start({ overrides: held.overrides });
    const task = await world.bureau.tasks.start('writer', 'go', { principal: ALICE });
    await held.reached;
    // The run as though somebody else had started it, so that they are new to the chat.
    await world.storage.put(
      `bureau-run-contributors:v1:${task.id}`,
      new TextEncoder().encode(
        `{"version":1,"state":"complete","people":["${BOB}"],"generation":0}`,
      ),
    );
    const sent = await world.bureau.contexts.input(task.contextId, {
      principal: ALICE,
      deliveryMode: 'steer',
      payload: 'also this',
    });
    expect(sent.outcome).toBe('admitted');
    held.release();
    await task.result();

    expect(await world.bureau.contributorsOfContext(task.id)).toEqual(known(ALICE, BOB));
  });

  it('is not known once a signal that names no sender reaches one of its runs', async () => {
    const held = waiting();
    const world = await start({ overrides: held.overrides });
    const task = await world.bureau.tasks.start('writer', 'go', { principal: ALICE });
    await held.reached;
    await world.bureau.contexts.signal(task.contextId, 'anything', null);
    held.release();
    await task.result();

    expect(await world.bureau.contributorsOfContext(task.id)).toEqual(UNKNOWN);
  });

  it('does not gain the editors of a subagent whose answer it reads', async () => {
    let dispatched = false;
    const descriptors = createVendorCatalog().descriptors;
    const world = await start({
      overrides: {
        agentApprovalSecret: 'contributors-secret',
        models: {
          catalog: descriptors,
          generate: (descriptor: BackendDescriptor) =>
            withBackendDescriptors(
              async (context) => {
                const messages = JSON.stringify(context.conversation.getMessages());
                if (!dispatched && messages.includes('DISPATCHER')) {
                  dispatched = true;
                  return {
                    content: '',
                    toolCalls: [
                      {
                        name: 'bureau__child-runs-dispatch',
                        arguments: { agent: 'summarizer', input: 'x' },
                      },
                    ],
                  };
                }
                return { content: 'done', toolCalls: [] };
              },
              [descriptor],
            ),
        },
      },
    });
    const { agents, tasks } = world.bureau;
    await agents.create('summarizer', agentDefinition('Summarize.\n'), { savedBy: CAROL });
    await agents.create(
      'researcher',
      {
        ...agentDefinition('DISPATCHER.\n'),
        tools: ['bureau:child-runs-dispatch'],
        children: ['summarizer'],
        approvals: { 'bureau:child-runs-dispatch': 'never' },
      },
      { savedBy: BOB },
    );
    const task = await tasks.start('researcher', 'go', { principal: ALICE });
    await task.result();

    expect(dispatched).toBe(true);
    expect(await world.bureau.contributorsOfContext(task.id)).toEqual(known(ALICE, BOB));
  });
});
