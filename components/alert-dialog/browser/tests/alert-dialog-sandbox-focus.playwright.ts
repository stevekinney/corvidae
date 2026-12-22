/// <reference lib="dom" />
/**
 * COR-3353: a destructive dialog in an opaque-origin sandboxed frame focuses its safe action without
 * an `autofocus` attribute, which the browser blocks there with a console diagnostic. happy-dom has
 * neither frames nor that rule.
 */
import { fixtureRoute } from '@lostgradient/testing/playwright/overlay-fixture';
import { sandboxedFixtureFrame } from '@lostgradient/testing/playwright/sandboxed-fixture-frame';
import { expect, test, type Frame } from '@playwright/test';

const dialogs = [
  { trigger: 'Delete project', safe: 'Keep' },
  { trigger: 'Open alert dialog', safe: 'I understand' },
];

for (const framed of [true, false]) {
  const where = framed ? 'in a sandboxed frame' : 'at top level';
  test(`AlertDialog focuses its safe action ${where}`, async ({ page, baseURL }) => {
    const diagnostics: string[] = [];
    page.on('console', (message) => {
      if (/autofocus/i.test(message.text())) diagnostics.push(message.text());
    });
    const route = `${fixtureRoute('alert-dialog')}&destructive`;
    let target: Frame = page.mainFrame();
    if (framed) target = await sandboxedFixtureFrame(page, new URL(route, baseURL).href);
    else await page.goto(route, { waitUntil: 'load' });

    for (const { trigger: name, safe } of dialogs) {
      const trigger = target.getByRole('button', { name });
      await trigger.focus();
      await page.keyboard.press('Enter');
      await expect(target.getByRole('button', { name: safe, exact: true })).toBeFocused();
      await page.keyboard.press('Enter');
      // Not `toBeHidden`: the dialog is still modal while it fades, and returns focus once closed.
      await expect(target.locator('dialog[open]')).toHaveCount(0);
      await expect(trigger).toBeFocused();
      // Chromium delivers the native `close` event with the next frame, and the dialog returns
      // focus again there, which would take it back from the next trigger.
      await target.evaluate(() => new Promise((resolve) => requestAnimationFrame(resolve)));
    }
    await expect(target.getByTestId('alert-last-action')).toHaveText('kept');
    expect(diagnostics).toEqual([]);

    // Opened by pointer, the safe action still draws the ring that says where Enter will go.
    await target.getByRole('button', { name: 'Delete project' }).click();
    const keep = target.getByRole('button', { name: 'Keep', exact: true });
    await expect(keep).toBeFocused();
    expect(await keep.evaluate((element) => element.matches(':focus-visible'))).toBe(true);
  });
}
