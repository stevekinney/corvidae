/**
 * COR-3679: two real hosts, each with its own home, on one storage. The Worker is connected to A.
 * Access, identifiers and presence are the same at both, because both read the stored rows.
 *
 * A host answers only to its own address, so a test that pairs, changes a key or connects at the
 * other host first moves the stored pairing to that host's address (`movedTo`). Two hosts behind one
 * address need no such step. The move alone takes no access away, which one test here shows.
 */
import { rejectionOf } from '@lostgradient/testing/promise-outcome';
import { waitUntil } from '@lostgradient/testing/wait-until';
import { afterAll, afterEach, beforeAll, describe, expect, spyOn, test } from 'bun:test';

import {
  barrier,
  createWorld,
  newKey,
  peer,
  pluck,
  REFUSED,
  ROWS,
  SharedStorage,
  type Peer,
  type World,
  type WorldOptions,
} from './worker-enrollment.test-support.ts';
import {
  announcement,
  itself,
  pairAgain,
  pairedPeer,
  presenceOf,
  program,
  queueOf,
  refused,
} from './worker-presence.test-support.ts';

/** Longer than a Bureau's process lease, and than the lease of a task. */
const PAST_A_LEASE = 45_000;

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) await cleanup();
});

/** A host whose periodic work a test can start, by the interval it runs at. */
async function openHost(options: WorldOptions) {
  const periodic: { every: number; run: () => void }[] = [];
  const schedule = globalThis.setInterval;
  const intervals = spyOn(globalThis, 'setInterval').mockImplementation(((
    run: () => void,
    every: number,
    ...rest: unknown[]
  ) => {
    periodic.push({ every, run });
    return schedule(run, every, ...(rest as []));
  }) as typeof setInterval);
  try {
    const world = await createWorld({ solo: true, ...options });
    return Object.assign(world, {
      /** Runs what this host does every `every` milliseconds. */
      tick: (every: number) => {
        for (const entry of periodic) if (entry.every === every) entry.run();
      },
    });
  } finally {
    intervals.mockRestore();
  }
}

/** A and B, on one storage. */
async function openPair() {
  const storage = new SharedStorage();
  return { storage, a: await openHost({ storage }), b: await openHost({ storage }) };
}
type Pair = Awaited<ReturnType<typeof openPair>>;

/** The hosts of every test that neither closes one nor moves the time its tasks are judged by. */
let shared: Pair;
beforeAll(async () => {
  shared = await openPair();
});
afterEach(() => {
  for (const { seams, clock } of [shared.a, shared.b]) {
    Object.assign(seams, { failReads: false, failWrites: false, failLeases: false });
    clock.offset = 0;
  }
});
afterAll(async () => {
  await Promise.all([shared.a.close(), shared.b.close()]);
});

/** Hosts for one test alone. */
async function pairOfItsOwn(): Promise<Pair> {
  const pair = await openPair();
  cleanups.push(() => Promise.all([pair.a.close(), pair.b.close()]));
  return pair;
}

/** Two hosts, and a new Worker paired at A. */
async function twoHosts(pair: Pair = shared) {
  return { ...pair, own: await pairedPeer(pair.a, 'local') };
}

/** A Worker's program, connected, which counts the tasks it is given and answers when it may. */
async function connected(world: World, own: Peer, execute: () => Promise<unknown> = async () => 1) {
  const tasks = { sent: 0 };
  const worker = program(world, {
    ...itself(own),
    capabilities: announcement(own.destination().scopeId, ['kept-model']),
    execute: async () => {
      tasks.sent += 1;
      return execute();
    },
  });
  cleanups.push(() => worker[Symbol.dispose]());
  await worker.connect();
  return { worker, tasks, dropped: () => waitUntil(() => !worker.connected) };
}

async function queueTask(world: World, queue: string): Promise<string> {
  const operationId = crypto.randomUUID();
  await world.host().server.dispatchTask({
    operationId,
    activityName: 'probe.noop',
    workflowType: 'probe',
    input: {},
    queue,
    retryPolicy: { maxAttempts: 5, initialBackoff: 1, backoffMultiplier: 1, maxBackoff: 1 },
  });
  return operationId;
}

