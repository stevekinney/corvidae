/// <reference lib="dom" />
/**
 * COR-2023: a 320px ConfirmDialog sheet keeps its ordinary Cancel action compact while a localized
 * destructive action wraps within the sheet. This is a browser witness because happy-dom
 * cannot measure the native dialog sheet or line fragments.
 */
import { fixtureRoute } from '@lostgradient/testing/playwright/overlay-fixture';
import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import { expect, test } from '@playwright/test';

const localizedAction = 'Dieses Element dauerhaft und unwiderruflich löschen';

test.use({ viewport: { width: 320, height: 640 }, hasTouch: true, isMobile: true });

test('at 320px a localized confirmation is complete without widening Cancel or the sheet', async ({
  page,
}, testInfo) => {
  await resizeAndSettle(page, { width: 320, height: 640 });
  await page.goto(fixtureRoute('confirm-dialog'), { waitUntil: 'load' });
  await page.getByRole('button', { name: 'Delete item (localized action)' }).click();

  const dialog = page.getByRole('dialog', { name: 'Delete item?' });
  const confirm = dialog.getByRole('button', { name: localizedAction, exact: true });
  await expect(dialog).toBeVisible();
  await expect(dialog).toHaveAttribute('data-cinder-sheet', 'docked');
  await expect(confirm).toHaveText(localizedAction);
  await page.evaluate(() => document.fonts.ready.then(() => undefined));

  const read = await dialog.evaluate((element) => {
    const actions = element.querySelector('.cinder-confirm-dialog__actions');
    const cancel = actions?.querySelector<HTMLButtonElement>('.cinder-confirm-dialog__cancel');
    const confirm = actions?.querySelector<HTMLButtonElement>(
      'button:not(.cinder-confirm-dialog__cancel)',
    );
    if (!cancel || !confirm) throw new Error('Expected both confirmation actions.');
    const text = document.createRange();
    text.selectNodeContents(confirm);
    const fragments = [...text.getClientRects()].filter(
      (rect) => rect.width > 0 && rect.height > 0,
    );
    const box = (target: Element) => {
      const { left, right, top, bottom, width, height } = target.getBoundingClientRect();
      const hit = getComputedStyle(target, '::before');
      const hitHeight = height - Number.parseFloat(hit.top) - Number.parseFloat(hit.bottom);
      return { left, right, top, bottom, width, height, hitHeight };
    };
    return {
      coarsePointer: matchMedia('(any-pointer: coarse)').matches,
      documentWidth: {
        client: document.documentElement.clientWidth,
        scroll: document.documentElement.scrollWidth,
      },
      dialog: box(element),
      cancel: box(cancel),
      confirm: {
        ...box(confirm),
        clientWidth: confirm.clientWidth,
        scrollWidth: confirm.scrollWidth,
        textFragments: fragments.length,
      },
    };
  });
  await testInfo.attach('confirm-dialog-320-geometry.json', {
    body: JSON.stringify(read, null, 2),
    contentType: 'application/json',
  });
  await testInfo.attach('confirm-dialog-320-localized-action.png', {
    body: await page.screenshot(),
    contentType: 'image/png',
  });

  expect(read.documentWidth.scroll).toBeLessThanOrEqual(read.documentWidth.client);
  expect(read.coarsePointer).toBe(true);
  expect(read.dialog.left).toBeGreaterThanOrEqual(-1);
  expect(read.dialog.right).toBeLessThanOrEqual(read.documentWidth.client + 1);
  expect(read.confirm.left).toBeGreaterThanOrEqual(read.dialog.left - 1);
  expect(read.confirm.right).toBeLessThanOrEqual(read.dialog.right + 1);
  expect(read.confirm.scrollWidth).toBeLessThanOrEqual(read.confirm.clientWidth);
  expect(read.confirm.textFragments).toBeGreaterThanOrEqual(2);
  expect(read.cancel.width).toBeLessThan(read.dialog.width / 2);
  expect(read.cancel.width).toBeLessThan(read.confirm.width);
  expect(read.cancel.hitHeight).toBeGreaterThanOrEqual(43.5);
  expect(read.confirm.hitHeight).toBeGreaterThanOrEqual(43.5);
});

test('at 320px ordinary confirmation actions share a row', async ({ page }) => {
  await page.goto(fixtureRoute('confirm-dialog'), { waitUntil: 'load' });
  await page.getByRole('button', { name: 'Delete item', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Delete item?' });
  await expect(dialog).toHaveAttribute('data-cinder-sheet', 'docked');
  const actions = await dialog.evaluate((element) => {
    const buttons = [...element.querySelectorAll('.cinder-confirm-dialog__actions button')];
    return buttons.map((button) => {
      const { top, bottom, width } = button.getBoundingClientRect();
      return { top, bottom, width };
    });
  });
  expect(actions).toHaveLength(2);
  expect(actions[0]?.bottom).toBeGreaterThan(actions[1]?.top ?? 0);
  expect(actions[1]?.bottom).toBeGreaterThan(actions[0]?.top ?? 0);
});
