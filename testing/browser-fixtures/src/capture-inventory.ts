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
import { basename } from 'node:path';
import { environmentConfiguration } from '../environment-configuration.ts';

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

export function interactionScreenshotTests(slugs: readonly string[]): string[] {
  return Object.values(interactionCaptures)
    .filter(({ key }) => slugs.includes(key.slug))
    .map(({ spec, title }) => `${spec} > ${title}`);
}

export function screenshotSweepEntries(
  entries: readonly ComponentEntry[],
  scope: string | undefined,
): ComponentEntry[] {
  const slugs = parseComponentFilter(scope, new Set(entries.map(({ slug }) => slug)));
  // Terminal and Chat stress capture their own cases outside this sweep.
  return applyComponentFilter(entries, slugs).filter(
    ({ slug }) => slug !== 'terminal' && slug !== 'chat-stress',
  );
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
  for (const { key } of Object.values(interactionCaptures))
    if (selected.has(key.slug)) keys.push(key);
  const paths = keys.map((key) => `${key.slug}/${basename(screenshotPath(key))}`);
  if (new Set(paths).size !== paths.length)
    throw new Error('Expected screenshot paths contain duplicates.');
  return paths.toSorted();
}

if (import.meta.main) {
  const scope = environmentConfiguration().cinderTestComponents;
  const entries = loadManifest();
  const lines =
    process.argv[2] === '--test-list'
      ? [
          'components-sweep.playwright.ts',
          ...interactionScreenshotTests(
            screenshotSweepEntries(entries, scope).map(({ slug }) => slug),
          ),
        ]
      : expectedScreenshotImages(entries, scope);
  for (const line of lines) console.log(line);
}
