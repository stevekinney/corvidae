/** The packed release, as the release workflow's dry run makes it. */

import { runWithHangGuard } from '@lostgradient/testing/hang-guard';
import { afterAll, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { processEnvironment } from './environment-configuration.ts';

const repository = join(import.meta.dir, '../../..');
const version = '0.0.0-local.0';

const directory = await mkdtemp(join(tmpdir(), 'billing-release-'));
afterAll(async () => {
  await rm(directory, { recursive: true, force: true });
});

async function run(command: string[]) {
  const result = await runWithHangGuard(command, {
    cwd: repository,
    env: processEnvironment(),
  });
  if (result.exitCode !== 0) throw new Error(result.stderr.toString());
  return result.stdout.toString();
}

test('packs billing with Storage as a dependency and not copied inside', async () => {
  await run([
    process.execPath,
    'scripts/pack-agent-library-release.ts',
    '--package',
    'billing',
    '--version',
    version,
    '--storage-version',
    version,
    '--outdir',
    directory,
  ]);
  const archive = join(directory, `lostgradient-billing-${version}.tgz`);
  const listed = await run(['tar', '-tzf', archive]);
  const files = listed.split('\n');
  expect(files).toContain('package/dist/index.d.ts');
  expect(files.filter((file) => file.includes('internal/'))).toEqual([]);
  const manifest = JSON.parse(await run(['tar', '-xzOf', archive, 'package/package.json'])) as {
    dependencies: Record<string, string>;
  };
  expect(Object.keys(manifest.dependencies)).toEqual(['@lostgradient/storage', 'stripe']);
  expect(manifest.dependencies['@lostgradient/storage']).toBe(`>=${version} <1.0.0`);
});
