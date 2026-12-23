import { readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';

/** The directories under `.tmp` that hold one directory per server process, named by process ID. */
const PROCESS_OUTPUT_DIRECTORIES = ['velveteen', 'live-examples'] as const;

function hasErrorCode(error: unknown, code: string): boolean {
  return error instanceof Error && 'code' in error && error.code === code;
}

function isRunning(processId: number): boolean {
  try {
    process.kill(processId, 0);
    return true;
  } catch (error) {
    // Any other failure, such as EPERM, means a process holds the ID.
    return !hasErrorCode(error, 'ESRCH');
  }
}

/**
 * Remove the build output of servers that are no longer running. Each server writes hundreds of
 * megabytes under its own process ID, and one that is killed cannot remove its own.
 */
export async function removeStaleProcessOutput(temporaryRoot: string): Promise<void> {
  for (const output of PROCESS_OUTPUT_DIRECTORIES) {
    const directory = join(temporaryRoot, output);
    const entries = await readdir(directory, { withFileTypes: true }).catch((error: unknown) => {
      if (hasErrorCode(error, 'ENOENT')) return [];
      throw error;
    });
    for (const entry of entries) {
      if (!entry.isDirectory() || !/^[1-9]\d*$/.test(entry.name)) continue;
      if (isRunning(Number(entry.name))) continue;
      await rm(join(directory, entry.name), { recursive: true, force: true });
    }
  }
}
