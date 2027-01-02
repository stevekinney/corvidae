/**
 * COR-3273, COR-3679: the rules of a paired Worker's access and presence that the real host never
 * reaches by itself, because another check answers first. Each is what holds if that other one is
 * ever wrong.
 */
import { principalFromApiKey, principalFromJwtClaims } from '@lostgradient/backchannel';
import { MemoryStorage, type Storage } from '@lostgradient/storage';
import { waitUntil } from '@lostgradient/testing/wait-until';
import type { WeftServer, WorkerAdmissionRequest } from '@lostgradient/weft';
import { describe, expect, test } from 'bun:test';

import {
  authorizeTaskQueue,
  createWorkerAccess,
  principalOfAdmission,
  type WorkerAdmission,
} from './worker-access.ts';
import { pairingKey } from './worker-enrollment.ts';
import { deploymentOf, queueOf } from './worker-presence.test-support.ts';
import { createWorkerPresence } from './worker-presence.ts';

const PREFIX = 'presence:';
const [OWN, OTHER] = [
  'aaaaaaaa-0000-4000-8000-000000000001',
  'aaaaaaaa-0000-4000-8000-000000000002',
];
const KEY = 'bbbbbbbb-0000-4000-8000-000000000001';

const admission = (installationId: string, changed: Partial<WorkerAdmission> = {}) => ({
  installationId,
  generation: 2,
  keyId: KEY,
  ...changed,
});
const paired = (installationId: string, changed?: Partial<WorkerAdmission>) =>
  principalOfAdmission(admission(installationId, changed));
const ordinary = principalFromApiKey({ subject: 'someone', scopes: ['workers:write'] });
/** Someone whose name for themselves is a Worker's, proved by another method than its key. */
const namesakes = [queueOf(OWN), paired(OWN).subject].map((sub) =>
  principalFromJwtClaims({ sub, scope: 'workers:write' }),
);
/** An API key named after a Worker's queue, which says nothing about a pairing. */
const unproved = principalFromApiKey({ subject: queueOf(OWN), scopes: ['workers:write'] });

/** A stored pairing of generation 2, in `state`. */
function pairingOf(installationId: string, state: 'active' | 'revoked' = 'active'): Uint8Array {
  const member = { owner: 'team:admin', actorId: 'admin' };
  return new TextEncoder().encode(
    JSON.stringify({
      version: 1,
      record: {
        version: 1,
        scopeId: OTHER,
        installationId,
        origin: 'http://127.0.0.1:4000',
        attemptId: OTHER,
        ownerId: OTHER,
        keyId: KEY,
        generation: 2,
        state,
      },
      keyDigest: '',
      responsible: member,
      label: 'laptop',
      startedAt: 1,
      updatedAt: 1,
    }),
  );
}

describe('the queue check', () => {
  const allowed = (principal: typeof ordinary, queue: string) =>
    authorizeTaskQueue({ principal, queue, workerId: OWN, transport: 'websocket' });

  test('a Worker’s queue takes that Worker alone', () => {
    expect(allowed(paired(OWN), queueOf(OWN))).toBe(true);
    for (const principal of [paired(OTHER), ordinary, unproved, ...namesakes])
      expect(allowed(principal, queueOf(OWN))).toBe(false);
  });

  test('an ordinary queue takes no paired Worker, nor anyone with the name of one', () => {
    expect(allowed(ordinary, 'default')).toBe(true);
    for (const principal of [paired(OWN), unproved, ...namesakes])
      expect(allowed(principal, 'default')).toBe(false);
  });
});

