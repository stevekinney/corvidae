import { describe, expect, test } from 'bun:test';

import {
  MAXIMUM_MOUNT_PATH_LENGTH,
  MAXIMUM_MOUNTS,
  parseMounts,
  type MountDeclaration,
} from './mount-declaration.ts';
import { ResourceDeclarationError } from './resource-declaration.ts';

const CANARY = 'sk-canary-mount-9f3a';

function mount(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'workspace',
    source: { kind: 'directory', path: '/srv/workspace' },
    target: '/workspace',
    access: 'read-write',
    lifetime: 'workspace',
    ...overrides,
  };
}

function refusal(value: unknown): ResourceDeclarationError {
  try {
    parseMounts(value);
  } catch (error) {
    if (error instanceof ResourceDeclarationError) return error;
    throw error;
  }
  throw new Error('the mounts were accepted');
}

describe('a valid launch', () => {
  test('accepts directory sources with both accesses and both lifetimes', () => {
    const parsed = parseMounts([
      mount(),
      mount({
        id: 'cache',
        source: { kind: 'directory', path: '/var/cache/build' },
        target: '/cache',
        access: 'read-only',
        lifetime: 'session',
      }),
    ]);
    expect(parsed).toEqual([
      {
        id: 'workspace',
        source: { kind: 'directory', path: '/srv/workspace' },
        target: '/workspace',
        access: 'read-write',
        lifetime: 'workspace',
      },
      {
        id: 'cache',
        source: { kind: 'directory', path: '/var/cache/build' },
        target: '/cache',
        access: 'read-only',
        lifetime: 'session',
      },
    ]);
  });

  test('accepts no mounts, and sibling targets that merely share a name prefix', () => {
    expect(parseMounts([])).toEqual([]);
    expect(
      parseMounts([mount({ target: '/work' }), mount({ id: 'second', target: '/workspace' })]),
    ).toHaveLength(2);
  });

  test('accepts two mounts of one source at different targets, and the longest allowed path', () => {
    const path = `/${'a'.repeat(MAXIMUM_MOUNT_PATH_LENGTH - 1)}`;
    expect(
      parseMounts([
        mount({ source: { kind: 'directory', path } }),
        mount({ id: 'again', target: '/elsewhere', source: { kind: 'directory', path } }),
      ]),
    ).toHaveLength(2);
  });

  test('returns a frozen deep copy', () => {
    const parsed = parseMounts([mount()]);
    expect(Object.isFrozen(parsed)).toBe(true);
    expect(Object.isFrozen(parsed[0])).toBe(true);
    expect(Object.isFrozen(parsed[0]?.source)).toBe(true);
  });

  test('mutating the caller input after validation changes nothing', () => {
    const source = { kind: 'directory', path: '/srv/workspace' };
    const first = mount({ source });
    const input = [first];
    const parsed = parseMounts(input);
    const before = JSON.stringify(parsed);
    source.path = '/etc';
    first['target'] = '/etc';
    input.push(mount({ id: 'late', target: '/late' }));
    expect(JSON.stringify(parsed)).toBe(before);
    expect(parsed).toHaveLength(1);
  });

  test('a mutation attempt on the frozen result throws and changes nothing', () => {
    const parsed = parseMounts([mount()]) as MountDeclaration[];
    expect(() => parsed.push(parsed[0] as MountDeclaration)).toThrow(TypeError);
    expect(() => {
      (parsed[0] as { target: string }).target = '/etc';
    }).toThrow(TypeError);
    expect(parsed[0]?.target).toBe('/workspace');
  });
});

