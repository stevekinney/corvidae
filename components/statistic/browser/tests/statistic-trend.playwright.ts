import type { ComponentEntry, Theme, Viewport } from '@lostgradient/testing';
import { loadManifest, VIEWPORTS } from '@lostgradient/testing';
import type { Page } from '@playwright/test';

import { expect, test } from '@lostgradient/testing/playwright/component-page-fixture';
import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';

/**
 * Computed-style coverage for the Statistic trend sparkline: a free statistic puts it under the
 * value below 14rem and beside it from 14rem, and a StatisticGroup cell keeps its four subgrid
 * rows aligned with a neighbour because the trend never adds a row.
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
  const entry = allEntries.find((candidate) => candidate.slug === 'statistic-group-trend');
  expect(entry, 'statistic-group-trend must be present in the fixture manifest').toBeDefined();
  const fixture = entry?.fixtures?.find((candidate) => candidate.name === 'assertion');
  expect(fixture, 'statistic-group-trend must expose its assertion fixture').toBeDefined();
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

test.describe('Statistic trend (computed style)', () => {
  test('a free statistic moves the trend from under the value to beside it at 14rem', async ({
    componentPage,
  }) => {
    const page = await openFixture(componentPage);
    const wrapper = page.locator('#statistic-trend-free');
    const value = wrapper.locator('.cinder-statistic__value');
    const trend = wrapper.locator('.cinder-statistic__trend');

    for (const { width, beside } of [
      { width: 200, beside: false },
      { width: 400, beside: true },
    ]) {
      await wrapper.evaluate((element, inlineSize) => {
        if (element instanceof HTMLElement) element.style.inlineSize = `${inlineSize}px`;
      }, width);
      await expect
        .poll(async () => {
          const valueBox = (await value.boundingBox())!;
          const trendBox = (await trend.boundingBox())!;
          return trendBox.y < valueBox.y + valueBox.height - 1;
        })
        .toBe(beside);
    }
  });

  test('a group cell with a trend keeps its four subgrid rows aligned with its neighbour', async ({
    componentPage,
  }) => {
    const page = await openFixture(componentPage);
    const cells = page.locator('#statistic-trend-group .cinder-statistic');
    const tops = async (selector: string) =>
      cells.evaluateAll(
        (nodes, query) =>
          nodes.map((node) => node.querySelector(query)!.getBoundingClientRect().top),
        selector,
      );
    expect(await cells.count()).toBe(2);
    for (const part of ['label', 'value', 'caption', 'change']) {
      const [first, second] = await tops(`.cinder-statistic__${part}`);
      expect(first, `${part} row aligns across cells`).toBeCloseTo(second!, 0);
    }
    const trend = cells.first().locator('.cinder-statistic__trend');
    const value = cells.first().locator('.cinder-statistic__value');
    const trendBox = (await trend.boundingBox())!;
    const valueBox = (await value.boundingBox())!;
    expect(trendBox.y).toBeLessThan(valueBox.y + valueBox.height);
    expect(trendBox.x).toBeGreaterThan(valueBox.x);
  });

  test('a trend statistic keeps a usable width as a flex child and as an auto grid column', async ({
    componentPage,
  }) => {
    const page = await openFixture(componentPage);
    for (const id of ['statistic-trend-flex', 'statistic-trend-auto']) {
      const statistic = page.locator(`#${id} .cinder-statistic`).first();
      const box = (await statistic.boundingBox())!;
      const value = (await statistic.locator('.cinder-statistic__value').boundingBox())!;
      expect(box.width, `${id} statistic is not collapsed`).toBeGreaterThan(40);
      expect(value.width, `${id} value is not collapsed`).toBeGreaterThan(10);
    }
  });
});
