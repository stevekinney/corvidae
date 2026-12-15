/**
 * Which repository paths can change the deployed Cinder Playground: a non-test file in a
 * workspace of the playground's dependency closure, or a root input to `bun install` or
 * TypeScript. The Worker deploys through Workers Builds with watch paths that cover the same set.
 */

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/** Root files that change what `bun install` resolves or how TypeScript reads the sources. */
const ROOT_INPUT = /^(package\.json|bun\.lock|bunfig\.toml|tsconfig[^/]*\.json)$/;

/**
 * Files only a test runner reads. The static export imports none of them, so a change confined to
 * them cannot change the site. Anything else in a closure workspace, a test helper included, still
 * counts.
 */
const TEST_ONLY =
  /(\.(test|spec|bench)\.(ts|svelte)$|^applications\/playground\/(tests\/|playwright\.config\.ts$))/;

type Manifest = Record<string, unknown>;

export type Workspace = { name: string; directory: string; manifest: Manifest };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readManifest(path: string): Manifest {
  const parsed: unknown = JSON.parse(readFileSync(path, 'utf8'));
  if (!isRecord(parsed)) throw new Error(`${path} is not a JSON object`);
  return parsed;
}

/** Every workspace the root manifest declares, expanding `directory/*` patterns one level. */
export function readWorkspaces(repositoryRoot: string): Workspace[] {
  const patterns = readManifest(join(repositoryRoot, 'package.json'))['workspaces'];
  if (!Array.isArray(patterns)) throw new Error('the root package.json declares no workspaces');
  const directories: string[] = [];
  for (const pattern of patterns) {
    if (typeof pattern !== 'string') throw new Error(`unsupported workspace pattern ${pattern}`);
    if (pattern.endsWith('/*')) {
      const parent = pattern.slice(0, -2);
      if (!existsSync(join(repositoryRoot, parent))) continue;
      for (const entry of readdirSync(join(repositoryRoot, parent), { withFileTypes: true })) {
        if (entry.isDirectory()) directories.push(`${parent}/${entry.name}`);
      }
    } else if (pattern.includes('*')) {
      throw new Error(`unsupported workspace pattern ${pattern}`);
    } else {
      directories.push(pattern);
    }
  }
  return directories
    .filter((directory) => existsSync(join(repositoryRoot, directory, 'package.json')))
    .map((directory) => {
      const manifest = readManifest(join(repositoryRoot, directory, 'package.json'));
      const name = manifest['name'];
      if (typeof name !== 'string') throw new Error(`${directory}/package.json has no name`);
      return { name, directory, manifest };
    });
}

function workspaceDependencies(manifest: Manifest, fields: readonly string[]): string[] {
  return fields.flatMap((field) => {
    const dependencies = manifest[field];
    return isRecord(dependencies) ? Object.keys(dependencies) : [];
  });
}

/**
 * The workspaces the playground's build can read: the playground, its development dependencies
 * (the shared TypeScript configuration), and every workspace any of those depends on at runtime.
 */
export function dependencyClosure(workspaces: readonly Workspace[], start: string): Workspace[] {
  const byName = new Map(workspaces.map((workspace) => [workspace.name, workspace]));
  const root = byName.get(start);
  if (root === undefined) throw new Error(`no workspace is named ${start}`);
  const runtimeFields = ['dependencies', 'peerDependencies', 'optionalDependencies'] as const;
  const reached = new Map<string, Workspace>();
  const pending = [
    root,
    ...workspaceDependencies(root.manifest, ['devDependencies']).flatMap(
      (name) => byName.get(name) ?? [],
    ),
  ];
  for (let workspace = pending.pop(); workspace !== undefined; workspace = pending.pop()) {
    if (reached.has(workspace.name)) continue;
    reached.set(workspace.name, workspace);
    for (const name of workspaceDependencies(workspace.manifest, runtimeFields)) {
      const dependency = byName.get(name);
      if (dependency !== undefined) pending.push(dependency);
    }
  }
  return [...reached.values()].toSorted((left, right) =>
    left.directory.localeCompare(right.directory),
  );
}

/** Whether a repository path can change the playground deployment. */
export function reachesPlaygroundDeployment(file: string, closure: readonly Workspace[]): boolean {
  return (
    ROOT_INPUT.test(file) ||
    (!TEST_ONLY.test(file) &&
      closure.some((workspace) => file.startsWith(`${workspace.directory}/`)))
  );
}
