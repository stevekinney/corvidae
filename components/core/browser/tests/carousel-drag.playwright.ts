/// <reference lib="dom" />
/**
 * A mouse drag in a `Carousel` (COR-3701), over every direction, alignment, number of slides in
 * view, window width and starting place, in three engines. The row goes to the slide nearest to
 * where it is let go and at least one on, never far back, and on every frame each slide in view is
 * drawn and no slide out of view sets the height.
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';

import { buildBrowser } from '@lostgradient/testing';
import { FIXTURE_ORIGIN } from '@lostgradient/testing/browser/fixture-port';
import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import { expect, test, type Locator, type Page } from '@playwright/test';
import {
  openServerRenderedPage,
  renderServerPage,
  type ServerRenderedPage,
} from '../../../examples/browser/fixture-support/scripts/server-rendered-page.ts';

const SOURCE = new URL('./server-rendered/carousel-drag.svelte', import.meta.url).pathname;
const PATH = '/server-rendered/carousel-drag';

let rendered: ServerRenderedPage;
let clientOutputs: { path: string; type: string; body: Buffer }[] = [];

test.beforeAll(async () => {
  rendered = await renderServerPage(SOURCE);
  const directory = await mkdtemp(join(tmpdir(), 'cinder-hydrate-carousel-drag-'));
  try {
    const entry = new URL('./server-rendered/hydrate-carousel-drag.ts', import.meta.url).pathname;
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

/** Opens the server page, and answers with a `hydrate` that adds the script to it. */
async function openServed(page: Page): Promise<() => Promise<void>> {
  const styles: string[] = [];
  for (const output of clientOutputs) {
    await page.route(new URL(`/${basename(output.path)}`, FIXTURE_ORIGIN).href, (route) =>
      route.fulfill({ status: 200, contentType: output.type, body: output.body }),
    );
    if (output.path.endsWith('.css')) styles.push(`/${basename(output.path)}`);
  }
  await openServerRenderedPage(page, rendered, { path: PATH });
  for (const url of styles) await page.addStyleTag({ url });
  return async () => {
    await page.addScriptTag({ url: '/hydrate-carousel-drag.js', type: 'module' });
    await expect(page.locator('body[data-hydrated]')).toBeVisible();
  };
}

async function open(page: Page): Promise<void> {
  const hydrate = await openServed(page);
  await hydrate();
}

const rowOf = (page: Page, name: string) =>
  page.getByTestId(name).locator('.cinder-carousel__viewport');

type Frame = {
  /** How far the row is from its start, toward later slides in either direction. */
  at: number;
  /** The slides, counted from one, that are in view and not drawn in full. */
  undrawn: number[];
  /** How much taller the row is than the tallest slide in view. */
  spare: number;
};

type Recording = {
  frames: Frame[];
  /** The frame at which the button came up, or -1. */
  released: number;
  stop: boolean;
};

/**
 * Records what each frame painted, from now until `finish`. A task posted from an animation frame
 * runs after that frame's own work, so it reads what was drawn and not a state on the way there.
 */
async function record(row: Locator): Promise<() => Promise<Recording>> {
  await row.evaluate((element) => {
    const recording: Recording = { frames: [], released: -1, stop: false };
    (window as unknown as { recording: Recording }).recording = recording;
    window.addEventListener('pointerup', () => (recording.released = recording.frames.length), {
      capture: true,
      once: true,
    });
    const slides = [...element.children] as HTMLElement[];
    const read = () => {
      const row = element.getBoundingClientRect();
      const start = row.left + element.clientLeft;
      // Not `clientWidth`, which is rounded: half a pixel decides what is in view.
      const end = row.right - element.clientLeft;
      const undrawn: number[] = [];
      let tallest = 0;
      for (const [index, slide] of slides.entries()) {
        const box = slide.getBoundingClientRect();
        const shown = Math.min(box.right, end) - Math.max(box.left, start);
        if (shown <= 0) continue;
        const content = slide.firstElementChild!.getBoundingClientRect().height;
        // The padding a drawn slide has: a slide that is put away may have none.
        tallest = Math.max(tallest, content + 32);
        if (shown <= 1) continue;
        const drawn =
          getComputedStyle(slide).visibility === 'visible' && box.height >= content - 0.5;
        if (!drawn) undrawn.push(index + 1);
      }
      recording.frames.push({
        at: Math.abs(element.scrollLeft),
        undrawn,
        spare: element.clientHeight - tallest,
      });
    };
    const channel = new MessageChannel();
    channel.port1.addEventListener('message', () => {
      read();
      if (!recording.stop) requestAnimationFrame(() => channel.port2.postMessage(null));
    });
    channel.port1.start();
    requestAnimationFrame(() => channel.port2.postMessage(null));
  });
  return () =>
    row.evaluate(async () => {
      const { recording } = window as unknown as { recording: Recording };
      recording.stop = true;
      return recording;
    });
}

