/// <reference lib="dom" />
/**
 * COR-3482: `@lostgradient/cinder/enhance` on server HTML, on a page with no Svelte runtime and a
 * `script-src 'self'; style-src 'self'` policy. A real parser, a real layout, a real clipboard and
 * a real canvas are the parts happy-dom cannot answer for.
 */
import { renderSvelteOnServer } from '@lostgradient/testing';
import { FIXTURE_ORIGIN } from '@lostgradient/testing/browser/fixture-port';
import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import { expect, test, type Page } from '@playwright/test';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';

import { buildEnhancePage } from '../../../examples/browser/fixture-support/scripts/enhance-page.ts';
import { casesOf, parserSources, sources } from '../../src/enhance/enhance-cases.test-support.ts';
import type { FixtureBlock } from '../../src/enhance/enhance.fixture.svelte';

// The server render is a child process that compiles Svelte for development unless NODE_ENV says
// otherwise, and a mix of development and production output cannot render.
process.env['NODE_ENV'] ??= 'test';

const source = resolve(import.meta.dirname, '../../src/enhance/enhance.fixture.svelte');
const images =
  'components/examples/browser/fixture-support/test-results/fixture-screenshots/enhance';
const policy = "script-src 'self'; style-src 'self'";

const sample = [
  "import { readFile } from 'node:fs/promises';",
  '',
  'export async function total(path: string): Promise<number> {',
  "\tconst text = await readFile(path, 'utf8');",
  "\treturn text.split('\\n').map(Number).reduce((sum, value) => sum + value, 0);",
  '}',
].join('\n');

const blocks: FixtureBlock[] = [
  {
    code: sample,
    drawn: 'highlighter',
    filename: 'src/totals.ts',
    lineNumbers: true,
    highlightLine: true,
    annotate: true,
  },
  { code: sample, drawn: 'highlightedHtml' },
  { code: 'bun add @lostgradient/cinder', wrap: true },
  { code: 'const a = 1;', lineNumbers: true, annotate: true },
  // No header, so Copy floats over the code's first line.
  { code: 'bun test', language: false },
  { code: `run ${'--flag value '.repeat(40)}`, wrap: true, language: false },
  // A language label floats beside Copy.
  { code: `run ${'--flag value '.repeat(40)}`, copyFloating: true },
  { code: `run ${'--flag value '.repeat(40)}`, wrap: true, copyFloating: true },
  { code: 'bun add --dev @lostgradient/cinder @lostgradient/chat', wrap: true, copyFloating: true },
];
const props = { blocks, tables: true, detailed: true };
/** The widths the code must not move at. */
const widths = [320, 600, 1280] as const;
/** Copy and the image copy on each block, and Copy on the visible table. */
const controls = blocks.length * 2 + 1;

const cases = casesOf({ ...sources, ...parserSources });

let directory: string;
let pageHtml: string;
let matrixHtml: string;

test.beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'cinder-enhance-'));
  await buildEnhancePage(directory, source);
  [pageHtml, matrixHtml] = await Promise.all([
    renderSvelteOnServer(source, props),
    renderSvelteOnServer(source, { blocks: cases.map((entry) => entry.block) }),
  ]);
});

test.afterAll(async () => {
  await rm(directory, { recursive: true, force: true });
});

type Options = { body?: string; theme?: 'light' | 'dark'; strict?: boolean; dir?: 'ltr' | 'rtl' };
type Harness = {
  enhance: () => () => void;
  hydrateFixture: (props: unknown) => void;
  violations: string[];
};

/** Serves the server HTML with its stylesheet and the built modules, and nothing else. */
async function open(
  page: Page,
  { body = pageHtml, theme = 'light', strict = true, dir = 'ltr' }: Options = {},
) {
  const requested: string[] = [];
  await page.addInitScript(() => {
    const violations: string[] = [];
    Object.assign(window, { violations });
    document.addEventListener('securitypolicyviolation', (event) => {
      violations.push(event.effectiveDirective);
    });
  });
  await page.route(`${FIXTURE_ORIGIN}/enhance/**`, async (route) => {
    const name = basename(new URL(route.request().url()).pathname);
    requested.push(name);
    if (name === 'page') {
      await route.fulfill({
        contentType: 'text/html; charset=utf-8',
        headers: strict ? { 'content-security-policy': policy } : {},
        body: `<!doctype html><html lang="en" dir="${dir}" data-theme="${theme}"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="all.css"><script type="module" src="boot.js"></script></head><body><div id="app">${body}</div></body></html>`,
      });
      return;
    }
    const folder = name.endsWith('.css') ? 'styles' : 'scripts';
    await route.fulfill({
      contentType: name.endsWith('.css') ? 'text/css' : 'text/javascript',
      body: await Bun.file(join(directory, folder, name)).text(),
    });
  });
  await page.goto(`${FIXTURE_ORIGIN}/enhance/page`, { waitUntil: 'load' });
  return requested;
}

