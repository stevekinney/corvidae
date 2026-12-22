import { existsSync, readFileSync, readdirSync, statSync, type Dirent } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { TOKENS_GENERATED_OUTPUTS } from '../../../../components/tokens/scripts/tokens/generated-outputs.ts';
import { cinderExampleRoots, familyPackageRoots } from './component-families.ts';

export type FileEvidence = { path: string; hash: string };
export type ProducerSnapshot = {
  files: Map<string, string[]>;
  hashes: Map<string, string>;
  evidence: Map<string, FileEvidence>;
  directories: Map<string, string[]>;
  optionalPaths: Map<string, boolean>;
  roots: Map<string, string[]>;
  manifests: Map<string, unknown>;
};
export const createProducerSnapshot = (): ProducerSnapshot => ({
  files: new Map(),
  hashes: new Map(),
  evidence: new Map(),
  directories: new Map(),
  optionalPaths: new Map(),
  roots: new Map(),
  manifests: new Map(),
});

function readSnapshotManifest(path: string, snapshot: ProducerSnapshot): unknown {
  if (!snapshot.manifests.has(path))
    snapshot.manifests.set(path, JSON.parse(readFileSync(path, 'utf8')));
  return snapshot.manifests.get(path);
}

/** Return portable, deterministic observations for a completed producer snapshot. */
export function producerDiscovery(root: string, snapshot: ProducerSnapshot) {
  const portable = (path: string) => {
    const name = relative(root, path);
    if (!name || name === '..' || name.startsWith(`..${sep}`) || isAbsolute(name))
      throw new Error(`Producer path is outside the repository: ${path}`);
    return name.split(sep).join('/');
  };
  return {
    directories: [...snapshot.directories]
      .map(([path, members]) => ({
        path: portable(path),
        members: members.map(portable).toSorted(),
      }))
      .toSorted((a, b) => a.path.localeCompare(b.path)),
    optionalPaths: [...snapshot.optionalPaths]
      .map(([path, exists]) => ({
        path: portable(path),
        exists,
      }))
      .toSorted((a, b) => a.path.localeCompare(b.path)),
    roots: [...snapshot.roots]
      .map(([kind, paths]) => ({
        kind,
        paths: paths.map(portable).toSorted(),
      }))
      .toSorted((a, b) => a.kind.localeCompare(b.kind)),
  };
}

const ignoredDirectories = new Set([
  'node_modules',
  '.metadata',
  '.types',
  '.turbo',
  '.cache',
  'coverage',
]);

/** Resolve recorded paths using one directory listing per parent for this validation. */
export function createDiscoveryResolver(root: string) {
  const absoluteRoot = resolve(root);
  const directories = new Map<string, Promise<Map<string, Dirent>>>();
  const resolved = new Map<string, { path: string; exists: boolean; entry: Dirent | undefined }>();
  // A lookup checks all ancestors before listing a parent. Share the in-flight listing
  // with the membership walk and other file readers in this observation only.
  const list = (name: string) => {
    let entries = directories.get(name);
    if (!entries) {
      const path = name ? join(absoluteRoot, name) : absoluteRoot;
      entries = readdir(path, { withFileTypes: true }).then(
        (children) => new Map(children.map((entry) => [entry.name, entry])),
      );
      directories.set(name, entries);
    }
    return entries;
  };
  const lookup = async (
    name: string,
  ): Promise<{ path: string; exists: boolean; entry: Dirent | undefined }> => {
    const cached = resolved.get(name);
    if (cached) return cached;
    if (
      typeof name !== 'string' ||
      !name ||
      isAbsolute(name) ||
      /^[a-z]:/i.test(name) ||
      /\\|\0|(^|\/)\.{1,2}(\/|$)|(^\/|\/$|\/\/)/.test(name)
    )
      throw new Error('Invalid discovery path');
    const separator = name.lastIndexOf('/');
    const parentName = separator < 0 ? '' : name.slice(0, separator);
    const parent = parentName
      ? (resolved.get(parentName) ?? (await lookup(parentName)))
      : undefined;
    if (parent?.exists && !parent.entry?.isDirectory()) throw new Error('Invalid discovery parent');
    const siblings = !parent || parent.exists ? await list(parentName) : undefined;
    const entry = siblings?.get(name.slice(separator + 1));
    if (entry?.isSymbolicLink()) throw new Error('Discovery path contains a symlink');
    const parentPath = parent?.path ?? absoluteRoot;
    const item = {
      path: `${parentPath}${parentPath.endsWith(sep) ? '' : sep}${name.slice(separator + 1)}`,
      exists: entry !== undefined,
      entry,
    };
    resolved.set(name, item);
    return item;
  };
  return { lookup, list };
}

