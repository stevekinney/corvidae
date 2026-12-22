/// <reference lib="dom" />
/**
 * COR-3349: every ChoiceGrid mark paints under a policy that loads no images. A mark drawn from a
 * `data:` URL is blocked there, which only a browser enforces or paints.
 */
import { fixtureRoute } from '@lostgradient/testing/playwright/overlay-fixture';
import { expect, test, type Locator, type Page } from '@playwright/test';

const POLICY =
  "default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; connect-src 'self'; font-src 'self'";

/** Whether the mark's pseudo-element changes any pixel of the element that draws it. */
async function paints(page: Page, owner: Locator): Promise<boolean> {
  await page.mouse.move(0, 0);
  const shown = await owner.screenshot({ animations: 'disabled' });
  await owner.evaluate((element) => element.setAttribute('data-test-without-mark', ''));
  const hidden = await owner.screenshot({ animations: 'disabled' });
  await owner.evaluate((element) => element.removeAttribute('data-test-without-mark'));
  return !shown.equals(hidden);
}

for (const colorScheme of ['light', 'dark'] as const) {
  test(`${colorScheme}: every mark paints without loading an image`, async ({ page }) => {
    // The fixture host takes its theme from storage, not from the media query.
    await page.addInitScript((theme) => {
      localStorage.setItem('browser-fixture-theme', theme);
    }, colorScheme);
    await page.route('**/page/**', async (intercepted) => {
      const response = await intercepted.fetch();
      await intercepted.fulfill({
        response,
        headers: { ...response.headers(), 'content-security-policy': POLICY },
      });
    });
    const violations: string[] = [];
    page.on('console', (message) => {
      if (/Content Security Policy/i.test(message.text())) violations.push(message.text());
    });
    await page.goto(`${fixtureRoute('choice-grid')}&marks`, { waitUntil: 'load' });
    await page.addStyleTag({
      content: '[data-test-without-mark] > svg, [data-test-without-mark]::after { display: none }',
    });

    for (const key of ['tile', 'tile-multiple', 'card', 'card-multiple']) {
      const items = page.getByTestId(key).locator('.cinder-choice-grid-item');
      const owner = (item: Locator) =>
        key.startsWith('card') ? item.locator('.cinder-choice-grid-item__indicator') : item;

      await items.nth(0).click();
      await expect(items.nth(0)).toHaveAttribute('aria-checked', 'true');
      expect.soft(await paints(page, owner(items.nth(0))), `${key} pointer mark`).toBe(true);

      await items.nth(1).focus();
      await page.keyboard.press('Space');
      await expect(items.nth(1)).toHaveAttribute('aria-checked', 'true');
      expect.soft(await paints(page, owner(items.nth(1))), `${key} keyboard mark`).toBe(true);
    }

    const graded = page.getByTestId('graded').locator('.cinder-choice-grid-item');
    for (let index = 0; index < 3; index += 1) {
      expect.soft(await paints(page, graded.nth(index)), `graded mark ${index}`).toBe(true);
    }
    expect(violations).toEqual([]);
  });
}