/** Waits until the row has held one position for half a second's frames with no drag under way. */
async function rest(row: Locator): Promise<void> {
  await row.evaluate(
    (element) =>
      new Promise<void>((resolve) => {
        let last = Number.NaN;
        let still = 0;
        const read = () => {
          const held = element.hasAttribute('data-cinder-dragging');
          still = element.scrollLeft === last && !held ? still + 1 : 0;
          last = element.scrollLeft;
          if (still < 30) requestAnimationFrame(read);
          else resolve();
        };
        read();
      }),
  );
}

/** The distinct places the row can rest at, from its start, read from the slides' own layout. */
function places(row: Locator, align: string): Promise<{ places: number[]; pitch: number }> {
  return row.evaluate((element, align) => {
    const rightToLeft = getComputedStyle(element).direction === 'rtl';
    const width = element.clientWidth;
    const reach = element.scrollWidth - width;
    const slides = [...element.children] as HTMLElement[];
    const wanted = slides
      .map((slide) => {
        const start = rightToLeft ? width - slide.offsetLeft - slide.offsetWidth : slide.offsetLeft;
        return align === 'center' ? start - (width - slide.offsetWidth) / 2 : start;
      })
      .toSorted((a, b) => a - b);
    const reached = wanted.map((place) => Math.min(reach, Math.max(0, place)));
    return {
      places: reached.filter((place, index) => index === 0 || place - reached[index - 1]! > 1),
      pitch: wanted[1]! - wanted[0]!,
    };
  }, align);
}

type Drag = {
  name: string;
  /** Where the pointer goes, as shares of the row's width or pixels, toward later slides. */
  path: (width: number) => number[];
  /** How many moves each part of the path arrives in: 10 unless given. */
  steps?: number;
};

const DRAGS: Drag[] = [
  { name: 'on', path: (width) => [width * 0.7] },
  { name: 'on again', path: (width) => [width * 0.7] },
  { name: 'back', path: (width) => [-width * 0.7] },
  { name: '20 on', path: () => [20] },
  { name: '20 back', path: () => [-20] },
  { name: 'out and back', path: (width) => [width * 0.6, 0] },
];

/** Drags the row and says what was wrong with it: nothing, or each fault with its numbers. */
async function faultsOf(page: Page, row: Locator, align: string, drag: Drag): Promise<string[]> {
  await row.scrollIntoViewIfNeeded();
  const layout = await places(row, align);
  const box = (await row.boundingBox())!;
  const rightToLeft =
    (await row.evaluate((element) => getComputedStyle(element).direction)) === 'rtl';
  const path = drag.path(box.width);
  // Later slides come from the end of the row, so dragging on goes toward its start.
  const toward = rightToLeft ? 1 : -1;
  const farthest = path[0]!;
  const from = box.x + box.width * (farthest * toward < 0 ? 0.85 : 0.15);
  const y = box.y + 12;

  const finish = await record(row);
  await page.mouse.move(from, y);
  await page.mouse.down();
  for (const by of path) {
    await page.mouse.move(from + by * toward, y, { steps: drag.steps ?? 10 });
  }
  await page.mouse.up();
  await rest(row);
  const { frames, released } = await finish();

  const before = frames[0]!.at;
  const after = frames.at(-1)!.at;
  const end = layout.places.at(-1)!;
  const net = path.at(-1)!;
  let expected = before;
  if (net !== 0) {
    const letGo = Math.min(end, Math.max(0, before + net));
    const onward = layout.places.filter((place) =>
      net > 0 ? place > before + 1 : place < before - 1,
    );
    const distance = (place: number) => Math.abs(place - letGo);
    if (onward.length > 0) {
      expected = onward.reduce((best, place) => (distance(place) < distance(best) ? place : best));
    }
  }

  // The farthest the row got after the release, in the direction of the drag, against its rest.
  const direction = net < 0 ? -1 : 1;
  const glide = frames.slice(Math.max(0, released)).map(({ at }) => at * direction);
  const wentBack = net === 0 ? 0 : Math.max(...glide) - after * direction;

  const undrawn = frames.filter((frame) => frame.undrawn.length > 0);
  const tall = Math.max(...frames.map((frame) => frame.spare));
  const seen = [...new Set(undrawn.flatMap((frame) => frame.undrawn))].toSorted((a, b) => a - b);
  return [
    Math.abs(after - expected) > 2 && `rested wrong`,
    wentBack > layout.pitch / 2 + 1 && `went back ${Math.round(wentBack)}`,
    undrawn.length > 0 &&
      `blank (slide ${seen.join(' and ')}, ${undrawn.length} of ${frames.length} frames)`,
    tall > 1 && `row ${Math.round(tall)} too tall`,
  ]
    .filter((fault) => fault !== false)
    .map(
      (fault) =>
        `${drag.name}: ${fault} [${Math.round(before)} to ${Math.round(after)}, expected ${Math.round(expected)} of ${Math.round(end)}]`,
    );
}

