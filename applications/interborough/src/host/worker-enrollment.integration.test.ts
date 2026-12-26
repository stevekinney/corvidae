/**
 * COR-3247, AC13: the shipped `corvidae-worker` command, run as a process from a temporary home with
 * an empty `HOME`, pairs with a real host, keeps its pairing across the host's restart, and reads an
 * administrator's revocation as confirmed when it unpairs.
 */
import { spawnWithHangGuard } from '@lostgradient/testing/hang-guard';
import { outcomeOf, rethrow } from '@lostgradient/testing/module-scope-scenario';
import { describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { createWorld, pluck } from './worker-enrollment.test-support.ts';

const main = join(import.meta.dir, '../../../personal-worker/src/main.ts');

// The scenario starts processes, so it runs at module scope, where no per-test timeout applies.
const enrollment = await outcomeOf(async () => {
  const directory = await mkdtemp(join(tmpdir(), 'interborough-enrolled-worker-'));
  try {
    await using world = await createWorld();
    // An empty `HOME`, so the command finds nothing of this machine's.
    await mkdir(join(directory, 'user'));

    /** One command of the shipped executable, with nothing of this process's environment. */
    async function worker(argumentList: readonly string[], input?: string) {
      const child = spawnWithHangGuard([main, ...argumentList, '--home', join(directory, 'home')], {
        cwd: directory,
        env: {
          PATH: `${dirname(process.execPath)}:/usr/bin:/bin`,
          HOME: join(directory, 'user'),
          TMPDIR: directory,
        },
        stdin: input === undefined ? 'ignore' : new Blob([input]),
        stdout: 'pipe',
        stderr: 'pipe',
      });
      const [exit, output, errors] = await Promise.all([
        child.exited,
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
      ]);
      return { exit, output, errors };
    }

    const status = async () =>
      JSON.parse(await pluck(worker(['pairing', 'status', '--json']), 'output')) as Record<
        string,
        unknown
      >;

    expect(await worker(['init'])).toMatchObject({ exit: 0 });
    const issued = await world.code();
    const paired = await worker(
      ['pair', '--origin', issued.origin, '--scope', issued.scopeId, '--code-stdin', '--yes'],
      `${issued.code}\n`,
    );
    expect(paired).toMatchObject({ exit: 0 });
    const report = await status();
    expect(report).toMatchObject({
      state: 'active',
      origin: world.origin(),
      scopeId: issued.scopeId,
      generation: 1,
    });
    const installationId = report['installationId'] as string;
    expect(await world.list()).toMatchObject([{ installationId, state: 'active' }]);

    await world.restart();
    expect(await world.list()).toMatchObject([{ installationId, state: 'active' }]);
    expect(await pluck(world.revoke(installationId, 'other-admin'), 'fault')).toBeUndefined();
    const unpaired = await worker(['unpair', '--json']);
    expect(unpaired.exit).toBe(0);
    expect(JSON.parse(unpaired.output)).toMatchObject({
      local: 'removed',
      remoteRevocation: 'confirmed',
    });
    expect(await status()).toMatchObject({ state: 'unpaired', remoteRevocation: 'confirmed' });
    expect(await world.list()).toMatchObject([{ installationId, state: 'revoked' }]);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

describe('AC13 the shipped command against a real host', () => {
  test('pairs, keeps its pairing across a restart, and unpairs as confirmed once revoked', () => {
    rethrow(enrollment);
  });
});
