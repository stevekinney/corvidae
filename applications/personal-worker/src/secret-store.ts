/**
 * The Worker host's secret store: one file per reference in `<home>/secrets`, each readable only by
 * its owner. The reference names the file, so it is checked before it becomes a path.
 */
import {
  closeSync,
  fchmodSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';

import type { WorkerSecretStore } from '@lostgradient/worker-host';

import { CommandFailure, errorCode } from './failure.ts';
import { readPrivateFile } from './private-file.ts';

export const secretsDirectoryName = 'secrets';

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

export function createSecretStore(home: string): WorkerSecretStore {
  const directory = join(home, secretsDirectoryName);

  function pathOf(reference: string): string {
    const name = referencePattern.exec(reference)?.[1];
    if (name === undefined) throw new CommandFailure('A secret reference is not valid.');
    return join(directory, name);
  }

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
          // The mode given to `open` is narrowed by the umask, so set it exactly.
          fchmodSync(descriptor, 0o600);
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
