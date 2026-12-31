/// <reference lib="dom" />
/**
 * COR-3719: a mounted `SpeedDial` with more actions than its side of the trigger holds scrolls to
 * them. `speed-dial-fit.svelte` draws one dial, chosen by the query.
 */
import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import { expect, test, type CDPSession, type Page } from '@playwright/test';
import { fixtureRoute } from '../../../../testing/testing/src/playwright/layout-fixture.ts';

const DIRECTIONS = ['up', 'down', 'left', 'right'] as const;
type Direction = (typeof DIRECTIONS)[number];
const SPOTS = ['middle', 'top-left', 'bottom-right', 'left'] as const;
/** A side that runs from its trigger towards where scrolling starts, and one that runs away. */
const BACKWARDS = ['up', 'left'] as const;

type Query = {
  direction: Direction;
  count: number;
  spot: (typeof SPOTS)[number] | 'flow' | 'inflow';
  text?: number;
  dir?: 'ltr' | 'rtl';
  surface?: 'page' | 'dialog';
};

const trigger = (page: Page) => page.getByRole('button', { name: 'Quick actions', exact: true });
const PANEL = '.cinder-speed-dial__actions[data-cinder-open]';
const panel = (page: Page) => page.locator(PANEL);

/** What a page reported while a test ran: a ResizeObserver loop is one. */
function watchErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });
  return errors;
}

async function load(page: Page, query: Query): Promise<void> {
  const search = new URLSearchParams(
    Object.entries(query).map(([name, value]) => [name, String(value)]),
  );
  await page.goto(`${fixtureRoute('speed-dial-fit')}&${search}`, { waitUntil: 'load' });
  await expect(trigger(page)).toBeVisible();
}

/** Waits until the open dial has been in one place, scrolled to one offset, for eight frames. */
async function settle(page: Page): Promise<void> {
  await page.evaluate(
    (selector) =>
      new Promise<void>((resolve) => {
        let last = '';
        let still = 0;
        const read = () => {
          const list = document.querySelector<HTMLElement>(selector);
          const box = list?.getBoundingClientRect();
          const now = list
            ? [box!.x, box!.y, box!.width, box!.height, list.scrollLeft, list.scrollTop].join()
            : '';
          still = now === last ? still + 1 : 0;
          last = now;
          if (still >= 8) resolve();
          else requestAnimationFrame(read);
        };
        requestAnimationFrame(read);
      }),
    PANEL,
  );
}

async function open(page: Page): Promise<void> {
  await trigger(page).click();
  await expect(panel(page)).toHaveAttribute('data-cinder-position-ready', 'true');
  await settle(page);
}

async function start(page: Page, query: Query): Promise<void> {
  await load(page, query);
  await open(page);
}

type Reading = {
  /** How far the action's circle and label stick out of what can be seen, on each axis. */
  dx: number;
  dy: number;
  underTrigger: boolean;
  pressable: boolean;
  /** A point of an action that is in view, to turn the wheel over. */
  aim: { x: number; y: number };
};

/** One action's circle and label, against the screen and the panel's visible box. */
async function reading(page: Page, index: number): Promise<Reading> {
  return page.evaluate(
    ({ selector, index }) => {
      const list = document.querySelector<HTMLElement>(selector)!;
      const actions = [...list.querySelectorAll<HTMLElement>('.cinder-speed-dial-action')];
      const around = list.getBoundingClientRect();
      const screen = document.documentElement;
      // The `dialog` surface clips what is inside it.
      const dialog = list.closest('dialog')?.getBoundingClientRect();
      const frame = {
        left: Math.max(around.left, 0, dialog?.left ?? 0),
        top: Math.max(around.top, 0, dialog?.top ?? 0),
        right: Math.min(around.right, screen.clientWidth, dialog?.right ?? Infinity),
        bottom: Math.min(around.bottom, screen.clientHeight, dialog?.bottom ?? Infinity),
      };
      const boxOf = (action: HTMLElement) => {
        const parts = [...action.children].map((part) => part.getBoundingClientRect());
        return {
          left: Math.min(...parts.map((part) => part.left)),
          top: Math.min(...parts.map((part) => part.top)),
          right: Math.max(...parts.map((part) => part.right)),
          bottom: Math.max(...parts.map((part) => part.bottom)),
        };
      };
      const past = (low: number, high: number, min: number, max: number) =>
        low < min - 1 ? low - min : high > max + 1 ? high - max : 0;
      const box = boxOf(actions[index]!);
      const button = document
        .querySelector('.cinder-speed-dial__trigger button')!
        .getBoundingClientRect();
      const overlap =
        Math.min(box.right, button.right) - Math.max(box.left, button.left) > 1 &&
        Math.min(box.bottom, button.bottom) - Math.max(box.top, button.top) > 1;
      const circle = actions[index]!.querySelector('button')!.getBoundingClientRect();
      const hit = document.elementFromPoint(
        circle.x + circle.width / 2,
        circle.y + circle.height / 2,
      );
      // The circle with the most of itself in view.
      const shown = actions
        .map((action) => action.querySelector('button')!.getBoundingClientRect())
        .map((part) => {
          const left = Math.max(part.left, frame.left);
          const right = Math.min(part.right, frame.right);
          const top = Math.max(part.top, frame.top);
          const bottom = Math.min(part.bottom, frame.bottom);
          const area = Math.max(0, right - left) * Math.max(0, bottom - top);
          return { area, x: (left + right) / 2, y: (top + bottom) / 2 };
        })
        .reduce((best, next) => (next.area > best.area ? next : best));
      return {
        dx: past(box.left, box.right, frame.left, frame.right),
        dy: past(box.top, box.bottom, frame.top, frame.bottom),
        underTrigger: overlap,
        pressable: actions[index]!.contains(hit),
        aim: { x: shown.x, y: shown.y },
      };
    },
    { selector: PANEL, index },
  );
}

