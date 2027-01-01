/**
 * COR-3247: enrolling and revoking a customer-owned Worker. One `describe` per acceptance criterion,
 * and one test per row of the outcome, fixed-answer, await-gap and malformed-input tables, titled
 * with the row's first cell.
 */
import { principalFromApiKey } from '@lostgradient/backchannel';
import {
  parseWorkerPairingCommand,
  type WorkerActivityAttempt,
  type WorkerEngineAdapter,
} from '@lostgradient/backchannel/worker-contracts';
import { oidc } from '@lostgradient/credentials/providers';
import { createManualRuntimeServices } from '@lostgradient/lifecycle';
import { MemoryStorage } from '@lostgradient/storage';
import { rejectionOf } from '@lostgradient/testing/promise-outcome';
import { waitUntil } from '@lostgradient/testing/wait-until';
import { RemoteWorker } from '@lostgradient/weft';
import { createWorkerHost, type WorkerControlLink } from '@lostgradient/worker-host';
import { afterAll, beforeAll, describe, expect, spyOn, test } from 'bun:test';

import type { AuditRecord } from '~/src/lib/bureau-audit.ts';
import { describeRecord, NO_LOOKUPS } from '~/src/routes/audit/audit-events.ts';
import {
  closeHostedFixtures,
  PUBLIC_ORIGIN,
  startHostedHost,
} from './hosted-access.test-support.ts';
import type { SharedBrowserSignInOptions } from './shared-browser-sign-in.ts';
import {
  createHostWorkerEnrollment,
  workerEnrollmentOperations,
} from './worker-enrollment-operations.ts';
import {
  barrier,
  createWorld,
  installation,
  loseStanding,
  machine,
  newKey,
  paired,
  peer,
  pluck,
  proof,
  PROVIDER_MARKER,
  REFUSED,
  ROWS,
  SECRET_MARKER,
  stateOf,
  type World,
  type WorldOptions,
} from './worker-enrollment.test-support.ts';
import { createWorkerEnrollment } from './worker-enrollment.ts';
import { INSTALLS, pairedPeer, queueOf, upgradeAnswer } from './worker-presence.test-support.ts';
import { provisionA2aKey } from './workspace-home.test-support.ts';

const FIVE_MINUTES = 5 * 60 * 1000;
const DAY = 24 * 60 * 60 * 1000;

/** One host for the tests of a `describe`, each with its own installation. */
function shared(options: WorldOptions = {}): () => World {
  let world: World | undefined;
  beforeAll(async () => {
    world = await createWorld(options);
  });
  afterAll(async () => {
    await world?.close();
  });
  return () => world!;
}

/** Waits for a request to reach a barrier, and fails if it finishes without doing so. */
async function reached(gate: ReturnType<typeof barrier>, pending: Promise<unknown>): Promise<void> {
  await Promise.race([
    gate.entered,
    pending.then(() => {
      throw new Error('The request finished without reaching the barrier.');
    }),
  ]);
}

const notFound = (answer: { status: number }) => expect(answer.status).toBe(404);

/** The code is still good: a new installation pairs with it. */
async function unspent(world: World, scopeId: string, code: string): Promise<void> {
  const next = peer(world, scopeId);
  expect(await pluck(next.start(code), 'json')).toEqual({ ok: true });
}

describe('AC1 the operations on the host catalog', () => {
  const world = shared();

  test('`create` answers a code and the host’s own loopback origin, whatever `Host` says', async () => {
    const created = await world().operation(
      'admin',
      'pairing.create',
      { label: 'laptop' },
      { host: `localhost:${world().port()}` },
    );
    expect(created.fault).toBeUndefined();
    const result = created.result as Record<string, unknown>;
    expect(Object.keys(result).toSorted()).toEqual([
      'code',
      'codeId',
      'expiresAt',
      'origin',
      'scopeId',
    ]);
    expect(result['origin']).toBe(world().origin());
    expect(result['expiresAt']).toBeGreaterThan(world().clock.now() + FIVE_MINUTES - 60_000);
    expect(result['expiresAt']).toBeLessThanOrEqual(world().clock.now() + FIVE_MINUTES);
  });

  test.each([
    ['list', { all: true }],
    ['pairing.create', {}],
    ['pairing.create', { label: 'laptop', scope: 'other' }],
    ['pairing.cancel', { codeId: crypto.randomUUID(), owner: 'team:bob' }],
    ['revoke', { installationId: crypto.randomUUID(), role: 'administrator' }],
    ['revoke', { installationId: 'not-a-uuid' }],
  ])('`%s` refuses inputs it does not name (%#)', async (name, params) => {
    const answered = await world().operation('admin', name, params);
    expect(answered.fault).toBe('InvalidParams');
  });

  test('the three writes need `settings:write`, and `list` does not', async () => {
    await using limited = await createWorld({
      apiPrincipal: () => ({ subject: 'anonymous:local', scopes: new Set() }),
    });
    for (const [name, params] of [
      ['pairing.create', { label: 'laptop' }],
      ['pairing.cancel', { codeId: crypto.randomUUID() }],
      ['revoke', { installationId: crypto.randomUUID() }],
    ] as const) {
      expect(await pluck(limited.operation('admin', name, params), 'fault')).toBe('Forbidden');
    }
    expect(await limited.list()).toEqual([]);
    expect(limited.seams.writes).toBe(0);
  });

  test('a one-person home’s local owner issues a code and pairs', async () => {
    await using solo = await createWorld({ solo: true });
    const { installationId } = await paired(solo, 'local');
    expect(await solo.list('local')).toMatchObject([{ installationId, state: 'active' }]);
  });
});

describe('AC2 only a current administrator', () => {
  const world = shared();
  const writes = [
    ['list', {}],
    ['pairing.create', { label: 'laptop' }],
    ['pairing.get', { codeId: crypto.randomUUID() }],
    ['pairing.cancel', { codeId: crypto.randomUUID() }],
    ['revoke', { installationId: crypto.randomUUID() }],
  ] as const;

  test('Member, service actor or no-workspace principal calls any `interborough.workers.*` operation', async () => {
    await world().code();
    const before = { reads: world().seams.reads, writes: world().seams.writes };
    for (const actor of ['bob', 'robot']) {
      for (const [name, params] of writes) {
        const answered = await world().operation(actor, name, params);
        expect(answered.fault, `${actor} ${name}`).toBe('Forbidden');
      }
    }
    // A principal with no workspace never reaches a real host's catalog, so the operations are
    // asked directly.
    const principal = {
      ...principalFromApiKey({ subject: 'nobody', scopes: [] }),
      method: 'api-key' as const,
    };
    const operations = workerEnrollmentOperations(() => {
      throw new Error('Nothing may be read for a principal with no workspace.');
    });
    expect(operations).toHaveLength(5);
    for (const operation of operations) {
      const invoked = (async () =>
        (operation.invoke as (call: object) => unknown)({ input: {}, principal }))();
      expect(await rejectionOf(invoked)).toMatchObject({ code: 'Forbidden' });
    }
    expect({ reads: world().seams.reads, writes: world().seams.writes }).toEqual(before);
  });

  test('no machine body can name a member, owner, scope or role', async () => {
    const { scopeId } = await world().code();
    const client = peer(world(), scopeId);
    for (const field of ['ownerId', 'owner', 'principalId', 'role', 'actorId']) {
      const body = { ...client.destination(), [field]: 'team:admin' };
      expect(await pluck(machine(world(), 'generation', body), 'status'), field).toBe(400);
      const command = {
        version: 1,
        ...body,
        kind: 'start',
        attemptId: client.attemptId,
        previousGeneration: 0,
      };
      expect(
        await pluck(machine(world(), 'command', { command }, proof(client.key)), 'status'),
      ).toBe(400);
    }
    expect(await world().list()).toEqual([]);
  });
});

describe('AC3 a code and an enrollment create exactly one grant', () => {
  const world = shared();

  test('Valid pairing', async () => {
    const before = await world().grants();
    const { scopeId, worker, installationId } = await paired(world());
    expect(await world().grants()).toBe(before + 1);
    const row = (await world().record(installationId))!;
    expect(row.record).toMatchObject({
      state: 'active',
      generation: 1,
      scopeId,
      origin: world().origin(),
    });
    expect(row.responsible).toEqual({ owner: 'team:admin', actorId: 'admin' });
    expect(await world().rows('scope')).toHaveLength(1);
    expect(await pluck(worker.binding.open(), 'ok')).toBe(true);
    expect(await world().list()).toContainEqual(
      expect.objectContaining({ installationId, state: 'active', generation: 1 }),
    );
  });

  test('`observe` before `start`', async () => {
    const { scopeId } = await world().code();
    const client = peer(world(), scopeId);
    notFound(await client.observe());
    expect(await world().record(client.installationId)).toBeUndefined();
  });

  test('Reused code (second `start`, raced or later)', async () => {
    const { scopeId, code } = await world().code();
    const first = peer(world(), scopeId);
    const second = peer(world(), scopeId);
    const raced = await Promise.all([first.start(code), second.start(code)]);
    const oks = raced.map((answer) => String(answer.json?.['ok']));
    expect(oks.toSorted((left, right) => left.localeCompare(right))).toEqual(['false', 'true']);
    expect(raced.find((answer) => answer.json?.['ok'] === false)!.json).toEqual({
      ok: false,
      reason: 'code_used',
    });
    const third = peer(world(), scopeId);
    expect(await pluck(third.start(code), 'json')).toEqual({ ok: false, reason: 'code_used' });
    expect(await world().record(third.installationId)).toBeUndefined();
    const records = await Promise.all(
      [first, second].map((client) => world().record(client.installationId)),
    );
    expect(records.filter(Boolean)).toHaveLength(1);
  });

  test('Expired code, up to 24 hours after expiry', async () => {
    const { scopeId, code } = await world().code();
    const client = peer(world(), scopeId);
    const expired = { ok: false, reason: 'code_expired' };
    world().clock.advance(FIVE_MINUTES);
    expect(await pluck(client.start(code), 'json')).toEqual(expired);
    world().clock.advance(DAY - 60_000);
    expect(await pluck(client.start(code), 'json')).toEqual(expired);
    expect(await world().record(client.installationId)).toBeUndefined();
  });

  test('Code more than 24 hours past expiry, used or not', async () => {
    const used = await world().code();
    await peer(world(), used.scopeId).pair(used.code);
    const fresh = await world().code();
    const unknown = { ok: false, reason: 'code_unknown' };
    world().clock.advance(FIVE_MINUTES + DAY + 1000);
    const client = peer(world(), fresh.scopeId);
    expect(await pluck(client.start(fresh.code), 'json')).toEqual(unknown);
    expect(await pluck(client.start(used.code), 'json')).toEqual(unknown);
    expect(await world().record(client.installationId)).toBeUndefined();
    // A later write removes the rows.
    await world().code();
    expect(await world().rows('code:')).toHaveLength(1);
    expect(
      await pluck(world().operation('admin', 'pairing.cancel', { codeId: fresh.codeId }), 'fault'),
    ).toBe('NotFound');
  });

  test('Cancelled code, unknown code, or a code from a host with other storage', async () => {
    const cancelled = await world().code();
    const answered = await world().operation('admin', 'pairing.cancel', {
      codeId: cancelled.codeId,
    });
    expect(answered.fault).toBeUndefined();
    await using elsewhere = await createWorld();
    const foreign = await elsewhere.code();
    const client = peer(world(), cancelled.scopeId);
    const unknown = { ok: false, reason: 'code_unknown' };
    for (const code of [cancelled.code, 'never-issued-by-anyone', foreign.code]) {
      expect(await pluck(client.start(code), 'json')).toEqual(unknown);
    }
    expect(await world().record(client.installationId)).toBeUndefined();
  });

  test('`start` with no owner-code header', async () => {
    const { scopeId } = await world().code();
    const client = peer(world(), scopeId);
    expect(await pluck(client.start(undefined), 'json')).toEqual({
      ok: false,
      reason: 'code_unknown',
    });
    expect(await world().record(client.installationId)).toBeUndefined();
  });

  test('`claim` answered but the answer lost, or sent again', async () => {
    const issued = await world().code();
    const before = await world().grants();
    const worker = installation(world(), issued.scopeId);
    worker.lose.command = 'claim';
    expect(await worker.pair(issued.code)).toEqual({ ok: false, code: 'controller_unavailable' });
    expect(await world().grants()).toBe(before + 1);
    // The retry sends `claim` again, is refused, and reads `active`.
    expect(await worker.pair(issued.code)).toMatchObject({ ok: true, generation: 1 });
    expect(worker.answers).toContain(JSON.stringify(REFUSED));
    expect(await world().grants()).toBe(before + 1);
  });

  test('`claim` or `rotate` with another attempt, generation, or unknown installation', async () => {
    const { scopeId, code } = await world().code();
    const client = peer(world(), scopeId);
    expect(await pluck(client.start(code), 'json')).toEqual({ ok: true });
    const before = await world().record(client.installationId);
    const attemptId = crypto.randomUUID();
    expect(
      await pluck(client.command({ kind: 'claim', attemptId, generation: 1 }), 'json'),
    ).toEqual(REFUSED);
    expect(await pluck(client.claim(2), 'json')).toEqual(REFUSED);
    expect(await pluck(client.rotate(newKey(), 2), 'json')).toEqual(REFUSED);
    expect(await world().record(client.installationId)).toEqual(before);
    const stranger = peer(world(), scopeId);
    expect(await pluck(stranger.claim(), 'json')).toEqual(REFUSED);
    expect(await pluck(stranger.rotate(newKey()), 'json')).toEqual(REFUSED);
    expect(await world().record(stranger.installationId)).toBeUndefined();
  });
});

