/// <reference lib="dom" />
/**
 * A submit button that is loading is busy, not unavailable (COR-3506). A submit marked
 * `aria-disabled` needs a visible reason beside it (Loupe UI-097), and a save in flight has none,
 * so an application could not put `loading` on a form's Save. What must not change with it: a second
 * submit is still ignored, focus stays, the width holds, and the pointer still draws nothing.
 */
import { expect, test, type Locator } from '@playwright/test';
import { fixtureRoute } from '../../../../testing/testing/src/playwright/layout-fixture.ts';

const face = (button: Locator) =>
  button.evaluate((node) => {
    const style = getComputedStyle(node);
    return [style.backgroundColor, style.borderColor, style.color].join(' | ');
  });
const width = (button: Locator) => button.evaluate((node) => node.getBoundingClientRect().width);

test('a saving form keeps its Save available, and submits once', async ({ page }) => {
  await page.goto(`${fixtureRoute('form')}&saving=1`, { waitUntil: 'load' });
  const form = page.getByTestId('saving-form');
  const button = form.getByRole('button', { name: 'Save' });
  const status = form.getByRole('status');
  const restingWidth = await width(button);
  await expect(status).toHaveText('');

  await button.focus();
  await page.keyboard.press('Enter');
  await expect(button).toHaveAttribute('aria-busy', 'true');
  await expect(form).toHaveAttribute('data-submissions', '1');

  // UI-097's own condition: neither attribute, so no reason has to be linked.
  await expect(button).not.toHaveAttribute('disabled');
  await expect(button).not.toHaveAttribute('aria-disabled');
  await expect(button).not.toHaveAttribute('aria-describedby');
  await expect(button).toBeFocused();
  await expect(status).toHaveCount(1);
  await expect(status).toHaveText('Saving');
  expect(Math.abs((await width(button)) - restingWidth)).toBeLessThanOrEqual(1);

  // The pointer draws no hover or press on a button that ignores it.
  await page.mouse.move(0, 0);
  const resting = await face(button);
  await button.hover();
  expect(await face(button)).toBe(resting);
  await page.mouse.down();
  expect(await face(button)).toBe(resting);
  await page.mouse.up();

  await page.keyboard.press('Enter');
  await page.keyboard.press('Space');
  const field = form.getByRole('textbox', { name: 'Task' });
  await field.focus();
  await page.keyboard.press('Enter');
  await expect(field).toBeFocused();
  await expect(form).toHaveAttribute('data-submissions', '1');

  await page.getByTestId('finish-saving').click();
  await expect(button).not.toHaveAttribute('aria-busy');
  await expect(button).not.toHaveAttribute('aria-disabled');
  await expect(status).toHaveText('');
  expect(await width(button)).toBe(restingWidth);
  await field.focus();
  await page.keyboard.press('Enter');
  await expect(form).toHaveAttribute('data-submissions', '2');
});
