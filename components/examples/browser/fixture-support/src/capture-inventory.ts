import {
  applyComponentFilter,
  fixtureSweepCapturePlan,
  loadManifest,
  parseComponentFilter,
  screenshotPath,
  THEMES,
  VIEWPORTS,
  type ArtifactKey,
  type ComponentEntry,
} from '@lostgradient/testing';
import { readFileSync } from 'node:fs';
import { basename, dirname, posix, resolve } from 'node:path';
import { environmentConfiguration } from '../environment-configuration.ts';
import { sweepRendersComponent } from './screenshot-sweep-scope.ts';

// These cases produce screenshots outside the sweep. Playwright tests and the renderer's
// inventory both use the same keys, so a shard cannot silently omit one of these images.
const desktop = (slug: string, fixture: string): ArtifactKey => ({
  slug,
  fixture,
  theme: 'light',
  viewport: 'desktop',
});

export const interactionCaptures = {
  nestedMegaMenu: {
    spec: 'interaction-captures.playwright.ts',
    title: 'nested submenu keyboard navigation enters, traverses, and exits',
    key: desktop('mega-menu', 'nested-open'),
  },
  megaMenuAccessibility: {
    spec: 'interaction-captures.playwright.ts',
    title: 'Accessibility shortcut alternatives wrap without overflowing',
    key: desktop('mega-menu', 'accessibility'),
  },
  popoverPosition: {
    spec: 'interaction-captures.playwright.ts',
    title: 'popover anchors inside transformed and scrolled preview shells',
    key: desktop('popover', 'transformed-ancestor-shell'),
  },
  tooltipPosition: {
    spec: 'interaction-captures.playwright.ts',
    title: 'tooltip anchors inside transformed and scrolled preview shells',
    key: desktop('tooltip', 'transformed-ancestor-shell'),
  },
} as const;

/**
 * States the design review reads at 320 and 1280 pixels in both themes: the sweep has no 320 pixel
 * viewport and takes no keyboard focus. `focus` names the slider to Tab to before the screenshot.
 */
const stateFixtures = [
  { slug: 'slider-control-options', state: 'focused', focus: 'Mix' },
  { slug: 'color-swatch-picker-two-tone', state: 'selected', focus: undefined },
];

export const stateCaptures = stateFixtures.flatMap(({ slug, state, focus }) =>
  THEMES.flatMap((theme) =>
    ([320, 1280] as const).map((width) => ({
      spec: 'interaction-captures.playwright.ts',
      title: `${slug} ${state} state at ${width} pixels in ${theme}`,
      width,
      focus,
      key: {
        slug,
        theme,
        viewport: width === 320 ? ('mobile' as const) : ('desktop' as const),
        fixture: `${state}-${width}`,
      } satisfies ArtifactKey,
    })),
  ),
);

/** Every screenshot a named test records outside the sweep. */
const namedCaptures = [...Object.values(interactionCaptures), ...stateCaptures];

export function interactionScreenshotTests(slugs: readonly string[]): string[] {
  return namedCaptures
    .filter(({ key }) => slugs.includes(key.slug))
    .map(({ spec, title }) => `${spec} > ${title}`);
}

/** Test-list entries use full package paths so Playwright can select distributed sweeps. */
export function screenshotTestList(
  slugs: readonly string[],
  suites: readonly { path: string; slugs: readonly string[] }[],
  specOwners: Readonly<Record<string, string>>,
): string[] {
  const selected = new Set(slugs);
  const found = new Set<string>();
  const result: string[] = [];
  for (const suite of suites) {
    const matches = suite.slugs.filter((slug) => selected.has(slug));
    if (matches.length === 0) continue;
    for (const slug of matches) {
      if (found.has(slug))
        throw new Error(`Screenshot fixture '${slug}' has multiple sweep owners.`);
      found.add(slug);
    }
    result.push(suite.path);
  }
  for (const slug of selected) {
    if (!found.has(slug)) throw new Error(`Screenshot fixture '${slug}' has no sweep owner.`);
  }
  for (const { spec, title, key } of namedCaptures) {
    if (!selected.has(key.slug)) continue;
    if (!Object.hasOwn(specOwners, spec))
      throw new Error(`No owner for screenshot spec '${spec}'.`);
    const path = posix.normalize(`components/${specOwners[spec]}/browser/tests/${spec}`);
    result.push(`${path} > ${title}`);
  }
  return result.toSorted();
}

export function screenshotSweepEntries(
  entries: readonly ComponentEntry[],
  scope: string | undefined,
): ComponentEntry[] {
  const slugs = parseComponentFilter(scope, new Set(entries.map(({ slug }) => slug)));
  return applyComponentFilter(entries, slugs).filter(({ slug }) => sweepRendersComponent(slug));
}

/** Compute the inventory before Playwright starts, using only archived fixture declarations. */
export function expectedScreenshotImages(
  entries: readonly ComponentEntry[],
  scope: string | undefined,
): string[] {
  const sweep = screenshotSweepEntries(entries, scope);
  const keys: ArtifactKey[] = [];
  for (const { slug, fixtures } of sweep) {
    if (fixtures === undefined || fixtures.length === 0)
      throw new Error(`Fixture manifest entry '${slug}' has no extracted fixtures.`);
    for (const theme of THEMES) {
      for (const viewport of VIEWPORTS) {
        for (const fixture of fixtures) {
          const key = { slug, theme, viewport: viewport.name, fixture: fixture.name };
          const { restingKey, interactionSteps } = fixtureSweepCapturePlan(key, fixture);
          keys.push(restingKey);
          if (interactionSteps.length > 0) keys.push(key);
        }
      }
    }
  }
  const selected = new Set(sweep.map(({ slug }) => slug));
  for (const { key } of namedCaptures) if (selected.has(key.slug)) keys.push(key);
  const paths = keys.map((key) => `${key.slug}/${basename(screenshotPath(key))}`);
  if (new Set(paths).size !== paths.length)
    throw new Error('Expected screenshot paths contain duplicates.');
  return paths.toSorted();
}

if (import.meta.main) {
  const scope = environmentConfiguration().cinderTestComponents;
  const entries = loadManifest();
  let lines: string[];
  if (process.argv[2] === '--test-list') {
    const root = resolve(import.meta.dirname, '../../../../..');
    const specOwners = Object.fromEntries(
      [...new Bun.Glob('components/*/browser/tests/*.playwright.ts').scanSync({ cwd: root })].map(
        (path) => [basename(path), path.split('/')[1]!],
      ),
    );
    const paths = new Bun.Glob(
      '{components,packages}/*/browser/tests/components-sweep.playwright.ts',
    );
    const suites = [...paths.scanSync({ cwd: root })].map((path) => ({
      path,
      slugs: JSON.parse(
        readFileSync(resolve(root, dirname(path), '..', '.playwright', 'owned-slugs.json'), 'utf8'),
      ) as string[],
    }));
    lines = screenshotTestList(
      screenshotSweepEntries(entries, scope).map(({ slug }) => slug),
      suites,
      specOwners,
    );
  } else {
    lines = expectedScreenshotImages(entries, scope);
  }
  for (const line of lines) process.stdout.write(`${line}\n`);
}
