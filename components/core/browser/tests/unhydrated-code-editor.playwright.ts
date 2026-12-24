/// <reference lib="dom" />
/**
 * COR-3479: `CodeEditor` in server HTML that is never hydrated is a working textarea. The page is
 * served with every script of Cinder's removed, once with JavaScript off and once with it on.
 * Each theme and width is kept as a full-page image beside the sweep's captures for design review.
 */

import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import { expect, test, type Page } from '@playwright/test';
import { resolve } from 'node:path';
import {
  openServerRenderedPage,
  renderServerPage,
  type ServerRenderedPage,
  type ServerRenderedTheme,
} from '../../../examples/browser/fixture-support/scripts/server-rendered-page.ts';

const SOURCE = new URL('./server-rendered/unhydrated-code-editor.svelte', import.meta.url).pathname;
const PATH = '/server-rendered/unhydrated-code-editor';
const images =
  'components/examples/browser/fixture-support/test-results/fixture-screenshots/unhydrated-code-editor';

let rendered: ServerRenderedPage;

test.beforeAll(async () => {
  rendered = await renderServerPage(SOURCE);
});

async function open(page: Page, width: number, theme: ServerRenderedTheme = 'light') {
  await resizeAndSettle(page, { width, height: 900 });
  await openServerRenderedPage(page, rendered, { path: PATH, theme });
}

/** Submit the form and read the fields its address carries. */
async function submit(page: Page): Promise<URLSearchParams> {
  // The pattern ends in `?*` so it matches only the submitted address, query and all.
  await page.route('**/unhydrated-code-editor/submitted?*', (route) =>
    route.fulfill({ status: 200, contentType: 'text/html', body: '<p>Saved</p>' }),
  );
  await page.getByRole('button', { name: 'Save' }).click();
  await page.waitForURL(/\/submitted\?/u);
  return new URL(page.url()).searchParams;
}

for (const javaScriptEnabled of [false, true]) {
  test.describe(`never hydrated, JavaScript ${javaScriptEnabled ? 'on' : 'off'}`, () => {
    test.use({ javaScriptEnabled });

    test('each field is a labelled textarea that holds its value', async ({ page }) => {
      await open(page, 1280);

      await expect(page.locator('.cm-editor')).toHaveCount(0);
      const source = page.getByRole('textbox', { name: 'Source' });
      await expect(source).toHaveValue('const a = 1;');
      await expect(source).toHaveAttribute('name', 'source');
      await expect(source).toHaveAttribute('rows', '4');
      await expect(page.getByRole('textbox', { name: 'Read only' })).not.toBeEditable();
      await expect(page.getByRole('textbox', { name: 'Disabled' })).toBeDisabled();
      await expect(page.getByRole('textbox', { name: 'Wrapped', exact: true })).toHaveAttribute(
        'wrap',
        'soft',
      );
      await expect(page.getByRole('textbox', { name: 'Unwrapped' })).toHaveAttribute('wrap', 'off');
      await expect(page.getByText('Line 1, warning: Nothing reads a.')).toBeVisible();
    });

    test('submits an edit made in it, once, without the disabled field', async ({ page }) => {
      await open(page, 1280);

      await page.getByRole('textbox', { name: 'Source' }).fill('const b = 2;');
      const fields = await submit(page);

      expect(fields.getAll('source')).toEqual(['const b = 2;']);
      expect(fields.getAll('readonly')).toEqual(['kept']);
      expect(fields.has('disabled')).toBe(false);
    });

    test('Tab leaves the textarea, even with tabIndents', async ({ page }) => {
      await open(page, 1280);

      const source = page.getByRole('textbox', { name: 'Source' });
      await source.focus();
      await page.keyboard.press('Tab');

      await expect(source).not.toBeFocused();
      await expect(source).toHaveValue('const a = 1;');
    });
  });
}

for (const theme of ['light', 'dark'] as const) {
  for (const width of [320, 1280]) {
    test(`unhydrated editors in ${theme} at ${width}px`, async ({ page }, testInfo) => {
      await open(page, width, theme);

      // The theme has to have reached the paint, or a dark capture is a light one.
      const lightness = await page
        .locator('.cinder-code-editor__input')
        .first()
        .evaluate((element) => {
          const canvas = document.createElement('canvas').getContext('2d')!;
          canvas.fillStyle = getComputedStyle(element).backgroundColor;
          canvas.fillRect(0, 0, 1, 1);
          const [red = 0, green = 0, blue = 0] = canvas.getImageData(0, 0, 1, 1).data;
          return (red + green + blue) / 3;
        });
      expect(lightness < 128).toBe(theme === 'dark');

      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= document.documentElement.clientWidth,
        ),
      ).toBe(true);
      await page.evaluate(async () => {
        await document.fonts.ready;
      });
      // `rootDir` is the repository: the config's `testDir`.
      const name = `unhydrated-${theme}-${width}`;
      const path = resolve(testInfo.config.rootDir, images, `${name}.png`);
      await page.screenshot({ path, fullPage: true, animations: 'disabled' });
      await testInfo.attach(name, { path, contentType: 'image/png' });
    });
  }
}
