/**
 * The outcome matrix: an operation that another has overtaken must not act on what it read
 * earlier. Every overlap here is held open with a barrier.
 */
import { describe, expect, test } from 'bun:test';

import { ENROLLMENT_STORAGE_KEY } from './enrollment-store.ts';
import {
  admit,
  approving,
  barrier,
  closed,
  createInstallation,
  installationIdOf,
  OTHER_OWNER,
  type Installation,
} from './worker-host.test-support.ts';

type Host = ReturnType<Installation['host']>;
type Controller = Installation['control']['controller'];
type Command = Parameters<Controller['send']>[0];

async function enrolled(): Promise<{ installation: Installation; first: Host }> {
  const installation = createInstallation();
  const first = installation.host();
  expect(await first.enroll(approving())).toMatchObject({ ok: true });
  return { installation, first };
}

async function controllerRecord(installation: Installation) {
  return installation.control.bindings.get(await installationIdOf(installation))!;
}

/** Parks the first command of this kind before the controller receives it. */
function holdCommand(installation: Installation, kind: Command['kind']) {
  const gate = barrier();
  const controller = installation.control.controller;
  const { send } = controller;
  let parked = false;
  Object.assign(controller, {
    send: async (...input: Parameters<typeof send>) => {
      if (input[0].kind === kind && !parked) {
        parked = true;
        await gate.pause();
      }
      return send(...input);
    },
  });
  return gate;
}

/** Parks one later storage read, counted from now, after it has read. */
function holdRead(installation: Installation, at: number) {
  const gate = barrier();
  const get = installation.storage.get.bind(installation.storage);
  let reads = 0;
  Object.assign(installation.storage, {
    get: async (key: string) => {
      const value = await get(key);
      if (key === ENROLLMENT_STORAGE_KEY && (reads += 1) === at) await gate.pause();
      return value;
    },
  });
  return gate;
}

describe('a host that learns its binding is gone closes the session it admitted', () => {
  test.each([
    [
      'the owner revoked it',
      async (installation: Installation) => {
        await installation.control.ownerRevokes(await installationIdOf(installation));
      },
      'revoked',
      closed('revoked', 'grant_revoked'),
    ],
    [
      'another principal holds it',
      async (installation: Installation) => {
        const entry = await controllerRecord(installation);
        entry.record = { ...entry.record, ownerId: OTHER_OWNER };
      },
      'principal_changed',
      closed('revoked', 'grant_principal_mismatch'),
    ],
    [
      'the controller is at a newer generation',
      async (installation: Installation) => {
        const entry = await controllerRecord(installation);
        entry.record = { ...entry.record, generation: 2 };
      },
      'stale_generation',
      closed('changed', 'generation_changed'),
    ],
  ] as const)('because open hears that %s', async (_name, change, code, reason) => {
    const { installation, first } = await enrolled();
    const session = await admit(first);
    await change(installation);
    expect(await first.open()).toEqual({ ok: false, code });
    expect(session.currentAuthority()).toEqual(reason);
  });

  test('even when the revocation it heard of cannot be written down', async () => {
    const { installation, first } = await enrolled();
    const session = await admit(first);
    await installation.control.ownerRevokes(await installationIdOf(installation));
    installation.faults.plan({ kind: 'write', at: 1, mode: 'fail' });
    expect(await first.open()).toEqual({ ok: false, code: 'storage_unavailable' });
    expect(session.currentAuthority()).toEqual(closed('revoked', 'grant_revoked'));
  });

  test('even when the rotation it finishes cannot be acknowledged', async () => {
    const { installation, first } = await enrolled();
    const session = await admit(first);
    installation.control.faults.plan({ kind: 'send', at: 1, mode: 'lost' });
    await installation.host().rotate();
    installation.faults.plan({ kind: 'write', at: 1, mode: 'lost' });
    expect(await first.open()).toEqual({ ok: false, code: 'storage_unavailable' });
    expect(session.currentAuthority()).toEqual(closed('changed', 'generation_changed'));
  });

  test.each([
    ['open', (host: Host) => host.open(), closed('revoked', 'grant_revoked')],
    ['rotate', (host: Host) => host.rotate(), closed('changed', 'generation_changed')],
    ['enroll', (host: Host) => host.enroll(approving()), closed('revoked', 'grant_revoked')],
    ['status', (host: Host) => host.status(), closed('revoked', 'grant_revoked')],
  ] as const)('because %s reads what another process wrote', async (_name, run, reason) => {
    const { installation, first } = await enrolled();
    const session = await admit(first);
    await installation.host().unpair();
    await run(first);
    expect(session.currentAuthority()).toEqual(reason);
  });

  test('but an answer about an older generation leaves a newer session open', async () => {
    const { installation, first } = await enrolled();
    // The older open has read generation 1 and is parked before it asks the controller.
    const held = barrier();
    const controller = installation.control.controller;
    const { observe } = controller;
    let parked = false;
    Object.assign(controller, {
      observe: async (...input: Parameters<typeof observe>) => {
        if (!parked) {
          parked = true;
          await held.pause();
        }
        return observe(...input);
      },
    });
    const stale = first.open();
    await held.entered;
    expect(await installation.host().rotate()).toMatchObject({ ok: true, generation: 2 });
    const newer = await admit(first);
    held.release();
    expect(await stale).toMatchObject({ ok: false });
    expect(newer.currentAuthority()).toEqual({ ok: true });
  });
});

