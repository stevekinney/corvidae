/**
 * COR-3273: a paired Worker, and anyone who claims to be one, over the real host's own listener.
 * Every caller is Weft's own `RemoteWorker`, so what a test refuses is what a real program sends.
 */
import { rejectionOf } from '@lostgradient/testing/promise-outcome';
import { RemoteWorker, type RemoteWorkerOptions } from '@lostgradient/weft';
import { expect } from 'bun:test';

import {
  newKey,
  peer,
  pluck,
  proof,
  type Key,
  type Peer,
  type World,
} from './worker-enrollment.test-support.ts';

/** The one-person install and the one with members, with who administers each. */
export const INSTALLS = [
  { install: 'a one-person install', options: { solo: true }, actor: 'local' },
  { install: 'an install with members', options: {}, actor: 'admin' },
] as const;

/** The queue that is one installation's own. */
export const queueOf = (installationId: string): string => `worker-${installationId}`;

/** The model connection a test Worker announces, in `scope`. */
export const announcement = (scope: string, models: readonly string[] = ['test-model']) => ({
  interborough: {
    version: 1,
    connections: [
      {
        scope,
        id: 'openai',
        revision: 1,
        provider: 'openai',
        billing: 'api-key',
        models: [...models],
      },
    ],
  },
});

export type Claim = {
  readonly queue: string;
  readonly workerId: string;
  readonly headers?: Record<string, string>;
  /** Through `/api/v1` rather than `/v1`. */
  readonly api?: boolean;
  readonly capabilities?: unknown;
};

/**
 * A Worker program that has not connected. Every one has the same name, build and Activities, so
 * nothing but its credential, its identifier and its queue can tell two apart.
 */
export function program(world: World, claim: Claim): RemoteWorker {
  return new RemoteWorker({
    serverUrl: `ws://127.0.0.1:${world.port()}${claim.api === true ? '/api' : ''}/v1/tasks/${claim.queue}/stream`,
    workerId: claim.workerId,
    deploymentName: 'corvidae-personal-worker',
    buildId: 'one-build',
    workflows: { probe: { name: 'probe', activities: { noop: async () => 1 } } },
    ...(claim.headers === undefined ? {} : { headers: claim.headers }),
    ...(claim.capabilities === undefined
      ? {}
      : {
          capabilities: claim.capabilities as NonNullable<RemoteWorkerOptions['capabilities']>,
        }),
  });
}

/** An installation that finished pairing, spoken for by hand. */
export async function pairedPeer(world: World, actor: string, label = 'laptop'): Promise<Peer> {
  const issued = await world.code(actor, label);
  const machine = peer(world, issued.scopeId);
  await machine.pair(issued.code);
  return machine;
}

/** A Worker told to give up its last pairing pairs again as itself, with a new key. */
export async function pairAgain(world: World, machine: Peer, actor: string): Promise<void> {
  const stored = await world.record(machine.installationId);
  const { generation } = stored!.record;
  machine.key = newKey();
  machine.attemptId = crypto.randomUUID();
  const { code } = await world.code(actor);
  expect(await pluck(machine.start(code, generation), 'json')).toEqual({ ok: true });
  expect(await pluck(machine.claim(generation + 1), 'json')).toEqual({ ok: true });
}

/** What the paired Worker itself sends: its own identifier, queue and key. */
export const itself = (machine: Peer, key: Key = machine.key): Claim => ({
  queue: queueOf(machine.installationId),
  workerId: machine.installationId,
  headers: proof(key),
});

/** The registration is refused, and the Worker's identifier is no more registered than it was. */
export async function refused(world: World, claim: Claim): Promise<void> {
  const { registry } = world.host().server;
  const before = registry.sessionIdentity(claim.workerId);
  using caller = program(world, claim);
  expect(await rejectionOf(caller.connect())).toBeInstanceOf(Error);
  expect(registry.sessionIdentity(claim.workerId)).toEqual(before);
}
