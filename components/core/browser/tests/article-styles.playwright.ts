/// <reference lib="dom" />
/**
 * COR-3483: `.cinder-article` on server HTML with Cinder's published stylesheet and nothing else: no
 * component script and no hydration.
 */
import { renderSvelteOnServer } from '@lostgradient/testing';
import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import { expect, test, type Page } from '@playwright/test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

// The server render is a child process that compiles Svelte for development unless NODE_ENV says
// otherwise, and a mix of development and production output cannot render.
process.env['NODE_ENV'] ??= 'test';

const source = new URL('./server-rendered/article-styles.svelte', import.meta.url).pathname;
const stylesheet = resolve(import.meta.dirname, '../../src/styles/all.css');

let directory: string;
let document_: string;

test.beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'cinder-article-'));
  const built = await Bun.build({ entrypoints: [stylesheet], outdir: directory });
  if (!built.success) throw new AggregateError(built.logs, 'The stylesheet did not build.');
  const css = await Bun.file(join(directory, 'all.css')).text();
  const body = await renderSvelteOnServer(source, {});
  document_ = `<!doctype html><html data-theme="light"><head><meta charset="utf-8"><style>${css}</style></head><body>${body}</body></html>`;
});

test.afterAll(async () => {
  await rm(directory, { recursive: true, force: true });
});

async function open(page: Page, width: number): Promise<void> {
  await resizeAndSettle(page, { width, height: 900 });
  await page.setContent(document_, { waitUntil: 'load' });
}

/** What AC3 compares, for every element of each component in a container. */
async function componentStyles(page: Page, container: string) {
  return page.getByTestId(container).evaluate((root) =>
    [...root.children].map((component) =>
      [component, ...component.querySelectorAll('*')].map((element) => {
        const style = getComputedStyle(element);
        return {
          element: `${element.localName}.${element.getAttribute('class') ?? ''}`,
          fontSize: style.fontSize,
          lineHeight: style.lineHeight,
          color: style.color,
          padding: style.padding,
          margin: style.margin,
          gap: style.gap,
          width: Math.round(element.getBoundingClientRect().width),
        };
      }),
    ),
  );
}

test('components inside an article keep the type, color and spacing they have outside it', async ({
  page,
}) => {
  await open(page, 1280);
  const outside = await componentStyles(page, 'outside');
  expect(outside).toHaveLength(7);
  const inside = await componentStyles(page, 'inside');
  expect(inside).toEqual(outside);
});

test('text keeps one measure in the reading roles while tables and code pass it', async ({
  page,
}) => {
  await open(page, 1280);
  const article = page.getByTestId('article');
  const paragraph = article.locator('p[data-measured]');
  await expect(paragraph).toHaveCSS('font-size', '18px');
  await expect(paragraph).toHaveCSS('line-height', '29.7px');
  await expect(article.locator('h1')).toHaveCSS('font-size', '36px');

  const widths = await article.evaluate((root) => {
    const width = (selector: string): number =>
      root.querySelector(`:scope > ${selector}`)!.getBoundingClientRect().width;
    // 52ch of the article's own font, which is what the measure resolves to.
    const probe = document.createElement('div');
    probe.style.inlineSize = 'var(--cinder-reading-measure)';
    root.append(probe);
    const measure = probe.getBoundingClientRect().width;
    probe.remove();
    return {
      measure,
      text: ['h1', 'p[data-measured]', 'blockquote', 'ul'].map(width),
      wide: ['table', 'pre', '.cinder-code-block'].map(width),
    };
  });
  for (const text of widths.text) expect(text).toBeCloseTo(widths.measure, 0);
  for (const wide of widths.wide) expect(wide).toBeGreaterThan(widths.measure);

  // Markdown inside an article, and inside a card in one, stays application-sized and unmeasured.
  for (const markdown of await article.locator('.cinder-markdown p').all()) {
    await expect(markdown).toHaveCSS('font-size', '14px');
    await expect(markdown).toHaveCSS('max-width', 'none');
    await expect(markdown).toHaveCSS('margin-bottom', '0px');
  }
});

test('at 390px a wide table and a long code line scroll inside the article', async ({ page }) => {
  await open(page, 390);
  const article = page.getByTestId('article');
  for (const selector of [
    ':scope > table',
    ':scope > pre',
    ':scope > .cinder-code-block .cinder-code-block__viewport',
  ]) {
    const scroller = article.locator(selector);
    expect(
      await scroller.evaluate((element) => element.scrollWidth - element.clientWidth),
    ).toBeGreaterThan(0);
  }
  // The comparison containers above have a fixed width, so the article is measured on its own.
  await page.evaluate(() => {
    for (const container of document.querySelectorAll(
      '[data-testid="outside"], [data-testid="inside"]',
    )) {
      container.remove();
    }
  });
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    ),
  ).toBeLessThanOrEqual(0);
});

test('a plain code block stays left to right on a right-to-left page', async ({ page }) => {
  await open(page, 834);
  await page.evaluate(() => document.documentElement.setAttribute('dir', 'rtl'));
  const block = page.getByTestId('article').locator(':scope > pre');
  expect(await block.evaluate((element) => getComputedStyle(element).direction)).toBe('ltr');
});
