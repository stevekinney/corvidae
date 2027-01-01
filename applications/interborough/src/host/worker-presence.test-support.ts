/**
 * COR-3273: a paired Worker, and anyone who claims to be one, over the real host's own listener.
 * Every caller is Weft's own `RemoteWorker`, so what a test refuses is what a real program sends.
 */
import { rejectionOf } from '@lostgradient/testing/promise-outcome';
import { RemoteWorker, type RemoteWorkerOptions, type WorkerManifest } from '@lostgradient/weft';
import { expect } from 'bun:test';
import { request as httpRequest } from 'node:http';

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
export const announcement = (
  scope: string,
  models: readonly string[] = ['test-model'],
  billing: 'api-key' | 'plan' = 'api-key',
) => ({
  interborough: {
    version: 1,
    connections: [
      {
        scope,
        id: 'openai',
        revision: 1,
        provider: 'openai',
        billing,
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
  /** The name it announces. Without one, the name its queue asks for. */
  readonly deploymentName?: string;
  /** The build it announces. Without one, a build named by what it can do. */
  readonly buildId?: string;
  /** What it can do. */
  readonly activities?: readonly string[];
  /** What each of them does. Without one, each answers at once. */
  readonly execute?: () => Promise<unknown>;
  /** Sent as it is, in place of what the rest of the claim describes. */
  readonly manifest?: WorkerManifest;
};

/** The one deployment name an installation may use. */
export const deploymentOf = (installationId: string): string =>
  `corvidae-personal-worker.${installationId}`;

/**
 * A Worker program that has not connected. Unless told otherwise it has the name its queue asks for,
 * and every one has the same build and Activities, so a refusal is about what the test changed.
 */
export function program(world: World, claim: Claim): RemoteWorker {
  const activities = claim.activities ?? ['noop'];
  const ownDeployment = claim.queue.startsWith('worker-')
    ? deploymentOf(claim.queue.slice('worker-'.length))
    : 'corvidae-personal-worker';
  return new RemoteWorker({
    serverUrl: `ws://127.0.0.1:${world.port()}${claim.api === true ? '/api' : ''}/v1/tasks/${claim.queue}/stream`,
    workerId: claim.workerId,
    deploymentName: claim.deploymentName ?? ownDeployment,
    buildId: claim.buildId ?? `0.0.0-${activities.join('-')}`,
    workflows: {
      probe: {
        name: 'probe',
        activities: Object.fromEntries(
          activities.map((activity) => [activity, claim.execute ?? (async () => 1)]),
        ),
      },
    },
    ...(claim.manifest === undefined ? {} : { manifest: claim.manifest }),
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
export async function pairAgain(
  world: World,
  machine: Peer,
  actor: string,
  label?: string,
): Promise<void> {
  const stored = await world.record(machine.installationId);
  const { generation } = stored!.record;
  machine.key = newKey();
  machine.attemptId = crypto.randomUUID();
  const { code } = await world.code(actor, label);
  expect(await pluck(machine.start(code, generation), 'json')).toEqual({ ok: true });
  expect(await pluck(machine.claim(generation + 1), 'json')).toEqual({ ok: true });
}

/** What the paired Worker itself sends: its own identifier, queue and key. */
export const itself = (machine: Peer, key: Key = machine.key): Claim => ({
  queue: queueOf(machine.installationId),
  workerId: machine.installationId,
  headers: proof(key),
});

/** What `interborough.workers.list` says of one installation. */
export async function presenceOf(world: World, machine: Peer, actor = 'local') {
  const workers = await world.list(actor);
  const found = workers.find(({ installationId }) => installationId === machine.installationId);
  return found?.presence;
}

/** The status and body an upgrade is refused with, which a WebSocket client never shows. */
export function upgradeAnswer(
  world: Pick<World, 'port'>,
  path: string,
  headers: Record<string, string>,
): Promise<{ status: number | undefined; body: string }> {
  const { promise, resolve, reject } = Promise.withResolvers<{
    status: number | undefined;
    body: string;
  }>();
  const sent = httpRequest({
    host: '127.0.0.1',
    port: world.port(),
    path,
    headers: {
      ...headers,
      connection: 'Upgrade',
      upgrade: 'websocket',
      'sec-websocket-version': '13',
      'sec-websocket-key': Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString(
        'base64',
      ),
    },
  });
  sent.on('response', (response) => {
    const chunks: Buffer[] = [];
    response.on('data', (chunk: Buffer) => chunks.push(chunk));
    response.on('end', () =>
      resolve({ status: response.statusCode, body: Buffer.concat(chunks).toString() }),
    );
  });
  sent.on('upgrade', (_response, socket) => {
    socket.destroy();
    resolve({ status: 101, body: '' });
  });
  sent.on('error', reject);
  sent.end();
  return promise;
}

/** The registration is refused, and the Worker's identifier is no more registered than it was. */
export async function refused(world: World, claim: Claim): Promise<void> {
  const { registry } = world.host().server;
  const before = registry.sessionIdentity(claim.workerId);
  using caller = program(world, claim);
  expect(await rejectionOf(caller.connect())).toBeInstanceOf(Error);
  expect(registry.sessionIdentity(claim.workerId)).toEqual(before);
}