/** What is stored of a task: the state it waits in, or how it ended. */
async function stateOf(world: World, operationId: string): Promise<string | undefined> {
  const view = await world.host().server.getTaskResult(operationId);
  return view?.status === 'pending' ? view.state : view?.status;
}

async function changeRow(
  storage: SharedStorage,
  key: string,
  change: (row: { record: Record<string, unknown> }) => void,
): Promise<void> {
  const row = JSON.parse(new TextDecoder().decode((await storage.get(key))!)) as {
    record: Record<string, unknown>;
  };
  change(row);
  await storage.put(key, new TextEncoder().encode(JSON.stringify(row)));
}

/** The same installation, spoken for at `world`, with its stored pairing at that host's address. */
async function movedTo(world: World, storage: SharedStorage, own: Peer): Promise<Peer> {
  await changeRow(storage, `${ROWS}pairing:${own.installationId}`, ({ record }) => {
    record['origin'] = world.origin();
  });
  const { installationId, attemptId, key } = own;
  return Object.assign(peer(world, own.destination().scopeId), { installationId, attemptId, key });
}

/** The stored presence row of an installation. */
async function presenceRow(world: World, own: Peer): Promise<Record<string, unknown> | undefined> {
  const rows = await world.rows(`presence:${own.installationId}`);
  return rows[0] === undefined ? undefined : (JSON.parse(rows[0][1]) as Record<string, unknown>);
}

const processOf = (world: World) => world.host().bureau.internals.processLease.processId;

/** Each way a Worker's access ends, at either host. */
type Two = Awaited<ReturnType<typeof twoHosts>>;
const ENDINGS: readonly [string, (hosts: Two) => Promise<unknown>][] = [
  ['access is removed at B', ({ b, own }) => b.revoke(own.installationId, 'local')],
  [
    'the Worker is paired again at B',
    async ({ b, own, storage }) => {
      await b.revoke(own.installationId, 'local');
      await pairAgain(b, await movedTo(b, storage, own), 'local');
    },
  ],
  [
    'the key is changed at B',
    async ({ b, own, storage }) => {
      const there = await movedTo(b, storage, own);
      expect(await pluck(there.rotate(newKey()), 'json')).toEqual({ ok: true });
    },
  ],
];

describe('a claim', () => {
  test.each(ENDINGS)('after %s is never made, and closes the socket', async (_name, end) => {
    const hosts = await twoHosts();
    const { a, b, own } = hosts;
    const { worker, tasks, dropped } = await connected(a, own);
    await end(hosts);
    expect(worker.connected).toBe(true);

    const task = await queueTask(a, queueOf(own.installationId));
    await dropped();
    for (const world of [a, b]) world.tick(60_000);
    // Another host's own task for the Worker is no more sent than this one's.
    const other = await queueTask(b, queueOf(own.installationId));
    expect([await stateOf(a, task), await stateOf(a, other)]).toEqual(['queued', 'queued']);
    expect(tasks.sent).toBe(0);
  });

  test('after access is removed at A is never made, and the socket is closed already', async () => {
    const { a, b, own } = await twoHosts();
    const { worker, tasks } = await connected(a, own);
    await a.revoke(own.installationId, 'local');
    await waitUntil(() => !worker.connected);
    const task = await queueTask(a, queueOf(own.installationId));
    for (const world of [a, b]) world.tick(60_000);
    expect(await stateOf(b, task)).toBe('queued');
    expect(tasks.sent).toBe(0);
  });

  test.each(ENDINGS)('that read the pairing before %s loses its write', async (_name, end) => {
    const hosts = await twoHosts();
    const { a, own } = hosts;
    const { tasks, dropped } = await connected(a, own);
    const claim = a.seams.hold('guarded', 'pairing:');
    const task = queueTask(a, queueOf(own.installationId));
    await claim.entered;
    await end(hosts);
    claim.release();
    const operationId = await task;
    // The lost write leaves the task waiting. The next offer reads the pairing again.
    expect(await stateOf(a, operationId)).toBe('queued');
    a.tick(60_000);
    await queueTask(a, queueOf(own.installationId));
    await dropped();
    expect(await stateOf(a, operationId)).toBe('queued');
    expect(tasks.sent).toBe(0);
  });

  test('is still made when nothing of the pairing but its address changed', async () => {
    const { a, b, own, storage } = await twoHosts();
    const { tasks } = await connected(a, own);
    await movedTo(b, storage, own);
    const task = await queueTask(a, queueOf(own.installationId));
    await waitUntil(async () => (await stateOf(b, task)) === 'terminal');
    expect(tasks.sent).toBe(1);
  });

  test('waits while the pairing can’t be read, and the task runs once afterwards', async () => {
    const { a, own } = await twoHosts();
    const failed = spyOn(console, 'error').mockImplementation(() => {});
    cleanups.push(() => failed.mockRestore());
    const { worker, tasks } = await connected(a, own);
    a.seams.failReads = true;
    const task = await queueTask(a, queueOf(own.installationId));
    await waitUntil(() => failed.mock.calls.some(([said]) => String(said).includes(task)));
    expect(await stateOf(a, task)).toBe('queued');
    expect([worker.connected, tasks.sent]).toEqual([true, 0]);

    a.seams.failReads = false;
    a.tick(60_000);
    await waitUntil(async () => (await stateOf(a, task)) === 'terminal');
    expect([worker.connected, tasks.sent]).toEqual([true, 1]);
  });

  test('on another queue reads no pairing, and neither does its answer', async () => {
    const { a } = await twoHosts();
    using ordinary = program(a, { queue: 'default', workerId: 'an-ordinary-worker' });
    await ordinary.connect();
    const reads = a.seams.reads;
    const task = await queueTask(a, 'default');
    await waitUntil(async () => (await stateOf(a, task)) === 'terminal');
    expect(a.seams.reads).toBe(reads);
  });
});

