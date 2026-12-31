/// <reference lib="dom" />
/**
 * COR-3550: a `Popover` that finished closing removed every node its portal target had gained
 * after it, a popover opened meanwhile among them. Both targets are covered, `document.body` and an
 * open dialog, with motion on so the first panel is still leaving when the second one opens.
 */
import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import { expect, test, type Page } from '@playwright/test';
import { fixtureRoute } from '../../../../testing/testing/src/playwright/layout-fixture.ts';

async function open(page: Page, where: 'Page' | 'Dialog'): Promise<void> {
  // Above the width where a popover becomes a sheet.
  await resizeAndSettle(page, { width: 1280, height: 720 });
  // Without `snapshot`, which turns every transition off: the first panel has to take time to leave.
  const route = fixtureRoute('popover-handover').replace('snapshot=1&', '');
  await page.goto(route, { waitUntil: 'load' });
  await expect(page.getByRole('button', { name: `Page first`, exact: true })).toBeVisible();
  if (where === 'Dialog') {
    await page.getByRole('button', { name: 'Open dialog', exact: true }).click();
    await expect(page.getByRole('dialog', { name: 'Settings' })).toBeVisible();
  }
}

const panel = (page: Page, name: string) => page.locator('.cinder-popover', { hasText: name });

for (const where of ['Page', 'Dialog'] as const) {
  test.describe(`popovers portaled to ${where === 'Page' ? 'the body' : 'an open dialog'}`, () => {
    test('one opened while another is closing stays, open and focused', async ({ page }) => {
      await open(page, where);
      const first = panel(page, `Inside ${where} first`);
      const second = panel(page, `Inside ${where} second`);
      await page.getByRole('button', { name: `${where} first`, exact: true }).click();
      await expect(first.locator(':focus')).toHaveCount(1);
      await expect(first).not.toHaveCSS('transition-duration', '0s');

      await page.getByRole('button', { name: `${where} second`, exact: true }).click();
      // Only once the first has left the page does its removal show.
      await expect(first).toHaveCount(0);

      await expect(second).toBeVisible();
      await expect(second.locator(':focus')).toHaveCount(1);
    });

    test('what the target gained after a popover opened stays when it closes', async ({ page }) => {
      await open(page, where);
      const first = panel(page, `Inside ${where} first`);
      await page.getByRole('button', { name: `${where} first`, exact: true }).click();
      await expect(first.locator(':focus')).toHaveCount(1);
      await page.evaluate((target) => {
        const host = target === 'Page' ? document.body : document.querySelector('dialog[open]')!;
        const later = document.createElement('p');
        later.id = 'later';
        later.textContent = 'Added later';
        host.append(later);
      }, where);

      await page.keyboard.press('Escape');
      await expect(first).toHaveCount(0);

      await expect(page.locator('#later')).toHaveCount(1);
    });
  });
}
