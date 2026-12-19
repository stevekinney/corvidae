/**
 * A fixture comparison renders only what the component screenshot sweep renders, so a change to an
 * application fixture's host must ask the comparison for exactly the fixture the sweep renders for
 * it: that fixture, or none for a component that captures its own cases. Asking for one the sweep
 * cannot render failed the comparison's merge on both sides ("No expected fixture screenshots for
 * component chat-stress"), and missing a package's own fixture left its images out. Read from the
 * declarations and hosts in the tree.
 */
import { expect, test } from 'bun:test';
import { basename } from 'node:path';

import { defaultManifestLayout } from '../../components/examples/browser/fixture-support/scripts/prepare-manifest.ts';
import { screenshotSweepEntries } from '../../components/examples/browser/fixture-support/src/capture-inventory.ts';
import { comparedFixtureSlugs } from './verification-plan.ts';

const root = new URL('../../', import.meta.url).pathname;
const declared = Object.keys(defaultManifestLayout.appFixtureDeclarations);
const known = new Set(declared);
const hosts = new Map(
  ['components/*/browser/fixtures/*.svelte', 'packages/*/browser/fixtures/*.svelte']
    .flatMap((pattern) => [...new Bun.Glob(pattern).scanSync({ cwd: root })])
    .map((path) => [basename(path, '.svelte'), path] as const)
    .filter(([slug]) => known.has(slug)),
);
const entries: Parameters<typeof screenshotSweepEntries>[0][number][] = declared.map((slug) => ({
  name: slug,
  slug,
  route: `/${slug}`,
}));

test('every declared application fixture has a host in the tree', () => {
  expect(declared.filter((slug) => !hosts.has(slug))).toEqual([]);
});

test.each([...hosts.values()].toSorted())(
  'a change to %s asks the comparison for the fixture the sweep renders for it, or none',
  (path) => {
    const slug = basename(path, '.svelte');
    const rendered = screenshotSweepEntries(entries, slug).map((entry) => entry.slug);
    for (const wildcard of [false, true])
      expect(comparedFixtureSlugs([path], known, wildcard)).toEqual(rendered);
  },
);
