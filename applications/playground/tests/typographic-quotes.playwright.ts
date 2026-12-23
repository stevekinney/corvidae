/// <reference lib="dom" />
/**
 * Visible prose on the documentation home, in the guide and in the theme builder uses typographic quotes and
 * apostrophes. A straight apostrophe or quote reads as a typing mark, not a sentence's
 * punctuation (Loupe UI-030). Code, keyboard keys and form values keep their literal characters.
 */

import { expect, test, type Page } from '@playwright/test';

import { openBuilder } from './support/theme-builder.ts';

const straightMarks = (page: Page) =>
  page.evaluate(() => {
    const found: string[] = [];
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
      const text = node as Text;
      const parent = text.parentElement;
      if (parent === null || text.data.trim() === '') continue;
      if (parent.closest('code, pre, kbd, samp, script, style, noscript, textarea, svg')) continue;
      const style = getComputedStyle(parent);
      if (style.visibility === 'hidden') continue;
      if (style.display !== 'contents' && parent.getClientRects().length === 0) continue;
      if (/["']/.test(text.data)) found.push(text.data.trim().slice(0, 80));
    }
    return found;
  });

for (const [name, path] of [
  ['documentation home', '/'],
  ['guide', '/guide'],
  ['MCP server page', '/mcp-server'],
] as const) {
  test(`the ${name} writes its prose with typographic apostrophes`, async ({ page }) => {
    await page.goto(path);
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    expect(await straightMarks(page)).toEqual([]);
  });
}

test('the theme builder and a selected color write their prose with typographic apostrophes', async ({
  page,
}) => {
  await openBuilder(page, { width: 1280, height: 900 });
  expect(await straightMarks(page)).toEqual([]);
  await page.goto('/theme-builder?filter=color');
  await page.locator('[data-token-path="accent.text"]').click();
  await expect(page.locator('#theme-builder-color-accent-text-text')).toBeVisible();
  expect(await straightMarks(page)).toEqual([]);
});
