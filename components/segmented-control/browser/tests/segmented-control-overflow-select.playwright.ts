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

    // Clipping the strip must not cut the Select's focus ring: the control looks the same with the
    // clip taken off.
    const container = section.locator('.cinder-segmented-control-container');
    await page.keyboard.press('Tab');
    await expect(select).toBeFocused();
    // Compared left to right only: taking the clip off a right-to-left page adds overflow on the
    // left, which shifts the screenshot's origin. The clip does not depend on direction.
    const ring = async () => {
      const box = await select.boundingBox();
      if (box === null) throw new Error('The Select has no layout box.');
      const room = 8;
      return page.screenshot({
        animations: 'disabled',
        clip: {
          x: box.x - room,
          y: box.y - room,
          width: box.width + 2 * room,
          height: box.height + 2 * room,
        },
      });
    };
    if (direction === 'ltr') {
      const clipped = await ring();
      await container.evaluate((element: HTMLElement) => (element.style.overflowX = 'visible'));
      const unclipped = await ring();
      await container.evaluate((element: HTMLElement) => (element.style.overflowX = ''));
      expect(clipped.equals(unclipped)).toBe(true);
    }

    // At 375 px the options fit the page, so the column is held narrow, at the inline end where
    // the strip would reach past the page, to keep the Select.
    await resizeAndSettle(page, { width: 375, height: 640 });
    await section.evaluate((element: HTMLElement) => {
      element.style.inlineSize = '14rem';
      element.style.marginInlineStart = 'auto';
    });
    await expect(select).toBeVisible();
    await expect.poll(pageOverflow).toBeLessThanOrEqual(0);
    await select.selectOption('Perform');

    await resizeAndSettle(page, { width: 800, height: 640 });
    await section.evaluate((element: HTMLElement) => element.removeAttribute('style'));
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