describe('AC4 a code is tied to no origin', () => {
  const world = shared();

  test('Code issued through one host, used on another sharing the storage', async () => {
    const rows = new MemoryStorage();
    await using first = await createWorld({ rows });
    await using second = await createWorld({ rows });
    const { code, scopeId } = await first.code();
    const worker = installation(second, scopeId);
    expect(await worker.pair(code)).toMatchObject({ ok: true });
    const installationId = await worker.installationId();
    expect(await pluck(pluck(first.record(installationId), 'record'), 'origin')).toBe(
      second.origin(),
    );
    expect(await pluck(peer(first, scopeId).start(code), 'json')).toEqual({
      ok: false,
      reason: 'code_used',
    });
    expect(await pluck(second.code(), 'scopeId')).toBe(scopeId);
  });

  test('`localhost` and `127.0.0.1`', async () => {
    const { code, scopeId } = await world().code();
    const localhost = `http://localhost:${world().port()}`;
    const worker = installation(world(), scopeId, { origin: localhost });
    expect(await worker.pair(code)).toMatchObject({ ok: true });
    const installationId = await worker.installationId();
    expect(await pluck(pluck(world().record(installationId), 'record'), 'origin')).toBe(localhost);
    // The other spelling is another origin.
    const body = { origin: world().origin(), scopeId, installationId };
    expect(await pluck(machine(world(), 'generation', body), 'json')).toEqual({ generation: 0 });
    const spelled = { host: `localhost:${world().port()}` };
    expect(
      await pluck(machine(world(), 'generation', { ...body, origin: localhost }, spelled), 'json'),
    ).toEqual({ generation: 1 });
  });

  test('a refused `start` leaves the code unspent', async () => {
    const { code, scopeId } = await world().code();
    const client = peer(world(), scopeId);
    expect(await pluck(client.start(code, 4), 'json')).toEqual(REFUSED);
    await unspent(world(), scopeId, code);
  });

  test('Body origin differs from `Host`, or another `scopeId`', async () => {
    const { scopeId, installationId } = await paired(world());
    const { code } = await world().code();
    for (const change of [{ origin: 'http://127.0.0.1:1' }, { scopeId: crypto.randomUUID() }]) {
      const client = peer(world(), scopeId);
      client.installationId = installationId;
      const body = { ...client.destination(), ...change };
      expect(await pluck(machine(world(), 'generation', body), 'json')).toEqual({ generation: 0 });
      const query = { ...body, attemptId: client.attemptId };
      notFound(await machine(world(), 'observe', query, proof(client.key)));
      const command = {
        version: 1,
        ...body,
        kind: 'start',
        attemptId: client.attemptId,
        previousGeneration: 0,
      };
      const headers = { ...proof(client.key), 'x-corvidae-owner-code': code };
      expect(await pluck(machine(world(), 'command', { command }, headers), 'json')).toEqual(
        REFUSED,
      );
    }
    await unspent(world(), scopeId, code);
  });
});

describe('AC5 any current administrator revokes', () => {
  const world = shared();

  test('Revoke a `confirmed` or `active` record, idle', async () => {
    for (const claimed of [false, true]) {
      const { code, scopeId } = await world().code();
      const client = peer(world(), scopeId);
      expect(await pluck(client.start(code), 'json')).toEqual({ ok: true });
      if (claimed) expect(await pluck(client.claim(), 'json')).toEqual({ ok: true });
      expect(
        await pluck(world().revoke(client.installationId, 'other-admin'), 'fault'),
      ).toBeUndefined();
      const observed = await client.observe();
      expect(stateOf(observed)).toBe('revoked');
      expect(observed.json).toMatchObject({ principalId: expect.any(String) });
      expect(observed.json).not.toHaveProperty('grantExpiresAt');
      expect(await pluck(client.claim(), 'json')).toEqual(REFUSED);
      expect(await pluck(client.rotate(newKey()), 'json')).toEqual(REFUSED);
      expect(await pluck(pluck(world().record(client.installationId), 'record'), 'state')).toBe(
        'revoked',
      );
    }
  });

  test('Revoke an `expired` attempt', async () => {
    const { code, scopeId } = await world().code();
    const client = peer(world(), scopeId);
    expect(await pluck(client.start(code), 'json')).toEqual({ ok: true });
    world().clock.advance(FIVE_MINUTES);
    expect(await pluck(world().revoke(client.installationId), 'fault')).toBeUndefined();
    expect(await world().list()).toContainEqual(
      expect.objectContaining({ installationId: client.installationId, state: 'revoked' }),
    );
  });

  test('`revoke` of an unknown `installationId`', async () => {
    await world().code();
    const writes = world().seams.writes;
    expect(await pluck(world().revoke(crypto.randomUUID()), 'fault')).toBe('NotFound');
    expect(world().seams.writes).toBe(writes);
  });

  test('`revoke` of a revoked record', async () => {
    const { installationId } = await paired(world());
    expect(await pluck(world().revoke(installationId), 'fault')).toBeUndefined();
    const writes = world().seams.writes;
    expect(await pluck(world().revoke(installationId, 'other-admin'), 'fault')).toBeUndefined();
    expect(world().seams.writes).toBe(writes);
  });

  test('a revoked identity cannot claim, rotate or be reported active, and its record stays', async () => {
    const { installationId, worker } = await paired(world());
    expect(await pluck(world().revoke(installationId), 'fault')).toBeUndefined();
    expect(await worker.binding.rotate()).toMatchObject({ ok: false });
    expect(await worker.binding.open()).toEqual({ ok: false, code: 'revoked' });
    world().clock.advance(DAY * 2);
    await world().code();
    expect(await world().record(installationId)).toBeDefined();
  });
});

describe('AC6 revocation and standing', () => {
  const world = shared();
  const losses = ['demoted', 'removed', 'failing'] as const;

  test('Code whose issuer is no longer an administrator', async () => {
    for (const how of ['demoted', 'removed'] as const) {
      const { code, scopeId } = await world().code();
      const restore = loseStanding(world(), how);
      const client = peer(world(), scopeId);
      expect(await pluck(client.start(code), 'json')).toEqual(REFUSED);
      expect(await world().record(client.installationId)).toBeUndefined();
      restore();
      await unspent(world(), scopeId, code);
    }
  });

  test('`start` while the directory cannot answer about the issuer', async () => {
    const { code, scopeId } = await world().code();
    const restore = loseStanding(world(), 'failing');
    const client = peer(world(), scopeId);
    expect(await pluck(client.start(code), 'status')).toBe(503);
    expect(await world().record(client.installationId)).toBeUndefined();
    restore();
    await unspent(world(), scopeId, code);
  });

  test('Revoked, and the responsible administrator demoted or removed, or the directory failing', async () => {
    for (const how of losses) {
      const { code, scopeId } = await world().code();
      const client = peer(world(), scopeId);
      await client.pair(code);
      expect(
        await pluck(world().revoke(client.installationId, 'other-admin'), 'fault'),
      ).toBeUndefined();
      const restore = loseStanding(world(), how);
      expect(stateOf(await client.observe()), how).toBe('revoked');
      expect(await pluck(client.claim(), 'json')).toEqual(REFUSED);
      expect(await pluck(client.rotate(newKey()), 'json')).toEqual(REFUSED);
      restore();
      expect(await pluck(pluck(world().record(client.installationId), 'record'), 'state')).toBe(
        'revoked',
      );
    }
  });

  test('Not revoked, and the responsible administrator demoted or removed, or the directory failing', async () => {
    for (const how of losses) {
      const { code, scopeId } = await world().code();
      const client = peer(world(), scopeId);
      await client.pair(code);
      const before = await world().record(client.installationId);
      const restore = loseStanding(world(), how);
      expect(await pluck(client.observe(), 'status'), how).toBe(503);
      expect(await pluck(client.claim(), 'status')).toBe(503);
      expect(await pluck(client.rotate(newKey()), 'status')).toBe(503);
      expect(await pluck(client.generation(), 'json')).toEqual({ generation: 1 });
      expect(await world().record(client.installationId)).toEqual(before);
      restore();
      expect(stateOf(await client.observe())).toBe('active');
      const again = loseStanding(world(), how);
      // The directory failing is the whole directory: no administrator can be confirmed then.
      if (how === 'failing') again();
      expect(
        await pluck(world().revoke(client.installationId, 'other-admin'), 'fault'),
      ).toBeUndefined();
      if (how !== 'failing') again();
    }
  });

  test('Wrong secret or unknown key, any record', async () => {
    const { code, scopeId } = await world().code();
    const client = peer(world(), scopeId);
    await client.pair(code);
    for (const revoked of [false, true]) {
      if (revoked) await world().revoke(client.installationId);
      const before = await world().record(client.installationId);
      const wrongSecret = { keyId: client.key.keyId, secret: newKey().secret };
      for (const key of [wrongSecret, newKey()]) {
        const answer = await client.observe(key);
        notFound(answer);
        expect(answer.text).toBe('');
        const headers = proof(key);
        expect(
          await pluck(client.command({ kind: 'rotate', generation: 1 }, headers, newKey()), 'json'),
        ).toEqual(REFUSED);
        expect(
          await pluck(
            client.command({ kind: 'claim', attemptId: client.attemptId, generation: 1 }, headers),
            'json',
          ),
        ).toEqual(REFUSED);
      }
      const restore = loseStanding(world(), 'demoted');
      notFound(await client.observe(wrongSecret));
      restore();
      expect(await world().record(client.installationId)).toEqual(before);
    }
  });

  test('`unpair` after an administrator revoked', async () => {
    const { installationId, worker } = await paired(world());
    expect(await pluck(world().revoke(installationId, 'other-admin'), 'fault')).toBeUndefined();
    const restore = loseStanding(world(), 'demoted');
    expect(await worker.binding.unpair()).toMatchObject({
      ok: true,
      remoteRevocation: 'confirmed',
    });
    restore();
    expect(await pluck(pluck(world().record(installationId), 'record'), 'state')).toBe('revoked');
  });

  test('`unpair` before any revoke, or while the host answers 503', async () => {
    for (const down of [false, true]) {
      const { installationId, worker } = await paired(world());
      const before = await world().record(installationId);
      const restore = down ? loseStanding(world(), 'failing') : () => {};
      expect(await worker.binding.unpair()).toMatchObject({
        ok: true,
        local: 'removed',
        remoteRevocation: 'unconfirmed',
      });
      restore();
      expect(await world().record(installationId)).toEqual(before);
    }
  });

  test('Machine `revoke` or `confirm` command, with or without a code', async () => {
    const { code, scopeId } = await world().code();
    const client = peer(world(), scopeId);
    expect(await pluck(client.start(code), 'json')).toEqual({ ok: true });
    const before = await world().record(client.installationId);
    const another = await world().code();
    for (const fields of [
      { kind: 'revoke', generation: 1 },
      { kind: 'confirm', attemptId: client.attemptId, generation: 1 },
    ]) {
      const command = { version: 1, ...client.destination(), ...fields };
      const headers = [
        {},
        proof(client.key),
        { ...proof(client.key), 'x-corvidae-owner-code': another.code },
      ];
      for (const sent of headers) {
        expect(await pluck(machine(world(), 'command', { command }, sent), 'json')).toEqual(
          REFUSED,
        );
      }
    }
    expect(await world().record(client.installationId)).toEqual(before);
    await unspent(world(), scopeId, another.code);
  });
});