const enhance = async (page: Page, expected: number): Promise<void> => {
  await page.evaluate(() => {
    (window as unknown as Harness).enhance();
  });
  await expect(page.locator('button[data-cinder-enhance]')).toHaveCount(expected);
};

const violations = (page: Page): Promise<string[]> =>
  page.evaluate(() => [...(window as unknown as Harness).violations]);

/**
 * Where every run of each block's code sits. A line that wraps at another word can leave the first
 * character and the block's height alone, so only all of the runs will do.
 */
const codePositions = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll('.cinder-code-block__viewport code')].map((code) => {
      const range = document.createRange();
      range.selectNodeContents(code);
      return [...range.getClientRects()].map((box) =>
        [box.left, box.top + window.scrollY, box.width, box.height].map(Math.round),
      );
    }),
  );

/** The floating labels and buttons that sit on top of code. */
const coveredCode = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll('.cinder-code-block--floating-meta')].flatMap((block) => {
      const code = block.querySelector('code')!;
      const frame = block.querySelector('.cinder-code-block__viewport')!.getBoundingClientRect();
      // The text's own boxes: an element's box can be the whole width of the block.
      const walker = document.createTreeWalker(code, NodeFilter.SHOW_TEXT);
      const range = document.createRange();
      const runs: DOMRect[] = [];
      while (walker.nextNode()) {
        if (!walker.currentNode.textContent?.trim()) continue;
        range.selectNodeContents(walker.currentNode);
        runs.push(...range.getClientRects());
      }
      return [...block.querySelectorAll('.cinder-code-block__language, button')]
        .filter((control) => {
          const box = control.getBoundingClientRect();
          return runs.some(
            (run) =>
              Math.min(run.right, frame.right) > box.left + 1 &&
              Math.max(run.left, frame.left) < box.right - 1 &&
              run.bottom > box.top + 1 &&
              run.top < box.bottom - 1,
          );
        })
        .map((control) => `${control.className}: ${code.textContent.slice(0, 20)}`);
    }),
  );

for (const width of widths) {
  test(`enhance moves no code at ${width}`, async ({ page }) => {
    await resizeAndSettle(page, { width, height: 900 });
    await open(page);
    const before = await codePositions(page);
    await enhance(page, controls);
    expect(await codePositions(page)).toEqual(before);
    expect(await coveredCode(page)).toEqual([]);
  });
}

test('adds its controls without Svelte and under the policy', async ({ context, page }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const requested = await open(page);

  await expect(page.locator('button.cinder-copy-button')).toHaveCount(0);
  await expect(page.locator('.cinder-code-block__copy-slot')).toHaveCount(blocks.length);
  // The server HTML's own style attributes are refused as it is parsed. Nothing after that may be.
  const parsed = await violations(page);
  expect(parsed.filter((directive) => directive !== 'style-src-attr')).toEqual([]);

  await enhance(page, controls);
  expect(requested.filter((name) => /svelte|hydrate/.test(name))).toEqual([]);

  const code = page.locator('button[data-cinder-enhance="code"]').first();
  await code.click();
  await expect(code.locator('xpath=following-sibling::*[1]')).toHaveText('Code copied');
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(sample);

  const table = page.locator('button[data-cinder-enhance="table"]');
  await table.click();
  await expect(table.locator('xpath=following-sibling::*[1]')).toHaveText('Copied');
  const item = await page.evaluate(async () => {
    const [first] = await navigator.clipboard.read();
    const read = async (type: string) => {
      const blob = await first!.getType(type);
      return blob.text();
    };
    return { markdown: await read('text/plain'), html: await read('text/html') };
  });
  expect(item.markdown).toContain('| Name | Role |\n| --- | --- |\n| Ada Engineer | one two |');
  expect(item.html).toContain('<td>Ada<br>Engineer</td><td>one<br>two</td>');

  const image = page.locator('button[data-cinder-enhance="image"]').first();
  await image.click();
  await expect(image.locator('xpath=following-sibling::*[1]')).toHaveText('Copied');
  expect(await violations(page)).toEqual(parsed);
  expect(errors).toEqual([]);
});

