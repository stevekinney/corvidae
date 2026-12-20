import { existsSync } from 'node:fs';
import { relative, resolve } from 'node:path';

import { repositoryPackageSuite } from '@lostgradient/testing/browser/package-suite';
import {
  manifestOutputPaths,
  prepareManifest,
  type ManifestLayout,
} from '@lostgradient/testing/browser/prepare-manifest';
import { ensureCinderGenerated } from '../../../../core/scripts/ensure-cinder-generated.ts';

const browserRoot = resolve(import.meta.dirname, '..', '..');

/** Generated component metadata must exist before the suite discovers fixture roots. */
export async function sharedFixtureLayout(
  root = browserRoot,
  ensure = () => ensureCinderGenerated({ stdout: 2 }),
): Promise<ManifestLayout> {
  await ensure();
  const suite = await repositoryPackageSuite(root);
  return suite.layout;
}

export const defaultManifestLayout = await sharedFixtureLayout();
const hostEntryPath = resolve(browserRoot, 'host.ts');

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