describe('a revalidation overlapping another operation', () => {
  test('asks the controller nothing once the stored record has moved on', async () => {
    const { installation, first } = await enrolled();
    const older = await admit(first);
    await admit(installation.host());
    installation.control.faults.plan(undefined);
    expect(await older.revalidate()).toEqual(closed('changed', 'generation_changed'));
    expect(installation.control.faults.counts.size).toBe(0);
  });

  test('does not record a late revocation over the binding that replaced its own', async () => {
    const { installation, first } = await enrolled();
    const session = await admit(first);
    await installation.control.ownerRevokes(await installationIdOf(installation));
    const held = installation.control.faults.hold('observe');
    const revalidating = session.revalidate();
    await held.entered;
    await installation.host().unpair();
    expect(await installation.host().enroll(approving())).toMatchObject({ ok: true });
    held.release();
    expect(await revalidating).toMatchObject({ ok: false });
    expect(await installation.host().status()).toMatchObject({ state: 'active' });
  });

  test('closes on a revocation it hears even when it cannot write it down', async () => {
    const { installation, first } = await enrolled();
    const session = await admit(first);
    await installation.control.ownerRevokes(await installationIdOf(installation));
    installation.faults.plan({ kind: 'write', at: 1, mode: 'fail' });
    expect(await session.revalidate()).toEqual(closed('revoked', 'grant_revoked'));
  });

  test('records the revocation it hears', async () => {
    const { installation, first } = await enrolled();
    const session = await admit(first);
    await installation.control.ownerRevokes(await installationIdOf(installation));
    expect(await session.revalidate()).toEqual(closed('revoked', 'grant_revoked'));
    expect(await installation.host().status()).toMatchObject({ state: 'revoked' });
    expect(installation.secrets.entries.size).toBe(0);
  });
});

describe('what a committed admission and a late refusal do to other sessions', () => {
  test('a committed admission closes the older session even if it cannot be read back', async () => {
    const { installation, first } = await enrolled();
    const older = await admit(first);
    installation.faults.plan({ kind: 'read', at: 2, mode: 'fail' });
    expect(await first.open()).toEqual({ ok: false, code: 'storage_unavailable' });
    expect(older.currentAuthority()).toEqual(closed('changed', 'generation_changed'));
  });

  test('a late revocation of an older generation leaves a newer session open', async () => {
    const { installation, first } = await enrolled();
    await installation.control.ownerRevokes(await installationIdOf(installation));
    const held = installation.control.faults.hold('observe');
    const stale = first.open();
    await held.entered;
    await installation.host().unpair();
    expect(await installation.host().enroll(approving())).toMatchObject({ ok: true });
    const newer = await admit(first);
    held.release();
    expect(await stale).toEqual({ ok: false, code: 'conflict' });
    expect(newer.currentAuthority()).toEqual({ ok: true });
  });
});

