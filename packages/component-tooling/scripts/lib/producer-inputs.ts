import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { TOKENS_GENERATED_OUTPUTS } from '../../../../components/tokens/scripts/tokens/generated-outputs.ts';
import { cinderExampleRoots, familyPackageRoots } from './component-families.ts';

const ignoredDirectories = new Set([
  'node_modules',
  '.metadata',
  '.types',
  '.turbo',
  '.cache',
  'coverage',
]);

function files(path: string, include: (path: string) => boolean = () => true): string[] {
  if (!existsSync(path)) return [];
  if (!statSync(path).isDirectory()) return include(path) ? [path] : [];
  return readdirSync(path, { withFileTypes: true }).flatMap((entry) => {
    if (entry.isDirectory())
      return ignoredDirectories.has(entry.name) ? [] : files(join(path, entry.name), include);
    return entry.isFile() && include(join(path, entry.name)) ? [join(path, entry.name)] : [];
  });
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

export function tokenProducerInputs(root: string, tokens: string): string[] {
  const outputs = new Set(TOKENS_GENERATED_OUTPUTS.map((path) => join(tokens, path)));
  return [
    ...files(join(tokens, 'src/tokens'), (path) => source(path) && !outputs.has(path)),
    ...files(join(tokens, 'scripts/tokens'), source),
    ...existing([
      join(tokens, 'package.json'),
      join(root, 'package.json'),
      join(root, 'bun.lock'),
      join(root, 'packages/component-tooling/scripts/lib/prettier-resolution.ts'),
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
): string[] {
  const familyRoots = core ? familyPackageRoots(packageRoot) : [];
  const dependencies = core
    ? []
    : componentDependencies(root, packageRoot).filter(
        (dependency) => dependency !== tokens && dependency !== join(root, 'components/foundation'),
      );
  return [
    ...files(join(packageRoot, 'src'), source),
    ...dependencies.flatMap((dependency) => [
      ...files(join(dependency, 'src'), source),
      join(dependency, 'package.json'),
    ]),
    ...files(join(root, 'packages/component-tooling/scripts'), source),
    ...files(join(root, 'packages/component-tooling/src'), source),
    ...files(join(root, 'components/foundation/src'), source),
    ...familyRoots.flatMap((family) => [
      ...files(join(family, 'src'), source),
      ...metadataOutputs(family),
      ...existing([join(family, 'package.json'), join(family, 'rules.meta.json')]),
    ]),
    ...(core
      ? cinderExampleRoots(packageRoot).flatMap((directory) =>
          files(directory, (path) => path.endsWith('.example.svelte')),
        )
      : []),
    ...(core
      ? [
          ...files(join(packageRoot, 'documentation')),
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

export function metadataOutputs(packageRoot: string): string[] {
  // Traverse the output itself, including every component sidecar, but not the receipt.
  const metadata = join(packageRoot, '.metadata');
  if (!existsSync(metadata)) return [];
  return readdirSync(metadata, { withFileTypes: true }).flatMap((entry) =>
    files(join(metadata, entry.name)),
  );
}

export function repositoryRoot(packageRoot: string): string {
  return resolve(dirname(packageRoot), '..');
}