describe('a malformed launch is refused with a typed error before anything starts', () => {
  const cases: readonly (readonly [string, unknown, string])[] = [
    ['a relative target', [mount({ target: 'workspace' })], 'mounts[0].target'],
    ['a dot-relative target', [mount({ target: './workspace' })], 'mounts[0].target'],
    [
      'a relative source path',
      [mount({ source: { kind: 'directory', path: 'srv/workspace' } })],
      'mounts[0].source.path',
    ],
    ['a duplicate id', [mount(), mount({ target: '/other' })], 'mounts[1].id'],
    ['identical targets', [mount(), mount({ id: 'second' })], 'mounts[1].target'],
    [
      'a target nested inside an earlier one',
      [mount({ target: '/work' }), mount({ id: 'second', target: '/work/src' })],
      'mounts[1].target',
    ],
    [
      'a target that contains an earlier one',
      [mount({ target: '/work/src' }), mount({ id: 'second', target: '/work' })],
      'mounts[1].target',
    ],
    ['an unknown access', [mount({ access: 'write-only' })], 'mounts[0].access'],
    ['an unknown lifetime', [mount({ lifetime: 'forever' })], 'mounts[0].lifetime'],
    ['an s3 source', [mount({ source: { kind: 's3', path: '/bucket' } })], 'mounts[0].source.kind'],
    [
      'an object-store source',
      [mount({ source: { kind: 'object-store', path: '/prefix' } })],
      'mounts[0].source.kind',
    ],
    [
      'an unknown source kind',
      [mount({ source: { kind: 'ftp', path: '/srv' } })],
      'mounts[0].source.kind',
    ],
    ['a NUL in the target', [mount({ target: `/work\u0000${CANARY}` })], 'mounts[0].target'],
    [
      'a NUL in the source path',
      [mount({ source: { kind: 'directory', path: `/srv\u0000${CANARY}` } })],
      'mounts[0].source.path',
    ],
    ['a newline in the target', [mount({ target: '/work\nspace' })], 'mounts[0].target'],
    ['a __proto__ id', [mount({ id: '__proto__' })], 'mounts[0].id'],
    ['an uppercase id', [mount({ id: 'Workspace' })], 'mounts[0].id'],
    ['an empty id', [mount({ id: '' })], 'mounts[0].id'],
    ['a numeric id', [mount({ id: 7 })], 'mounts[0].id'],
    ['a dot-dot segment', [mount({ target: '/work/../etc' })], 'mounts[0].target'],
    ['a dot segment', [mount({ target: '/work/./src' })], 'mounts[0].target'],
    ['a trailing slash', [mount({ target: '/work/' })], 'mounts[0].target'],
    ['a doubled slash', [mount({ target: '//work' })], 'mounts[0].target'],
    ['the root as a target', [mount({ target: '/' })], 'mounts[0].target'],
    [
      'an over-long path',
      [mount({ target: `/${'a'.repeat(MAXIMUM_MOUNT_PATH_LENGTH)}` })],
      'mounts[0].target',
    ],
    ['a field the schema does not name', [mount({ secret: CANARY })], 'mounts[0]'],
    [
      'a source field the schema does not name',
      [mount({ source: { kind: 'directory', path: '/srv', token: CANARY } })],
      'mounts[0].source',
    ],
    ['a missing field', [{ ...mount(), target: undefined }], 'mounts[0].target'],
    ['an entry that is not an object', ['/workspace'], 'mounts[0]'],
    ['a null entry', [null], 'mounts[0]'],
    ['an array entry', [[]], 'mounts[0]'],
    ['a hole in the array', [undefined], 'mounts[0]'],
    ['a non-array object', { 0: mount(), length: 1 }, 'mounts'],
    ['a string', '/workspace', 'mounts'],
    ['null', null, 'mounts'],
    ['undefined', undefined, 'mounts'],
    ['too many mounts', Array.from({ length: MAXIMUM_MOUNTS + 1 }, () => mount()), 'mounts'],
  ];

  test.each(cases)('%s', (_name, value, field) => {
    const error = refusal(value);
    expect(error.code).toBe('invalid-mounts');
    expect(error.field).toBe(field);
    expect(error.message).not.toContain(CANARY);
  });

  test('a __proto__ key that JSON produced as an own property is not read as a field', () => {
    const forged: unknown = JSON.parse(
      `[{"id":"workspace","source":{"kind":"directory","path":"/srv"},"target":"/work","access":"read-only","lifetime":"session","__proto__":{"access":"read-write"}}]`,
    );
    expect(refusal(forged).field).toBe('mounts[0]');
  });

  test('a mount with an accessor is refused, so a value cannot change between check and use', () => {
    let reads = 0;
    const hostile = mount();
    Object.defineProperty(hostile, 'access', {
      enumerable: true,
      get: () => (reads++ === 0 ? 'read-only' : 'read-write'),
    });
    expect(refusal([hostile]).field).toBe('mounts[0].access');
    expect(reads).toBe(0);
  });

  test('a mount whose prototype is not a plain object is refused', () => {
    class Mount {
      id = 'workspace';
    }
    expect(refusal([new Mount()]).field).toBe('mounts[0]');
  });

  test('a mount with a symbol key is refused', () => {
    expect(refusal([{ ...mount(), [Symbol('x')]: 1 }]).field).toBe('mounts[0]');
  });
});
