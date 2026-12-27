/**
 * COR-3273, AC15: each paired Worker has a deployment of its own on the real host, so what one can do
 * never decides whether another may connect. Weft keeps one artifact digest for each deployment name
 * and build, for good, and refuses a Worker that brings another.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';

import { createWorld, type Peer, type World } from './worker-enrollment.test-support.ts';
import {
  deploymentOf,
  INSTALLS,
  itself,
  pairedPeer,
  presenceOf,
  program,
  refused,
  type Claim,
} from './worker-presence.test-support.ts';

/** The builds the engine keeps for one installation's deployment. */
async function buildsOf(world: World, machine: Peer): Promise<string[]> {
  const prefix = `worker-deployment-version:${deploymentOf(machine.installationId)}:`;
  const builds: string[] = [];
  for await (const [key] of world.storage().scan(prefix)) builds.push(key.slice(prefix.length));
  return builds.toSorted();
}

describe.each(INSTALLS)('a deployment for each Worker, on $install', ({ options, actor }) => {
  let world: World;
  beforeAll(async () => {
    world = await createWorld(options);
  });
  afterAll(async () => {
    await world.close();
  });

  async function connects(claim: Claim, machine: Peer): Promise<void> {
    using worker = program(world, claim);
    await worker.connect();
    expect(await presenceOf(world, machine, actor)).toMatchObject({ state: 'connected' });
  }

  test('two Workers with different Activities connect in either order, and after a restart', async () => {
    const [one, two] = [await pairedPeer(world, actor), await pairedPeer(world, actor)];
    const [plain, able] = [
      { ...itself(one), activities: ['noop'] },
      { ...itself(two), activities: ['noop', 'extra'] },
    ];
    await connects(plain, one);
    await connects(able, two);
    await world.restart();
    await connects(able, two);
    await connects(plain, one);
  });

  test('a Worker that announces another’s name, or the shared one, is refused and changes nothing', async () => {
    const [own, other] = [await pairedPeer(world, actor), await pairedPeer(world, actor)];
    for (const deploymentName of [
      deploymentOf(own.installationId),
      deploymentOf(own.installationId).toUpperCase(),
      deploymentOf(other.installationId).toUpperCase(),
      `${deploymentOf(other.installationId)} `,
      // The whole name decides, not how it starts or what stands before or after the period.
      `${deploymentOf(other.installationId)}.${own.installationId}`,
      `${deploymentOf(own.installationId)}.${other.installationId}`,
      `corvidae-personal-worker-${other.installationId}`,
      `another-worker.${other.installationId}`,
      'corvidae-personal-worker.',
      'corvidae-personal-worker',
      'anything-else',
    ])
      await refused(world, { ...itself(other), deploymentName, activities: ['extra'] });
    expect(await buildsOf(world, own)).toEqual([]);
    expect(await presenceOf(world, other, actor)).toEqual({ state: 'offline', connections: [] });
    await connects(itself(own), own);
    expect(await buildsOf(world, own)).toEqual(['0.0.0-noop']);

    await world.restart();
    await refused(world, { ...itself(other), deploymentName: deploymentOf(own.installationId) });
    await connects(itself(own), own);
    expect(await buildsOf(world, own)).toEqual(['0.0.0-noop']);
  });

  test.if(actor === 'local')('its name works in an address, period and all', async () => {
    const own = await pairedPeer(world, actor);
    using worker = program(world, itself(own));
    await worker.connect();
    const name = deploymentOf(own.installationId);
    // As it is, and with the period encoded too.
    for (const written of [name, name.replace('.', '%2E')]) {
      const address = `${world.origin()}/v1/worker-deployments/${written}/drain`;
      for (const [method, state] of [
        ['POST', 'draining'],
        ['DELETE', 'connected'],
      ] as const) {
        const response = await fetch(address, { method });
        expect(await response.json()).toMatchObject({ deploymentName: name });
        expect(response.status).toBe(200);
        expect(await presenceOf(world, own, actor)).toMatchObject({ state });
      }
    }
  });

  test('a Worker whose Activities changed connects again, and may change back', async () => {
    const own = await pairedPeer(world, actor);
    const [before, after] = [
      { ...itself(own), activities: ['noop'] },
      { ...itself(own), activities: ['noop', 'extra'] },
    ];
    await connects(before, own);
    await connects(after, own);
    await world.restart();
    await connects(before, own);
    await connects(after, own);
    expect(await buildsOf(world, own)).toEqual(['0.0.0-noop', '0.0.0-noop-extra']);
  });
});
