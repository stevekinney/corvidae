import { describe, expect, spyOn, test } from 'bun:test';

import { encodeEnrollmentRecord, ENROLLMENT_RECORD_VERSION } from './enrollment-record.ts';
import { ENROLLMENT_STORAGE_KEY } from './enrollment-store.ts';
import { createWorkerBinding } from './worker-binding.ts';
import {
  ADAPTER_MARKER,
  admit,
  approving,
  barrier,
  bindingOf,
  closed,
  configuration,
  createControlPlane,
  createInstallation,
  discardOf,
  GRANT_END,
  identifier,
  installationIdOf,
  ORIGIN,
  OTHER_ORIGIN,
  OTHER_OWNER,
  OWNER,
  SCOPE,
  SECRET_MARKER,
  START,
  type Fault,
  type Installation,
} from './worker-host.test-support.ts';

async function enrolled(installation: Installation = createInstallation()) {
  const host = installation.host();
  expect(await host.enroll(approving())).toEqual({ ok: true, generation: 1, secrets: 'removed' });
  return { ...installation, installation, first: host };
}

async function stateOf(installation: Installation) {
  const binding = await bindingOf(installation);
  return binding.state;
}

/** The only secret left is the one the record names as current. */
async function expectOneCurrentSecret(installation: Installation): Promise<void> {
  const { binding } = await installation.record();
  if (binding.state !== 'active') throw new Error(`not active: ${binding.state}`);
  expect([...installation.secrets.entries.keys()]).toEqual([binding.secretReference]);
  expect(binding.staged).toBeUndefined();
}

describe('enrollment and restart', () => {
  test('asks for explicit approval of the configured control plane and principal', async () => {
    const installation = createInstallation();
    const operator = approving();
    await installation.host().enroll(operator);
    const { installationId, binding } = await installation.record();
    expect(operator.asked).toEqual([
      {
        origin: ORIGIN,
        scopeId: SCOPE,
        installationId,
        principalId: OWNER,
        attemptId: binding.state === 'active' ? binding.attemptId : '',
        generation: 1,
      },
    ]);
  });

  test('keeps the installation and binding across a restart and admits the new session', async () => {
    const installation = await enrolled();
    const before = await installation.record();
    const restarted = installation.installation.host();
    const session = await admit(restarted);
    const after = await installation.record();
    expect(after.installationId).toBe(before.installationId);
    expect(after.binding).toEqual(before.binding);
    expect(session.generation).toBe(1);
    expect(session.currentAuthority()).toEqual({ ok: true });
    expect(await session.revalidate()).toEqual({ ok: true });
    expect(await restarted.enroll(approving())).toEqual({ ok: false, code: 'already_bound' });
  });

  test('claims nothing until the operator approves, and a declined attempt leaves no secret', async () => {
    const installation = createInstallation();
    const host = installation.host();
    expect(await host.enroll(approving(false))).toEqual({
      ok: false,
      code: 'confirmation_declined',
    });
    expect(installation.control.sent.map((command) => command.kind)).toEqual(['start']);
    expect(await bindingOf(installation)).toEqual({ state: 'unpaired' });
    expect(installation.secrets.entries.size).toBe(0);
    expect(await host.open()).toEqual({ ok: false, code: 'not_bound' });
  });

  test('waits for the owner, then resumes the same attempt', async () => {
    const installation = createInstallation();
    installation.control.state.autoConfirm = false;
    const host = installation.host();
    const operator = approving();
    expect(await host.enroll(operator)).toEqual({ ok: false, code: 'awaiting_confirmation' });
    expect(operator.asked).toEqual([]);
    const { installationId } = await installation.record();
    await installation.control.ownerConfirms(installationId);
    expect(await installation.host().enroll(operator)).toMatchObject({ ok: true });
    expect(installation.control.sent.filter(({ kind }) => kind === 'start')).toHaveLength(1);
    await expectOneCurrentSecret(installation);
  });

  test('a confirmation that cannot be asked keeps the attempt for a retry', async () => {
    const installation = createInstallation();
    const host = installation.host();
    const result = await host.enroll({
      confirm: async () => {
        throw new Error(ADAPTER_MARKER);
      },
    });
    expect(result).toEqual({ ok: false, code: 'confirmation_unavailable' });
    expect(await stateOf(installation)).toBe('pairing');
    expect(await host.enroll(approving())).toMatchObject({ ok: true, generation: 1 });
  });

  test('only an answer of true approves', async () => {
    const installation = createInstallation();
    const confirm = async () => 'yes' as unknown as boolean;
    expect(await installation.host().enroll({ confirm })).toEqual({
      ok: false,
      code: 'confirmation_declined',
    });
  });

  test('takes the confirmation callback before the first await', async () => {
    const installation = createInstallation();
    const input = approving();
    const request: { confirm: typeof input.confirm } = { confirm: input.confirm };
    const pending = installation.host().enroll(request);
    request.confirm = async () => false;
    expect(await pending).toMatchObject({ ok: true });
  });

  test.each([START + 300_000, START + 300_001])(
    'ends an attempt at its expiry instant (%i) and starts a new one on retry',
    async (later) => {
      const installation = createInstallation();
      installation.control.state.autoConfirm = false;
      const host = installation.host();
      await host.enroll(approving());
      installation.time.now = later;
      expect(await host.enroll(approving())).toEqual({ ok: false, code: 'expired' });
      expect(await bindingOf(installation)).toEqual({ state: 'unpaired' });
      expect(installation.secrets.entries.size).toBe(0);
      installation.control.state.autoConfirm = true;
      expect(await host.enroll(approving())).toEqual({
        ok: true,
        generation: 2,
        secrets: 'removed',
      });
    },
  );

  test('a claim that loses the race with expiry is reported as expired', async () => {
    const installation = createInstallation();
    const result = await installation.host().enroll({
      confirm: async () => {
        installation.time.now = START + 300_000;
        return true;
      },
    });
    expect(result).toEqual({ ok: false, code: 'expired' });
    expect(installation.secrets.entries.size).toBe(0);
  });

  test('refuses a controller whose generation is behind the one already confirmed', async () => {
    const installation = await enrolled();
    await installation.first.unpair();
    installation.control.bindings.clear();
    expect(await installation.first.enroll(approving())).toEqual({
      ok: false,
      code: 'stale_generation',
    });
    expect(installation.secrets.entries.size).toBe(0);
  });
});

