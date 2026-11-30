import { expect } from 'bun:test';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { spawnWithHangGuard } from '../testing/testing/src/hang-guard.ts';
import { createScenarios } from './chef/scenario.test-support.ts';
import { readProcessPaths, usingInside, workingInside } from './process-paths.ts';

/**
 * Real processes on the real host: a child working inside a directory, and a child holding a
 * file inside it from elsewhere, read back through the kernel (`/proc` on Linux, `libproc` on
 * macOS). Each child prints a line once its state is in place, so nothing waits on a clock.
 */

let sandbox = '';
const children: ReturnType<typeof spawnWithHangGuard>[] = [];

const scenarios = createScenarios({
  setUp() {
    sandbox = realpathSync(mkdtempSync(join(tmpdir(), 'process-paths-')));
  },
  async tearDown() {
    for (const child of children.splice(0)) {
      child.kill();
      await child.exited;
    }
    rmSync(sandbox, { recursive: true, force: true });
  },
});

/** Starts `script` under `sh` in `cwd` and resolves once it has printed its first line. */
async function started(script: string, cwd: string): Promise<number> {
  const child = spawnWithHangGuard(['sh', '-c', script], { cwd, stdout: 'pipe' });
  children.push(child);
  const reader = child.stdout.getReader();
  const { value } = await reader.read();
  reader.releaseLock();
  expect(new TextDecoder().decode(value)).toBe('ready\n');
  return child.pid;
}

scenarios.scenario('sees a process whose working directory is inside the directory', async () => {
  const pid = await started('echo ready; exec sleep 30', sandbox);
  const listing = readProcessPaths();
  expect(workingInside(sandbox, listing).map((item) => item.pid)).toContain(pid);
  expect(usingInside(sandbox, listing).map((item) => item.pid)).toContain(pid);
});

scenarios.scenario('sees a process holding an open file inside the directory', async () => {
  const file = join(sandbox, 'held.txt');
  writeFileSync(file, 'x');
  // Descriptor 3 stays open across `exec`, so `sleep` holds the file from `/`.
  const pid = await started(`exec 3<'${file}'; echo ready; exec sleep 30`, '/');
  const listing = readProcessPaths({ heldPaths: true });
  expect(workingInside(sandbox, listing).map((item) => item.pid)).not.toContain(pid);
  expect(usingInside(sandbox, listing).map((item) => item.pid)).toContain(pid);
});

scenarios.scenario('shows this process where it works, and nothing in an unused directory', () => {
  const listing = readProcessPaths({ heldPaths: true });
  expect(listing.find((item) => item.pid === process.pid)?.workingDirectory).toBe(
    realpathSync(process.cwd()),
  );
  expect(usingInside(sandbox, listing)).toEqual([]);
});

await scenarios.settled();
