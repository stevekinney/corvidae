/**
 * COR-3729 — the ID of a deleted chat stays taken, whoever starts and however the start and the
 * delete meet. `deleted-chat-stores.test.ts` runs these on SQLite and
 * `deleted-chat-stores.integration.test.ts` on PostgreSQL.
 */
import { createAgent } from '@lostgradient/operative';
import type { Storage } from '@lostgradient/storage';
import { rejectionOf } from '@lostgradient/testing/promise-outcome';
import { waitUntil } from '@lostgradient/testing/wait-until';
import { ScheduleStaleRevisionError, serve } from '@lostgradient/weft';
import { bunServerHost } from '@lostgradient/weft/bun';
import { afterEach, describe, expect, it, spyOn } from 'bun:test';

import { ContextDeletedError } from '../bureau-errors.ts';
import { contextTombstoneKey, writeContextTombstone } from '../context-tombstone.ts';
import { message, PUBLIC_URL, send } from '../http/a2a-mount.test-support.ts';
import {
  createStorageGate,
  openBureau,
  OWNER,
  rpc,
} from '../http/management/management-fixtures.test-support.ts';
import { cleanUp, cleanups, HOUR } from './expired-reviews.test-support.ts';

const CHAT = 'chat';

/** The storage key of the chat's body: Operative's prefix, then each character in hex. */
const CHAT_BODY_KEY = `agent-session-v2:body:${Array.from(CHAT, (character) =>
  character.charCodeAt(0).toString(16).padStart(4, '0'),
).join('')}`;

/** What a caller who may not know of the chat is told. */
const NOT_FOUND = { code: 'NOT_FOUND', message: `Session "${CHAT}" not found` };

/** Whether a storage call writes the chat's body as one step of a compare-and-swap. */
const writesTheChat = (verb: string, args: readonly unknown[]) =>
  verb === 'conditionalBatch' && JSON.stringify(args).includes(CHAT_BODY_KEY);

/** Whether a storage call reads the record that a schedule is held for its chat. */
const readsTheHold = (verb: string, args: readonly unknown[]) =>
  verb === 'get' && String(args[0]).startsWith('schedule-chat-hold:v1:');

async function openHost(storage: Storage) {
  let calls = 0;
  let hold: Promise<void> | undefined;
  const asked = Promise.withResolvers<void>();
  const served = await openBureau({
    storage,
    agents: {
      asker: createAgent({
        name: 'asker',
        description: 'Asks',
        generate: async () => {
          calls += 1;
          if (hold !== undefined) {
            asked.resolve();
            await hold;
          }
          return { content: 'done', toolCalls: [] };
        },
      }),
    },
    a2aAgents: ['asker'],
    handlerOptions: { publicUrl: PUBLIC_URL },
    bureauOptions: { maintenance: 'manual' },
  });
  cleanups.push(() => served.dispose());
  const { bureau } = served;
  const start = (principal: string) =>
    bureau.tasks.start('asker', 'hello', { contextId: CHAT, principal });
  return {
    ...served,
    start,
    calls: () => calls,
    /** Has the next answer of the model wait until `release`. */
    holdTheModel() {
      const released = Promise.withResolvers<void>();
      hold = released.promise;
      return { asked: asked.promise, release: () => released.resolve() };
    },
    /** Alice's chat, with one turn that has ended and that the chat says has ended. */
    async chat() {
      const run = await start(OWNER.alice);
      await run.result();
      await waitUntil(async () => {
        const activity = await bureau.internals.taskRegistry.activityOf([CHAT]);
        const session = await bureau.contexts.get(CHAT);
        return activity.get(CHAT) === 'idle' && session?.metadata['lastRunStatus'] !== 'running';
      });
    },
    schedule: () =>
      bureau.schedules.create({
        agentName: 'asker',
        input: 'go',
        spec: '1h',
        sessionId: CHAT,
        principal: OWNER.alice,
      }),
    async statusOf(id: string) {
      const schedule = await bureau.schedules.get(id);
      return schedule?.status;
    },
    /** The revision of schedule `id` once it is held. */
    async heldRevisionOf(id: string) {
      let revision = 0;
      await waitUntil(async () => {
        const schedule = await bureau.schedules.get(id);
        revision = schedule?.revision ?? 0;
        return schedule?.status === 'paused';
      });
      return revision;
    },
    /** Deletes the chat as another process does, which tells this one nothing. */
    async deleteElsewhere() {
      await writeContextTombstone(bureau.internals.kv!, {
        version: 1,
        contextId: CHAT,
        owner: OWNER.alice,
        deletedAt: 1,
      });
      await bureau.internals.sessionStore!.delete(CHAT);
    },
  };
}

