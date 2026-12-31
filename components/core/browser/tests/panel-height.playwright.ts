/// <reference lib="dom" />
/**
 * COR-3738: a host sizes a panel's frame to the panel's content, so the panel kit releases the
 * foundation's window-high `body`. A page without the kit keeps it.
 */
import { readFileSync } from 'node:fs';

import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import { expect, test, type Page } from '@playwright/test';

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');
// In its layer, as Cinder's stylesheet imports it.
const foundation = `@layer cinder.foundation {${read('../../../foundation/src/styles/foundation.css')}}`;
const panel = read('../../src/panel/panel.css');

async function bodyHeight(page: Page, styles: string): Promise<number> {
  await resizeAndSettle(page, { width: 400, height: 900 });
  await page.setContent(
    `<!doctype html><style>${styles}</style><body style="margin: 0"><div style="block-size: 120px"></div>`,
  );
  return page.evaluate(() => document.body.getBoundingClientRect().height);
}

test('a panel is as tall as its content', async ({ page }) => {
  expect(await bodyHeight(page, foundation + panel)).toBe(120);
});

test('a page without the panel kit fills its window', async ({ page }) => {
  expect(await bodyHeight(page, foundation)).toBe(900);
});