const inView = { dx: 0, dy: 0, underTrigger: false, pressable: true };

function where({ aim: _aim, ...rest }: Reading) {
  return rest;
}

/** Turns the wheel over an action until this one is in view, or the list stops moving. */
async function wheelTo(page: Page, index: number): Promise<Reading> {
  let now = await reading(page, index);
  for (let turn = 0; turn < 4 && (now.dx !== 0 || now.dy !== 0); turn += 1) {
    await page.mouse.move(now.aim.x, now.aim.y);
    await page.mouse.wheel(
      Math.round(now.dx + Math.sign(now.dx)),
      Math.round(now.dy + Math.sign(now.dy)),
    );
    await settle(page);
    now = await reading(page, index);
  }
  return now;
}

/** The actions, by what went wrong, that the wheel could not bring into view. */
async function missedByWheel(page: Page, count: number): Promise<string[]> {
  const missed: string[] = [];
  // From the far end to the near one and back, so each way is turned.
  const indexes = [...Array(count).keys()];
  for (const index of [...indexes.toReversed(), 0]) {
    const found = where(await wheelTo(page, index));
    if (JSON.stringify(found) !== JSON.stringify(inView)) {
      missed.push(`wheel ${index}: ${JSON.stringify(found)}`);
    }
  }
  return missed;
}

/** The actions that are not wholly in view once Tab has moved focus to them. */
async function missedByFocus(page: Page, count: number): Promise<string[]> {
  const missed: string[] = [];
  const buttons = panel(page).locator('button');
  await expect(buttons.first()).toBeFocused();
  for (let index = 0; index < count; index += 1) {
    if (index > 0) await page.keyboard.press('Tab');
    await expect(buttons.nth(index)).toBeFocused();
    await settle(page);
    const found = where(await reading(page, index));
    if (JSON.stringify(found) !== JSON.stringify(inView)) {
      missed.push(`focus ${index}: ${JSON.stringify(found)}`);
    }
  }
  return missed;
}

// Every case loads its own page, so the matrix is shared between the workers.
test.describe.configure({ mode: 'parallel' });

test.beforeEach(async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
});

// The corners of the directions, counts, screens and text sizes that have failed on their own.
for (const { directions, count, width, height, text } of [
  { directions: BACKWARDS, count: 8, width: 640, height: 360, text: 100 },
  { directions: BACKWARDS, count: 10, width: 320, height: 568, text: 200 },
  { directions: ['down', 'right'], count: 5, width: 640, height: 360, text: 100 },
  { directions: ['down', 'right'], count: 10, width: 1280, height: 400, text: 100 },
] as const) {
  for (const direction of directions) {
    test(`${direction}, ${count} actions, ${width}x${height} at ${text}%: each can be reached`, async ({
      page,
    }) => {
      await resizeAndSettle(page, { width, height });
      const errors = watchErrors(page);
      const missed: string[] = [];
      for (const spot of SPOTS) {
        await start(page, { direction, count, spot, text });
        for (const miss of await missedByFocus(page, count)) missed.push(`${spot} ${miss}`);
        for (const miss of await missedByWheel(page, count)) missed.push(`${spot} ${miss}`);
      }
      expect(missed).toEqual([]);
      expect(errors).toEqual([]);
    });
  }
}

