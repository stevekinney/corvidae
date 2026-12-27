import {
  closeSync,
  constants,
  fchmodSync,
  fstatSync,
  fsyncSync,
  linkSync,
  openSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname } from 'node:path';

import { CommandFailure, errorCode } from './failure.ts';

/** Far more than any file this command writes, so a foreign file is refused unread. */
const maximumBytes = 64 * 1024;

/** The name `publishExclusively` stages a file under before linking it into place. */
export function isStagedFileName(name: string, target: string): boolean {
  return name.startsWith(`${target}.`) && name.endsWith('.tmp');
}

/**
 * The text of a regular file, or `undefined` when nothing is there. A symbolic link, any other kind
 * of entry, and a file that cannot be read are refused, never read as absent.
 */
export function readPrivateFile(path: string): string | undefined {
  let descriptor: number;
  try {
    descriptor = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return undefined;
    throw new CommandFailure(
      errorCode(error) === 'ELOOP'
        ? `${path} is a symbolic link.`
        : `${path} cannot be read (${errorCode(error) ?? 'unknown error'}).`,
    );
  }
  try {
    const status = fstatSync(descriptor);
    if (!status.isFile()) throw new CommandFailure(`${path} is not a regular file.`);
    if (status.size > maximumBytes) throw new CommandFailure(`${path} is too large.`);
    return readFileSync(descriptor, 'utf8');
  } finally {
    closeSync(descriptor);
  }
}

function synchronize(path: string): void {
  const descriptor = openSync(path, 'r');
  try {
    fsyncSync(descriptor);
  } finally {
    closeSync(descriptor);
  }
}

/**
 * Writes `contents` to `staged`, readable by its owner alone, and renames it over `path`, so a
 * reader sees the old file or the new one and never part of either. A `durable` write is on disk
 * when this returns.
 */
export function replacePrivateFile(
  path: string,
  contents: string,
  { staged, durable }: { readonly staged: string; readonly durable: boolean },
): void {
  const { O_CREAT, O_NOFOLLOW, O_NONBLOCK, O_TRUNC, O_WRONLY } = constants;
  // A link or a pipe left at the staged name is refused rather than followed or waited on.
  const descriptor = openSync(
    staged,
    O_WRONLY | O_CREAT | O_TRUNC | O_NOFOLLOW | O_NONBLOCK,
    0o600,
  );
  try {
    try {
      // The mode given to `open` is narrowed by the umask, so set it exactly.
      fchmodSync(descriptor, 0o600);
      writeFileSync(descriptor, contents);
      if (durable) fsyncSync(descriptor);
    } finally {
      closeSync(descriptor);
    }
    renameSync(staged, path);
  } catch (error) {
    unlinkSync(staged);
    throw error;
  }
  if (durable) synchronize(dirname(path));
}

/**
 * Creates `path` as a complete file only its owner can read, or returns false when something is
 * already there. The contents are written aside and linked into place, so a reader never sees part
 * of a file and a second writer never replaces the first.
 */
export function publishExclusively(path: string, contents: string): boolean {
  const staged = `${path}.${crypto.randomUUID()}.tmp`;
  const descriptor = openSync(staged, 'wx', 0o600);
  try {
    try {
      // The mode given to `open` is narrowed by the umask, so set it exactly.
      fchmodSync(descriptor, 0o600);
      writeFileSync(descriptor, contents);
      fsyncSync(descriptor);
    } finally {
      closeSync(descriptor);
    }
    try {
      linkSync(staged, path);
    } catch (error) {
      if (errorCode(error) === 'EEXIST') return false;
      throw error;
    }
  } finally {
    unlinkSync(staged);
  }
  synchronize(dirname(path));
  return true;
}
