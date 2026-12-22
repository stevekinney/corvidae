/// <reference lib="dom" />
/**
 * COR-3348: the strip that stays behind an `overflow="select"` Select to measure the options never
 * widens the page. happy-dom has no scrollable overflow.
 */
import { fixtureRoute } from '@lostgradient/testing/playwright/overlay-fixture';
import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import { expect, test } from '@playwright/test';

for (const direction of ['ltr', 'rtl'] as const) {
  test(`${direction}: a narrow control is a Select that never widens the page`, async ({
    page,
  }) => {
    await resizeAndSettle(page, { width: 320, height: 640 });
    await page.goto(`${fixtureRoute('segmented-control')}&overflowSelect`, { waitUntil: 'load' });
    // The harness pads less than the reported page, and sets no direction.
    await page.addStyleTag({ content: 'body { padding: 1rem }' });
    await page.evaluate((value) => document.documentElement.setAttribute('dir', value), direction);
    const section = page.getByTestId('overflow-select');
    const select = section.getByRole('combobox', { name: 'Section' });
    const strip = section.locator('.cinder-segmented-control');
    const pageOverflow = () =>
      page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );

    await expect(select).toBeVisible();
    await expect.poll(pageOverflow).toBeLessThanOrEqual(0);
    const measured = await strip.evaluate((element: HTMLElement) => ({
      offset: element.offsetWidth,
      intrinsic: element.scrollWidth,
    }));
    expect(measured.offset).toBeGreaterThanOrEqual(measured.intrinsic);

    // At 375 px the options fit the page, so the column is held narrow to keep the Select.
    await resizeAndSettle(page, { width: 375, height: 640 });
    await section.evaluate((element: HTMLElement) => (element.style.inlineSize = '14rem'));
    await expect(select).toBeVisible();
    await expect.poll(pageOverflow).toBeLessThanOrEqual(0);
    await select.selectOption('Perform');

    await resizeAndSettle(page, { width: 800, height: 640 });
    await section.evaluate((element: HTMLElement) => (element.style.inlineSize = ''));
    const perform = section.getByRole('radio', { name: 'Perform' });
    await expect(perform).toBeChecked();
    await perform.focus();
    await page.keyboard.press('ArrowDown');
    await expect(section.getByRole('radio', { name: 'Pedal' })).toBeChecked();

    await resizeAndSettle(page, { width: 320, height: 640 });
    await expect(select).toHaveValue('Pedal');
    await expect.poll(pageOverflow).toBeLessThanOrEqual(0);
  });
}