describe('open against a running replacement in the same host', () => {
  test.each([
    ['rotate', 'rotate'],
    ['unpair', 'revoke'],
  ] as const)('%s first: open is refused and the operation completes', async (name, kind) => {
    const { installation, first } = await enrolled();
    const held = holdCommand(installation, kind);
    const running = first[name]();
    await held.entered;
    expect(await first.open()).toEqual({ ok: false, code: 'conflict' });
    held.release();
    expect(await running).toMatchObject({ ok: true });
  });

  test.each(['rotate', 'unpair'] as const)(
    '%s parked in its first read: open is refused',
    async (name) => {
      const { installation, first } = await enrolled();
      const held = holdRead(installation, 1);
      const running = first[name]();
      await held.entered;
      expect(await first.open()).toEqual({ ok: false, code: 'conflict' });
      held.release();
      expect(await running).toMatchObject({ ok: true });
    },
  );

  test.each(['rotate', 'unpair'] as const)(
    'open first: %s starting meanwhile completes and the open is refused',
    async (name) => {
      const { installation, first } = await enrolled();
      const answered = installation.control.faults.hold('observe');
      const opening = first.open();
      await answered.entered;
      const started = holdRead(installation, 1);
      const running = first[name]();
      await started.entered;
      answered.release();
      expect(await opening).toEqual({ ok: false, code: 'conflict' });
      started.release();
      expect(await running).toMatchObject({ ok: true });
    },
  );

  test('open is refused while the controller has applied a rotation not yet recorded', async () => {
    const { installation, first } = await enrolled();
    const held = installation.control.faults.hold('send');
    const rotating = first.rotate();
    await held.entered;
    expect(await first.open()).toEqual({ ok: false, code: 'conflict' });
    held.release();
    expect(await rotating).toMatchObject({ ok: true, generation: 2 });
  });

  test('an admission the controller answered before a revocation was heard is refused', async () => {
    const { installation, first } = await enrolled();
    const held = installation.control.faults.hold('observe');
    const earlier = first.open();
    await held.entered;
    await installation.control.ownerRevokes(await installationIdOf(installation));
    // The revocation cannot be written down, so the record still looks admissible.
    installation.faults.plan({ kind: 'write', at: 1, mode: 'fail' });
    expect(await first.open()).toEqual({ ok: false, code: 'storage_unavailable' });
    held.release();
    expect(await earlier).toEqual({ ok: false, code: 'conflict' });
  });

  test('a rotation that starts while the admission is being written refuses the open', async () => {
    const { installation, first } = await enrolled();
    const written = installation.faults.hold('write');
    const opening = first.open();
    await written.entered;
    const started = holdRead(installation, 1);
    const rotating = first.rotate();
    await started.entered;
    written.release();
    expect(await opening).toEqual({ ok: false, code: 'conflict' });
    started.release();
    await rotating;
  });

  test('a rotation that fails without writing still refuses the open it overlapped', async () => {
    const { installation, first } = await enrolled();
    // An earlier rotation left its key staged, so the next one writes nothing before it sends.
    installation.control.faults.plan({ kind: 'send', at: 1, mode: 'fail' });
    await first.rotate();
    installation.control.faults.plan(undefined);
    // The first question an open asks here is about the staged key; park it after the second.
    const answered = barrier();
    const controller = installation.control.controller;
    const { observe } = controller;
    let asked = 0;
    Object.assign(controller, {
      observe: async (...input: Parameters<typeof observe>) => {
        const view = await observe(...input);
        if ((asked += 1) === 2) await answered.pause();
        return view;
      },
    });
    const opening = first.open();
    await answered.entered;
    installation.control.faults.plan({ kind: 'send', at: 1, mode: 'lost' });
    expect(await first.rotate()).toEqual({ ok: false, code: 'controller_unavailable' });
    answered.release();
    expect(await opening).toEqual({ ok: false, code: 'conflict' });
  });

  test('open is admitted again once the operation is over', async () => {
    const { first } = await enrolled();
    await first.rotate();
    expect(await admit(first)).toMatchObject({ generation: 2 });
  });

  test('a second host that opens during a rotation closes at its next revalidation', async () => {
    const { installation, first } = await enrolled();
    const held = holdCommand(installation, 'rotate');
    const rotating = first.rotate();
    await held.entered;
    const elsewhere = await admit(installation.host());
    held.release();
    expect(await rotating).toEqual({ ok: false, code: 'conflict' });
    // The controller no longer answers the old key, so the session stops admitting at once.
    expect(await elsewhere.revalidate()).toEqual(closed('offline', 'heartbeat_stale'));
    expect(await installation.host().rotate()).toMatchObject({ ok: true, generation: 2 });
    expect(await elsewhere.revalidate()).toEqual(closed('changed', 'generation_changed'));
  });
});

