import { cp, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { findLocalReferences } from '../src/consumer-installation.ts';

// Proves the published packages in a project that never sees the workspace: the fixture is copied
// into a fresh directory outside the repository and installed from the npm registry alone.
const repository = resolve(import.meta.dir, '../../..');
const fixture = resolve(import.meta.dir, '../consumer');
const registry = 'https://registry.npmjs.org';

const project = await mkdtemp(join(tmpdir(), 'workerd-registry-consumer-'));
try {
  if (!relative(repository, project).startsWith('..')) {
    throw new Error(`The consumer directory ${project} sits inside the repository`);
  }
  await cp(fixture, project, { recursive: true });
  // load-proof: the install is the point of this run, and it reads the registry on purpose.
  const install = Bun.spawnSync([process.execPath, 'install', '--registry', registry], {
    cwd: project,
    stdout: 'inherit',
    stderr: 'inherit',
  });
  if (install.exitCode !== 0) throw new Error(`bun install exited with ${install.exitCode}`);

  const references = await findLocalReferences(project);
  if (references.length > 0) {
    throw new Error(`The installed tree is not registry only:\n${references.join('\n')}`);
  }

  const verification = Bun.spawnSync([process.execPath, '--no-install', 'verify.ts'], {
    cwd: project,
    stdout: 'inherit',
    stderr: 'inherit',
  });
  if (verification.exitCode !== 0) {
    throw new Error(`The consumer verification exited with ${verification.exitCode}`);
  }
} finally {
  await rm(project, { recursive: true, force: true });
}
