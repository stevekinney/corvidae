/// <reference lib="dom" />
/**
 * COR-3470, COR-3481: CodeBlock's highlighted states, its filename header and its highlighted
 * lines, hydrated and as server HTML that is never hydrated.
 * happy-dom performs no layout and paints no color, so the theme surface is measured here. Every
 * state is kept as a full-page image in both themes, beside the sweep's captures so CI uploads it
 * from a passing run too, and attached to the report.
 */
import { renderSvelteOnServer } from '@lostgradient/testing';
import { FIXTURE_ORIGIN } from '@lostgradient/testing/browser/fixture-port';
import { fixtureRoute } from '@lostgradient/testing/playwright/overlay-fixture';
import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import { expect, test, type Page, type TestInfo } from '@playwright/test';
import { resolve } from 'node:path';

// The server render is a child process that compiles Svelte for development unless NODE_ENV says
// otherwise, and a mix of development and production output cannot render.
process.env['NODE_ENV'] ??= 'test';

const source = resolve(
  import.meta.dirname,
  '../../src/components/code-block/code-block-surface.fixture.svelte',
);

// Not `CINDER_VISUAL_CAPTURE_DIRECTORY`: the visual renderer points that elsewhere and refuses an
// image its inventory does not list. These are for people to look at and are compared with nothing.
const images =
  'components/examples/browser/fixture-support/test-results/fixture-screenshots/code-block';

const nightOwlBackground = 'rgb(1, 22, 39)';

function collectConsoleErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error' || message.type() === 'warning') errors.push(message.text());
  });
  page.on('pageerror', (error) => errors.push(error.message));
  return errors;
}

async function open(page: Page, theme: 'light' | 'dark', width: number): Promise<void> {
  await page.addInitScript(
    (chosen) => localStorage.setItem('browser-fixture-theme', chosen),
    theme,
  );
  await resizeAndSettle(page, { width, height: 900 });
  await page.goto(fixtureRoute('code-block', { fixtureName: 'surface' }), { waitUntil: 'load' });
  await page.locator('.cinder-code-block pre.shiki').first().waitFor({ state: 'visible' });
  await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
}

/** Replaces the open page with the fixture's server HTML, its styles and no script at all. */
async function showUnhydrated(page: Page, body: string): Promise<void> {
  const shell = await page.evaluate(() => ({
    attributes: [...document.documentElement.attributes]
      .map((attribute) => `${attribute.name}="${attribute.value.replaceAll('"', '&quot;')}"`)
      .join(' '),
    styles: [...document.styleSheets]
      .flatMap((sheet) => [...sheet.cssRules].map((rule) => rule.cssText))
      .join('\n'),
  }));
  const url = new URL('/code-block-unhydrated', FIXTURE_ORIGIN).href;
  await page.route(url, (route) =>
    route.fulfill({
      status: 200,
      contentType: 'text/html; charset=utf-8',
      body: `<!doctype html><html ${shell.attributes}><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${shell.styles}</style></head><body><div id="app">${body}</div></body></html>`,
    }),
  );
  await page.goto(url, { waitUntil: 'load' });
}

async function expectThemeSurface(page: Page): Promise<void> {
  for (const testId of ['theme-highlighter', 'theme-highlighted-html', 'theme-scrolling']) {
    const backgrounds = await page
      .getByTestId(testId)
      .evaluate((host) =>
        ['.cinder-code-block', '.cinder-code-block__viewport', 'pre.shiki'].map(
          (selector) => getComputedStyle(host.querySelector(selector)!).backgroundColor,
        ),
      );
    expect(backgrounds, testId).toEqual([
      nightOwlBackground,
      nightOwlBackground,
      nightOwlBackground,
    ]);
  }
  const fallback = await page
    .getByTestId('default-highlighted-html')
    .locator('.cinder-code-block')
    .evaluate((block) => getComputedStyle(block).backgroundColor);
  expect(fallback).not.toBe(nightOwlBackground);
}

/**
 * A long filename keeps its end inside the header, and a highlighted line's background reaches the
 * far end of the code that scrolls, with its bar at its start.
 */