/** The same pair from one host or from a second one over the same storage. */
const hosts = [
  ['the same host', (first: Host) => first],
  ['a second host', (_first: Host, installation: Installation) => installation.host()],
] as const;

describe.each(hosts)('rotate and unpair against each other from %s', (_name, other) => {
  test('rotate during a rotate: one completes and one secret is left', async () => {
    const { installation, first } = await enrolled();
    const held = holdCommand(installation, 'rotate');
    const earlier = first.rotate();
    await held.entered;
    expect(await other(first, installation).rotate()).toMatchObject({ ok: true, generation: 2 });
    held.release();
    expect(await earlier).toEqual({ ok: false, code: 'conflict' });
    expect(installation.secrets.entries.size).toBe(1);
    expect(await admit(installation.host())).toMatchObject({ generation: 2 });
  });

  test('unpair during an unpair: one completes and nothing is left', async () => {
    const { installation, first } = await enrolled();
    const held = holdCommand(installation, 'revoke');
    const earlier = first.unpair();
    await held.entered;
    expect(await other(first, installation).unpair()).toMatchObject({
      ok: true,
      remoteRevocation: 'confirmed',
    });
    held.release();
    expect(await earlier).toEqual({ ok: false, code: 'conflict' });
    expect(installation.secrets.entries.size).toBe(0);
    expect(await installation.host().status()).toMatchObject({ state: 'unpaired' });
  });

  test('rotate during an unpair is refused and the unpair completes', async () => {
    const { installation, first } = await enrolled();
    const held = holdCommand(installation, 'revoke');
    const unpairing = first.unpair();
    await held.entered;
    expect(await other(first, installation).rotate()).toEqual({
      ok: false,
      code: 'unpair_required',
    });
    held.release();
    expect(await unpairing).toMatchObject({ ok: true, remoteRevocation: 'confirmed' });
  });

  test('unpair during a rotate completes, and the rotate does not restore the binding', async () => {
    const { installation, first } = await enrolled();
    const held = holdCommand(installation, 'rotate');
    const rotating = first.rotate();
    await held.entered;
    expect(await other(first, installation).unpair()).toMatchObject({
      ok: true,
      remoteRevocation: 'confirmed',
    });
    held.release();
    expect(await rotating).toMatchObject({ ok: false });
    expect(await installation.host().status()).toMatchObject({ state: 'unpaired' });
    expect(installation.secrets.entries.size).toBe(0);
  });

  test('unpair during an enroll completes, and the enroll binds nothing', async () => {
    const installation = createInstallation();
    const first = installation.host();
    const held = barrier();
    const enrolling = first.enroll({
      confirm: async () => {
        await held.pause();
        return true;
      },
    });
    await held.entered;
    expect(await other(first, installation).unpair()).toMatchObject({ ok: true });
    held.release();
    expect(await enrolling).toEqual({ ok: false, code: 'conflict' });
    expect(await installation.host().status()).toMatchObject({ state: 'unpaired' });
    expect(installation.secrets.entries.size).toBe(0);
  });

  test('enroll during an unpair is refused and the unpair completes', async () => {
    const { installation, first } = await enrolled();
    const held = holdCommand(installation, 'revoke');
    const unpairing = first.unpair();
    await held.entered;
    expect(await other(first, installation).enroll(approving())).toEqual({
      ok: false,
      code: 'unpair_required',
    });
    held.release();
    expect(await unpairing).toMatchObject({ ok: true });
  });
});

describe('a delayed older admission', () => {
  test('never replaces a newer one', async () => {
    const { installation, first } = await enrolled();
    // The second read of an open is the one after its admitting write.
    const held = holdRead(installation, 2);
    const older = first.open();
    await held.entered;
    const newer = await admit(first);
    held.release();
    expect(await older).toEqual({ ok: false, code: 'conflict' });
    expect(newer.currentAuthority()).toEqual({ ok: true });
  });
});