test('copies every source exactly from markup a browser parsed', async ({ page }) => {
  await open(page, { body: matrixHtml, strict: false });
  await page.evaluate(() => {
    const written: string[] = [];
    Object.assign(window, { written });
    navigator.clipboard.writeText = async (text: string) => {
      written.push(text);
    };
  });
  await enhance(page, cases.length * 2);
  await page.evaluate(() => {
    for (const button of document.querySelectorAll<HTMLButtonElement>(
      'button[data-cinder-enhance="code"]',
    )) {
      button.click();
    }
  });
  await page.waitForFunction(
    (count) => (window as unknown as { written: string[] }).written.length === count,
    cases.length,
  );
  const written = await page.evaluate(() => (window as unknown as { written: string[] }).written);

  expect(Object.fromEntries(cases.map((entry, index) => [entry.name, written[index]]))).toEqual(
    Object.fromEntries(cases.map((entry) => [entry.name, entry.block.code])),
  );
});

for (const width of widths) {
  test(`hydration fills each place without a warning or a move at ${width}`, async ({ page }) => {
    const messages: string[] = [];
    page.on('console', (message) => {
      if (message.type() === 'error' || message.type() === 'warning') messages.push(message.text());
    });
    page.on('pageerror', (error) => messages.push(error.message));
    await resizeAndSettle(page, { width, height: 900 });
    await open(page, { strict: false });
    await page.addScriptTag({ url: `${FIXTURE_ORIGIN}/enhance/hydrate.js`, type: 'module' });
    await page.waitForFunction(() => 'hydrateFixture' in window);
    const before = await codePositions(page);

    await page.evaluate((fixtureProps) => {
      (window as unknown as Harness).hydrateFixture(fixtureProps);
    }, props);

    await expect(page.locator('.cinder-code-block__copy-slot button')).toHaveCount(blocks.length);
    expect(await codePositions(page)).toEqual(before);
    expect(await coveredCode(page)).toEqual([]);
    expect(messages).toEqual([]);
  });
}

/** How a control's icon is drawn: its size and its color. */
const iconOf = (page: Page, selector: string) =>
  page
    .locator(selector)
    .first()
    .evaluate((button) => {
      const icon = button.querySelector('svg')!;
      return [Math.round(icon.getBoundingClientRect().width), getComputedStyle(icon).color];
    });

/** From the middle of a block's Copy to the middle of its picture button, in CSS pixels. */
const spacing = async (page: Page): Promise<number> => {
  const [first, second] = await Promise.all(
    ['code', 'image'].map((kind) =>
      page.locator(`button[data-cinder-enhance="${kind}"]`).first().boundingBox(),
    ),
  );
  return Math.round(second!.x + second!.width / 2 - (first!.x + first!.width / 2));
};

/** Records the states a reviewer looks at: the pair of controls, focus and the table's copy. */
const captureStates = async (page: Page, theme: string, pointer: 'mouse' | 'touch') => {
  await mkdir(images, { recursive: true });
  const header = page.locator('.cinder-code-block__meta').first();
  await header.screenshot({ path: join(images, `pair-${pointer}-${theme}.png`) });
  await page.keyboard.press('Tab');
  await page.locator('button[data-cinder-enhance="image"]').first().focus();
  await header.screenshot({ path: join(images, `focus-${pointer}-${theme}.png`) });
  await page.evaluate(() => {
    navigator.clipboard.write = async () => {};
  });
  const table = page.locator('button[data-cinder-enhance="table"]');
  await table.click();
  await expect(table.locator('xpath=following-sibling::*[1]')).toHaveText('Copied');
  // The bar with the head of its table, so the check can be read against it.
  const clip = await page.locator('.cinder-table-copy').evaluate((bar) => {
    const box = bar.getBoundingClientRect();
    return { x: box.x + window.scrollX, y: box.y + window.scrollY, width: box.width, height: 160 };
  });
  await page.screenshot({
    path: join(images, `table-copied-${pointer}-${theme}.png`),
    clip,
    fullPage: true,
  });
};

