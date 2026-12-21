/**
 * Core's component enumeration: core holds no component, the components in its family
 * dependencies are each listed exactly once, with the directory they live in, and a family added
 * to core's dependencies appears with no other edit.
 */

import { throwingRejectionOf } from '@lostgradient/testing';
import { afterEach, describe, expect, it } from 'bun:test';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';

import { buildManifest } from '../generate-manifest.ts';
import { componentDirectoryOwners, componentStylesheets } from '../generate-root-registries.ts';
import {
  cinderFamilyDirectories,
  cinderSourceRoots,
  familyPackageRoots,
  resolvePackageComponents,
} from './component-families.ts';

const directories: string[] = [];

afterEach(() => {
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

function write(path: string, content: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
}

const META = JSON.stringify({
  category: 'layout',
  status: 'stable',
  purpose: 'A fixture component that exists only to be enumerated.',
  tags: ['fixture'],
  useWhen: ['Testing the enumeration.'],
  avoidWhen: [{ reason: 'Building a real interface.' }],
  related: [],
});

/** One component directory the generators accept: its markup, its types and its metadata. */
function writeComponent(componentsRoot: string, id: string, examples = false): void {
  write(join(componentsRoot, id, `${id}.svelte`), '<div></div>\n');
  write(join(componentsRoot, id, `${id}.types.ts`), 'export type Props = Record<string, never>;\n');
  write(join(componentsRoot, id, `${id}.meta.json`), META);
  if (examples) write(join(componentsRoot, id, `${id}.examples.json`), '{}\n');
  // A package declares its components; no generator finds one by reading a directory.
  const manifestPath = join(dirname(dirname(componentsRoot)), 'package.json');
  if (existsSync(manifestPath)) {
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as { components?: string[] };
    manifest.components = [...(manifest.components ?? []), id];
    writeFileSync(manifestPath, JSON.stringify(manifest));
  }
}

/** A package a workspace dependency resolves to: a barrel at `src/index.ts` and a manifest. */
function writePackage(root: string, name: string, dependencies: Record<string, string> = {}): void {
  write(
    join(root, 'package.json'),
    JSON.stringify({ name, type: 'module', exports: { '.': './src/index.ts' }, dependencies }),
  );
  write(join(root, 'src', 'index.ts'), 'export {};\n');
}

/** Link `dependency` into `consumer`'s `node_modules`, the way a workspace install does. */
function link(consumer: string, name: string, dependency: string): void {
  const target = join(consumer, 'node_modules', name);
  mkdirSync(dirname(target), { recursive: true });
  symlinkSync(dependency, target);
}

/** A repository with core, a foundation-like package that owns no component, and its families. */
function repository(families: string[]): { repositoryRoot: string; coreRoot: string } {
  const repositoryRoot = mkdtempSync(join(tmpdir(), 'component-families-'));
  directories.push(repositoryRoot);
  const coreRoot = join(repositoryRoot, 'components', 'core');
  const dependencies: Record<string, string> = { '@lostgradient/foundation': 'workspace:*' };
  for (const family of families) dependencies[`@lostgradient/${family}`] = 'workspace:*';
  dependencies['@lostgradient/markdown'] = '^1.0.0';
  writePackage(coreRoot, '@lostgradient/cinder', dependencies);

  const foundation = join(repositoryRoot, 'components', 'foundation');
  writePackage(foundation, '@lostgradient/foundation');
  write(join(foundation, 'src', 'components', '_internal', 'helper.ts'), 'export {};\n');
  write(join(foundation, 'src', 'components', 'icons', 'icon.svelte'), '<svg></svg>\n');
  link(coreRoot, '@lostgradient/foundation', foundation);

  for (const family of families) {
    const familyRoot = join(repositoryRoot, 'components', family);
    writePackage(familyRoot, `@lostgradient/${family}`);
    writeComponent(join(familyRoot, 'src', 'components'), `${family}-thing`, true);
    link(coreRoot, `@lostgradient/${family}`, familyRoot);
  }
  return { repositoryRoot, coreRoot };
}

describe('core component enumeration', () => {
  it('lists a component of each family dependency exactly once, with its directory', () => {
    const { repositoryRoot, coreRoot } = repository(['fixture']);

    const components = resolvePackageComponents(coreRoot, repositoryRoot, {
      includeFamilies: true,
    });

    expect(components.map(({ id, sourceDirectory }) => ({ id, sourceDirectory }))).toEqual([
      { id: 'fixture-thing', sourceDirectory: 'components/fixture/src/components/fixture-thing' },
    ]);
  });

  it('puts every family component and its manifest entry in core without a second edit', async () => {
    const { repositoryRoot, coreRoot } = repository(['fixture']);

    const manifest = await buildManifest(coreRoot, { repositoryRoot, includeFamilies: true });

    expect(manifest.components.map((component) => component.id)).toEqual(['fixture-thing']);
    const family = manifest.components.find((component) => component.id === 'fixture-thing');
    expect(family?.sourceDirectory).toBe('components/fixture/src/components/fixture-thing');
    expect(family?.hasExamples).toBe(true);
    expect(family?.import).toBe('@lostgradient/cinder');
  });

  it('names a family component by a file in core’s own metadata, never in the family workspace', async () => {
    const { repositoryRoot, coreRoot } = repository(['fixture']);
    const familyDirectory = join(
      repositoryRoot,
      'components',
      'fixture',
      'src',
      'components',
      'fixture-thing',
    );
    write(join(familyDirectory, 'fixture-thing.constraints.json'), '{}\n');

    const manifest = await buildManifest(coreRoot, { repositoryRoot, includeFamilies: true });

    const { artifacts } = manifest.components.find(
      (component) => component.id === 'fixture-thing',
    )!;
    expect(artifacts.constraints).toBe('.metadata/fixture-thing/constraints.json');
    for (const path of Object.values(artifacts)) expect(path.startsWith('.metadata/')).toBe(true);
  });

  it('picks up a second family added to the dependencies and nothing else', () => {
    const { repositoryRoot, coreRoot } = repository(['fixture', 'second']);

    const ids = resolvePackageComponents(coreRoot, repositoryRoot, { includeFamilies: true }).map(
      (component) => component.id,
    );

    expect(ids).toEqual(['fixture-thing', 'second-thing']);
  });

  it('names a package that owns no component directory as no family', () => {
    const { coreRoot } = repository(['fixture']);

    expect(familyPackageRoots(coreRoot).map((root) => root.split('/').at(-1))).toEqual(['fixture']);
  });

  it('filters family discovery to a candidate without changing membership', () => {
    const { repositoryRoot, coreRoot } = repository(['fixture', 'second']);
    const roots = familyPackageRoots(coreRoot);
    for (const candidate of [
      ...roots,
      join(realpathSync(repositoryRoot), 'components', 'foundation'),
      join(realpathSync(repositoryRoot), 'components', 'missing'),
    ]) {
      expect(familyPackageRoots(coreRoot, candidate)).toEqual(
        roots.filter((root) => root === candidate),
      );
    }
  });

  it('validates family guidance against sibling components', async () => {
    const { repositoryRoot } = repository(['fixture', 'second']);
    const family = join(repositoryRoot, 'components', 'fixture');
    const metadata = join(family, 'src/components/fixture-thing/fixture-thing.meta.json');
    const setAlternative = (alternative: string) => {
      writeFileSync(
        metadata,
        JSON.stringify({
          ...JSON.parse(META),
          avoidWhen: [{ reason: 'Alternative', alternative }],
        }),
      );
    };
    setAlternative('second-thing');
    const manifest = await buildManifest(family, { repositoryRoot });
    expect(manifest.components[0]?.avoidWhen[0]?.alternative).toBe('second-thing');
    setAlternative('missing-thing');
    expect(await throwingRejectionOf(buildManifest(family, { repositoryRoot }))).toThrow(
      'missing-thing',
    );
  });

  it('lists only the package own components unless families are asked for', () => {
    const { repositoryRoot, coreRoot } = repository(['fixture']);

    expect(resolvePackageComponents(coreRoot, repositoryRoot)).toEqual([]);
    expect(
      resolvePackageComponents(join(repositoryRoot, 'components', 'fixture'), repositoryRoot).map(
        (component) => component.id,
      ),
    ).toEqual(['fixture-thing']);
  });

  it('lists the Cinder source roots core first, then foundation, then each family', () => {
    const { repositoryRoot, coreRoot } = repository(['fixture', 'second']);

    const realRoot = realpathSync(repositoryRoot);
    expect(cinderSourceRoots(coreRoot).map((root) => relative(realRoot, root))).toEqual([
      'components/core',
      'components/foundation',
      'components/fixture',
      'components/second',
    ]);
    expect(cinderFamilyDirectories(coreRoot)).toEqual(['components/fixture', 'components/second']);
  });

  it('has core import a family stylesheet by package and its own by path', () => {
    const { repositoryRoot, coreRoot } = repository(['fixture']);
    write(join(coreRoot, 'src', 'components', 'alpha', 'alpha.css'), '.alpha {}\n');
    const familyComponents = join(repositoryRoot, 'components', 'fixture', 'src', 'components');
    write(join(familyComponents, 'fixture-thing', 'fixture-thing.css'), '.thing {}\n');

    expect(Object.fromEntries(componentStylesheets(coreRoot))).toEqual({
      '../components/alpha/alpha.css': '../components/alpha/alpha.css',
      '../components/fixture-thing/fixture-thing.css':
        '@lostgradient/fixture/components/fixture-thing/fixture-thing.css',
    });
  });

  it('refuses a component directory that core and a family both hold', () => {
    const { repositoryRoot, coreRoot } = repository(['fixture']);
    write(join(coreRoot, 'src', 'components', 'alpha', 'alpha.css'), '.alpha {}\n');
    write(
      join(repositoryRoot, 'components', 'fixture', 'src', 'components', 'alpha', 'alpha.css'),
      '.alpha {}\n',
    );

    expect(() => componentDirectoryOwners(coreRoot)).toThrow(
      'src/components/alpha is in core and @lostgradient/fixture.',
    );
  });

  it('lets core and a family each keep a private _internal directory', () => {
    const { repositoryRoot, coreRoot } = repository(['fixture']);
    write(join(coreRoot, 'src', 'components', '_internal', 'core-helper.ts'), 'export {};\n');
    write(
      join(repositoryRoot, 'components', 'fixture', 'src', 'components', '_internal', 'helper.ts'),
      'export {};\n',
    );

    expect(componentDirectoryOwners(coreRoot).has('_internal')).toBe(false);
  });

  it('refuses a component id that two families both own', () => {
    const { repositoryRoot, coreRoot } = repository(['fixture', 'second']);
    writeComponent(
      join(repositoryRoot, 'components', 'second', 'src', 'components'),
      'fixture-thing',
    );

    expect(() =>
      resolvePackageComponents(coreRoot, repositoryRoot, { includeFamilies: true }),
    ).toThrow(
      'Component "fixture-thing" is listed twice: components/fixture/src/components/fixture-thing and components/second/src/components/fixture-thing',
    );
  });
});