describe('what cannot replace a binding or open admission', () => {
  test('a second control plane', async () => {
    const installation = await enrolled();
    const bytes = await installation.text();
    const elsewhere = createControlPlane(() => installation.time.now, OTHER_ORIGIN);
    const other = createWorkerBinding(
      { origin: OTHER_ORIGIN, scopeId: SCOPE },
      {
        storage: installation.storage,
        secrets: installation.secrets.store,
        controller: elsewhere.controller,
        createCredential: async () => ({ keyId: identifier(1), secret: SECRET_MARKER }),
        now: () => installation.time.now,
      },
    );
    for (const operation of [other.enroll(approving()), other.open(), other.rotate()]) {
      expect(await operation).toEqual({ ok: false, code: 'bound_elsewhere' });
    }
    expect(await installation.text()).toBe(bytes);
    expect(elsewhere.faults.counts.size).toBe(0);
  });

  test('a changed scope is a different control plane', async () => {
    const installation = await enrolled();
    const other = installation.installation.host({ scopeId: identifier(5) });
    expect(await other.open()).toEqual({ ok: false, code: 'bound_elsewhere' });
  });

  test('a stolen pairing transcript replayed by another installation', async () => {
    const victim = createInstallation();
    victim.control.state.autoConfirm = false;
    await victim.host().enroll(approving());
    const stolen = await victim.record();
    const thief = createInstallation(victim.control);
    // The thief holds every public value of the attempt and none of its secret.
    await thief.base.put(ENROLLMENT_STORAGE_KEY, encodeEnrollmentRecord(stolen));
    // The thief's host drops the attempt it has no secret for, and may not take its place.
    expect(await thief.host().enroll(approving())).toEqual({
      ok: false,
      code: 'controller_refused',
    });
    expect(await thief.host().open()).toEqual({ ok: false, code: 'not_bound' });
    await victim.control.ownerConfirms(stolen.installationId);
    expect(await victim.host().enroll(approving())).toMatchObject({ ok: true });
    await expectOneCurrentSecret(victim);
  });

  test('a late claim acknowledgement after the binding was removed and replaced', async () => {
    const installation = createInstallation();
    const slow = installation.host();
    // The third send of the run would be a later operation; the second is the first claim.
    const held = barrier();
    const controller = installation.control.controller;
    const send = controller.send;
    let parked = false;
    Object.assign(controller, {
      send: async (...input: Parameters<typeof send>) => {
        const answer = await send(...input);
        if (input[0].kind === 'claim' && !parked) {
          parked = true;
          await held.pause();
        }
        return answer;
      },
    });
    const late = slow.enroll(approving());
    await held.entered;
    const operator = installation.host();
    expect(await operator.unpair()).toMatchObject({ ok: true, remoteRevocation: 'confirmed' });
    expect(await operator.enroll(approving())).toMatchObject({ ok: true, generation: 2 });
    const bytes = await installation.text();
    held.release();
    expect(await late).toEqual({ ok: false, code: 'conflict' });
    expect(await installation.text()).toBe(bytes);
    await expectOneCurrentSecret(installation);
  });

  test('a generation the owner revoked', async () => {
    const installation = await enrolled();
    const session = await admit(installation.first);
    const { installationId } = await installation.record();
    await installation.control.ownerRevokes(installationId);
    expect(await session.revalidate()).toEqual(closed('revoked', 'grant_revoked'));
    expect(await stateOf(installation)).toBe('revoked');
    expect(installation.secrets.entries.size).toBe(0);
    const restarted = installation.installation.host();
    expect(await restarted.open()).toEqual({ ok: false, code: 'revoked' });
    expect(await restarted.rotate()).toEqual({ ok: false, code: 'revoked' });
    expect(await restarted.enroll(approving())).toEqual({ ok: false, code: 'unpair_required' });
    expect(await restarted.unpair()).toMatchObject({ ok: true, remoteRevocation: 'confirmed' });
  });

  test('a revocation first seen at open', async () => {
    const installation = await enrolled();
    await installation.control.ownerRevokes(await installationIdOf(installation));
    expect(await installation.first.open()).toEqual({ ok: false, code: 'revoked' });
    expect(await stateOf(installation)).toBe('revoked');
    expect(installation.secrets.entries.size).toBe(0);
  });

  test('an attempt the owner revoked before it was claimed', async () => {
    const installation = createInstallation();
    installation.control.state.autoConfirm = false;
    const host = installation.host();
    await host.enroll(approving());
    await installation.control.ownerRevokes(await installationIdOf(installation));
    expect(await host.enroll(approving())).toEqual({ ok: false, code: 'revoked' });
    expect(installation.secrets.entries.size).toBe(0);
  });
});

