/**
 * Playground discovery follows core's manifest: a family package added to core's dependencies has
 * its components discovered, styled and linked to their source with no other edit.
 */

import { afterEach, describe, expect, it } from 'bun:test';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';

import { renderManifest } from '@lostgradient/component-tooling/scripts/generate-manifest.ts';

import {
  CINDER_COMPONENT_SOURCE,
  documentationComponentStylesheetUrl,
  exampleDirectory,
} from './component-sources.ts';
import { discoverComponentFilePaths } from './discover.ts';
import { allowedSourceRoots } from './traversal-guard.ts';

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
  purpose: 'A fixture component that exists only to be discovered.',
  tags: ['fixture'],
  useWhen: ['Testing discovery.'],
  avoidWhen: [{ reason: 'Building a real interface.' }],
  related: [],
});

function writeComponent(componentsRoot: string, id: string): void {
  write(join(componentsRoot, id, `${id}.svelte`), '<div></div>\n');
  write(join(componentsRoot, id, `${id}.types.ts`), 'export type Props = Record<string, never>;\n');
  write(join(componentsRoot, id, `${id}.meta.json`), META);
  write(join(componentsRoot, id, `${id}.css`), '.x { color: red; }\n');
  write(join(componentsRoot, id, 'examples', 'basic.example.svelte'), '<div></div>\n');
}

function writePackage(root: string, name: string, dependencies: Record<string, string> = {}): void {
  write(
    join(root, 'package.json'),
    JSON.stringify({ name, type: 'module', exports: { '.': './src/index.ts' }, dependencies }),
  );
  write(join(root, 'src', 'index.ts'), 'export {};\n');
}

/** A repository whose core owns `alpha` and whose dependency `family` owns `family-thing`. */
async function repositoryWithFamily(): Promise<string> {
  const repositoryRoot = realpathSync(mkdtempSync(join(tmpdir(), 'family-discovery-')));
  directories.push(repositoryRoot);
  const coreRoot = join(repositoryRoot, 'components', 'core');
  writePackage(coreRoot, '@lostgradient/cinder', { '@lostgradient/family': 'workspace:*' });
  writeComponent(join(coreRoot, 'src', 'components'), 'alpha');

  const familyRoot = join(repositoryRoot, 'components', 'family');
  writePackage(familyRoot, '@lostgradient/family');
  writeComponent(join(familyRoot, 'src', 'components'), 'family-thing');
  mkdirSync(join(coreRoot, 'node_modules', '@lostgradient'), { recursive: true });
  symlinkSync(familyRoot, join(coreRoot, 'node_modules', '@lostgradient', 'family'));

  write(
    join(coreRoot, '.metadata', 'components.json'),
    await renderManifest(coreRoot, { repositoryRoot, includeFamilies: true }),
  );
  return coreRoot;
}

describe('playground discovery from core manifest', () => {
  it('discovers a core component and a family component once each', async () => {
    const source = CINDER_COMPONENT_SOURCE.overPackage(await repositoryWithFamily());

    const filePathsByRoot = await Promise.all(
      source.componentRoots().map((root) => discoverComponentFilePaths(root)),
    );
    const filePaths = filePathsByRoot.flat();

    expect(filePaths.map((path) => basename(path, '.svelte')).toSorted()).toEqual([
      'alpha',
      'family-thing',
    ]);
  });

  it('links each component to the directory it lives in', async () => {
    const source = CINDER_COMPONENT_SOURCE.overPackage(await repositoryWithFamily());

    expect(source.sourceDirectory('alpha')).toBe('components/core/src/components/alpha');
    expect(source.sourceDirectory('family-thing')).toBe(
      'components/family/src/components/family-thing',
    );
  });

  it('serves the stylesheet route of a family component from the family package', async () => {
    const coreRoot = await repositoryWithFamily();
    const source = CINDER_COMPONENT_SOURCE.overPackage(coreRoot);

    expect(source.componentFile('family-thing/family-thing.css')).toBe(
      join(dirname(coreRoot), 'family', 'src', 'components', 'family-thing', 'family-thing.css'),
    );
    expect(source.componentFile('alpha/alpha.css')).toBe(
      join(coreRoot, 'src', 'components', 'alpha', 'alpha.css'),
    );
    expect(source.componentFile('../alpha/alpha.css')).toBeNull();
    // The shared `/components/<id>/<id>.css` route searches the roots `allowedSourceRoots` names.
    expect(allowedSourceRoots(coreRoot)).toContain(join(dirname(coreRoot), 'family', 'src'));
  });

  it('finds the examples and the stylesheet of a family component', async () => {
    const source = CINDER_COMPONENT_SOURCE.overPackage(await repositoryWithFamily());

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