for (const width of [390, 1280]) {
  test.describe(`at ${width}`, () => {
    test.use({ viewport: { width, height: 900 } });

    for (const direction of ['ltr', 'rtl'] as const) {
      for (const align of ['start', 'center'] as const) {
        // A row of single slides is the same at every width. Where a drag from the middle lands is
        // arithmetic: `landingPlace` in `drag-scroll-physics.test.ts`.
        for (const inView of width === 390 ? [1, 2, 3] : [2, 3]) {
          for (const [place, dot] of [
            ['first', 1],
            ['last', 7],
          ] as const) {
            test(`${direction}, ${align}, ${inView} in view, from the ${place} slide`, async ({
              page,
            }) => {
              await open(page);
              const name = `${direction}-${align}-${inView}`;
              const row = rowOf(page, name);
              await row.scrollIntoViewIfNeeded();
              if (place !== 'first') {
                await page
                  .getByTestId(name)
                  .getByRole('button', { name: `Go to Slide ${dot}`, exact: true })
                  .click();
              }
              await rest(row);
              const faults: string[] = [];
              for (const drag of DRAGS) faults.push(...(await faultsOf(page, row, align, drag)));
              expect(faults).toEqual([]);
              await expect(page.getByTestId('clicked')).toHaveText('');
            });
          }
        }
      }
    }

    test('five slides that start at the last, two in view', async ({ page }) => {
      await open(page);
      const row = rowOf(page, 'five');
      await row.scrollIntoViewIfNeeded();
      await rest(row);
      const faults: string[] = [];
      for (const drag of DRAGS) faults.push(...(await faultsOf(page, row, 'start', drag)));
      expect(faults).toEqual([]);
    });
  });
}

for (const direction of ['ltr', 'rtl'] as const) {
  test(`a drag that arrives pixel by pixel counts from the press, ${direction}`, async ({
    page,
  }) => {
    await open(page);
    const row = rowOf(page, `${direction}-start-1`);
    const faults: string[] = [];
    for (const distance of [10, 11, 18, -10, -11, -18]) {
      const drag = {
        name: `${distance} by ones`,
        path: () => [distance],
        steps: Math.abs(distance),
      };
      faults.push(...(await faultsOf(page, row, 'start', drag)));
    }
    expect(faults).toEqual([]);
  });
}

// The rest are the width of the row itself, where the styles begin to count one slide more: from two
// to six slides of 16rem and their gaps, and the pixel a slide has to show to be in view.
for (const [width, measured] of [
  [320, 'window'],
  [390, 'window'],
  [768, 'window'],
  [1280, 'window'],
  [536, 'row'],
  [537, 'row'],
  [538, 'row'],
  [805, 'row'],
  [1073, 'row'],
  [1341, 'row'],
  [1609, 'row'],
] as const) {
  test(`with a ${measured} of ${width} no row changes its height as the script takes over`, async ({
    page,
  }) => {
    await resizeAndSettle(page, { width: measured === 'row' ? 1800 : width, height: 900 });
    const hydrate = await openServed(page);
    if (measured === 'row') {
      const row = page.locator('.cinder-carousel__viewport').first();
      const now = await row.evaluate((element, wanted) => {
        const { body } = document;
        // The page's own padding is a share of the window, and would leave a part of a pixel.
        body.style.padding = '0';
        body.style.width = '1000px';
        const around = 1000 - element.getBoundingClientRect().width + 2 * element.clientLeft;
        body.style.width = `${wanted + around}px`;
        return element.getBoundingClientRect().width - 2 * element.clientLeft;
      }, width);
      expect(now).toBe(width);
    }
    // Less the native scrollbar, which a row has until then.
    const heights = () =>
      page
        .locator('.cinder-carousel__viewport')
        .evaluateAll((rows) =>
          rows.map((row) => `${row.getAttribute('aria-label')}: ${row.clientHeight}`),
        );
    const served = await heights();
    await hydrate();
    await expect(page.locator('.cinder-carousel__slide[data-cinder-collapsed]')).not.toHaveCount(0);
    expect(await heights()).toEqual(served);
  });
}

const positionOf = (row: Locator) => row.evaluate((element) => Math.abs(element.scrollLeft));

/** The place of a slide, counted from one, from the row's start. */
async function placeOf(row: Locator, slide: number): Promise<number> {
  return row.evaluate((element, index) => {
    const target = element.children[index] as HTMLElement;
    return Math.min(element.scrollWidth - element.clientWidth, target.offsetLeft);
  }, slide - 1);
}