for (const direction of BACKWARDS) {
  for (const text of [150, 200]) {
    test(`${direction} at 640x360 with ${text}% text: each focused action is whole`, async ({
      page,
    }) => {
      await resizeAndSettle(page, { width: 640, height: 360 });
      const missed: string[] = [];
      for (const spot of SPOTS) {
        await start(page, { direction, count: 8, spot, text });
        for (const miss of await missedByFocus(page, 8)) missed.push(`${spot} ${miss}`);
      }
      expect(missed).toEqual([]);
    });
  }
}

/** A finger put on an action and drawn the way the content has to go, past the touch slop. */
async function drag(session: CDPSession, { dx, dy, aim }: Reading): Promise<void> {
  const travel = (distance: number) =>
    distance === 0 ? 0 : -(distance + Math.sign(distance) * 16);
  const at = (share: number) => [{ x: aim.x + travel(dx) * share, y: aim.y + travel(dy) * share }];
  await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: at(0) });
  for (let step = 1; step <= 8; step += 1) {
    await session.send('Input.dispatchTouchEvent', {
      type: 'touchMove',
      touchPoints: at(step / 8),
    });
  }
  await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
}

test.describe('by a swipe', () => {
  // Chromium's alone: the other engines' projects leave this group out, as only it can swipe.
  test.use({ hasTouch: true });

  test("each direction's farthest action, 640x360", async ({ page }) => {
    await resizeAndSettle(page, { width: 640, height: 360 });
    const session = await page.context().newCDPSession(page);
    const missed: string[] = [];
    for (const direction of DIRECTIONS) {
      await start(page, { direction, count: 10, spot: 'middle' });
      for (const index of [9, 0]) {
        let now = await reading(page, index);
        for (let swipe = 0; swipe < 4 && (now.dx !== 0 || now.dy !== 0); swipe += 1) {
          await drag(session, now);
          await settle(page);
          now = await reading(page, index);
        }
        const found = where(now);
        if (JSON.stringify(found) !== JSON.stringify(inView)) {
          missed.push(`${direction} ${index}: ${JSON.stringify(found)}`);
        }
      }
    }
    expect(missed).toEqual([]);
  });
});

/** The side of the trigger the open list is on. */
const sideOf = (page: Page) => panel(page).getAttribute('data-cinder-direction');

/** The panel's side, whether each axis holds more than it shows, and how far it keeps off. */
async function shape(page: Page) {
  return page.evaluate((selector) => {
    const list = document.querySelector<HTMLElement>(selector)!;
    return {
      direction: list.dataset['cinderDirection']!,
      across: list.scrollWidth - list.clientWidth,
      along: list.scrollHeight - list.clientHeight,
    };
  }, PANEL);
}

test('left: a row that fits on neither side scrolls sideways', async ({ page }) => {
  await resizeAndSettle(page, { width: 1280, height: 400 });
  await start(page, { direction: 'left', count: 10, spot: 'middle' });
  const found = await shape(page);
  // The side `speed-dial-side.ts` picks: neither row fits, and it holds more than a column.
  expect(found.direction).toBe('left');
  expect(found.across).toBeGreaterThan(0);
  expect(found.along).toBeLessThanOrEqual(0);
});

// What a dial that fits looks like does not change: nothing scrolls, and it stands off its trigger
// by the offset and the padding inside it.
for (const direction of BACKWARDS) {
  test(`${direction}: 4 actions at 390x664 fit, and do not scroll`, async ({ page }) => {
    await resizeAndSettle(page, { width: 390, height: 664 });
    await start(page, { direction, count: 4, spot: 'middle' });
    const found = await shape(page);
    expect(found.across).toBeLessThanOrEqual(0);
    expect(found.along).toBeLessThanOrEqual(0);
    const [button, list] = await Promise.all([
      trigger(page).boundingBox(),
      panel(page).boundingBox(),
    ]);
    const apart = Math.max(
      button!.x - (list!.x + list!.width),
      list!.x - (button!.x + button!.width),
      button!.y - (list!.y + list!.height),
      list!.y - (button!.y + button!.height),
    );
    expect(Math.abs(apart - 4)).toBeLessThanOrEqual(1);
  });
}

