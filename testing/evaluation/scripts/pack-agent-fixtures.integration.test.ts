import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { outcomeOf, rethrow, runWithHangGuard } from '@lostgradient/testing';
import { expect, test } from 'bun:test';

import { verifyAgentFixtures } from './verify-agent-fixtures';

const installed = await outcomeOf(async () => {
  const root = await mkdtemp(join(tmpdir(), 'corvidae-agent-fixture-consumer-'));
  const repository = resolve(import.meta.dir, '../../..');
  try {
    const pack = [
      process.execPath,
      join(import.meta.dir, 'pack-agent-fixtures.ts'),
      '--version',
      '0.1.0-test',
      '--armorer-version',
      '3.0.0',
    ];
    const first = join(root, 'first');
    const second = join(root, 'second');
    await run([...pack, '--outdir', first], repository);
    await run([...pack, '--outdir', second], repository);
    const filename = 'lostgradient-agent-fixtures-0.1.0-test.tgz';
    const archive = join(first, filename);
    expect(await Bun.file(archive).arrayBuffer()).toEqual(
      await Bun.file(join(second, filename)).arrayBuffer(),
    );

    await verifyAgentFixtures(archive, '3.0.0');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

async function run(command: string[], cwd: string): Promise<void> {
  const result = await runWithHangGuard(command, { cwd });
  if (!result.success)
    throw new Error(
      `${command.join(' ')} exited ${result.exitCode}\n${result.stdout.toString()}\n${result.stderr.toString()}`,
    );
}

test('installs the reproducible fixture release in an independent Node and Bun consumer', () => {
  rethrow(installed);
});
