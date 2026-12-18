import { existsSync } from 'node:fs';
import { dirname } from 'node:path';

import {
  fixtureRenderMode,
  loadFixtureFile as loadStaticFixtureFile,
  resolveFixtureFilePath as resolveStaticFixtureFilePath,
  resolveFixtureHostPath as resolveStaticFixtureHostPath,
  type FixtureFileEntry,
  type InteractionStep,
  type MaskRule,
  type VisualFixture,
} from '@lostgradient/testing';

import { cinderComponentFile } from '../component-families.ts';

export type FixtureManifestEntry = {
  name: string;
  mode: 'direct' | 'host';
  fixtureContentHash: string;
  interact?: InteractionStep[];
  mask?: MaskRule[];
  category: VisualFixture['category'];
};

export type LoadedFixtureFile = FixtureFileEntry;

export function resolveFixtureFilePath(slug: string, componentsRoot?: string): string {
  // By default a component's fixtures sit in whichever Cinder package owns it.
  return resolveStaticFixtureFilePath(
    slug,
    componentsRoot ?? dirname(dirname(cinderComponentFile(`${slug}/${slug}.svelte`))),
  );
}

export async function loadFixtureFile(sourcePath: string): Promise<LoadedFixtureFile | null> {
  if (!existsSync(sourcePath)) return null;

  const result = await loadStaticFixtureFile(sourcePath);
  if (result.kind === 'skipped') return null;
  if (result.kind === 'violations') {
    throw new Error(result.violations.join('\n'));
  }
  return result.entry;
}

export function normalizeFixtureMetadata(entry: LoadedFixtureFile): FixtureManifestEntry[] {
  return entry.fixtures.map((fixture) => ({
    name: fixture.name,
    mode: fixtureRenderMode(fixture),
    fixtureContentHash: entry.contentHash,
    ...(fixture.interact !== undefined ? { interact: fixture.interact } : {}),
    ...(fixture.mask !== undefined ? { mask: fixture.mask } : {}),
    category: fixture.category,
  }));
}

export function findFixture(
  entry: LoadedFixtureFile,
  fixtureName: string,
): VisualFixture | undefined {
  return entry.fixtures.find((fixture) => fixture.name === fixtureName);
}

export function resolveFixtureHostPath(entry: LoadedFixtureFile, fixture: VisualFixture): string {
  return resolveStaticFixtureHostPath(entry, fixture);
}

export function componentSourcePath(slug: string): string {
  return cinderComponentFile(`${slug}/${slug}.svelte`);
}