const scrolled = (page: Page) =>
  page.evaluate((selector) => {
    const list = document.querySelector<HTMLElement>(selector)!;
    return {
      page: Math.round(window.scrollY),
      list: Math.round(Math.abs(list.scrollTop) + Math.abs(list.scrollLeft)),
    };
  }, PANEL);

/** How far the page has scrolled. */
const pageOffset = (page: Page) => page.evaluate(() => Math.round(window.scrollY));

/** Puts the pointer on the first action's label, once. */
async function pointAtFirst(page: Page): Promise<void> {
  const label = (await panel(page)
    .locator('.cinder-speed-dial-action__label')
    .first()
    .boundingBox())!;
  await page.mouse.move(label.x + label.width / 2, label.y + label.height / 2);
}

// WebKit does not scroll the list itself, so the component takes the turn there. Elsewhere taking it
// would give up the engine's hold of a gesture on the list, and the first gap under a still pointer
// would hand the rest to the page. Of the three engines on Linux, only Firefox holds a synthetic
// gesture, so only there is the whole of it read.
test('a gesture under a still pointer scrolls the list and leaves the page', async ({
  page,
  browserName,
}) => {
  await resizeAndSettle(page, { width: 390, height: 664 });
  await start(page, { direction: 'down', count: 10, spot: 'flow' });
  await page.evaluate(() => {
    window.addEventListener('wheel', (event) => {
      document.body.dataset['cancelled'] ??= String(event.defaultPrevented);
    });
  });
  await pointAtFirst(page);
  for (let turn = 0; turn < 5; turn += 1) {
    await page.mouse.wheel(0, 44);
    await settle(page);
  }
  await expect(page.locator('body')).toHaveAttribute(
    'data-cancelled',
    String(browserName === 'webkit'),
  );
  if (browserName === 'firefox') {
    const found = await scrolled(page);
    expect(found.page).toBe(0);
    expect(Math.abs(found.list - 220)).toBeLessThanOrEqual(2);
  }
});

test('a wheel over a dial that fits scrolls the page', async ({ page }) => {
  await resizeAndSettle(page, { width: 1280, height: 800 });
  await start(page, { direction: 'down', count: 3, spot: 'flow' });
  await pointAtFirst(page);
  await page.mouse.wheel(0, 120);
  await expect.poll(() => pageOffset(page)).toBeGreaterThan(0);
});

test('a plain wheel over a row that overflows scrolls the page', async ({ page }) => {
  await resizeAndSettle(page, { width: 1280, height: 400 });
  await start(page, { direction: 'left', count: 10, spot: 'flow' });
  await pointAtFirst(page);
  // Not zero in every engine: opening focuses the first action, and Chromium may spend the one
  // pixel its rounding leaves before a row's start on the room the list keeps for focus.
  const { list: opened } = await scrolled(page);
  await page.mouse.wheel(0, 120);
  await expect.poll(() => pageOffset(page)).toBeGreaterThan(0);
  const { list } = await scrolled(page);
  expect(list).toBe(opened);
});

// Content above the trigger grows or shrinks: nothing scrolls and nothing changes size.
for (const { direction, from, to } of [
  { direction: 'down', from: '10vh', to: '55vh' },
  { direction: 'up', from: '70vh', to: '35vh' },
] as const) {
  test(`${direction}: it follows a trigger the page moves, and fits there`, async ({ page }) => {
    await resizeAndSettle(page, { width: 390, height: 664 });
    await load(page, { direction, count: 10, spot: 'inflow' });
    const contentAbove = (size: string) =>
      page.evaluate((size) => {
        document.querySelector<HTMLElement>('.fit-above')!.style.blockSize = size;
      }, size);
    await contentAbove(from);
    await open(page);
    expect(await sideOf(page)).toBe(direction);
    await contentAbove(to);
    await settle(page);
    const [button, list] = await Promise.all([
      trigger(page).boundingBox(),
      panel(page).boundingBox(),
    ]);
    const apart = Math.max(
      button!.y - (list!.y + list!.height),
      list!.y - (button!.y + button!.height),
    );
    expect(Math.abs(apart - 4)).toBeLessThanOrEqual(1);
    expect(list!.y).toBeGreaterThanOrEqual(0);
    expect(list!.y + list!.height).toBeLessThanOrEqual(664);
  });
}

