import { existsSync } from 'node:fs';
import { relative, resolve } from 'node:path';

import {
  examplesPackageRoot,
  familyPackageRoots,
} from '@lostgradient/component-tooling/scripts/lib/component-families.ts';
import {
  manifestOutputPaths,
  prepareManifest,
  type ManifestLayout,
} from '@lostgradient/testing/browser/prepare-manifest';

import { appFixtureDeclarations } from '../src/app-fixture-declarations.ts';

const browserFixturesRoot = resolve(import.meta.dirname, '..');
const repositoryRoot = resolve(browserFixturesRoot, '..', '..');
const componentsDirectory = resolve(repositoryRoot, 'components');

/**
 * The directories holding Cinder's component folders: core's own, each family dependency's, which
 * core's manifest lists components from, and the examples workspace's, which holds the fixtures
 * that mount components of more than one family. A family added to core's dependencies has its
 * fixtures scanned with no edit here.
 */
export function cinderComponentRoots(coreRoot: string): string[] {
  const examples = examplesPackageRoot(coreRoot);
  return [
    resolve(coreRoot, 'src', 'components'),
    ...familyPackageRoots(coreRoot).map((root) => resolve(root, 'src', 'components')),
    ...(examples === undefined ? [] : [resolve(examples, 'src', 'components')]),
  ];
}

/**
 * What the root suite's `prepareManifest` reads besides the fixture files: this layout, the
 * application declarations and the modules they import (the chat, editor and terminal packages'
 * declarations, and the terminal scenarios, which import the programs beside them), the harness
 * that writes the manifest and its checks, the fixture extraction behind `extractFixtures` and the
 * schema it validates against, and the lockfile that pins the TypeScript parser (the whole file,
 * not one version: a lockfile change costs one needless regeneration, never a stale manifest).
 * `prepare-manifest.integration.test.ts` follows the relative imports of every one of these and
 * fails when a module they reach is missing from this list.
 */
export const manifestCodeInputs: string[] = [
  'testing/browser-fixtures/scripts/prepare-manifest.ts',
  'testing/browser-fixtures/src/app-fixture-declarations.ts',
  'components/{chat,editor,terminal}/browser/fixture-declarations.ts',
  'components/core/package.json',
  'packages/component-tooling/scripts/lib/component-families.ts',
  'packages/component-tooling/scripts/lib/component-meta.ts',
  'packages/component-tooling/scripts/lib/decisions-ledger.ts',
  'packages/component-tooling/scripts/lib/rule-claims.ts',
  'packages/component-tooling/scripts/lib/settable-variables.ts',
  'packages/component-tooling/src/loupe-rules.index.json',
  'packages/component-tooling/scripts/discover-component-directories.ts',
  'packages/component-tooling/src/manifest.meta.ts',
  'components/terminal/browser/fixtures/terminal/*.ts',
  'testing/testing/src/browser/prepare-manifest.ts',
  'testing/testing/src/browser/manifest.ts',
  'testing/testing/src/fixture-extraction/*.ts',
  'testing/testing/src/visual-fixtures.ts',
  'bun.lock',
];

/** The layout of the root suite. */
export const defaultManifestLayout: ManifestLayout = {
  repositoryRoot,
  fixtureRoots: [
    ...cinderComponentRoots(resolve(componentsDirectory, 'core')),
    resolve(componentsDirectory, 'chat', 'src', 'lib', 'components'),
  ],
  sourceRoot: resolve(browserFixturesRoot, 'src'),
  appFixtureRoots: [
    resolve(browserFixturesRoot, 'src', 'fixtures'),
    ...['chat', 'editor', 'terminal'].map((name) =>
      resolve(componentsDirectory, name, 'browser', 'fixtures'),
    ),
  ],
  appFixtureDeclarations,
  codeInputs: manifestCodeInputs,
  outputDirectory: resolve(browserFixturesRoot, '.playwright'),
};

/** The host entry, whose `components` map mounts every direct fixture by slug. */
const hostEntryPath = resolve(browserFixturesRoot, 'src', 'main.ts');

/**
 * The slugs the host entry's `components` map registers, read from its source because the module
 * starts the host the moment it is imported. It fails when it finds none, so a reshaped map cannot
 * make the check below pass by matching nothing.
 */
export function registeredComponentSlugs(hostEntrySource: string): Set<string> {
  const literal = /const components\b[^=]*=\s*\{([\s\S]*?)\n\};/.exec(hostEntrySource)?.[1];
  const slugs = new Set(
    [...(literal ?? '').matchAll(/^\s*(?:'([^']+)'|([\w$]+))\s*:/gm)].map(
      (match) => match[1] ?? match[2] ?? '',
    ),
  );
  if (slugs.size === 0) throw new Error('No `components` map was found in the host entry.');
  return slugs;
}

/**
 * Fails when a direct fixture's slug has no entry in the host entry's `components` map. A direct
 * fixture (a registry entry with props and no `host`) mounts from that map, so a missing slug made
 * every capture throw "Component '<slug>' was not found" while the capture shards still reported
 * success (the 2026-12-01 `checkbox` `label-hidden` miss). It reads the manifest `prepareManifest`
 * just wrote or found current.
 */
export async function assertDirectFixturesRegistered(
  layout: ManifestLayout,
  hostEntry: string = hostEntryPath,
): Promise<void> {
  const { entries } = (await Bun.file(manifestOutputPaths(layout).manifest).json()) as {
    entries: { slug: string; fixtures?: { mode: string }[] }[];
  };
  const registered = registeredComponentSlugs(await Bun.file(hostEntry).text());
  const failures = entries
    .filter((entry) => !registered.has(entry.slug))
    .filter((entry) => entry.fixtures?.some((fixture) => fixture.mode === 'direct'))
    .map((entry) => {
      const registry = layout.fixtureRoots
        .map((root) => resolve(root, entry.slug, `${entry.slug}-fixtures.ts`))
        .find((path) => existsSync(path));
      const named =
        registry === undefined
          ? `${entry.slug}-fixtures.ts`
          : relative(layout.repositoryRoot, registry);
      return `Direct fixture '${entry.slug}' in ${named} has no entry in the \`components\` map of ${relative(layout.repositoryRoot, hostEntry)}, so every capture would throw "Component '${entry.slug}' was not found". Register the slug there or give the fixture a \`host\`.`;
    });
  if (failures.length > 0) throw new Error(failures.join('\n'));
}

if (import.meta.main) {
  await prepareManifest(defaultManifestLayout);
  await assertDirectFixturesRegistered(defaultManifestLayout);
}