describe('AC7 a restart restores what was enrolled', () => {
  test('Host restart', async () => {
    await using world = await createWorld();
    const { scopeId, installationId, worker } = await paired(world);
    const before = (await world.record(installationId))!;
    const pending = await world.code();
    await world.restart();
    expect(await world.record(installationId)).toEqual(before);
    expect(await pluck(worker.binding.open(), 'ok')).toBe(true);
    expect(await world.grants()).toBe(1);
    const next = await world.code();
    expect(next.scopeId).toBe(scopeId);
    const second = installation(world, scopeId);
    expect(await second.pair(pending.code)).toMatchObject({ ok: true });
    const other = (await world.record(await second.installationId()))!;
    // The same member keeps the same principal.
    expect(other.record.ownerId).toBe(before.record.ownerId);
  });

  test('Host restarted on another port', async () => {
    await using world = await createWorld();
    const { scopeId, code } = await world.code();
    const client = peer(world, scopeId);
    await client.pair(code);
    const port = world.port();
    const before = await world.record(client.installationId);
    await world.restart(0);
    expect(world.port()).not.toBe(port);
    const host = { host: `127.0.0.1:${world.port()}` };
    expect(await pluck(machine(world, 'generation', client.destination(), host), 'json')).toEqual({
      generation: 0,
    });
    const moved = { ...client.destination(), origin: world.origin() };
    expect(await pluck(machine(world, 'generation', moved), 'json')).toEqual({ generation: 0 });
    notFound(
      await machine(
        world,
        'observe',
        { ...client.destination(), attemptId: client.attemptId },
        proof(client.key),
      ),
    );
    expect(await world.record(client.installationId)).toEqual(before);
    await world.restart(port);
    expect(stateOf(await client.observe())).toBe('active');
  });

  test('Same label, or same Worker-reported name or `workerId`', async () => {
    await using world = await createWorld();
    const first = await paired(world, 'admin', 'laptop');
    const second = await paired(world, 'other-admin', 'laptop');
    const listed = await world.list();
    expect(listed.map((entry) => entry.installationId).toSorted()).toEqual(
      [first.installationId, second.installationId].toSorted(),
    );
    expect(await world.record(first.installationId)).toMatchObject({
      responsible: { actorId: 'admin' },
    });
    expect(await world.record(second.installationId)).toMatchObject({
      responsible: { actorId: 'other-admin' },
    });
  });
});

describe('AC3 the record rules of `start`', () => {
  const world = shared();

  /** A record in `state` under `admin`, with the installation that holds it. */
  async function held(state: 'confirmed' | 'active' | 'expired' | 'revoked') {
    const { code, scopeId } = await world().code();
    const client = peer(world(), scopeId);
    expect(await pluck(client.start(code), 'json')).toEqual({ ok: true });
    if (state === 'active' || state === 'revoked') {
      expect(await pluck(client.claim(), 'json')).toEqual({ ok: true });
    }
    if (state === 'revoked') await world().revoke(client.installationId);
    if (state === 'expired') world().clock.advance(FIVE_MINUTES);
    return { client, scopeId };
  }

  /** A new attempt by the same installation with a new code of `actor`'s, refused. */
  async function refusedStart(
    client: ReturnType<typeof peer>,
    reason: string,
    generation: number,
    actor = 'admin',
  ): Promise<void> {
    const before = await world().record(client.installationId);
    const { code, scopeId } = await world().code(actor);
    client.attemptId = crypto.randomUUID();
    const key = client.key;
    client.key = newKey();
    expect(await pluck(client.start(code, generation), 'json')).toEqual({ ok: false, reason });
    client.key = key;
    expect(await world().record(client.installationId)).toEqual(before);
    await unspent(world(), scopeId, code);
  }

  test("Installation already `active`, same responsible administrator's code", async () => {
    const { client } = await held('active');
    await refusedStart(client, 'already_paired', 1);
  });

  test('Installation with an unexpired `confirmed` attempt, same administrator', async () => {
    const { client } = await held('confirmed');
    await refusedStart(client, 'attempt_in_progress', 1);
  });

  test('Installation whose attempt expired unclaimed, same administrator', async () => {
    const { client } = await held('expired');
    const old = { key: client.key, attemptId: client.attemptId };
    const { code } = await world().code();
    client.attemptId = crypto.randomUUID();
    client.key = newKey();
    expect(await pluck(client.start(code, 1), 'json')).toEqual({ ok: true });
    expect(await pluck(pluck(world().record(client.installationId), 'record'), 'generation')).toBe(
      2,
    );
    notFound(await client.observe(old.key, old.attemptId));
  });

  test("Another administrator's code for a known installation, in any state", async () => {
    for (const state of ['active', 'confirmed', 'expired', 'revoked'] as const) {
      const { client } = await held(state);
      await refusedStart(client, 'refused', 1, 'other-admin');
    }
  });

  test('Installation recorded under another origin, in any state', async () => {
    for (const state of ['active', 'confirmed', 'expired', 'revoked'] as const) {
      const { client } = await held(state);
      client.origin = `http://localhost:${world().port()}`;
      const spelled = { host: `localhost:${world().port()}` };
      expect(
        await pluck(machine(world(), 'generation', client.destination(), spelled), 'json'),
      ).toEqual({
        generation: 0,
      });
      const before = await world().record(client.installationId);
      const { code, scopeId } = await world().code();
      client.attemptId = crypto.randomUUID();
      client.key = newKey();
      const command = {
        version: 1,
        ...client.destination(),
        kind: 'start',
        attemptId: client.attemptId,
        previousGeneration: 0,
      };
      for (const previousGeneration of [0, 1]) {
        const answer = await machine(
          world(),
          'command',
          { command: { ...command, previousGeneration } },
          { ...spelled, ...proof(client.key), 'x-corvidae-owner-code': code },
        );
        expect(answer.json).toEqual(REFUSED);
      }
      expect(await world().record(client.installationId)).toEqual(before);
      await unspent(world(), scopeId, code);
    }
  });

  test('`start` with a `previousGeneration` that is not the current one', async () => {
    for (const state of ['active', 'expired'] as const) {
      const { client } = await held(state);
      await refusedStart(client, 'refused', 0);
      await refusedStart(client, 'refused', 2);
    }
  });

  test('`start` on a revoked installation with its old key identifier', async () => {
    const { client } = await held('revoked');
    const { code, scopeId } = await world().code();
    client.attemptId = crypto.randomUUID();
    client.key = { keyId: client.key.keyId, secret: newKey().secret };
    expect(await pluck(client.start(code, 1), 'json')).toEqual(REFUSED);
    expect(await pluck(pluck(world().record(client.installationId), 'record'), 'state')).toBe(
      'revoked',
    );
    await unspent(world(), scopeId, code);
  });

  test('New code after revoke, same administrator, new key', async () => {
    const { client } = await held('revoked');
    const old = client.key;
    const oldAttempt = client.attemptId;
    world().clock.advance(1000);
    const { code } = await world().code();
    client.attemptId = crypto.randomUUID();
    client.key = newKey();
    expect(await pluck(client.start(code, 1), 'json')).toEqual({ ok: true });
    expect(await pluck(client.claim(2), 'json')).toEqual({ ok: true });
    notFound(await client.observe(old, oldAttempt));
    expect(await world().record(client.installationId)).toMatchObject({
      record: { state: 'active', generation: 2 },
    });
  });

  test('a code issued before a revocation does not bring the installation back', async () => {
    const { code, scopeId } = await world().code();
    const { client } = await held('revoked');
    client.attemptId = crypto.randomUUID();
    client.key = newKey();
    expect(await pluck(client.start(code, 1), 'json')).toEqual(REFUSED);
    await unspent(world(), scopeId, code);
  });

  test('Attempt not claimed within five minutes', async () => {
    const { client } = await held('expired');
    expect(await pluck(client.claim(), 'json')).toEqual(REFUSED);
    expect(await world().list()).toContainEqual(
      expect.objectContaining({ installationId: client.installationId, state: 'expired' }),
    );
  });

  test('`rotate` accepted', async () => {
    const { installationId, worker } = await paired(world());
    const before = (await world().record(installationId))!;
    expect(await worker.binding.rotate()).toMatchObject({ ok: true, generation: 2 });
    const after = (await world().record(installationId))!;
    expect(after.record.generation).toBe(2);
    expect(after.record.keyId).not.toBe(before.record.keyId);
    expect(after.keyDigest).not.toBe(before.keyDigest);
    const old = worker.issued[0]!;
    notFound(
      await machine(
        world(),
        'observe',
        {
          origin: world().origin(),
          scopeId: after.record.scopeId,
          installationId,
          attemptId: after.record.attemptId,
        },
        proof(old),
      ),
    );
    expect(await pluck(worker.binding.open(), 'ok')).toBe(true);
  });

  test('`rotate` with a replacement equal to the current key identifier, or before `active`', async () => {
    const { client } = await held('confirmed');
    const before = await world().record(client.installationId);
    expect(await pluck(client.rotate(newKey()), 'json')).toEqual(REFUSED);
    expect(await world().record(client.installationId)).toEqual(before);
    expect(await pluck(client.claim(), 'json')).toEqual({ ok: true });
    const active = await world().record(client.installationId);
    expect(
      await pluck(client.rotate({ keyId: client.key.keyId, secret: newKey().secret }), 'json'),
    ).toEqual(REFUSED);
    expect(await world().record(client.installationId)).toEqual(active);
  });

  test('`observe` with the right key and another `attemptId`', async () => {
    const { client } = await held('active');
    const before = await world().record(client.installationId);
    notFound(await client.observe(client.key, crypto.randomUUID()));
    expect(await world().record(client.installationId)).toEqual(before);
  });
});

describe('AC8 the remaining rows: operations on codes', () => {
  const world = shared();
  const cancel = (codeId: string) => world().operation('other-admin', 'pairing.cancel', { codeId });

  test('`cancel` of an unused, unexpired code', async () => {
    const { codeId } = await world().code();
    const before = await pluck(world().rows('code:'), 'length');
    expect(await pluck(cancel(codeId), 'fault')).toBeUndefined();
    expect(await world().rows('code:')).toHaveLength(before - 1);
  });

  test('`cancel` of a used or expired code', async () => {
    const used = await world().code();
    await peer(world(), used.scopeId).pair(used.code);
    const expired = await world().code();
    world().clock.advance(FIVE_MINUTES);
    const before = await world().rows();
    expect(await pluck(cancel(used.codeId), 'fault')).toBe('Conflict');
    expect(await pluck(cancel(expired.codeId), 'fault')).toBe('Conflict');
    expect(await world().rows()).toEqual(before);
  });

  test('`cancel` of an unknown or removed `codeId`', async () => {
    const { codeId } = await world().code();
    expect(await pluck(cancel(codeId), 'fault')).toBeUndefined();
    const before = await world().rows();
    expect(await pluck(cancel(codeId), 'fault')).toBe('NotFound');
    expect(await pluck(cancel(crypto.randomUUID()), 'fault')).toBe('NotFound');
    expect(await world().rows()).toEqual(before);
  });
});

