import { afterEach, describe, expect, test } from 'bun:test';
import { mkdirSync, readdirSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { createSecretStore, removeStagedSecrets } from './secret-store.ts';
import { freshDirectory, removeFreshDirectories } from './worker.test-support.ts';

afterEach(removeFreshDirectories);

const reference = 'worker-host/20000000-0000-4000-8000-000000000001';

describe('the secret store', () => {
  test('keeps one owner-only file per reference, and deleting a missing one succeeds', async () => {
    const home = freshDirectory('secrets');
    const store = createSecretStore(home);
    expect(await store.get(reference)).toBeUndefined();
    await store.delete(reference);
    await store.put(reference, 'first');
    await store.put(reference, 'second');
    expect(await createSecretStore(home).get(reference)).toBe('second');
    const directory = join(home, 'secrets');
    const [name] = readdirSync(directory);
    expect(readdirSync(directory)).toHaveLength(1);
    expect(statSync(directory).mode & 0o777).toBe(0o700);
    expect(statSync(join(directory, name!)).mode & 0o777).toBe(0o600);
    await store.delete(reference);
    await store.delete(reference);
    expect(await store.get(reference)).toBeUndefined();
    expect(readdirSync(directory)).toEqual([]);
  });

  test.each([
    'worker-host/../installation.json',
    'worker-host/20000000-0000-4000-8000-000000000001/x',
    '/etc/passwd',
  ])('refuses the reference %s', async (bad) => {
    const store = createSecretStore(freshDirectory('secrets'));
    for (const operation of [store.put(bad, 'x'), store.get(bad), store.delete(bad)])
      expect(
        await operation.then(
          () => 'done',
          (error: Error) => error.message,
        ),
      ).toContain('not valid');
  });

  test('removes only its own half-written files', () => {
    const home = freshDirectory('secrets');
    removeStagedSecrets(home);
    const directory = join(home, 'secrets');
    mkdirSync(directory);
    const first = '20000000-0000-4000-8000-000000000001';
    const second = '30000000-0000-4000-8000-000000000002';
    const kept = [first, `${first}.tmp`, `${first}.${second}.tmp.bak`, `x${first}.${second}.tmp`];
    for (const name of kept) writeFileSync(join(directory, name), 'kept');
    mkdirSync(join(directory, `${second}.${first}.tmp`));
    writeFileSync(join(directory, `${first}.${second}.tmp`), 'half');
    removeStagedSecrets(home);
    expect(readdirSync(directory).toSorted()).toEqual(
      [...kept, `${second}.${first}.tmp`].toSorted(),
    );
  });

  test('sweeps nothing through a secrets directory that is a link', () => {
    const home = freshDirectory('secrets');
    const elsewhere = join(freshDirectory('elsewhere'), 'secrets');
    mkdirSync(elsewhere);
    const name = '20000000-0000-4000-8000-000000000001.30000000-0000-4000-8000-000000000002.tmp';
    writeFileSync(join(elsewhere, name), 'not ours');
    symlinkSync(elsewhere, join(home, 'secrets'));
    removeStagedSecrets(home);
    expect(readdirSync(elsewhere)).toEqual([name]);
  });

  test('refuses a secrets directory that is a link', async () => {
    const home = freshDirectory('secrets');
    const elsewhere = join(freshDirectory('elsewhere'), 'secrets');
    mkdirSync(elsewhere);
    symlinkSync(elsewhere, join(home, 'secrets'));
    const store = createSecretStore(home);
    for (const operation of [
      store.put(reference, 'x'),
      store.get(reference),
      store.delete(reference),
    ])
      expect(
        await operation.then(
          () => 'done',
          (error: Error) => error.message,
        ),
      ).toContain('not a directory');
    expect(readdirSync(elsewhere)).toEqual([]);
  });
});
