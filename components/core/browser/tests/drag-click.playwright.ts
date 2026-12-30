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

    for (const [what, pressed] of [
      ['button', 'button:has-text("Add")'],
      ['disclosure', 'summary'],
    ] as const) {
      test(`a drag begun on the ${what} scrolls and presses nothing`, async ({ page }) => {
        const scroller = scrollerOf(page, name);
        const target = page.getByTestId(name).locator(pressed);
        await middleOf(target);
        const before = await position(scroller);
        await drag(page, target, -200);
        await expect.poll(() => position(scroller)).toBeGreaterThan(before);
        await expect(page.getByTestId('clicked')).toHaveText('');
        await expect(page.getByTestId(name).locator('details')).not.toHaveAttribute('open', '');
      });
    }

    // Over half a slide of the narrowest row, so where it lands does not turn on how fast a loaded
    // engine delivers the moves: a release after a rest goes to the nearest slide.
    for (const [where, by, down] of [
      ['inside', -200, 0],
      ['below the scroller', -200, 500],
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
    // Held where it is, every slide in view is drawn. Not asked before a release that has to
    // follow its last move closely.
    if (rested) {
      await expect
        .poll(() =>
          viewport.evaluate(
            (element) =>
              [...element.children].filter((child) => {
                const [view, box] = [element, child].map((each) => each.getBoundingClientRect());
                const inView = box!.right - view!.left > 1 && view!.right - box!.left > 1;
                return inView && child.hasAttribute('data-cinder-collapsed');
              }).length,
          ),
        )
        .toBe(0);
    }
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

// A widget that takes the pointer keeps it: it follows all the way, stops at the release, and the
// scroller under it has not moved. `grip` is pressed; `mark` is what follows.
const WIDGETS = [
  { kind: 'compare', grip: '.cinder-image-compare__handle', mark: '.cinder-image-compare__handle' },
  {
    kind: 'picker',
    grip: '.cinder-color-picker__gradient-handle',
    mark: '.cinder-color-picker__gradient-handle',
  },
  {
    kind: 'hue',
    grip: '.cinder-color-picker__hue',
    mark: '.cinder-color-picker__hue-thumb',
  },
  { kind: 'viewer', grip: '[data-testid="diagram"]', mark: '[data-testid="diagram"]' },
  {
    kind: 'grid',
    grip: '.cinder-data-grid__resize-handle',
    mark: '.cinder-data-grid__resize-handle',
  },
  { kind: 'own', grip: '[role="slider"][aria-label="Own"]', mark: '[data-testid="thumb"]' },
] as const;

for (const scroller of ['carousel', 'area'] as const) {
  for (const { kind, grip, mark } of WIDGETS) {
    test(`${scroller}: a drag on the ${kind} widget is the widget's`, async ({ page }) => {
      const owner = page.getByTestId(`${scroller}-${kind}`);
      const viewport = owner.locator(
        scroller === 'area' ? '.cinder-scroll-area' : '.cinder-carousel__viewport',
      );
      const follower = owner.locator(mark).first();
      const { x, y } = await middleOf(owner.locator(grip).first());
      // The hue bar is pressed in its middle, and its thumb goes there.
      await page.mouse.move(x, y);
      await page.mouse.down();
      const before = (await follower.boundingBox())!.x;
      await page.mouse.move(x + 90, y, { steps: 8 });
      await page.mouse.up();

      await expect.poll(async () => (await follower.boundingBox())!.x - before).toBeGreaterThan(60);
      expect(await position(viewport)).toBe(0);
      const rest = (await follower.boundingBox())!.x;
      await page.mouse.move(x - 40, y, { steps: 4 });
      expect((await follower.boundingBox())!.x).toBe(rest);
    });
  }
}

/** The slide, counted from one, that starts where the row's view starts, or 0 when none does. */
const startingSlide = (viewport: Locator) =>
  viewport.evaluate((element) => {
    const rightToLeft = getComputedStyle(element).direction === 'rtl';
    const view = element.getBoundingClientRect();
    const edge = (box: DOMRect) => (rightToLeft ? box.right : box.left);
    const found = [...element.children].findIndex(
      (child) => Math.abs(edge(child.getBoundingClientRect()) - edge(view)) < 3,
    );
    return found + 1;
  });

/** Drags the row by `by`, rests, lets go, and answers where it then stands, the dot agreeing. */
async function settledAfter(page: Page, name: string, act: () => Promise<void>): Promise<number> {
  const viewport = scrollerOf(page, name);
  await act();
  await expect(viewport).not.toHaveAttribute('data-cinder-dragging', '');
  const current = page.getByTestId(name).locator('[aria-current="true"]');
  await expect
    .poll(async () => {
      const slide = await startingSlide(viewport);
      return slide > 0 && (await current.getAttribute('aria-label')) === `Go to Slide ${slide}`;
    })
    .toBe(true);
  return startingSlide(viewport);
}

async function restedDrag(page: Page, name: string, by: number): Promise<void> {
  const viewport = scrollerOf(page, name);
  await viewport.scrollIntoViewIfNeeded();
  const box = (await viewport.boundingBox())!;
  const x = box.x + box.width / 2;
  await page.mouse.move(x, box.y + 8);
  await page.mouse.down();
  await page.mouse.move(x + by, box.y + 8, { steps: 8 });
  // The rest is part of the gesture: it leaves the release no speed.
  await page.waitForTimeout(250);
  await page.mouse.up();
}

for (const inView of [1, 2, 3]) {
  const name = `rtl-${inView}`;
  test(`right to left, ${inView} in view: a drag stays, and Next goes one on`, async ({ page }) => {
    const first = await settledAfter(page, name, () => restedDrag(page, name, 330));
    expect(first).toBeGreaterThan(1);
    await expect(
      page.getByTestId(name).getByRole('button', { name: 'Previous', exact: true }),
    ).toBeEnabled();
    const later = await settledAfter(page, name, () => restedDrag(page, name, 330));
    expect(later).toBeGreaterThan(first);
    const back = await settledAfter(page, name, () => restedDrag(page, name, -330));
    expect(back).toBe(first);
    const next = page.getByTestId(name).getByRole('button', { name: 'Next', exact: true });
    await next.click();
    await expect.poll(() => startingSlide(scrollerOf(page, name))).toBe(first + 1);
    await expect(page.getByTestId(name).locator('[aria-current="true"]')).toHaveAccessibleName(
      `Go to Slide ${first + 1}`,
    );
  });
}

// A press while a flicked row is still on its way. The wait is the gesture: about 70ms after.
for (const presses of [1, 2]) {
  test(`${presses} press(es) during a glide leave the row on a slide, snapping again`, async ({
    page,
  }) => {
    const viewport = scrollerOf(page, 'one');
    const slide = await settledAfter(page, 'one', async () => {
      await viewport.scrollIntoViewIfNeeded();
      const box = (await viewport.boundingBox())!;
      const x = box.x + box.width / 2;
      const y = box.y + 8;
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x - 200, y, { steps: 2 });
      await page.mouse.up();
      for (let press = 0; press < presses; press += 1) {
        await page.waitForTimeout(70);
        await page.mouse.down();
        await page.mouse.up();
      }
    });
    expect([1, 2]).toContain(slide);
    await expect(viewport).toHaveCSS('scroll-snap-type', 'x mandatory');
    const button = viewport
      .locator('.cinder-carousel__slide')
      .nth(slide - 1)
      .getByRole('button');
    await button.click();
    await expect(page.getByTestId('clicked')).toContainText('one ');
  });
}

test('a tall slide far away leaves the height alone through a drag', async ({ page }) => {
  const viewport = scrollerOf(page, 'tall');
  await viewport.scrollIntoViewIfNeeded();
  const height = () => viewport.evaluate((element) => element.getBoundingClientRect().height);
  const before = await height();
  const box = (await viewport.boundingBox())!;
  const x = box.x + box.width / 2;
  await page.mouse.move(x, box.y + 8);
  await page.mouse.down();
  for (const by of [-60, -200, -330]) {
    await page.mouse.move(x + by, box.y + 8, { steps: 4 });
    // Read once the row has drawn what is now beside the view.
    await expect(viewport.locator('.cinder-carousel__slide').nth(1)).not.toHaveAttribute(
      'data-cinder-collapsed',
      '',
    );
    expect(await height()).toBe(before);
  }
  await page.mouse.up();
  await expect(viewport).not.toHaveAttribute('data-cinder-dragging', '');
  expect(await height()).toBe(before);
});