export async function producerDiscoveryFresh(
  root: string,
  discovery: ReturnType<typeof producerDiscovery>,
  roots: Record<string, string[]>,
  resolver = createDiscoveryResolver(root),
): Promise<boolean> {
  try {
    const expectedRoots = Object.entries(roots)
      .map(([kind, paths]) => ({
        kind,
        paths: paths.map((path) => relative(root, path).split(sep).join('/')).toSorted(),
      }))
      .toSorted((a, b) => a.kind.localeCompare(b.kind));
    if (JSON.stringify(discovery.roots) !== JSON.stringify(expectedRoots)) return false;
    const scanned = new Map<string, string[]>();
    const scan = async (name: string): Promise<string[]> => {
      const cached = scanned.get(name);
      if (cached) return cached;
      const found: string[] = [];
      const children = await resolver.list(name);
      for (const entry of children.values()) {
        if (entry.name.includes('\\')) throw new Error('Invalid discovery entry');
        const child = `${name}/${entry.name}`;
        if (entry.isSymbolicLink()) throw new Error('Discovery directory contains a symlink');
        if (entry.isDirectory()) {
          if (!ignoredDirectories.has(entry.name)) found.push(...(await scan(child)));
        } else if (entry.isFile()) found.push(child);
        else throw new Error('Unsupported discovery entry');
      }
      scanned.set(name, found);
      return found;
    };
    // Independent roots can be checked while another listing is in flight. Iterators
    // give each reader a distinct entry without opening every directory at once.
    const optionalPaths = discovery.optionalPaths.values();
    const directories = discovery.directories.values();
    const readers = Array.from({ length: 8 }, async () => {
      for (const entry of optionalPaths) {
        const { exists } = await resolver.lookup(entry.path);
        if (exists !== entry.exists) return false;
      }
      for (const { path: name, members } of directories) {
        if (!Array.isArray(members)) return false;
        const { exists, entry } = await resolver.lookup(name);
        let found: string[] = [];
        if (exists) {
          if (name.endsWith('/.metadata')) {
            const children = await resolver.list(name);
            found = [...children.values()].map((child) => {
              if (child.isSymbolicLink()) throw new Error('Discovery directory contains a symlink');
              if (child.name.includes('\\')) throw new Error('Invalid discovery entry');
              return `${name}/${child.name}`;
            });
          } else if (!entry?.isDirectory()) {
            found = [name];
          } else {
            found = await scan(name);
          }
        }
        const actual = found.toSorted();
        if (
          actual.length !== members.length ||
          actual.some((path, index) => path !== members[index])
        )
          return false;
      }
      return true;
    });
    const results = await Promise.allSettled(readers);
    return results.every((result) => result.status === 'fulfilled' && result.value);
  } catch {
    return false;
  }
}

function files(
  path: string,
  include: (path: string) => boolean = () => true,
  snapshot = createProducerSnapshot(),
): string[] {
  const scan = (directory: string): string[] => {
    const cached = snapshot.files.get(directory);
    if (cached !== undefined) return cached;
    const found = !existsSync(directory)
      ? []
      : !statSync(directory).isDirectory()
        ? [directory]
        : Array.from(
            new Bun.Glob('**/*').scanSync({
              cwd: directory,
              onlyFiles: true,
              dot: true,
              followSymlinks: false,
            }),
          )
            .filter(
              (name) =>
                !name
                  .split('/')
                  .slice(0, -1)
                  .some((part) => ignoredDirectories.has(part)),
            )
            .map((name) => join(directory, name));
    snapshot.files.set(directory, found);
    snapshot.directories.set(directory, found);
    snapshot.optionalPaths.set(directory, existsSync(directory));
    return found;
  };
  return scan(path).filter(include);
}

const source = (path: string) =>
  !/\.(?:test|slow|integration|bench)\.[cm]?[jt]s$/.test(path) && !path.endsWith('.example.svelte');
const existing = (paths: string[], snapshot: ProducerSnapshot) =>
  paths.filter((path) => {
    const exists = existsSync(path);
    snapshot.optionalPaths.set(path, exists);
    return exists;
  });

function componentDependencies(
  root: string,
  packageRoot: string,
  snapshot: ProducerSnapshot,
): string[] {
  const visited = new Set([packageRoot]);
  const dependencies: string[] = [];
  const visit = (directory: string) => {
    const manifest = join(directory, 'package.json');
    if (!existing([manifest], snapshot).length) return;
    const parsed = readSnapshotManifest(manifest, snapshot) as {
      dependencies?: Record<string, string>;
    };
    for (const [name, version] of Object.entries(parsed.dependencies ?? {})) {
      if (!name.startsWith('@lostgradient/') || !version.startsWith('workspace:')) continue;
      const dependency = join(root, 'components', name.slice('@lostgradient/'.length));
      if (visited.has(dependency) || !existing([join(dependency, 'package.json')], snapshot).length)
        continue;
      visited.add(dependency);
      dependencies.push(dependency);
      visit(dependency);
    }
  };
  visit(packageRoot);
  return dependencies;
}

export function producerReceiptPath(packageRoot: string): string {
  return join(packageRoot, '.cache', 'metadata-receipt.json');
}

