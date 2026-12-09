import { copyFile, mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { outcomeOf, rethrow, runWithHangGuard } from '@lostgradient/testing';
import { bundleForNode, resolveNativeNode } from '@lostgradient/testing/node-runtime';
import { expect, test } from 'bun:test';

import { temporalDiagnostics } from './diagnostics';

const source = join(import.meta.dir, 'example');
const deployment = await outcomeOf(async () => {
  const folder = await mkdtemp(join(tmpdir(), 'corvidae-ordinary-temporal-'));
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
    const bundle = await bundleForNode([join(import.meta.dir, 'verify-deployment.ts')]);
    try {
      const [entry] = bundle.files;
      if (entry === undefined) throw new Error('The installed example verifier did not build.');
      const result = await runWithHangGuard([node, '--trace-deprecation', entry, folder]);
      expect({
        exitCode: result.exitCode,
        ...temporalDiagnostics(result.stderr.toString()),
      }).toEqual({
        exitCode: 0,
        startup: '',
        worker: '',
        teardown: '',
      });
    } finally {
      await rm(bundle.directory, { recursive: true, force: true });
    }
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});

test('deploys the Node example from registry-installed dependencies to ordinary Temporal', () => {
  rethrow(deployment);
});
