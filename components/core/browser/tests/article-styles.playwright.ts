/// <reference lib="dom" />
/**
 * COR-3483: `.cinder-article` on server HTML with Cinder's stylesheets: no component script and no
 * hydration.
 */
import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import { expect, test, type Page } from '@playwright/test';

import {
  openServerRenderedPage,
  renderServerPage,
  type ServerRenderedPage,
} from '../../../examples/browser/fixture-support/scripts/server-rendered-page.ts';

const SOURCE = new URL('./server-rendered/article-styles.svelte', import.meta.url).pathname;
let rendered: ServerRenderedPage;

test.use({ javaScriptEnabled: false });

test.beforeAll(async () => {
  rendered = await renderServerPage(SOURCE);
});

async function open(page: Page, width: number): Promise<void> {
  await resizeAndSettle(page, { width, height: 900 });
  await openServerRenderedPage(page, rendered, { path: '/server-rendered/article-styles' });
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

test('a block equation is centered on the text, and a caption sits under its picture', async ({
  page,
}) => {
  await open(page, 1280);
  const layout = page.getByTestId('layout');
  const right = (selector: string) =>
    layout
      .locator(selector)
      .first()
      .evaluate((element) => element.getBoundingClientRect().right);
  expect(await right(':scope > math')).toBeCloseTo(await right(':scope > p'), 0);
  expect(
    await layout
      .locator('figcaption')
      .first()
      .evaluate((element) => getComputedStyle(element).marginBlockStart),
  ).toBe('8px');
});

test('a picture is never scaled up, and a large one shrinks to fit', async ({ page }) => {
  await open(page, 1280);
  const size = (testId: string) =>
    page.getByTestId(testId).evaluate((element) => {
      const { width, height } = element.getBoundingClientRect();
      return { width: Math.round(width), height: Math.round(height) };
    });
  expect(await size('small')).toEqual({ width: 200, height: 100 });
  // The author's own width is kept.
  expect(await size('sized')).toEqual({ width: 120, height: 60 });
  const column = await page
    .getByTestId('large')
    .evaluate((element) => Math.round(element.parentElement!.getBoundingClientRect().width));
  expect(column).toBeLessThan(2400);
  expect(await size('large')).toEqual({ width: column, height: Math.round(column / 2) });
});

// A table is as wide as its cells: a block that scrolls cannot also be stretched.
test('code blocks end at the same edge', async ({ page }) => {
  await open(page, 1280);
  const layout = page.getByTestId('layout');
  const edges: number[] = [];
  for (const selector of [':scope > pre', ':scope > .cinder-code-block']) {
    edges.push(
      await layout
        .locator(selector)
        .evaluate((element) => Math.round(element.getBoundingClientRect().right)),
    );
  }
  expect(new Set(edges).size).toBe(1);
});

for (const direction of ['ltr', 'rtl']) {
  test(`a wrapped task item keeps its indent, ${direction}`, async ({ page }) => {
    await open(page, 390);
    await page.evaluate((value) => document.documentElement.setAttribute('dir', value), direction);
    const item = page.getByTestId('layout').locator('li.task-list-item');
    const { lines, intruding, starts } = await item.evaluate((element) => {
      const box = element.querySelector('input')!.getBoundingClientRect();
      // Text nodes only: a range over the whole item would also report the checkbox itself.
      const text: DOMRect[] = [];
      // Where each line starts, from its words, so that a space left before the first word
      // counts. A line that opens with inline code starts at the code's edge, not at its text.
      const parts = [...element.querySelectorAll('code')].flatMap((code) => [
        ...code.getClientRects(),
      ]);
      const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const range = document.createRange();
        range.selectNodeContents(node);
        if (!node.textContent?.trim()) continue;
        text.push(...[...range.getClientRects()].filter((rect) => rect.width > 0));
        for (const word of node.textContent.matchAll(/\S+/g)) {
          range.setStart(node, word.index);
          range.setEnd(node, word.index + word[0].length);
          parts.push(...[...range.getClientRects()].filter((rect) => rect.width > 0));
        }
      }
      const rtl = getComputedStyle(element).direction === 'rtl';
      const firstOfLine: DOMRect[] = [];
      for (const part of parts.toSorted((a, b) => a.top + a.bottom - (b.top + b.bottom))) {
        const line = firstOfLine.at(-1);
        const middle = (part.top + part.bottom) / 2;
        if (!line || middle > line.bottom) firstOfLine.push(part);
        else if (rtl ? part.right > line.right : part.left < line.left) {
          firstOfLine[firstOfLine.length - 1] = part;
        }
      }
      return {
        starts: firstOfLine.map((rect) => (rtl ? rect.right : rect.left)),
        lines: new Set(text.map((rect) => Math.round(rect.top))).size,
        intruding: text.filter((rect) =>
          rtl ? rect.right > box.left + 1 : rect.left < box.right - 1,
        ).length,
      };
    });
    expect(lines).toBeGreaterThan(1);
    expect(intruding).toBe(0);
    expect(starts.length).toBeGreaterThan(1);
    expect(Math.max(...starts) - Math.min(...starts)).toBeLessThan(1);
  });
}

test('table headers and right-aligned values stay on one line', async ({ page }) => {
  await open(page, 390);
  const cells = page.getByTestId('layout').locator(':scope > table :is(th, td[align="right"])');
  expect(
    await cells.evaluateAll((elements) =>
      elements.map((element) => getComputedStyle(element).whiteSpace),
    ),
  ).toEqual(Array.from({ length: 5 }, () => 'nowrap'));
});

test('code blocks keep an edge in forced colors', async ({ page }) => {
  await page.emulateMedia({ forcedColors: 'active' });
  await open(page, 834);
  const layout = page.getByTestId('layout');
  for (const selector of [':scope > pre', ':scope > .cinder-code-block']) {
    expect(
      await layout.locator(selector).evaluate((element) => getComputedStyle(element).outlineStyle),
    ).toBe('solid');
  }
});

test('custom Markdown node content with a Cinder class is styled as Markdown', async ({ page }) => {
  await open(page, 834);
  const paragraphs = page.getByTestId('custom-node').locator('p');
  expect(
    await paragraphs.evaluateAll((elements) =>
      elements.map((element) => getComputedStyle(element).marginBlockEnd),
    ),
  ).toEqual(['12px', '0px']);
});

test('a plain code block stays left to right on a right-to-left page', async ({ page }) => {
  await open(page, 834);
  await page.evaluate(() => document.documentElement.setAttribute('dir', 'rtl'));
  const block = page.getByTestId('article').locator(':scope > pre');
  expect(await block.evaluate((element) => getComputedStyle(element).direction)).toBe('ltr');
});
