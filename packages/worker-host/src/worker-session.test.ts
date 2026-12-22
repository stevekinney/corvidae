import { describe, expect, test } from 'bun:test';

import {
  admit,
  approving,
  bindingOf,
  createInstallation,
  GRANT_END,
  installationIdOf,
  OTHER_OWNER,
  START,
  type Installation,
} from './worker-host.test-support.ts';
import { closedAuthority as closed } from './worker-session.ts';

const open = { ok: true } as const;
const unreachable = closed('offline', 'heartbeat_stale');

async function session(window = 10_000_000_000) {
  const installation = createInstallation();
  const host = installation.host({ revalidationWindowMilliseconds: window });
  await host.enroll(approving());
  return { installation, host, admitted: await admit(host) };
}

const controlRecord = (installation: Installation) =>
  [...installation.control.bindings.values()][0]!;

describe('a session', () => {
  test('closes at the grant expiry instant, not a millisecond before', async () => {
    const { installation, admitted } = await session();
    installation.time.now = GRANT_END - 1;
    expect(admitted.currentAuthority()).toEqual(open);
    installation.time.now = GRANT_END;
    expect(admitted.currentAuthority()).toEqual(closed('revoked', 'grant_revoked'));
  });

  test('does not admit an expired grant', async () => {
    const { installation, host } = await session();
    installation.time.now = GRANT_END;
    expect(await host.open()).toEqual({ ok: false, code: 'expired' });
  });

  test('goes stale at the end of the revalidation window and reopens on revalidation', async () => {
    const { installation, admitted } = await session(60_000);
    installation.time.now = START + 59_999;
    expect(admitted.currentAuthority()).toEqual(open);
    installation.time.now = START + 60_000;
    expect(admitted.currentAuthority()).toEqual(closed('offline', 'heartbeat_stale'));
    expect(await admitted.revalidate()).toEqual(open);
  });

  test('defaults to a window of one minute', async () => {
    const installation = createInstallation();
    const host = installation.host();
    await host.enroll(approving());
    const admitted = await admit(host);
    installation.time.now = START + 60_000;
    expect(admitted.currentAuthority()).toEqual(closed('offline', 'heartbeat_stale'));
  });

  test('measures the window from when the controller was asked', async () => {
    const { installation, admitted } = await session(60_000);
    const held = installation.control.faults.hold('observe');
    const checking = admitted.revalidate();
    await held.entered;
    installation.time.now = START + 60_000;
    held.release();
    expect(await checking).toEqual(closed('offline', 'heartbeat_stale'));
  });

  test.each(['observe', 'read', 'get'] as const)(
    'closes while %s fails and reopens when it works',
    async (kind) => {
      const { installation, admitted } = await session();
      const faults = kind === 'observe' ? installation.control.faults : installation.faults;
      faults.plan({ kind, at: 1, mode: 'fail' });
      expect(await admitted.revalidate()).toEqual(unreachable);
      expect(admitted.currentAuthority()).toEqual(unreachable);
      faults.plan(undefined);
      expect(await admitted.revalidate()).toEqual(open);
    },
  );

  test('closes while its secret is missing', async () => {
    const { installation, admitted } = await session();
    installation.secrets.entries.clear();
    expect(await admitted.revalidate()).toEqual(unreachable);
  });

  test('closes while the controller no longer recognizes the key', async () => {
    const { installation, admitted } = await session();
    installation.control.keys.clear();
    expect(await admitted.revalidate()).toEqual(unreachable);
  });

  test('follows a shortened grant', async () => {
    const { installation, admitted } = await session();
    installation.control.state.grantExpiresAt = START;
    expect(await admitted.revalidate()).toEqual(closed('revoked', 'grant_revoked'));
  });

  test('stays closed after a newer generation, even if the controller answers the old one', async () => {
    const { installation, admitted } = await session();
    const record = controlRecord(installation);
    const before = record.record;
    record.record = { ...before, generation: 2 };
    expect(await admitted.revalidate()).toEqual(closed('changed', 'generation_changed'));
    record.record = before;
    expect(await admitted.revalidate()).toEqual(closed('changed', 'generation_changed'));
  });

  test('stays closed after the principal changes', async () => {
    const { installation, admitted } = await session();
    const record = controlRecord(installation);
    record.record = { ...record.record, ownerId: OTHER_OWNER };
    expect(await admitted.revalidate()).toEqual(closed('revoked', 'grant_principal_mismatch'));
  });

  test('closes when another process removes the binding', async () => {
    const { installation, admitted } = await session();
    await installation.host().unpair();
    expect(await admitted.revalidate()).toEqual(closed('revoked', 'grant_revoked'));
  });

  test('closes when the record is replaced while the controller is asked', async () => {
    const { installation, admitted } = await session();
    const held = installation.control.faults.hold('observe');
    const checking = admitted.revalidate();
    await held.entered;
    await admit(installation.host());
    held.release();
    expect(await checking).toEqual(closed('changed', 'generation_changed'));
  });

  test('an older answer does not replace a newer one', async () => {
    const { installation, admitted } = await session();
    const held = installation.control.faults.hold('observe');
    const slow = admitted.revalidate();
    await held.entered;
    // The held answer is the old, longer grant. The newer one says it has ended.
    installation.control.state.grantExpiresAt = START;
    expect(await admitted.revalidate()).toEqual(closed('revoked', 'grant_revoked'));
    held.release();
    expect(await slow).toEqual(closed('revoked', 'grant_revoked'));
  });

  test('a closed session asks the controller nothing', async () => {
    const { installation, admitted } = await session();
    // Closed by the controller's answer, so the stored record still admits the binding.
    const record = controlRecord(installation);
    record.record = { ...record.record, generation: 2 };
    expect(await admitted.revalidate()).toEqual(closed('changed', 'generation_changed'));
    installation.control.faults.plan(undefined);
    await admitted.revalidate();
    expect(installation.control.faults.counts.size).toBe(0);
  });

  test('an older answer that closes the session still closes it', async () => {
    const { installation, admitted } = await session();
    const record = controlRecord(installation);
    const before = record.record;
    record.record = { ...before, generation: 2 };
    const held = installation.control.faults.hold('observe');
    const slow = admitted.revalidate();
    await held.entered;
    record.record = before;
    expect(await admitted.revalidate()).toEqual(open);
    held.release();
    expect(await slow).toEqual(closed('changed', 'generation_changed'));
    expect(admitted.currentAuthority()).toEqual(closed('changed', 'generation_changed'));
  });

  test('stays closed when recording a revocation fails', async () => {
    const { installation, admitted } = await session();
    await installation.control.ownerRevokes(await installationIdOf(installation));
    installation.faults.plan({ kind: 'write', at: 1, mode: 'fail' });
    expect(await admitted.revalidate()).toEqual(closed('revoked', 'grant_revoked'));
    expect(await bindingOf(installation)).toMatchObject({ state: 'active' });
    expect(await admitted.revalidate()).toEqual(closed('revoked', 'grant_revoked'));
  });
});