describe('replacing the controller or principal', () => {
  test('a new control plane does not inherit an unconfirmed revocation', async () => {
    const installation = await enrolled();
    Object.assign(installation.control.controller, { send: async () => ({ ok: false }) });
    expect(await installation.first.unpair()).toMatchObject({ remoteRevocation: 'unconfirmed' });
    const same = installation.installation.host();
    await same.enroll(approving(false));
    const kept = await installation.record();
    expect(kept.unpairedRevocation).toBe('unconfirmed');

    const elsewhere = createControlPlane(() => installation.time.now, OTHER_ORIGIN);
    const other = createWorkerBinding(
      { origin: OTHER_ORIGIN, scopeId: SCOPE },
      {
        storage: installation.storage,
        secrets: installation.secrets.store,
        controller: elsewhere.controller,
        createCredential: async () => ({ keyId: identifier(1), secret: SECRET_MARKER }),
        now: () => installation.time.now,
      },
    );
    await other.enroll(approving(false));
    const moved = await installation.record();
    expect(moved.unpairedRevocation).toBeUndefined();
  });

  test('a different principal needs an unpair and a fresh approval', async () => {
    const installation = await enrolled();
    const session = await admit(installation.first);
    const record = installation.control.bindings.get(await installationIdOf(installation))!;
    record.record = { ...record.record, ownerId: OTHER_OWNER };
    expect(await session.revalidate()).toEqual(closed('revoked', 'grant_principal_mismatch'));
    expect(await installation.first.open()).toEqual({ ok: false, code: 'principal_changed' });
    expect(await bindingOf(installation)).toMatchObject({ principalId: OWNER });

    await installation.first.unpair();
    installation.control.state.ownerId = OTHER_OWNER;
    installation.control.bindings.clear();
    installation.control.bindings.set(await installationIdOf(installation), {
      revision: 1,
      record: { ...record.record, state: 'revoked' },
    });
    const operator = approving();
    expect(await installation.first.enroll(operator)).toMatchObject({ ok: true });
    expect(operator.asked.map(({ principalId }) => principalId)).toEqual([OTHER_OWNER]);
  });

  test('a replacement control plane starts its own generations after an unpair', async () => {
    const installation = await enrolled();
    await installation.first.rotate();
    await installation.first.unpair();
    const elsewhere = createControlPlane(() => installation.time.now, OTHER_ORIGIN);
    const moved = createWorkerBinding(
      { origin: OTHER_ORIGIN, scopeId: SCOPE },
      {
        storage: installation.storage,
        secrets: installation.secrets.store,
        controller: elsewhere.controller,
        createCredential: async () => ({ keyId: identifier(1), secret: SECRET_MARKER }),
        now: () => installation.time.now,
      },
    );
    const operator = approving();
    expect(await moved.enroll(operator)).toEqual({ ok: true, generation: 1, secrets: 'removed' });
    expect(operator.asked.map(({ origin }) => origin)).toEqual([OTHER_ORIGIN]);
  });

  function handToAnotherOwner(installation: Installation): void {
    const [entry] = [...installation.control.bindings.values()];
    entry!.record = { ...entry!.record, ownerId: OTHER_OWNER };
    installation.control.state.ownerId = OTHER_OWNER;
  }

  test('a principal that changes during the claim is refused', async () => {
    const installation = createInstallation();
    const result = await installation.host().enroll({
      confirm: async () => {
        handToAnotherOwner(installation);
        return true;
      },
    });
    expect(result).toEqual({ ok: false, code: 'principal_changed' });
    expect(await stateOf(installation)).toBe('confirmed');
  });

  test('a principal that changes before a resumed claim is refused', async () => {
    const installation = createInstallation();
    installation.control.faults.plan({ kind: 'send', at: 2, mode: 'fail' });
    await installation.host().enroll(approving());
    installation.control.faults.plan(undefined);
    handToAnotherOwner(installation);
    const calls = installation.control.sent.length;
    const operator = approving();
    expect(await installation.host().enroll(operator)).toEqual({
      ok: false,
      code: 'principal_changed',
    });
    expect(operator.asked).toEqual([]);
    expect(installation.control.sent).toHaveLength(calls);
  });

  test('a start the controller accepts but cannot show keeps the attempt', async () => {
    const installation = createInstallation();
    Object.assign(installation.control.controller, { observe: async () => undefined });
    expect(await installation.host().enroll(approving())).toEqual({
      ok: false,
      code: 'controller_unavailable',
    });
    expect(await stateOf(installation)).toBe('pairing');
  });

  /** An attempt the operator approved whose claim never reached the controller. */
  async function confirmedOnly(): Promise<Installation> {
    const installation = createInstallation();
    installation.control.faults.plan({ kind: 'send', at: 2, mode: 'fail' });
    await installation.host().enroll(approving());
    installation.control.faults.plan(undefined);
    expect(await stateOf(installation)).toBe('confirmed');
    return installation;
  }

  test('an approved attempt the controller no longer has is dropped, not restarted', async () => {
    const installation = await confirmedOnly();
    installation.control.bindings.clear();
    const calls = installation.control.sent.length;
    expect(await installation.host().enroll(approving())).toEqual({
      ok: false,
      code: 'controller_refused',
    });
    expect(installation.control.sent).toHaveLength(calls);
    expect(await stateOf(installation)).toBe('unpaired');
  });

  test('a claim the controller refuses never becomes an active binding', async () => {
    const installation = await confirmedOnly();
    Object.assign(installation.control.controller, { send: async () => ({ ok: false }) });
    expect(await installation.host().enroll(approving())).toEqual({
      ok: false,
      code: 'controller_refused',
    });
    expect(await stateOf(installation)).toBe('confirmed');
  });

  test('an answer without a principal is never approved', async () => {
    const installation = createInstallation();
    const { observe } = installation.control.controller;
    Object.assign(installation.control.controller, {
      observe: async (...input: Parameters<typeof observe>) => {
        const view = await observe(...input);
        return view && { status: view.status };
      },
    });
    const operator = approving();
    expect(await installation.host().enroll(operator)).toEqual({
      ok: false,
      code: 'controller_refused',
    });
    expect(operator.asked).toEqual([]);
  });

  test('a rotation the controller refuses keeps the binding', async () => {
    const installation = await enrolled();
    Object.assign(installation.control.controller, { send: async () => ({ ok: false }) });
    expect(await installation.first.rotate()).toEqual({ ok: false, code: 'controller_refused' });
    expect(await stateOf(installation)).toBe('active');
    expect(installation.secrets.entries.size).toBe(2);
  });

  test.each([
    ['open', (installation: Installation) => installation.host().open()],
    ['rotate', (installation: Installation) => installation.host().rotate()],
  ])('%s reports a missing machine secret and asks the controller nothing', async (_n, run) => {
    const installation = await enrolled();
    installation.secrets.entries.clear();
    installation.control.faults.plan(undefined);
    expect(await run(installation)).toEqual({ ok: false, code: 'secret_unavailable' });
    expect(installation.control.faults.counts.size).toBe(0);
  });

  test('a rotation reports an old secret it could not delete', async () => {
    const installation = await enrolled();
    installation.faults.plan({ kind: 'delete', at: 1, mode: 'fail' });
    expect(await installation.first.rotate()).toEqual({
      ok: true,
      generation: 2,
      secrets: 'retained',
    });
  });

  test('a session closes when another process rotates the key', async () => {
    const installation = await enrolled();
    const session = await admit(installation.first);
    await installation.host().rotate();
    expect(await session.revalidate()).toEqual(closed('changed', 'generation_changed'));
  });

  test('a session closes when another process moves to another control plane', async () => {
    const installation = await enrolled();
    const session = await admit(installation.first);
    await installation.host().unpair();
    const elsewhere = createControlPlane(() => installation.time.now, OTHER_ORIGIN);
    const moved = createWorkerBinding(
      { origin: OTHER_ORIGIN, scopeId: SCOPE },
      {
        storage: installation.storage,
        secrets: installation.secrets.store,
        controller: elsewhere.controller,
        createCredential: async () => ({ keyId: identifier(1), secret: SECRET_MARKER }),
        now: () => installation.time.now,
      },
    );
    expect(await moved.enroll(approving())).toMatchObject({ ok: true, generation: 1 });
    expect(await session.revalidate()).toEqual(closed('changed', 'generation_changed'));
  });

  test('open refuses a generation this host did not reach', async () => {
    const installation = await enrolled();
    const [entry] = [...installation.control.bindings.values()];
    entry!.record = { ...entry!.record, generation: 2 };
    expect(await installation.first.open()).toEqual({ ok: false, code: 'stale_generation' });
  });

  test('a rotation of a revoked generation records the revocation', async () => {
    const installation = await enrolled();
    await installation.control.ownerRevokes(await installationIdOf(installation));
    expect(await installation.first.rotate()).toEqual({ ok: false, code: 'revoked' });
    expect(await stateOf(installation)).toBe('revoked');
    expect(installation.secrets.entries.size).toBe(0);
  });

  async function expectNamedUntilDeleted(installation: Installation): Promise<void> {
    installation.faults.plan(undefined);
    expect(installation.secrets.entries.size).toBe(1);
    expect(await discardOf(installation)).toEqual([...installation.secrets.entries.keys()]);
    expect(await installation.host().status()).toMatchObject({ pendingSecretDeletions: 1 });
    await installation.host().unpair();
    expect(installation.secrets.entries.size).toBe(0);
  }

  test('a secret that cannot be deleted after a revocation stays named', async () => {
    const installation = await enrolled();
    await installation.control.ownerRevokes(await installationIdOf(installation));
    installation.faults.plan({ kind: 'delete', at: 1, mode: 'fail' });
    await installation.host().open();
    await expectNamedUntilDeleted(installation);
  });

  test('a secret that cannot be deleted after a declined attempt stays named', async () => {
    const installation = createInstallation();
    installation.faults.plan({ kind: 'delete', at: 1, mode: 'fail' });
    await installation.host().enroll(approving(false));
    await expectNamedUntilDeleted(installation);
  });
});