const dot = (page: Page, name: string, slide: number) =>
  page.getByTestId(name).getByRole('button', { name: `Go to Slide ${slide}`, exact: true });

const currentDot = (page: Page, name: string) =>
  page.getByTestId(name).locator('[aria-current="true"]');

/**
 * Sends the row to its last slide and waits until it is on its way. The mouse waits over the middle
 * of the row, so a press can follow at once: WebKit is there within a quarter of a second.
 */
async function setOff(page: Page, name: string): Promise<Locator> {
  const row = rowOf(page, name);
  await row.scrollIntoViewIfNeeded();
  const box = (await row.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + 12);
  const from = await positionOf(row);
  await dot(page, name, 7).press('Enter');
  await row.evaluate(
    (element, start) =>
      new Promise<void>((resolve) => {
        const read = () =>
          Math.abs(element.scrollLeft) > start + 40 ? resolve() : requestAnimationFrame(read);
        read();
      }),
    from,
  );
  return row;
}

/** How far the row moves over the next frames, after the one that is under way. */
function movement(row: Locator): Promise<number> {
  return row.evaluate(async (element) => {
    const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
    await frame();
    await frame();
    const from = element.scrollLeft;
    let farthest = 0;
    for (let count = 0; count < 20; count += 1) {
      await frame();
      farthest = Math.max(farthest, Math.abs(element.scrollLeft - from));
    }
    return farthest;
  });
}

type Press = (row: Locator) => Promise<unknown>;

/**
 * Presses the row while it is on its way, and sees that it holds still there. A press that came when
 * the row had already arrived says nothing, so it is let go and the row sent off again. A row that
 * no press stops arrives every time.
 */
async function pressOnItsWay(page: Page, name: string, press: Press, letGo: Press) {
  for (let attempt = 0; attempt < 10; attempt += 1) {
    const row = await setOff(page, name);
    await press(row);
    const moved = await movement(row);
    if ((await positionOf(row)) < (await placeOf(row, 7)) - 40) {
      expect(moved).toBeLessThanOrEqual(1);
      return row;
    }
    await letGo(row);
    await rest(row);
    await dot(page, name, 1).press('Enter');
    await rest(row);
  }
  throw new Error('No press stopped the row on its way in ten tries.');
}

test.describe('a slide the page chooses', () => {
  const NAME = 'steered';

  /** The page's own button, pressed by script: the mouse is holding the row. */
  const choose = (page: Page, slide: number) =>
    page
      .getByRole('button', { name: `Choose Slide ${slide}`, exact: true })
      .evaluate((button) => (button as HTMLElement).click());

  async function expectAt(page: Page, slide: number): Promise<void> {
    const row = rowOf(page, NAME);
    await rest(row);
    await expect(currentDot(page, NAME)).toHaveAccessibleName(`Go to Slide ${slide}`);
    expect(Math.abs((await positionOf(row)) - (await placeOf(row, slide)))).toBeLessThanOrEqual(1);
  }

  async function openAtFour(page: Page): Promise<Locator> {
    await open(page);
    const row = rowOf(page, NAME);
    await row.scrollIntoViewIfNeeded();
    await choose(page, 4);
    await expectAt(page, 4);
    return row;
  }

  for (const slide of [6, 2]) {
    for (const by of [300, -300]) {
      test(`during a drag of ${by} wins, slide ${slide}`, async ({ page }) => {
        const row = await openAtFour(page);
        const box = (await row.boundingBox())!;
        const x = box.x + box.width / 2;
        await page.mouse.move(x, box.y + 12);
        await page.mouse.down();
        await page.mouse.move(x + by, box.y + 12, { steps: 5 });
        await choose(page, slide);
        await page.mouse.up();
        await expectAt(page, slide);
        await expect(page.getByTestId('reported')).toHaveText('');
      });
    }

    for (const pointerType of ['mouse', 'touch']) {
      test(`while a ${pointerType} press holds the moving row wins, slide ${slide}`, async ({
        page,
      }) => {
        await open(page);
        const send = (type: string) => async (row: Locator) => {
          if (pointerType === 'mouse') {
            await (type === 'pointerdown' ? page.mouse.down() : page.mouse.up());
            return;
          }
          await row.evaluate(
            (element, name) =>
              element.firstElementChild!.dispatchEvent(
                new PointerEvent(name, { pointerType: 'touch', pointerId: 41, bubbles: true }),
              ),
            type,
          );
        };
        const row = await pressOnItsWay(page, NAME, send('pointerdown'), send('pointerup'));
        await choose(page, slide);
        await send('pointerup')(row);
        await expectAt(page, slide);
      });
    }
  }

  // Slide 4 is where the row still is, so the scroll to 7 is called off before it has shown.
  const thereAndBack = (page: Page, frames: number) =>
    page.evaluate(async (wait) => {
      const button = (slide: number) =>
        [...document.querySelectorAll('button')].find(
          (element) => element.textContent === `Choose Slide ${slide}`,
        )!;
      button(7).click();
      for (let frame = 0; frame < wait; frame += 1) await new Promise(requestAnimationFrame);
      button(4).click();
    }, frames);

  for (const frames of [1, 2, 3]) {
    test(`and takes back after ${frames} frames leaves the row to the next one`, async ({
      page,
    }) => {
      await openAtFour(page);
      await thereAndBack(page, frames);
      await expectAt(page, 4);
      await choose(page, 2);
      await expectAt(page, 2);
    });
  }

  test('and takes back does not stop autoplay', async ({ page }) => {
    await openAtFour(page);
    await page
      .getByRole('button', { name: 'Rotate' })
      .evaluate((button) => (button as HTMLElement).click());
    await thereAndBack(page, 2);
    await expect(currentDot(page, NAME)).toHaveAccessibleName('Go to Slide 5');
    await expect(currentDot(page, NAME)).toHaveAccessibleName('Go to Slide 6');
  });
});

