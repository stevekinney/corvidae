import type { ComponentEntry, Theme, Viewport } from '@lostgradient/testing';
import { loadManifest, VIEWPORTS } from '@lostgradient/testing';
import type { Page } from '@playwright/test';

import { expect, test } from '@lostgradient/testing/playwright/component-page-fixture';
import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';

/**
 * Computed-style coverage for StatisticGroup `size="display"`: the value is larger than at the
 * default size, takes the accent text colour, and is drawn above its label.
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
  const entry = allEntries.find((candidate) => candidate.slug === 'statistic-group-display');
  expect(entry, 'statistic-group-display must be present in the fixture manifest').toBeDefined();
  const fixture = entry?.fixtures?.find((candidate) => candidate.name === 'assertion');
  expect(fixture, 'statistic-group-display must expose its assertion fixture').toBeDefined();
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

test.describe('StatisticGroup display size (computed style)', () => {
  test('the value is larger, in accent text, and drawn above its label', async ({
    componentPage,
  }) => {
    const page = await openFixture(componentPage);
    const valueOf = (id: string) =>
      page.locator(`#${id} .cinder-statistic`).first().locator('.cinder-statistic__value');
    const labelOf = (id: string) =>
      page.locator(`#${id} .cinder-statistic`).first().locator('.cinder-statistic__label');

    const size = (id: string) =>
      valueOf(id).evaluate((element) => parseFloat(getComputedStyle(element).fontSize));
    expect(await size('statistic-display-band')).toBeGreaterThan(
      await size('statistic-display-default'),
    );

    const accent = await page.evaluate(() => {
      const probe = document.createElement('span');
      probe.style.color = 'var(--cinder-accent-text)';
      document.body.append(probe);
      const resolved = getComputedStyle(probe).color;
      probe.remove();
      return resolved;
    });
    expect(await valueOf('statistic-display-band').evaluate((e) => getComputedStyle(e).color)).toBe(
      accent,
    );

    const value = (await valueOf('statistic-display-band').boundingBox())!;
    const label = (await labelOf('statistic-display-band').boundingBox())!;
    expect(value.y + value.height).toBeLessThanOrEqual(label.y + 1);
    const defaultValue = (await valueOf('statistic-display-default').boundingBox())!;
    const defaultLabel = (await labelOf('statistic-display-default').boundingBox())!;
    expect(defaultLabel.y).toBeLessThan(defaultValue.y);
  });

  test('a display band draws no trend, so the figure stays centred over its label', async ({
    componentPage,
  }) => {
    const page = await openFixture(componentPage);
    const cell = page.locator('#statistic-display-trend .cinder-statistic').first();
    const trendDisplay = await cell
      .locator('.cinder-statistic__trend')
      .evaluate((element) => getComputedStyle(element).display);
    expect(trendDisplay).toBe('none');
    const value = (await cell.locator('.cinder-statistic__value').boundingBox())!;
    const label = (await cell.locator('.cinder-statistic__label').boundingBox())!;
    expect(value.x + value.width / 2).toBeCloseTo(label.x + label.width / 2, 0);
  });
});
