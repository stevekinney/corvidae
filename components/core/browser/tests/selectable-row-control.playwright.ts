import { loadManifest } from '@lostgradient/testing';
import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import { expect, test } from '@playwright/test';
const manifest = loadManifest();
const route = (slug: string) => {
  const entry = manifest.find((candidate) => candidate.slug === slug);
  const hash = entry?.fixtures?.find((fixture) => fixture.name === 'assertion')?.fixtureContentHash;
  if (!hash) throw new Error(`Assertion fixture hash missing for ${slug}.`);
  return `/page/${slug}?snapshot=1&fixture=assertion&fixtureContentHash=${hash}`;
};
test.describe('SelectableRow native interaction contract', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto(route('selectable-row'), { waitUntil: 'load' });
    await page.waitForSelector('#app > *', { state: 'visible' });
  });
  test('pointer and native keyboard activation target only the primary action', async ({
    page,
  }) => {
    const primary = page.getByRole('button', { name: /customer onboarding workflow/i });
    const rename = page.getByRole('button', { name: 'Rename' });
    const counts = page.getByTestId('selectable-row-activation-counts');
    await primary.click();
    await expect(counts).toHaveText('Opened 1 times; renamed 0 times.');
    await primary.focus();
    await page.keyboard.press('Enter');
    await page.keyboard.press('Space');
    await expect(counts).toHaveText('Opened 3 times; renamed 0 times.');
    await rename.click();
    await expect(counts).toHaveText('Opened 3 times; renamed 1 times.');
  });
  test('Tab follows primary, rename, and external-link DOM order', async ({ page }) => {
    const primary = page.getByRole('button', { name: /customer onboarding workflow/i });
    const rename = page.getByRole('button', { name: 'Rename' });
    const external = page.getByRole('link', { name: 'Temporal Web' });
    await primary.focus();
    await page.keyboard.press('Tab');
    await expect(rename).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(external).toBeFocused();
  });
});

test('a status row in a narrow pane keeps its words inside it at 200% text', async ({ page }) => {
  await page.goto(`${route('selectable-row')}&narrow=1`, { waitUntil: 'load' });
  const row = page.getByRole('button', { name: /refund order 4472/i });
  await expect(row).toBeVisible();
  await page.getByTestId('narrow-pane').evaluate((pane) => {
    pane.style.inlineSize = '250px';
  });
  for (const size of ['100%', '200%']) {
    await page.evaluate((fontSize) => {
      document.documentElement.style.fontSize = fontSize;
    }, size);
    const overflow = await row.evaluate((element) => element.scrollWidth - element.clientWidth);
    expect(overflow, `at ${size} text`).toBeLessThanOrEqual(1);
  }
});

test('a tinted selection draws no bar, and keeps a system-color border under forced colors', async ({
  page,
}) => {
  await page.goto(`${route('selectable-row')}&tint=1`, { waitUntil: 'load' });
  const row = (indicator: string) =>
    page.getByTestId(`selected-${indicator}`).locator('.cinder-selectable-row');
  const paint = (indicator: string, pseudo: '::before' | '::after') =>
    row(indicator).evaluate((element, name) => {
      const style = getComputedStyle(element, name);
      return { content: style.content, border: style.borderTopWidth };
    }, pseudo);
  const fill = (indicator: string) =>
    row(indicator).evaluate((element) => getComputedStyle(element).backgroundColor);

  expect(await paint('bar', '::before')).toMatchObject({ content: '""' });
  expect(await paint('tint', '::before')).toMatchObject({ content: 'none' });
  const tinted = await fill('tint');
  expect(tinted).toBe(await fill('bar'));
  // Without a bar, the tint is what tells the row apart, so hover leaves it.
  await row('tint').hover();
  await expect(row('tint')).toHaveCSS('background-color', tinted);
  await expect(row('tint').getByRole('button')).toHaveAttribute('aria-current', 'true');

  await page.emulateMedia({ forcedColors: 'active' });
  expect(await paint('tint', '::after')).toEqual({ content: '""', border: '2px' });
  expect(await paint('bar', '::after')).toMatchObject({ content: 'none' });
});

test('a row that opens its item ends in an arrow only while the list and the item take turns', async ({
  page,
}) => {
  await resizeAndSettle(page, { width: 375, height: 812 });
  await page.goto(`${route('selectable-row')}&opens=1`, { waitUntil: 'load' });
  const button = page.getByRole('button', { name: /Nightly backup/ });
  const arrow = button.locator('.cinder-selectable-row__arrow');
  await expect(arrow).toBeVisible();
  const [row, mark, words] = await Promise.all(
    [button, arrow, button.locator('.cinder-selectable-row__body')].map(async (part) =>
      part.evaluate((element) => {
        const { left, right, top, bottom } = element.getBoundingClientRect();
        return { left, right, middle: (top + bottom) / 2 };
      }),
    ),
  );
  expect(mark!.left).toBeGreaterThanOrEqual(words!.right);
  expect(mark!.right).toBeLessThanOrEqual(row!.right);
  expect(Math.abs(mark!.middle - row!.middle)).toBeLessThanOrEqual(1);

  // The arrow is part of the button, so pressing it opens the item.
  await arrow.click();
  await expect(page.locator('p', { hasText: 'Nightly backup' })).toBeVisible();

  await resizeAndSettle(page, { width: 1280, height: 800 });
  await expect(button).toBeVisible();
  await expect(arrow).toBeHidden();
});

test('a one-line row keeps its leading mark level with its title at touch height', async ({
  page,
}) => {
  await page.goto(`${route('selectable-row')}&oneLine=1`, { waitUntil: 'load' });
  const row = page.getByRole('button', { name: /Nightly backup/ });
  await expect(row).toBeVisible();
  await page.evaluate(() => {
    document.documentElement.style.setProperty('--cinder-list-row-min-height', '44px');
  });
  const [height, mark, title] = await row.evaluate((element) => {
    const middle = (selector: string) => {
      const { top, bottom } = element.querySelector(selector)!.getBoundingClientRect();
      return (top + bottom) / 2;
    };
    return [
      element.getBoundingClientRect().height,
      middle('.cinder-selectable-row__leading'),
      middle('.cinder-selectable-row__title'),
    ];
  });
  expect(height).toBe(44);
  expect(Math.abs(mark - title)).toBeLessThanOrEqual(1);
});