test.describe('a press while the row moves by itself', () => {
  const NAME = 'ltr-start-1';

  test('of the mouse stops it, and let go it goes on to its slide', async ({ page }) => {
    await open(page);
    const { mouse } = page;
    const letGo = () => mouse.up();
    const row = await pressOnItsWay(page, NAME, () => mouse.down(), letGo);
    const last = await placeOf(row, 7);
    await page.mouse.up();
    await rest(row);
    expect(Math.abs((await positionOf(row)) - last)).toBeLessThanOrEqual(1);
    await expect(currentDot(page, NAME)).toHaveAccessibleName('Go to Slide 7');
    await expect(page.getByTestId('clicked')).toHaveText('');
  });

  test('of the mouse that becomes a drag starts from where the row is', async ({ page }) => {
    await open(page);
    const { mouse } = page;
    const letGo = () => mouse.up();
    const row = await pressOnItsWay(page, NAME, () => mouse.down(), letGo);
    const box = (await row.boundingBox())!;
    const x = box.x + box.width / 2;
    const from = await positionOf(row);
    const pitch = await placeOf(row, 2);
    await page.mouse.move(x + 40, box.y + 12, { steps: 4 });
    await page.mouse.up();
    await rest(row);
    // Dragged toward the first slide, so it rests on the one before where it was stopped.
    const slide = Math.ceil((from - 1) / pitch);
    expect(Math.abs((await positionOf(row)) - (slide - 1) * pitch)).toBeLessThanOrEqual(2);
    await expect(currentDot(page, NAME)).toHaveAccessibleName(`Go to Slide ${slide}`);
  });

  for (const pointerType of ['touch', 'pen']) {
    test(`of a ${pointerType} pointer stops it, and let go it goes on`, async ({ page }) => {
      await open(page);
      const send = (type: string) => (row: Locator) =>
        row.evaluate(
          (element, event) =>
            element.firstElementChild!.dispatchEvent(
              new PointerEvent(event.type, {
                pointerType: event.pointerType,
                pointerId: 41,
                bubbles: true,
              }),
            ),
          { type, pointerType },
        );
      const row = await pressOnItsWay(page, NAME, send('pointerdown'), send('pointerup'));
      const last = await placeOf(row, 7);
      await send('pointerup')(row);
      await rest(row);
      expect(Math.abs((await positionOf(row)) - last)).toBeLessThanOrEqual(1);
      await expect(currentDot(page, NAME)).toHaveAccessibleName('Go to Slide 7');
    });
  }

  test('of a finger the browser takes holds the row until the finger leaves', async ({ page }) => {
    await open(page);
    const send = (types: string[]) => (row: Locator) =>
      row.evaluate((element, names) => {
        for (const name of names) {
          element.firstElementChild!.dispatchEvent(
            name.startsWith('pointer')
              ? new PointerEvent(name, { pointerType: 'touch', pointerId: 41, bubbles: true })
              : new Event(name, { bubbles: true }),
          );
        }
      }, types);
    // A browser takes a finger once it has moved, which is some frames after it was put down.
    const taken = async (row: Locator) => {
      await send(['pointerdown'])(row);
      await movement(row);
      await send(['pointercancel'])(row);
    };
    const row = await pressOnItsWay(page, NAME, taken, send(['touchend']));
    const last = await placeOf(row, 7);
    await send(['touchend'])(row);
    await expect.poll(async () => Math.abs((await positionOf(row)) - last)).toBeLessThanOrEqual(1);
    await expect(currentDot(page, NAME)).toHaveAccessibleName('Go to Slide 7');
  });

  test('of a real finger that then pans the row', async ({ page, browserName }) => {
    test.skip(browserName !== 'chromium', 'only Chromium can be sent a finger that moves');
    await open(page);
    const row = await setOff(page, NAME);
    const box = (await row.boundingBox())!;
    const finger = await page.context().newCDPSession(page);
    const y = box.y + 60;
    let x = box.x + box.width * 0.3;
    await finger.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
    expect(await movement(row)).toBeLessThanOrEqual(1);
    const held = await positionOf(row);
    // The finger pulls toward the first slide, so with it down each step may only bring the row back.
    let before = held;
    for (let step = 0; step < 10; step += 1) {
      x += 20;
      await finger.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y }] });
      await page.waitForTimeout(20);
      const now = await positionOf(row);
      expect(now).toBeLessThanOrEqual(before + 1);
      before = now;
    }
    expect(before).toBeLessThan(held);
    await finger.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await rest(row);
    // Let go, the browser snaps it: at most to the first slide ahead, and the dot names that slide.
    const at = await positionOf(row);
    const pitch = await placeOf(row, 2);
    expect(at).toBeLessThanOrEqual(Math.ceil(before / pitch) * pitch + 1);
    const slide = Math.round(at / pitch) + 1;
    expect(Math.abs(at - (await placeOf(row, slide)))).toBeLessThanOrEqual(1);
    await expect(currentDot(page, NAME)).toHaveAccessibleName(`Go to Slide ${slide}`);
  });

  test('of a key goes where the key says', async ({ page }) => {
    await open(page);
    const row = await setOff(page, NAME);
    await row.press('Home');
    await rest(row);
    expect(await positionOf(row)).toBe(0);
    await expect(currentDot(page, NAME)).toHaveAccessibleName('Go to Slide 1');
  });

  test('of a real finger at rest that pans and stops still', async ({ page, browserName }) => {
    test.skip(browserName !== 'chromium', 'only Chromium can be sent a finger that moves');
    await open(page);
    const row = rowOf(page, NAME);
    await row.scrollIntoViewIfNeeded();
    const box = (await row.boundingBox())!;
    const finger = await page.context().newCDPSession(page);
    const y = box.y + 60;
    let x = box.x + box.width * 0.7;
    const touch = (type: 'touchStart' | 'touchMove') =>
      finger.send('Input.dispatchTouchEvent', { type, touchPoints: [{ x, y }] });
    await touch('touchStart');
    for (let step = 0; step < 6; step += 1) {
      x -= 10;
      await touch('touchMove');
      await page.waitForTimeout(20);
    }
    // Nothing moves the row while the finger rests on it.
    expect(await positionOf(row)).toBeGreaterThan(10);
    expect(await movement(row)).toBeLessThanOrEqual(1);
    await finger.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await rest(row);
    const slide = (await positionOf(row)) > 1 ? 2 : 1;
    expect(Math.abs((await positionOf(row)) - (await placeOf(row, slide)))).toBeLessThanOrEqual(1);
    await expect(currentDot(page, NAME)).toHaveAccessibleName(`Go to Slide ${slide}`);
  });

  for (const [name, frames] of ['ltr-start-1', 'rtl-start-1'].flatMap((row) =>
    [0, 1, 2, 3].map((count) => [row, count] as const),
  )) {
    test(`of the opposite arrow key ${frames} frames after the first, ${name}`, async ({
      page,
    }) => {
      await open(page);
      const row = rowOf(page, name);
      await row.scrollIntoViewIfNeeded();
      await row.evaluate(async (element, wait) => {
        const press = (key: string) =>
          element.dispatchEvent(
            new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }),
          );
        press('ArrowRight');
        for (let frame = 0; frame < wait; frame += 1) await new Promise(requestAnimationFrame);
        press('ArrowLeft');
      }, frames);
      await rest(row);
      expect(await positionOf(row)).toBeLessThanOrEqual(1);
      await expect(currentDot(page, name)).toHaveAccessibleName('Go to Slide 1');
    });
  }

  test('of a button in the slide that a drag is gliding to', async ({ page }) => {
    await open(page);
    const scope = page.getByTestId(NAME);
    const row = rowOf(page, NAME);
    await row.scrollIntoViewIfNeeded();
    const box = (await row.boundingBox())!;
    await page.mouse.move(box.x + box.width * 0.9, box.y + 12);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.2, box.y + 12, { steps: 5 });
    await page.mouse.up();
    // All read in the glide, as after Next.
    expect(
      await row.evaluate((element) => ({
        gliding: element.hasAttribute('data-cinder-gliding'),
        cursors: [element, element.children[1]!.querySelector('p')!].map(
          (part) => getComputedStyle(part).cursor,
        ),
        inert: [...element.children].slice(0, 3).map((slide) => (slide as HTMLElement).inert),
      })),
    ).toEqual({ gliding: true, cursors: ['grab', 'grab'], inert: [true, false, true] });
    await expect(scope.getByRole('button', { name: 'Previous', exact: true })).toBeEnabled();
    await expect(currentDot(page, NAME)).toHaveAccessibleName('Go to Slide 2');
    // Pressed where it is now: Playwright's own click would wait until the row is still.
    const button = (await scope.getByRole('button', { name: 'Pick Slide 2' }).boundingBox())!;
    await page.mouse.click(button.x + button.width / 2, button.y + button.height / 2);
    await expect(page.getByTestId('clicked')).toHaveText('button Slide 2');
    await rest(row);
    expect(Math.abs((await positionOf(row)) - (await placeOf(row, 2)))).toBeLessThanOrEqual(1);
  });

  for (const pointerType of ['mouse', 'touch', 'pen']) {
    test(`of a ${pointerType} pointer stops the glide after a drag`, async ({ page }) => {
      await open(page);
      const row = rowOf(page, NAME);
      await row.scrollIntoViewIfNeeded();
      const box = (await row.boundingBox())!;
      await page.mouse.move(box.x + box.width * 0.9, box.y + 12);
      await page.mouse.down();
      await page.mouse.move(box.x + box.width * 0.5, box.y + 12, { steps: 5 });
      await page.mouse.up();
      const send = async (type: 'pointerdown' | 'pointerup') => {
        if (pointerType === 'mouse') {
          await (type === 'pointerdown' ? page.mouse.down() : page.mouse.up());
          return;
        }
        await row.evaluate(
          (element, event) =>
            element.children[1]!.dispatchEvent(
              new PointerEvent(event.type, {
                pointerType: event.pointerType,
                pointerId: 41,
                bubbles: true,
              }),
            ),
          { type, pointerType },
        );
      };
      await send('pointerdown');
      expect(await movement(row)).toBeLessThanOrEqual(1);
      const place = await placeOf(row, 2);
      // It was still on its way, or the press would say nothing.
      expect(await positionOf(row)).toBeLessThan(place - 1);
      await expect(row).not.toHaveAttribute('data-cinder-gliding');
      await send('pointerup');
      await rest(row);
      expect(Math.abs((await positionOf(row)) - place)).toBeLessThanOrEqual(1);
      await expect(currentDot(page, NAME)).toHaveAccessibleName('Go to Slide 2');
      await expect(row).not.toHaveAttribute('data-cinder-gliding');
      await expect(row).not.toHaveAttribute('data-cinder-dragging');
    });
  }

  for (const [name, by, slide] of [
    ['on', -0.35, 3],
    ['back', 0.35, 1],
  ] as const) {
    test(`of a second drag ${name} counts from the slide the first is going to`, async ({
      page,
    }) => {
      await open(page);
      const row = rowOf(page, NAME);
      await row.scrollIntoViewIfNeeded();
      const box = (await row.boundingBox())!;
      const drag = async (share: number) => {
        const from = box.x + box.width * (share < 0 ? 0.9 : 0.1);
        await page.mouse.move(from, box.y + 12);
        await page.mouse.down();
        await page.mouse.move(from + box.width * share, box.y + 12, { steps: 5 });
        await page.mouse.up();
      };
      await drag(-0.35);
      // Well under way, and short of the slide by more than a drag's own threshold.
      await expect.poll(() => positionOf(row)).toBeGreaterThan(box.width / 2);
      await drag(by);
      await rest(row);
      expect(Math.abs((await positionOf(row)) - (await placeOf(row, slide)))).toBeLessThanOrEqual(
        1,
      );
      await expect(currentDot(page, NAME)).toHaveAccessibleName(`Go to Slide ${slide}`);
    });
  }

  /** Runs no animation frame until the function returned is called, as on a page that is busy. */
  async function holdFrames(page: Page): Promise<() => Promise<void>> {
    const release = await page.evaluateHandle(() => {
      const request = window.requestAnimationFrame.bind(window);
      const cancel = window.cancelAnimationFrame.bind(window);
      const held = new Map<number, FrameRequestCallback>();
      let holding = true;
      window.requestAnimationFrame = (callback) => {
        if (!holding) return request(callback);
        // Below zero, where the browser gives no number of its own.
        const id = -held.size - 1;
        held.set(id, callback);
        return id;
      };
      window.cancelAnimationFrame = (id) => {
        if (held.has(id)) held.set(id, () => {});
        else cancel(id);
      };
      return () => {
        holding = false;
        request((time) => {
          for (const id of held.keys()) held.get(id)!(time);
        });
      };
    });
    return () => release.evaluate((draw) => draw());
  }

  // Let go before the row has drawn a frame. The change of slide before it is not the page's word
  // against the drag.
  for (const [button, slide] of [
    ['Next', 3],
    ['Go to Slide 5', 6],
  ] as const) {
    test(`and a quick drag after ${button} goes one slide on`, async ({ page }) => {
      await open(page);
      const row = rowOf(page, NAME);
      await row.scrollIntoViewIfNeeded();
      const box = (await row.boundingBox())!;
      const from = box.x + box.width * 0.8;
      await page.getByTestId(NAME).getByRole('button', { name: button, exact: true }).click();
      await rest(row);
      await page.mouse.move(from, box.y + 12);
      const drawAgain = await holdFrames(page);
      await page.mouse.down();
      await page.mouse.move(from - 150, box.y + 12, { steps: 2 });
      await page.mouse.up();
      await drawAgain();
      await rest(row);
      expect(Math.abs((await positionOf(row)) - (await placeOf(row, slide)))).toBeLessThanOrEqual(
        1,
      );
      await expect(currentDot(page, NAME)).toHaveAccessibleName(`Go to Slide ${slide}`);
    });
  }

  // The slide the drag lands on is current from the release, so Next goes on from it.
  for (const [button, slide] of [
    ['Next', 3],
    ['Go to Slide 5', 5],
  ] as const) {
    test(`of ${button} during the glide after a drag`, async ({ page }) => {
      await open(page);
      const row = rowOf(page, NAME);
      await row.scrollIntoViewIfNeeded();
      const box = (await row.boundingBox())!;
      await page.mouse.move(box.x + box.width * 0.8, box.y + 12);
      await page.mouse.down();
      await page.mouse.move(box.x + box.width * 0.6, box.y + 12, { steps: 5 });
      await page.mouse.up();
      await page.getByTestId(NAME).getByRole('button', { name: button, exact: true }).click();
      await rest(row);
      expect(Math.abs((await positionOf(row)) - (await placeOf(row, slide)))).toBeLessThanOrEqual(
        1,
      );
      await expect(currentDot(page, NAME)).toHaveAccessibleName(`Go to Slide ${slide}`);
    });
  }
});