describe('a secret whose writer was overtaken', () => {
  test('is kept when another host resumed the attempt and made it current', async () => {
    const installation = createInstallation();
    const held = installation.faults.hold('put');
    const first = installation.host().enroll(approving());
    await held.entered;
    expect(await installation.host().enroll(approving())).toMatchObject({ ok: true });
    held.release();
    expect(await first).toEqual({ ok: false, code: 'conflict' });
    expect(installation.secrets.entries.size).toBe(1);
    expect(await admit(installation.host())).toMatchObject({ generation: 1 });
  });

  test('is kept when another host resumed the rotation and made it current', async () => {
    const { installation, first } = await enrolled();
    const held = installation.faults.hold('put');
    const rotating = first.rotate();
    await held.entered;
    expect(await installation.host().rotate()).toMatchObject({ ok: true, generation: 2 });
    held.release();
    expect(await rotating).toEqual({ ok: false, code: 'conflict' });
    expect(installation.secrets.entries.size).toBe(1);
    expect(await admit(installation.host())).toMatchObject({ generation: 2 });
  });

  test('is kept while the record still stages it', async () => {
    const { installation, first } = await enrolled();
    const held = installation.faults.hold('put');
    const rotating = first.rotate();
    await held.entered;
    // Another host writes the record, leaving the staged key where it is.
    await admit(installation.host());
    held.release();
    expect(await rotating).toEqual({ ok: false, code: 'conflict' });
    expect(installation.secrets.entries.size).toBe(2);
    expect(await installation.host().rotate()).toMatchObject({ ok: true, generation: 2 });
  });

  test('is deleted when it lands late and the store then throws', async () => {
    const { installation, first } = await enrolled();
    const held = barrier();
    const { put } = installation.secrets.store;
    Object.assign(installation.secrets.store, {
      put: async (reference: string, secret: string) => {
        await held.pause();
        await put(reference, secret);
        throw new Error('the response was lost');
      },
    });
    const rotating = first.rotate();
    await held.entered;
    await installation.host().unpair();
    await installation.host().unpair();
    held.release();
    expect(await rotating).toEqual({ ok: false, code: 'secret_unavailable' });
    expect(installation.secrets.entries.size).toBe(0);
  });

  test('stays when the store throws and the record still names it', async () => {
    const installation = createInstallation();
    installation.faults.plan({ kind: 'put', at: 1, mode: 'lost' });
    expect(await installation.host().enroll(approving())).toEqual({
      ok: false,
      code: 'secret_unavailable',
    });
    expect(installation.secrets.entries.size).toBe(1);
  });
});

describe('an unpair another host has overtaken', () => {
  async function replacedWhileParked(
    prepare: (installation: Installation) => Promise<void>,
    park: (installation: Installation) => ReturnType<typeof barrier>,
  ) {
    const installation = createInstallation();
    await prepare(installation);
    const held = park(installation);
    const delayed = installation.host().unpair();
    await held.entered;
    await installation.host().unpair();
    expect(await installation.host().enroll(approving())).toMatchObject({ ok: true });
    held.release();
    expect(await delayed).toEqual({ ok: false, code: 'conflict' });
    const entry = await controllerRecord(installation);
    return { installation, state: entry.record.state };
  }

  async function stagedRotation(installation: Installation) {
    await installation.host().enroll(approving());
    installation.control.faults.plan({ kind: 'send', at: 1, mode: 'fail' });
    await installation.host().rotate();
    installation.control.faults.plan(undefined);
  }

  test('leaves the newer binding alone after an unapplied rotation', async () => {
    // Parked at its first revoke, so it already holds both keys.
    const { installation, state } = await replacedWhileParked(stagedRotation, (parked) =>
      holdCommand(parked, 'revoke'),
    );
    expect(state).toBe('active');
    expect(await admit(installation.host())).toMatchObject({ generation: 2 });
  });

  test('leaves the newer binding alone after an attempt the controller never saw', async () => {
    const { installation, state } = await replacedWhileParked(
      async (installation) => {
        installation.control.faults.plan({ kind: 'send', at: 1, mode: 'fail' });
        await installation.host().enroll(approving());
        installation.control.faults.plan(undefined);
      },
      // Parked once it has recorded that it is unpairing, before it asks the controller anything.
      (parked) => parked.faults.hold('write'),
    );
    expect(state).toBe('active');
    expect(await admit(installation.host())).toMatchObject({ generation: 1 });
  });

  test('does not revoke a generation the controller shows for neither key', async () => {
    const installation = createInstallation();
    await stagedRotation(installation);
    const controller = installation.control.controller;
    const revoked: number[] = [];
    Object.assign(controller, {
      send: async (command: Command) => {
        if (command.kind === 'revoke') revoked.push(command.generation);
        return { ok: false };
      },
      observe: async (query: Parameters<typeof controller.observe>[0]) => ({
        status: { ...query, version: 1, generation: 9, state: 'revoked' },
      }),
    });
    expect(await installation.host().unpair()).toMatchObject({
      remoteRevocation: 'unconfirmed',
    });
    expect(revoked).toEqual([1]);
  });
});

