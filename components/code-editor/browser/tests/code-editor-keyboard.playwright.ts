/// <reference lib="dom" />
/**
 * CodeEditor from the keyboard, and `focusLine` scrolling, in a browser: happy-dom moves no focus
 * on Tab and performs no layout. Each theme and width is kept as an image for design review.
 */

import { resolvedTokenColor, THEME_STORAGE_KEY } from '@lostgradient/testing';
import { fixtureRoute } from '@lostgradient/testing/playwright/overlay-fixture';
import { expect, test, type Browser, type Page } from '@playwright/test';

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

/** The contrast ratio of one colour painted over another, and of both over a base. */
function contrast(page: Page, ink: string, fills: string[]): Promise<number> {
  return page.evaluate(
    ([inkColor, layers]) => {
      const context = document.createElement('canvas').getContext('2d')!;
      const paint = (color: string): number => {
        context.fillStyle = color;
        context.fillRect(0, 0, 1, 1);
        const [red = 0, green = 0, blue = 0] = context.getImageData(0, 0, 1, 1).data;
        const linear = (channel: number): number => {
          const value = channel / 255;
          return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
        };
        return 0.2126 * linear(red) + 0.7152 * linear(green) + 0.0722 * linear(blue);
      };
      context.clearRect(0, 0, 1, 1);
      let background = 0;
      for (const layer of layers) background = paint(layer);
      const foreground = paint(inkColor);
      const [high, low] = [
        Math.max(foreground, background),
        Math.min(foreground, background),
      ] as const;
      return (high + 0.05) / (low + 0.05);
    },
    [ink, fills] as const,
  );
}

for (const theme of ['light', 'dark'] as const) {
  test(`the caret and the selection can be seen in ${theme}`, async ({ browser }) => {
    const page = await visitEditor(browser, 'tab-indents', { theme });
    try {
      await page.locator('.cm-line').first().click();
      await page.keyboard.press('Home');
      await page.keyboard.press('Shift+End');
      const colors = await page.evaluate(() => {
        const style = (selector: string) => getComputedStyle(document.querySelector(selector)!);
        return {
          surface: style('.cinder-code-editor__input').backgroundColor,
          caret: style('.cm-cursor').borderLeftColor,
          selection: style('.cm-selectionBackground').backgroundColor,
          text: style('.cm-content').color,
        };
      });
      expect(await contrast(page, colors.caret, [colors.surface])).toBeGreaterThanOrEqual(3);
      expect(
        await contrast(page, colors.text, [colors.surface, colors.selection]),
      ).toBeGreaterThanOrEqual(4.5);
      console.log(
        `${theme}: caret ${(await contrast(page, colors.caret, [colors.surface])).toFixed(2)}, ` +
          `text on selection ${(await contrast(page, colors.text, [colors.surface, colors.selection])).toFixed(2)}`,
      );
    } finally {
      await page.context().close();
    }
  });
}

for (const touch of [false, true]) {
  test(`the loaded editor takes the textarea's box${touch ? ' on touch' : ''}`, async ({
    browser,
  }) => {
    const context = await browser.newContext({
      viewport: { width: 320, height: 800 },
      hasTouch: touch,
      isMobile: touch,
    });
    const page = await context.newPage();
    try {
      for (const fixtureName of ['diagnostics', 'tab-indents', 'long-document', 'read-only']) {
        await page.goto(fixtureRoute('code-editor', { fixtureName }), { waitUntil: 'load' });
        await page.locator('.cinder-code-editor .cm-editor .cm-line').first().waitFor();
        // The page as it was before the editor loaded: the same field, showing its textarea.
        const boxes = await page.evaluate(async () => {
          await document.fonts.ready;
          const host = document.querySelector<HTMLElement>('.cinder-code-editor__editor')!;
          const textarea = document.querySelector('textarea')!;
          const frame = document.querySelector<HTMLElement>('.cinder-code-editor__input')!;
          const line = host.querySelector<HTMLElement>('.cm-line')!;
          const lineStyle = getComputedStyle(line);
          const loaded = {
            height: frame.getBoundingClientRect().height,
            textStart:
              line.getBoundingClientRect().left +
              Number.parseFloat(lineStyle.paddingLeft) +
              Number.parseFloat(lineStyle.borderLeftWidth),
            fontSize: getComputedStyle(line).fontSize,
          };
          // Diagnostics are drawn under their lines once loaded, so compare without them.
          const messages = [...host.querySelectorAll('[class*="__problem"]')].reduce(
            (total, element) => total + element.getBoundingClientRect().height,
            0,
          );
          host.style.display = 'none';
          textarea.hidden = false;
          const style = getComputedStyle(textarea);
          return {
            loaded: { ...loaded, height: loaded.height - messages },
            before: {
              height: frame.getBoundingClientRect().height,
              textStart:
                textarea.getBoundingClientRect().left + Number.parseFloat(style.paddingLeft),
              fontSize: style.fontSize,
            },
          };
        });
        expect(boxes.before.fontSize, fixtureName).toBe(boxes.loaded.fontSize);
        if (touch) expect(Number.parseFloat(boxes.loaded.fontSize)).toBeGreaterThanOrEqual(16);
        expect(
          Math.abs(boxes.before.textStart - boxes.loaded.textStart),
          `${fixtureName} text start ${JSON.stringify(boxes)}`,
        ).toBeLessThanOrEqual(2);
        // A diagnostics fixture wraps the same but its marked lines take no extra height here.
        expect(
          Math.abs(boxes.before.height - boxes.loaded.height),
          `${fixtureName} height ${JSON.stringify(boxes)}`,
        ).toBeLessThanOrEqual(2);
      }
    } finally {
      await context.close();
    }
  });
}

test('a disabled editor is left out of a submit after it loads', async ({ browser }) => {
  const page = await visitEditor(browser, 'disabled');
  try {
    await page.route('**/submitted?*', (route) =>
      route.fulfill({ status: 200, contentType: 'text/html', body: '<p>Saved</p>' }),
    );
    await page.locator('textarea').evaluate((textarea) => {
      const form = document.createElement('form');
      form.action = '/submitted';
      // A field that is posted, so the address proves the form was sent.
      form.innerHTML = '<input type="hidden" name="control" value="sent" />';
      const field = textarea.closest('.cinder-code-editor')!;
      field.parentElement!.insertBefore(form, field);
      form.append(field);
      form.requestSubmit();
    });
    await page.waitForURL(/\/submitted\?/u);
    expect([...new URL(page.url()).searchParams]).toEqual([['control', 'sent']]);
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
          const name = `${fixtureName}-${theme}-${width}`;
          const path = testInfo.outputPath(`${name}.png`);
          await page.screenshot({ path, fullPage: true, animations: 'disabled' });
          await testInfo.attach(name, { path, contentType: 'image/png' });
        } finally {
          await page.context().close();
        }
      }
    });
  }
}