describe('the registration check', () => {
  async function admitted(
    request: Partial<WorkerAdmissionRequest>,
    name: string,
    build: { buildId?: string; artifactDigest?: string } = {},
    row: Uint8Array | undefined = pairingOf(OWN),
  ): Promise<boolean> {
    const storage = new MemoryStorage();
    if (row !== undefined) await storage.put(pairingKey(OWN), row);
    const deployment = { name, buildId: '0.0.0', artifactDigest: 'sha256:0', ...build };
    const manifest = { deployment } as WorkerAdmissionRequest['manifest'];
    const itself: WorkerAdmissionRequest = {
      principal: paired(OWN),
      queue: queueOf(OWN),
      workerId: OWN,
      manifest,
      transport: 'websocket',
    };
    const { workerAdmissionPolicy } = createWorkerAccess(storage);
    const { status } = await workerAdmissionPolicy({ ...itself, ...request });
    return status === 'accepted';
  }

  test('on a Worker’s queue: itself, by its key, as itself, over WebSocket, in its deployment', async () => {
    const own = deploymentOf(OWN);
    expect(await admitted({}, own)).toBe(true);
    for (const principal of [paired(OTHER), ordinary, unproved, ...namesakes, undefined])
      expect(await admitted({ principal }, own)).toBe(false);
    expect(await admitted({ workerId: OTHER }, own)).toBe(false);
    expect(await admitted({ transport: 'long-poll' }, own)).toBe(false);
    for (const deployment of [deploymentOf(OTHER), own.toUpperCase(), 'corvidae-personal-worker'])
      expect(await admitted({}, deployment)).toBe(false);
  });

  test('on a Worker’s queue: by the pairing that is stored now', async () => {
    const own = deploymentOf(OWN);
    expect(await admitted({}, own, {}, pairingOf(OWN, 'revoked'))).toBe(false);
    expect(await admitted({}, own, {}, new Uint8Array())).toBe(false);
    for (const changed of [{ generation: 1 }, { keyId: OTHER }])
      expect(await admitted({ principal: paired(OWN, changed) }, own)).toBe(false);
  });

  test('on a Worker’s queue: a build that is plain text of at most 256 characters', async () => {
    const own = deploymentOf(OWN);
    expect(await admitted({}, own, { buildId: 'b'.repeat(256) })).toBe(true);
    // A line break, a control, a direction override, too long, and nothing at all.
    for (const words of ['a\nb', 'a\u0000b', 'a\u202Eb', 'b'.repeat(257), ''])
      for (const build of [{ buildId: words }, { artifactDigest: words }])
        expect(await admitted({}, own, build)).toBe(false);
  });

  test('on another queue: nobody paired, no identifier of one and no deployment of one', async () => {
    const other = { principal: ordinary, queue: 'default', workerId: 'anyone' };
    expect(await admitted(other, 'corvidae-personal-worker')).toBe(true);
    expect(await admitted({ ...other, principal: undefined }, 'corvidae-personal-worker')).toBe(
      true,
    );
    for (const principal of [paired(OTHER), unproved, ...namesakes])
      expect(await admitted({ ...other, principal }, 'other')).toBe(false);
    for (const deployment of [deploymentOf(OWN), deploymentOf(OTHER).toUpperCase()])
      expect(await admitted(other, deployment)).toBe(false);
    // Any row keeps the identifier: a pairing that ended, and one that nobody can read.
    for (const row of [pairingOf(OWN), pairingOf(OWN, 'revoked'), new Uint8Array()])
      for (const workerId of [OWN, OWN.toUpperCase()])
        expect(await admitted({ ...other, workerId }, 'other', {}, row)).toBe(false);
    expect(await admitted({ ...other, workerId: OTHER }, 'other')).toBe(true);
  });
});

/** Which processes run, by their leases. A process named in `failing` cannot be looked up. */
function leases(processId: string | undefined, running = new Set<string>(), failing?: string) {
  return () => ({
    processId,
    isLive: async (candidate: string) => {
      if (candidate === failing) throw new Error('The planted read failure.');
      return running.has(candidate);
    },
  });
}

/** Presence over an empty store, with a registry that knows nobody and a clock a test sets. */
function presenceOver(
  storage: Storage = new MemoryStorage(),
  processLease: ReturnType<typeof leases> = leases('this-process'),
) {
  const clock = { time: 1000 };
  const registry = {
    getWorker: () => undefined,
    getWorkerSummaries: () => [],
    workerDrainStartedAt: () => undefined,
  } as unknown as WeftServer['registry'];
  const presence = createWorkerPresence({
    storage,
    now: () => clock.time,
    rowPrefix: PREFIX,
    registry: () => registry,
    processLease,
  });
  return { presence, clock, storage };
}

type Presence = ReturnType<typeof presenceOver>['presence'];

const letIn = { scopeId: 'scope', ...admission(OWN) };

/** A socket that proved its key and registered. */
function session(presence: Presence, changed: Partial<WorkerAdmission> = {}) {
  const { admit, watch } = presence.attempt(OWN);
  const held = { closed: 0, relayKey: admit({ ...letIn, ...changed }), watch };
  watch.opened(() => (held.closed += 1));
  if (held.relayKey !== undefined) watch.registered(OWN);
  return held;
}

async function stored(storage: Storage): Promise<Record<string, unknown> | undefined> {
  const row = await storage.get(`${PREFIX}${OWN}`);
  return row === null
    ? undefined
    : (JSON.parse(new TextDecoder().decode(row)) as Record<string, unknown>);
}