describe('COR-3264: what `pairing.get` answers of a code', () => {
  const world = shared();
  /** Asked by an administrator who did not issue the code. */
  const get = (codeId: string, actor = 'other-admin') =>
    world().operation(actor, 'pairing.get', { codeId });

  test('an unused code is `unused`, and an unused one past expiry is `expired`', async () => {
    const { codeId } = await world().code();
    expect(await pluck(get(codeId), 'result')).toEqual({ state: 'unused' });
    world().clock.advance(FIVE_MINUTES);
    expect(await pluck(get(codeId), 'result')).toEqual({ state: 'expired' });
  });

  test('a spent code names the installation that used it, also past its expiry', async () => {
    const { code, codeId, scopeId } = await world().code();
    const client = peer(world(), scopeId);
    expect(await pluck(client.start(code), 'json')).toEqual({ ok: true });
    const used = { state: 'used', installationId: client.installationId };
    expect(await pluck(get(codeId), 'result')).toEqual(used);
    world().clock.advance(FIVE_MINUTES);
    expect(await pluck(get(codeId), 'result')).toEqual(used);
  });

  test('a code a second installation tries still names the first', async () => {
    const { code, codeId, scopeId } = await world().code();
    const first = peer(world(), scopeId);
    await first.pair(code);
    const second = peer(world(), scopeId);
    expect(await pluck(second.start(code), 'json')).toEqual({ ok: false, reason: 'code_used' });
    expect(await pluck(get(codeId), 'result')).toEqual({
      state: 'used',
      installationId: first.installationId,
    });
  });

  test('a code spent before its row could name an installation is `used` without one', async () => {
    const { code, codeId, scopeId } = await world().code();
    await peer(world(), scopeId).pair(code);
    const found = await world().rows('code:');
    const [key, text] = found.find(([, row]) => row.includes(codeId))!;
    const { installationId: _named, ...older } = JSON.parse(text) as Record<string, unknown>;
    await world()
      .storage()
      .put(key, new TextEncoder().encode(JSON.stringify(older)));
    expect(await pluck(get(codeId), 'result')).toEqual({ state: 'used' });
  });

  test('a cancelled, unknown or forgotten code is `NotFound`', async () => {
    const cancelled = await world().code();
    await world().operation('admin', 'pairing.cancel', { codeId: cancelled.codeId });
    expect(await pluck(get(cancelled.codeId), 'fault')).toBe('NotFound');
    expect(await pluck(get(crypto.randomUUID()), 'fault')).toBe('NotFound');
    const { code, codeId, scopeId } = await world().code();
    await peer(world(), scopeId).pair(code);
    world().clock.advance(FIVE_MINUTES + DAY + 1);
    expect(await pluck(get(codeId), 'fault')).toBe('NotFound');
  });

  test('a member is refused, and an administrator demoted while it is read is told nothing', async () => {
    const { codeId } = await world().code();
    expect(await pluck(get(codeId, 'bob'), 'fault')).toBe('Forbidden');
    const gate = world().seams.hold('read', 'code:');
    const pending = get(codeId, 'admin');
    await reached(gate, pending);
    const restore = loseStanding(world(), 'demoted');
    gate.release();
    expect(await pluck(pending, 'fault')).toBe('Forbidden');
    restore();
  });

  test('it needs no write scope, writes nothing, and answers neither the code nor its digest', async () => {
    await using limited = await createWorld({
      apiPrincipal: () => ({ subject: 'anonymous:local', scopes: new Set() }),
    });
    expect(
      await pluck(
        limited.operation('admin', 'pairing.get', { codeId: crypto.randomUUID() }),
        'fault',
      ),
    ).toBe('NotFound');
    const { code, codeId, scopeId } = await world().code();
    const before = await world().rows();
    const answers = [await pluck(get(codeId), 'text')];
    expect(await world().rows()).toEqual(before);
    await peer(world(), scopeId).pair(code);
    answers.push(await pluck(get(codeId), 'text'));
    world().clock.advance(FIVE_MINUTES);
    answers.push(await pluck(get(codeId), 'text'));
    const digest = new Bun.CryptoHasher('sha256').update(code).digest('hex');
    for (const text of answers) {
      expect(text.includes(code)).toBe(false);
      expect(text.includes(digest)).toBe(false);
    }
  });
});

describe('AC8 fixed answers and temporary failures', () => {
  /** A confirmed attempt, and the three routes as its holder asks them. */
  async function attempt(world: World) {
    const { code, scopeId } = await world.code();
    const client = peer(world, scopeId);
    expect(await pluck(client.start(code), 'json')).toEqual({ ok: true });
    return {
      client,
      scopeId,
      all: async () => [
        await pluck(client.generation(), 'status'),
        await pluck(client.observe(), 'status'),
        await pluck(client.claim(), 'status'),
      ],
    };
  }

  test('Malformed input', async () => {
    await using world = await createWorld();
    const { client } = await attempt(world);
    for (const route of ['generation', 'observe', 'command'] as const) {
      const answer = await machine(world, route, '{', proof(client.key));
      expect(answer.status).toBe(400);
      expect(answer.text).toBe('');
    }
  });

  test.each([
    ['damaged', () => '{"damaged'],
    ['unknown-field', (row: string) => JSON.stringify({ ...JSON.parse(row), extra: true })],
    ['newer-version', (row: string) => JSON.stringify({ ...JSON.parse(row), version: 2 })],
  ])('Damaged, unknown-field or newer-version row (%s)', async (_kind, damage) => {
    await using world = await createWorld();
    const { client, all } = await attempt(world);
    for (const key of [`${ROWS}pairing:${client.installationId}`, `${ROWS}scope`]) {
      const original = (await world.storage().get(key))!;
      const text = new TextDecoder().decode(original);
      await world.storage().put(key, new TextEncoder().encode(damage(text)));
      expect(await all(), key).toEqual([503, 503, 503]);
      await world.storage().put(key, original);
    }
    expect(await pluck(client.claim(), 'json')).toEqual({ ok: true });
  });

  test('Storage read or write fails, or `applyWorkerPairing` answers `unavailable`', async () => {
    await using world = await createWorld();
    const { scopeId, all } = await attempt(world);
    world.seams.failReads = true;
    expect(await all()).toEqual([503, 503, 503]);
    world.seams.failReads = false;
    // A 503 on `start` and on `claim` leaves the shipped binding's attempt to be retried.
    for (const failing of ['start', 'claim'] as const) {
      const { code } = await world.code();
      const worker = installation(world, scopeId);
      world.seams.failWrites = failing === 'start';
      const gate = failing === 'claim' ? world.seams.hold('commit', 'pairing:') : undefined;
      const first = worker.pair(code);
      if (gate !== undefined) {
        await reached(gate, first);
        const claim = world.seams.hold('commit', 'pairing:');
        gate.release();
        await reached(claim, first);
        world.seams.failWrites = true;
        claim.release();
      }
      expect(await first).toMatchObject({ ok: false, code: 'controller_unavailable' });
      world.seams.failWrites = false;
      expect(await worker.pair(code)).toMatchObject({ ok: true });
    }
  });

  test('A conditional write still loses after being judged again from a fresh read (`conflict`), except a `start` that lost to a revoke, which is refused', async () => {
    await using world = await createWorld();
    const { client, scopeId } = await attempt(world);
    world.seams.loseWrites = 2;
    expect(await pluck(client.claim(), 'status')).toBe(503);
    world.seams.loseWrites = 1;
    expect(await pluck(client.claim(), 'json')).toEqual({ ok: true });
    world.seams.loseWrites = 2;
    expect(await pluck(client.rotate(newKey()), 'status')).toBe(503);
    const { code } = await world.code();
    const next = peer(world, scopeId);
    world.seams.loseWrites = 2;
    expect(await pluck(next.start(code), 'status')).toBe(503);
    expect(await pluck(next.start(code), 'json')).toEqual({ ok: true });
  });
});

describe('AC8 await gaps', () => {
  test('`start`: after code read, before commit', async () => {
    await using world = await createWorld();
    for (const interleaved of ['start', 'cancel'] as const) {
      const { code, codeId, scopeId } = await world.code();
      const first = peer(world, scopeId);
      const gate = world.seams.hold('commit', 'code:');
      const pending = first.start(code);
      await reached(gate, pending);
      const second = peer(world, scopeId);
      if (interleaved === 'start')
        expect(await pluck(second.start(code), 'json')).toEqual({ ok: true });
      else {
        const cancelled = await world.operation('admin', 'pairing.cancel', { codeId });
        expect(cancelled.fault).toBeUndefined();
      }
      gate.release();
      expect(await pluck(pending, 'json')).toEqual({
        ok: false,
        reason: interleaved === 'start' ? 'code_used' : 'code_unknown',
      });
      expect(await world.record(first.installationId)).toBeUndefined();
    }
  });

  test('`start` replacing an expired attempt: after record read, before commit', async () => {
    await using world = await createWorld();
    const { code, scopeId } = await world.code();
    const client = peer(world, scopeId);
    expect(await pluck(client.start(code), 'json')).toEqual({ ok: true });
    world.clock.advance(FIVE_MINUTES);
    const next = await world.code();
    client.attemptId = crypto.randomUUID();
    client.key = newKey();
    const gate = world.seams.hold('commit', 'pairing:');
    const pending = client.start(next.code, 1);
    await reached(gate, pending);
    expect(await pluck(world.revoke(client.installationId), 'fault')).toBeUndefined();
    gate.release();
    expect(await pluck(pending, 'json')).toEqual(REFUSED);
    expect(await world.record(client.installationId)).toMatchObject({
      record: { state: 'revoked', generation: 1 },
    });
    await unspent(world, scopeId, next.code);
  });

  test('First `create` on a storage: after the scope read, before its write', async () => {
    const rows = new MemoryStorage();
    await using first = await createWorld({ rows });
    await using second = await createWorld({ rows });
    const gate = first.seams.hold('commit', 'scope');
    const pending = first.code();
    await reached(gate, pending);
    const other = await second.code();
    gate.release();
    expect(await pluck(pending, 'scopeId')).toBe(other.scopeId);
    expect(await first.rows('scope')).toHaveLength(1);
  });

  test('`claim`, `rotate`: after standing read, before commit', async () => {
    await using world = await createWorld();
    for (const command of ['claim', 'rotate'] as const) {
      const { code, scopeId } = await world.code();
      const client = peer(world, scopeId);
      expect(await pluck(client.start(code), 'json')).toEqual({ ok: true });
      if (command === 'rotate') expect(await pluck(client.claim(), 'json')).toEqual({ ok: true });
      const gate = world.seams.hold('commit', 'pairing:');
      const pending = command === 'claim' ? client.claim() : client.rotate(newKey());
      await reached(gate, pending);
      expect(await pluck(world.revoke(client.installationId), 'fault')).toBeUndefined();
      gate.release();
      expect(await pluck(pending, 'json')).toEqual(REFUSED);
      expect(await world.record(client.installationId)).toMatchObject({
        record: { state: 'revoked' },
      });
    }
  });

  test('`claim`: after record read', async () => {
    await using world = await createWorld();
    const { code, scopeId } = await world.code();
    const client = peer(world, scopeId);
    expect(await pluck(client.start(code), 'json')).toEqual({ ok: true });
    const gate = world.seams.hold('read', 'pairing:');
    const pending = client.claim();
    await reached(gate, pending);
    world.clock.advance(FIVE_MINUTES);
    gate.release();
    expect(await pluck(pending, 'json')).toEqual(REFUSED);
    expect(await world.record(client.installationId)).toMatchObject({
      record: { state: 'confirmed' },
    });
  });

  test('`observe`: after record read', async () => {
    await using world = await createWorld();
    const { code, scopeId } = await world.code();
    const client = peer(world, scopeId);
    await client.pair(code);
    const gate = world.seams.hold('read', 'pairing:');
    const pending = client.observe();
    await reached(gate, pending);
    expect(await pluck(world.revoke(client.installationId), 'fault')).toBeUndefined();
    gate.release();
    // That one answer may say `active`; the next says `revoked`.
    expect(['active', 'revoked']).toContain(stateOf(await pending) as string);
    expect(stateOf(await client.observe())).toBe('revoked');
  });

  test("Revoke between a refresh's (`observe`) read and its answer", async () => {
    await using world = await createWorld();
    const { installationId, worker } = await paired(world);
    const gate = world.seams.hold('read', 'pairing:');
    const pending = worker.binding.open();
    await reached(gate, pending);
    expect(await pluck(world.revoke(installationId), 'fault')).toBeUndefined();
    gate.release();
    await pending;
    expect(await worker.binding.open()).toEqual({ ok: false, code: 'revoked' });
  });

  test('Revoke racing `rotate` or `claim`', async () => {
    await using world = await createWorld();
    const { code, scopeId } = await world.code();
    const client = peer(world, scopeId);
    await client.pair(code);
    // The revoke is held, a rotation wins the record, and the revoke retries until it does.
    const gate = world.seams.hold('commit', 'pairing:');
    const revoking = world.revoke(client.installationId);
    await reached(gate, revoking);
    const replacement = newKey();
    expect(await pluck(client.rotate(replacement), 'json')).toEqual({ ok: true });
    gate.release();
    expect(await pluck(revoking, 'fault')).toBeUndefined();
    expect(await world.record(client.installationId)).toMatchObject({
      record: { state: 'revoked', generation: 2 },
    });
    expect(stateOf(await client.observe(replacement))).toBe('revoked');
  });

  test.each(['pairing.create', 'pairing.cancel', 'revoke'] as const)(
    'Operation: after caller resolved, before write (%s)',
    async (name) => {
      await using world = await createWorld();
      const { installationId, codeId } = await (async () => {
        const { installationId } = await paired(world);
        return { installationId, codeId: await pluck(world.code(), 'codeId') };
      })();
      const before = await world.rows();
      const gate =
        name === 'pairing.create'
          ? world.seams.hold('read', 'scope')
          : world.seams.hold('read', name === 'revoke' ? 'pairing:' : 'code:');
      const params = {
        'pairing.create': { label: 'laptop' },
        'pairing.cancel': { codeId },
        revoke: { installationId },
      }[name];
      const pending = world.operation('admin', name, params);
      await reached(gate, pending);
      loseStanding(world, 'demoted');
      gate.release();
      expect(await pluck(pending, 'fault')).toBe('Forbidden');
      expect(await world.rows()).toEqual(before);
    },
  );
});

