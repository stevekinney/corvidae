/**
 * Fails when a test of a `components/*` workspace reads a file of another workspace by path
 * without declaring that workspace as a dependency.
 *
 *   bun ../../packages/component-tooling/scripts/check-cross-package-reads.ts   # from a workspace
 *
 * Turborepo's graph holds only declared dependencies, so a test that reads a sibling's file by a
 * relative path, a segmented `join(...)`, a repository-anchored string, or through the Cinder
 * source helpers does not run when that file changes. The test belongs in `components/examples`,
 * which depends on every family, or the workspace declares the dependency. The check lives in each
 * workspace's lint lane, so a change to the workspace runs it.
 */

import { existsSync, readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';

import { isTestFile, REPOSITORY_ROOT } from './derive-families.ts';
import { componentsWorkspaceOf, unreadableReads } from './lib/cross-package-reads.ts';

/**
 * Workspaces whose tests may read any workspace: the examples workspace depends on every family
 * through core, and foundation and tokens are read by every family and scan each of them (the
 * accepted read dependencies of the split, decision D5).
 */
export const READS_EVERYTHING = new Set(['examples', 'foundation', 'tokens']);

type Manifest = {
  name?: string;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
};

/** `<file>: <what it reads>` for each test of the workspace that reads an undeclared workspace. */
export function crossPackageReadOffenders(
  workspaceName: string,
  repositoryRoot: string = REPOSITORY_ROOT,
): string[] {
  if (READS_EVERYTHING.has(workspaceName)) return [];
  const root = join(repositoryRoot, 'components', workspaceName);
  const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as Manifest;
  const declaredPackages = new Set(
    Object.keys({
      ...manifest.dependencies,
      ...manifest.devDependencies,
      ...manifest.peerDependencies,
    }),
  );
  // A workspace a path names is readable when it is this one or one this one declares.
  const readable = (path: string): boolean => {
    const target = componentsWorkspaceOf(path);
    if (target === undefined || target === workspaceName) return true;
    // A path that names no file reads nothing (a label in a test's input, a diff's text).
    if (!existsSync(join(repositoryRoot, path))) return true;
    // Core's convention checks scan every component, the examples workspace's among them, which
    // depends on core and so cannot be declared by it.
    if (workspaceName === 'core' && target === 'examples') return true;
    const targetManifest = join(repositoryRoot, 'components', target, 'package.json');
    // A name that is no workspace (a string that only looks like a path) reads nothing.
    if (!existsSync(targetManifest)) return true;
    const { name } = JSON.parse(readFileSync(targetManifest, 'utf8')) as Manifest;
    return name !== undefined && declaredPackages.has(name);
  };
  const offenders: string[] = [];
  for (const path of new Bun.Glob('src/**/*.{ts,svelte}').scanSync({ cwd: root })) {
    if (!isTestFile(path)) continue;
    const file = relative(repositoryRoot, join(root, path));
    const reads = unreadableReads(readFileSync(join(root, path), 'utf8'), file, readable, {
      anchored: true,
      // Core depends on every family, which is what the Cinder source helpers read.
      helpersReadable: workspaceName === 'core',
    });
    if (reads.length > 0) offenders.push(`${file}: ${reads.join(', ')}`);
  }
  return offenders;
}

if (import.meta.main) {
  const workspace = relative(join(REPOSITORY_ROOT, 'components'), resolve(process.cwd()));
  if (workspace === '' || workspace.startsWith('..') || workspace.includes('/')) {
    process.stderr.write('Run this from a components/<workspace> directory.\n');
    process.exit(2);
  }
  const offenders = crossPackageReadOffenders(workspace);
  if (offenders.length > 0) {
    process.stderr.write(
      `check-cross-package-reads: a test reads a workspace this package does not declare.\n` +
        `Declare the dependency, or move the test to components/examples (which depends on every family):\n` +
        offenders.map((offender) => `  ${offender}\n`).join(''),
    );
    process.exit(1);
  }
  process.stdout.write(`check-cross-package-reads — ${workspace}: OK\n`);
}