export function tokenProducerInputs(
  root: string,
  tokens: string,
  snapshot = createProducerSnapshot(),
): string[] {
  snapshot.roots.set('tokens', [tokens]);
  const outputs = new Set(TOKENS_GENERATED_OUTPUTS.map((path) => join(tokens, path)));
  return [
    ...files(join(tokens, 'src/tokens'), (path) => source(path) && !outputs.has(path), snapshot),
    ...files(join(tokens, 'scripts/tokens'), source, snapshot),
    ...existing(
      [
        join(tokens, 'src/_internal/own-entry.ts'),
        join(tokens, 'package.json'),
        join(root, 'package.json'),
        join(root, 'bun.lock'),
        join(root, 'packages/component-tooling/scripts/lib/prettier-resolution.ts'),
        join(root, 'packages/component-tooling/scripts/lib/component-families.ts'),
        join(root, 'packages/component-tooling/scripts/lib/component-meta.ts'),
        join(root, 'packages/component-tooling/scripts/lib/decisions-ledger.ts'),
        join(root, 'packages/component-tooling/scripts/lib/rule-claims.ts'),
        join(root, 'packages/component-tooling/scripts/lib/settable-variables.ts'),
        join(root, 'packages/component-tooling/src/manifest.meta.ts'),
        join(root, 'packages/component-tooling/src/loupe-rules.index.json'),
        join(root, 'packages/component-tooling/scripts/lib/producer-inputs.ts'),
        join(root, 'packages/component-tooling/scripts/lib/producer-receipt.ts'),
      ],
      snapshot,
    ),
  ];
}

export function tokenProducerOutputs(tokens: string): string[] {
  return TOKENS_GENERATED_OUTPUTS.map((path) => join(tokens, path));
}

export function componentProducerInputs(
  root: string,
  packageRoot: string,
  core: boolean,
  tokens = join(root, 'components/tokens'),
  snapshot = createProducerSnapshot(),
): string[] {
  const familyRoots = core
    ? familyPackageRoots(packageRoot, undefined, (path) => readSnapshotManifest(path, snapshot))
    : [];
  const exampleRoots = core ? cinderExampleRoots(packageRoot) : [];
  if (core) {
    snapshot.roots.set('core', [packageRoot]);
    snapshot.roots.set('families', familyRoots);
    snapshot.roots.set('examples', exampleRoots);
    snapshot.roots.set('tokens', [tokens]);
  }
  const dependencies = core
    ? []
    : componentDependencies(root, packageRoot, snapshot).filter(
        (dependency) => dependency !== tokens && dependency !== join(root, 'components/foundation'),
      );
  return [
    ...files(join(packageRoot, 'src'), source, snapshot),
    ...dependencies.flatMap((dependency) => [
      ...files(join(dependency, 'src'), source, snapshot),
      join(dependency, 'package.json'),
    ]),
    ...files(join(root, 'packages/component-tooling/scripts'), source, snapshot),
    ...files(join(root, 'packages/component-tooling/src'), source, snapshot),
    ...files(join(root, 'components/foundation/src'), source, snapshot),
    ...familyRoots.flatMap((family) => [
      ...files(join(family, 'src'), source, snapshot),
      ...metadataOutputs(family, snapshot),
      ...existing([join(family, 'package.json'), join(family, 'rules.meta.json')], snapshot),
    ]),
    ...(core
      ? exampleRoots.flatMap((directory) =>
          files(directory, (path) => path.endsWith('.example.svelte'), snapshot),
        )
      : []),
    ...(core
      ? [
          ...files(join(packageRoot, 'documentation'), undefined, snapshot),
          ...files(join(packageRoot, 'scripts/design-system/assets'), undefined, snapshot),
          ...existing(
            [join(packageRoot, 'README.md'), join(root, 'components/ui.decisions.json')],
            snapshot,
          ),
        ]
      : []),
    ...tokenProducerOutputs(tokens),
    ...existing(
      [
        join(packageRoot, 'package.json'),
        join(packageRoot, 'rules.meta.json'),
        join(root, 'components/core/package.json'),
        join(root, 'components/foundation/rules.meta.json'),
        join(tokens, 'rules.meta.json'),
        join(root, 'packages/component-tooling/package.json'),
        join(root, 'packages/component-tooling/families.json'),
        join(root, 'package.json'),
        join(root, 'bun.lock'),
      ].filter((path, index, paths) => paths.indexOf(path) === index),
      snapshot,
    ),
  ];
}

export function metadataOutputs(
  packageRoot: string,
  snapshot = createProducerSnapshot(),
): string[] {
  // Traverse the output itself, including every component sidecar, but not the receipt.
  const metadata = join(packageRoot, '.metadata');
  snapshot.optionalPaths.set(metadata, existsSync(metadata));
  if (!existsSync(metadata)) {
    snapshot.directories.set(metadata, []);
    return [];
  }
  const entries = readdirSync(metadata, { withFileTypes: true });
  snapshot.directories.set(
    metadata,
    entries.map((entry) => join(metadata, entry.name)),
  );
  return entries.flatMap((entry) => files(join(metadata, entry.name), undefined, snapshot));
}

export function repositoryRoot(packageRoot: string): string {
  return resolve(dirname(packageRoot), '..');
}