describe('AC8 malformed input', () => {
  const world = shared();

  test.each([
    ['body over 16 KiB', 'generation'],
    ['not JSON', 'generation'],
    ['not an object', 'generation'],
    ['unknown field', 'generation'],
    ['missing field', 'generation'],
    ['duplicate key', 'generation'],
    ['non-UUID identifier', 'generation'],
    ['unknown field', 'observe'],
    ['missing field', 'observe'],
    ['non-UUID identifier', 'observe'],
    ['missing credential headers', 'observe'],
    ['partial credential headers', 'observe'],
    ['unknown field', 'command'],
    ['wrong version', 'command'],
    ['unknown kind', 'command'],
    ['non-UUID identifier', 'command'],
    ['out-of-range generation', 'command'],
    ['missing credential headers', 'start'],
    ['partial credential headers', 'start'],
    ['missing credential headers', 'claim'],
    ['partial credential headers', 'claim'],
    ['missing credential headers', 'rotate'],
    ['partial credential headers', 'rotate'],
    ['a code with whitespace', 'start'],
    ['a code over 512 characters', 'start'],
    ['replacement missing', 'rotate'],
    ['replacement present elsewhere', 'claim'],
    ['replacement present elsewhere', 'revoke'],
  ] as const)('%s (%s)', async (fault, target) => {
    const { code, scopeId } = await world().code();
    const client = peer(world(), scopeId);
    const destination = client.destination();
    const kinds = {
      start: { kind: 'start', attemptId: client.attemptId, previousGeneration: 0 },
      claim: { kind: 'claim', attemptId: client.attemptId, generation: 1 },
      rotate: { kind: 'rotate', generation: 1 },
      revoke: { kind: 'revoke', generation: 1 },
      command: { kind: 'claim', attemptId: client.attemptId, generation: 1 },
    };
    const route = target === 'generation' || target === 'observe' ? target : ('command' as const);
    let headers: Record<string, string> = proof(client.key);
    if (target === 'start') headers['x-corvidae-owner-code'] = code;
    const plain: Record<string, unknown> =
      route === 'command'
        ? {
            command: {
              version: 1,
              ...destination,
              ...kinds[target as keyof typeof kinds],
            },
            ...(target === 'rotate' ? { replacement: newKey() } : {}),
          }
        : route === 'observe'
          ? { ...destination, attemptId: client.attemptId }
          : { ...destination };
    const command = () => plain['command'] as Record<string, unknown>;
    let body: string | Record<string, unknown> = plain;
    if (fault === 'body over 16 KiB') body = `${JSON.stringify(plain)}${' '.repeat(17_000)}`;
    else if (fault === 'not JSON') body = 'canary-not-json';
    else if (fault === 'not an object') body = '["canary"]';
    else if (fault === 'unknown field') plain['canary'] = 'canary';
    else if (fault === 'missing field') delete plain['installationId'];
    else if (fault === 'duplicate key') {
      body = JSON.stringify(plain).replace('{', `{"scopeId":"${scopeId}",`);
    } else if (fault === 'non-UUID identifier') {
      (route === 'command' ? command() : plain)['installationId'] = 'canary';
    } else if (fault === 'wrong version') command()['version'] = 2;
    else if (fault === 'unknown kind') command()['kind'] = 'canary';
    else if (fault === 'out-of-range generation') command()['generation'] = 2_147_483_648;
    else if (fault === 'missing credential headers') {
      headers = target === 'start' ? { 'x-corvidae-owner-code': code } : {};
    } else if (fault === 'partial credential headers') delete headers['authorization'];
    else if (fault === 'a code with whitespace') headers['x-corvidae-owner-code'] = 'ca nary';
    else if (fault === 'a code over 512 characters') {
      headers['x-corvidae-owner-code'] = 'c'.repeat(513);
    } else if (fault === 'replacement missing') delete plain['replacement'];
    else plain['replacement'] = newKey();
    const before = { rows: await world().rows(), writes: world().seams.writes };
    const answer = await machine(world(), route, body, headers);
    expect(answer.status).toBe(400);
    expect(answer.text).toBe('');
    expect({ rows: await world().rows(), writes: world().seams.writes }).toEqual(before);
  });

  test('An owner-code header on a command other than `start` is ignored', async () => {
    const { code, scopeId } = await world().code();
    const client = peer(world(), scopeId);
    expect(await pluck(client.start(code), 'json')).toEqual({ ok: true });
    const claimed = await client.command(
      { kind: 'claim', attemptId: client.attemptId, generation: 1 },
      { 'x-corvidae-owner-code': 'not a code' },
    );
    expect(claimed.json).toEqual({ ok: true });
  });
});

describe('AC9 nothing secret is kept or said', () => {
  test('codes, key secrets and a provider credential appear nowhere', async () => {
    const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((method) =>
      spyOn(console, method),
    );
    try {
      await using world = await createWorld();
      const results: string[] = [];
      const answers: string[] = [];
      const cancelled = await world.code();
      results.push(
        await pluck(
          world.operation('admin', 'pairing.cancel', { codeId: cancelled.codeId }),
          'text',
        ),
      );
      const issued = await world.code();
      const worker = installation(world, issued.scopeId);
      expect(await worker.pair(issued.code)).toMatchObject({ ok: true });
      expect(await worker.binding.rotate()).toMatchObject({ ok: true });
      const reused = peer(world, issued.scopeId);
      answers.push(await pluck(reused.start(issued.code), 'text'));
      const installationId = await worker.installationId();
      results.push(
        await pluck(world.operation('admin', 'list'), 'text'),
        await pluck(world.revoke(installationId), 'text'),
        await pluck(world.operation('bob', 'list'), 'text'),
      );
      // Anonymous noise is not audited.
      const quiet = await pluck(world.audit(), 'length');
      await reused.observe();
      await reused.claim();
      await reused.start('never-issued');
      expect(await world.audit()).toHaveLength(quiet);

      const stored: string[] = [];
      for await (const [key, value] of world.storage().scan('')) {
        stored.push(key, new TextDecoder().decode(value));
      }
      const audit = await world.audit();
      const events = audit.filter((record) => record.type.startsWith('worker.'));
      expect(new Set(events.map((record) => record.type))).toEqual(
        new Set([
          'worker.code-created',
          'worker.code-cancelled',
          'worker.paired',
          'worker.rotated',
          'worker.revoked',
          'worker.refused',
        ]),
      );
      const reasons = [
        'requested',
        'code',
        'key',
        'administrator',
        'code_used',
        'code_expired',
        'refused',
      ];
      for (const event of events) {
        expect(reasons).toContain((event.detail as { reason: string }).reason);
      }
      const everything = [
        ...stored,
        JSON.stringify(audit),
        ...world.logged,
        ...spies.flatMap((spy) => spy.mock.calls.map((call) => call.map(String).join(' '))),
        ...results,
        ...answers,
        ...worker.answers,
      ].join('\n');
      const secrets = [
        issued.code,
        cancelled.code,
        SECRET_MARKER,
        PROVIDER_MARKER,
        ...worker.issued.map((key) => key.secret),
      ];
      expect(secrets.filter((secret) => everything.includes(secret)).length).toBe(0);
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
  });

  test('the stored prefix is managed by the application', async () => {
    const { MANAGED_KEY_PREFIXES } = await import('./host-storage.ts');
    expect(MANAGED_KEY_PREFIXES).toContain(ROWS);
  });
});

/** A control link that answers registration and heartbeats itself. */
function localLink(scope: string): WorkerControlLink {
  return {
    async connect() {
      return {
        register: async (request) => ({
          version: 1,
          kind: 'worker-registration-response',
          outcome: 'accepted',
          registrationId: 'registration-1',
          scope,
          generation: 1,
          acceptedActivities: request.activities,
          concurrency: request.concurrency,
          verifiedConnections: [],
          capabilityGrants: [],
          heartbeat: { intervalMilliseconds: 10_000, freshnessMilliseconds: 30_000 },
          registeredAt: 0,
        }),
        heartbeat: async (report) => ({
          version: 1,
          kind: 'worker-heartbeat-response',
          outcome: 'accepted',
          sequence: report.sequence,
          lastSeenAt: 0,
        }),
        close: () => {},
      };
    },
  };
}

function idleAdapter() {
  const signals: AbortSignal[] = [];
  const adapter: WorkerEngineAdapter = {
    advertise: async () => ({
      version: 1,
      kind: 'worker-registration-request',
      installationId: 'replaced-by-the-host',
      bindingId: 'binding-1',
      workerId: 'worker-1',
      engine: { kind: 'weft', protocolVersion: 8 },
      runtime: { name: 'bun', version: '1.3.14' },
      sdkVersion: '0.18.0',
      deployment: { name: 'personal', buildId: 'build-1' },
      activities: ['sendEmail'],
      concurrency: 1,
      capabilities: [],
      connections: [],
    }),
    admit: async () => ({ admitted: true }),
    start: (_request, _attempt, context) => {
      signals.push(context.signal);
      return new Promise<void>(() => {});
    },
    heartbeat: async (registrationId, generation) => ({
      version: 1,
      kind: 'worker-heartbeat',
      registrationId,
      generation,
      sequence: 1,
      state: 'ready',
      inFlight: 0,
    }),
    cancel: async () => {},
    drain: async () => {},
  };
  return { adapter, signals };
}

describe('AC10 revoke stops a paired Worker host', () => {
  const attempt: WorkerActivityAttempt = { engineActivityId: 'engine-1', attemptNumber: 1 };

  test.each(['idle', 'mid-Activity'] as const)('Revoke during a task (%s)', async (when) => {
    await using world = await createWorld();
    const { scopeId, installationId, worker } = await paired(world);
    const status = await worker.binding.status();
    const principal = status.ok ? status.principalId! : '';
    const runtime = createManualRuntimeServices();
    const engine = idleAdapter();
    const run = () =>
      createWorkerHost(
        { slots: 1, activities: ['sendEmail'] },
        {
          binding: worker.binding,
          adapter: engine.adapter,
          link: localLink(scopeId),
          timers: runtime.timers,
        },
      );
    const host = run();
    host.start();
    await waitUntil(() => host.status().state === 'admitting');
    const request = {
      operationId: 'operation-1',
      principal,
      scope: scopeId,
      installationId,
      expectedGeneration: 1,
      activity: 'sendEmail',
      requiredCapabilities: [],
    };
    const delivery = when === 'idle' ? undefined : host.deliver(request, attempt);
    if (delivery !== undefined) await waitUntil(() => engine.signals.length === 1);
    loseStanding(world, 'demoted');
    expect(await pluck(world.revoke(installationId, 'other-admin'), 'fault')).toBeUndefined();
    await runtime.advance(10_000);
    await waitUntil(() => host.status().state === 'stopped');
    if (delivery !== undefined) {
      expect(await delivery).toEqual({ outcome: 'unknown' });
      expect(engine.signals[0]!.aborted).toBe(true);
    }
    expect(await host.deliver({ ...request, operationId: 'operation-2' }, attempt)).toMatchObject({
      outcome: 'refused',
      refusal: { reason: 'worker_not_active' },
    });
    await world.restart();
    const again = run();
    again.start();
    await waitUntil(() => again.status().state === 'stopped');
    expect(await world.list('other-admin')).toMatchObject([{ installationId, state: 'revoked' }]);
  });

  test('Old heartbeat after revoke', async () => {
    await using world = await createWorld();
    const { installationId, worker } = await paired(world);
    const opened = await worker.binding.open();
    if (!opened.ok) throw new Error(opened.code);
    expect(await pluck(world.revoke(installationId), 'fault')).toBeUndefined();
    const heartbeat = await fetch(`${world.origin()}/worker-pairing/v1/heartbeat`, {
      method: 'POST',
      body: '{}',
    });
    expect(heartbeat.ok).toBe(false);
    expect(await opened.session.revalidate()).toMatchObject({ ok: false, outcome: 'revoked' });
    expect(await world.list()).toMatchObject([{ installationId, state: 'revoked' }]);
  });
});

describe('AC11 `list` shows each enrollment once', () => {
  test('from stored records alone, whatever a Weft Worker calls itself', async () => {
    await using world = await createWorld({ solo: true });
    const active = await paired(world, 'local', 'laptop');
    const revoked = await paired(world, 'local', 'laptop');
    await world.revoke(revoked.installationId, 'local');
    const states = [];
    const confirmed = peer(world, active.scopeId);
    for (const client of [peer(world, active.scopeId), confirmed]) {
      const { code } = await world.code('local', 'desk');
      expect(await pluck(client.start(code), 'json')).toEqual({ ok: true });
      states.push(client.installationId);
      if (client !== confirmed) world.clock.advance(FIVE_MINUTES);
    }
    const listed = await world.list('local');
    expect(Object.fromEntries(listed.map((entry) => [entry.installationId, entry.state]))).toEqual({
      [active.installationId]: 'active',
      [revoked.installationId]: 'revoked',
      [states[0]!]: 'expired',
      [confirmed.installationId]: 'confirmed',
    });
    expect(listed).toHaveLength(4);

    // Its own identifier, because a paired Worker's is refused to anyone else (COR-3273).
    const workerId = crypto.randomUUID();
    const connected = new RemoteWorker({
      serverUrl: `ws://127.0.0.1:${world.port()}/v1/tasks/default/stream`,
      workerId,
      deploymentName: 'laptop',
      buildId: 'laptop',
      workflows: { probe: { name: 'probe', activities: { noop: async () => 1 } } },
    });
    try {
      await connected.connect();
      const fleet = async () => {
        const response = await fetch(new URL('/jsonrpc', world.host().url), {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'weft.workers.list', params: {} }),
        });
        return response.text();
      };
      await waitUntil(async () => {
        const text = await fleet();
        return text.includes(workerId);
      });
      expect(await fleet()).toContain('probe.noop');
      expect(await world.list('local')).toEqual(listed);
    } finally {
      connected[Symbol.dispose]();
    }
  });
});

