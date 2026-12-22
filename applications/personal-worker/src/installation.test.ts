import { afterEach, describe, expect, test } from 'bun:test';
import {
  chmodSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';

import { throwingRejectionOf } from '@lostgradient/testing/promise-outcome';

import fixture from './fixtures/installation.v1.json' with { type: 'json' };
import {
  initialize,
  parseInstallation,
  readInstallation,
  serializeInstallation,
  type Installation,
} from './installation.ts';
import {
  freshDirectory,
  processTable,
  removeFreshDirectories,
  snapshot,
} from './worker.test-support.ts';

afterEach(removeFreshDirectories);

const explicit = (path: string) => ({ kind: 'explicit', path }) as const;

const golden = {
  version: 1,
  installationId: '3f2b8c1e-9d4a-4e6b-8f0c-2a7d5e1b9c34',
  createdAt: '2026-12-21T18:30:00.000Z',
  home: '/home/example/.corvidae/worker/3f2b8c1e-9d4a-4e6b-8f0c-2a7d5e1b9c34',
} satisfies Installation;

const mode = (path: string) => lstatSync(path).mode & 0o777;

describe('installation.json', () => {
  test('writes and reads the bytes of the version 1 fixture', () => {
    const bytes = readFileSync(join(import.meta.dir, 'fixtures/installation.v1.json'), 'utf8');
    expect(serializeInstallation(golden)).toBe(bytes);
    expect(parseInstallation('installation.json', bytes)).toEqual(golden);
    expect(Object.keys(fixture)).toEqual(['version', 'installationId', 'createdAt', 'home']);
  });

  const refused: readonly [string, string, string][] = [
    ['text that is not JSON', 'SECRET-MARKER {', 'is not valid JSON'],
    ['a list', '[]', 'is not a JSON object'],
    ['a null', 'null', 'is not a JSON object'],
    ['a newer version', JSON.stringify({ ...golden, version: 2, added: true }), 'newer version'],
    ['version zero', JSON.stringify({ ...golden, version: 0 }), 'not a valid version 1'],
    ['an unknown field', JSON.stringify({ ...golden, token: 'x' }), 'not a valid version 1'],
    [
      'a prototype field',
      JSON.stringify(golden).replace('{', '{"__proto__":{},'),
      'not a valid version 1',
    ],
    ['a missing field', JSON.stringify({ ...golden, home: undefined }), 'not a valid version 1'],
    [
      'a bad identifier',
      JSON.stringify({ ...golden, installationId: '../x' }),
      'not a valid version 1',
    ],
    [
      'a bad instant',
      JSON.stringify({ ...golden, createdAt: '2026-12-21' }),
      'not a valid version 1',
    ],
    ['a relative home', JSON.stringify({ ...golden, home: 'here' }), 'not a valid version 1'],
  ];

  test.each(refused)('refuses %s and leaves it unchanged', async (_label, text, reason) => {
    const home = freshDirectory('refused');
    writeFileSync(join(home, 'installation.json'), text, { mode: 0o644 });
    // Wider than the command would set it, so any tightening would show.
    chmodSync(home, 0o755);
    const before = snapshot(home);

    expect(() => readInstallation(home)).toThrow(reason);
    const failure = await initialize(explicit(home)).catch((error: unknown) => error);
    expect(String(failure)).toContain(reason);
    expect(String(failure)).not.toContain('SECRET-MARKER');
    expect(snapshot(home)).toEqual(before);
    expect(mode(home)).toBe(0o755);
  });

  test('refuses an installation that was moved', async () => {
    const parent = freshDirectory('moved');
    await initialize(explicit(join(parent, 'first')));
    renameSync(join(parent, 'first'), join(parent, 'second'));
    const before = snapshot(parent);

    expect(() => readInstallation(join(parent, 'second'))).toThrow('records a different home');
    expect(snapshot(parent)).toEqual(before);
  });

  test('refuses an installation.json that is a symbolic link', async () => {
    const parent = freshDirectory('linked-file');
    const real = join(parent, 'real');
    await initialize(explicit(real));
    const linked = join(parent, 'linked');
    mkdirSync(linked);
    symlinkSync(join(real, 'installation.json'), join(linked, 'installation.json'));

    expect(() => readInstallation(linked)).toThrow('is a symbolic link');
  });
});

describe('initialization', () => {
  test('creates a private home and leaves it untouched the second time', async () => {
    const parent = freshDirectory('twice');
    const home = join(parent, 'nested', 'home');

    const first = await initialize(explicit(home));
    const bytes = readFileSync(join(home, 'installation.json'), 'utf8');
    const second = await initialize(explicit(home));

    expect(first.created).toBe(true);
    expect(second).toEqual({ installation: first.installation, created: false });
    expect(first.installation.home).toBe(home);
    expect(readFileSync(join(home, 'installation.json'), 'utf8')).toBe(bytes);
    expect(readdirSync(home)).toEqual(['installation.json']);
    expect(mode(home)).toBe(0o700);
    expect(mode(join(home, 'installation.json'))).toBe(0o600);
  });

  test('tightens an existing empty home', async () => {
    const home = freshDirectory('loose');
    chmodSync(home, 0o755);
    await initialize(explicit(home));
    expect(mode(home)).toBe(0o700);
  });

  test('keeps two homes apart', async () => {
    const parent = freshDirectory('two');
    const first = await initialize(explicit(join(parent, 'a')));
    const second = await initialize(explicit(join(parent, 'b')));

    expect(first.installation.installationId).not.toBe(second.installation.installationId);
    expect(readInstallation(join(parent, 'a'))).toEqual(first.installation);
    expect(readInstallation(join(parent, 'b'))).toEqual(second.installation);
  });

  test('publishes one installation when two initializations of a home race', async () => {
    const home = join(freshDirectory('race'), 'home');
    const bothPrepared = Promise.withResolvers<void>();
    let prepared = 0;
    const beforePublish = () => {
      prepared += 1;
      if (prepared === 2) bothPrepared.resolve();
      return bothPrepared.promise;
    };

    const results = await Promise.all([
      initialize(explicit(home), { beforePublish }),
      initialize(explicit(home), { beforePublish }),
    ]);

    expect(results.filter(({ created }) => created)).toHaveLength(1);
    expect(results[0].installation).toEqual(results[1].installation);
    expect(readInstallation(home)).toEqual(results[0].installation);
    expect(readdirSync(home)).toEqual(['installation.json']);
  });

  test('refuses a second first-time initialization under the default root', async () => {
    const root = join(freshDirectory('default-race'), 'worker');
    const selection = { kind: 'default', root } as const;
    const table = processTable(new Map([[process.pid, 'now']]));
    const prepared = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();

    const first = initialize(selection, {
      processTable: table,
      beforePublish: () => {
        prepared.resolve();
        return release.promise;
      },
    });
    try {
      await prepared.promise;
      const second = await initialize(selection, { processTable: table }).catch(
        (error: unknown) => error,
      );
      expect(String(second)).toContain('is held by running process');
    } finally {
      release.resolve();
    }
    const { installation } = await first;

    expect(readdirSync(root)).toEqual([installation.installationId]);
    expect(installation.home).toBe(join(root, installation.installationId));
    expect(mode(root)).toBe(0o700);
    const again = await initialize(selection);
    expect(again.installation).toEqual(installation);
  });

  test('accepts a home holding only what an interrupted initialization left', async () => {
    const home = freshDirectory('interrupted');
    writeFileSync(join(home, 'installation.json.abc.tmp'), '{');
    const result = await initialize(explicit(home));
    expect(result.created).toBe(true);
  });

  test("refuses a directory that holds someone else's data", async () => {
    const home = freshDirectory('occupied');
    writeFileSync(join(home, 'config.toml'), 'model = "x"\n');
    chmodSync(home, 0o755);
    const before = snapshot(home);

    expect(await throwingRejectionOf(initialize(explicit(home)))).toThrow('is not empty');
    expect(snapshot(home)).toEqual(before);
    expect(mode(home)).toBe(0o755);
  });

  test('refuses a symbolic link as a home and writes nothing through it', async () => {
    const parent = freshDirectory('linked-home');
    mkdirSync(join(parent, 'target'));
    symlinkSync(join(parent, 'target'), join(parent, 'link'));
    const before = snapshot(parent);

    expect(await throwingRejectionOf(initialize(explicit(join(parent, 'link'))))).toThrow(
      'is a symbolic link',
    );
    expect(() => readInstallation(join(parent, 'link'))).toThrow('is a symbolic link');
    expect(snapshot(parent)).toEqual(before);
  });

  test('refuses a file as a home', async () => {
    const file = join(freshDirectory('file-home'), 'file');
    writeFileSync(file, 'data');
    expect(await throwingRejectionOf(initialize(explicit(file)))).toThrow('is not a directory');
    expect(readFileSync(file, 'utf8')).toBe('data');
  });

  test('refuses a home that became a link after it was inspected', async () => {
    const parent = freshDirectory('late-link');
    const target = join(parent, 'target');
    mkdirSync(target);
    chmodSync(target, 0o755);
    const home = join(parent, 'home');

    expect(
      await throwingRejectionOf(
        initialize(explicit(home), { beforeCreate: () => symlinkSync(target, home) }),
      ),
    ).toThrow('is a symbolic link');
    expect(mode(target)).toBe(0o755);
    expect(readdirSync(target)).toEqual([]);
  });

  test('sets the file and home modes exactly, whatever the umask', async () => {
    const home = join(freshDirectory('umask'), 'home');
    const previous = process.umask(0o277);
    try {
      await initialize(explicit(home));
    } finally {
      process.umask(previous);
    }
    expect(mode(home)).toBe(0o700);
    expect(mode(join(home, 'installation.json'))).toBe(0o600);
  });

  test('uses an installation that appeared while the default root was being locked', async () => {
    const root = join(freshDirectory('late-install'), 'worker');
    const home = join(root, 'arrived');
    const result = await initialize(
      { kind: 'default', root },
      {
        processTable: {
          isAlive: () => true,
          // Reading this process's start is the first step of taking the guard.
          startTime: () => {
            mkdirSync(home, { recursive: true });
            writeFileSync(
              join(home, 'installation.json'),
              serializeInstallation({ ...golden, home }),
            );
            return 'now';
          },
        },
      },
    );

    expect(result).toEqual({ installation: { ...golden, home }, created: false });
    expect(readdirSync(root)).toEqual(['arrived']);
  });

  test.each([
    [
      'a directory',
      (path: string) => {
        mkdirSync(path);
      },
      'is not a regular file',
    ],
    ['too large', (path: string) => writeFileSync(path, ' '.repeat(70_000)), 'is too large'],
  ])('refuses an installation.json that is %s', (_label, create, reason) => {
    const home = freshDirectory('odd-file');
    create(join(home, 'installation.json'));
    expect(() => readInstallation(home)).toThrow(reason);
  });

  test('refuses an unreadable home without losing its data', async () => {
    const home = join(freshDirectory('unreadable'), 'home');
    await initialize(explicit(home));
    const before = snapshot(home);
    chmodSync(home, 0o000);
    try {
      expect(() => readInstallation(home)).toThrow('cannot be read');
      expect(await throwingRejectionOf(initialize(explicit(home)))).toThrow('cannot be read');
    } finally {
      chmodSync(home, 0o700);
    }
    expect(snapshot(home)).toEqual(before);
  });
});