async function expectFilenameAndHighlightedLines(page: Page): Promise<void> {
  const header = await page.getByTestId('default-long-filename').evaluate((host) => {
    const end = host.querySelector('.cinder-code-block__filename-end')!;
    const stem = host.querySelector('.cinder-code-block__filename-stem')!;
    const meta = host.querySelector('.cinder-code-block__meta')!;
    return {
      endRight: end.getBoundingClientRect().right,
      endWidth: end.scrollWidth - end.clientWidth,
      metaRight: meta.getBoundingClientRect().right,
      stemCut: stem.scrollWidth > stem.clientWidth,
    };
  });
  expect(header.endWidth).toBeLessThanOrEqual(0);
  expect(header.endRight).toBeLessThanOrEqual(header.metaRight);
  if (page.viewportSize()!.width === 320) expect(header.stemCut).toBe(true);

  const line = await page.getByTestId('theme-scrolling').evaluate((host) => {
    const viewport = host.querySelector('.cinder-code-block__viewport')!;
    const marked = host.querySelector('.cinder-code-block__line--highlighted')!;
    return {
      lineWidth: marked.getBoundingClientRect().width,
      scrollWidth: viewport.scrollWidth,
      bar: getComputedStyle(marked, '::after').width,
      background: getComputedStyle(marked).backgroundColor,
    };
  });
  expect(line.lineWidth).toBeGreaterThanOrEqual(line.scrollWidth - 1);
  expect(line.bar).toBe('3px');
  expect(line.background).not.toBe('rgba(0, 0, 0, 0)');

  // The bar is at the line's start in both directions.
  const edges = await page.getByTestId('theme-scrolling').evaluate((host) => {
    const marked = host.querySelector('.cinder-code-block__line--highlighted')!;
    const block = host.querySelector('.cinder-code-block')!;
    const bar = () => {
      const style = getComputedStyle(marked, '::after');
      return [style.left, style.right];
    };
    // Right-to-left text in English, then a left-to-right block on an Arabic page.
    block.setAttribute('dir', 'rtl');
    block.setAttribute('lang', 'en');
    const rightToLeft = bar();
    const root = document.documentElement;
    const [dir, lang] = [root.getAttribute('dir'), root.lang];
    root.setAttribute('dir', 'rtl');
    root.lang = 'ar';
    block.setAttribute('dir', 'ltr');
    block.removeAttribute('lang');
    const onArabicPage = bar();
    block.removeAttribute('dir');
    if (dir === null) root.removeAttribute('dir');
    else root.setAttribute('dir', dir);
    root.lang = lang;
    return { rightToLeft, onArabicPage };
  });
  expect(edges.rightToLeft[1]).toBe('0px');
  expect(edges.rightToLeft[0]).not.toBe('0px');
  expect(edges.onArabicPage[0]).toBe('0px');
  expect(edges.onArabicPage[1]).not.toBe('0px');

  // A line that is both highlighted and toned keeps its tone's tint.
  for (const testId of ['theme-highlighter', 'default-highlighted-html']) {
    const [highlightedOnly, toned] = await page.getByTestId(testId).evaluate((host) => {
      const marked = [...host.querySelectorAll('.cinder-code-block__line--highlighted')];
      const plain = marked.find((row) => !/--(danger|warning|info)/.test(row.className));
      const warned = marked.find((row) =>
        row.classList.contains('cinder-code-block__line--warning'),
      );
      return [plain, warned].map((row) => (row ? getComputedStyle(row).backgroundColor : ''));
    });
    expect(highlightedOnly, testId).toBeTruthy();
    expect(toned, testId).toBeTruthy();
    expect(toned, testId).not.toBe(highlightedOnly);
  }
}

async function capture(page: Page, testInfo: TestInfo, name: string): Promise<void> {
  await page.evaluate(async () => {
    await document.fonts.ready;
  });
  // `rootDir` is the repository: the config's `testDir`.
  const path = resolve(testInfo.config.rootDir, images, `${name}.png`);
  await page.screenshot({ path, fullPage: true, animations: 'disabled' });
  await testInfo.attach(name, { path, contentType: 'image/png' });
}

let serverHtml: string;

test.beforeAll(async () => {
  serverHtml = await renderSvelteOnServer(source);
});

for (const theme of ['light', 'dark'] as const) {
  for (const width of [320, 1280]) {
    test(`code block surfaces hydrated in ${theme} at ${width}px`, async ({ page }, testInfo) => {
      const errors = collectConsoleErrors(page);
      await open(page, theme, width);

      await expectThemeSurface(page);
      await expectFilenameAndHighlightedLines(page);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
        width,
      );
      await capture(page, testInfo, `surface-${theme}-${width}`);
      expect(errors).toEqual([]);
    });

    test(`code block surfaces unhydrated in ${theme} at ${width}px`, async ({ page }, testInfo) => {
      await open(page, theme, width);
      await showUnhydrated(page, serverHtml);

      await expect(page.locator('script')).toHaveCount(0);
      await expect(page.locator('.cinder-code-block__line')).not.toHaveCount(0);
      await expectThemeSurface(page);
      await expectFilenameAndHighlightedLines(page);
      await capture(page, testInfo, `unhydrated-${theme}-${width}`);
    });
  }
}
