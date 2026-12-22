/**
 * Where a component package's components live, as core's manifest enumerates them.
 *
 * A package's components are the directories of its own components root. Core (`@lostgradient/cinder`)
 * holds none: it lists the components of its _family dependencies_, the `workspace:` dependencies in
 * `package.json` that sit in the same `components/` directory as core and hold at least one component
 * of their own, each exactly once. Foundation and tokens are dependencies of the same kind, but own
 * no component directory, so they list nothing.
 *
 * Every consumer that needs to find a component (the manifest generator, the playground, the
 * source fingerprint, the browser-fixture manifest and the design-system build) reads this one
 * enumeration, so a family added to core's dependencies reaches all of them without another edit.
 */

import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';

import {
  declaredComponentDirectories,
  declaredComponents,
  type DiscoveredComponent,
} from './component-meta.ts';

/** The dependencies of core that hold no family: the shared partials and the tokens. */
const SHARED_WORKSPACES = new Set(['foundation', 'tokens']);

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
export function familyPackageRoots(
  coreRoot: string,
  candidate?: string,
  readManifest: (path: string) => unknown = (path) => JSON.parse(readFileSync(path, 'utf8')),
): string[] {
  const root = realpathSync(coreRoot);
  const manifest = readManifest(join(root, 'package.json')) as {
    dependencies?: Record<string, string>;
  };
  const roots: string[] = [];
  for (const [name, range] of Object.entries(manifest.dependencies ?? {})) {
    if (!range.startsWith('workspace:') || !name.startsWith('@lostgradient/')) continue;
    // A family workspace sits beside core under its own name (`@lostgradient/card` in
    // `components/card`). Found by name, never through `node_modules`, whose workspace links may
    // lead to another checkout (a worktree that borrows this one's install).
    const packageRoot = join(dirname(root), name.slice('@lostgradient/'.length));
    if (candidate !== undefined && packageRoot !== candidate) continue;
    if (packageRoot === root || !existsSync(join(packageRoot, 'package.json'))) continue;
    const { name: packageName } = readManifest(join(packageRoot, 'package.json')) as {
      name?: string;
    };
    if (packageName !== name) continue;
    // Foundation and tokens are dependencies of the same kind that own no component of their own.
    // Judged by name and directory, never by the family map, which `derive-families.ts` derives
    // from the families this finds.
    if (
      SHARED_WORKSPACES.has(name.slice('@lostgradient/'.length)) ||
      !existsSync(join(packageRoot, 'src', 'components'))
    ) {
      continue;
    }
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

/** This repository's core, the default `coreRoot` of the helpers below. */
export const CORE_ROOT = join(import.meta.dir, '../../../../components/core');

/**
 * The packages holding Cinder's component source: core and each family it depends on
 * (`familyPackageRoots`). A check over Cinder's components reads every one, and a family's
 * component keeps the `src/components/<name>` path it had in core.
 */
export function cinderPackageRoots(coreRoot: string = CORE_ROOT): string[] {
  const root = realpathSync(coreRoot);
  return [root, ...familyPackageRoots(root)];
}

/**
 * The workspaces holding Cinder's source: {@link cinderPackageRoots} and the foundation workspace
 * beside core, which owns the shared partials, `_internal` and `utilities` (COR-2084).
 */
export function cinderSourceRoots(coreRoot: string = CORE_ROOT): string[] {
  const [core, ...families] = cinderPackageRoots(coreRoot);
  return [core as string, join(dirname(core as string), 'foundation'), ...families];
}

/**
 * The `src/components` directory of each package root that has one. Core is the aggregator and
 * holds none, so a scan that read `join(root, 'src', 'components')` of every root would fail on it.
 */
export function componentsDirectoriesOf(roots: readonly string[]): string[] {
  return roots
    .map((root) => join(root, 'src', 'components'))
    .filter((directory) => existsSync(directory));
}

/**
 * The file `src/components/<path>` (`alert/alert.css`) of whichever Cinder package holds it, core
 * first, else core's path: a component keeps that path when it moves to a family workspace.
 */
export function cinderComponentFile(path: string, coreRoot: string = CORE_ROOT): string {
  const candidates = cinderPackageRoots(coreRoot).map((root) =>
    join(root, 'src', 'components', path),
  );
  return candidates.find((candidate) => existsSync(candidate)) ?? (candidates[0] as string);
}

/**
 * Each Cinder family workspace as a repository path (`components/<family>`), sorted: what a
 * repository guard that scans Cinder's source adds to its `components/core` entry.
 */
export function cinderFamilyDirectories(coreRoot: string = CORE_ROOT): string[] {
  const repositoryRoot = dirname(dirname(realpathSync(coreRoot)));
  return familyPackageRoots(coreRoot)
    .map((root) => relative(repositoryRoot, root).split('\\').join('/'))
    .toSorted();
}

/**
 * Every Cinder component directory (`declaredComponentDirectories` over {@link cinderPackageRoots}),
 * sorted by name, so a check over Cinder's components sees each family's too.
 */
export function discoverCinderComponentDirectories(
  coreRoot: string = CORE_ROOT,
): DiscoveredComponent[] {
  return cinderPackageRoots(coreRoot)
    .flatMap((root) => declaredComponentDirectories(root))
    .toSorted((left, right) => left.name.localeCompare(right.name));
}

function posixRelative(from: string, to: string): string {
  return relative(from, to).split('\\').join('/');
}

/**
 * Every component of the package at `packageRoot`, sorted by id. With `includeFamilies`, the
 * components of its family dependencies join them (core holds none of its own, so they are all of
 * them). A component id found twice throws, naming both directories.
 */
export function resolvePackageComponents(
  packageRoot: string,
  repositoryRoot: string,
  options: { includeFamilies?: boolean } = {},
): ResolvedComponent[] {
  const root = realpathSync(packageRoot);
  const repository = realpathSync(repositoryRoot);
  // Core's own directory lists nothing while it holds no component, which is its settled state.
  const roots = [root, ...(options.includeFamilies === true ? familyPackageRoots(root) : [])];
  const byId = new Map<string, ResolvedComponent>();
  for (const ownerRoot of roots) {
    for (const component of declaredComponents(ownerRoot)) {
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