type Host = Awaited<ReturnType<typeof openHost>>;

async function expectGone(host: Host, callsBefore: number) {
  expect(await host.bureau.contexts.get(CHAT)).toBeUndefined();
  expect(await host.bureau.internals.kv!.get(contextTombstoneKey(CHAT))).not.toBeNull();
  expect(host.calls()).toBe(callsBefore);
}

async function keysOf(storage: Storage): Promise<string[]> {
  const keys: string[] = [];
  for await (const [key] of storage.scan('')) keys.push(key);
  return keys;
}

/**
 * Holds the next pause between its read of the schedule and its write, before the engine queues it:
 * a write held in the engine's queue would hold every other change of the schedule too.
 */
function holdNextPause(host: Host) {
  const engine = host.bureau.durableEngine()!;
  const write = engine.pauseSchedule.bind(engine);
  const reached = Promise.withResolvers<void>();
  const open = Promise.withResolvers<void>();
  const spy = spyOn(engine, 'pauseSchedule').mockImplementationOnce(async (...arguments_) => {
    spy.mockRestore();
    reached.resolve();
    await open.promise;
    return write(...arguments_);
  });
  return { reached: reached.promise, release: () => open.resolve() };
}

/** One of Weft's own operations on the host's engine, over REST or JSON-RPC, from its own server. */
async function weft(host: Host, method: string, path: string, body?: unknown): Promise<void> {
  await using server = serve({
    host: bunServerHost,
    engine: host.bureau.durableEngine()!,
    port: 0,
    unauthenticatedAccess: 'allow',
    trustedHosts: ['localhost'],
  });
  const response = await fetch(new URL(path, server.url), {
    method,
    headers: { 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  expect(response.status).toBeLessThan(300);
  if (response.status !== 204) expect(await response.text()).not.toContain('"error"');
}

const weftRpc = (host: Host, method: string, params: unknown) =>
  weft(host, 'POST', '/jsonrpc', { jsonrpc: '2.0', id: 1, method, params });

/** One of Bureau's operations as the schedule's owner calls it, which is what the page does. */
async function bureauRpc(host: Host, method: string, params: unknown): Promise<unknown> {
  const { error } = await rpc(host.handler, method, params, 'alice-key');
  return error;
}

/**
 * Every way to pause, resume or update a schedule, and what a held one is once its chat can take it
 * again. A pause is a person's and stays, whichever way it came in. A resume is refused while the
 * hold lasts, or is Weft's own, which knows of no chat. Bureau's update carries the hold along;
 * Weft's doesn't know it, so the schedule stays paused until a person resumes it. Neither a pause,
 * a resume nor an update of a schedule has an MCP tool.
 */
const WAYS: ReadonlyArray<{
  readonly way: string;
  readonly change: (host: Host, id: string) => Promise<unknown>;
  readonly after: 'active' | 'paused';
}> = [
  {
    way: 'bureau.schedules.pause()',
    change: (host, id) => host.bureau.schedules.pause(id),
    after: 'paused',
  },
  {
    way: 'bureau.schedules.pause over JSON-RPC, the page’s',
    change: async (host, id) =>
      expect(
        await bureauRpc(host, 'bureau.schedules.pause', { scheduleId: id, expectedRevision: 2 }),
      ).toBeUndefined(),
    after: 'paused',
  },
  {
    way: 'the engine’s pause, the command line’s',
    change: (host, id) => host.bureau.durableEngine()!.pauseSchedule(id),
    after: 'paused',
  },
  {
    way: 'Weft’s POST …/pause',
    change: (host, id) => weft(host, 'POST', `/v1/schedules/${encodeURIComponent(id)}/pause`),
    after: 'paused',
  },
  {
    way: 'weft.schedules.pause over JSON-RPC',
    change: (host, id) => weftRpc(host, 'weft.schedules.pause', { scheduleId: id }),
    after: 'paused',
  },
  {
    way: 'bureau.schedules.resume()',
    change: async (host, id) =>
      expect(await rejectionOf(host.bureau.schedules.resume(id))).toMatchObject({
        reason: 'chat-archived',
      }),
    after: 'active',
  },
  {
    way: 'bureau.schedules.resume over JSON-RPC, the page’s',
    change: async (host, id) =>
      expect(await bureauRpc(host, 'bureau.schedules.resume', { scheduleId: id })).toMatchObject({
        data: { reason: 'chat-archived' },
      }),
    after: 'active',
  },
  {
    way: 'the engine’s resume, the command line’s',
    change: (host, id) => host.bureau.durableEngine()!.resumeSchedule(id),
    after: 'active',
  },
  {
    way: 'Weft’s POST …/resume',
    change: (host, id) => weft(host, 'POST', `/v1/schedules/${encodeURIComponent(id)}/resume`),
    after: 'active',
  },
  {
    way: 'weft.schedules.resume over JSON-RPC',
    change: (host, id) => weftRpc(host, 'weft.schedules.resume', { scheduleId: id }),
    after: 'active',
  },
  {
    way: 'bureau.schedules.update()',
    change: (host, id) => host.bureau.schedules.update(id, { spec: '2h' }),
    after: 'active',
  },
  {
    way: 'bureau.schedules.update over JSON-RPC, the page’s',
    change: async (host, id) =>
      expect(
        await bureauRpc(host, 'bureau.schedules.update', { scheduleId: id, spec: '2h' }),
      ).toBeUndefined(),
    after: 'active',
  },
  {
    way: 'the engine’s update',
    change: (host, id) => host.bureau.durableEngine()!.updateSchedule(id, { every: '2h' }),
    after: 'paused',
  },
  {
    way: 'Weft’s PATCH',
    change: (host, id) =>
      weft(host, 'PATCH', `/v1/schedules/${encodeURIComponent(id)}`, { every: '2h' }),
    after: 'paused',
  },
  {
    way: 'weft.schedules.update over JSON-RPC',
    change: (host, id) => weftRpc(host, 'weft.schedules.update', { scheduleId: id, every: '2h' }),
    after: 'paused',
  },
];

/** Declares the tests on a store. `openStore` opens a new, empty one that `cleanUp` closes. */
export function describeDeletedChatsOn(name: string, openStore: () => Storage): void {
  describe(`the ID of a deleted chat, on ${name}`, () => {
    afterEach(cleanUp);

    it('is refused to a person: its owner is told it was deleted, anyone else that it isn’t there', async () => {
      const storage = openStore();
      const host = await openHost(storage);
      await host.chat();
      await host.bureau.contexts.delete(CHAT);
      const calls = host.calls();
      const keys = await keysOf(storage);

      expect(await rejectionOf(host.start(OWNER.alice))).toBeInstanceOf(ContextDeletedError);
      const other = await rejectionOf(host.start(OWNER.bob));

      expect(other).toMatchObject(NOT_FOUND);
      expect(other).not.toBeInstanceOf(ContextDeletedError);
      expect(await keysOf(storage)).toEqual(keys);
      await expectGone(host, calls);
    });

    it('is refused to an A2A caller in the same two ways', async () => {
      const host = await openHost(openStore());
      await host.chat();
      await host.bureau.contexts.delete(CHAT);
      const calls = host.calls();
      const sendAs = (key: string) =>
        send(host, 'asker', { message: message('mine', { contextId: CHAT }) }, { key });

      const owner = await sendAs('alice-key');
      const other = await sendAs('bob-key');

      expect(owner.body.error).toMatchObject({ code: -32004 });
      expect(owner.body.error.message).toContain('context-deleted');
      expect(other.body.error).toMatchObject({ code: -32001 });
      expect(JSON.stringify(other.body)).not.toContain('deleted');
      expect(other.body.error.message).toBe(`Context '${CHAT}' was not found.`);
      await expectGone(host, calls);
    });

    it('is refused to a start that finds the chat and saves after the delete', async () => {
      const gate = createStorageGate(writesTheChat);
      const host = await openHost(gate.wrap(openStore()));
      await host.chat();
      const calls = host.calls();
      gate.arm();

      const starting = rejectionOf(host.start(OWNER.alice));
      await gate.reached;
      await host.deleteElsewhere();
      gate.release();

      expect(await starting).toBeInstanceOf(ContextDeletedError);
      await expectGone(host, calls);
    });

    it('is refused to a start that finds nothing and saves after the chat came and went', async () => {
      const gate = createStorageGate(writesTheChat);
      const host = await openHost(gate.wrap(openStore()));
      gate.arm();

      const starting = rejectionOf(host.start(OWNER.bob));
      await gate.reached;
      await host.chat();
      await host.bureau.contexts.delete(CHAT);
      const calls = host.calls();
      gate.release();

      expect(await starting).toMatchObject(NOT_FOUND);
      await expectGone(host, calls);
    });

    it('stays taken when the start comes first and the delete ends its run', async () => {
      const host = await openHost(openStore());
      const model = host.holdTheModel();
      const run = await host.start(OWNER.alice);
      await model.asked;

      const deleting = host.bureau.contexts.delete(CHAT);
      model.release();
      expect(await deleting).toMatchObject({ deleted: true });
      await run.result().catch(() => undefined);

      expect(await rejectionOf(host.start(OWNER.alice))).toBeInstanceOf(ContextDeletedError);
      await expectGone(host, 1);
    });

    it('is refused to a schedule before its model is asked, and the schedule is held', async () => {
      const host = await openHost(openStore());
      await host.chat();
      const { id } = (await host.schedule())!;
      await host.deleteElsewhere();
      const calls = host.calls();

      await host.bureau.maintain(Date.now() + HOUR);

      await waitUntil(async () => {
        const schedule = await host.bureau.schedules.get(id);
        return schedule?.status === 'paused';
      });
      expect(await host.bureau.schedules.blocker(id)).toEqual({
        kind: 'chat-deleted',
        status: 'active',
      });
      await expectGone(host, calls);
    });

    it.each([
      { asked: 'under the revision it read', guarded: true, status: 'active' },
      { asked: 'without a revision', guarded: false, status: 'paused' },
    ])(
      'leaves its schedule $status when a pause $asked meets an update to a new chat',
      async ({ guarded, status }) => {
        const host = await openHost(openStore());
        await host.chat();
        const { schedules } = host.bureau;
        const { id } = (await host.schedule())!;
        await host.bureau.contexts.delete(CHAT);
        const revision = await host.heldRevisionOf(id);
        const gate = holdNextPause(host);

        // The pause has read the held schedule, the update commits, and the pause writes before the
        // update lets the schedule go.
        const pausing = schedules
          .pause(id, guarded ? { expectedRevision: revision } : undefined)
          .catch((error: unknown) => error);
        await gate.reached;
        const engine = host.bureau.durableEngine()!;
        const write = engine.updateSchedule.bind(engine);
        const update = spyOn(engine, 'updateSchedule').mockImplementationOnce(
          async (...arguments_) => {
            await write(...arguments_);
            gate.release();
            await pausing;
          },
        );
        await schedules.update(id, { spec: '1h', continueChat: true });
        update.mockRestore();

        const answer = await pausing;
        if (guarded) expect(answer).toBeInstanceOf(ScheduleStaleRevisionError);
        else expect(answer).toBe(true);
        await host.bureau.maintain();
        expect(await host.statusOf(id)).toBe(status);
        expect(await schedules.blocker(id)).toBeUndefined();
      },
    );

    it('lets a pause under the revision it read end the hold when only a skip came in between', async () => {
      const host = await openHost(openStore());
      await host.chat();
      const { schedules } = host.bureau;
      const { id } = (await host.schedule())!;
      await host.bureau.contexts.archive(CHAT);
      const revision = await host.heldRevisionOf(id);
      const gate = holdNextPause(host);

      const pausing = schedules.pause(id, { expectedRevision: revision });
      await gate.reached;
      await schedules.skipNext(id);
      expect(await schedules.get(id)).toMatchObject({ revision });
      gate.release();

      expect(await pausing).toBe(true);
      await host.bureau.contexts.unarchive(CHAT);
      await host.bureau.maintain();
      expect(await host.statusOf(id)).toBe('paused');
    });

    it('ends the hold with a pause that reads it while an update moves it on', async () => {
      const gate = createStorageGate(readsTheHold);
      const host = await openHost(gate.wrap(openStore()));
      await host.chat();
      const { schedules } = host.bureau;
      const { id } = (await host.schedule())!;
      await host.bureau.contexts.archive(CHAT);
      await host.heldRevisionOf(id);
      gate.arm();

      // The pause has read the schedule, and reads the record once the update moved both on.
      const pausing = schedules.pause(id);
      await gate.reached;
      await schedules.update(id, { spec: '2h' });
      gate.release();

      expect(await pausing).toBe(true);
      await host.bureau.contexts.unarchive(CHAT);
      await host.bureau.maintain();
      expect(await host.statusOf(id)).toBe('paused');
    });

    describe.each(WAYS)('a held schedule that $way changes', ({ change, after }) => {
      it(`is ${after} once its chat is unarchived`, async () => {
        const storage = openStore();
        const host = await openHost(storage);
        await host.chat();
        const { id } = (await host.schedule())!;
        await host.bureau.contexts.archive(CHAT);
        await host.heldRevisionOf(id);

        await change(host, id);
        await host.bureau.contexts.unarchive(CHAT);
        await host.bureau.maintain();

        expect(await host.statusOf(id)).toBe(after);
        const keys = await keysOf(storage);
        expect(keys.filter((key) => key.startsWith('schedule-chat-hold:v1:'))).toEqual([]);
        if (after === 'active') return;
        await host.bureau.schedules.resume(id);
        expect(await host.statusOf(id)).toBe('active');
      });
    });

    describe('beside a host that doesn’t know the record of a hold', () => {
      // Such a host resumes, pauses, updates and cancels with the engine's own write alone.
      const HOLD = 'schedule-chat-hold:v1:';

      async function heldHost() {
        const storage = openStore();
        const host = await openHost(storage);
        await host.chat();
        const { id } = (await host.schedule())!;
        await host.bureau.contexts.archive(CHAT);
        await host.heldRevisionOf(id);
        const engine = host.bureau.durableEngine()!;
        const holds = async () => {
          const keys = await keysOf(storage);
          return keys.filter((key) => key.startsWith(HOLD));
        };
        return { ...host, id, engine, storage, holds };
      }

      it.each([
        {
          where: 'here',
          pause: (host: Awaited<ReturnType<typeof heldHost>>) =>
            host.bureau.schedules.pause(host.id),
        },
        {
          where: 'there',
          pause: (host: Awaited<ReturnType<typeof heldHost>>) => host.engine.pauseSchedule(host.id),
        },
      ])('keeps a person’s pause made $where after a resume there', async ({ where, pause }) => {
        const host = await heldHost();
        await host.engine.resumeSchedule(host.id);
        await host.bureau.contexts.unarchive(CHAT);

        await pause(host);
        if (where === 'here') expect(await host.holds()).toEqual([]);
        const calls = host.calls();
        await host.bureau.maintain(Date.now() + 2 * HOUR);
        await host.bureau.maintain(Date.now() + 4 * HOUR);

        expect(await host.statusOf(host.id)).toBe('paused');
        expect(host.calls()).toBe(calls);
        expect(await host.holds()).toEqual([]);
      });

      it('leaves no record after a cancel there', async () => {
        const host = await heldHost();
        await host.engine.cancelSchedule(host.id);

        await host.bureau.maintain();

        expect(await host.statusOf(host.id)).toBe('cancelled');
        expect(await host.holds()).toEqual([]);
      });

      it('leaves a schedule paused that an update there moved on, until a person resumes it', async () => {
        const host = await heldHost();
        await host.engine.updateSchedule(host.id, { every: '2h' });
        expect(await host.bureau.schedules.blocker(host.id)).toEqual({
          kind: 'chat-archived',
          status: 'paused',
        });

        await host.bureau.contexts.unarchive(CHAT);
        await host.bureau.maintain();

        expect(await host.statusOf(host.id)).toBe('paused');
        expect(await host.holds()).toEqual([]);
        await host.bureau.schedules.resume(host.id);
        expect(await host.statusOf(host.id)).toBe('active');
      });

      it('holds a schedule again that was resumed there, and lets it go', async () => {
        const host = await heldHost();
        await host.engine.resumeSchedule(host.id);
        const calls = host.calls();

        await host.bureau.maintain(Date.now() + 2 * HOUR);
        await host.heldRevisionOf(host.id);

        expect(host.calls()).toBe(calls);
        expect(await host.holds()).toHaveLength(1);
        await host.bureau.contexts.unarchive(CHAT);
        await waitUntil(async () => (await host.statusOf(host.id)) === 'active');
        expect(await host.holds()).toEqual([]);
      });

      it.each(['1', '{"revision":1}', 'not a record'])(
        'releases nothing on the record %p, which names no pause the schedule is in',
        async (value) => {
          const host = await heldHost();
          const [key] = await host.holds();
          await host.storage.put(key!, new TextEncoder().encode(value));

          await host.bureau.contexts.unarchive(CHAT);
          await host.bureau.maintain();

          expect(await host.statusOf(host.id)).toBe('paused');
          expect(await host.holds()).toEqual([]);
        },
      );
    });

    it('is refused to a schedule’s fire that was already running when the chat was deleted', async () => {
      const host = await openHost(openStore());
      await host.chat();
      const { id } = (await host.schedule())!;
      const model = host.holdTheModel();
      const fired = await host.bureau.schedules.runNow(id);
      const workflowId = fired !== undefined && 'workflowId' in fired ? fired.workflowId : '';
      await model.asked;

      await host.deleteElsewhere();
      model.release();

      await waitUntil(async () => {
        const workflow = await host.bureau.durableEngine()!.get(workflowId);
        return (
          workflow !== undefined &&
          workflow !== null &&
          workflow.status !== 'pending' &&
          workflow.status !== 'running'
        );
      });
      await expectGone(host, 2);
    });

    it('is refused while a body still stands beside the record of its deletion', async () => {
      const host = await openHost(openStore());
      await host.chat();
      const calls = host.calls();
      await writeContextTombstone(host.bureau.internals.kv!, {
        version: 1,
        contextId: CHAT,
        owner: OWNER.alice,
        deletedAt: 1,
      });

      expect(await rejectionOf(host.start(OWNER.alice))).toBeInstanceOf(ContextDeletedError);
      expect(await rejectionOf(host.start(OWNER.bob))).toMatchObject(NOT_FOUND);
      expect(host.calls()).toBe(calls);
    });

    it('is not found to anyone when the record of its deletion can’t be read', async () => {
      const host = await openHost(openStore());
      await host.bureau.internals.kv!.set(contextTombstoneKey(CHAT), 'not a record');

      const refused = await rejectionOf(host.start(OWNER.alice));

      expect(refused).toMatchObject(NOT_FOUND);
      expect(refused).not.toBeInstanceOf(ContextDeletedError);
      await expectGone(host, 0);
    });

    it('leaves an ID that was never used free', async () => {
      const host = await openHost(openStore());

      const run = await host.start(OWNER.bob);
      await run.result();

      expect(await host.bureau.ownerOf({ kind: 'session', id: CHAT })).toBe(OWNER.bob);
      expect(host.calls()).toBe(1);
    });
  });
}
