import { cp, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join, relative, resolve } from 'node:path';
import { findLocalReferences } from '../src/consumer-installation.ts';

// Proves `billing-consumer/` in a project that never sees the workspace: it is copied outside the
// repository, installed, type-checked, built and then driven in workerd by
// billing's `scripts/verify-consumer.ts`. Without `--packed` everything comes from the npm registry at the
// versions the application names. With it, billing and Velveteen come from archives packed from
// this checkout the way the release workflow packs them, which proves them before they are
// published.
const repository = resolve(import.meta.dir, '../../..');
const fixture = resolve(import.meta.dir, '../billing-consumer');
const registry = 'https://registry.npmjs.org';
// The harness is the test's, not the application's.
const harness = { '@lostgradient/workerd-testing': '0.7.0' };
// What a run of the application in its own folder leaves behind.
const leftovers = new Set([
  '.dev.vars',
  '.velveteen',
  '.wrangler',
  'artifact',
  'bun.lock',
  'node_modules',
  'output',
]);

function run(command: string[], cwd: string): void {
  // load-proof: the install, type-check, build and workerd run are the point of this script.
  const result = Bun.spawnSync([process.execPath, ...command], {
    cwd,
    stdout: 'inherit',
    stderr: 'inherit',
  });
  if (result.exitCode !== 0) {
    throw new Error(`bun ${command.join(' ')} exited with ${result.exitCode}`);
  }
}

const project = await mkdtemp(join(tmpdir(), 'billing-consumer-'));
try {
  if (!relative(repository, project).startsWith('..')) {
    throw new Error(`The consumer directory ${project} sits inside the repository`);
  }
  await cp(fixture, project, {
    recursive: true,
    filter: (source) => !leftovers.has(basename(source)),
  });
  // The test is billing's, which may import billing: workerd-testing can't declare it, since
  // billing already depends on workerd-testing.
  await cp(
    join(repository, 'packages/billing/scripts/verify-consumer.ts'),
    join(project, 'verify.ts'),
  );

  const manifest: {
    dependencies: Record<string, string>;
    devDependencies: Record<string, string>;
  } = await Bun.file(join(project, 'package.json')).json();
  Object.assign(manifest.devDependencies, harness);

  const archives: string[] = [];
  if (Bun.argv.includes('--packed')) {
    const storage = manifest.dependencies['@lostgradient/storage'] ?? '';
    for (const workspace of ['billing', 'velveteen']) {
      const name = `@lostgradient/${workspace}`;
      const version = manifest.dependencies[name] ?? '';
      const archive = `lostgradient-${workspace}-${version}.tgz`;
      run(
        [
          'scripts/pack-agent-library-release.ts',
          '--package',
          workspace,
          '--version',
          version,
          ...(workspace === 'billing' ? ['--storage-version', storage] : []),
          '--outdir',
          join(project, 'archives'),
        ],
        repository,
      );
      manifest.dependencies[name] = `file:./archives/${archive}`;
      archives.push(archive);
    }
  }
  await Bun.write(join(project, 'package.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  run(['install', '--registry', registry], project);

  const local = await findLocalReferences(project);
  const outside = local.filter(
    (reference) => !archives.some((archive) => reference.includes(archive)),
  );
  // What the check above does not look for: git and URL dependencies, and another registry.
  const lockText = await Bun.file(join(project, 'bun.lock')).text();
  // A registry entry names its source in a string; an archive's second field is its manifest.
  const lockfile: unknown = Bun.JSONC.parse(lockText);
  if (
    typeof lockfile !== 'object' ||
    lockfile === null ||
    !('packages' in lockfile) ||
    typeof lockfile.packages !== 'object' ||
    lockfile.packages === null
  ) {
    throw new Error('bun.lock lists no packages');
  }
  for (const entry of Object.values(lockfile.packages)) {
    const [resolved, source]: unknown[] = Array.isArray(entry) ? entry : [];
    if (typeof resolved !== 'string') throw new Error('bun.lock has an entry with no name');
    const fromRegistry =
      /@\d+\.\d+\.\d+[^/:]*$/.test(resolved) &&
      (source === '' || (typeof source === 'string' && source.startsWith(registry)));
    if (!fromRegistry && !archives.some((archive) => resolved.endsWith(`/${archive}`))) {
      outside.push(`bun.lock: ${resolved}`);
    }
  }
  if (outside.length > 0) {
    throw new Error(`Installed from outside npm:\n${outside.join('\n')}`);
  }

  // `svelte-check` and the application's own build.
  run(['run', 'check'], project);
  run(['--no-install', 'verify.ts'], project);
} finally {
  await rm(project, { recursive: true, force: true });
}