for (const theme of ['light', 'dark'] as const) {
  test(`the controls sit close and look alike under a mouse, ${theme}`, async ({ page }) => {
    await open(page, { theme, strict: false });
    await enhance(page, controls);
    // Two 24px buttons and the smallest gap between them.
    expect(await spacing(page)).toBe(28);
    expect(await iconOf(page, 'button[data-cinder-enhance="table"]')).toEqual(
      await iconOf(page, 'button[data-cinder-enhance="code"]'),
    );
    await captureStates(page, theme, 'mouse');
  });

  test.describe(`on a touch screen, ${theme}`, () => {
    test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } });

    test('the controls are a touch target apart', async ({ page }) => {
      await open(page, { theme, strict: false });
      expect(await page.evaluate(() => matchMedia('(any-pointer: coarse)').matches)).toBe(true);
      await enhance(page, controls);
      expect(await spacing(page)).toBe(44);
      await captureStates(page, theme, 'touch');
    });
  });

  for (const width of [320, 600] as const) {
    test(`a floating language block is kept for review, ${theme} at ${width}`, async ({ page }) => {
      await resizeAndSettle(page, { width, height: 900 });
      await open(page, { theme, strict: false });
      await mkdir(images, { recursive: true });
      const block = page.locator('.cinder-code-block').nth(blocks.length - 2);
      await block.screenshot({ path: join(images, `floating-server-${theme}-${width}.png`) });
      await enhance(page, controls);
      await block.screenshot({ path: join(images, `floating-enhanced-${theme}-${width}.png`) });
    });
  }
}

type Drawn = { text: string; left: number; right: number; width: number };

/** Records each run of text the picture draws, and hands the picture to the page. */
const watchPicture = (page: Page) =>
  page.evaluate(() => {
    const drawn: Drawn[] = [];
    Object.assign(window, { drawn });
    const fillText = CanvasRenderingContext2D.prototype.fillText;
    CanvasRenderingContext2D.prototype.fillText = function record(text, x, y) {
      const width = this.canvas.width / this.getTransform().a;
      const span = this.measureText(text).width;
      const left = this.textAlign === 'right' ? x - span : x;
      drawn.push({ text, left, right: left + span, width });
      fillText.call(this, text, x, y);
    };
    navigator.clipboard.write = async ([item]) => {
      const picture = await item!.getType('image/png');
      const reader = new FileReader();
      reader.addEventListener('load', () => {
        Object.assign(window, { picture: reader.result });
      });
      reader.readAsDataURL(picture);
    };
  });

/** Presses a block's picture button, saves what it wrote and checks its edges. */
async function takePicture(page: Page, index: number, name: string): Promise<Buffer> {
  await page.evaluate(() => {
    Object.assign(window, { picture: undefined });
    (window as unknown as { drawn: Drawn[] }).drawn.length = 0;
  });
  await page.locator('button[data-cinder-enhance="image"]').nth(index).click();
  await page.waitForFunction(() => Reflect.get(window, 'picture') !== undefined);
  const data = await page.evaluate(() => String(Reflect.get(window, 'picture')));
  const bytes = Buffer.from(data.split(',')[1]!, 'base64');
  await mkdir(images, { recursive: true });
  await Bun.write(join(images, name), bytes);
  // The last row of pixels is as fully painted as the one above it.
  const [last, above] = await page.evaluate(async (url) => {
    const response = await fetch(url);
    const bitmap = await createImageBitmap(await response.blob());
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const context = canvas.getContext('2d')!;
    context.drawImage(bitmap, 0, 0);
    const column = Math.floor(bitmap.width / 2);
    return [1, 2].map((up) =>
      [...context.getImageData(column, bitmap.height - up, 1, 1).data].join(),
    );
  }, data);
  expect(last).toBe(above);
  return bytes;
}

/** With no buttons drawn, a label that sat before them ends at the block's end padding. */
async function expectLabelAtTheEnd(page: Page): Promise<void> {
  const label = await page.evaluate(() =>
    (window as unknown as { drawn: Drawn[] }).drawn.find((run) => run.text === 'TYPESCRIPT'),
  );
  const padding = await page
    .locator('.cinder-code-block__meta')
    .first()
    .evaluate((meta) => Number.parseFloat(getComputedStyle(meta).paddingLeft));
  expect(Math.abs(label!.width - padding - label!.right)).toBeLessThanOrEqual(1);
}