describe('concurrent operations', () => {
  test('two claimants of an empty store commit one attempt', async () => {
    const installation = createInstallation();
    const held = installation.faults.hold('createCredential');
    const first = installation.host().enroll(approving());
    await held.entered;
    const second = await installation.host().enroll(approving());
    held.release();
    expect(second).toMatchObject({ ok: true, generation: 1 });
    expect(await first).toEqual({ ok: false, code: 'conflict' });
    await expectOneCurrentSecret(installation);
    expect(await admit(installation.host())).toMatchObject({ generation: 1 });
  });

  test('two claimants of one confirmed attempt keep one binding', async () => {
    const installation = createInstallation();
    const held = barrier();
    const first = installation.host().enroll({
      confirm: async () => {
        await held.pause();
        return true;
      },
    });
    await held.entered;
    expect(await installation.host().enroll(approving())).toMatchObject({ ok: true });
    const bytes = await installation.text();
    held.release();
    expect(await first).toEqual({ ok: false, code: 'conflict' });
    expect(await installation.text()).toBe(bytes);
    await expectOneCurrentSecret(installation);
  });

  test('rotation replaces the key and generation and closes the old session', async () => {
    const installation = await enrolled();
    const session = await admit(installation.first);
    const [before] = [...installation.secrets.entries.keys()];
    expect(await installation.first.rotate()).toEqual({
      ok: true,
      generation: 2,
      secrets: 'removed',
    });
    expect(session.currentAuthority()).toEqual(closed('changed', 'generation_changed'));
    expect(installation.secrets.entries.has(before!)).toBe(false);
    await expectOneCurrentSecret(installation);
    expect(await admit(installation.installation.host())).toMatchObject({ generation: 2 });
  });

  test('a rotation the controller applied but never answered is finished by open', async () => {
    const installation = await enrolled();
    installation.control.faults.plan({ kind: 'send', at: 1, mode: 'lost' });
    expect(await installation.first.rotate()).toEqual({
      ok: false,
      code: 'controller_unavailable',
    });
    installation.control.faults.plan(undefined);
    const restarted = installation.installation.host();
    expect(await admit(restarted)).toMatchObject({ generation: 2 });
    await installation.installation.host().open();
    await expectOneCurrentSecret(installation);
  });

  test('a rotation the controller never received is retried with the same key', async () => {
    const installation = await enrolled();
    installation.control.faults.plan({ kind: 'send', at: 1, mode: 'fail' });
    await installation.first.rotate();
    const staged = await bindingOf(installation);
    expect(await admit(installation.installation.host())).toMatchObject({ generation: 1 });
    installation.control.faults.plan(undefined);
    expect(await installation.first.rotate()).toMatchObject({ ok: true, generation: 2 });
    const { binding } = await installation.record();
    expect(binding.state === 'active' && binding.keyId).toBe(
      staged.state === 'active' ? staged.staged!.keyId : '',
    );
  });

  test.each([
    ['before the controller receives the rotation', false],
    ['after the controller applies the rotation', true],
  ])('a rotation racing an unpair, parked %s', async (_name, applied) => {
    const installation = await enrolled();
    const { installationId } = await installation.record();
    const held = barrier();
    const controller = installation.control.controller;
    const send = controller.send;
    Object.assign(controller, {
      send: async (...input: Parameters<typeof send>) => {
        if (input[0].kind !== 'rotate') return send(...input);
        if (applied) {
          const answer = await send(...input);
          await held.pause();
          return answer;
        }
        await held.pause();
        return send(...input);
      },
    });
    const rotating = installation.first.rotate();
    await held.entered;
    expect(await installation.host().unpair()).toEqual({
      ok: true,
      local: 'removed',
      remoteRevocation: 'confirmed',
      secrets: 'removed',
    });
    held.release();
    expect(await rotating).toMatchObject({ ok: false });
    expect(installation.control.bindings.get(installationId)!.record.state).toBe('revoked');
    const record = await installation.record();
    expect(record.binding).toEqual({ state: 'unpaired' });
    expect(record.generation).toBe(applied ? 2 : 1);
    expect(installation.secrets.entries.size).toBe(0);
  });

  test('an unpair between storing a replacement secret and recording it leaves no orphan', async () => {
    const installation = await enrolled();
    const held = installation.faults.hold('put');
    const rotating = installation.first.rotate();
    await held.entered;
    expect(await installation.host().unpair()).toMatchObject({ ok: true });
    held.release();
    expect(await rotating).toEqual({ ok: false, code: 'conflict' });
    expect(installation.secrets.entries.size).toBe(0);
  });

  test('a late secret that is still named is not named twice', async () => {
    const installation = createInstallation();
    const held = barrier();
    const { put } = installation.secrets.store;
    let parked = false;
    Object.assign(installation.secrets.store, {
      put: async (reference: string, secret: string) => {
        if (!parked) {
          parked = true;
          await held.pause();
        }
        await put(reference, secret);
      },
    });
    const first = installation.host().enroll(approving());
    await held.entered;
    await installation.host().enroll(approving());
    const bytes = await installation.text();
    installation.faults.plan({ kind: 'delete', at: 1, mode: 'fail' });
    held.release();
    expect(await first).toEqual({ ok: false, code: 'conflict' });
    expect(await installation.text()).toBe(bytes);
    expect(await discardOf(installation)).toHaveLength(1);
  });

  test('an unpair by another process before the admission is read back refuses the open', async () => {
    const installation = await enrolled();
    const held = installation.faults.hold('write');
    const opening = installation.first.open();
    await held.entered;
    await installation.host().unpair();
    held.release();
    expect(await opening).toEqual({ ok: false, code: 'conflict' });
  });

  test('a secret written after its reference was discarded is deleted by its writer', async () => {
    const installation = createInstallation();
    const held = barrier();
    const { put } = installation.secrets.store;
    let parked = false;
    Object.assign(installation.secrets.store, {
      put: async (reference: string, secret: string) => {
        if (!parked) {
          parked = true;
          await held.pause();
        }
        await put(reference, secret);
      },
    });
    const first = installation.host().enroll(approving());
    await held.entered;
    // The second host finds the reference without a secret and starts over.
    expect(await installation.host().enroll(approving())).toMatchObject({ ok: true });
    held.release();
    expect(await first).toEqual({ ok: false, code: 'conflict' });
    await expectOneCurrentSecret(installation);
  });

  test('a late secret whose delete fails stays named in the record', async () => {
    const installation = await enrolled();
    const held = barrier();
    const { put } = installation.secrets.store;
    Object.assign(installation.secrets.store, {
      put: async (reference: string, secret: string) => {
        await held.pause();
        await put(reference, secret);
      },
    });
    const rotating = installation.first.rotate();
    await held.entered;
    await installation.host().unpair();
    // The next operation sweeps the discarded references out of the record.
    await installation.host().unpair();
    expect(await discardOf(installation)).toEqual([]);
    installation.faults.plan({ kind: 'delete', at: 1, mode: 'fail' });
    held.release();
    expect(await rotating).toEqual({ ok: false, code: 'conflict' });
    installation.faults.plan(undefined);
    expect(installation.secrets.entries.size).toBe(1);
    expect(await discardOf(installation)).toEqual([...installation.secrets.entries.keys()]);
    await installation.host().unpair();
    expect(installation.secrets.entries.size).toBe(0);
  });

  test('a newer open supersedes the older session here and in another process', async () => {
    const installation = await enrolled();
    const older = await admit(installation.first);
    const newer = await admit(installation.first);
    expect(older.currentAuthority()).toEqual(closed('changed', 'generation_changed'));
    const elsewhere = await admit(installation.installation.host());
    expect(await newer.revalidate()).toEqual(closed('changed', 'generation_changed'));
    expect(await elsewhere.revalidate()).toEqual({ ok: true });
  });

  test.each([
    ['the controller is asked', 'observe'],
    ['the admitted record is read back', 'read'],
  ] as const)('an unpair while %s refuses the open', async (_name, kind) => {
    const installation = await enrolled();
    const held =
      kind === 'observe'
        ? installation.control.faults.hold('observe')
        : (() => {
            // The second read of an open is the one after its admitting write.
            const gate = barrier();
            const get = installation.storage.get.bind(installation.storage);
            let reads = 0;
            Object.assign(installation.storage, {
              get: async (key: string) => {
                const value = await get(key);
                if (key === ENROLLMENT_STORAGE_KEY && (reads += 1) === 2) await gate.pause();
                return value;
              },
            });
            return gate;
          })();
    const opening = installation.first.open();
    await held.entered;
    await installation.first.unpair();
    held.release();
    expect(await opening).toEqual({ ok: false, code: 'conflict' });
  });

  test('a grant that expires while the admission is recorded refuses the open', async () => {
    const installation = await enrolled();
    const held = installation.faults.hold('write');
    const opening = installation.first.open();
    await held.entered;
    installation.time.now = GRANT_END;
    held.release();
    expect(await opening).toEqual({ ok: false, code: 'expired' });
  });
});