describe('an answer', () => {
  /** A Worker at A that has been given a task and has not answered. */
  async function holding(pair?: Pair) {
    const hosts = await twoHosts(pair);
    const answer = barrier();
    const { worker, tasks, dropped } = await connected(hosts.a, hosts.own, async () => {
      await answer.pause();
      return 'the answer';
    });
    const task = await queueTask(hosts.a, queueOf(hosts.own.installationId));
    await answer.entered;
    expect(await stateOf(hosts.b, task)).toBe('leased');
    const given = await rowsOf(hosts.storage, task);
    expect(given).not.toEqual([]);
    return { ...hosts, worker, tasks, dropped, answer, task, given };
  }

  /** Weft's log of what it was sent for a task, without the answers themselves (COR-1366). */
  const DELIVERIES = 'task-result-delivery:';

  /** Every other stored row of a task: its record and its attempts, which would hold an answer. */
  async function rowsOf(storage: SharedStorage, operationId: string): Promise<string[]> {
    const rows: string[] = [];
    for await (const [key, value] of storage.scan(''))
      if (key.includes(operationId) && !key.startsWith(DELIVERIES))
        rows.push(`${key} ${Buffer.from(value).toString('base64')}`);
    return rows;
  }

  test.each(ENDINGS)('after %s is not accepted, and closes the socket', async (_name, end) => {
    const held = await holding();
    await end(held);
    held.answer.release();
    await held.dropped();
    expect(await stateOf(held.a, held.task)).toBe('leased');
    expect(await rowsOf(held.storage, held.task)).toEqual(held.given);
  });

  test.each(ENDINGS)('that read the pairing before %s loses its write', async (_name, end) => {
    const held = await holding();
    const write = held.a.seams.hold('guarded', 'pairing:');
    held.answer.release();
    await write.entered;
    await end(held);
    write.release();
    await held.dropped();
    expect(await stateOf(held.a, held.task)).toBe('leased');
    expect(await rowsOf(held.storage, held.task)).toEqual(held.given);
  });

  test('that was accepted before access was removed stands', async () => {
    const held = await holding();
    held.answer.release();
    await waitUntil(async () => (await stateOf(held.b, held.task)) === 'terminal');
    await held.b.revoke(held.own.installationId, 'local');
    expect(await held.b.host().server.getTaskResult(held.task)).toMatchObject({
      status: 'terminal',
      resultStatus: 'completed',
    });
  });

  test('that can’t be checked is not written, and the task is delivered again', async () => {
    const warned = spyOn(console, 'warn');
    cleanups.push(() => warned.mockRestore());
    const failed = spyOn(console, 'error').mockImplementation(() => {});
    cleanups.push(() => failed.mockRestore());
    const held = await holding(await pairOfItsOwn());
    const { a, worker, tasks, task } = held;
    a.seams.failReads = true;
    held.answer.release();
    // What Weft says once it has given up on the answer.
    await waitUntil(() => failed.mock.calls.some(([said]) => String(said).includes(task)));
    a.seams.failReads = false;
    expect(await stateOf(a, task)).toBe('leased');
    expect(await rowsOf(held.storage, held.task)).toEqual(held.given);
    expect(await held.storage.get(`${DELIVERIES}${task}`)).toBeNull();
    expect([worker.connected, tasks.sent]).toEqual([true, 1]);

    const realNow = Date.now.bind(Date);
    const now = spyOn(Date, 'now').mockImplementation(() => realNow() + PAST_A_LEASE);
    cleanups.push(() => now.mockRestore());
    a.tick(5_000);
    await waitUntil(async () => (await stateOf(a, task)) === 'terminal');
    expect(tasks.sent).toBe(2);
    expect(await a.host().server.getTaskResult(task)).toMatchObject({ resultStatus: 'completed' });
    // A refusal by name would have made the Worker drop its answer, and say so.
    expect(warned.mock.calls.join('\n')).not.toContain('permanently rejected');
  });
});

