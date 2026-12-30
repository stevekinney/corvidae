/**
 * COR-3273: a paired Worker connects to the real host as itself, and nobody else does. The first
 * section is the issue's table "Who can reach a Worker's queue", one test per row, on both kinds of
 * install.
 */
import { rejectionOf } from '@lostgradient/testing/promise-outcome';
import { waitUntil } from '@lostgradient/testing/wait-until';
import { afterAll, beforeAll, describe, expect, spyOn, test } from 'bun:test';

import {
  createWorld,
  loseStanding,
  newKey,
  peer,
  pluck,
  proof,
  ROWS,
  SECRET_MARKER,
  type Peer,
  type World,
} from './worker-enrollment.test-support.ts';
import {
  announcement,
  deploymentOf,
  INSTALLS,
  itself,
  pairAgain,
  pairedPeer,
  presenceOf,
  program,
  queueOf,
  refused,
  upgradeAnswer,
} from './worker-presence.test-support.ts';
import { provisionA2aKey } from './workspace-home.test-support.ts';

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

/** Every long-poll route, asked as a Worker of `machine`’s queue would. Each has to refuse. */
async function longPollRefused(
  world: World,
  machine: Peer,
  headers: Record<string, string>,
  api: boolean,
): Promise<void> {
  const queue = queueOf(machine.installationId);
  const operationId = await waitingTask(world, queue);
  const attempt = {
    operationId,
    workerId: machine.installationId,
    attemptToken: crypto.randomUUID(),
    status: 'completed',
    value: 'forged',
  };
  const session = { queue, manifest: manifestNamed(deploymentOf(machine.installationId)) };
  for (const [path, body] of [
    [`tasks/${queue}?activity=probe.noop&timeout=0`, undefined],
    [`tasks/${queue}/heartbeat`, attempt],
    [`tasks/${queue}/result`, attempt],
    ['worker-sessions', session],
  ] as const) {
    const { status, text } = await callEngine(world, path, { headers, body, api });
    expect([401, 403], path).toContain(status);
    expect(text).not.toContain('private');
  }
  const record = await world.host().server.getTaskResult(operationId);
  expect(JSON.stringify(record)).not.toContain('forged');
}

/** What a long-poll Worker of this deployment registers with. */
const manifestNamed = (name: string) => ({
  manifestVersion: 1,
  protocolVersion: 8,
  sdkVersion: '1',
  runtime: { name: 'bun', version: '1' },
  deployment: { name, buildId: 'one-build', artifactDigest: 'x' },
  workflows: {},
  capabilities: {},
});

async function callEngine(
  world: World,
  path: string,
  sent: { headers: Record<string, string>; body: object | undefined; api: boolean },
): Promise<{ status: number; text: string }> {
  const response = await fetch(`${world.origin()}${sent.api ? '/api' : ''}/v1/${path}`, {
    method: sent.body === undefined ? 'GET' : 'POST',
    headers: { ...sent.headers, 'content-type': 'application/json' },
    ...(sent.body === undefined ? {} : { body: JSON.stringify(sent.body) }),
  });
  const text = await response.text();
  return { status: response.status, text };
}

