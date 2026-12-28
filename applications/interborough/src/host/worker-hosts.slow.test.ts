/**
 * COR-3679: a paired Worker and two real hosts on one Postgres database and one bucket. The rules
 * and every order of events are in `worker-hosts.test.ts`, over a storage in memory. Here each holds
 * once over the storage that several hosts really share: a removal at B ends the claims and the
 * answers of a Worker connected to A, its identifier is taken at both, and B knows whether it is
 * connected.
 *
 * The suite needs a live PostgreSQL (`@lostgradient/testing/postgres-server`) and skips without one.
 */
import { openPostgresTestDatabase } from '@lostgradient/testing/postgres-server';
import { createS3TestServer, type S3TestServer } from '@lostgradient/testing/s3-server';
import { waitUntil } from '@lostgradient/testing/wait-until';
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test';

import { createFreshDatabaseUrl, remoteEnvironment } from './remote-backends.test-support.ts';
import {
  barrier,
  createWorld,
  pluck,
  type Peer,
  type World,
} from './worker-enrollment.test-support.ts';
import {
  connectedWorker,
  PAST_A_LEASE,
  queueTask,
  taskState,
} from './worker-hosts.test-support.ts';
import { pairedPeer, presenceOf, queueOf, refused } from './worker-presence.test-support.ts';

const database = await openPostgresTestDatabase();

afterAll(async () => {
  await database?.[Symbol.asyncDispose]();
});

describe.skipIf(database === null)('a paired Worker, over one database and one bucket', () => {
  const cleanups: (() => unknown)[] = [];
  let server: S3TestServer;
  let a: World;
  let b: World;

  beforeAll(async () => {
    server = createS3TestServer();
    const environment = remoteEnvironment(
      await createFreshDatabaseUrl(database),
      server,
      `worker-hosts/${crypto.randomUUID()}`,
    );
    // Hosts on one storage are one workspace.
    const options = { solo: true, environment, host: { workspaceId: crypto.randomUUID() } };
    a = await createWorld(options);
    b = await createWorld(options);
  });

  afterEach(async () => {
    for (const cleanup of cleanups.splice(0).toReversed()) await cleanup();
  });

  afterAll(async () => {
    await a?.close();
    await b?.close();
    await server?.stop();
  });

  /** A Worker paired at A and connected there. */
  async function atA(execute?: () => Promise<unknown>) {
    const own = await pairedPeer(a, 'local');
    const held = await connectedWorker(a, own, execute);
    cleanups.push(() => held.worker[Symbol.dispose]());
    return { own, queue: queueOf(own.installationId), ...held };
  }

  test('are two processes on Postgres that share their pairings', async () => {
    for (const world of [a, b]) expect(world.host().database).toMatchObject({ kind: 'postgres' });
    const [first, second] = [a, b].map(
      (world) => world.host().bureau.internals.processLease.processId,
    );
    expect(first).toBeString();
    expect(second).toBeString();
    expect(first).not.toBe(second);

    const { queue, tasks } = await atA();
    const task = await queueTask(a, queue);
    await waitUntil(async () => (await taskState(b, task)) === 'terminal', {
      message: 'the Worker to answer',
    });
    expect(tasks.sent).toBe(1);
  });

  test('a claim after access was removed at B is never made, and closes the socket', async () => {
    const { own, queue, tasks, dropped } = await atA();
    await b.revoke(own.installationId, 'local');
    const task = await queueTask(a, queue);
    await dropped();
    expect(await taskState(b, task)).toBe('queued');
    expect(tasks.sent).toBe(0);
  });

  test('an answer after access was removed at B is not accepted, nor one it overtakes', async () => {
    for (const overtaken of [false, true]) {
      const answer = barrier();
      const { own, queue, dropped } = await atA(async () => {
        await answer.pause();
        return 'the answer';
      });
      const task = await queueTask(a, queue);
      await answer.entered;
      if (overtaken) {
        const write = a.seams.hold('guarded', 'pairing:');
        answer.release();
        await write.entered;
        await b.revoke(own.installationId, 'local');
        write.release();
      } else {
        await b.revoke(own.installationId, 'local');
        answer.release();
      }
      await dropped();
      expect(await taskState(b, task)).toBe('leased');
    }
  });

  test('its identifier is refused to another program at B, in any letter case', async () => {
    const { own } = await atA();
    for (const workerId of [own.installationId, own.installationId.toUpperCase()])
      await refused(b, { queue: 'default', workerId });
  });

  // Last, because it closes A.
  test('B knows that it is connected, stopped, or was at a host that is gone', async () => {
    const seen = (own: Peer) => pluck(presenceOf(b, own), 'state');
    const becomes = (own: Peer, state: string) =>
      waitUntil(async () => (await seen(own)) === state, { message: `B to say ${state}` });

    const first = await atA();
    await becomes(first.own, 'connected');
    expect(await presenceOf(b, first.own)).toMatchObject({
      connections: [{ id: 'openai', models: ['kept-model'] }],
    });
    await first.worker.disconnect();
    await becomes(first.own, 'offline');

    const second = await atA();
    await becomes(second.own, 'connected');
    // Only B's time passes, which is all B can tell of a host that died.
    b.clock.advance(PAST_A_LEASE);
    expect(await seen(second.own)).toBe('offline');
    b.clock.offset = 0;
    expect(await seen(second.own)).toBe('connected');

    await a.close();
    expect(await seen(second.own)).toBe('offline');
  });
});