/**
 * Retries a faulted operation from new processes. The first retry may only clear up what the fault
 * left behind; the second must complete.
 */
async function expectRetryCompletes(attempt: () => Promise<{ ok: boolean }>): Promise<void> {
  const first = await attempt();
  const settled = first.ok ? first : await attempt();
  expect(settled).toMatchObject({ ok: true });
}

/** Every step a clean run of the operation takes, each failing before and after its effect. */
async function faultsOf(
  prepare: () => Promise<Installation>,
  operate: (installation: Installation) => Promise<unknown>,
): Promise<Array<[string, Fault, boolean]>> {
  const installation = await prepare();
  installation.faults.plan(undefined);
  installation.control.faults.plan(undefined);
  await operate(installation);
  const cases: Array<[string, Fault, boolean]> = [];
  for (const [faults, fromControl] of [
    [installation.faults, false],
    [installation.control.faults, true],
  ] as const) {
    for (const [kind, total] of faults.counts) {
      for (let at = 1; at <= total; at += 1) {
        for (const mode of ['fail', 'lost'] as const) {
          cases.push([`${kind} ${at} ${mode}`, { kind, at, mode }, fromControl]);
        }
      }
    }
  }
  return cases;
}

async function interrupt<Value>(
  installation: Installation,
  fault: Fault,
  fromControl: boolean,
  operate: () => Promise<Value>,
): Promise<Value> {
  const faults = fromControl ? installation.control.faults : installation.faults;
  faults.plan(fault);
  const result = await operate();
  faults.plan(undefined);
  return result;
}

