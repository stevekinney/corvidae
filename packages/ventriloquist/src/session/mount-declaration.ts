import { hasControlOrBrokenCharacter } from './opaque-text.ts';
import { ResourceDeclarationError, readPlainFields, readPlainList } from './resource-declaration.ts';

/** Where a mount's content comes from. Only a host directory is accepted (OC-7): remote content has no path. */
export type MountSource = {
  /** The only kind accepted: a directory on the host. */
  readonly kind: 'directory';
  /** An absolute, normalized path on the host. */
  readonly path: string;
};

/** Whether the child may change what it sees through a mount. */
export type MountAccess = 'read-only' | 'read-write';

/** When the host releases a mount: with the session, or when the workspace ends (MNT-6). */
export type MountLifetime = 'session' | 'workspace';

/**
 * One mount a launch asks its backend for (MNT-4). Ventriloquist validates and freezes it and never
 * touches the filesystem: the backend states `supportsMounts`, performs the mount, and releases the
 * `session` mounts inside its `cleanup()`.
 */
export type MountDeclaration = {
  /** Unique in the launch: lowercase letters, digits and hyphens, starting with a letter or digit. */
  readonly id: string;
  /** What is mounted. */
  readonly source: MountSource;
  /** Where the child sees it: an absolute, normalized path that overlaps no other mount's target. */
  readonly target: string;
  /** Whether the child may write through the mount. */
  readonly access: MountAccess;
  /** When the host releases it: with the session, or when the workspace ends. */
  readonly lifetime: MountLifetime;
};

/** The most mounts one launch may declare. */
export const MAXIMUM_MOUNTS = 32;
/** The longest source or target path, in UTF-16 code units. */
export const MAXIMUM_MOUNT_PATH_LENGTH = 4096;
const MAXIMUM_MOUNT_IDENTIFIER_LENGTH = 64;
const IDENTIFIER = /^[a-z0-9][a-z0-9-]*$/;
const ACCESSES: readonly MountAccess[] = ['read-only', 'read-write'];
const LIFETIMES: readonly MountLifetime[] = ['session', 'workspace'];

function refuse(field: string, problem: string): never {
  throw new ResourceDeclarationError('invalid-mounts', field, problem);
}

/** An absolute path with no empty, `.` or `..` segment, no trailing slash, and no control character. */
function readPath(value: unknown, field: string): string {
  if (typeof value !== 'string') return refuse(field, 'must be a string');
  if (value.length === 0) return refuse(field, 'must not be empty');
  if (value.length > MAXIMUM_MOUNT_PATH_LENGTH) return refuse(field, 'is too long');
  if (hasControlOrBrokenCharacter(value)) {
    return refuse(field, 'must not hold a control or broken character');
  }
  if (!value.startsWith('/')) return refuse(field, 'must be an absolute path');
  if (value === '/') return value;
  const segments = value.slice(1).split('/');
  if (segments.some((segment) => segment === '' || segment === '.' || segment === '..')) {
    return refuse(field, 'must be normalized: no empty, "." or ".." segment and no trailing slash');
  }
  return value;
}

function readChoice<Choice extends string>(
  value: unknown,
  field: string,
  allowed: readonly Choice[],
): Choice {
  const found = allowed.find((candidate) => candidate === value);
  if (found === undefined) return refuse(field, 'is not an allowed value');
  return found;
}

function readMount(value: unknown, index: number): MountDeclaration {
  const path = `mounts[${index}]`;
  const fields = readPlainFields(value, path, 'invalid-mounts', [
    'id',
    'source',
    'target',
    'access',
    'lifetime',
  ]);
  const id = fields.get('id');
  if (
    typeof id !== 'string' ||
    id.length > MAXIMUM_MOUNT_IDENTIFIER_LENGTH ||
    !IDENTIFIER.test(id)
  ) {
    return refuse(`${path}.id`, 'must be lowercase letters, digits and hyphens, up to 64 long');
  }
  const source = readPlainFields(fields.get('source'), `${path}.source`, 'invalid-mounts', [
    'kind',
    'path',
  ]);
  if (source.get('kind') !== 'directory') {
    return refuse(`${path}.source.kind`, 'must be "directory"');
  }
  const target = readPath(fields.get('target'), `${path}.target`);
  if (target === '/') return refuse(`${path}.target`, 'must not be the root');
  return Object.freeze({
    id,
    source: Object.freeze({
      kind: 'directory' as const,
      path: readPath(source.get('path'), `${path}.source.path`),
    }),
    target,
    access: readChoice(fields.get('access'), `${path}.access`, ACCESSES),
    lifetime: readChoice(fields.get('lifetime'), `${path}.lifetime`, LIFETIMES),
  });
}

/** Whether one target is the other or lies inside it, so the two mounts would shadow each other. */
function overlaps(first: string, second: string): boolean {
  return (
    first === second || second.startsWith(`${first}/`) || first.startsWith(`${second}/`)
  );
}

/**
 * Validate a launch's mounts and return a frozen copy (MNT-4): an array of at most 32 declarations
 * with unique ids and targets that neither repeat nor nest. Throws `ResourceDeclarationError`
 * (`invalid-mounts`) naming the field and never its value, before anything starts, and the copy is
 * what later runs, so a caller that mutates its own array afterwards changes nothing.
 */
export function parseMounts(value: unknown): readonly MountDeclaration[] {
  const mounts = readPlainList(value, 'mounts', 'invalid-mounts', MAXIMUM_MOUNTS).map(readMount);
  const identifiers = new Set<string>();
  mounts.forEach((mount, index) => {
    if (identifiers.has(mount.id)) refuse(`mounts[${index}].id`, 'repeats an earlier mount');
    identifiers.add(mount.id);
    const earlier = mounts.slice(0, index).find((other) => overlaps(other.target, mount.target));
    if (earlier !== undefined) {
      refuse(`mounts[${index}].target`, 'overlaps the target of an earlier mount');
    }
  });
  return Object.freeze(mounts);
}
