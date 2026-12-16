/**
 * Where a component package's components live, as core's manifest enumerates them.
 *
 * A package's components are the directories of its own components root. Core (`@lostgradient/cinder`)
 * additionally lists the components of its _family dependencies_: the `workspace:` dependencies in
 * `package.json` that sit in the same `components/` directory as core and hold at least one component
 * of their own. Foundation and tokens are dependencies of the same kind, but own no component
 * directory, so they list nothing. Until every family is extracted (COR-2091), components still
 * inside core and components in families are listed together, each exactly once.
 *
 * Every consumer that needs to find a component (the manifest generator, the playground, the
 * source fingerprint, the browser-fixture manifest and the design-system build) reads this one
 * enumeration, so a family added to core's dependencies reaches all of them without another edit.
 */

import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';

import { discoverMetaComponents } from './component-meta.ts';

/** One component and where it lives. */
export type ResolvedComponent = {
  /** Kebab-case component id, the component directory's name. */
  id: string;
  /** Absolute directory of the component. */
  directory: string;
  /** Absolute root of the package that owns the component. */
  packageRoot: string;
  /** The component directory relative to the repository root, with forward slashes. */
  sourceDirectory: string;
};

/**
 * The absolute roots of core's family dependencies, in dependency order: each `workspace:`
 * dependency of the package at `coreRoot` that sits beside it under `components/` and owns at least
 * one component directory.
 */
export function familyPackageRoots(coreRoot: string): string[] {
  const root = realpathSync(coreRoot);
  const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as {
    dependencies?: Record<string, string>;
  };
  const roots: string[] = [];
  for (const [name, range] of Object.entries(manifest.dependencies ?? {})) {
    if (!range.startsWith('workspace:')) continue;
    // The package barrel is `<root>/src/index.ts`, so the root is two directories above it.
    const entry = Bun.resolveSync(name, root);
    const packageRoot = realpathSync(dirname(dirname(entry)));
    if (dirname(packageRoot) !== dirname(root) || packageRoot === root) continue;
    if (!existsSync(join(packageRoot, 'package.json'))) continue;
    if (discoverMetaComponents(packageRoot).length === 0) continue;
    roots.push(packageRoot);
  }
  return roots;
}

/**
 * The examples workspace (`components/examples`, `@lostgradient/examples`) beside the core at
 * `coreRoot`: it holds every Cinder component's `examples/` directory, under the same
 * `src/components/<component>/examples/` path the component had in core, and the tests and fixtures
 * that mount components of more than one family. It depends on core and the families; nothing
 * depends on it. Undefined when the tree has no such workspace.
 */
export function examplesPackageRoot(coreRoot: string): string | undefined {
  const root = join(dirname(realpathSync(coreRoot)), 'examples');
  return existsSync(join(root, 'package.json')) ? root : undefined;
}

/**
 * The directories holding Cinder's `<component>/examples/` folders: the examples workspace's
 * `src/components` when it exists, else core's own components root.
 */
export function cinderExampleRoots(coreRoot: string): string[] {
  const examples = examplesPackageRoot(coreRoot);
  return [join(examples ?? realpathSync(coreRoot), 'src', 'components')];
}

function posixRelative(from: string, to: string): string {
  return relative(from, to).split('\\').join('/');
}

/**
 * Every component of the package at `packageRoot`, sorted by id. With `includeFamilies`, the
 * components of its family dependencies join them. A component id found twice throws, naming both
 * directories.
 */
export function resolvePackageComponents(
  packageRoot: string,
  repositoryRoot: string,
  options: { includeFamilies?: boolean } = {},
): ResolvedComponent[] {
  const root = realpathSync(packageRoot);
  const repository = realpathSync(repositoryRoot);
  const roots = [root, ...(options.includeFamilies === true ? familyPackageRoots(root) : [])];
  const byId = new Map<string, ResolvedComponent>();
  for (const ownerRoot of roots) {
    for (const component of discoverMetaComponents(ownerRoot)) {
      const resolved: ResolvedComponent = {
        id: component.id,
        directory: component.directory,
        packageRoot: ownerRoot,
        sourceDirectory: posixRelative(repository, component.directory),
      };
      const existing = byId.get(resolved.id);
      if (existing !== undefined) {
        throw new Error(
          `Component "${resolved.id}" is listed twice: ${existing.sourceDirectory} and ${resolved.sourceDirectory}`,
        );
      }
      byId.set(resolved.id, resolved);
    }
  }
  return [...byId.values()].toSorted((left, right) => left.id.localeCompare(right.id));
}
