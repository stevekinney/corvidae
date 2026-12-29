/// <reference lib="dom" />
/**
 * A scroller that drags with the mouse still takes a click: the pointer is captured only once a
 * drag has begun, so a press that stays put reaches the link, button or disclosure under it.
 */

import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';

import { buildBrowser } from '@lostgradient/testing';
import { FIXTURE_ORIGIN } from '@lostgradient/testing/browser/fixture-port';
import { expect, test, type Locator, type Page } from '@playwright/test';
import {
  openServerRenderedPage,
  renderServerPage,
  type ServerRenderedPage,
} from '../../../examples/browser/fixture-support/scripts/server-rendered-page.ts';

const SOURCE = new URL('./server-rendered/drag-click.svelte', import.meta.url).pathname;
const PATH = '/server-rendered/drag-click';

let rendered: ServerRenderedPage;
let clientOutputs: { path: string; type: string; body: Buffer }[] = [];

test.beforeAll(async () => {
  rendered = await renderServerPage(SOURCE);
  const directory = await mkdtemp(join(tmpdir(), 'cinder-hydrate-drag-'));
  try {
    const entry = new URL('./server-rendered/hydrate-drag-click.ts', import.meta.url).pathname;
    const result = await buildBrowser({
      entrypoints: [entry],
      outdir: directory,
      development: true,
    });
    clientOutputs = await Promise.all(
      result.outputs.map(async (output) => ({
        path: output.path,
        type: output.type,
        body: Buffer.from(await output.arrayBuffer()),
      })),
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test.use({ viewport: { width: 1280, height: 900 } });

test.beforeEach(async ({ page }) => {
  const styles: string[] = [];
  for (const output of clientOutputs) {
    await page.route(new URL(`/${basename(output.path)}`, FIXTURE_ORIGIN).href, (route) =>
      route.fulfill({ status: 200, contentType: output.type, body: output.body }),
    );
    if (output.path.endsWith('.css')) styles.push(`/${basename(output.path)}`);
  }
  await openServerRenderedPage(page, rendered, { path: PATH });
  for (const url of styles) await page.addStyleTag({ url });
  await page.addScriptTag({ url: '/hydrate-drag-click.js', type: 'module' });
  await expect(page.locator('body[data-hydrated]')).toBeVisible();
});

const scrollers = ['one', 'two', 'one-playing', 'two-playing', 'area'];

function scrollerOf(page: Page, name: string): Locator {
  const viewport = name === 'area' ? '.cinder-scroll-area' : '.cinder-carousel__viewport';
  return page.getByTestId(name).locator(viewport);
}

async function middleOf(target: Locator): Promise<{ x: number; y: number }> {
  await target.scrollIntoViewIfNeeded();
  const box = await target.boundingBox();
  if (!box) throw new Error('The target has no box.');
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

const position = (scroller: Locator) => scroller.evaluate((element) => element.scrollLeft);

/** Presses the target, moves by `by` pixels sideways and `down` pixels down, and lets go. */
async function drag(page: Page, target: Locator, by: number, down = 0): Promise<void> {
  const { x, y } = await middleOf(target);
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + by, y + down, { steps: 8 });
  await page.mouse.up();
}

for (const name of scrollers) {
  test.describe(name, () => {
    test('a click reaches the link, the button and the disclosure', async ({ page }) => {
      const scroller = page.getByTestId(name);
      await scroller.getByRole('link', { name: 'Read more' }).click();
      await scroller.getByRole('button', { name: 'Add' }).click();
      await scroller.locator('summary').click();
      await expect(page.getByTestId('clicked')).toHaveText(`${name} link, ${name} button`);
      await expect(scroller.locator('details')).toHaveAttribute('open', '');
    });

    test('a press that moves less than the threshold still clicks', async ({ page }) => {
      await drag(page, page.getByTestId(name).getByRole('link', { name: 'Read more' }), -6);
      await expect(page.getByTestId('clicked')).toHaveText(`${name} link`);
    });

    for (const [where, by, down] of [
      ['inside', -120, 0],
      ['below the scroller', -120, 500],
      ['outside the window', -2000, 0],
    ] as const) {
      test(`a drag released ${where} scrolls, clicks nothing and ends`, async ({ page }) => {
        const scroller = scrollerOf(page, name);
        const link = page.getByTestId(name).getByRole('link', { name: 'Read more' });
        await middleOf(link);
        const before = await position(scroller);
        await drag(page, link, by, down);
        await expect.poll(() => position(scroller)).toBeGreaterThan(before);
        await expect(scroller).not.toHaveAttribute('data-cinder-dragging', '');
        await expect(page.getByTestId('clicked')).toHaveText('');
        // Moving with no button held drags nothing.
        const rest = await position(scroller);
        const { x, y } = await middleOf(scroller);
        await page.mouse.move(x, y);
        await page.mouse.move(x - 100, y, { steps: 4 });
        expect(await position(scroller)).toBe(rest);
      });
    }
  });
}
