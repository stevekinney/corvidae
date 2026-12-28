/**
 * COR-3273: the rules of `createWorkerPresence` that the real host never reaches by itself, because
 * another check answers first. Each is what holds if that other one is ever wrong.
 */
import { principalFromApiKey, principalFromJwtClaims } from '@lostgradient/backchannel';
import { MemoryStorage, type Storage } from '@lostgradient/storage';
import type { WeftServer, WorkerAdmissionRequest } from '@lostgradient/weft';
import { describe, expect, test } from 'bun:test';

import { deploymentOf, queueOf } from './worker-presence.test-support.ts';
import { createWorkerPresence } from './worker-presence.ts';

const PREFIX = 'presence:';
const [OWN, OTHER] = [
  'aaaaaaaa-0000-4000-8000-000000000001',
  'aaaaaaaa-0000-4000-8000-000000000002',
];

/** Presence over an empty store, with a registry that knows nobody and a clock a test sets. */
function presenceOver(storage: Storage = new MemoryStorage()) {
  const clock = { time: 1000 };
  const registry = {
    getWorker: () => undefined,
    getWorkerSummaries: () => [],
  } as unknown as WeftServer['registry'];
  const presence = createWorkerPresence({
    storage,
    now: () => clock.time,
    rowPrefix: PREFIX,
    registry: () => registry,
  });
  return { presence, clock, storage };
}

const paired = (installationId: string) =>
  principalFromApiKey({ subject: queueOf(installationId), scopes: ['workers:write'] });
const ordinary = principalFromApiKey({ subject: 'someone', scopes: ['workers:write'] });
/** Someone whose name for themselves is a Worker's queue, proved by another method than its key. */
const namesake = principalFromJwtClaims({ sub: queueOf(OWN), scope: 'workers:write' });

describe('the queue check', () => {
  const allowed = (principal: typeof ordinary, queue: string) =>
    presenceOver().presence.authorizeTaskQueue({
      principal,
      queue,
      workerId: OWN,
      transport: 'websocket',
    });

  test('a Worker’s queue takes that Worker alone', () => {
    expect(allowed(paired(OWN), queueOf(OWN))).toBe(true);
    for (const principal of [paired(OTHER), ordinary, namesake])
      expect(allowed(principal, queueOf(OWN))).toBe(false);
  });

  test('an ordinary queue takes no paired Worker, nor anyone with the name of one', () => {
    expect(allowed(ordinary, 'default')).toBe(true);
    for (const principal of [paired(OWN), namesake])
      expect(allowed(principal, 'default')).toBe(false);
  });
});

describe('the registration check', () => {
  const { presence } = presenceOver();
  presence.reserve(OWN.toUpperCase());

  function admitted(
    request: Partial<WorkerAdmissionRequest>,
    name: string,
    build: { buildId?: string; artifactDigest?: string } = {},
  ): boolean {
    const deployment = { name, buildId: '0.0.0', artifactDigest: 'sha256:0', ...build };
    const manifest = { deployment } as WorkerAdmissionRequest['manifest'];
    const itself: WorkerAdmissionRequest = {
      principal: paired(OWN),
      queue: queueOf(OWN),
      workerId: OWN,
      manifest,
      transport: 'websocket',
    };
    return presence.workerAdmissionPolicy({ ...itself, ...request }).status === 'accepted';
  }

  test('on a Worker’s queue: itself, by its key, as itself, over WebSocket, in its deployment', () => {
    const own = deploymentOf(OWN);
    expect(admitted({}, own)).toBe(true);
    for (const principal of [paired(OTHER), ordinary, namesake, undefined])
      expect(admitted({ principal }, own)).toBe(false);
    expect(admitted({ workerId: OTHER }, own)).toBe(false);
    expect(admitted({ transport: 'long-poll' }, own)).toBe(false);
    for (const deployment of [deploymentOf(OTHER), own.toUpperCase(), 'corvidae-personal-worker'])
      expect(admitted({}, deployment)).toBe(false);
  });

  test('on a Worker’s queue: a build that is plain text of at most 256 characters', () => {
    const own = deploymentOf(OWN);
    expect(admitted({}, own, { buildId: 'b'.repeat(256) })).toBe(true);
    // A line break, a control, a direction override, too long, and nothing at all.
    for (const words of ['a\nb', 'a\u0000b', 'a\u202Eb', 'b'.repeat(257), ''])
      for (const build of [{ buildId: words }, { artifactDigest: words }])
        expect(admitted({}, own, build)).toBe(false);
  });

  test('on another queue: nobody paired, no identifier of one and no deployment of one', () => {
    const other = { principal: ordinary, queue: 'default', workerId: 'anyone' };
    expect(admitted(other, 'corvidae-personal-worker')).toBe(true);
    expect(admitted({ ...other, principal: undefined }, 'corvidae-personal-worker')).toBe(true);
    for (const principal of [paired(OTHER), namesake])
      expect(admitted({ ...other, principal }, 'other')).toBe(false);
    expect(admitted({ ...other, workerId: OWN }, 'other')).toBe(false);
    for (const deployment of [deploymentOf(OWN), deploymentOf(OTHER).toUpperCase()])
      expect(admitted(other, deployment)).toBe(false);
  });
});

describe('the sockets', () => {
  test('one that proved its key and has not registered is not connected', async () => {
    const { presence, storage } = presenceOver();
    const { admit, watch } = presence.attempt(OWN);
    expect(admit('scope')).toBeString();
    watch.opened(() => {});
    const before = await presence.read();
    expect(before(OWN)).toEqual({ state: 'offline', connections: [] });
    watch.closed();
    await presence.close();
    // It was never seen, so nothing says when it was.
    expect(await storage.get(`${PREFIX}${OWN}`)).toBeNull();
  });

  test('an ordinary Worker that registers a paired one’s identifier is dropped, in any letter case', () => {
    const { presence } = presenceOver();
    presence.reserve(OWN);
    const closed: string[] = [];
    for (const workerId of [OWN.toUpperCase(), OTHER]) {
      const watch = presence.ordinaryWatch();
      watch.opened(() => closed.push(workerId));
      watch.registered(workerId);
    }
    expect(closed).toEqual([OWN.toUpperCase()]);
    // The other one took its identifier before a Worker paired with it.
    presence.reserve(OTHER);
    expect(closed).toEqual([OWN.toUpperCase(), OTHER]);
  });

  test('a stop closes them, and waits until when each was last seen is stored', async () => {
    const storage = new MemoryStorage();
    const { presence, clock } = presenceOver(storage);
    const { admit, watch } = presence.attempt(OWN);
    admit('scope');
    let closed = 0;
    watch.opened(() => (closed += 1));
    watch.registered(OWN);
    clock.time = 2000;
    await presence.close();
    expect(closed).toBe(1);
    const row = await storage.get(`${PREFIX}${OWN}`);
    expect(JSON.parse(new TextDecoder().decode(row!))).toMatchObject({ lastSeenAt: 2000 });
    // A Worker that arrives while the host stops is let in no more.
    expect(presence.attempt(OWN).admit('scope')).toBeUndefined();
  });
});