describe('every failed step of an enrollment', async () => {
  const enroll = (installation: Installation) => installation.host().enroll(approving());
  const cases = await faultsOf(async () => createInstallation(), enroll);

  test('covers each write, secret step and controller call', () => {
    const steps = cases.map(([name]) => name);
    for (const step of ['write 1', 'write 2', 'write 3', 'write 4', 'put 1', 'send 1', 'send 2']) {
      expect(steps).toContain(`${step} fail`);
      expect(steps).toContain(`${step} lost`);
    }
  });

  test.each(cases)('%s leaves nothing active and a retry completes', async (_n, fault, control) => {
    const installation = createInstallation();
    await interrupt(installation, fault, control, () => enroll(installation));
    const text = await installation.text();
    if (text) {
      const { binding, discard } = await installation.record();
      const named = [
        ...discard,
        ...('secretReference' in binding ? [binding.secretReference] : []),
      ];
      // No secret exists that the record does not name.
      for (const reference of installation.secrets.entries.keys()) {
        expect(named).toContain(reference);
      }
      if (binding.state !== 'active') {
        expect(await installation.host().open()).toMatchObject({ ok: false });
      }
    } else {
      expect(installation.secrets.entries.size).toBe(0);
    }
    await expectRetryCompletes(async () => {
      const result = await enroll(installation);
      return { ok: result.ok || result.code === 'already_bound' };
    });
    await expectOneCurrentSecret(installation);
    expect(await admit(installation.host())).toMatchObject({
      currentAuthority: expect.any(Function),
    });
  });
});

async function alreadyEnrolled(): Promise<Installation> {
  const { installation } = await enrolled();
  return installation;
}

describe('every failed step of a rotation', async () => {
  const rotate = (installation: Installation) => installation.host().rotate();
  const cases = await faultsOf(alreadyEnrolled, rotate);

  test('covers each write, secret step and controller call', () => {
    const steps = cases.map(([name]) => name);
    for (const step of ['write 1', 'write 2', 'write 3', 'put 1', 'delete 1', 'send 1']) {
      expect(steps).toContain(`${step} fail`);
      expect(steps).toContain(`${step} lost`);
    }
  });

  test.each(cases)('%s keeps one usable key and a retry completes', async (_n, fault, control) => {
    const installation = await alreadyEnrolled();
    await interrupt(installation, fault, control, () => rotate(installation));
    // Whatever failed, the binding this host holds still revalidates or a retry finishes it.
    await expectRetryCompletes(async () => {
      const { generation } = await installation.record();
      return generation > 1 ? { ok: true } : rotate(installation);
    });
    await installation.host().open();
    await expectOneCurrentSecret(installation);
    const session = await admit(installation.host());
    expect(session.currentAuthority()).toEqual({ ok: true });
  });
});

describe('every failed step of an unpair', async () => {
  const unpair = (installation: Installation) => installation.host().unpair();
  const cases = await faultsOf(alreadyEnrolled, unpair);

  test('covers each write, secret step and controller call', () => {
    const steps = cases.map(([name]) => name);
    for (const step of ['write 1', 'write 2', 'get 1', 'delete 1', 'send 1']) {
      expect(steps).toContain(`${step} fail`);
      expect(steps).toContain(`${step} lost`);
    }
  });

  /**
   * The only steps that leave revocation unproven: the revoke never arrived, or the secrets that
   * could have proved it were deleted before the outcome was written.
   */
  const unproven = new Set(['send 1 fail', 'write 2 fail']);

  test.each(cases)('%s admits nothing once recorded, and a retry completes', async (...row) => {
    const [name, fault, control] = row;
    const installation = await alreadyEnrolled();
    const first = await interrupt(installation, fault, control, () => unpair(installation));
    const { binding } = await installation.record();
    if (binding.state !== 'active') {
      expect(await installation.host().open()).toMatchObject({ ok: false });
    }
    const retried = await unpair(installation);
    const settled = retried.ok ? retried : await unpair(installation);
    const remoteRevocation = unproven.has(name) ? 'unconfirmed' : 'confirmed';
    expect(first.ok ? first : settled).toMatchObject({ ok: true, remoteRevocation });
    expect(await unpair(installation)).toMatchObject({ ok: true, remoteRevocation });
    if (remoteRevocation === 'confirmed') {
      const [entry] = [...installation.control.bindings.values()];
      expect(entry!.record.state).toBe('revoked');
    }
    expect(await bindingOf(installation)).toEqual({ state: 'unpaired' });
    expect(await discardOf(installation)).toEqual([]);
    expect(installation.secrets.entries.size).toBe(0);
  });
});