describe('the sockets', () => {
  test('one that proved its key and has not registered is not connected', async () => {
    const { presence, storage } = presenceOver();
    const { admit, watch } = presence.attempt(OWN);
    expect(admit(letIn)).toBeString();
    watch.opened(() => {});
    const before = await presence.read();
    expect(before(OWN)).toEqual({ state: 'offline', connections: [] });
    watch.closed();
    await presence.close();
    // It was never seen, so nothing says when it was.
    expect(await stored(storage)).toBeUndefined();
  });

  test('an ordinary Worker with the identifier of a paired one here is dropped, in any letter case', () => {
    const { presence } = presenceOver();
    const closed: string[] = [];
    const ordinaryWorker = (workerId: string) => {
      const watch = presence.ordinaryWatch();
      watch.opened(() => closed.push(workerId));
      watch.registered(workerId);
    };
    // One that took it before the Worker connected, and one whose registration is heard of after.
    ordinaryWorker(OWN.toUpperCase());
    ordinaryWorker(OTHER);
    expect(closed).toEqual([]);
    presence.attempt(OWN).admit(letIn);
    expect(closed).toEqual([OWN.toUpperCase()]);
    ordinaryWorker(OWN);
    expect(closed).toEqual([OWN.toUpperCase(), OWN]);
  });

  test('each has a relay key of its own, which names its pairing until it closes', () => {
    const { presence } = presenceOver();
    const [first, second] = [session(presence), session(presence)];
    expect(first.relayKey).not.toBe(second.relayKey);
    expect(presence.principalOf(first.relayKey!)?.subject).toBe(paired(OWN).subject);
    first.watch.closed();
    expect(presence.principalOf(first.relayKey!)).toBeNull();
    expect(presence.principalOf(second.relayKey!)?.subject).toBe(paired(OWN).subject);
  });

  test('a later pairing ends the sessions of an earlier one, and an earlier one is let in no more', () => {
    const { presence } = presenceOver();
    const early = session(presence);
    const late = session(presence, { generation: 3, keyId: OTHER });
    expect([early.closed, late.closed]).toEqual([1, 0]);
    expect(session(presence).relayKey).toBeUndefined();
    expect(late.closed).toBe(0);
  });

  test('a stop closes them, and waits until when each was last seen is stored', async () => {
    const { presence, clock, storage } = presenceOver();
    const { watch, ...held } = session(presence);
    watch.opened(() => (held.closed += 1));
    clock.time = 2000;
    await presence.close();
    expect(held.closed).toBe(1);
    expect(await stored(storage)).toEqual({ version: 2, lastSeenAt: 2000, connections: [] });
    // A Worker that arrives while the host stops is let in no more.
    expect(presence.attempt(OWN).admit(letIn)).toBeUndefined();
  });
});

describe('the row', () => {
  test('a session that closes after the one that replaced it ends nothing', async () => {
    const { presence, clock, storage } = presenceOver();
    const first = session(presence);
    clock.time = 2000;
    session(presence);
    clock.time = 3000;
    first.watch.closed();
    const read = await presence.read();
    expect(read(OWN)).toMatchObject({ state: 'connected', lastSeenAt: 2000 });
    await waitUntil(async () => {
      const row = await stored(storage);
      return row?.['lastSeenAt'] === 2000;
    });
    expect(await stored(storage)).toMatchObject({ holder: 'this-process' });
  });

  test('a beginning that loses to another host’s leaves that one', async () => {
    const storage = new MemoryStorage();
    const write = storage.conditionalBatch.bind(storage);
    const theirs = { version: 2, lastSeenAt: 5, connections: [], holder: 'another-process' };
    storage.conditionalBatch = async (...batch) => {
      storage.conditionalBatch = write;
      await storage.put(`${PREFIX}${OWN}`, new TextEncoder().encode(JSON.stringify(theirs)));
      return write(...batch);
    };
    const { presence } = presenceOver(storage);
    session(presence);
    await presence.close();
    expect(await stored(storage)).toEqual(theirs);
  });

  test('without a process ID no holder is written, and an end still is', async () => {
    const { presence, clock, storage } = presenceOver(undefined, leases(undefined));
    session(presence);
    await waitUntil(async () => (await stored(storage)) !== undefined);
    expect(await stored(storage)).toEqual({ version: 2, lastSeenAt: 1000, connections: [] });
    clock.time = 2000;
    await presence.close();
    expect(await stored(storage)).toEqual({ version: 2, lastSeenAt: 2000, connections: [] });
  });

  test('a holder counts while its process runs, and never when that cannot be told', async () => {
    const storage = new MemoryStorage();
    const { presence } = presenceOver(storage, leases('there'));
    session(presence);
    await waitUntil(async () => (await stored(storage)) !== undefined);
    const seenBy = async (processLease: ReturnType<typeof leases>) => {
      const read = await presenceOver(storage, processLease).presence.read();
      return read(OWN).state;
    };
    expect(await seenBy(leases('here', new Set(['there'])))).toBe('connected');
    expect(await seenBy(leases('here'))).toBe('offline');
    expect(await seenBy(leases('here', new Set(['there']), 'there'))).toBe('offline');
    // A row that names this very process, which holds no session.
    expect(await seenBy(leases('there', new Set(['there'])))).toBe('offline');
    await presence.close();
  });
});
