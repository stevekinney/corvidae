/// <reference lib="dom" />
/**
 * COR-3353: a destructive confirmation in an opaque-origin sandboxed frame focuses Cancel without an
 * `autofocus` attribute, which the browser blocks there with a console diagnostic.
 */
import { fixtureRoute } from '@lostgradient/testing/playwright/overlay-fixture';
import { sandboxedFixtureFrame } from '@lostgradient/testing/playwright/sandboxed-fixture-frame';
import { expect, test, type Frame } from '@playwright/test';

for (const framed of [true, false]) {
  const where = framed ? 'in a sandboxed frame' : 'at top level';
  test(`ConfirmDialog focuses Cancel ${where}`, async ({ page, baseURL }) => {
    const diagnostics: string[] = [];
    page.on('console', (message) => {
      if (/autofocus/i.test(message.text())) diagnostics.push(message.text());
    });
    const route = fixtureRoute('confirm-dialog');
    let target: Frame = page.mainFrame();
    if (framed) target = await sandboxedFixtureFrame(page, new URL(route, baseURL).href);
    else await page.goto(route, { waitUntil: 'load' });

    const trigger = target.getByRole('button', { name: 'Delete item', exact: true });
    // Twice: a reopened dialog takes focus again.
    for (let opening = 0; opening < 2; opening += 1) {
      await trigger.focus();
      await page.keyboard.press('Enter');
      await expect(target.getByRole('button', { name: 'Cancel', exact: true })).toBeFocused();
      await page.keyboard.press('Enter');
      await expect(target.locator('dialog[open]')).toHaveCount(0);
      await expect(trigger).toBeFocused();
    }
    await expect(target.getByText('Last action:')).toContainText('cancelled');
    expect(diagnostics).toEqual([]);

    // Opened by pointer, Cancel still draws the ring that says where Enter will go.
    await trigger.click();
    const cancel = target.getByRole('button', { name: 'Cancel', exact: true });
    await expect(cancel).toBeFocused();
    expect(await cancel.evaluate((element) => element.matches(':focus-visible'))).toBe(true);
  });
}
