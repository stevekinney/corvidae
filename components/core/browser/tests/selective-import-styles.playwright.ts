/// <reference lib="dom" />
/**
 * COR-3740: a production bundle that imports `Combobox` alone holds the styles of the search field
 * its picker draws. Without them Chromium drew its own clear button beside Cinder's.
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';

import { buildBrowser } from '@lostgradient/testing';
import { FIXTURE_ORIGIN } from '@lostgradient/testing/browser/fixture-port';
import { expect, test } from '@playwright/test';

const ENTRY = new URL('./selective-import/combobox-picker.ts', import.meta.url).pathname;
const BASE_STYLES = new URL('../../src/styles/index.css', import.meta.url).pathname;
const PAGE = new URL('/selective-import/', FIXTURE_ORIGIN).href;

let outputs: { name: string; type: string; body: Buffer }[] = [];

test.beforeAll(async () => {
  const directory = await mkdtemp(join(tmpdir(), 'cinder-selective-import-'));
  try {
    const built = await buildBrowser({
      entrypoints: [BASE_STYLES, ENTRY],
      outdir: directory,
      development: false,
    });
    outputs = await Promise.all(
      built.outputs.map(async (output) => ({
        name: basename(output.path),
        type: output.type,
        body: Buffer.from(await output.arrayBuffer()),
      })),
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

// Chromium drew the second button. Firefox draws none of its own, so the last step would fail there.
test('the picker of a Combobox imported alone has one clear button, Cinder’s @chromium', async ({
  page,
}) => {
  for (const { name, type, body } of outputs) {
    await page.route(new URL(`/${name}`, FIXTURE_ORIGIN).href, (route) =>
      route.fulfill({ contentType: type, body }),
    );
  }
  // The base stylesheet goes first: it sets the order of the layers the components' styles are in.
  const links = [basename(BASE_STYLES), 'combobox-picker.css']
    .map((name) => `<link rel="stylesheet" href="/${name}">`)
    .join('');
  await page.route(PAGE, (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: `<!doctype html><html lang="en"><title>Destination</title>${links}<body style="padding: 24px"><script type="module" src="/combobox-picker.js"></script></body></html>`,
    }),
  );
  await page.goto(PAGE);
  await page.locator('#destination').click();

  const search = page.locator('.cinder-combobox__panel input[type="search"]');
  await search.fill('Arch');
  await expect(page.getByRole('button', { name: /clear/i })).toHaveCount(1);
  // No selector or computed style reaches Chromium's own button, but a press on it clears the field.
  // It is somewhere in the end half of the field, so press all along there. The edge of Cinder's
  // button reaches over that place, so the presses go through it.
  await page.addStyleTag({ content: '.cinder-search-field__clear { pointer-events: none; }' });
  const pressWhereChromiumDrawsIts = async () => {
    const places = await search.evaluate((input) => {
      const { left, top, width, height } = input.getBoundingClientRect();
      const y = top + height / 2;
      const all = Array.from(
        { length: Math.floor(width / 6) },
        (_, step) => left + width - 3 * step,
      );
      return all
        .filter((x) => document.elementFromPoint(x, y) === input)
        .map((x) => [x, y] as const);
    });
    expect(places.length).toBeGreaterThan(5);
    for (const [x, y] of places) await page.mouse.click(x, y);
  };
  await pressWhereChromiumDrawsIts();
  await expect(search).toHaveValue('Arch');

  // Without the class its styles go by, Chromium does draw it, so the press above can fail.
  await search.evaluate((input) =>
    input.closest('.cinder-search-field')!.classList.remove('cinder-search-field'),
  );
  await pressWhereChromiumDrawsIts();
  await expect(search).toHaveValue('');
});
