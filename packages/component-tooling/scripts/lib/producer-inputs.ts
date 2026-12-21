import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { TOKENS_GENERATED_OUTPUTS } from '../../../../components/tokens/scripts/tokens/generated-outputs.ts';
import { cinderExampleRoots, familyPackageRoots } from './component-families.ts';
import { createProducerSnapshot } from './producer-receipt.ts';

const ignoredDirectories = new Set([
  'node_modules',
  '.metadata',
  '.types',
  '.turbo',
  '.cache',
  'coverage',
]);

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
              (name) => !name.split('/').slice(0, -1).some((part) => ignoredDirectories.has(part)),
            )
            .map((name) => join(directory, name));
    snapshot.files.set(directory, found);
    return found;
  };
  return scan(path).filter(include);
}

const source = (path: string) =>
  !/\.(?:test|slow|integration|bench)\.[cm]?[jt]s$/.test(path) && !path.endsWith('.example.svelte');
const existing = (paths: string[]) => paths.filter(existsSync);

function componentDependencies(root: string, packageRoot: string): string[] {
  const visited = new Set([packageRoot]);
  const dependencies: string[] = [];
  const visit = (directory: string) => {
    const manifest = join(directory, 'package.json');
    if (!existsSync(manifest)) return;
    const parsed = JSON.parse(readFileSync(manifest, 'utf8')) as {
      dependencies?: Record<string, string>;
    };
    for (const [name, version] of Object.entries(parsed.dependencies ?? {})) {
      if (!name.startsWith('@lostgradient/') || !version.startsWith('workspace:')) continue;
      const dependency = join(root, 'components', name.slice('@lostgradient/'.length));
      if (visited.has(dependency) || !existsSync(join(dependency, 'package.json'))) continue;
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
  const outputs = new Set(TOKENS_GENERATED_OUTPUTS.map((path) => join(tokens, path)));
  return [
    ...files(join(tokens, 'src/tokens'), (path) => source(path) && !outputs.has(path), snapshot),
    ...files(join(tokens, 'scripts/tokens'), source, snapshot),
    ...existing([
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
    ]),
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
  const familyRoots = core ? familyPackageRoots(packageRoot) : [];
  const dependencies = core
    ? []
    : componentDependencies(root, packageRoot).filter(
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
      ...existing([join(family, 'package.json'), join(family, 'rules.meta.json')]),
    ]),
    ...(core
      ? cinderExampleRoots(packageRoot).flatMap((directory) =>
          files(directory, (path) => path.endsWith('.example.svelte'), snapshot),
        )
      : []),
    ...(core
      ? [
          ...files(join(packageRoot, 'documentation'), undefined, snapshot),
          ...existing([join(packageRoot, 'README.md'), join(root, 'components/ui.decisions.json')]),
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
    ),
  ];
}

export function metadataOutputs(
  packageRoot: string,
  snapshot = createProducerSnapshot(),
): string[] {
  // Traverse the output itself, including every component sidecar, but not the receipt.
  const metadata = join(packageRoot, '.metadata');
  if (!existsSync(metadata)) return [];
  return readdirSync(metadata, { withFileTypes: true }).flatMap((entry) =>
    files(join(metadata, entry.name), undefined, snapshot),
  );
}

export function repositoryRoot(packageRoot: string): string {
  return resolve(dirname(packageRoot), '..');
}