describe('the recorded revocation outcome', () => {
  function unreachable(installation: Installation) {
    const controller = installation.control.controller;
    const { send, observe } = controller;
    Object.assign(controller, {
      send: async () => {
        throw new Error('unreachable');
      },
      observe: async () => {
        throw new Error('unreachable');
      },
    });
    return () => Object.assign(controller, { send, observe });
  }

  const retried = (remoteRevocation: 'confirmed' | 'unconfirmed') => ({
    ok: true as const,
    local: 'not_bound' as const,
    remoteRevocation,
    secrets: 'removed' as const,
  });

  test('survives a lost acknowledgement of the write that removed the binding', async () => {
    const { installation } = await enrolled();
    const restore = unreachable(installation);
    installation.faults.plan({ kind: 'write', at: 2, mode: 'lost' });
    expect(await installation.host().unpair()).toEqual({ ok: false, code: 'storage_unavailable' });
    installation.faults.plan(undefined);
    restore();
    expect(await installation.host().unpair()).toEqual(retried('unconfirmed'));
  });

  test('reports a revocation first seen elsewhere as confirmed on a retry', async () => {
    const { installation } = await enrolled();
    await installation.control.ownerRevokes(await installationIdOf(installation));
    await installation.host().open();
    // The first write sweeps the revoked secret's reference; the second removes the binding.
    installation.faults.plan({ kind: 'write', at: 2, mode: 'lost' });
    expect(await installation.host().unpair()).toEqual({ ok: false, code: 'storage_unavailable' });
    installation.faults.plan(undefined);
    expect(await installation.host().unpair()).toEqual(retried('confirmed'));
  });

  test('outlives an enrollment the controller refuses, and ends with one it accepts', async () => {
    const { installation } = await enrolled();
    const restore = unreachable(installation);
    await installation.host().unpair();
    restore();
    // The old generation is still active there, so the controller refuses a new start.
    expect(await installation.host().enroll(approving())).toEqual({
      ok: false,
      code: 'controller_refused',
    });
    expect(await installation.host().unpair()).toEqual(retried('unconfirmed'));
    await installation.control.ownerRevokes(await installationIdOf(installation));
    expect(await installation.host().enroll(approving())).toMatchObject({ ok: true });
    expect(await installation.record()).not.toHaveProperty('unpairedRevocation');
  });
});

describe('status counts only secrets that still exist', () => {
  const pending = async (installation: Installation) => {
    const status = await installation.host().status();
    return status.ok ? status.pendingSecretDeletions : status.code;
  };

  test.each(['rotate', 'unpair'] as const)('after a clean %s', async (name) => {
    const { installation, first } = await enrolled();
    expect(await first[name]()).toMatchObject({ ok: true, secrets: 'removed' });
    expect(await pending(installation)).toBe(0);
  });

  test('counts one that could not be deleted', async () => {
    const { installation, first } = await enrolled();
    installation.faults.plan({ kind: 'delete', at: 1, mode: 'fail' });
    await first.rotate();
    expect(await pending(installation)).toBe(1);
  });

  test('counts one it cannot look up', async () => {
    const { installation, first } = await enrolled();
    await first.rotate();
    installation.faults.plan({ kind: 'get', at: 1, mode: 'fail' });
    expect(await pending(installation)).toBe(1);
  });
});
