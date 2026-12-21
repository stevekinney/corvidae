import { PINNED_CODEX_VERSION } from '@lostgradient/codex-app-server';
import { expect, spyOn, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { executableVersion, installPinnedCodex } from './codex-process.ts';

// A new binary's first launch can outlast the routine version probe (COR-3175). The stand-in
// package waits past that probe before it answers, and the package download is replaced.
const slowPackage = `mkdir -p node_modules/.bin
printf '#!/bin/sh\\nsleep 4\\necho codex-cli ${PINNED_CODEX_VERSION}\\n' > node_modules/.bin/codex
chmod +x node_modules/.bin/codex`;

async function installSlowRelease() {
  const directory = await mkdtemp(join(tmpdir(), 'interborough-codex-install-'));
  const spawn = Bun.spawn;
  const replaced = spyOn(Bun, 'spawn').mockImplementation(((
    command: string[],
    options: Parameters<typeof spawn>[1],
  ) =>
    spawn(
      command[1] === 'add' ? ['/bin/sh', '-c', slowPackage] : command,
      options,
    )) as typeof Bun.spawn);
  try {
    const installed = join(directory, PINNED_CODEX_VERSION);
    const failure = await installPinnedCodex(directory, installed).then(
      () => undefined,
      (error: unknown) => error,
    );
    replaced.mockRestore();
    const routine = await executableVersion(join(installed, 'node_modules', '.bin', 'codex'));
    return { failure, routine };
  } finally {
    replaced.mockRestore();
    await rm(directory, { recursive: true, force: true });
  }
}

const { failure, routine } = await installSlowRelease();

test('installs a release whose first launch outlasts the routine version probe', () => {
  expect(failure).toBeUndefined();
  // The routine probe still gives up on it, which shows the stand-in is slow enough to matter.
  expect(routine).toBeUndefined();
});