describe.each(INSTALLS)('who can reach a Worker’s queue, on $install', ({ options, actor }) => {
  let world: World;
  /** The A2A key of the install with members. */
  let a2aKey = '';
  beforeAll(async () => {
    world = await createWorld({
      ...options,
      ...(actor === 'admin'
        ? {
            prepare: async (home) => {
              a2aKey = await provisionA2aKey(home);
            },
          }
        : {}),
    });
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
      await longPollRefused(world, own, {}, api);
      await longPollRefused(world, own, proof(own.key), api);
    });

    test('a Worker’s deployment name on `default`, by either transport: refused', async () => {
      const own = await pairedPeer(world, actor);
      const register = async (deploymentName: string): Promise<number> => {
        const body = { queue: 'default', manifest: manifestNamed(deploymentName) };
        return pluck(callEngine(world, 'worker-sessions', { headers: {}, body, api }), 'status');
      };
      const named = deploymentOf(own.installationId);
      const nobodys = deploymentOf(crypto.randomUUID());
      for (const deploymentName of [named, named.toUpperCase(), nobodys]) {
        const workerId = crypto.randomUUID();
        await refused(world, { queue: 'default', workerId, deploymentName, api });
        expect([401, 403]).toContain(await register(deploymentName));
      }
      // The one person of a one-person install is its operator, and may use any other name.
      if (actor === 'local') expect(await register('corvidae-personal-worker')).toBe(200);
    });

    test('the Worker’s ID and queue in another letter case: refused', async () => {
      const own = await pairedPeer(world, actor);
      const shouted = own.installationId.toUpperCase();
      await refused(world, { queue: 'default', workerId: shouted, api });
      // With the name an ordinary queue takes, so only the queue can be why.
      const ordinary = { workerId: crypto.randomUUID(), deploymentName: 'anything', api };
      await refused(world, { ...ordinary, queue: queueOf(shouted) });
      await refused(world, { ...itself(own), queue: queueOf(shouted), workerId: shouted, api });
    });

    // On a one-person install the operator is the caller with no credential, which every row above
    // has. An install with members has no operator, and drops a member recorded as one.
    if (actor === 'admin')
      test.each([
        ['a deployment operator', () => 'operator', 'Workspace membership required'],
        ['an A2A key', () => a2aKey, 'Trusted deployment operation required'],
      ])('%s: refused as the Worker, and as any Worker', async (_who, key, reason) => {
        const own = await pairedPeer(world, actor);
        const headers = { 'x-api-key': key() };
        const workerId = own.installationId;
        // The host knows who it is, and that is why.
        const answer = await callEngine(world, 'workers', { headers, body: undefined, api });
        expect(answer).toEqual({ status: 403, text: reason });
        await refused(world, { queue: queueOf(workerId), workerId, headers, api });
        await refused(world, { queue: 'default', workerId, headers, api });
        await refused(world, { queue: 'default', workerId: crypto.randomUUID(), headers, api });
        await longPollRefused(world, own, headers, api);
      });

    test('a revoked key, on a new connection: refused', async () => {
      const own = await pairedPeer(world, actor);
      expect(await pluck(world.revoke(own.installationId, actor), 'fault')).toBeUndefined();
      await refused(world, { ...itself(own), api });
      await refused(world, { queue: 'default', workerId: own.installationId, api });
    });

    test('a revoked key, on an open connection: closed before the answer', async () => {
      const own = await pairedPeer(world, actor);
      using worker = program(world, { ...itself(own), api });
      await worker.connect();
      expect(await pluck(world.revoke(own.installationId, actor), 'fault')).toBeUndefined();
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

const FIVE_MINUTES = 5 * 60 * 1000;
const streamOf = (machine: Peer): string => `/v1/tasks/${queueOf(machine.installationId)}/stream`;

describe('which pairing connects', () => {
  let world: World;
  beforeAll(async () => {
    world = await createWorld();
  });
  afterAll(async () => {
    await world.close();
  });

  test('`confirmed` and `expired` do not', async () => {
    const issued = await world.code();
    const own = peer(world, issued.scopeId);
    expect(await pluck(own.start(issued.code), 'json')).toEqual({ ok: true });
    await refused(world, itself(own));
    world.clock.advance(FIVE_MINUTES);
    await refused(world, itself(own));
  });

  test('a person who is no longer an administrator loses the next connection, not the open one', async () => {
    const own = await pairedPeer(world, 'admin');
    using worker = program(world, itself(own));
    await worker.connect();
    const restore = loseStanding(world, 'demoted');
    try {
      expect(await presenceOf(world, own, 'other-admin')).toMatchObject({ state: 'connected' });
      expect(worker.ready).toBe(true);
      await worker.disconnect();
      await refused(world, itself(own));
    } finally {
      restore();
    }
  });

  // The Worker's own retrying is Weft's adapter's, which `worker-presence.integration.test.ts` runs.
  test('a directory that cannot answer refuses for now, and the same key is let in once it can', async () => {
    const own = await pairedPeer(world, 'admin');
    const restore = loseStanding(world, 'failing');
    try {
      await refused(world, itself(own));
    } finally {
      restore();
    }
    using worker = program(world, itself(own));
    await worker.connect();
    expect(worker.ready).toBe(true);
  });

  test('every refusal reads the same, and the key counts only where the pairing paths take it', async () => {
    const own = await pairedPeer(world, 'admin');
    const revoked = await pairedPeer(world, 'admin');
    await world.revoke(revoked.installationId);
    const headers = proof(own.key);
    const query = new URLSearchParams({ key: own.key.secret, keyId: own.key.keyId });
    const answers = [
      await upgradeAnswer(world, streamOf(own), {}),
      await upgradeAnswer(world, streamOf(own), proof(newKey())),
      await upgradeAnswer(world, streamOf(own), { authorization: headers['authorization']! }),
      await upgradeAnswer(world, streamOf(own), {
        'x-api-key': own.key.secret,
        'x-corvidae-key-id': own.key.keyId,
      }),
      await upgradeAnswer(world, `${streamOf(own)}?${query}`, {}),
      await upgradeAnswer(world, streamOf(revoked), proof(revoked.key)),
      await upgradeAnswer(world, `/v1/tasks/${queueOf(crypto.randomUUID())}/stream`, headers),
    ];
    const restore = loseStanding(world, 'failing');
    try {
      answers.push(await upgradeAnswer(world, streamOf(own), headers));
    } finally {
      restore();
    }
    expect(new Set(answers.map((answer) => JSON.stringify(answer)))).toEqual(
      new Set([JSON.stringify({ status: 403, body: 'This Worker cannot connect.' })]),
    );
    expect(await upgradeAnswer(world, streamOf(own), headers)).toMatchObject({ status: 101 });
  });

  test('the right key at an address the Worker did not pin does not', async () => {
    const own = await pairedPeer(world, 'admin');
    const headers = proof(own.key);
    // `localhost` is this listener too, and the pairing is with 127.0.0.1.
    const elsewhere = { ...headers, host: `localhost:${world.port()}` };
    expect(await upgradeAnswer(world, streamOf(own), elsewhere)).toEqual({
      status: 403,
      body: 'This Worker cannot connect.',
    });
    expect(await upgradeAnswer(world, streamOf(own), headers)).toMatchObject({ status: 101 });
  });

  test('a restarted host takes the Worker back with the key it has', async () => {
    const own = await pairedPeer(world, 'admin');
    using worker = program(world, itself(own));
    await worker.connect();
    await world.restart();
    await waitUntil(() => !worker.connected, { message: 'the old socket to close' });
    await worker.connect();
    expect(await presenceOf(world, own, 'admin')).toMatchObject({ state: 'connected' });
  });
});

describe('a change to a pairing closes its socket before the answer', () => {
  let world: World;
  beforeAll(async () => {
    world = await createWorld({ solo: true });
  });
  afterAll(async () => {
    await world.close();
  });

  test('rotating the key: the old one cannot come back, and the new one can', async () => {
    const own = await pairedPeer(world, 'local');
    using worker = program(world, itself(own));
    await worker.connect();
    const replacement = newKey();
    expect(await pluck(own.rotate(replacement), 'json')).toEqual({ ok: true });
    expect(await presenceOf(world, own)).toMatchObject({ state: 'offline' });
    await waitUntil(() => !worker.connected, { message: 'the old socket to close' });
    await refused(world, itself(own));
    using next = program(world, itself(own, replacement));
    await next.connect();
    expect(await presenceOf(world, own)).toMatchObject({ state: 'connected' });
  });

  test('removing access and pairing again: only the new key connects', async () => {
    const own = await pairedPeer(world, 'local');
    const old = own.key;
    using worker = program(world, itself(own));
    await worker.connect();
    await world.revoke(own.installationId, 'local');
    expect(await presenceOf(world, own)).toBeUndefined();
    await waitUntil(() => !worker.connected, { message: 'the socket to close' });
    await pairAgain(world, own, 'local');
    expect(await presenceOf(world, own)).toMatchObject({ state: 'offline' });
    await refused(world, itself(own, old));
    using next = program(world, itself(own));
    await next.connect();
    expect(await presenceOf(world, own)).toMatchObject({ state: 'connected' });
  });

  test('a connection that read the pairing just before it was revoked does not open', async () => {
    const own = await pairedPeer(world, 'local');
    const gate = world.seams.hold('read', 'pairing:');
    const connecting = refused(world, itself(own));
    await gate.entered;
    await world.revoke(own.installationId, 'local');
    gate.release();
    await connecting;
  });

  test('access that something else already removed: removing it again closes the socket', async () => {
    const own = await pairedPeer(world, 'local');
    using worker = program(world, itself(own));
    await worker.connect();
    const row = (await world.record(own.installationId))!;
    const removed = { ...row, record: { ...row.record, state: 'revoked' } };
    await world
      .storage()
      .put(
        `${ROWS}pairing:${own.installationId}`,
        new TextEncoder().encode(JSON.stringify(removed)),
      );
    expect(worker.connected).toBe(true);
    expect(await pluck(world.revoke(own.installationId, 'local'), 'fault')).toBeUndefined();
    await waitUntil(() => !worker.connected, { message: 'the socket to close' });
  });

  test('a revocation whose write had an unknown end closes the socket too', async () => {
    const own = await pairedPeer(world, 'local');
    using worker = program(world, itself(own));
    await worker.connect();
    world.seams.failWrites = true;
    try {
      expect(await pluck(world.revoke(own.installationId, 'local'), 'fault')).toBeDefined();
    } finally {
      world.seams.failWrites = false;
    }
    await waitUntil(() => !worker.connected, { message: 'the socket to close' });
    // The pairing still stands, so the Worker may prove it again.
    expect(await presenceOf(world, own)).toMatchObject({ state: 'offline' });
    await worker.connect();
    expect(await presenceOf(world, own)).toMatchObject({ state: 'connected' });
  });
});

describe('what the list says of a Worker', () => {
  let world: World;
  beforeAll(async () => {
    world = await createWorld({ solo: true });
  });
  afterAll(async () => {
    await world.close();
  });

  const weft = async (method: string, params: object) => {
    const response = await fetch(new URL('/jsonrpc', world.host().url), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    });
    expect(await response.json()).toHaveProperty('result');
  };

  test('never connected, connected, drained, then offline as soon as its socket closes', async () => {
    const own = await pairedPeer(world, 'local');
    expect(await presenceOf(world, own)).toEqual({ state: 'offline', connections: [] });

    using worker = program(world, {
      ...itself(own),
      capabilities: announcement(own.destination().scopeId),
    });
    await worker.connect();
    const began = (await presenceOf(world, own))!;
    expect(began).toEqual({
      state: 'connected',
      lastSeenAt: expect.any(Number),
      connections: [
        { id: 'openai', provider: 'openai', billing: 'api-key', models: ['test-model'] },
      ],
    });

    await weft('weft.workers.drain', { workerId: own.installationId });
    expect(await presenceOf(world, own)).toEqual({ ...began, state: 'draining' });
    await weft('weft.workers.resume', { workerId: own.installationId });
    expect(await presenceOf(world, own)).toEqual(began);

    world.clock.advance(1000);
    await worker.disconnect();
    await waitUntil(async () => (await pluck(presenceOf(world, own), 'state')) === 'offline', {
      message: 'the Worker to read offline',
    });
    // Weft still holds the session for its reconnect grace, and calls it active.
    const summaries = world.host().server.registry.getWorkerSummaries(world.clock.now());
    expect(summaries.find(({ id }) => id === own.installationId)?.health).toBe('active');
    const ended = await presenceOf(world, own);
    expect(ended).toMatchObject({ state: 'offline', connections: began.connections });
    expect(ended!.lastSeenAt! - began.lastSeenAt!).toBeGreaterThanOrEqual(1000);
  });

  test('a Weft Worker with the same name, build and Activities changes nothing', async () => {
    const own = await pairedPeer(world, 'local', 'corvidae-personal-worker');
    using ordinary = program(world, { queue: 'default', workerId: 'corvidae-personal-worker' });
    await ordinary.connect();
    expect(await presenceOf(world, own)).toEqual({ state: 'offline', connections: [] });
  });

  test('only an active Worker has a presence', async () => {
    const issued = await world.code('local');
    const confirmed = peer(world, issued.scopeId);
    await confirmed.start(issued.code);
    const revoked = await pairedPeer(world, 'local');
    await world.revoke(revoked.installationId, 'local');
    const every = await world.list('local');
    const others = every.filter(({ state }) => state !== 'active');
    expect(others.length).toBeGreaterThanOrEqual(2);
    expect(others.filter((entry) => 'presence' in entry)).toEqual([]);
  });

  test('an announcement that is not as agreed is ignored whole, and the Worker still connects', async () => {
    const own = await pairedPeer(world, 'local');
    const good = announcement(own.destination().scopeId).interborough;
    const [entry] = good.connections;
    for (const interborough of [
      'connected',
      { ...good, version: 2 },
      { ...good, account: 'someone' },
      { ...good, connections: [entry, { ...entry, scope: crypto.randomUUID() }] },
      { ...good, connections: [entry, { ...entry, email: 'someone@example.com' }] },
      { ...good, connections: [{ ...entry, models: ['x'.repeat(257)] }] },
      { ...good, connections: Array.from({ length: 17 }, () => entry) },
      // A line break, a NUL, a direction override, an isolate, an invisible mark, half a character.
      ...['a\nb', 'a\u0000b', 'a\u202Eb', 'a\u2066b', 'a\u200Fb', 'a\u2028b', 'a\uD800b'].map(
        (model) => ({ ...good, connections: [{ ...entry, models: ['test-model', model] }] }),
      ),
      { ...good, connections: [{ ...entry, provider: 'open\u202Eai' }] },
    ]) {
      using worker = program(world, { ...itself(own), capabilities: { interborough } });
      await worker.connect();
      expect(await presenceOf(world, own)).toMatchObject({ state: 'connected', connections: [] });
      await worker.disconnect();
      await waitUntil(async () => (await pluck(presenceOf(world, own), 'state')) === 'offline');
    }
  });
});

describe('the most a Worker may announce', () => {
  /** An announcement of exactly `bytes`, none of whose parts is too long by itself. */
  function announcedIn(scope: string, bytes: number) {
    const models = Array.from({ length: 63 }, (_, index) => `${index}-${'m'.repeat(250)}`);
    const size = (each: readonly string[]) =>
      Buffer.byteLength(JSON.stringify(announcement(scope, each).interborough));
    while (size([...models, 'é']) > bytes) models.pop();
    // Two bytes to a character here, so a count of characters would pass what is too long.
    const left = bytes - size([...models, 'é']);
    const last = `é${'é'.repeat(Math.floor(left / 2))}${'x'.repeat(left % 2)}`;
    expect(size([...models, last])).toBe(bytes);
    return { capabilities: announcement(scope, [...models, last]), count: models.length + 1 };
  }

  test('16,384 bytes in all, and not one more', async () => {
    await using world = await createWorld({ solo: true });
    const own = await pairedPeer(world, 'local');
    const { scopeId } = own.destination();
    const [most, over] = [announcedIn(scopeId, 16_384), announcedIn(scopeId, 16_385)];
    {
      using worker = program(world, { ...itself(own), capabilities: most.capabilities });
      await worker.connect();
      const { connections } = (await presenceOf(world, own))!;
      expect(connections[0]?.models).toHaveLength(most.count);
    }
    using worker = program(world, { ...itself(own), capabilities: over.capabilities });
    await worker.connect();
    expect(await presenceOf(world, own)).toMatchObject({ state: 'connected', connections: [] });
  });

  test('a build ID with a line break, a control or a direction character is refused', async () => {
    await using world = await createWorld({ solo: true });
    const own = await pairedPeer(world, 'local');
    for (const buildId of ['0.0\n0', '0.0\u00000', '0.0\u202E0', 'b'.repeat(257)])
      await refused(world, { ...itself(own), buildId });
    expect(await presenceOf(world, own)).toEqual({ state: 'offline', connections: [] });
    using worker = program(world, { ...itself(own), buildId: 'b'.repeat(256) });
    await worker.connect();
    expect(await presenceOf(world, own)).toMatchObject({ state: 'connected' });
  });

  test('an Activity name with a control or direction character is refused', async () => {
    await using world = await createWorld({ solo: true });
    const own = await pairedPeer(world, 'local');
    using good = program(world, itself(own));
    await good.connect();
    const { manifest } = world.host().server.registry.getWorker(own.installationId)!;
    await good.disconnect();
    for (const name of ['no\nop', 'no\u202Eop']) {
      const [noop] = Object.values(manifest.workflows['probe']!.activities);
      const activities = { [name]: noop! };
      const probe = { ...manifest.workflows['probe']!, activities };
      using bad = program(world, {
        ...itself(own),
        manifest: { ...manifest, workflows: { probe } },
      });
      expect(String(await rejectionOf(bad.connect()))).toContain('activity name');
    }
  });
});

describe('what a restart keeps', () => {
  test('when a Worker was last seen and what it announced, written at a start and an end alone', async () => {
    await using world = await createWorld({ solo: true });
    const own = await pairedPeer(world, 'local');
    const stored = () => world.rows('presence:');
    expect(await stored()).toEqual([]);
    const worker = program(world, {
      ...itself(own),
      capabilities: announcement(own.destination().scopeId, ['kept-model']),
    });
    const before = world.seams.writes;
    await worker.connect();
    await waitUntil(() => world.seams.writes === before + 1);
    const [[, began]] = (await stored()) as [[string, string]];
    expect(JSON.parse(began)).toEqual({
      version: 2,
      lastSeenAt: expect.any(Number),
      connections: announcement(own.destination().scopeId, ['kept-model']).interborough.connections,
      holder: world.host().bureau.internals.processLease.processId,
    });

    world.clock.advance(60_000);
    for (let read = 0; read < 3; read += 1) await world.list('local');
    expect(world.seams.writes).toBe(before + 1);
    await worker.disconnect();
    worker[Symbol.dispose]();
    await waitUntil(() => world.seams.writes === before + 2);
    const ended = await presenceOf(world, own);
    expect(ended!.lastSeenAt).toBeGreaterThan(JSON.parse(began).lastSeenAt);

    await world.restart();
    expect(await presenceOf(world, own)).toEqual(ended);
    expect(world.seams.writes).toBe(before + 2);
  });

  test('a session the host itself ends is recorded before its storage closes', async () => {
    await using world = await createWorld({ solo: true });
    const own = await pairedPeer(world, 'local');
    const worker = program(world, itself(own));
    await worker.connect();
    const began = await presenceOf(world, own);
    world.clock.advance(60_000);
    await world.host().close();
    worker[Symbol.dispose]();
    await world.restart();
    const seen = await presenceOf(world, own);
    expect(seen!.lastSeenAt! - began!.lastSeenAt!).toBeGreaterThanOrEqual(60_000);
  });

  test('a home with no presence row, or a damaged one, lists its Workers offline and lets them in', async () => {
    await using world = await createWorld({ solo: true });
    const [older, damaged] = [await pairedPeer(world, 'local'), await pairedPeer(world, 'local')];
    await world
      .storage()
      .put(
        `${ROWS}presence:${damaged.installationId}`,
        new TextEncoder().encode('{"version":3,"lastSeenAt":1,"connections":[]}'),
      );
    await world.restart();
    for (const own of [older, damaged]) {
      expect(await presenceOf(world, own)).toEqual({ state: 'offline', connections: [] });
      await refused(world, { queue: 'default', workerId: own.installationId });
      using worker = program(world, itself(own));
      await worker.connect();
      expect(await presenceOf(world, own)).toMatchObject({ state: 'connected' });
    }
  });
});

test.each(INSTALLS)(
  'on $install the pairing key is in no log, event, audit entry, list answer, address or stored value',
  async ({ options, actor }) => {
    const said: string[] = [];
    const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((level) =>
      spyOn(console, level).mockImplementation((...words) => {
        said.push(Bun.inspect(words));
      }),
    );
    try {
      await using world = await createWorld(options);
      const { engine, server } = world.host();
      const dispatch = spyOn(engine, 'dispatchEvent');
      const own = await pairedPeer(world, actor);
      using worker = program(world, {
        ...itself(own),
        capabilities: announcement(own.destination().scopeId),
      });
      await worker.connect();
      await refused(world, { ...itself(own), queue: 'default' });
      await refused(world, { ...itself(own), workerId: 'someone-else' });
      const registered = Bun.inspect(server.registry.getWorker(own.installationId), { depth: 12 });
      const listed = JSON.stringify(await world.list(actor));
      const replacement = newKey();
      await own.rotate(replacement);
      await world.revoke(own.installationId, actor);
      await refused(world, itself(own, replacement));
      const events = dispatch.mock.calls.map(([event]) => Bun.inspect(event, { depth: 8 }));
      dispatch.mockRestore();

      const stored: string[] = [];
      for await (const [key, value] of world.storage().scan(''))
        stored.push(key, Buffer.from(value).toString('latin1'));
      const everything = { said, logged: world.logged, events, registered, listed, stored };
      const text = JSON.stringify({ ...everything, audit: await world.audit() });
      // The scan reads what it should: each part of it is there.
      expect(events.length).toBeGreaterThan(0);
      for (const part of [registered, listed, stored.join()])
        expect(part).toContain(own.installationId);
      expect(text.includes(SECRET_MARKER)).toBe(false);
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
  },
);