const sharedSignIn: SharedBrowserSignInOptions = {
  origin: 'https://settings.example',
  provider: oidc({
    issuer: 'https://identity.example',
    clientId: 'interborough',
    clientSecret: 'secret',
  }),
  resolveAccount: async () => null,
  scopes: async () => [],
  oauth: {
    resourcePath: '/bureau/mcp',
    scopes: ['reviews:read'],
    startingScopes: ['reviews:read'],
    scopeDescriptions: { 'reviews:read': 'Read reviews' },
    delegableScopes: async () => [],
    operationScopes: {},
  },
};

describe('AC12 the machine routes have their own admission', () => {
  afterAll(closeHostedFixtures);

  test('`Host` or `Origin` the loopback guard rejects', async () => {
    let a2aKey: unknown;
    await using world = await createWorld({
      environment: { INTERBOROUGH_PUBLIC_ORIGIN: 'https://public.example' },
      host: { sharedBrowserSignIn: sharedSignIn },
      prepare: async (home) => {
        a2aKey = await provisionA2aKey(home);
      },
    });
    expect(a2aKey).toBeDefined();
    const { scopeId, code } = await world.code();
    const client = peer(world, scopeId);
    // Both origins are live on this host: each is admitted where it is meant to be.
    const reached = async (path: string, method: string, host: string) => {
      const response = await fetch(`${world.origin()}${path}`, { method, headers: { host } });
      await response.body?.cancel();
      return response.status;
    };
    expect(await reached('/triggers/nothing', 'POST', 'public.example')).toBe(404);
    expect(await reached('/', 'GET', 'attacker.example')).toBe(403);
    expect(await reached('/', 'GET', 'settings.example')).not.toBe(403);
    const before = world.seams.reads;
    for (const route of ['generation', 'observe', 'command'] as const) {
      for (const headers of [
        { host: 'attacker.example' },
        { host: 'settings.example', origin: 'https://settings.example' },
        { host: 'public.example' },
        { origin: 'https://settings.example' },
        { origin: 'http://attacker.example' },
      ]) {
        const answer = await machine(world, route, client.destination(), headers);
        expect(answer.status, `${route} ${JSON.stringify(headers)}`).toBe(403);
      }
    }
    expect(world.seams.reads).toBe(before);
    // No workspace credential is asked for, and one that names nobody changes nothing.
    expect(await pluck(client.start(code), 'json')).toEqual({ ok: true });
    expect(
      await pluck(
        machine(world, 'generation', client.destination(), { 'x-api-key': 'removed' }),
        'json',
      ),
    ).toEqual({ generation: 1 });
    expect(
      world
        .host()
        .routeInventory.filter((entry) => entry.admission === 'worker-pairing')
        .map((entry) => entry.key)
        .toSorted(),
    ).toEqual([
      'POST /worker-pairing/v1/command',
      'POST /worker-pairing/v1/generation',
      'POST /worker-pairing/v1/observe',
      'POST /worker-pairing/v1/position',
    ]);
    // Nor is a paired Worker's own key asked about at the browser's address (COR-3273).
    const own = await pairedPeer(world, 'admin');
    const stream = `/v1/tasks/${queueOf(own.installationId)}/stream`;
    const elsewhere = { host: 'settings.example', origin: 'https://settings.example' };
    const answer = await upgradeAnswer(world, stream, { ...proof(own.key), ...elsewhere });
    expect([401, 403]).toContain(answer.status!);
    expect(answer.body).not.toBe('This Worker cannot connect.');
    expect(await upgradeAnswer(world, stream, proof(own.key))).toMatchObject({ status: 101 });
  });

  test('Hosted mode', async () => {
    const hosted = await startHostedHost();
    const token = await hosted.token('administrator');
    const create = await hosted.request('/bureau/jsonrpc', token, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: PUBLIC_ORIGIN },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'interborough.workers.pairing.create',
        params: { label: 'laptop' },
      }),
    });
    expect(await create.json()).toMatchObject({
      error: { data: { reason: 'pairing-unavailable' } },
    });
    const body = JSON.stringify({
      origin: 'http://127.0.0.1:1',
      scopeId: crypto.randomUUID(),
      installationId: crypto.randomUUID(),
    });
    const loopback = { host: new URL(hosted.host.url).host };
    for (const [assertion, headers] of [
      [undefined, {}],
      [token, {}],
      [undefined, loopback],
      [token, loopback],
    ] as const) {
      const response = await hosted.request('/worker-pairing/v1/generation', assertion, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: PUBLIC_ORIGIN, ...headers },
        body,
      });
      expect([401, 403]).toContain(response.status);
      await response.body?.cancel();
    }
  });
});

/** An administrator as a resolved principal, for calls made to the operations directly. */
function directMember(actorKind: 'user' | 'service') {
  return {
    version: 1 as const,
    workspaceId: 'w-1',
    actorId: 'admin',
    actorKind,
    owner: 'team:admin',
    membershipRevision: 'revision-1',
    capabilities: ['workspace:use', 'workspace:manage'] as ('workspace:use' | 'workspace:manage')[],
  };
}

function directPrincipal(actorKind: 'user' | 'service') {
  return {
    ...principalFromApiKey({ subject: 'admin', scopes: [] }),
    method: 'api-key' as const,
    workspace: directMember(actorKind),
  };
}

type Invokable = { name: string; invoke: unknown };

function invoke(
  operations: readonly Invokable[],
  name: string,
  input: object,
  principal: object,
): Promise<unknown> {
  const operation = operations.find((entry) => entry.name === `interborough.workers.${name}`)!;
  return (async () => (operation.invoke as (call: object) => unknown)({ input, principal }))();
}

describe('AC2 the operations check for a service actor themselves', () => {
  test('a service actor holding `workspace:manage` is refused before anything is read', async () => {
    const operations = workerEnrollmentOperations(() => {
      throw new Error('Nothing may be read for a service actor.');
    });
    for (const operation of operations) {
      const refused = invoke(
        operations,
        operation.name.replace('interborough.workers.', ''),
        {},
        directPrincipal('service'),
      );
      expect(await rejectionOf(refused)).toMatchObject({ code: 'Forbidden' });
    }
  });
});

describe('the origin a code is answered with', () => {
  test('port 80 is left out, so the Worker accepts what `create` answers', async () => {
    const operations = workerEnrollmentOperations(() => ({
      enrollment: {
        createCode: async () => ({ code: 'c', codeId: 'i', expiresAt: 1, scopeId: 's' }),
      } as never,
      current: async (actor) => actor,
      pairingOrigin: () => 'http://127.0.0.1:80',
    }));
    const answered = await invoke(
      operations,
      'pairing.create',
      { label: 'laptop' },
      directPrincipal('user'),
    );
    expect(answered).toMatchObject({ origin: 'http://127.0.0.1' });
    expect(
      parseWorkerPairingCommand({
        version: 1,
        origin: (answered as { origin: string }).origin,
        scopeId: crypto.randomUUID(),
        installationId: crypto.randomUUID(),
        kind: 'revoke',
        generation: 1,
      }).ok,
    ).toBe(true);
  });
});

describe('AC9 an audit record that cannot be written is said', () => {
  /** Creates a code over a trail, and answers the warnings. */
  async function createdOver(trail: { record(entry: object): Promise<void> } | undefined) {
    const enrollment = createHostWorkerEnrollment({
      storage: new MemoryStorage(),
      now: Date.now,
      directory: {
        workspaceId: 'w-1',
        resolveMembership: async () => directMember('user'),
        resolveOwnerMembership: async () => directMember('user'),
      },
      auditTrail: () => trail,
      pairingOrigin: () => 'http://127.0.0.1:4000',
      registry: () => undefined,
      processLease: () => undefined,
    });
    const warn = spyOn(console, 'warn').mockImplementation(() => {});
    try {
      await invoke(
        enrollment.operations,
        'pairing.create',
        { label: 'laptop' },
        directPrincipal('user'),
      );
      return warn.mock.calls.map(([message]) => String(message));
    } finally {
      warn.mockRestore();
    }
  }

  const unrecorded = 'Worker enrollment could not record worker.code-created.';

  test('the trail is asked to refuse a record it would drop, and the refusal is logged', async () => {
    const asked: object[] = [];
    const warned = await createdOver({
      record: async (entry) => {
        asked.push(entry);
        throw new Error('shutting down');
      },
    });
    expect(asked).toEqual([expect.objectContaining({ strict: true })]);
    expect(warned).toEqual([unrecorded]);
  });

  test('a host with no trail open logs the record it cannot write', async () => {
    expect(await createdOver(undefined)).toEqual([unrecorded]);
  });
});