describe('unpair', () => {
  test('reports a controller that cannot be reached and still removes local secrets', async () => {
    const installation = await enrolled();
    const session = await admit(installation.first);
    Object.assign(installation.control.controller, {
      send: async () => {
        throw new Error(ADAPTER_MARKER);
      },
      observe: async () => {
        throw new Error(ADAPTER_MARKER);
      },
    });
    expect(await installation.first.unpair()).toEqual({
      ok: true,
      local: 'removed',
      remoteRevocation: 'unconfirmed',
      secrets: 'removed',
    });
    expect(session.currentAuthority()).toEqual(closed('revoked', 'grant_revoked'));
    expect(installation.secrets.entries.size).toBe(0);
    expect(await bindingOf(installation)).toEqual({ state: 'unpaired' });
  });

  test('reports a secret that could not be deleted and deletes it on the next operation', async () => {
    const installation = await enrolled();
    installation.faults.plan({ kind: 'delete', at: 1, mode: 'fail' });
    expect(await installation.first.unpair()).toMatchObject({ secrets: 'retained' });
    installation.faults.plan({ kind: 'delete', at: 1, mode: 'fail' });
    expect(await installation.first.unpair()).toEqual({
      ok: true,
      local: 'not_bound',
      remoteRevocation: 'confirmed',
      secrets: 'retained',
    });
    installation.faults.plan(undefined);
    expect(await installation.first.unpair()).toMatchObject({ secrets: 'removed' });
    expect(installation.secrets.entries.size).toBe(0);
  });

  test('confirms a revocation the controller applied but never answered', async () => {
    const installation = await enrolled();
    installation.control.faults.plan({ kind: 'send', at: 1, mode: 'lost' });
    expect(await installation.first.unpair()).toMatchObject({ remoteRevocation: 'confirmed' });
  });

  test('reports unconfirmed when the controller refuses', async () => {
    const installation = await enrolled();
    Object.assign(installation.control.controller, { send: async () => ({ ok: false }) });
    expect(await installation.first.unpair()).toMatchObject({ remoteRevocation: 'unconfirmed' });
  });

  test('the contract refuses a revocation without owner authority', async () => {
    const installation = await enrolled();
    installation.control.state.ownerAuthenticated = false;
    expect(await installation.first.unpair()).toMatchObject({ remoteRevocation: 'unconfirmed' });
    const [entry] = [...installation.control.bindings.values()];
    expect(entry!.record.state).toBe('active');
    expect(installation.secrets.entries.size).toBe(0);
  });

  test('confirms an accepted revocation even when the secret is already gone', async () => {
    const installation = await enrolled();
    installation.secrets.entries.clear();
    expect(await installation.first.unpair()).toMatchObject({ remoteRevocation: 'confirmed' });
  });

  test('confirms an unanswered revocation of a rotated generation', async () => {
    const installation = await enrolled();
    installation.control.faults.plan({ kind: 'send', at: 1, mode: 'lost' });
    await installation.first.rotate();
    installation.control.faults.plan({ kind: 'send', at: 2, mode: 'lost' });
    expect(await installation.first.unpair()).toMatchObject({ remoteRevocation: 'confirmed' });
  });

  test('reports an earlier secret that still cannot be deleted', async () => {
    const installation = await enrolled();
    installation.faults.plan({ kind: 'delete', at: 1, mode: 'fail' });
    await installation.first.rotate();
    // The sweep fails on the old secret; the current one is then deleted.
    installation.faults.plan({ kind: 'delete', at: 1, mode: 'fail' });
    expect(await installation.first.unpair()).toMatchObject({ secrets: 'retained' });
  });

  test('revokes the generation of a rotation the controller applied', async () => {
    const installation = await enrolled();
    const { installationId } = await installation.record();
    installation.control.faults.plan({ kind: 'send', at: 1, mode: 'lost' });
    await installation.first.rotate();
    installation.control.faults.plan(undefined);
    expect(await installation.first.unpair()).toMatchObject({ remoteRevocation: 'confirmed' });
    expect(installation.control.bindings.get(installationId)!.record).toMatchObject({
      state: 'revoked',
      generation: 2,
    });
    expect(await installation.record()).toMatchObject({ generation: 2 });
  });

  test('never sends one control plane a secret of another', async () => {
    const installation = await enrolled();
    const calls = installation.control.sent.length;
    installation.control.faults.plan(undefined);
    const moved = installation.installation.host({ origin: OTHER_ORIGIN });
    expect(await moved.unpair()).toMatchObject({ remoteRevocation: 'unconfirmed' });
    expect(installation.control.sent).toHaveLength(calls);
    expect(installation.control.faults.counts.size).toBe(0);
    expect(installation.secrets.entries.size).toBe(0);
  });

  test('is not applicable to a host that never enrolled', async () => {
    expect(await createInstallation().host().unpair()).toEqual({
      ok: true,
      local: 'not_bound',
      remoteRevocation: 'not_applicable',
      secrets: 'removed',
    });
  });

  test('refuses every other operation while it is incomplete', async () => {
    const installation = await enrolled();
    installation.faults.plan({ kind: 'write', at: 2, mode: 'fail' });
    expect(await installation.first.unpair()).toEqual({ ok: false, code: 'storage_unavailable' });
    installation.faults.plan(undefined);
    for (const operation of [
      installation.first.open(),
      installation.first.rotate(),
      installation.first.enroll(approving()),
    ]) {
      expect(await operation).toEqual({ ok: false, code: 'unpair_required' });
    }
  });
});

describe('stored state this host must not touch', () => {
  test.each([
    ['a newer version', { version: ENROLLMENT_RECORD_VERSION + 1 }, 'unsupported_version'],
    ['an unreadable record', { version: 'one' }, 'invalid_record'],
  ] as const)('%s is refused by every operation and never overwritten', async (_n, value, code) => {
    const installation = createInstallation();
    const bytes = new TextEncoder().encode(JSON.stringify(value));
    await installation.base.put(ENROLLMENT_STORAGE_KEY, bytes);
    const host = installation.host();
    for (const operation of [
      host.enroll(approving()),
      host.open(),
      host.rotate(),
      host.unpair(),
      host.status(),
    ]) {
      expect(await operation).toEqual({ ok: false, code });
    }
    expect(await installation.base.get(ENROLLMENT_STORAGE_KEY)).toEqual(bytes);
    expect(installation.secrets.entries.size).toBe(0);
    expect(installation.control.sent).toEqual([]);
  });
});

describe('what leaves the host', () => {
  test('no secret, adapter text or secret reference appears in results, logs, status or storage', async () => {
    const logs = (['log', 'info', 'warn', 'error', 'debug', 'trace'] as const).map((method) =>
      spyOn(console, method),
    );
    const installation = createInstallation();
    const seen: unknown[] = [];
    const host = installation.host();
    const collect = async (operation: Promise<unknown>) => seen.push(await operation);
    for (const [kind, control] of [
      ['createCredential', false],
      ['write', false],
      ['put', false],
      ['send', true],
      ['observe', true],
    ] as const) {
      await interrupt(installation, { kind, at: 1, mode: 'fail' }, control, () =>
        collect(host.enroll(approving())),
      );
    }
    await collect(host.enroll(approving()));
    const stored = [await installation.text()];
    await collect(host.status());
    const session = await admit(host);
    seen.push(session, session.currentAuthority());
    await interrupt(installation, { kind: 'observe', at: 1, mode: 'fail' }, true, () =>
      collect(session.revalidate()),
    );
    await interrupt(installation, { kind: 'get', at: 1, mode: 'fail' }, false, () =>
      collect(host.rotate()),
    );
    await collect(host.rotate());
    stored.push(await installation.text());
    await interrupt(installation, { kind: 'delete', at: 1, mode: 'fail' }, false, () =>
      collect(host.unpair()),
    );
    await collect(host.status());
    stored.push(await installation.text());

    const published = JSON.stringify(seen);
    for (const marker of [SECRET_MARKER, ADAPTER_MARKER, 'worker-host/']) {
      expect(published).not.toContain(marker);
    }
    for (const text of stored) {
      expect(text).not.toContain(SECRET_MARKER);
      expect(text).not.toContain(ADAPTER_MARKER);
    }
    // The markers were really in play.
    expect(published).toContain('secret_unavailable');
    // The library writes no log or trace of its own.
    for (const log of logs) {
      expect(log).not.toHaveBeenCalled();
      log.mockRestore();
    }
  });

  test('status reports the binding without key handles', async () => {
    const installation = await enrolled();
    const { installationId } = await installation.record();
    expect(await installation.first.status()).toEqual({
      ok: true,
      state: 'active',
      installationId,
      origin: ORIGIN,
      scopeId: SCOPE,
      principalId: OWNER,
      generation: 1,
      pendingSecretDeletions: 0,
    });
    expect(await createInstallation().host().status()).toEqual({
      ok: true,
      state: 'unpaired',
      generation: 0,
      pendingSecretDeletions: 0,
    });
  });
});

