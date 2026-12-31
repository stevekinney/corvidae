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
const SCREENS = [
  { width: 320, height: 568, text: 100 },
  { width: 390, height: 664, text: 100 },
  { width: 640, height: 360, text: 100 },
  { width: 1280, height: 400, text: 100 },
  { width: 320, height: 568, text: 200 },
] as const;

type Query = {
  direction: Direction;
  count: number;
  spot: (typeof SPOTS)[number] | 'flow';
  text?: number;
  dir?: 'ltr' | 'rtl';
  surface?: 'page' | 'modal';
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
  if (query.surface === 'modal') {
    await page.getByRole('button', { name: 'Open dialog', exact: true }).click();
  }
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
      // Only a dialog that clips: Cinder's `Modal` lets its anchored surfaces out.
      const holder = list.closest('dialog');
      const dialog =
        holder && getComputedStyle(holder).overflow !== 'visible'
          ? holder.getBoundingClientRect()
          : undefined;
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

for (const { width, height, text } of SCREENS) {
  for (const direction of DIRECTIONS) {
    for (const count of [3, 5, 8, 10]) {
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
}

for (const direction of DIRECTIONS) {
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

  for (const { width, height, text } of SCREENS) {
    test(`each direction's farthest action, ${width}x${height} at ${text}%`, async ({ page }) => {
      await resizeAndSettle(page, { width, height });
      const session = await page.context().newCDPSession(page);
      const missed: string[] = [];
      for (const direction of DIRECTIONS) {
        await start(page, { direction, count: 10, spot: 'middle', text });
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
  }
});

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

for (const direction of ['left', 'right'] as const) {
  test(`${direction}: a row that fits on neither side scrolls sideways`, async ({ page }) => {
    await resizeAndSettle(page, { width: 1280, height: 400 });
    await start(page, { direction, count: 10, spot: 'middle' });
    const found = await shape(page);
    // The side `speed-dial-side.ts` picks: neither row fits, and it holds more than a column.
    expect(found.direction).toBe(direction);
    expect(found.across).toBeGreaterThan(0);
    expect(found.along).toBeLessThanOrEqual(0);
  });
}

// What a dial that fits looks like does not change: nothing scrolls, and it stands off its trigger
// by the offset and the padding inside it.
for (const { width, height, count } of [
  { width: 1280, height: 800, count: 3 },
  { width: 390, height: 664, count: 4 },
]) {
  for (const direction of DIRECTIONS) {
    test(`${direction}: ${count} actions at ${width}x${height} fit, and do not scroll`, async ({
      page,
    }) => {
      await resizeAndSettle(page, { width, height });
      await start(page, { direction, count, spot: 'middle' });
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
}

/** Every action of the dial as it stands, by the wheel and then by focus from the first again. */
async function expectAllReached(page: Page, count: number): Promise<void> {
  expect(await missedByFocus(page, count)).toEqual([]);
  expect(await missedByWheel(page, count)).toEqual([]);
}

for (const direction of DIRECTIONS) {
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

  test(`${direction}: right to left, each can be reached`, async ({ page }) => {
    await resizeAndSettle(page, { width: 640, height: 360 });
    await start(page, { direction, count: 8, spot: 'middle', dir: 'rtl' });
    await expectAllReached(page, 8);
  });

  test(`${direction}: inside a Modal, each can be reached`, async ({ page }) => {
    await resizeAndSettle(page, { width: 390, height: 664 });
    await start(page, { direction, count: 8, spot: 'flow', surface: 'modal' });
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

  test(`${direction}: a press on the glyph opens it, and Tab goes on`, async ({ page }) => {
    await resizeAndSettle(page, { width: 640, height: 360 });
    await load(page, { direction, count: 5, spot: 'middle' });
    const glyph = (await trigger(page).getByText('+').boundingBox())!;
    await page.mouse.click(glyph.x + glyph.width / 2, glyph.y + glyph.height / 2);
    await expect(panel(page)).toHaveAttribute('data-cinder-position-ready', 'true');
    await settle(page);
    expect(await missedByFocus(page, 5)).toEqual([]);
  });
}