for (const width of widths) {
  test(`right to left, controls stand at the inline end and move no code at ${width}`, async ({
    page,
  }) => {
    await resizeAndSettle(page, { width, height: 900 });
    await open(page, { dir: 'rtl' });
    const before = await codePositions(page);
    await enhance(page, controls);
    expect(await codePositions(page)).toEqual(before);
    expect(await coveredCode(page)).toEqual([]);
    const misplaced = await page.evaluate(
      () =>
        [...document.querySelectorAll('button[data-cinder-enhance]')].filter((button) => {
          const frame = button.closest('.cinder-code-block, .cinder-table-copy')!;
          const box = button.getBoundingClientRect();
          const around = frame.getBoundingClientRect();
          return box.x + box.width / 2 > around.x + around.width / 2;
        }).length,
    );
    expect(misplaced).toBe(0);
  });
}

/** Where the picture's text belongs: within it, with the header's two ends at the block's. */
const rightToLeftCases = [
  { name: 'in a right-to-left page', file: 'rtl', block: 'rtl', scrolled: 0 },
  { name: 'scrolled partway', file: 'rtl-partway', block: 'rtl', scrolled: 0.5 },
  {
    name: 'left to right inside a right-to-left page',
    file: 'rtl-page-ltr',
    block: 'ltr',
    scrolled: 0.5,
  },
] as const;

test.describe('the picture of a right-to-left block', () => {
  test.use({ deviceScaleFactor: 2 });

  for (const { name, file, block, scrolled } of rightToLeftCases) {
    test(`holds all of it, ${name}`, async ({ page }) => {
      await resizeAndSettle(page, { width: 320, height: 900 });
      await open(page, { dir: 'rtl', strict: false });
      await watchPicture(page);
      const first = page.locator('.cinder-code-block').first();
      await first.evaluate((element, direction) => element.setAttribute('dir', direction), block);
      await enhance(page, controls);
      const viewport = first.locator('.cinder-code-block__viewport');
      const size = await viewport.evaluate((element, fraction) => {
        const sign = getComputedStyle(element).direction === 'rtl' ? -1 : 1;
        element.scrollLeft = sign * fraction * (element.scrollWidth - element.clientWidth);
        return { scrollWidth: element.scrollWidth, clientWidth: element.clientWidth };
      }, scrolled);
      expect(size.scrollWidth).toBeGreaterThan(size.clientWidth);
      // How far the filename stands from the block's right edge, as the page shows it.
      const besideName = await first.evaluate((element) => {
        const range = document.createRange();
        range.selectNodeContents(element.querySelector('.cinder-code-block__filename')!);
        const ends = [...range.getClientRects()].map((box) => box.right);
        return element.getBoundingClientRect().right - Math.max(...ends);
      });
      // Where the label belongs, at the code's padding, and the highlighted line's bar.
      const shown = await first.evaluate((element) => {
        const around = element.getBoundingClientRect();
        const meta = element.querySelector('.cinder-code-block__meta')!;
        const line = element.querySelector('.cinder-code-block__line')!;
        const row = line.getBoundingClientRect();
        return {
          padding:
            meta.getBoundingClientRect().left -
            around.left +
            Number.parseFloat(getComputedStyle(meta).paddingLeft),
          row: row.top - around.top + row.height / 2,
          bar: getComputedStyle(line, '::after').backgroundColor,
        };
      });
      await first.screenshot({ path: join(images, `screen-${file}-320.png`) });
      const bytes = await takePicture(page, 0, `picture-${file}-320.png`);
      expect(bytes.readUInt32BE(16)).toBeGreaterThanOrEqual(size.scrollWidth * 2);
      const drawn = await page.evaluate(() => (window as unknown as { drawn: Drawn[] }).drawn);
      const full = drawn[0]!.width;
      expect(drawn.filter((run) => run.left < -0.5 || run.right > full + 0.5)).toEqual([]);
      // The code reaches both sides, so none of the picture is left blank.
      expect(Math.min(...drawn.map((run) => run.left))).toBeLessThanOrEqual(48);
      expect(Math.max(...drawn.map((run) => run.right))).toBeGreaterThanOrEqual(full - 48);
      const [atEdge, color] = await page.evaluate(
        async ({ data, row, bar, fromRight }) => {
          const picture = await createImageBitmap(new Blob([new Uint8Array(data)]));
          const canvas = new OffscreenCanvas(picture.width, picture.height);
          const context = canvas.getContext('2d')!;
          context.drawImage(picture, 0, 0);
          const x = fromRight ? picture.width - 5 : 4;
          const pixel = [...context.getImageData(x, Math.round(row * 2), 1, 1).data];
          context.fillStyle = bar;
          context.fillRect(0, 0, 1, 1);
          return [pixel, [...context.getImageData(0, 0, 1, 1).data]];
        },
        { data: [...bytes], row: shown.row, bar: shown.bar, fromRight: block === 'rtl' },
      );
      expect(atEdge).toEqual(color);
      const named = (text: string) => drawn.find((run) => run.text.includes(text))!;
      const label = named('TYPESCRIPT');
      // The first line's number stands where its line starts.
      const number = drawn.find((run) => run.text === '1')!;
      if (block === 'rtl') {
        expect(Math.abs(label.left - shown.padding)).toBeLessThanOrEqual(2);
        expect(named('note').right).toBeGreaterThan(full / 2);
        const end = drawn.find((run) => run.text.endsWith('.ts'))!;
        expect(Math.abs(full - end.right - besideName)).toBeLessThanOrEqual(2);
        expect(number.left).toBeGreaterThan(full - 48);
      } else {
        expect(Math.abs(full - label.right - shown.padding)).toBeLessThanOrEqual(2);
        expect(named('note').left).toBeLessThan(full / 2);
        expect(named('src').left).toBeLessThanOrEqual(24);
        expect(number.right).toBeLessThan(48);
      }
    });
  }
});

