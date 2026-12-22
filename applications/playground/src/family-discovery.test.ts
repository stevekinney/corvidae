/**
 * Playground discovery follows core's manifest: a family package added to core's dependencies has
 * its components discovered, styled and linked to their source with no other edit.
 *
 * The repository is the synthetic one of `synthetic-component-sources.test-support.ts`: a core that
 * owns `alpha` and `beta`, and a dependency `family` that owns `family-thing`.
 */

import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, relative, sep } from 'node:path';

import { documentationComponentStylesheetUrl, exampleDirectory } from './component-sources.ts';
import { discoverComponentDefinitions, refreshedComponentDefinitions } from './discover.ts';
import {
  useSyntheticSources,
  type SyntheticSources,
} from './synthetic-component-sources.test-support.ts';
import { allowedSourceRoots } from './traversal-guard.ts';

let synthetic: SyntheticSources;
let restoreSources: () => void;

beforeAll(async () => {
  const used = await useSyntheticSources();
  synthetic = used.synthetic;
  restoreSources = used.restore;
});

afterAll(() => restoreSources());

describe('playground discovery from core manifest', () => {
  it('reflects a family added to and removed from core dependencies without regenerating metadata', async () => {
    const manifestPath = join(synthetic.coreRoot, 'package.json');
    const original = readFileSync(manifestPath, 'utf8');
    const current = await discoverComponentDefinitions();
    const change = { paths: new Set([manifestPath]), unknown: false };
    const familyRoot = join(dirname(synthetic.coreRoot), 'new-family');
    const componentRoot = join(familyRoot, 'src/components');
    try {
      mkdirSync(join(componentRoot, 'new-thing'), { recursive: true });
      writeFileSync(
        join(familyRoot, 'package.json'),
        JSON.stringify({ name: '@lostgradient/new-family' }),
      );
      writeFileSync(join(componentRoot, 'new-thing/new-thing.svelte'), '<p>New</p>');
      const manifest = JSON.parse(original);
      manifest.dependencies['@lostgradient/new-family'] = 'workspace:*';
      writeFileSync(manifestPath, JSON.stringify(manifest));
      expect(synthetic.cinder.componentRoots()).toContain(componentRoot);
      const definitions = await refreshedComponentDefinitions(current, change, new Map());
      expect(definitions.map((component) => component.filePath)).toContain(
        join(componentRoot, 'new-thing/new-thing.svelte'),
      );
      expect(synthetic.cinder.componentDirectory('new-thing')).toBe(
        join(componentRoot, 'new-thing'),
      );
      writeFileSync(manifestPath, original);
      expect(synthetic.cinder.componentRoots()).not.toContain(componentRoot);
      expect(await refreshedComponentDefinitions(definitions, change, new Map())).toEqual(current);
    } finally {
      writeFileSync(manifestPath, original);
      rmSync(familyRoot, { recursive: true, force: true });
    }
  });
  it('discovers a core component and a family component once each', async () => {
    const definitions = await discoverComponentDefinitions();
    const filePaths = definitions
      .filter((component) => component.source.id === synthetic.cinder.id)
      .map((component) => component.filePath);

    expect(filePaths.map((path) => basename(path, '.svelte')).toSorted()).toEqual([
      'alpha',
      'beta',
      'family-thing',
    ]);
  });

  it('links each component to the directory it lives in', () => {
    const source = synthetic.cinder;

    const repositoryRelative = (...segments: string[]) =>
      relative(synthetic.repositoryRoot, join(...segments))
        .split(sep)
        .join('/');
    expect(source.sourceDirectory('alpha')).toBe(
      repositoryRelative(synthetic.coreRoot, 'src', 'components', 'alpha'),
    );
    expect(source.sourceDirectory('family-thing')).toBe(
      repositoryRelative(synthetic.familyRoot, 'src', 'components', 'family-thing'),
    );
    expect(source.sourceDirectory('family-thing')).toStartWith('components/');
  });

  it('serves the stylesheet route of a family component from the family package', () => {
    const source = synthetic.cinder;

    expect(source.componentFile('family-thing/family-thing.css')).toBe(
      join(
        dirname(synthetic.coreRoot),
        'family',
        'src',
        'components',
        'family-thing',
        'family-thing.css',
      ),
    );
    expect(source.componentFile('alpha/alpha.css')).toBe(
      join(synthetic.coreRoot, 'src', 'components', 'alpha', 'alpha.css'),
    );
    expect(source.componentFile('../alpha/alpha.css')).toBeNull();
    // The shared `/components/<id>/<id>.css` route searches the roots `allowedSourceRoots` names.
    expect(allowedSourceRoots(synthetic.coreRoot)).toContain(
      join(dirname(synthetic.coreRoot), 'family', 'src'),
    );
  });

  it('finds the examples and the stylesheet of a family component', () => {
    const source = synthetic.cinder;

    expect(exampleDirectory(source, 'family-thing')).toBe(
      join(source.componentDirectory('family-thing'), 'examples'),
    );
    expect(source.componentDirectory('family-thing')).toContain(
      join('components', 'family', 'src', 'components', 'family-thing'),
    );
    expect(documentationComponentStylesheetUrl(source, 'family-thing')).toBe(
      '/components/family-thing/family-thing.css',
    );
  });
});
