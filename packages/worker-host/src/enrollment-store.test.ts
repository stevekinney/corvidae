import { describe, expect, test } from 'bun:test';

import { MemoryStorage } from '@lostgradient/storage';
import { rejectionOf } from '@lostgradient/testing/promise-outcome';

import { createEnrollmentStore, port, Refusal } from './enrollment-store.ts';
import {
  ADAPTER_MARKER,
  createFaults,
  createSecrets,
  identifier,
} from './worker-host.test-support.ts';

const reference = (value: number) => `worker-host/${identifier(value)}`;

const contents = {
  installationId: identifier(1),
  controlPlane: { origin: 'https://control.example.test', scopeId: identifier(2) },
  generation: 0,
  session: 0,
  discard: [] as string[],
  binding: { state: 'unpaired' },
} as const;

function fixture() {
  const faults = createFaults();
  const secrets = createSecrets(faults);
  const store = createEnrollmentStore(new MemoryStorage(), secrets.store);
  return { faults, secrets, store };
}

describe('the enrollment store', () => {
  test('writes only over the record that was read', async () => {
    const { store } = fixture();
    const empty = await store.load();
    const first = await store.write(empty, { ...contents });
    expect(await rejectionOf(store.write(empty, { ...contents }))).toEqual(new Refusal('conflict'));
    const second = await store.write(first, { ...contents });
    expect(second.record.revision).toBe(2);
    expect(store.unchanged(first, second)).toBe(false);
    expect(await rejectionOf(store.write(first, { ...contents }))).toEqual(new Refusal('conflict'));
  });

  test('replaces whatever a port throws with a closed code', async () => {
    const failure = port('controller_unavailable', async () => {
      throw new Error(ADAPTER_MARKER);
    });
    const error = (await rejectionOf(failure)) as Error;
    expect(error).toEqual(new Refusal('controller_unavailable'));
    expect(`${error.message} ${JSON.stringify(error)}`).not.toContain(ADAPTER_MARKER);
  });

  test('refuses a secret that is not text', async () => {
    const { secrets, store } = fixture();
    secrets.entries.set(reference(1), 5 as unknown as string);
    expect(await rejectionOf(store.readSecret(reference(1)))).toEqual(
      new Refusal('secret_unavailable'),
    );
  });

  test('a sweep forgets only the secrets it deleted', async () => {
    const { faults, secrets, store } = fixture();
    secrets.entries.set(reference(1), 'one');
    secrets.entries.set(reference(2), 'two');
    const written = await store.write(await store.load(), {
      ...contents,
      discard: [reference(1), reference(2)],
    });
    faults.plan({ kind: 'delete', at: 2, mode: 'fail' });
    const swept = await store.sweep(written);
    expect(swept.record?.discard).toEqual([reference(2)]);
    expect([...secrets.entries.keys()]).toEqual([reference(2)]);
    faults.plan({ kind: 'delete', at: 1, mode: 'fail' });
    // Nothing could be deleted, so nothing is written.
    expect(await store.sweep(swept)).toBe(swept);
  });
});
