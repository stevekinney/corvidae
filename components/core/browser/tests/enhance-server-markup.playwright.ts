/// <reference lib="dom" />
/**
 * COR-3482: `@lostgradient/cinder/enhance` on server HTML, on a page with no Svelte runtime and a
 * `script-src 'self'; style-src 'self'` policy. A real parser, a real layout, a real clipboard and
 * a real canvas are the parts happy-dom cannot answer for.
 */
import { renderSvelteOnServer, sveltePlugin } from '@lostgradient/testing';
import { FIXTURE_ORIGIN } from '@lostgradient/testing/browser/fixture-port';
import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import { expect, test, type Page } from '@playwright/test';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';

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
  },
  { code: sample, drawn: 'highlightedHtml' },
  { code: 'bun add @lostgradient/cinder', wrap: true },
  { code: 'const a = 1;', lineNumbers: true, annotate: true },
  // No header, so Copy floats over the code's first line.
  { code: 'bun test', language: false },
  { code: `run ${'--flag value '.repeat(40)}`, wrap: true, language: false },
];
const props = { blocks, tables: true };
/** Copy and the image copy on each block, and Copy on the visible table. */
const controls = blocks.length * 2 + 1;

const cases = casesOf({ ...sources, ...parserSources });

let directory: string;
let pageHtml: string;
let matrixHtml: string;

test.beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'cinder-enhance-'));
  const scripts = await Bun.build({
    entrypoints: [resolve(import.meta.dirname, '../../src/enhance/index.ts')],
    outdir: join(directory, 'scripts'),
    target: 'browser',
    splitting: true,
    naming: { entry: '[name].js', chunk: '[name]-[hash].js' },
  });
  const styles = await Bun.build({
    entrypoints: [resolve(import.meta.dirname, '../../src/styles/all.css')],
    outdir: join(directory, 'styles'),
    naming: { entry: 'all.css', asset: '[name]-[hash].[ext]' },
  });
  const hydration = join(directory, 'hydrate.ts');
  await Bun.write(
    hydration,
    `import { hydrate } from ${JSON.stringify(Bun.resolveSync('svelte', import.meta.dirname).replace('index-server', 'index-client'))};
import Fixture from ${JSON.stringify(source)};
window.hydrateFixture = (props) => { hydrate(Fixture, { target: document.querySelector('#app'), props }); };
`,
  );
  const client = await Bun.build({
    entrypoints: [hydration],
    outdir: join(directory, 'scripts'),
    target: 'browser',
    conditions: ['svelte', 'browser'],
    plugins: [sveltePlugin({ generate: 'client', development: false })],
    // Component stylesheets come out beside the script, under the same name.
    naming: { entry: '[name].[ext]', asset: '[name]-[hash].[ext]' },
  });
  for (const result of [scripts, styles, client]) {
    if (!result.success) throw new AggregateError(result.logs, 'A bundle did not build.');
  }
  await Bun.write(
    join(directory, 'scripts/boot.js'),
    "import { enhance } from './index.js';\nwindow.enhance = () => enhance(document.body);\n",
  );
  [pageHtml, matrixHtml] = await Promise.all([
    renderSvelteOnServer(source, props),
    renderSvelteOnServer(source, { blocks: cases.map((entry) => entry.block) }),
  ]);
});

test.afterAll(async () => {
  await rm(directory, { recursive: true, force: true });
});

type Options = { body?: string; theme?: 'light' | 'dark'; strict?: boolean };
type Harness = {
  enhance: () => () => void;
  hydrateFixture: (props: unknown) => void;
  violations: string[];
};

/** Serves the server HTML with its stylesheet and the built modules, and nothing else. */
async function open(page: Page, { body = pageHtml, theme = 'light', strict = true }: Options = {}) {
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
        body: `<!doctype html><html lang="en" data-theme="${theme}"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="all.css"><script type="module" src="boot.js"></script></head><body><div id="app">${body}</div></body></html>`,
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

for (const width of [320, 1280] as const) {
  test(`enhance moves no code at ${width}`, async ({ page }) => {
    await resizeAndSettle(page, { width, height: 900 });
    await open(page);
    const before = await codePositions(page);
    await enhance(page, controls);
    expect(await codePositions(page)).toEqual(before);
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
  expect(item.markdown).toContain('| Name | Role |\n| --- | --- |');
  expect(item.html).toContain('<table');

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

for (const width of [320, 1280] as const) {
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
    expect(messages).toEqual([]);
  });
}

test.describe('the picture of a block', () => {
  test.use({ deviceScaleFactor: 2 });

  for (const theme of ['light', 'dark'] as const) {
    test(`is drawn at two pixels to each CSS pixel, ${theme}`, async ({ page }) => {
      await open(page, { theme, strict: false });
      await page.evaluate(() => {
        navigator.clipboard.write = async ([item]) => {
          const picture = await item!.getType('image/png');
          const reader = new FileReader();
          reader.addEventListener('load', () => {
            Object.assign(window, { picture: reader.result });
          });
          reader.readAsDataURL(picture);
        };
      });
      await enhance(page, controls);
      await mkdir(images, { recursive: true });
      for (const [index] of blocks.entries()) {
        await page.evaluate(() => Object.assign(window, { picture: undefined }));
        await page.locator('button[data-cinder-enhance="image"]').nth(index).click();
        await page.waitForFunction(() => Reflect.get(window, 'picture') !== undefined);
        const data = await page.evaluate(() => String(Reflect.get(window, 'picture')));
        const bytes = Buffer.from(data.split(',')[1]!, 'base64');
        await Bun.write(join(images, `picture-${index}-${theme}.png`), bytes);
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
