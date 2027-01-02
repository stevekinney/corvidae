import { fixtureRoute } from '@lostgradient/testing/playwright/overlay-fixture';
import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import { expect, test } from '@playwright/test';

for (const width of [375, 1426]) {
  test(`compact anchored panels fit at ${width}px`, async ({ page }) => {
    await resizeAndSettle(page, { width, height: 900 });
    await page.goto(`${fixtureRoute('combobox')}&width=1`);

    for (const id of ['width-input', 'width-default']) {
      const control = page.locator(`#${id}`);
      await control.click();
      const panel = page.locator(`#${id}-panel`);
      await expect(panel).toBeVisible();
      await expect(panel).toHaveAttribute('data-cinder-position-ready', 'true');
      const controlBox = await control.boundingBox();
      const panelBox = await panel.boundingBox();
      expect(controlBox).not.toBeNull();
      expect(panelBox).not.toBeNull();
      expect(Math.abs(panelBox!.width - controlBox!.width)).toBeLessThanOrEqual(1);
      await control.press('Escape');
      await expect(panel).toBeHidden();
    }

    const trigger = page.locator('#width-menu');
    await trigger.focus();
    await trigger.press('Enter');
    const panel = page.locator('#width-menu-panel');
    await expect(panel).toBeVisible();
    await expect(panel).toHaveAttribute('data-cinder-position-ready', 'true');
    const option = panel.getByRole('option', { name: /United States of America/ });
    await expect(option).toBeVisible();
    const geometry = await option.evaluate((element) => {
      const panel = element.closest('.cinder-popover')!;
      const panelBox = panel.getBoundingClientRect();
      return {
        left: panelBox.left,
        right: panelBox.right,
        width: panelBox.width,
        contentFits: element.scrollWidth <= element.clientWidth,
      };
    });
    expect(geometry.width).toBeGreaterThan((await trigger.boundingBox())!.width);
    expect(geometry.left).toBeGreaterThanOrEqual(0);
    expect(geometry.right).toBeLessThanOrEqual(width);
    expect(geometry.contentFits).toBe(true);
    await page.keyboard.press('Escape');
    await expect(panel).toBeHidden();
    await expect(trigger).toBeFocused();
  });
}
