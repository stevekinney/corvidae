import type { ComponentEntry, Theme, Viewport } from '@lostgradient/testing';
import { loadManifest, VIEWPORTS } from '@lostgradient/testing';
import type { Locator, Page } from '@playwright/test';

import { expect, test } from '@lostgradient/testing/playwright/component-page-fixture';
import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';

/**
 * COR-3001: `width="auto"` sizes a default Select to its content instead of stretching, keeping
 * its `size` height, while the ghost and inline variants, which already size to their content,
 * render the same with either value.
 */
const CONTAINER_WIDTH = 512;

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
  const entry = allEntries.find((candidate) => candidate.slug === 'select-width');
  expect(entry, 'select-width must be present in the fixture manifest').toBeDefined();
  const fixture = entry?.fixtures?.find((candidate) => candidate.name === 'assertion');
  expect(fixture, 'select-width must expose its assertion fixture').toBeDefined();
  const page = await componentPage.open({
    entry: entry!,
    theme: 'light',
    viewport: VIEWPORTS.find((viewport) => viewport.name === 'desktop')!,
    fixtureName: fixture!.name,
    fixtureContentHash: fixture!.fixtureContentHash,
  });
  await resizeAndSettle(page, { width: 1200, height: 900 });
  await page.locator('#select-width-container').evaluate((element, inlineSize) => {
    if (!(element instanceof HTMLElement)) throw new Error('Expected the fixture container.');
    element.style.inlineSize = `${inlineSize}px`;
  }, CONTAINER_WIDTH);
  return page;
}

async function boxOf(locator: Locator): Promise<{ width: number; height: number }> {
  return locator.evaluate((element) => {
    const { width, height } = element.getBoundingClientRect();
    return { width, height };
  });
}

/** The field root's box and the control's, for the Select whose input has `id`. */
async function measure(page: Page, id: string) {
  const control = page.locator(`#${id}`);
  const field = page.locator('.cinder-select-field', { has: control });
  return { field: await boxOf(field), control: await boxOf(control) };
}

test.describe('Select width (computed style)', () => {
  test('auto sizes a default select to its content and keeps its size height', async ({
    componentPage,
  }) => {
    const page = await openFixture(componentPage);
    const container = await boxOf(page.locator('#select-width-container'));
    expect(container.width).toBeCloseTo(CONTAINER_WIDTH, 0);

    const fill = await measure(page, 'width-fill');
    const auto = await measure(page, 'width-auto');
    expect(fill.control.width).toBeCloseTo(container.width, 0);
    expect(auto.control.width).toBeLessThan(container.width);
    expect(auto.field.width).toBeLessThan(container.width);
    expect(auto.control.height).toBeCloseTo(fill.control.height, 0);

    const fillLarge = await measure(page, 'width-fill-lg');
    const autoLarge = await measure(page, 'width-auto-lg');
    expect(autoLarge.control.width).toBeLessThan(container.width);
    expect(autoLarge.control.height).toBeCloseTo(fillLarge.control.height, 0);
    expect(autoLarge.control.height).toBeGreaterThan(auto.control.height);
  });

  test('text-only zoom leaves room for the selected value without relying on root zoom', async ({
    componentPage,
  }) => {
    const page = await openFixture(componentPage);
    for (const id of ['width-fill', 'width-auto', 'width-fill-lg']) {
      const control = page.locator('select#' + id);
      const measurements = await control.evaluate((element) => {
        element.style.fontSize = parseFloat(getComputedStyle(element).fontSize) * 2 + 'px';
        const style = getComputedStyle(element);
        return {
          font: parseFloat(style.fontSize),
          line: parseFloat(style.lineHeight),
          clipped: element.scrollHeight - element.clientHeight,
        };
      });
      expect(measurements.line, id).toBeGreaterThanOrEqual(measurements.font);
      expect(measurements.clipped, id).toBeLessThanOrEqual(1);
    }
  });

  test('auto keeps the chevron inside the select when a layout stretches the field', async ({
    componentPage,
  }) => {
    const page = await openFixture(componentPage);
    for (const id of ['width-auto', 'width-auto-lg']) {
      const field = page.locator('.cinder-select-field', { has: page.locator(`select#${id}`) });
      const edges = await field.evaluate((element) => {
        // A full-width form row does this to every field in it.
        if (element instanceof HTMLElement) element.style.inlineSize = '100%';
        const end = (selector: string) => {
          const match = element.querySelector(selector);
          if (!match) throw new Error(`Missing ${selector}`);
          return match.getBoundingClientRect().right;
        };
        return {
          field: element.getBoundingClientRect().right,
          select: end('select'),
          chevron: end('.cinder-select-field__chevron'),
        };
      });
      expect(edges.field, `${id} field is stretched`).toBeGreaterThan(edges.select + 100);
      expect(edges.chevron, `${id} chevron`).toBeLessThan(edges.select);
    }
  });

  test('auto keeps the bordered look of the default variant', async ({ componentPage }) => {
    const page = await openFixture(componentPage);
    const border = (id: string) =>
      page.locator(`#${id}`).evaluate((element) => getComputedStyle(element).borderTopWidth);
    expect(await border('width-auto')).toBe(await border('width-fill'));
    expect(await border('width-auto')).not.toBe('0px');
  });

  test('ghost and inline selects render the same with either width', async ({ componentPage }) => {
    const page = await openFixture(componentPage);
    const container = await boxOf(page.locator('#select-width-container'));
    for (const variant of ['ghost', 'inline']) {
      const fill = await measure(page, `width-${variant}-fill`);
      const auto = await measure(page, `width-${variant}-auto`);
      expect(auto.control.width).toBeCloseTo(fill.control.width, 0);
      expect(auto.control.height).toBeCloseTo(fill.control.height, 0);
      expect(auto.field.width).toBeCloseTo(fill.field.width, 0);
      // Both already sized to their content on main, so neither fills the container.
      expect(fill.control.width).toBeLessThan(container.width);
    }
  });
});