test.describe('the picture of a block', () => {
  test.use({ deviceScaleFactor: 2 });

  for (const theme of ['light', 'dark'] as const) {
    test(`of a scrolled block at 320 holds all of it, ${theme}`, async ({ page }) => {
      await resizeAndSettle(page, { width: 320, height: 900 });
      await open(page, { theme, strict: false });
      await watchPicture(page);
      await enhance(page, controls);
      const viewport = page.locator('.cinder-code-block__viewport').first();
      await viewport.evaluate((element) => {
        element.scrollLeft = element.scrollWidth;
      });
      await page
        .locator('.cinder-code-block')
        .first()
        .screenshot({ path: join(images, `screen-scrolled-320-${theme}.png`) });
      const bytes = await takePicture(page, 0, `picture-scrolled-320-${theme}.png`);
      const full = await viewport.evaluate((element) => element.scrollWidth);
      expect(bytes.readUInt32BE(16)).toBeGreaterThanOrEqual(full * 2);
      await expectLabelAtTheEnd(page);
    });
  }

  for (const theme of ['light', 'dark'] as const) {
    test(`is drawn at two pixels to each CSS pixel, ${theme}`, async ({ page }) => {
      await open(page, { theme, strict: false });
      await watchPicture(page);
      await enhance(page, controls);
      for (const [index] of blocks.entries()) {
        const bytes = await takePicture(page, index, `picture-${index}-${theme}.png`);
        const box = await page.locator('.cinder-code-block').nth(index).boundingBox();
        // The width and height are the first two fields of a PNG's header.
        expect(bytes.readUInt32BE(16)).toBeGreaterThanOrEqual(Math.floor(box!.width * 2));
        expect(bytes.readUInt32BE(20)).toBeGreaterThanOrEqual(Math.floor(box!.height * 2));
        await page
          .locator('.cinder-code-block')
          .nth(index)
          .screenshot({ path: join(images, `screen-${index}-${theme}.png`) });
      }
    });
  }
});

for (const theme of ['light', 'dark'] as const) {
  for (const width of [320, 1280] as const) {
    test(`is kept for review as served, enhanced and hydrated, ${theme} at ${width}`, async ({
      page,
    }) => {
      await resizeAndSettle(page, { width, height: 900 });
      await open(page, { theme, strict: false });
      await mkdir(images, { recursive: true });
      await page.screenshot({
        path: join(images, `page-server-${theme}-${width}.png`),
        fullPage: true,
      });
      await enhance(page, controls);
      await page.screenshot({
        path: join(images, `page-enhanced-${theme}-${width}.png`),
        fullPage: true,
      });
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - window.innerWidth,
      );
      expect(overflow).toBeLessThanOrEqual(0);

      // The same server HTML again, hydrated instead.
      await open(page, { theme, strict: false });
      await page.addScriptTag({ url: `${FIXTURE_ORIGIN}/enhance/hydrate.js`, type: 'module' });
      await page.waitForFunction(() => 'hydrateFixture' in window);
      await page.evaluate((fixtureProps) => {
        (window as unknown as Harness).hydrateFixture(fixtureProps);
      }, props);
      await expect(page.locator('.cinder-code-block__copy-slot button')).toHaveCount(blocks.length);
      await page.screenshot({
        path: join(images, `page-hydrated-${theme}-${width}.png`),
        fullPage: true,
      });
    });
  }
}

