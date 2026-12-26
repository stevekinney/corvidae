/**
 * The Worker host's secret store: one file per reference in `<home>/secrets`, each readable only by
 * its owner. The reference names the file, so it is checked before it becomes a path.
 */
import {
  closeSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';

import type { WorkerSecretStore } from '@lostgradient/worker-host';

import { CommandFailure, errorCode } from './failure.ts';
import { readPrivateFile } from './private-file.ts';

const secretsDirectoryName = 'secrets';

const referencePattern =
  /^worker-host\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/;

function synchronize(path: string): void {
  const descriptor = openSync(path, 'r');
  try {
    fsyncSync(descriptor);
  } finally {
    closeSync(descriptor);
  }
}

/** The secrets directory, or `false` when it is absent. A link or a file is refused. */
function directoryExists(directory: string): boolean {
  try {
    if (lstatSync(directory).isDirectory()) return true;
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return false;
    throw error;
  }
  throw new CommandFailure(`${directory} is not a directory.`);
}

/** The name `put` writes under before the rename: the secret's identifier, then its own. */
const stagedPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.tmp$/;

/**
 * Deletes the secrets a crash left under their temporary names, which no record refers to. Only the
 * holder of the instance guard may call it: anyone else's `put` could be between write and rename.
 */
export function removeStagedSecrets(home: string): void {
  const directory = join(home, secretsDirectoryName);
  // A link or a file is left for the store to refuse when it is used.
  if (!lstatSync(directory, { throwIfNoEntry: false })?.isDirectory()) return;
  const staged = readdirSync(directory, { withFileTypes: true }).filter(
    (entry) => entry.isFile() && stagedPattern.test(entry.name),
  );
  for (const entry of staged) unlinkSync(join(directory, entry.name));
  if (staged.length > 0) synchronize(directory);
}

/** The file a secret reference names. */
function secretPathOf(home: string, reference: string): string {
  const name = referencePattern.exec(reference)?.[1];
  if (name === undefined) throw new CommandFailure('A secret reference is not valid.');
  return join(home, secretsDirectoryName, name);
}

/** Whether a secret's file is there, judged by its type alone: it is not opened. */
export function inspectSecret(
  home: string,
  reference: string,
): 'present' | 'absent' | 'unreadable' {
  try {
    const path = secretPathOf(home, reference);
    const directory = lstatSync(join(home, secretsDirectoryName), { throwIfNoEntry: false });
    if (directory === undefined) return 'absent';
    if (!directory.isDirectory()) return 'unreadable';
    const file = lstatSync(path, { throwIfNoEntry: false });
    if (file === undefined) return 'absent';
    return file.isFile() ? 'present' : 'unreadable';
  } catch {
    return 'unreadable';
  }
}

export function createSecretStore(home: string): WorkerSecretStore {
  const directory = join(home, secretsDirectoryName);
  const pathOf = (reference: string) => secretPathOf(home, reference);

  return {
    async put(reference, secret) {
      const path = pathOf(reference);
      if (!directoryExists(directory)) {
        mkdirSync(directory, { mode: 0o700 });
        synchronize(home);
      }
      const staged = `${path}.${crypto.randomUUID()}.tmp`;
      const descriptor = openSync(staged, 'wx', 0o600);
      try {
        try {
          writeFileSync(descriptor, secret);
          fsyncSync(descriptor);
        } finally {
          closeSync(descriptor);
        }
        renameSync(staged, path);
      } catch (error) {
        unlinkSync(staged);
        throw error;
      }
      synchronize(directory);
    },
    async get(reference) {
      const path = pathOf(reference);
      return directoryExists(directory) ? readPrivateFile(path) : undefined;
    },
    async delete(reference) {
      const path = pathOf(reference);
      if (!directoryExists(directory)) return;
      try {
        unlinkSync(path);
      } catch (error) {
        if (errorCode(error) === 'ENOENT') return;
        throw error;
      }
      synchronize(directory);
    },
  };
}