describe('an identifier', () => {
  const capitals = (own: Peer): string => own.installationId.toUpperCase();

  test('of a paired Worker is refused to another program at every host, in any letter case', async () => {
    const { a, b, own } = await twoHosts();
    for (const world of [a, b])
      for (const workerId of [own.installationId, capitals(own)])
        await refused(world, { queue: 'default', workerId });
  });

  test('is refused with the same words while the pairing can’t be read', async () => {
    const { b, own } = await twoHosts();
    const claim = { queue: 'default', workerId: own.installationId };
    const words = async () => String(await rejectionOf(program(b, claim).connect()));
    const paired = await words();
    expect(paired).toContain('This Worker cannot register here.');
    b.seams.failReads = true;
    expect(await words()).toBe(paired);

    // The program may try again: one that was refused for this alone gets in.
    const unpaired = { queue: 'default', workerId: crypto.randomUUID() };
    await refused(b, unpaired);
    b.seams.failReads = false;
    using later = program(b, unpaired);
    await later.connect();
    expect(later.connected).toBe(true);
  });

  test('taken before the pairing is given up where the Worker connects, and kept elsewhere', async () => {
    const { a, b } = shared;
    const { scopeId, code } = await a.code('local');
    const own = peer(a, scopeId);
    const early = { queue: 'default', workerId: own.installationId };
    using here = program(a, early);
    using there = program(b, early);
    await here.connect();
    await there.connect();
    await own.pair(code);
    const { worker, tasks } = await connected(a, own);
    await waitUntil(() => !here.connected);
    expect([worker.connected, there.connected]).toEqual([true, true]);

    // It never had the Worker's queue. The Worker's own task waits for the Worker.
    const task = await queueTask(b, queueOf(own.installationId));
    expect(await stateOf(b, task)).toBe('queued');
    a.tick(60_000);
    await waitUntil(async () => (await stateOf(b, task)) === 'terminal');
    expect(tasks.sent).toBe(1);

    await there.disconnect();
    await refused(b, early);
  });

  test('whose program leaves during the check is not registered', async () => {
    const { b } = await twoHosts();
    const workerId = crypto.randomUUID();
    const check = b.seams.hold('read', 'pairing:');
    const caller = program(b, { queue: 'default', workerId, buildId: 'left-too-early' });
    const outcome = rejectionOf(caller.connect());
    await check.entered;
    caller[Symbol.dispose]();
    expect(await outcome).toBeInstanceOf(Error);
    // Its socket closed at the server too, so a later program's registration is after that.
    using next = program(b, { queue: 'default', workerId: 'the-next-program' });
    await next.connect();
    check.release();
    using last = program(b, { queue: 'default', workerId: crypto.randomUUID() });
    await last.connect();
    expect(b.host().server.registry.getWorker(workerId)).toBeUndefined();
    let deployments = '';
    for await (const [key] of b.storage().scan('')) deployments += `${key}\n`;
    expect(deployments).not.toContain('left-too-early');
  });

  test('of a long-poll session is the server’s, never a paired one', async () => {
    const { b, own } = await twoHosts();
    const response = await fetch(`${b.origin()}/v1/worker-sessions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        queue: 'default',
        manifest: {
          manifestVersion: 1,
          protocolVersion: 8,
          sdkVersion: '1',
          runtime: { name: 'bun', version: '1' },
          deployment: { name: 'polls', buildId: 'one-build', artifactDigest: 'x' },
          workflows: {},
          capabilities: {},
        },
      }),
    });
    const text = await response.text();
    expect(response.status, text).toBeLessThan(300);
    expect((JSON.parse(text) as { sessionId: string }).sessionId).not.toBe(own.installationId);
    expect(b.host().server.registry.getWorker(own.installationId)).toBeUndefined();
  });

  test('that isn’t lower case can’t pair, and leaves the code unspent', async () => {
    const { a } = await twoHosts();
    const { scopeId, code } = await a.code('local');
    const own = peer(a, scopeId);
    const lower = own.installationId;
    own.installationId = capitals(own);
    expect(await pluck(own.start(code), 'json')).toEqual(REFUSED);
    expect(await a.record(own.installationId)).toBeUndefined();
    own.installationId = lower;
    await own.pair(code);
  });

  test('stored in capitals can’t connect, is listed, and can be removed', async () => {
    const { a, b, own, storage } = await twoHosts();
    const key = `${ROWS}pairing:`;
    const planted = capitals(own);
    await storage.put(`${key}${planted}`, (await storage.get(`${key}${own.installationId}`))!);
    await changeRow(storage, `${key}${planted}`, ({ record }) => {
      record['installationId'] = planted;
    });
    await storage.delete(`${key}${own.installationId}`);
    own.installationId = planted;
    await refused(a, itself(own));

    const listed = await b.list('local');
    expect(listed.find(({ installationId }) => installationId === planted)).toMatchObject({
      state: 'active',
    });
    expect(await pluck(b.revoke(planted, 'local'), 'fault')).toBeUndefined();
    expect(await pluck(pluck(b.record(planted), 'record'), 'state')).toBe('revoked');
  });
});

describe('presence', () => {
  const connections = [
    { id: 'openai', provider: 'openai', billing: 'api-key', models: ['kept-model'] },
  ];

  /** A Worker connected to A, whose row is stored. */
  async function present(pair?: Pair) {
    const hosts = await twoHosts(pair);
    const held = await connected(hosts.a, hosts.own);
    await waitUntil(async () => (await presenceRow(hosts.a, hosts.own)) !== undefined);
    return { ...hosts, ...held };
  }

  test('The holder’s lease is live: connected at the other host, with the connections', async () => {
    const { a, b, own } = await present();
    expect(await presenceRow(b, own)).toMatchObject({ version: 2, holder: processOf(a) });
    const elsewhere = await presenceOf(b, own);
    expect(elsewhere).toEqual({ state: 'connected', connections, lastSeenAt: expect.any(Number) });
    expect(await presenceOf(a, own)).toEqual(elsewhere);

    await b.revoke(own.installationId, 'local');
    const workers = await b.list('local');
    const listed = workers.find(({ installationId }) => installationId === own.installationId);
    expect(listed).toMatchObject({ state: 'revoked' });
    expect(listed).not.toHaveProperty('presence');
  });

  test('The session ended: offline, and the row names no holder', async () => {
    const { b, own, worker } = await present();
    await worker.disconnect();
    await waitUntil(async () => !Object.hasOwn((await presenceRow(b, own))!, 'holder'));
    expect(await presenceOf(b, own)).toMatchObject({ state: 'offline', connections });
  });

  test('A closed normally: offline', async () => {
    const { a, b, own } = await present(await pairOfItsOwn());
    await a.close();
    expect(await presenceRow(b, own)).not.toHaveProperty('holder');
    expect(await presenceOf(b, own)).toMatchObject({ state: 'offline', connections });
  });

  test('A was killed: connected until its lease lapses, then offline', async () => {
    const { a, b, own } = await present();
    // A stays as it is, and only B's time passes, which is all B can tell of a host that died.
    expect(await presenceOf(b, own)).toMatchObject({ state: 'connected' });
    b.clock.advance(PAST_A_LEASE);
    expect(await presenceRow(b, own)).toMatchObject({ holder: processOf(a) });
    expect(await presenceOf(b, own)).toMatchObject({ state: 'offline', connections });
  });

  test('A stopped renewing but still runs: offline until it renews', async () => {
    const { a, b, own } = await present(await pairOfItsOwn());
    b.clock.advance(PAST_A_LEASE);
    expect(await presenceOf(b, own)).toMatchObject({ state: 'offline' });
    a.clock.advance(PAST_A_LEASE);
    a.tick(10_000);
    await waitUntil(async () => (await presenceOf(b, own))?.state === 'connected');
  });

  test('The Worker moved from A to B, and A’s end is written late: connected', async () => {
    const { a, b, own, storage, worker } = await present(await pairOfItsOwn());
    const end = a.seams.hold('commit', 'presence:');
    await worker.disconnect();
    await end.entered;
    const there = await movedTo(b, storage, own);
    await connected(b, there);
    await waitUntil(async () => (await presenceRow(b, own))?.['holder'] === processOf(b));
    const moved = await presenceRow(b, own);
    end.release();
    // A waits for the writes it owes before it stops.
    await a.close();
    expect(await presenceRow(b, own)).toEqual(moved);
    expect(await presenceOf(b, own)).toMatchObject({ state: 'connected' });
  });

  test('The write of the end failed: connected until A’s lease ends', async () => {
    const { a, b, own, worker } = await present();
    a.seams.failWrites = true;
    await worker.disconnect();
    await waitUntil(async () => (await presenceOf(a, own))?.state === 'offline');
    expect(await presenceOf(b, own)).toMatchObject({ state: 'connected' });
    const task = await queueTask(b, queueOf(own.installationId));
    expect(await stateOf(b, task)).toBe('queued');
    b.clock.advance(PAST_A_LEASE);
    expect(await presenceOf(b, own)).toMatchObject({ state: 'offline' });
  });

  test('The lease can’t be read: offline', async () => {
    const { b, own } = await present();
    b.seams.failLeases = true;
    expect(await presenceOf(b, own)).toMatchObject({ state: 'offline', connections });
    b.seams.failLeases = false;
    expect(await presenceOf(b, own)).toMatchObject({ state: 'connected' });
  });

  test('A version 1 row: its last-seen time and connections, offline', async () => {
    const { b, own, storage } = await twoHosts();
    const announced = announcement(own.destination().scopeId, ['kept-model']).interborough;
    const row = { version: 1, lastSeenAt: 7, connections: announced.connections };
    await storage.put(
      `${ROWS}presence:${own.installationId}`,
      new TextEncoder().encode(JSON.stringify(row)),
    );
    expect(await presenceOf(b, own)).toEqual({ state: 'offline', lastSeenAt: 7, connections });
  });

  test('A host that doesn’t know a row’s version skips it and says so', async () => {
    const { b, own, storage } = await present();
    const key = `${ROWS}presence:${own.installationId}`;
    const row = await presenceRow(b, own);
    // An older host meets version 2 this way, as this one meets version 3.
    expect(row).toMatchObject({ version: 2 });
    await storage.put(key, new TextEncoder().encode(JSON.stringify({ ...row, version: 3 })));
    const warned = spyOn(console, 'warn').mockImplementation(() => {});
    cleanups.push(() => warned.mockRestore());
    expect(await presenceOf(b, own)).toEqual({ state: 'offline', connections: [] });
    expect(warned.mock.calls.join('\n')).toContain(
      `Worker presence skipped a damaged row for ${own.installationId}.`,
    );
  });

  // The table's last row, memory storage, is in `worker-presence-rules.test.ts`: the real host's
  // Bureau refuses to start over a storage that doesn't outlive the process.
});