/** The pixels of a picture at device positions, and each stack of `fills` as the canvas paints it. */
const pixelsAt = (page: Page, bytes: Buffer, points: number[][], fills: string[][] = []) =>
  page.evaluate(
    async ({ data, points, fills }) => {
      const picture = await createImageBitmap(new Blob([new Uint8Array(data)]));
      const canvas = new OffscreenCanvas(picture.width, picture.height);
      const context = canvas.getContext('2d')!;
      context.drawImage(picture, 0, 0);
      const read = (x: number, y: number) => [...context.getImageData(x, y, 1, 1).data].join();
      const found = points.map(([x, y]) => read(Math.round(x!), Math.round(y!)));
      const painted = fills.map((stack) => {
        for (const fill of stack) {
          context.fillStyle = fill;
          context.fillRect(0, 0, 1, 1);
        }
        return read(0, 0);
      });
      return { width: picture.width, found, painted };
    },
    { data: [...bytes], points, fills },
  );

/** How many pixels of one picture differ from another of the same size. */
const differences = (page: Page, first: Buffer, second: Buffer) =>
  page.evaluate(
    async (files) => {
      const [one, two] = await Promise.all(
        files.map(async (data) => {
          const picture = await createImageBitmap(new Blob([new Uint8Array(data)]));
          const canvas = new OffscreenCanvas(picture.width, picture.height);
          const context = canvas.getContext('2d')!;
          context.drawImage(picture, 0, 0);
          return context.getImageData(0, 0, picture.width, picture.height);
        }),
      );
      if (one!.width !== two!.width || one!.height !== two!.height) return Infinity;
      const a = new Uint32Array(one!.data.buffer);
      const b = new Uint32Array(two!.data.buffer);
      return a.reduce((count, value, index) => count + (value === b[index] ? 0 : 1), 0);
    },
    [[...first], [...second]],
  );

/** A run of text on the page, from the block's left, right and top edges. */
const textOnScreen = (page: Page, block: number, selector: string, text: string) =>
  page
    .locator('.cinder-code-block')
    .nth(block)
    .evaluate(
      (element, { selector, text }) => {
        const walker = document.createTreeWalker(
          element.querySelector(selector)!,
          NodeFilter.SHOW_TEXT,
        );
        while (walker.nextNode()) {
          const node = walker.currentNode as Text;
          // The label is drawn in capitals from a source in lower case.
          const start = node.data.toLowerCase().indexOf(text.toLowerCase());
          if (start < 0) continue;
          const range = document.createRange();
          range.setStart(node, start);
          range.setEnd(node, start + text.length);
          const run = range.getBoundingClientRect();
          const around = element.getBoundingClientRect();
          return {
            left: run.left - around.left,
            right: around.right - run.right,
            top: run.top - around.top,
            bottom: run.bottom - around.top,
          };
        }
        throw new Error(`No ${text} on screen.`);
      },
      { selector, text },
    );

const drawnRun = async (page: Page, text: string): Promise<Drawn> => {
  const run = await page.evaluate(
    (wanted) =>
      (window as unknown as { drawn: Drawn[] }).drawn.find((drawn) => drawn.text === wanted),
    text,
  );
  expect(run, `${text} is drawn`).toBeDefined();
  return run!;
};

