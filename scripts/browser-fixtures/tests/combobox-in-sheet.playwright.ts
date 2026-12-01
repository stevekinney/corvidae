/// <reference lib="dom" />

import { fixtureRoute } from '@lostgradient/testing/playwright/overlay-fixture';
import { expect, test, type Locator, type Page } from '@playwright/test';

const route = fixtureRoute('combobox');
const fields = [
  { label: 'Attribute', id: 'filter-attribute', panel: '.cinder-combobox__panel' },
  { label: 'Operator', id: 'filter-operator', panel: '.cinder-select__panel' },
  { label: 'Kinds', id: 'filter-kinds', panel: '.cinder-multi-select__panel' },
] as const;
// Measured on efa40afc174169002cb7e2176f156f824182b688 with the same inSheet fixture.
const desktopPanels = {
  'filter-attribute': { x: 37, y: 212.1875, width: 183, height: 266 },
  'filter-operator': { x: 37, y: 277.78125, width: 183, height: 152 },
  'filter-kinds': { x: 37, y: 335.375, width: 183, height: 158 },
};
const viewports = [
  { width: 320, height: 568, touch: true, scheme: 'light' },
  { width: 375, height: 667, touch: true, scheme: 'light' },
  { width: 375, height: 844, touch: true, scheme: 'light' },
  { width: 375, height: 667, touch: true, scheme: 'dark' },
  { width: 1280, height: 900, touch: false, scheme: 'light' },
] as const;

async function openFixture(page: Page, path: string, scheme: 'light' | 'dark'): Promise<void> {
  await page.addInitScript((theme) => localStorage.setItem('browser-fixture-theme', theme), scheme);
  await page.goto(path, { waitUntil: 'load' });
  await page.evaluate(async () => {
    await document.fonts.ready;
  });
}

async function rect(locator: Locator) {
  const box = await locator.boundingBox();
  if (!box) throw new Error('The visible control or list panel has no bounding box');
  return box;
}

for (const { width, height, touch, scheme } of viewports) {
  test.describe(`filter fields at ${width} × ${height}, ${scheme}`, () => {
    test.use({
      viewport: { width, height },
      hasTouch: touch,
      isMobile: touch,
      colorScheme: scheme,
    });

    for (const { label, id, panel: panelSelector } of fields) {
      test(`${label} stays anchored`, async ({ page }, testInfo) => {
        await openFixture(page, `${route}&inSheet=1`, scheme);
        const trigger = page.getByRole('button', { name: 'Open filters' });
        if (touch) await trigger.tap();
        else await trigger.click();

        const dialog = page.getByRole('dialog', { name: 'Filter fields' });
        await expect(dialog).toBeVisible();
        if (touch) await expect(dialog.and(page.locator('dialog:modal'))).toBeVisible();
        else await expect(dialog).toHaveClass(/\bcinder-popover\b/u);

        const field = dialog.locator(`#${id}`);
        const panel = page.locator(panelSelector);
        if (touch) await field.tap();
        else await field.click();
        await expect(panel).toHaveAttribute('data-cinder-position-ready', 'true');
        await expect(panel).toBeVisible();

        const fieldBox = await rect(field);
        const panelBox = await rect(panel);
        await testInfo.attach('field-and-panel-rects', {
          body: JSON.stringify({ field: fieldBox, panel: panelBox }),
          contentType: 'application/json',
        });
        if (width === 375 && height === 667) {
          await testInfo.attach(`${id}-${scheme}`, {
            body: await page.screenshot(),
            contentType: 'image/png',
          });
        }

        const overlaps =
          panelBox.x < fieldBox.x + fieldBox.width &&
          panelBox.x + panelBox.width > fieldBox.x &&
          panelBox.y < fieldBox.y + fieldBox.height &&
          panelBox.y + panelBox.height > fieldBox.y;
        expect.soft(overlaps, 'The list panel intersects its field').toBe(false);
        expect.soft(panelBox.x).toBeGreaterThanOrEqual(-1);
        expect.soft(panelBox.x + panelBox.width).toBeLessThanOrEqual(width + 1);
        expect.soft(panelBox.y).toBeGreaterThanOrEqual(-1);
        expect.soft(panelBox.y + panelBox.height).toBeLessThanOrEqual(height + 1);
        await expect(panel).not.toHaveAttribute('data-cinder-sheet', /.*/u);

        if (!touch) {
          const baseline = desktopPanels[id];
          for (const edge of ['x', 'y', 'width', 'height'] as const) {
            expect.soft(Math.abs(panelBox[edge] - baseline[edge]), edge).toBeLessThanOrEqual(1);
          }
        }
      });
    }
  });
}

for (const { width, height, touch, scheme } of viewports.filter(
  ({ height, touch }) => touch && height !== 844,
)) {
  test.describe(`plain Combobox at ${width}px, ${scheme}`, () => {
    test.use({
      viewport: { width, height },
      hasTouch: touch,
      isMobile: touch,
      colorScheme: scheme,
    });

    test('the docked panel meets both sides and the bottom of the viewport', async ({
      page,
    }, testInfo) => {
      await openFixture(page, route, scheme);
      const field = page.locator('#overview-mount-basic').getByRole('combobox', {
        name: 'Favorite fruit',
      });
      await field.tap();
      const panel = page.locator('.cinder-combobox__panel');
      await expect(panel).toHaveAttribute('data-cinder-sheet', 'docked');
      await expect(panel).toBeVisible();

      const box = await rect(panel);
      await testInfo.attach('docked-panel-rect', {
        body: JSON.stringify(box),
        contentType: 'application/json',
      });
      if (width === 375) {
        await testInfo.attach(`docked-combobox-${scheme}`, {
          body: await page.screenshot(),
          contentType: 'image/png',
        });
      }
      expect(Math.abs(box.x)).toBeLessThanOrEqual(1);
      expect(Math.abs(box.x + box.width - width)).toBeLessThanOrEqual(1);
      expect(Math.abs(box.y + box.height - height)).toBeLessThanOrEqual(1);
    });
  });
}
