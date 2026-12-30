import { expect, test, type Page } from '@playwright/test';
import { fixtureRoute } from '../../../../testing/testing/src/playwright/layout-fixture.ts';

test.use({ viewport: { width: 1280, height: 812 } });

async function openHost(page: Page, host: string, focus = 'preserve') {
  await page.goto(`${fixtureRoute('drawer')}&layers=1&host=${host}&focus=${focus}`);
  // Every layer opens from a real press: Chromium groups dialogs opened without one, and then a
  // single Escape closes the group.
  await page.getByRole('button', { name: 'Open host' }).click();
  // A non-modal drawer is a landmark beside the page, not a dialog.
  const hostDialog = page.getByRole(host === 'drawer-nonmodal' ? 'complementary' : 'dialog', {
    name: 'Host dialog',
  });
  await expect(hostDialog).toBeVisible();
  return hostDialog;
}

// Some of these passed before one press closed one layer: the menu directly in the dialog, and the
// popover and menu in a non-modal drawer. They guard the other way to get it wrong, a claimed key
// that no longer reaches the dialog, or a layer that closes nothing.
for (const host of ['modal', 'drawer', 'drawer-nonmodal']) {
  for (const focus of ['preserve', 'panel']) {
    test(`Escape closes a popover (${focus}) before the ${host} around it`, async ({ page }) => {
      const hostDialog = await openHost(page, host, focus);
      await page.getByRole('button', { name: 'Open popover' }).click();
      const popover = page.getByRole('dialog', { name: 'Details' });
      await expect(popover).toBeVisible();
      await page.getByRole('textbox', { name: 'Note' }).fill('keep me');

      await page.keyboard.press('Escape');
      await expect(popover).toBeHidden();
      await expect(hostDialog).toBeVisible();

      await page.keyboard.press('Escape');
      await expect(hostDialog).toBeHidden();
    });
  }

  test(`Escape closes a menu before the ${host} around it`, async ({ page }) => {
    const hostDialog = await openHost(page, host);
    const trigger = page.getByRole('button', { name: 'Menu in dialog' });
    await trigger.click();
    const item = page.getByRole('menuitem', { name: 'Duplicate' });
    // A menu takes its place among the layers on the browser's toggle event, a task after it is
    // drawn, and gives it up the same way: its focused item and its trigger's state say when.
    await expect(item).toBeFocused();

    await page.keyboard.press('Escape');
    await expect(trigger).toHaveAttribute('aria-expanded', 'false');
    await expect(item).toBeHidden();
    await expect(hostDialog).toBeVisible();

    await page.keyboard.press('Escape');
    await expect(hostDialog).toBeHidden();
  });

  test(`Escape closes a menu, its popover and the ${host} one at a time`, async ({ page }) => {
    const hostDialog = await openHost(page, host);
    await page.getByRole('button', { name: 'Open popover' }).click();
    const popover = page.getByRole('dialog', { name: 'Details' });
    const trigger = page.getByRole('button', { name: 'Menu in popover' });
    await trigger.click();
    const item = page.getByRole('menuitem', { name: 'Copy link' });
    await expect(item).toBeFocused();

    await page.keyboard.press('Escape');
    await expect(trigger).toHaveAttribute('aria-expanded', 'false');
    await expect(item).toBeHidden();
    await expect(popover).toBeVisible();
    await expect(hostDialog).toBeVisible();

    await page.keyboard.press('Escape');
    await expect(popover).toBeHidden();
    await expect(hostDialog).toBeVisible();

    await page.keyboard.press('Escape');
    await expect(hostDialog).toBeHidden();
  });

  test(`Escape closes a dialog inside the ${host} one layer at a time`, async ({ page }) => {
    const hostDialog = await openHost(page, host);
    await page.getByRole('button', { name: 'Open inner dialog' }).click();
    const inner = page.getByRole('dialog', { name: 'Inner dialog' });
    await expect(inner).toBeVisible();
    await page.getByRole('button', { name: 'Open inner popover' }).click();
    const popover = page.getByRole('dialog', { name: 'Inner details' });
    await expect(popover).toBeVisible();

    await page.keyboard.press('Escape');
    await expect(popover).toBeHidden();
    await expect(inner).toBeVisible();

    await page.keyboard.press('Escape');
    await expect(inner).toBeHidden();
    await expect(hostDialog).toBeVisible();

    await page.keyboard.press('Escape');
    await expect(hostDialog).toBeHidden();
  });
}