test('a focused action stays in view when the screen turns', async ({ page }) => {
  await resizeAndSettle(page, { width: 390, height: 664 });
  await start(page, { direction: 'up', count: 8, spot: 'middle' });
  const buttons = panel(page).locator('button');
  await expect(buttons.first()).toBeFocused();
  for (let index = 1; index < 5; index += 1) await page.keyboard.press('Tab');
  await settle(page);
  await resizeAndSettle(page, { width: 640, height: 360 });
  await settle(page);
  await expect(buttons.nth(4)).toBeFocused();
  expect(where(await reading(page, 4))).toEqual(inView);
});

test('a row goes back to its side when the screen has room for it again', async ({ page }) => {
  await resizeAndSettle(page, { width: 390, height: 664 });
  await start(page, { direction: 'right', count: 5, spot: 'middle' });
  expect(await sideOf(page)).not.toBe('right');
  await resizeAndSettle(page, { width: 1280, height: 800 });
  await settle(page);
  expect(await sideOf(page)).toBe('right');
});

test('inside a dialog that clips, each can be reached', async ({ page }) => {
  await resizeAndSettle(page, { width: 640, height: 600 });
  await start(page, { direction: 'down', count: 10, spot: 'middle', surface: 'dialog' });
  await expectAllReached(page, 10);
});

/** The sides the open list is on over the next 60 frames, each run of the same side once. */
const sidesOverFrames = (page: Page) =>
  page.evaluate(async (selector) => {
    const seen: string[] = [];
    for (let frame = 0; frame < 60; frame += 1) {
      await new Promise((resolve) => requestAnimationFrame(resolve));
      const side =
        document.querySelector<HTMLElement>(selector)!.dataset['cinderDirection'] ?? 'none';
      if (side !== seen.at(-1)) seen.push(side);
    }
    return seen;
  }, PANEL);

// A positioner that may flip answers a clipping dialog with the other side, which gives the list
// another cap, which flips it back.
for (const [width, height] of [
  [568, 320],
  [768, 500],
] as const) {
  test(`left: in a dialog that clips, it keeps one side, ${width}x${height}`, async ({ page }) => {
    await resizeAndSettle(page, { width, height });
    await load(page, { direction: 'left', count: 4, spot: 'middle', surface: 'dialog' });
    await trigger(page).click();
    await expect(panel(page)).toHaveAttribute('data-cinder-position-ready', 'true');
    expect(await sidesOverFrames(page)).toHaveLength(1);
  });
}

for (const direction of ['left', 'right'] as const) {
  test(`${direction}: in a corner of a phone, it keeps one side`, async ({ page }) => {
    await resizeAndSettle(page, { width: 320, height: 568 });
    for (const spot of ['top-left', 'bottom-right'] as const) {
      await load(page, { direction, count: 10, spot });
      await trigger(page).click();
      await expect(panel(page)).toHaveAttribute('data-cinder-position-ready', 'true');
      expect(await sidesOverFrames(page)).toHaveLength(1);
    }
  });
}

// A `left` dial that found no room for a row is a column, which has no side to hold to.
for (const moved of ['by scrolling the page', 'by content above it'] as const) {
  test(`left: a column whose trigger is moved ${moved} takes the roomy side`, async ({ page }) => {
    await resizeAndSettle(page, { width: 390, height: 664 });
    await load(page, { direction: 'left', count: 10, spot: 'inflow' });
    const contentAbove = (size: string) =>
      page.evaluate((size) => {
        document.querySelector<HTMLElement>('.fit-above')!.style.blockSize = size;
      }, size);
    await contentAbove('900px');
    await page.evaluate(() => window.scrollTo(0, 340));
    await open(page);
    expect(await sideOf(page)).toBe('up');
    // Which side of the trigger the list is drawn on, on every frame from before the move.
    await page.evaluate((selector) => {
      const drawn: string[] = [];
      const read = () => {
        const list = document.querySelector<HTMLElement>(selector)!.getBoundingClientRect();
        const button = document
          .querySelector('.cinder-speed-dial__trigger button')!
          .getBoundingClientRect();
        const side =
          list.bottom <= button.top + 1
            ? 'up'
            : list.top >= button.bottom - 1
              ? 'down'
              : list.right <= button.left + 1
                ? 'left'
                : list.left >= button.right - 1
                  ? 'right'
                  : 'over';
        if (side !== drawn.at(-1)) drawn.push(side);
        document.body.dataset['drawn'] = drawn.join();
        requestAnimationFrame(read);
      };
      read();
    }, PANEL);
    if (moved === 'by scrolling the page') await page.evaluate(() => window.scrollBy(0, 400));
    else await contentAbove('500px');
    await settle(page);
    expect(await sideOf(page)).toBe('down');
    expect((await panel(page).boundingBox())!.height).toBeGreaterThan(300);
    // `over` is the frame before the positioner has moved the list after its trigger.
    await expect(page.locator('body')).toHaveAttribute('data-drawn', /^up,(over,)?down$/);
  });
}

