import { copyFile, mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { PostgresStorage } from '@lostgradient/storage-postgres';
import { outcomeOf, rethrow, runWithHangGuard } from '@lostgradient/testing';
import { bundleForNode, resolveNativeNode } from '@lostgradient/testing/node-runtime';
import { createPostgresTestServer } from '@lostgradient/testing/postgres-server';
import { expect, test } from 'bun:test';

import { temporalDiagnostics } from './diagnostics';

const source = join(import.meta.dir, 'example');
const scenarios = ['decisions', 'recovery'] as const;

/** Each scenario process's exit code and diagnostics, in the order of `scenarios`. */
const outcomes: ({ exitCode: number | null } & ReturnType<typeof temporalDiagnostics>)[] = [];

/**
 * Install the example outside the workspace once, then run the scenarios at the same time, each in
 * its own Node process with its own server, provider, task queue and budget scope.
 */
async function deploy() {
  // Throws without a database: these scenarios fail rather than skip.
  await using database = await createPostgresTestServer();
  // Create the shared table before two Worker processes can race to.
  await using storage = new PostgresStorage({ url: database.url });
  await storage.get('corvidae:approval-example');
  const folder = await mkdtemp(join(tmpdir(), 'corvidae-approval-temporal-'));
  try {
    const inputs = await readdir(source, { withFileTypes: true });
    await Promise.all(
      inputs
        .filter((input) => input.isFile() && /\.(?:ts|json)$/u.test(input.name))
        .map((input) => copyFile(join(source, input.name), join(folder, input.name))),
    );
    const install = await runWithHangGuard(['bun', 'install', '--ignore-scripts'], { cwd: folder });
    if (!install.success) throw new Error(install.stderr.toString());
    const build = await runWithHangGuard(['bun', 'run', 'build'], { cwd: folder });
    if (!build.success) throw new Error(build.stderr.toString());

    const node = await resolveNativeNode();
    const bundle = await bundleForNode(
      scenarios.map((name) => join(import.meta.dir, `approval-${name}-verification.ts`)),
    );
    try {
      // Both settle before the bundle is removed, so one that throws cannot cut the other short.
      const processes = await Promise.allSettled(
        bundle.files.map(async (entry, index) => {
          const result = await runWithHangGuard([node, '--trace-deprecation', entry, folder], {
            env: { ...Bun.env, EXAMPLE_POSTGRES_URL: database.url },
          });
          outcomes[index] = {
            exitCode: result.exitCode,
            ...temporalDiagnostics(result.stderr.toString()),
          };
        }),
      );
      for (const settled of processes) if (settled.status === 'rejected') throw settled.reason;
    } finally {
      await rm(bundle.directory, { recursive: true, force: true });
    }
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

const deployment = await outcomeOf(deploy);
const clean = { exitCode: 0, startup: '', worker: '', teardown: '' };

test('gates the installed agent tool behind the approval protocol', () => {
  rethrow(deployment);
  expect(outcomes[0]).toEqual(clean);
});

test('keeps one provider effect across a replaced Worker and holds an unknown outcome', () => {
  rethrow(deployment);
  expect(outcomes[1]).toEqual(clean);
});