describe('configuration and port answers', () => {
  test.each([
    { origin: `https://${SECRET_MARKER}@control.example.test` },
    { origin: 'http://control.example.test' },
    { origin: `${ORIGIN}/pair` },
    { scopeId: SECRET_MARKER },
    { revalidationWindowMilliseconds: 0 },
    { revalidationWindowMilliseconds: Number.NaN },
  ])('refuses %o without echoing it', (override) => {
    const installation = createInstallation();
    expect(() => installation.host(override)).toThrow(
      new TypeError('The Worker host configuration is invalid.'),
    );
  });

  test('copies the configuration when the host is made', async () => {
    const installation = await enrolled();
    const mutable = { ...configuration };
    const host = installation.installation.host(mutable);
    mutable.origin = OTHER_ORIGIN;
    expect(await host.open()).toMatchObject({ ok: true });
  });

  test.each([
    ['a key handle that is not an identifier', { keyId: SECRET_MARKER, secret: 'x' }],
    ['an empty secret', { keyId: identifier(1), secret: '' }],
    ['an extra field', { keyId: identifier(1), secret: 'x', note: SECRET_MARKER }],
  ])('refuses a credential with %s before writing anything', async (_name, credential) => {
    const installation = createInstallation();
    const host = createWorkerBinding(configuration, {
      storage: installation.storage,
      secrets: installation.secrets.store,
      controller: installation.control.controller,
      createCredential: async () => credential,
      now: () => START,
    });
    expect(await host.enroll(approving())).toEqual({ ok: false, code: 'secret_unavailable' });
    expect(await installation.text()).toBeUndefined();
  });

  test('refuses a generation that is not a generation', async () => {
    const installation = createInstallation();
    Object.assign(installation.control.controller, { readGeneration: async () => -1 });
    expect(await installation.host().enroll(approving())).toEqual({
      ok: false,
      code: 'controller_refused',
    });
  });

  test('refuses an attempt answered at another generation', async () => {
    const installation = createInstallation();
    const { observe } = installation.control.controller;
    Object.assign(installation.control.controller, {
      observe: async (...input: Parameters<typeof observe>) => {
        const view = await observe(...input);
        return view && { ...view, status: { ...view.status, generation: 7 } };
      },
    });
    const operator = approving();
    expect(await installation.host().enroll(operator)).toEqual({
      ok: false,
      code: 'controller_refused',
    });
    expect(operator.asked).toEqual([]);
  });
});

describe('check', () => {
  /** Runs `ask`, then shows it wrote neither the record nor a secret. */
  async function writingNothing(installation: Installation, ask: () => Promise<void>) {
    const bytes = await installation.text();
    const secrets = [...installation.secrets.entries];
    installation.faults.plan(undefined);
    await ask();
    expect(await installation.text()).toBe(bytes);
    expect([...installation.secrets.entries]).toEqual(secrets);
    for (const kind of ['write', 'put', 'delete'] as const)
      expect(installation.faults.counts.get(kind)).toBeUndefined();
  }

  type Observe = Installation['control']['controller']['observe'];

  /** The controller's answer, changed. */
  function answering(
    installation: Installation,
    change: (view: Awaited<ReturnType<Observe>>) => unknown,
  ) {
    const { observe } = installation.control.controller;
    Object.assign(installation.control.controller, {
      observe: async (...input: Parameters<Observe>) => change(await observe(...input)),
    });
  }

  test.each([
    ['current', {}],
    ['revoked', { state: 'revoked' }],
    ['replaced', { state: 'revoked', generation: 2 }],
    ['replaced', { generation: 2 }],
    ['inconclusive', { state: 'revoked', generation: 0 }],
    ['inconclusive', { attemptId: identifier(5) }],
  ] as const)('answers %s for %j', async (controller, changes) => {
    const { installation } = await enrolled();
    answering(installation, (view) => view && { ...view, status: { ...view.status, ...changes } });
    await writingNothing(installation, async () => {
      expect(await installation.host().check()).toEqual({ ok: true, controller });
    });
  });

  test.each([
    ['owner_changed', (view) => view && { ...view, principalId: OTHER_OWNER }],
    ['inconclusive', (view) => view && { ...view, principalId: undefined }],
    ['not_recognized', () => undefined],
    [
      'unreachable',
      () => {
        throw new Error(ADAPTER_MARKER);
      },
    ],
  ] satisfies [string, Parameters<typeof answering>[1]][])(
    'answers %s',
    async (controller, change) => {
      const { installation } = await enrolled();
      answering(installation, change);
      await writingNothing(installation, async () => {
        expect(await installation.host().check()).toMatchObject({ ok: true, controller });
      });
    },
  );

  test('a grant that has passed is expired', async () => {
    const { installation } = await enrolled();
    installation.time.now = GRANT_END;
    await writingNothing(installation, async () => {
      expect(await installation.host().check()).toEqual({ ok: true, controller: 'expired' });
    });
  });

  test('asks nobody and reads no secret for a binding that is not active', async () => {
    const unpaired = createInstallation();
    expect(await unpaired.host().check()).toEqual({ ok: false, code: 'not_bound' });

    const { installation } = await enrolled();
    await installation.host().unpair();
    installation.faults.plan(undefined);
    installation.control.faults.plan(undefined);
    expect(await installation.host().check()).toEqual({ ok: false, code: 'not_bound' });
    expect(installation.faults.counts.get('get')).toBeUndefined();
    expect(installation.control.faults.counts.get('observe')).toBeUndefined();
  });

  test('refuses a binding that has lost its secret, or is rotating, and asks nobody', async () => {
    const { installation } = await enrolled();
    installation.secrets.entries.clear();
    installation.control.faults.plan(undefined);
    expect(await installation.host().check()).toEqual({ ok: false, code: 'secret_unavailable' });
    const record = await installation.record();
    if (record.binding.state !== 'active') throw new Error(record.binding.state);
    await installation.base.put(
      ENROLLMENT_STORAGE_KEY,
      encodeEnrollmentRecord({
        ...record,
        binding: {
          ...record.binding,
          staged: { keyId: identifier(7), secretReference: `worker-host/${identifier(8)}` },
        },
      }),
    );
    expect(await installation.host().check()).toEqual({ ok: false, code: 'conflict' });
    expect(installation.control.faults.counts.get('observe')).toBeUndefined();
  });
});