// Inside a dialog the list is placed in the dialog's own box, so a dialog that scrolls carries it
// along without moving it there, while its room changes.
test('down: in a dialog that scrolls, the room follows the trigger', async ({ page }) => {
  await resizeAndSettle(page, { width: 640, height: 600 });
  await load(page, { direction: 'down', count: 10, spot: 'middle', surface: 'dialog' });
  await page.evaluate(() => {
    const dialog = document.querySelector('dialog')!;
    dialog.style.overflow = 'auto';
    const tall = document.createElement('div');
    tall.style.height = '900px';
    dialog.append(tall);
  });
  await open(page);
  const height = async () => (await panel(page).boundingBox())!.height;
  const before = await height();
  await page.evaluate(() => (document.querySelector('dialog')!.scrollTop = 120));
  await settle(page);
  expect(Math.abs((await height()) - before - 120)).toBeLessThanOrEqual(2);
});

// The gap between two actions shows nothing, so a fade no wider than it can leave a row looking
// complete. At every width, part of a button or a label's words is under the fade.
test('right: at rest, a row with more shows something fading away', async ({ page }) => {
  const bare: string[] = [];
  for (let width = 1180; width <= 1436; width += 8) {
    await resizeAndSettle(page, { width, height: 400 });
    await start(page, { direction: 'right', count: 10, spot: 'middle' });
    const shown = await page.evaluate((selector) => {
      const list = document.querySelector<HTMLElement>(selector)!;
      const around = list.getBoundingClientRect();
      const [, most, share] = /min\(([\d.]+)px, ([\d.]+)%\)/.exec(
        getComputedStyle(list).scrollPaddingRight,
      )!;
      const fade = Math.min(Number(most), (around.width * Number(share)) / 100);
      const drawn = [...list.querySelectorAll<HTMLElement>('.cinder-speed-dial-action')].flatMap(
        (action) => {
          const words = document.createRange();
          words.selectNodeContents(action.querySelector('.cinder-speed-dial-action__label')!);
          return [words, action.querySelector('button')!].map((part) =>
            part.getBoundingClientRect(),
          );
        },
      );
      return Math.max(
        ...drawn.map(
          (part) => Math.min(part.right, around.right) - Math.max(part.left, around.right - fade),
        ),
      );
    }, PANEL);
    if (shown < 16) bare.push(`${width}: ${shown.toFixed(1)}`);
  }
  expect(bare).toEqual([]);
});

// Scrollbars that take room: the list brings them up, they move the trigger, and a room read with
// the list in the dialog gives another side, without end. Headless browsers hide them unless told
// not to, which is a browser's to decide, so this case launches its own.
for (const direction of ['left', 'right'] as const) {
  test(`${direction}: in a dialog that scrolls with real scrollbars, it opens and settles`, async ({
    playwright,
    browserName,
    baseURL,
  }) => {
    const browser = await playwright[browserName].launch({
      ignoreDefaultArgs: ['--hide-scrollbars'],
    });
    try {
      const page = await browser.newPage({ baseURL: baseURL!, reducedMotion: 'reduce' });
      await resizeAndSettle(page, { width: 320, height: 256 });
      await load(page, { direction, count: 4, spot: 'middle', surface: 'dialog' });
      // A page in that loop answers nothing, so it counts its own changes of the open list and
      // takes the scrollbars away at the hundredth, which ends the loop for the check below.
      await page.evaluate(() => {
        const dialog = document.querySelector('dialog')!;
        dialog.style.overflow = 'auto';
        let last = '';
        let changes = 0;
        new MutationObserver(() => {
          const list = dialog.ownerDocument.querySelector('.cinder-speed-dial__actions');
          const now = `${list?.getAttribute('data-cinder-direction')} ${list?.getAttribute('style')}`;
          if (now === last) return;
          last = now;
          changes += 1;
          document.body.dataset['changes'] = String(changes);
          if (changes === 100) dialog.style.overflow = 'hidden';
        }).observe(document.body, {
          subtree: true,
          attributeFilter: ['data-cinder-direction', 'style'],
        });
      });
      await open(page);
      expect(await sidesOverFrames(page)).toHaveLength(1);
      expect(Number(await page.locator('body').getAttribute('data-changes'))).toBeLessThan(100);
    } finally {
      await browser.close();
    }
  });
}