test('the slide beside the last can be used', async ({ page }) => {
  await open(page);
  const name = 'ltr-start-2';
  const row = rowOf(page, name);
  await row.scrollIntoViewIfNeeded();
  await dot(page, name, 7).click();
  await rest(row);
  const slide = row.locator('.cinder-carousel__slide').nth(5);
  await expect(slide).not.toHaveAttribute('inert');
  await expect(slide).not.toHaveAttribute('aria-hidden');
  await expect(slide.locator('[data-active="true"]')).toBeVisible();
  await expect(row.locator('.cinder-carousel__slide').nth(4)).toHaveAttribute('inert');
  await slide.getByRole('button', { name: 'Pick Slide 6' }).click();
  await expect(page.getByTestId('clicked')).toHaveText('button Slide 6');
});

test.describe('the dot names the slide at rest', () => {
  test('after a scroll by arrow key', async ({ page }) => {
    await open(page);
    const name = 'ltr-start-1';
    const row = rowOf(page, name);
    await row.scrollIntoViewIfNeeded();
    // A control in the slide keeps its keys, so the browser scrolls the row and not the carousel.
    await row.getByRole('button', { name: 'Pick Slide 1' }).focus();
    await page.keyboard.press('ArrowRight');
    await expect.poll(() => positionOf(row)).toBeGreaterThan(0);
    await rest(row);
    expect(Math.abs((await positionOf(row)) - (await placeOf(row, 2)))).toBeLessThanOrEqual(1);
    await expect(currentDot(page, name)).toHaveAccessibleName('Go to Slide 2');
  });

  for (const behavior of ['smooth', 'instant'] as const) {
    test(`after a ${behavior} scroll by a script, at rest and through a move`, async ({ page }) => {
      await open(page);
      const name = 'ltr-start-1';
      const row = rowOf(page, name);
      const third = await placeOf(row, 3);
      const scroll = () =>
        row.evaluate((element, options) => element.scrollTo(options), { left: third, behavior });
      await scroll();
      await rest(row);
      await expect(currentDot(page, name)).toHaveAccessibleName('Go to Slide 3');

      await setOff(page, name);
      await scroll();
      await rest(row);
      expect(Math.abs((await positionOf(row)) - third)).toBeLessThanOrEqual(1);
      await expect(currentDot(page, name)).toHaveAccessibleName('Go to Slide 3');
    });
  }

  test('in a centered carousel still on its first slide', async ({ page }) => {
    await open(page);
    const name = 'ltr-center-3';
    const row = rowOf(page, name);
    await row.scrollIntoViewIfNeeded();
    await row.evaluate((element) => element.scrollTo({ left: 30, behavior: 'instant' }));
    await rest(row);
    await row.evaluate((element) => element.scrollTo({ left: 0, behavior: 'instant' }));
    await rest(row);
    expect(await positionOf(row)).toBe(0);
    await expect(currentDot(page, name)).toHaveAccessibleName('Go to Slide 1');
  });
});
