import type { ComponentEntry, Theme, Viewport } from '@lostgradient/testing';
import { loadManifest, VIEWPORTS } from '@lostgradient/testing';
import type { Page } from '@playwright/test';

import { expect, test } from '@lostgradient/testing/playwright/component-page-fixture';
import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';

/**
 * Computed-style coverage for the SectionHeading badge: it never makes the heading taller at any
 * level, and the actions stay centred on the title line.
 */
const allEntries = loadManifest();

type ComponentPage = {
  open(args: {
    entry: ComponentEntry;
    theme: Theme;
    viewport: Viewport;
    fixtureName?: string;
    fixtureContentHash?: string;
  }): Promise<Page>;
};

async function openFixture(componentPage: ComponentPage): Promise<Page> {
  const entry = allEntries.find((candidate) => candidate.slug === 'section-heading-badge');
  expect(entry, 'section-heading-badge must be present in the fixture manifest').toBeDefined();
  const fixture = entry?.fixtures?.find((candidate) => candidate.name === 'assertion');
  expect(fixture, 'section-heading-badge must expose its assertion fixture').toBeDefined();
  const page = await componentPage.open({
    entry: entry!,
    theme: 'light',
    viewport: VIEWPORTS.find((viewport) => viewport.name === 'desktop')!,
    fixtureName: fixture!.name,
    fixtureContentHash: fixture!.fixtureContentHash,
  });
  await resizeAndSettle(page, { width: 1200, height: 900 });
  return page;
}

test.describe('SectionHeading badge (computed style)', () => {
  for (const level of [1, 2, 3, 4]) {
    test(`a badge does not change the heading's height at level ${level}`, async ({
      componentPage,
    }) => {
      const page = await openFixture(componentPage);
      const box = async (id: string, part: string) =>
        (await page.locator(`#${id} .cinder-section-heading__${part}`).boundingBox())!;

      const plainTitle = await box(`section-heading-plain-${level}`, 'title');
      const badgeTitle = await box(`section-heading-badge-${level}`, 'title');
      expect(badgeTitle.height).toBeCloseTo(plainTitle.height, 0);

      const plainRow = await box(`section-heading-plain-${level}`, 'row');
      const badgeRow = await box(`section-heading-badge-${level}`, 'row');
      expect(badgeRow.height).toBeCloseTo(plainRow.height, 0);

      // The actions' offset from the title line is the heading's own (the xs control centres on a
      // line at the actions' font size, not the title's), so the badge must leave it as it was.
      const offset = async (id: string) => {
        const title = await box(id, 'title');
        const actions = await box(id, 'actions');
        return actions.y + actions.height / 2 - (title.y + title.height / 2);
      };
      expect(await offset(`section-heading-badge-${level}`)).toBeCloseTo(
        await offset(`section-heading-plain-${level}`),
        0,
      );
    });
  }
});