/** Which ends of the list are faded, by the side of the screen they are on. */
const faded = (page: Page) =>
  page.evaluate((selector) => {
    const list = document.querySelector<HTMLElement>(selector)!;
    const row = ['left', 'right'].includes(list.dataset['cinderDirection']!);
    const has = (name: string) => list.hasAttribute(`data-cinder-overflows${name}`);
    return {
      ends: row ? [has('-inline-start'), has('-inline-end')] : [has('-start'), has('')],
      mask: getComputedStyle(list).maskImage !== 'none',
    };
  }, PANEL);

/** Scrolls the list to a share of its way from where it rests. */
async function scrollTo(page: Page, share: number): Promise<void> {
  await page.evaluate(
    ({ selector, share }) => {
      const list = document.querySelector<HTMLElement>(selector)!;
      const side = list.dataset['cinderDirection']!;
      const sign = side === 'up' || side === 'left' ? -1 : 1;
      list.scrollTo({
        top: sign * share * (list.scrollHeight - list.clientHeight),
        left: sign * share * (list.scrollWidth - list.clientWidth),
        behavior: 'instant',
      });
    },
    { selector: PANEL, share },
  );
  await settle(page);
}

// Each side of the trigger, where the list holds less than its ten actions.
for (const { direction, screen, atRest } of [
  { direction: 'up', screen: { width: 390, height: 664 }, atRest: [true, false] },
  { direction: 'down', screen: { width: 390, height: 664 }, atRest: [false, true] },
  { direction: 'left', screen: { width: 1280, height: 400 }, atRest: [true, false] },
  { direction: 'right', screen: { width: 1280, height: 400 }, atRest: [false, true] },
] as const) {
  test(`${direction}: an end with more past it fades, and no other`, async ({ page }) => {
    await resizeAndSettle(page, screen);
    await start(page, { direction, count: 10, spot: 'middle' });
    expect(await sideOf(page)).toBe(direction);
    expect(await faded(page)).toEqual({ ends: [...atRest], mask: true });
    await scrollTo(page, 0.5);
    expect(await faded(page)).toEqual({ ends: [true, true], mask: true });
    await scrollTo(page, 1);
    expect(await faded(page)).toEqual({ ends: [...atRest].toReversed(), mask: true });
  });

  test(`${direction}: a focused action stands clear of the fade`, async ({ page }) => {
    await resizeAndSettle(page, screen);
    await start(page, { direction, count: 10, spot: 'middle' });
    const buttons = panel(page).locator('button');
    await expect(buttons.first()).toBeFocused();
    const under: string[] = [];
    for (let index = 1; index < 10; index += 1) {
      await page.keyboard.press('Tab');
      await expect(buttons.nth(index)).toBeFocused();
      await settle(page);
      const overlap = await page.evaluate((selector) => {
        const list = document.querySelector<HTMLElement>(selector)!;
        const side = list.dataset['cinderDirection']!;
        const row = side === 'left' || side === 'right';
        const action = document.activeElement!.closest('.cinder-speed-dial-action')!;
        const box = action.getBoundingClientRect();
        const around = list.getBoundingClientRect();
        const style = getComputedStyle(list);
        const size = row ? around.width : around.height;
        // The fade's size, which the list also takes as its scroll padding: `min(Apx, B%)`.
        const [, most, share] = /min\(([\d.]+)px, ([\d.]+)%\)/.exec(
          row ? style.scrollPaddingLeft : style.scrollPaddingTop,
        )!;
        const fade = Math.min(Number(most), (size * Number(share)) / 100);
        const has = (name: string) => list.hasAttribute(`data-cinder-overflows${name}`);
        const before = row ? box.left - around.left : box.top - around.top;
        const after = row ? around.right - box.right : around.bottom - box.bottom;
        return Math.max(
          has(row ? '-inline-start' : '-start') ? fade - before : 0,
          has(row ? '-inline-end' : '') ? fade - after : 0,
        );
      }, PANEL);
      if (overlap > 1) under.push(`${index}: ${overlap}`);
    }
    expect(under).toEqual([]);
  });

  test(`${direction}: a dial that fits is not masked`, async ({ page }) => {
    await resizeAndSettle(page, { width: 1280, height: 800 });
    await start(page, { direction, count: 3, spot: 'middle' });
    expect(await faded(page)).toEqual({ ends: [false, false], mask: false });
  });
}

