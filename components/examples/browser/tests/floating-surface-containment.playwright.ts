import { openFixture } from '@lostgradient/testing/playwright/overlay-fixture';
import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import { expect, test } from '@playwright/test';

async function clipComponent(page: import('@playwright/test').Page, selector: string) {
  return page
    .locator(selector)
    .first()
    .evaluate((component) => {
      const host = component.parentElement;
      if (!host) throw new Error(`Missing host for ${component.className}`);
      host.style.overflow = 'hidden';
      host.style.maxHeight = '3rem';
      host.dataset['containmentFixture'] = 'true';
      const bounds = host.getBoundingClientRect();
      return { top: bounds.top, bottom: bounds.bottom };
    });
}

test.describe('floating surfaces escape component containment', () => {
  test('SpeedDial closed surface has no floating chrome', async ({ page }) => {
    await openFixture(page, 'speed-dial');
    const actions = page.locator('.cinder-speed-dial__actions').first();
    const action = actions.locator('.cinder-speed-dial-action').first();

    await expect(actions).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
    await expect(actions).toHaveCSS('border-top-color', 'rgba(0, 0, 0, 0)');
    await expect(actions).toHaveCSS('box-shadow', 'none');
    await expect(actions).toHaveCSS('overflow-y', 'hidden');
    await expect(actions).toHaveCSS('opacity', '1');
    await expect(actions).toHaveCSS('pointer-events', 'none');
    await expect(action).toHaveCSS('opacity', '0');
    await expect(action).toHaveCSS('pointer-events', 'none');
  });

  test('SpeedDial actions portal outside a clipping ancestor', async ({ page }) => {
    await openFixture(page, 'speed-dial');
    const clippingBounds = await clipComponent(page, '.cinder-speed-dial');

    await page.getByRole('button', { name: 'Quick actions' }).first().click();
    const actions = page
      .locator('body > .cinder-speed-dial__portal-scope > .cinder-speed-dial__actions')
      .first();
    await expect(actions).toBeVisible();
    const box = await actions.boundingBox();
    expect(box).not.toBeNull();
    expect(box!.y < clippingBounds.top || box!.y + box!.height > clippingBounds.bottom).toBe(true);
  });

  test('Combobox empty state uses the portaled options-panel path', async ({ page }) => {
    await openFixture(page, 'combobox');
    await clipComponent(page, '.cinder-combobox');

    const input = page.getByRole('combobox', { name: 'Favorite fruit' }).first();
    await input.fill('not-a-fruit');

    const emptyState = page
      .locator('body > .cinder-popover__portal-scope > .cinder-popover .cinder-combobox__empty')
      .first();
    await expect(emptyState).toBeVisible();
    await expect(emptyState).toHaveText('No results for “not-a-fruit”');
  });

  test('MultiSelect listbox panel escapes a clipping ancestor', async ({ page }) => {
    // Regression test: the panel used to be `position: absolute` inside
    // `.cinder-multi-select__control`, so any ancestor with `overflow:
    // hidden` clipped it regardless of z-index. It is now a popover shown in
    // the top layer under its trigger (COR-3460).
    await openFixture(page, 'multi-select');
    const clippingBounds = await clipComponent(page, '.cinder-multi-select');

    const trigger = page.getByRole('button', { name: 'Fruits' }).first();
    await trigger.click();
    // Class-based, not `#fruit-popover` — the playground's snapshot-mode example
    // mounting prefixes every id (e.g. `example-mount-basic-fruit-popover`).
    const panel = page.locator('.cinder-multi-select__panel:popover-open').first();
    await expect(panel).toBeVisible();
    const box = await panel.boundingBox();
    expect(box).not.toBeNull();
    expect(box!.y < clippingBounds.top || box!.y + box!.height > clippingBounds.bottom).toBe(true);
    expect(Math.abs(box!.x - (await trigger.boundingBox())!.x)).toBeLessThanOrEqual(2);
    // `toBeVisible` ignores clipping, so hit-test a point near the panel's bottom edge.
    const painted = await panel.evaluate((element) => {
      const bounds = element.getBoundingClientRect();
      return element.contains(
        document.elementFromPoint(bounds.x + bounds.width / 2, bounds.bottom - 8),
      );
    });
    expect(painted).toBe(true);
  });

  test('MultiSelect sheet docks to the bottom edge on a phone', async ({ page }) => {
    // The popover's own rules once took the sheet's edges and left it at the top (COR-3460).
    await resizeAndSettle(page, { width: 390, height: 844 });
    await openFixture(page, 'multi-select');

    await page.getByRole('button', { name: 'Fruits' }).first().click();
    const panel = page.locator('.cinder-multi-select__panel[data-cinder-sheet="docked"]').first();
    await expect(panel).toBeVisible();
    await expect
      .poll(async () => {
        const box = (await panel.boundingBox())!;
        return [box.x, box.y + box.height, box.width].map((edge) => Math.round(edge));
      })
      .toEqual([0, 844, 390]);
  });

  test('Navigation mobile panel escapes a clipping ancestor', async ({ page }) => {
    await resizeAndSettle(page, { width: 390, height: 844 });
    await openFixture(page, 'navigation');
    const clippingBounds = await clipComponent(page, '.cinder-navigation');

    await page.getByRole('button', { name: 'Open menu' }).first().click();
    const panel = page.locator('.cinder-navigation__items[data-open="true"]').first();
    await expect(panel).toBeVisible();
    await expect(panel).toContainText('Docs');
    const box = await panel.boundingBox();
    expect(box).not.toBeNull();
    expect(box!.y + box!.height > clippingBounds.bottom).toBe(true);
    // A box outside the clip can still be painted away, so ask what is under its last pixel row.
    expect(
      await panel.evaluate((element) => {
        const bounds = element.getBoundingClientRect();
        const hit = document.elementFromPoint(bounds.x + bounds.width / 2, bounds.bottom - 2);
        return element.contains(hit);
      }),
    ).toBe(true);
  });
});
