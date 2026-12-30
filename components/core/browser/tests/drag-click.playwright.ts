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

// Where a drag ends: at most one slide on, or one view with two in view. A pointer that rests before
// it lets go has no speed left, so the nearest slide wins; one let go while moving may go on. How
// much speed reaches the release depends on the host, so such a drag is held to those two slides
// here, and the exact one is asserted with stated times in `use-drag-scroll.svelte.test.ts`.
const LANDINGS = [
  // Scroller, sideways pixels, rested, and the slides the row may end on.
  ['one', -90, true, [1]],
  ['one', -200, true, [1]],
  ['one', -330, true, [2]],
  ['one', -90, false, [1, 2]],
  ['one', -200, false, [1, 2]],
  ['one', -330, false, [2]],
  ['two', -90, true, [1]],
  ['two', -200, true, [2]],
  ['two', -330, true, [2]],
  ['two', -200, false, [2, 3]],
  ['two', -330, false, [2, 3]],
  ['rtl', 90, true, [1]],
  ['rtl', 330, true, [2]],
  ['rtl', 200, false, [1, 2]],
] as const;

for (const [name, by, rested, slides] of LANDINGS) {
  const how = rested ? 'and rested' : 'while moving';
  test(`${name}: a drag of ${Math.abs(by)}px let go ${how} lands on slide ${slides.join(' or ')}`, async ({
    page,
  }) => {
    const carousel = page.getByTestId(name);
    const viewport = scrollerOf(page, name);
    await viewport.scrollIntoViewIfNeeded();
    const box = (await viewport.boundingBox())!;
    const x = box.x + box.width / 2;
    const y = box.y + 8;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + by, y, { steps: rested ? 8 : 2 });
    // The rest is part of the gesture: the release speed is read from its last moments.
    if (rested) await page.waitForTimeout(250);
    // Held past any number of slides, each one that passes is drawn. Not asked before a release that
    // has to follow its last move closely.
    if (rested) await expect(carousel.locator('[data-cinder-collapsed]')).toHaveCount(0);
    await page.mouse.up();

    await expect(viewport).not.toHaveAttribute('data-cinder-dragging', '');
    const current = carousel.locator('[aria-current="true"]');
    await expect(current).toHaveAccessibleName(
      new RegExp(`^Go to Slide (${slides.join('|')})$`, 'u'),
    );
    const slide = Number((await current.getAttribute('aria-label'))!.split(' ').at(-1));
    const landed = carousel.locator('.cinder-carousel__slide').nth(slide - 1);
    await expect
      .poll(async () => {
        const [view, shown] = [await viewport.boundingBox(), await landed.boundingBox()];
        const edge =
          name === 'rtl' ? (b: typeof view) => b!.x + b!.width : (b: typeof view) => b!.x;
        return Math.abs(edge(view) - edge(shown));
      })
      .toBeLessThan(2);
    // Its own button takes the first click.
    const pick =
      slide === 1 && name !== 'rtl'
        ? landed.getByRole('button', { name: 'Add' })
        : landed.getByRole('button', { name: `Pick Slide ${slide}` });
    await pick.click();
    await expect(page.getByTestId('clicked')).toHaveText(
      slide === 1 && name !== 'rtl' ? `${name} button` : `${name} Slide ${slide}`,
    );
  });
}

// What a press stays with: the scroller neither takes the pointer nor moves under it.
for (const name of ['held-carousel', 'held-area']) {
  const scroller = (page: Page) =>
    page
      .getByTestId(name)
      .locator(name === 'held-area' ? '.cinder-scroll-area' : '.cinder-carousel__viewport');

  test(`${name}: a range is dragged by its own thumb`, async ({ page }) => {
    const range = page.getByTestId(name).getByRole('slider', { name: 'Level' });
    await range.scrollIntoViewIfNeeded();
    const box = (await range.boundingBox())!;
    const y = box.y + box.height / 2;
    await page.mouse.move(box.x + box.width * 0.2, y);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.2 + 90, y, { steps: 8 });
    await page.mouse.up();
    // 90px of a 192px track is far past the 10px at which the scroller would have taken over.
    expect(Number(await range.inputValue())).toBeGreaterThan(55);
    expect(await position(scroller(page))).toBe(0);
  });

  for (const [role, label] of [
    ['link', 'Move me'],
    ['img', 'Sunset'],
  ] as const) {
    test(`${name}: a draggable ${role} starts the page's own drag`, async ({ page }) => {
      const target = page.getByTestId(name).getByRole(role, { name: label });
      await target.evaluate((element) => {
        element.addEventListener('dragstart', (event) => {
          document.body.dataset['dragged'] = event.defaultPrevented ? 'cancelled' : 'started';
        });
      });
      await drag(page, target, -90);
      await expect(page.locator('body')).toHaveAttribute('data-dragged', 'started');
      expect(await position(scroller(page))).toBe(0);
    });
  }
}