describe('a damaged row is skipped, never granted and never replaced', () => {
  const newer = (text: string) => text.replace('"version":1', '"version":2');

  async function damage(world: World, key: string): Promise<Uint8Array> {
    const text = new TextDecoder().decode((await world.storage().get(key))!);
    const bytes = new TextEncoder().encode(newer(text));
    await world.storage().put(key, bytes);
    return bytes;
  }

  test('a damaged code row does not stop other codes being created or cancelled', async () => {
    await using world = await createWorld();
    const broken = await world.code();
    const stored = await world.rows('code:');
    const key = stored[0]![0];
    const bytes = await damage(world, key);
    const warn = spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const other = await world.code();
      const cancelled = await world.operation('admin', 'pairing.cancel', { codeId: other.codeId });
      expect(cancelled.fault).toBeUndefined();
      expect(warn.mock.calls.length).toBeGreaterThan(0);
      expect(JSON.stringify(warn.mock.calls)).not.toContain(key.split(':').at(-1));
    } finally {
      warn.mockRestore();
    }
    expect(await pluck(peer(world, broken.scopeId).start(broken.code), 'status')).toBe(503);
    expect(await world.storage().get(key)).toEqual(bytes);
  });

  test('a damaged revoked record stays out of `list`, blocks its installation and is not replaced', async () => {
    await using world = await createWorld();
    const first = await world.code();
    const revoked = peer(world, first.scopeId);
    await revoked.pair(first.code);
    const second = await world.code();
    const kept = peer(world, second.scopeId);
    await kept.pair(second.code);
    await world.revoke(revoked.installationId);
    const key = `${ROWS}pairing:${revoked.installationId}`;
    const bytes = await damage(world, key);
    const warn = spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const listed = await world.list();
      expect(listed.map((entry) => entry.installationId)).toEqual([kept.installationId]);
      expect(warn.mock.calls.flat().join(' ')).toContain(revoked.installationId);
    } finally {
      warn.mockRestore();
    }
    const fresh = await world.code();
    revoked.attemptId = crypto.randomUUID();
    revoked.key = newKey();
    expect(await pluck(revoked.start(fresh.code, 1), 'status')).toBe(503);
    expect(await pluck(revoked.observe(), 'status')).toBe(503);
    expect(await pluck(revoked.generation(), 'status')).toBe(503);
    expect(await world.storage().get(key)).toEqual(bytes);
    await unspent(world, fresh.scopeId, fresh.code);
  });
});

describe('secrets and stored digests', () => {
  test('a replacement secret with a space is refused and the old key still proves', async () => {
    await using world = await createWorld();
    const { code, scopeId } = await world.code();
    const client = peer(world, scopeId);
    await client.pair(code);
    for (const secret of ['two words', ' leading', 'tab\there']) {
      const answered = await client.rotate({ keyId: crypto.randomUUID(), secret });
      expect(answered.status).toBe(400);
    }
    expect(stateOf(await client.observe())).toBe('active');
  });

  test('a digest stored as the hexadecimal SHA-256 of a secret still proves', async () => {
    await using world = await createWorld();
    const { code, scopeId } = await world.code();
    const client = peer(world, scopeId);
    await client.pair(code);
    const key = `${ROWS}pairing:${client.installationId}`;
    const row = JSON.parse(new TextDecoder().decode((await world.storage().get(key))!));
    // `shasum -a 256` of the secret below.
    row.keyDigest = 'e7156a271502daf521843fe9fbc0102696ab6307c8cacc9dd5362b6abb64967c';
    await world.storage().put(key, new TextEncoder().encode(JSON.stringify(row)));
    client.key = { keyId: client.key.keyId, secret: 'sk-planted-worker-key-pinned' };
    expect(stateOf(await client.observe())).toBe('active');
  });
});

describe('AC8 await gaps: the storage deadline', () => {
  test('`claim`: the attempt expires before the write lands, and storage refuses it', async () => {
    // In-memory rows, whose deadline is judged by `Date.now`, which the test can move on.
    await using world = await createWorld({ rows: new MemoryStorage() });
    const { code, scopeId } = await world.code();
    const client = peer(world, scopeId);
    expect(await pluck(client.start(code), 'json')).toEqual({ ok: true });
    const gate = world.seams.hold('commit', 'pairing:');
    const pending = client.claim();
    await reached(gate, pending);
    const wallClock = Date.now;
    const later = spyOn(Date, 'now').mockImplementation(() => wallClock() + FIVE_MINUTES);
    try {
      gate.release();
      expect(await pluck(pending, 'json')).toEqual(REFUSED);
    } finally {
      later.mockRestore();
    }
    const left = await world.record(client.installationId);
    expect(left!.record.state).toBe('confirmed');
  });
});

/** What `bureau.audit.query` answers one caller about Workers, oldest first. */
async function readAudit(world: World, headers: Record<string, string>, format?: 'jsonl') {
  const types = [
    'worker.code-created',
    'worker.code-cancelled',
    'worker.paired',
    'worker.rotated',
    'worker.revoked',
    'worker.refused',
  ];
  const response = await fetch(new URL('/bureau/jsonrpc', world.host().url), {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'bureau.audit.query',
      params: {
        types,
        limit: 100,
        includeTotal: true,
        ...(format === undefined ? {} : { format }),
      },
    }),
  });
  const text = await response.text();
  const result = response.ok
    ? (JSON.parse(text) as { result?: { records?: AuditRecord[]; total?: number } }).result
    : undefined;
  return { status: response.status, text, records: result?.records, total: result?.total };
}

describe.each(INSTALLS)('COR-3663: Worker events on the audit page, on $install', (row) => {
  let a2aKey = '';
  const members = row.actor === 'admin';
  const world = shared({
    ...row.options,
    prepare: async (home) => {
      a2aKey = await provisionA2aKey(home);
    },
  });

  test('an administrator reads what the real routes wrote, and nobody else does', async () => {
    const { actor } = row;
    const owner = members ? 'team:admin' : 'anonymous:local';
    const cancelled = await world().code(actor);
    await world().operation(actor, 'pairing.cancel', { codeId: cancelled.codeId });
    const issued = await world().code(actor);
    const client = peer(world(), issued.scopeId);
    await client.pair(issued.code);
    const firstKey = client.key;
    const stands = { count: 1, marker: crypto.randomUUID() };
    const behind = { count: 1, marker: crypto.randomUUID() };
    expect(await pluck(client.position(stands), 'json')).toEqual({ accepted: true });
    expect(await pluck(client.position(behind), 'json')).toEqual({ accepted: false });
    const nextKey = newKey();
    expect(await pluck(client.rotate(nextKey), 'json')).toEqual({ ok: true });
    expect(await pluck(world().revoke(client.installationId, actor), 'fault')).toBeUndefined();

    const { installationId } = client;
    const about = `worker:${installationId}`;
    // The whole of every record: a field added to one fails here.
    const events: [type: string, resource: string, detail: Record<string, string>][] = [
      ['worker.code-created', `worker-code:${cancelled.codeId}`, { reason: 'requested' }],
      ['worker.code-cancelled', `worker-code:${cancelled.codeId}`, { reason: 'requested' }],
      ['worker.code-created', `worker-code:${issued.codeId}`, { reason: 'requested' }],
      ['worker.paired', about, { installationId, reason: 'code' }],
      ['worker.refused', about, { installationId, reason: 'old_copy' }],
      ['worker.rotated', about, { installationId, reason: 'key' }],
      ['worker.revoked', about, { installationId, reason: 'administrator' }],
    ];
    // `actedBy` says whom `principal` is to the reader (COR-3681): each record here is under the
    // administrator who made the code, who has no name in this directory. A home with one person
    // adds nothing. The page words `worker.refused` and `worker.rotated` by their type.
    const expected = (actedBy?: { kind: 'self' | 'person' }) =>
      events.map(([type, resource, detail]) => ({
        sequence: expect.any(Number),
        timestamp: expect.any(String),
        type,
        resource,
        principal: owner,
        detail,
        ...(actedBy === undefined ? {} : { actedBy }),
      }));
    const administrators: [Record<string, string>, ReturnType<typeof expected>][] = members
      ? [
          [{ 'x-api-key': 'admin' }, expected({ kind: 'self' })],
          [{ 'x-api-key': 'other-admin' }, expected({ kind: 'person' })],
        ]
      : [[{}, expected()]];
    const record = (await world().record(installationId))!;
    const secrets = [
      cancelled.code,
      issued.code,
      firstKey.secret,
      firstKey.keyId,
      nextKey.secret,
      nextKey.keyId,
      SECRET_MARKER,
      record.keyDigest,
      client.attemptId,
      stands.marker,
      behind.marker,
    ];
    for (const [headers, answered] of administrators) {
      const read = await readAudit(world(), headers);
      expect(read.records).toEqual(answered);
      expect(read.total).toBe(events.length);
      const exported = await readAudit(world(), headers, 'jsonl');
      for (const secret of secrets) {
        expect(read.text).not.toContain(secret);
        expect(exported.text).not.toContain(secret);
      }
    }

    const others: [string, Record<string, string>][] = [
      ['a Worker’s own key', proof(nextKey)],
      ['an unknown key', { 'x-api-key': 'never-issued' }],
      ['the A2A key', { 'x-api-key': a2aKey }],
      ['the A2A key as a bearer', { authorization: `Bearer ${a2aKey}` }],
      ...(members
        ? ([
            ['no credential', {}],
            ['a member', { 'x-api-key': 'bob' }],
            ['a service', { 'x-api-key': 'robot' }],
          ] satisfies [string, Record<string, string>][])
        : []),
    ];
    for (const [who, headers] of others) {
      const read = await readAudit(world(), headers);
      expect(read.records ?? [], who).toEqual([]);
      expect(read.total ?? 0, who).toBe(0);
      expect(read.text, who).not.toContain(installationId);
      expect(read.text, who).not.toContain(issued.codeId);
    }
    expect(await pluck(readAudit(world(), { 'x-api-key': 'bob' }), 'status')).toBe(
      members ? 200 : 401,
    );

    // The page words what an administrator was answered, not what a test made up.
    const { records } = await readAudit(world(), administrators[0]![0]);
    const refusal = records!.find(({ type }) => type === 'worker.refused');
    const event = describeRecord(refusal!, NO_LOOKUPS);
    expect(event).toMatchObject({
      action: 'Refused a Worker’s old copy',
      target: `Worker ${installationId.slice(0, 8)}`,
      title: 'Interborough refused a Worker’s old copy',
    });
  });
});