test.describe('the picture shows what the block shows', () => {
  test.use({ deviceScaleFactor: 2 });

  for (const theme of ['light', 'dark'] as const) {
    for (const dir of ['ltr', 'rtl'] as const) {
      test(`a label with no filename stays at the start, ${theme} ${dir}`, async ({ page }) => {
        await open(page, { theme, dir, strict: false });
        await watchPicture(page);
        await enhance(page, controls);
        const screen = await textOnScreen(page, 1, '.cinder-code-block__language', 'TYPESCRIPT');
        const block = page.locator('.cinder-code-block').nth(1);
        await block.screenshot({ path: join(images, `screen-label-${dir}-${theme}.png`) });
        await takePicture(page, 1, `picture-label-${dir}-${theme}.png`);
        const label = await drawnRun(page, 'TYPESCRIPT');
        expect(Math.abs(label.left - screen.left)).toBeLessThanOrEqual(1);
      });

      test(`a floating label is there to see, ${theme} ${dir}`, async ({ page }) => {
        await open(page, { theme, dir, strict: false });
        await watchPicture(page);
        await enhance(page, controls);
        // The floating labels: beside a scrolling block, and over two that wrap.
        for (const index of [6, 7, 8]) {
          const block = page.locator('.cinder-code-block').nth(index);
          const screen = await textOnScreen(
            page,
            index,
            '.cinder-code-block__language',
            'TYPESCRIPT',
          );
          const inset = await block
            .locator('.cinder-code-block__meta')
            .evaluate((meta) => Number.parseFloat(getComputedStyle(meta).paddingLeft));
          const name = `floating-${index}-${dir}-${theme}.png`;
          await block.screenshot({ path: join(images, `screen-${name}`) });
          const bytes = await takePicture(page, index, `picture-${name}`);
          const label = await drawnRun(page, 'TYPESCRIPT');
          // At the block's end, where the buttons left out stood.
          const fromEnd = dir === 'rtl' ? label.left : label.width - label.right;
          expect(Math.abs(fromEnd - inset)).toBeLessThanOrEqual(1);
          const points: number[][] = [];
          for (let y = screen.top * 2; y < screen.bottom * 2; y += 1) {
            for (let x = label.left * 2; x < label.right * 2; x += 1) points.push([x, y]);
          }
          const { found } = await pixelsAt(page, bytes, points);
          // Letters are more than one color; a label painted over leaves only the fill.
          expect(new Set(found).size, `ink where block ${index}'s label is`).toBeGreaterThan(1);
        }
      });

      test(`a note stays put and tinted when the code scrolls, ${theme} ${dir}`, async ({
        page,
      }) => {
        await resizeAndSettle(page, { width: 320, height: 900 });
        await open(page, { theme, dir, strict: false });
        await watchPicture(page);
        await enhance(page, controls);
        const block = page.locator('.cinder-code-block').first();
        const viewport = block.locator('.cinder-code-block__viewport');
        const scrollTo = (fraction: number) =>
          viewport.evaluate((element, fraction) => {
            const sign = getComputedStyle(element).direction === 'rtl' ? -1 : 1;
            element.scrollLeft = sign * fraction * (element.scrollWidth - element.clientWidth);
            return element.scrollWidth - element.clientWidth;
          }, fraction);
        expect(await scrollTo(0)).toBeGreaterThan(0);
        const word = await textOnScreen(page, 0, '.cinder-code-block__annotation', 'note');
        const colors = await block.evaluate((element) => {
          const note = element.querySelector('.cinder-code-block__annotation')!;
          const row = note.getBoundingClientRect();
          return {
            row: row.top - element.getBoundingClientRect().top + row.height / 2,
            behind: getComputedStyle(element).backgroundColor,
            tint: getComputedStyle(note).backgroundColor,
            bar: getComputedStyle(note, '::after').backgroundColor,
          };
        });
        const pictures: Buffer[] = [];
        for (const [fraction, position] of [
          [0, 'unscrolled'],
          [0.5, 'partway'],
          [1, 'scrolled'],
        ] as const) {
          await scrollTo(fraction);
          const name = `note-${position}-${dir}-${theme}.png`;
          await block.screenshot({ path: join(images, `screen-${name}`) });
          const bytes = await takePicture(page, 0, `picture-${name}`);
          pictures.push(bytes);
          const run = await drawnRun(page, 'note');
          const [drawn, shown] =
            dir === 'rtl' ? [run.width - run.right, word.right] : [run.left, word.left];
          expect.soft(Math.abs(drawn - shown), `the note, ${position}`).toBeLessThanOrEqual(1);
          const y = colors.row * 2;
          const { width } = await pixelsAt(page, bytes, []);
          // Device pixels from the picture's start edge: in the bar, past it, and at the far edge.
          const from = (start: number) => (dir === 'rtl' ? width - 1 - start : start);
          const { found, painted } = await pixelsAt(
            page,
            bytes,
            [
              [from(4), y],
              [from(20), y],
              [from(width - 21), y],
            ],
            [
              [colors.behind, colors.bar],
              [colors.behind, colors.tint],
            ],
          );
          const [bar, tint] = painted;
          expect.soft(found, `the note's row, ${position}`).toEqual([bar, tint, tint]);
        }
        expect(await differences(page, pictures[0]!, pictures[1]!)).toBe(0);
        expect(await differences(page, pictures[0]!, pictures[2]!)).toBe(0);
      });
    }
  }
});