test('a column that becomes a row that fits keeps nothing of the column', async ({ page }) => {
  await resizeAndSettle(page, { width: 390, height: 300 });
  await start(page, { direction: 'right', count: 5, spot: 'middle' });
  expect(await sideOf(page)).not.toBe('right');
  // Each axis by its own property: WebKit does not serialize two values in the shorthand.
  await expect(panel(page)).toHaveCSS('overscroll-behavior-x', 'auto');
  await expect(panel(page)).toHaveCSS('overscroll-behavior-y', 'contain');
  await resizeAndSettle(page, { width: 1280, height: 800 });
  await settle(page);
  expect(await sideOf(page)).toBe('right');
  expect(await faded(page)).toEqual({ ends: [false, false], mask: false });
  await expect(panel(page)).toHaveCSS('overscroll-behavior-x', 'auto');
  await expect(panel(page)).toHaveCSS('overscroll-behavior-y', 'auto');
  const left = await panel(page).evaluate((list) =>
    ['', '-start'].filter((name) => list.hasAttribute(`data-cinder-overflows${name}`)),
  );
  expect(left).toEqual([]);
});

/** Every action of the dial as it stands, by the wheel and then by focus from the first again. */
async function expectAllReached(page: Page, count: number): Promise<void> {
  expect(await missedByFocus(page, count)).toEqual([]);
  expect(await missedByWheel(page, count)).toEqual([]);
}

test('left: right to left, each can be reached', async ({ page }) => {
  await resizeAndSettle(page, { width: 640, height: 360 });
  await start(page, { direction: 'left', count: 8, spot: 'middle', dir: 'rtl' });
  await expectAllReached(page, 8);
});

for (const direction of BACKWARDS) {
  test(`${direction}: closed, scrolled and opened again, it fits where it is now`, async ({
    page,
  }) => {
    await resizeAndSettle(page, { width: 390, height: 664 });
    await start(page, { direction, count: 8, spot: 'flow' });
    await expectAllReached(page, 8);
    await page.keyboard.press('Escape');
    await expect(panel(page)).toHaveCount(0);
    // The trigger ends up near the top of the screen, then near the bottom.
    for (const from of [80, 584]) {
      await trigger(page).evaluate(
        (button, from) => window.scrollBy(0, button.getBoundingClientRect().y - from),
        from,
      );
      await open(page);
      await expectAllReached(page, 8);
      await page.keyboard.press('Escape');
      await expect(panel(page)).toHaveCount(0);
    }
  });

  test(`${direction}: scrolled and turned while open, it still fits`, async ({ page }) => {
    await resizeAndSettle(page, { width: 390, height: 664 });
    await start(page, { direction, count: 8, spot: 'flow' });
    await trigger(page).evaluate((button) =>
      window.scrollBy(0, button.getBoundingClientRect().y - 80),
    );
    await settle(page);
    expect(await missedByWheel(page, 8)).toEqual([]);
    await resizeAndSettle(page, { width: 664, height: 390 });
    await trigger(page).evaluate((button) =>
      button.scrollIntoView({ block: 'center', inline: 'center' }),
    );
    await settle(page);
    expect(await missedByWheel(page, 8)).toEqual([]);
    await page.keyboard.press('Escape');
    await expect(trigger(page)).toBeFocused();
    await open(page);
    await expectAllReached(page, 8);
  });

  test(`${direction}: arrows reach the last action of a long list, then it closes`, async ({
    page,
  }) => {
    await resizeAndSettle(page, { width: 640, height: 360 });
    await start(page, { direction, count: 8, spot: 'middle' });
    const buttons = panel(page).locator('button');
    await expect(buttons.first()).toBeFocused();
    const { direction: side } = await shape(page);
    // The arrow that points away from the trigger.
    const away = { up: 'ArrowUp', down: 'ArrowDown', left: 'ArrowLeft', right: 'ArrowRight' }[
      side as Direction
    ];
    for (let index = 1; index < 8; index += 1) {
      await page.keyboard.press(away);
      await expect(buttons.nth(index)).toBeFocused();
      await settle(page);
      expect(where(await reading(page, index)), `action ${index}`).toEqual(inView);
    }
    await page.keyboard.press('Escape');
    await expect(trigger(page)).toBeFocused();
    await open(page);
    await page.mouse.click(2, 2);
    await expect(panel(page)).toHaveCount(0);
  });
}
