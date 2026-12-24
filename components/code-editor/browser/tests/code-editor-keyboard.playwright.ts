/// <reference lib="dom" />
/**
 * CodeEditor from the keyboard, and `focusLine` scrolling, in a browser: happy-dom moves no focus
 * on Tab and performs no layout. Each theme and width is kept as an image for design review.
 */

import { resolvedTokenColor, THEME_STORAGE_KEY } from '@lostgradient/testing';
import { fixtureRoute } from '@lostgradient/testing/playwright/overlay-fixture';
import { expect, test, type Browser, type Page } from '@playwright/test';
import { resolve } from 'node:path';

const images =
  'components/examples/browser/fixture-support/test-results/fixture-screenshots/code-editor';

async function visitEditor(
  browser: Browser,
  fixtureName: string,
  options: { theme?: 'light' | 'dark'; width?: number } = {},
): Promise<Page> {
  const theme = options.theme ?? 'light';
  const context = await browser.newContext({
    colorScheme: theme,
    reducedMotion: 'reduce',
    viewport: { width: options.width ?? 1280, height: 800 },
  });
  await context.addInitScript(([key, value]) => localStorage.setItem(key, value), [
    THEME_STORAGE_KEY,
    theme,
  ] as const);
  const page = await context.newPage();
  await page.goto(fixtureRoute('code-editor', { fixtureName }), { waitUntil: 'load' });
  await page.locator('.cinder-code-editor .cm-editor .cm-line').first().waitFor();
  return page;
}

test('Tab and Shift+Tab move focus out by default', async ({ browser }) => {
  const page = await visitEditor(browser, 'markdown');
  try {
    const content = page.locator('.cm-content');
    await page.getByTestId('before').focus();
    await page.keyboard.press('Tab');
    await expect(content).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(page.getByTestId('after')).toBeFocused();
    await page.keyboard.press('Shift+Tab');
    await expect(content).toBeFocused();
    await page.keyboard.press('Shift+Tab');
    await expect(page.getByTestId('before')).toBeFocused();
  } finally {
    await page.context().close();
  }
});

test('with tabIndents, Tab and Shift+Tab indent, and Escape then Tab leaves both ways', async ({
  browser,
}) => {
  const page = await visitEditor(browser, 'tab-indents');
  try {
    const content = page.locator('.cm-content');
    const textarea = page.locator('textarea');
    await page.getByTestId('before').focus();
    await page.keyboard.press('Tab');
    await expect(content).toBeFocused();
    await expect(content).toHaveAccessibleDescription(
      'Tab indents. Press Escape, then Tab, to move focus out.',
    );

    await page.keyboard.press('Tab');
    await expect(content).toBeFocused();
    await expect(textarea).toHaveValue('  const a = 1;');
    await page.keyboard.press('Shift+Tab');
    await expect(content).toBeFocused();
    await expect(textarea).toHaveValue('const a = 1;');

    await page.keyboard.press('Escape');
    await page.keyboard.press('Tab');
    await expect(page.getByTestId('after')).toBeFocused();

    await page.keyboard.press('Shift+Tab');
    await expect(content).toBeFocused();
    await page.keyboard.press('Escape');
    await page.keyboard.press('Shift+Tab');
    await expect(page.getByTestId('before')).toBeFocused();
    await expect(textarea).toHaveValue('const a = 1;');
  } finally {
    await page.context().close();
  }
});

test('an outside change during composition leaves the composition and cursor in place', async ({
  browser,
}) => {
  const page = await visitEditor(browser, 'tab-indents');
  try {
    const textarea = page.locator('textarea');
    await page.locator('.cm-line').first().click();
    await page.keyboard.press('End');
    const session = await page.context().newCDPSession(page);
    await session.send('Input.imeSetComposition', {
      text: 'に',
      selectionStart: 1,
      selectionEnd: 1,
    });

    await page.evaluate(() => window.dispatchEvent(new Event('fixture-append')));
    await expect(textarea).toHaveValue(/\n\/\/ appended$/u);
    await session.send('Input.imeSetComposition', {
      text: 'にほ',
      selectionStart: 2,
      selectionEnd: 2,
    });
    await session.send('Input.insertText', { text: '日本' });

    await expect(textarea).toHaveValue('const a = 1;日本\n// appended');
  } finally {
    await page.context().close();
  }
});

test('focusLine scrolls the line into view and focuses the editor', async ({ browser }) => {
  const page = await visitEditor(browser, 'long-document');
  try {
    const scroller = page.locator('.cm-scroller');
    expect(await scroller.evaluate((element) => element.scrollTop)).toBe(0);

    await page.getByTestId('jump').click();

    await expect(page.locator('.cm-content')).toBeFocused();
    await expect.poll(() => scroller.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
    await expect(page.locator('.cm-line', { hasText: 'const step40 = 39;' })).toBeInViewport();
  } finally {
    await page.context().close();
  }
});

for (const theme of ['light', 'dark'] as const) {
  for (const width of [320, 1280]) {
    test(`hydrated editor in ${theme} at ${width}px`, async ({ browser }, testInfo) => {
      for (const fixtureName of ['diagnostics', 'markdown', 'disabled', 'long-document']) {
        const page = await visitEditor(browser, fixtureName, { theme, width });
        try {
          if (fixtureName === 'markdown') await page.locator('.cm-content').focus();
          // The stored theme has to have reached the paint, or a dark capture is a light one.
          const lightness = await page.locator('.cinder-code-editor__input').evaluate((element) => {
            const canvas = document.createElement('canvas').getContext('2d')!;
            canvas.fillStyle = getComputedStyle(element).backgroundColor;
            canvas.fillRect(0, 0, 1, 1);
            const [red = 0, green = 0, blue = 0] = canvas.getImageData(0, 0, 1, 1).data;
            return (red + green + blue) / 3;
          });
          expect(lightness < 128).toBe(theme === 'dark');
          expect(
            await page.locator('.cinder-code-editor__input').evaluate((element) => {
              return getComputedStyle(element).backgroundColor;
            }),
          ).toBe(
            await resolvedTokenColor(
              page.locator('.cinder-code-editor__input'),
              fixtureName === 'disabled'
                ? '--cinder-control-background-disabled'
                : '--cinder-control-background',
            ),
          );
          expect(
            await page.evaluate(
              () => document.documentElement.scrollWidth <= document.documentElement.clientWidth,
            ),
          ).toBe(true);
          await page.evaluate(async () => {
            await document.fonts.ready;
          });
          // `rootDir` is the repository: the config's `testDir`.
          const name = `${fixtureName}-${theme}-${width}`;
          const path = resolve(testInfo.config.rootDir, images, `${name}.png`);
          await page.screenshot({ path, fullPage: true, animations: 'disabled' });
          await testInfo.attach(name, { path, contentType: 'image/png' });
        } finally {
          await page.context().close();
        }
      }
    });
  }
}
