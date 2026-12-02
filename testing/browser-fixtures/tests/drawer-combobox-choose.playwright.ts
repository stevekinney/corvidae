import { expect, test, type Locator, type Page } from '@playwright/test';
import { fixtureRoute } from './layout-fixture.ts';

async function chooseAttribute(page: Page, hasTouch: boolean) {
  const attribute = page.getByRole('combobox', { name: 'Attribute' });
  await attribute.click();
  const option = page.getByRole('option', { name: 'Status', exact: true });
  if (hasTouch) {
    await option.tap();
  } else {
    await expect(option).toBeVisible();
    const box = await option.boundingBox();
    if (!box) throw new Error('Status option has no bounding box');
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await expect(attribute).toHaveValue('Status');
    await page.mouse.up();
  }
  await expect(attribute).toHaveValue('Status');
}

async function expectOpen(dialog: Locator) {
  await expect(dialog).toHaveAttribute('open', '');
  await expect(dialog).not.toHaveAttribute('data-cinder-closing');
}

for (const width of [1280, 375, 320]) {
  const hasTouch = width !== 1280;

  test.describe(`bottom drawer at ${width}px`, () => {
    test.use({ viewport: { width, height: 812 }, hasTouch, isMobile: hasTouch });

    test('keeps the drawer open after choosing an attribute', async ({ page }) => {
      await page.goto(`${fixtureRoute('drawer')}&comboboxInside=1`);
      const trigger = page.getByRole('button', { name: 'Open filter drawer' });
      const dialog = page.locator('dialog#combobox-drawer');
      await trigger.click();

      await chooseAttribute(page, hasTouch);
      await expectOpen(dialog);

      // The bottom panel leaves the top-left corner on the scrim.
      if (hasTouch) {
        await page.touchscreen.tap(8, 8);
      } else {
        await page.mouse.click(8, 8);
      }
      await expect(dialog).not.toHaveAttribute('open');

      await trigger.click();
      await expectOpen(dialog);
      await page.keyboard.press('Escape');
      await expect(dialog).not.toHaveAttribute('open');
    });
  });
}

test.describe('desktop modal', () => {
  test.use({ viewport: { width: 1280, height: 812 } });

  test('keeps the modal open after choosing an attribute', async ({ page }) => {
    await page.goto(`${fixtureRoute('modal-region')}&comboboxInside=1`);
    const dialog = page.locator('dialog.cinder-modal');
    await page.getByRole('button', { name: 'Open filter modal' }).click();

    await chooseAttribute(page, false);
    await expectOpen(dialog);

    await page.mouse.click(8, 8);
    await expect(dialog).not.toHaveAttribute('open');
  });
});