describe('COR-3663: where a Worker’s home stands', () => {
  const world = shared();
  const at = (count: number, marker: string = crypto.randomUUID()) => ({ count, marker });

  /** An installation that is active, and how to read the row its home’s position is kept in. */
  async function active(on: World = world()) {
    const { code, scopeId } = await on.code();
    const client = peer(on, scopeId);
    await client.pair(code);
    return { client, key: `${ROWS}position:${client.installationId}` };
  }

  async function kept(on: World, key: string): Promise<unknown> {
    const bytes = await on.storage().get(key);
    return bytes === null ? null : JSON.parse(new TextDecoder().decode(bytes));
  }

  const refusals = async (on: World, installationId: string) => {
    const events = await on.audit();
    return events.filter(
      ({ type, detail }) =>
        type === 'worker.refused' &&
        (detail as Record<string, unknown> | undefined)?.['installationId'] === installationId,
    );
  };

  test('accepts and refuses by the rule, and keeps exactly what it accepted', async () => {
    const { client, key } = await active();
    const { attemptId } = client;
    const pairing = `pairing:${client.installationId}`;
    const before = await world().rows(pairing);
    const first = at(1);
    for (const [stands, accepted, holds] of [
      [first, true, first],
      [first, true, first],
      [at(1), false, first],
      [at(5), true, undefined],
      [at(4), false, undefined],
      [first, false, undefined],
    ] as const) {
      const held = await kept(world(), key);
      const answer = await client.position(stands);
      expect([answer.status, answer.text]).toEqual([200, JSON.stringify({ accepted })]);
      const expected = accepted ? { version: 1, attemptId, ...stands } : held;
      expect(await kept(world(), key)).toEqual(expected);
      if (holds) expect(await kept(world(), key)).toMatchObject(holds);
    }
    // The pairing row beside it is untouched.
    expect(await world().rows(pairing)).toEqual(before);
  });

  test('`compare` answers the same, keeps nothing and records nothing', async () => {
    const { client, key } = await active();
    const stands = at(3);
    expect(await pluck(client.position(stands, 'compare'), 'json')).toEqual({ accepted: true });
    expect(await kept(world(), key)).toBeNull();
    await client.position(stands);
    const writes = world().seams.writes;
    for (const [asked, accepted] of [
      [stands, true],
      [at(4), true],
      [at(3), false],
      [at(2), false],
    ] as const) {
      expect(await pluck(client.position(asked, 'compare'), 'json')).toEqual({ accepted });
    }
    expect(await kept(world(), key)).toMatchObject(stands);
    expect(world().seams.writes).toBe(writes);
    expect(await refusals(world(), client.installationId)).toEqual([]);
  });

  test('a refusal is recorded for the audit log as an old copy', async () => {
    const { client } = await active();
    await client.position(at(2));
    await client.position(at(1));
    expect(await refusals(world(), client.installationId)).toMatchObject([
      {
        principal: 'team:admin',
        detail: { installationId: client.installationId, reason: 'old_copy' },
      },
    ]);
  });

  test('a clock moved either way changes no answer', async () => {
    await using on = await createWorld();
    const { client } = await active(on);
    const stands = at(2);
    await client.position(stands);
    for (const offset of [-30 * DAY, 30 * DAY]) {
      on.clock.offset = offset;
      expect(await pluck(client.position(stands), 'json')).toEqual({ accepted: true });
      expect(await pluck(client.position(at(1)), 'json')).toEqual({ accepted: false });
    }
  });

  test('pairing again begins afresh, over a damaged row as well', async () => {
    const { client, key } = await active();
    const pairAgain = async (generation: number) => {
      await world().revoke(client.installationId);
      const { code } = await world().code();
      client.attemptId = crypto.randomUUID();
      client.key = newKey();
      expect(await pluck(client.start(code, generation), 'json')).toEqual({ ok: true });
      expect(await kept(world(), key)).toBeNull();
      expect(await pluck(client.claim(generation + 1), 'json')).toEqual({ ok: true });
      expect(await pluck(client.position(at(1)), 'json')).toEqual({ accepted: true });
    };
    await client.position(at(9));
    await pairAgain(1);
    await world().storage().put(key, new TextEncoder().encode('{'));
    await pairAgain(2);
  });

  test('a position kept for an earlier attempt refuses nothing', async () => {
    const { client, key } = await active();
    const earlier = { version: 1, attemptId: crypto.randomUUID(), ...at(9) };
    await world()
      .storage()
      .put(key, new TextEncoder().encode(JSON.stringify(earlier)));
    const stands = at(1);
    expect(await pluck(client.position(stands), 'json')).toEqual({ accepted: true });
    expect(await kept(world(), key)).toMatchObject({ attemptId: client.attemptId, ...stands });
  });

  test('a rotated key keeps the position', async () => {
    const { client } = await active();
    const stands = at(4);
    await client.position(stands);
    const next = newKey();
    await client.rotate(next);
    expect(await pluck(client.position(stands), 'status')).toBe(404);
    client.key = next;
    expect(await pluck(client.position(stands), 'json')).toEqual({ accepted: true });
    expect(await pluck(client.position(at(3)), 'json')).toEqual({ accepted: false });
  });

  test('answers 404 to whom `observe` would, and for a pairing that is not active', async () => {
    const { client, key } = await active();
    const { code, scopeId } = await world().code();
    const unclaimed = peer(world(), scopeId);
    expect(await pluck(unclaimed.position(at(1)), 'status')).toBe(404);
    await unclaimed.start(code);
    expect(await pluck(unclaimed.position(at(1)), 'status')).toBe(404);
    expect(await pluck(client.position(at(1), 'take', newKey()), 'status')).toBe(404);
    const wrong = { ...client.key, secret: `${client.key.secret}x` };
    expect(await pluck(client.position(at(1), 'take', wrong), 'status')).toBe(404);
    const body = { ...client.destination(), attemptId: client.attemptId, ...at(1), mode: 'take' };
    for (const other of [
      { attemptId: crypto.randomUUID() },
      { scopeId: crypto.randomUUID() },
      { installationId: crypto.randomUUID() },
      { origin: `http://localhost:${world().port()}` },
    ]) {
      notFound(await machine(world(), 'position', { ...body, ...other }, proof(client.key)));
    }
    // Told consistently of its other spelling, the host still knows the pairing by one origin.
    const spelled = `localhost:${world().port()}`;
    notFound(
      await machine(
        world(),
        'position',
        { ...body, origin: `http://${spelled}` },
        { ...proof(client.key), host: spelled },
      ),
    );
    expect(await kept(world(), key)).toBeNull();
    await world().revoke(client.installationId);
    expect(await pluck(client.position(at(1)), 'status')).toBe(404);
  });

  test('answers 400 to a body or proof the contract does not allow', async () => {
    const { client, key } = await active();
    const body = { ...client.destination(), attemptId: client.attemptId, ...at(1), mode: 'take' };
    const { mode: _mode, ...modeless } = body;
    for (const [sent, headers] of [
      ['{', proof(client.key)],
      [{ ...body, extra: true }, proof(client.key)],
      [modeless, proof(client.key)],
      [{ ...body, mode: 'force' }, proof(client.key)],
      [{ ...body, count: 0 }, proof(client.key)],
      [{ ...body, count: 1.5 }, proof(client.key)],
      [{ ...body, count: Number.MAX_SAFE_INTEGER + 1 }, proof(client.key)],
      [{ ...body, marker: 'one' }, proof(client.key)],
      [JSON.stringify(body).replace('{', '{"count":9,'), proof(client.key)],
      [body, {}],
    ] as const) {
      const answer = await machine(world(), 'position', sent, headers);
      expect([answer.status, answer.text]).toEqual([400, '']);
    }
    expect(await kept(world(), key)).toBeNull();
  });

  test('answers 503 while storage, the row or the administrator cannot be read', async () => {
    await using on = await createWorld();
    const { client, key } = await active(on);
    const stands = at(2);
    await client.position(stands);
    const unavailable = async () => {
      expect(await pluck(client.position(at(3)), 'status')).toBe(503);
      expect(await pluck(client.position(at(3), 'compare'), 'status')).toBe(503);
    };
    on.seams.failReads = true;
    await unavailable();
    on.seams.failReads = false;
    for (const how of ['demoted', 'removed', 'failing'] as const) {
      const restore = loseStanding(on, how);
      await unavailable();
      restore();
    }
    const original = (await on.storage().get(key))!;
    for (const damaged of ['{', '{"version":2}', '{"version":1,"count":2}']) {
      const bytes = new TextEncoder().encode(damaged);
      await on.storage().put(key, bytes);
      await unavailable();
      expect(await on.storage().get(key)).toEqual(bytes);
    }
    await on.storage().put(key, original);
    on.seams.failWrites = true;
    expect(await pluck(client.position(at(3)), 'status')).toBe(503);
    on.seams.failWrites = false;
    expect(await kept(on, key)).toMatchObject(stands);
    expect(await refusals(on, client.installationId)).toEqual([]);
  });

  test('a write that loses is judged again once, then 503', async () => {
    await using on = await createWorld();
    const { client } = await active(on);
    on.seams.loseWrites = 1;
    expect(await pluck(client.position(at(1)), 'json')).toEqual({ accepted: true });
    on.seams.loseWrites = 2;
    expect(await pluck(client.position(at(2)), 'status')).toBe(503);
  });

  test('two hosts on one storage never accept two markers for one count', async () => {
    await using first = await createWorld();
    const { client, key } = await active(first);
    // The second host's own enrollment. A listener at another address refuses the pinned `Host`.
    const second = createWorkerEnrollment({
      storage: first.storage(),
      now: first.clock.now,
      standing: async () => 'administrator',
      audit: async () => {},
      presence: {
        disconnect() {},
        read: async () => () => ({ state: 'offline', connections: [] }),
      },
    });
    for (const count of [1, 2]) {
      const [slower, faster] = [at(count), at(count)];
      const gate = first.seams.hold('commit', 'position:');
      const pending = client.position(slower);
      await reached(gate, pending);
      const { attemptId } = client;
      expect(
        await second.position(client.destination(), attemptId, client.key, faster, 'take'),
      ).toEqual({ accepted: true });
      gate.release();
      expect(await pluck(pending, 'json')).toEqual({ accepted: false });
      expect(await kept(first, key)).toMatchObject(faster);
    }
  });

  test('a pairing revoked or replaced while it is judged keeps no position', async () => {
    await using on = await createWorld();
    const { client, key } = await active(on);
    const gate = on.seams.hold('commit', 'position:');
    const pending = client.position(at(1));
    await reached(gate, pending);
    await on.revoke(client.installationId);
    gate.release();
    expect(await pluck(pending, 'status')).toBe(404);
    expect(await kept(on, key)).toBeNull();
  });
});

describe('AC5 a revocation is ordered by what was stored, not by a clock', () => {
  const MINUTE = 60 * 1000;

  /** A paired installation, ready to start again under a new key. */
  async function installed(world: World) {
    const { code, scopeId } = await world.code();
    const client = peer(world, scopeId);
    await client.pair(code);
    return { client, scopeId };
  }

  function startsAgain(client: ReturnType<typeof peer>, code: string) {
    client.attemptId = crypto.randomUUID();
    client.key = newKey();
    return client.start(code, 1);
  }

  test('a code made before it is refused when the clock has moved back', async () => {
    await using world = await createWorld();
    const { client, scopeId } = await installed(world);
    const { code } = await world.code();
    world.clock.advance(-MINUTE);
    await world.revoke(client.installationId);
    expect(await pluck(startsAgain(client, code), 'json')).toEqual(REFUSED);
    await unspent(world, scopeId, code);
  });

  test('a code made after it works when the clock has moved back', async () => {
    await using world = await createWorld();
    const { client } = await installed(world);
    await world.revoke(client.installationId);
    world.clock.advance(-MINUTE);
    const { code } = await world.code();
    expect(await pluck(startsAgain(client, code), 'json')).toEqual({ ok: true });
  });

  test('a code made before it stays refused after the installation pairs again', async () => {
    await using world = await createWorld();
    const { client } = await installed(world);
    const { code } = await world.code();
    await world.revoke(client.installationId);
    const fresh = await world.code();
    expect(await pluck(startsAgain(client, fresh.code), 'json')).toEqual({ ok: true });
    expect(await pluck(startsAgain(client, code), 'json')).toEqual(REFUSED);
  });

  test('a code written while the revocation is committing is refused', async () => {
    await using world = await createWorld();
    const { client } = await installed(world);
    const gate = world.seams.hold('commit', 'pairing:');
    const revoking = world.revoke(client.installationId);
    await reached(gate, revoking);
    const { code } = await world.code();
    gate.release();
    expect(await pluck(revoking, 'fault')).toBeUndefined();
    expect(await pluck(startsAgain(client, code), 'json')).toEqual(REFUSED);
  });

  test('a code whose write the revocation overtakes is made after it, and works', async () => {
    await using world = await createWorld();
    const { client } = await installed(world);
    const gate = world.seams.hold('commit', 'code:');
    const creating = world.code();
    await reached(gate, creating);
    await world.revoke(client.installationId);
    gate.release();
    const { code } = await creating;
    expect(await pluck(startsAgain(client, code), 'json')).toEqual({ ok: true });
  });

  test('two revocations at once take different places, so neither lets an earlier code through', async () => {
    await using world = await createWorld();
    const first = await installed(world);
    const second = await installed(world);
    const gate = world.seams.hold('commit', 'pairing:');
    const revoking = world.revoke(first.client.installationId);
    await reached(gate, revoking);
    await world.revoke(second.client.installationId);
    // Made after the second revocation and before the first one commits.
    const { code } = await world.code();
    gate.release();
    expect(await pluck(revoking, 'fault')).toBeUndefined();
    expect(await pluck(startsAgain(first.client, code), 'json')).toEqual(REFUSED);
    expect(await pluck(startsAgain(second.client, code), 'json')).toEqual({ ok: true });
  });
});
