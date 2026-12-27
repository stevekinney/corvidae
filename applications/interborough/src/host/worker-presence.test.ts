/**
 * COR-3273: a paired Worker connects to the real host as itself, and nobody else does. The first
 * section is the issue's table "Who can reach a Worker's queue", one test per row, on both kinds of
 * install.
 */
import { waitUntil } from '@lostgradient/testing/wait-until';
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';

import { createWorld, newKey, proof, type World } from './worker-enrollment.test-support.ts';
import {
  INSTALLS,
  itself,
  pairedPeer,
  program,
  queueOf,
  refused,
} from './worker-presence.test-support.ts';

/** Dispatches one task to an installation's queue, as a workflow would. */
async function waitingTask(world: World, queue: string): Promise<string> {
  const operationId = crypto.randomUUID();
  await world.host().server.dispatchTask({
    operationId,
    activityName: 'probe.noop',
    workflowType: 'probe',
    input: { prompt: 'private' },
    queue,
  });
  return operationId;
}

describe.each(INSTALLS)('who can reach a Worker’s queue, on $install', ({ options, actor }) => {
  let world: World;
  beforeAll(async () => {
    world = await createWorld(options);
  });
  afterAll(async () => {
    await world.close();
  });

  describe.each([
    ['/v1', false],
    ['/api/v1', true],
  ])('through %s', (_path, api) => {
    test('no credential: refused', async () => {
      const own = await pairedPeer(world, actor);
      const { queue, workerId } = itself(own);
      await refused(world, { queue, workerId, api });
    });

    test('a wrong key: refused', async () => {
      const own = await pairedPeer(world, actor);
      for (const key of [
        newKey(),
        { ...own.key, secret: newKey().secret },
        { ...own.key, keyId: newKey().keyId },
      ])
        await refused(world, { ...itself(own, key), api });
    });

    test('the right key, as another Worker: refused', async () => {
      // The second one is paired too, with the same Activities, models and name.
      const [own, other] = [await pairedPeer(world, actor), await pairedPeer(world, actor)];
      const headers = proof(own.key);
      const [ownQueue, otherQueue] = [queueOf(own.installationId), queueOf(other.installationId)];
      for (const claim of [
        { queue: ownQueue, workerId: other.installationId },
        { queue: otherQueue, workerId: other.installationId },
        { queue: otherQueue, workerId: own.installationId },
        { queue: ownQueue, workerId: 'anything-else' },
      ])
        await refused(world, { ...claim, headers, api });
    });

    test('the right key, on another queue: refused', async () => {
      const own = await pairedPeer(world, actor);
      for (const queue of ['default', queueOf(crypto.randomUUID())])
        await refused(world, { ...itself(own), queue, api });
    });

    test('an installation’s ID on `default`, before the paired Worker connects: refused', async () => {
      const own = await pairedPeer(world, actor);
      const impostor = { queue: 'default', workerId: own.installationId, api };
      await refused(world, impostor);
      using worker = program(world, itself(own));
      await worker.connect();
      await refused(world, impostor);
      expect(worker.ready).toBe(true);
    });

    test('the same, during the paired Worker’s reconnect grace: refused', async () => {
      const own = await pairedPeer(world, actor);
      const { registry } = world.host().server;
      using first = program(world, itself(own));
      await first.connect();
      await first.disconnect();
      // Weft keeps the session for the grace period, which is when the ID could be taken.
      expect(registry.getWorker(own.installationId)?.queue).toBe(queueOf(own.installationId));
      await refused(world, { queue: 'default', workerId: own.installationId, api });
      using again = program(world, itself(own));
      await again.connect();
      expect(registry.getWorker(own.installationId)?.queue).toBe(queueOf(own.installationId));
    });

    test('long-poll, on the session, the poll, the heartbeat and the result: refused', async () => {
      const own = await pairedPeer(world, actor);
      const queue = queueOf(own.installationId);
      const operationId = await waitingTask(world, queue);
      const { deployment, ...manifest } = {
        manifestVersion: 1,
        protocolVersion: 8,
        sdkVersion: '1',
        runtime: { name: 'bun', version: '1' },
        deployment: { name: 'corvidae-personal-worker', buildId: 'one-build', artifactDigest: 'x' },
        workflows: {},
        capabilities: {},
      };
      const attempt = {
        operationId,
        workerId: own.installationId,
        attemptToken: crypto.randomUUID(),
        status: 'completed',
        value: 'forged',
      };
      const call = async (path: string, headers: Record<string, string>, body?: object) => {
        const response = await fetch(`${world.origin()}${api ? '/api' : ''}/v1/${path}`, {
          method: body === undefined ? 'GET' : 'POST',
          headers: { ...headers, 'content-type': 'application/json' },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        });
        const text = await response.text();
        return { status: response.status, text };
      };
      for (const headers of [{}, proof(own.key)] as Record<string, string>[]) {
        for (const [path, body] of [
          [`tasks/${queue}?activity=probe.noop&timeout=0`, undefined],
          [`tasks/${queue}/heartbeat`, attempt],
          [`tasks/${queue}/result`, attempt],
          ['worker-sessions', { queue, manifest: { ...manifest, deployment } }],
        ] as const) {
          const { status, text } = await call(path, headers, body);
          expect([401, 403], path).toContain(status);
          expect(text).not.toContain('private');
        }
      }
      const record = await world.host().server.getTaskResult(operationId);
      expect(JSON.stringify(record)).not.toContain('forged');
    });

    test('a revoked key, on a new connection: refused', async () => {
      const own = await pairedPeer(world, actor);
      expect((await world.revoke(own.installationId, actor)).fault).toBeUndefined();
      await refused(world, { ...itself(own), api });
      await refused(world, { queue: 'default', workerId: own.installationId, api });
    });

    test('a revoked key, on an open connection: closed before the answer', async () => {
      const own = await pairedPeer(world, actor);
      using worker = program(world, { ...itself(own), api });
      await worker.connect();
      expect((await world.revoke(own.installationId, actor)).fault).toBeUndefined();
      await waitUntil(() => !worker.connected, { message: 'the socket to close' });
      await refused(world, { ...itself(own), api });
    });

    test('the paired Worker: works', async () => {
      const own = await pairedPeer(world, actor);
      using worker = program(world, { ...itself(own), api });
      await worker.connect();
      expect(world.host().server.registry.getWorker(own.installationId)).toMatchObject({
        id: own.installationId,
        queue: queueOf(own.installationId),
      });
    });

    test('an ordinary Weft Worker, on an ordinary queue: unchanged', async () => {
      const claim = { queue: 'default', workerId: crypto.randomUUID(), api };
      if (actor === 'admin') return refused(world, claim);
      using worker = program(world, claim);
      await worker.connect();
      expect(worker.ready).toBe(true);
    });

    test('an ordinary Weft Worker, on a Worker’s own queue: refused', async () => {
      const own = await pairedPeer(world, actor);
      const queue = queueOf(own.installationId);
      await refused(world, { queue, workerId: crypto.randomUUID(), api });
    });
  });
});

test('a program that took the ID on `default` before it was paired does not keep the Worker out', async () => {
  await using world = await createWorld({ solo: true });
  const { scopeId, code } = await world.code('local');
  const { peer } = await import('./worker-enrollment.test-support.ts');
  const own = peer(world, scopeId);
  using impostor = program(world, { queue: 'default', workerId: own.installationId });
  await impostor.connect();
  await own.pair(code);
  using worker = program(world, itself(own));
  await worker.connect();
  expect(world.host().server.registry.getWorker(own.installationId)?.queue).toBe(
    queueOf(own.installationId),
  );
  await waitUntil(() => !impostor.connected, { message: 'the impostor to be dropped' });
});
