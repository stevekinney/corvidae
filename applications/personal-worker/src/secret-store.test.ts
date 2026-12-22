import { afterEach, describe, expect, test } from 'bun:test';
import { mkdirSync, readdirSync, statSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';

import { createSecretStore } from './secret-store.ts';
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
