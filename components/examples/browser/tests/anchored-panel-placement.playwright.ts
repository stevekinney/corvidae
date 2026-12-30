/// <reference lib="dom" />
import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { fixtureRoute } from '../../../../testing/testing/src/playwright/layout-fixture.ts';

// Where an anchored panel may not end up: in two places by turns, off the screen, over its own
// trigger, or behind the dialog it was opened in.

/** Painted frames a panel has to stay put for. */
const FRAMES = 120;

/** Painted frames in one place after which a panel counts as placed, for a test that asks more. */
const SETTLED_FRAMES = 12;

/** A list that is filtered or searched by typing, and where its field and panel are. */
const lists = {
  combobox: { field: '.cinder-combobox__input', panel: '.cinder-combobox__panel' },
  picker: { field: '.cinder-combobox__trigger', panel: '.cinder-combobox__panel' },
  'multi-select': { field: '.cinder-multi-select__trigger', panel: '.cinder-multi-select__panel' },
  select: { field: '.field button[role="combobox"]', panel: '.cinder-select__panel' },
} as const;

type List = keyof typeof lists;

type Query = {
  kind:
    | 'popover'
    | 'tooltip'
    | 'hover-card'
    | 'date-picker'
    | 'date-range'
    | 'speed-dial'
    | 'autocomplete'
    | List;
  footer?: 'yes';
  room?: 'tight';
  surface: 'page' | 'modal' | 'drawer';
  align: 'start' | 'near-center' | 'center' | 'end' | 'top';
  placement: string;
  dir?: 'ltr' | 'rtl';
  text?: 'short' | 'long' | 'tall';
  scrollable?: 'yes';
  options?: '1';
  filterable?: 'yes';
};

const calendarButtons = {
  'date-picker': 'Open Day calendar',
  'date-range': 'Open date range calendar',
} as const;

function triggerOf(page: Page, kind: Query['kind']) {
  if (kind in lists) return page.locator(lists[kind as List].field);
  if (kind === 'speed-dial') return page.locator('.cinder-speed-dial__trigger button');
  if (kind === 'autocomplete') return page.locator('.field input');
  const name = kind in calendarButtons ? calendarButtons[kind as 'date-picker'] : 'Show hours';
  return page.getByRole('button', { name, exact: true });
}

/** Opens the fixture's panel at `width` and returns its trigger. */
async function openPanel(page: Page, width: number, query: Query, height?: number) {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  // A phone is short as well as narrow.
  await resizeAndSettle(page, { width, height: height ?? (width < 500 ? 640 : 720) });
  const search = new URLSearchParams({ text: 'long', dir: 'ltr', ...query });
  await page.goto(`${fixtureRoute('anchored-panel-placement')}&${search}`, { waitUntil: 'load' });
  if (query.surface !== 'page') {
    await page.getByRole('button', { name: 'Open hours', exact: true }).click();
  }
  const trigger = triggerOf(page, query.kind);
  await expect(trigger).toBeVisible();
  if (query.kind === 'tooltip' || query.kind === 'hover-card') await trigger.hover();
  else await trigger.click();
  return trigger;
}

/** Every distinct box the panel was painted in over `frames` visible frames. */
async function paintedBoxes(page: Page, selector: string, frames = FRAMES): Promise<string[]> {
  return page.evaluate(
    ({ selector, frames }) =>
      new Promise<string[]>((resolve) => {
        const boxes: string[] = [];
        const sample = new MessageChannel();
        // A task posted from a frame's callback runs after that frame is painted.
        const tick = () => sample.port2.postMessage(null);
        sample.port1.addEventListener('message', () => {
          const panel = document.querySelector<HTMLElement>(selector);
          // A panel that is not yet placed is still transparent.
          if (
            panel &&
            panel.dataset['cinderPositionReady'] !== 'false' &&
            getComputedStyle(panel).visibility === 'visible'
          ) {
            const { x, y, width, height } = panel.getBoundingClientRect();
            boxes.push([x, y, width, height].map(Math.round).join(','));
          }
          if (boxes.length >= frames) resolve([...new Set(boxes)]);
          else requestAnimationFrame(tick);
        });
        sample.port1.start();
        requestAnimationFrame(tick);
      }),
    { selector, frames },
  );
}

/** Waits for the panel to stop moving. A test that says it never moved reads every frame instead. */
async function untilPlaced(page: Page, selector: string): Promise<void> {
  await expect.poll(() => paintedBoxes(page, selector, SETTLED_FRAMES)).toHaveLength(1);
}

// Right to left, the trigger at the physical left is the one aligned to the end. A trigger exactly
// at the centre overflows both sides equally, so which way it goes turns on a fraction of a pixel.
const moving = [
  { width: 768, align: 'near-center', placement: 'left', dir: 'ltr' },
  { width: 900, align: 'near-center', placement: 'left', dir: 'ltr' },
  { width: 1024, align: 'near-center', placement: 'left', dir: 'ltr' },
  { width: 1280, align: 'start', placement: 'left', dir: 'ltr' },
  { width: 1280, align: 'start', placement: 'left-start', dir: 'ltr' },
  { width: 1280, align: 'end', placement: 'left', dir: 'rtl' },
  { width: 1280, align: 'end', placement: 'left-end', dir: 'rtl' },
  { width: 768, align: 'near-center', placement: 'bottom-end', dir: 'ltr' },
  { width: 768, align: 'near-center', placement: 'top-end', dir: 'ltr' },
  { width: 800, align: 'near-center', placement: 'bottom-end', dir: 'ltr' },
  { width: 768, align: 'center', placement: 'left', dir: 'ltr' },
  { width: 768, align: 'center', placement: 'bottom-end', dir: 'ltr' },
  { width: 800, align: 'center', placement: 'bottom-end', dir: 'ltr' },
] as const;

for (const { width, align, placement, dir } of moving) {
  test(`a long popover stays in one place: ${placement}, ${align}, ${dir}, ${width}px`, async ({
    page,
  }) => {
    await openPanel(page, width, { kind: 'popover', surface: 'modal', align, placement, dir });
    expect(await paintedBoxes(page, '.cinder-popover')).toHaveLength(1);
  });
}

for (const surface of ['modal', 'drawer'] as const) {
  test(`a hover card opened in a ${surface} is painted above it`, async ({ page }) => {
    await openPanel(page, 1280, {
      kind: 'hover-card',
      surface,
      align: 'center',
      placement: 'bottom-start',
    });
    const card = page.locator('.cinder-hover-card');
    await expect(card).toBeVisible();
    expect(
      await card.evaluate((element) => {
        const { x, y, width, height } = element.getBoundingClientRect();
        const painted = document.elementFromPoint(x + width / 2, y + height / 2);
        return painted !== null && element.contains(painted);
      }),
    ).toBe(true);
  });
}

// Every date and button of an open calendar, on a phone and at full width.
for (const width of [320, 390, 1280]) {
  test.describe(`at ${width}px`, () => {
    // A phone has a touch screen, where the days are larger and the calendar taller.
    test.use(
      width < 500
        ? {
            hasTouch: true,
            // Firefox has no mobile emulation.
            isMobile: async ({ browserName }, use) => use(browserName !== 'firefox'),
          }
        : {},
    );

    for (const kind of ['date-picker', 'date-range'] as const) {
      for (const surface of ['modal', 'drawer'] as const) {
        for (const align of ['start', 'center', 'end'] as const) {
          test(`every control of a ${kind} calendar can be pressed: ${surface}, ${align}, ${width}px`, async ({
            page,
          }) => {
            await openPanel(page, width, { kind, surface, align, placement: 'bottom' });
            const calendar = page.locator('.cinder-popover .cinder-calendar');
            await expect(calendar).toBeVisible();
            await untilPlaced(page, '.cinder-popover');
            const unreachable = await calendar.evaluate((element) =>
              [...element.querySelectorAll('button')]
                .filter((button) => {
                  const { x, y, width, height } = button.getBoundingClientRect();
                  const painted = document.elementFromPoint(x + width / 2, y + height / 2);
                  return painted === null || !button.contains(painted);
                })
                .map((button) => button.getAttribute('aria-label') ?? button.textContent?.trim()),
            );
            expect(unreachable).toEqual([]);
            const panel = (await page.locator('.cinder-popover').boundingBox())!;
            const days = (await calendar.boundingBox())!;
            expect(days.x).toBeGreaterThanOrEqual(panel.x);
            expect(days.x + days.width, 'inside its panel').toBeLessThanOrEqual(
              panel.x + panel.width,
            );
            if (width === 1280) {
              // Not squeezed: as wide as its own content asks for.
              const [drawn, wanted] = await calendar.evaluate((element: HTMLElement) => {
                const drawn = element.offsetWidth;
                element.style.inlineSize = 'max-content';
                const wanted = element.offsetWidth;
                element.style.inlineSize = '';
                return [drawn, wanted];
              });
              expect(drawn).toBeGreaterThanOrEqual(wanted);
            }
          });
        }
      }
    }
  });
}

for (const kind of ['popover', 'tooltip'] as const) {
  for (const surface of ['page', 'modal', 'drawer'] as const) {
    for (const placement of ['left', 'right'] as const) {
      for (const width of [320, 390]) {
        test(`a ${placement} ${kind} with no room beside its trigger goes above or below: ${surface}, ${width}px`, async ({
          page,
        }) => {
          const trigger = await openPanel(page, width, {
            kind,
            surface,
            align: 'center',
            placement,
          });
          // A dialog's close button has a tooltip of its own, which stays hidden.
          const selector =
            kind === 'tooltip' ? '.cinder-tooltip[data-cinder-visible]' : '.cinder-popover';
          expect(await paintedBoxes(page, selector)).toHaveLength(1);
          const panel = (await page.locator(selector).boundingBox())!;
          const button = (await trigger.boundingBox())!;
          expect(panel.x).toBeGreaterThanOrEqual(0);
          expect(panel.x + panel.width).toBeLessThanOrEqual(width);
          expect(panel.y).toBeGreaterThanOrEqual(0);
          expect(panel.y + panel.height).toBeLessThanOrEqual(640);
          expect(
            panel.y >= button.y + button.height || panel.y + panel.height <= button.y,
            'clear of its trigger',
          ).toBe(true);
        });
      }
    }
  }
}

/** How far apart a panel and its trigger are, top to bottom. Negative when they overlap. */
async function distanceFrom(panel: Locator, trigger: Locator): Promise<number> {
  const above = (await panel.boundingBox())!;
  const below = (await trigger.boundingBox())!;
  return Math.max(below.y - (above.y + above.height), above.y - (below.y + below.height));
}

/** Scrolls whatever holds `target` until the target has left the top of the screen. */
async function scrollAway(target: Locator) {
  await target.evaluate((element) => {
    let holder = element.parentElement;
    while (holder && holder.scrollHeight <= holder.clientHeight + 1) holder = holder.parentElement;
    const scroller = holder ?? document.documentElement;
    scroller.scrollTop += element.getBoundingClientRect().bottom + 40;
  });
}

const widths = [320, 390, 1280] as const;

// A panel leaves the screen with its trigger when the dialog they are in scrolls.
for (const kind of [
  'popover',
  'tooltip',
  'hover-card',
  'date-picker',
  'combobox',
  'multi-select',
] as const) {
  for (const surface of ['modal', 'drawer'] as const) {
    for (const width of widths) {
      test(`a ${kind} stays with its trigger as its ${surface} scrolls, ${width}px`, async ({
        page,
      }) => {
        const query = { kind, surface, align: 'center', scrollable: 'yes' } as const;
        const trigger = await openPanel(page, width, { ...query, placement: 'bottom' });
        // A pointer that is left behind would close these two.
        if (kind === 'tooltip' || kind === 'hover-card') {
          await trigger.focus();
          await page.mouse.move(0, 0);
        }
        const selector =
          kind === 'tooltip'
            ? '.cinder-tooltip[data-cinder-visible]'
            : kind === 'hover-card'
              ? '.cinder-hover-card'
              : kind in lists
                ? lists[kind as List].panel
                : '.cinder-popover';
        const panel = page.locator(selector);
        await expect(panel).toBeVisible();
        await untilPlaced(page, selector);
        const before = (await trigger.boundingBox())!.y;
        await scrollAway(trigger);
        expect((await trigger.boundingBox())!.y).toBeLessThan(before - 100);
        await untilPlaced(page, selector);
        expect(await distanceFrom(panel, trigger)).toBeLessThanOrEqual(16);
      });
    }
  }
}

// A list is never over the field that filters it, and its last option can still be reached.
for (const kind of Object.keys(lists) as List[]) {
  for (const surface of ['modal', 'drawer'] as const) {
    for (const [width, height] of [
      [390, 340],
      [320, 300],
      [640, 360],
    ] as const) {
      test(`typing in a ${kind} leaves its field clear: ${surface}, ${width}x${height}`, async ({
        page,
      }) => {
        const query = { kind, surface, align: 'center', placement: 'bottom' } as const;
        const field = await openPanel(page, width, query, height);
        const panel = page.locator(lists[kind].panel);
        await expect(panel).toBeVisible();
        await untilPlaced(page, lists[kind].panel);
        // Each of them matches every option, so the list does not shrink by being filtered.
        await page.keyboard.type(kind === 'select' ? 'o' : 'Option', { delay: 20 });
        expect(await paintedBoxes(page, lists[kind].panel)).toHaveLength(1);
        const list = (await panel.boundingBox())!;
        const input = (await field.boundingBox())!;
        expect(
          list.y >= input.y + input.height - 1 || list.y + list.height <= input.y + 1,
          'clear of its field',
        ).toBe(true);
        expect(list.y).toBeGreaterThanOrEqual(0);
        expect(list.y + list.height).toBeLessThanOrEqual(height);
        const reachable = await panel.evaluate((element) => {
          const last = [...element.querySelectorAll<HTMLElement>('[role="option"]')].at(-1)!;
          for (let holder = last.parentElement; holder; holder = holder.parentElement) {
            if (/auto|scroll/.test(getComputedStyle(holder).overflowY)) {
              holder.scrollTop = holder.scrollHeight;
            }
            if (holder === element) break;
          }
          const { x, y, width, height } = last.getBoundingClientRect();
          const painted = document.elementFromPoint(x + width / 2, y + height / 2);
          return painted !== null && last.contains(painted);
        });
        expect(reachable, 'the last option').toBe(true);
      });
    }
  }
}

// The least a list's panel is kept at on a short screen does not make a short list any taller.
for (const kind of Object.keys(lists) as List[]) {
  test(`a ${kind} with one option is no taller than it`, async ({ page }) => {
    const query = { kind, surface: 'modal', align: 'center', options: '1' } as const;
    await openPanel(page, 1280, { ...query, placement: 'bottom' });
    const panel = page.locator(lists[kind].panel);
    await expect(panel).toBeVisible();
    await untilPlaced(page, lists[kind].panel);
    const list = (await panel.boundingBox())!;
    const option = (await panel.getByRole('option').boundingBox())!;
    // The panel's own padding and border under the last row are 9px.
    expect(list.y + list.height - (option.y + option.height)).toBeLessThanOrEqual(10);
  });
}

test('a docked picker narrowed to one option is no taller than it', async ({ page }) => {
  const query = { kind: 'picker', surface: 'page', align: 'center', placement: 'bottom' } as const;
  await openPanel(page, 390, query);
  const panel = page.locator(lists.picker.panel);
  await expect(panel).toHaveAttribute('data-cinder-sheet', 'docked');
  await untilPlaced(page, lists.picker.panel);
  await page.keyboard.type('no such option');
  await expect(panel.getByRole('option')).toHaveCount(0);
  await untilPlaced(page, lists.picker.panel);
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.type('number 30');
  await expect(panel.getByRole('option')).toHaveCount(1);
  await untilPlaced(page, lists.picker.panel);
  const sheet = (await panel.boundingBox())!;
  const option = (await panel.getByRole('option').boundingBox())!;
  expect(sheet.y + sheet.height - (option.y + option.height)).toBeLessThanOrEqual(10);
});

for (const placement of ['up', 'down', 'left', 'right'] as const) {
  for (const align of ['start', 'end'] as const) {
    for (const width of [320, 390]) {
      test(`a speed dial that fans ${placement} holds still on the screen: ${align}, ${width}px`, async ({
        page,
      }) => {
        await openPanel(page, width, {
          kind: 'speed-dial',
          surface: 'page',
          align,
          placement,
        });
        const selector = '.cinder-speed-dial__actions[data-cinder-open]';
        expect(await paintedBoxes(page, selector)).toHaveLength(1);
        const buttons = page.locator(`${selector} button`);
        await expect(buttons).toHaveCount(4);
        for (const button of await buttons.all()) {
          const box = (await button.boundingBox())!;
          expect(box.x).toBeGreaterThanOrEqual(0);
          expect(box.x + box.width).toBeLessThanOrEqual(width);
          expect(box.y).toBeGreaterThanOrEqual(0);
          expect(box.y + box.height).toBeLessThanOrEqual(640);
          expect(Math.abs(box.width - box.height), 'round').toBeLessThanOrEqual(1);
        }
      });
    }
  }
}

// A panel taller than twice its trigger's distance from the top still has room beside it.
for (const kind of ['popover', 'tooltip'] as const) {
  for (const surface of ['page', 'modal', 'drawer'] as const) {
    for (const placement of ['left', 'right'] as const) {
      test(`a tall ${placement} ${kind} near the top stays beside its trigger: ${surface}`, async ({
        page,
      }) => {
        const trigger = await openPanel(page, 1280, {
          kind,
          surface,
          align: 'top',
          placement,
          text: 'tall',
        });
        const selector =
          kind === 'tooltip' ? '.cinder-tooltip[data-cinder-visible]' : '.cinder-popover';
        expect(await paintedBoxes(page, selector)).toHaveLength(1);
        const panel = (await page.locator(selector).boundingBox())!;
        const button = (await trigger.boundingBox())!;
        const before = panel.x + panel.width <= button.x;
        const after = panel.x >= button.x + button.width;
        // A drawer is against the right of the screen, so its only room is to the left.
        const side = surface === 'drawer' ? before || after : placement === 'left' ? before : after;
        expect(side, 'beside its trigger').toBe(true);
        expect(panel.y).toBeGreaterThanOrEqual(0);
      });
    }
  }
}

// A popover is a sheet on a phone's page, so the narrow widths ask a tooltip.
for (const width of widths) {
  const kind = width < 640 ? 'tooltip' : 'popover';
  test(`a tall ${kind} on a scrolled page stays by its trigger, ${width}px`, async ({ page }) => {
    await resizeAndSettle(page, { width, height: width < 500 ? 640 : 720 });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const search = new URLSearchParams({ kind, text: 'tall', scrollable: 'yes' });
    await page.goto(`${fixtureRoute('anchored-panel-placement')}&${search}`, { waitUntil: 'load' });
    const trigger = triggerOf(page, kind);
    await expect(trigger).toBeVisible();
    // The trigger ends up near the top of a page that has been scrolled.
    await trigger.evaluate((element) => {
      window.scrollBy(0, element.getBoundingClientRect().y - window.innerHeight / 8);
    });
    expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
    if (kind === 'tooltip') await trigger.hover();
    else await trigger.click();
    const selector =
      kind === 'tooltip' ? '.cinder-tooltip[data-cinder-visible]' : '.cinder-popover';
    expect(await paintedBoxes(page, selector)).toHaveLength(1);
    const panel = page.locator(selector);
    const box = (await panel.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(width);
    const distance = await distanceFrom(panel, trigger);
    expect(distance).toBeGreaterThanOrEqual(0);
    expect(distance).toBeLessThanOrEqual(16);
  });
}

/** Whether an element is on the screen whole: nothing cuts off or covers its top or bottom. */
async function isSeen(option: Locator): Promise<boolean> {
  return option.evaluate((element) => {
    const { x, y, width, height, right, bottom } = element.getBoundingClientRect();
    if (x < 0 || y < 0 || right > window.innerWidth + 0.5 || bottom > window.innerHeight + 0.5) {
      return false;
    }
    return [y + 2, y + height / 2, bottom - 2].every((height) => {
      const painted = document.elementFromPoint(x + width / 2, height);
      return painted !== null && element.contains(painted);
    });
  });
}

// However little room there is, an open list shows an option, the arrow keys keep the one they are
// on in view and the last one can be reached, whatever stands around the options.
const opened = [
  { kind: 'combobox', footer: undefined },
  { kind: 'combobox', footer: 'yes' },
  { kind: 'picker', footer: undefined },
  { kind: 'picker', footer: 'yes' },
  { kind: 'select', footer: undefined },
  { kind: 'select', footer: 'yes' },
  { kind: 'multi-select', footer: undefined },
  { kind: 'autocomplete', footer: undefined },
] as const;

for (const { kind, footer } of opened) {
  for (const surface of ['page', 'modal', 'drawer'] as const) {
    for (const [width, height] of [
      [640, 200],
      [844, 200],
      [390, 170],
    ] as const) {
      const described = footer ? `${kind} with a footer` : kind;
      test(`a ${described} on a low screen shows its options: ${surface}, ${width}x${height}`, async ({
        page,
      }) => {
        const query = { kind, surface, align: 'center', room: 'tight' } as const;
        const extra = footer ? { footer } : {};
        await openPanel(page, width, { ...query, ...extra, placement: 'bottom' }, height);
        if (kind === 'autocomplete') await page.keyboard.type('Op');
        const selector =
          kind === 'autocomplete' ? '.cinder-autocomplete__panel' : lists[kind].panel;
        const panel = page.locator(selector);
        await expect(panel).toBeVisible();
        await untilPlaced(page, selector);
        const options = panel.getByRole('option');
        await expect(options).toHaveCount(30);
        const seen = async () => {
          for (const option of await options.all()) if (await isSeen(option)) return true;
          return false;
        };
        expect(await seen(), 'an option on opening').toBe(true);
        for (let press = 0; press < 6; press += 1) await page.keyboard.press('ArrowDown');
        await untilPlaced(page, selector);
        const active = panel.locator('[role="option"][data-cinder-active]');
        expect(await isSeen(active), 'the active option').toBe(true);
        // A pointer resting on the list would take the active row back as it scrolls under it.
        await page.mouse.move(0, 0);
        const last = options.last();
        await last.evaluate((element) => element.scrollIntoView({ block: 'nearest' }));
        await untilPlaced(page, selector);
        expect(await isSeen(last), 'the last option').toBe(true);
      });
    }
  }
}

// The cap for the room beside the field never lifts a list past its stylesheet's own limit.
for (const kind of ['autocomplete', 'combobox', 'select', 'multi-select'] as const) {
  for (const surface of ['page', 'modal', 'drawer'] as const) {
    for (const [width, height] of [
      [1920, 1080],
      [390, 844],
    ] as const) {
      test(`a ${kind} with room to spare is no taller than 28rem: ${surface}, ${width}x${height}`, async ({
        page,
      }) => {
        const query = { kind, surface, align: 'center', placement: 'bottom' } as const;
        await openPanel(page, width, query, height);
        if (kind === 'autocomplete') await page.keyboard.type('Op');
        const selector =
          kind === 'autocomplete' ? '.cinder-autocomplete__panel' : lists[kind].panel;
        const panel = page.locator(selector);
        await expect(panel).toBeVisible();
        await untilPlaced(page, selector);
        // A docked sheet takes its stylesheet's sheet height instead.
        if (await panel.getAttribute('data-cinder-sheet')) return;
        expect((await panel.boundingBox())!.height).toBeLessThanOrEqual(448);
      });
    }
  }
}

// A limit a page sets as a percentage, alone or inside `min()` or `calc()`, stays unresolved in
// the computed style. The heights are those each list has under it with no inline cap at all.
const pageLimits = ['50%', 'min(28rem, 40%)', 'calc(100% - 700px)', '300px'] as const;
const limited = {
  autocomplete: ['.cinder-autocomplete__panel', [540, 432, 380, 300]],
  select: [lists.select.panel, [394, 394, 380, 300]],
  combobox: [lists.combobox.panel, [266, 266, 266, 266]],
  'multi-select': [lists['multi-select'].panel, [266, 266, 266, 266]],
} as const;

async function openLimited(
  page: Page,
  kind: keyof typeof limited,
  surface: 'page' | 'modal',
  limit: string,
): Promise<Locator> {
  const [selector] = limited[kind];
  const query = { kind, surface, placement: 'bottom' } as const;
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await resizeAndSettle(page, { width: 1920, height: 1080 });
  const search = new URLSearchParams({
    text: 'long',
    dir: 'ltr',
    align: surface === 'page' ? 'top' : 'center',
    ...query,
  });
  await page.goto(`${fixtureRoute('anchored-panel-placement')}&${search}`, { waitUntil: 'load' });
  await page.addStyleTag({ content: `${selector} { max-block-size: ${limit}; }` });
  if (surface === 'modal') {
    await page.getByRole('button', { name: 'Open hours', exact: true }).click();
  }
  await triggerOf(page, kind).click();
  if (kind === 'autocomplete') await page.keyboard.type('Op');
  const panel = page.locator(selector);
  await expect(panel).toBeVisible();
  return panel;
}

for (const [kind, [selector, heights]] of Object.entries(limited)) {
  for (const [index, limit] of pageLimits.entries()) {
    test(`a ${kind} keeps a height limit of ${limit}`, async ({ page }) => {
      const panel = await openLimited(page, kind as keyof typeof limited, 'page', limit);
      expect(await paintedBoxes(page, selector)).toHaveLength(1);
      expect(Math.abs((await panel.boundingBox())!.height - heights[index]!)).toBeLessThan(2);
    });
  }
}

// In a dialog a percentage is of the dialog.
for (const [kind, height] of [
  ['autocomplete', 229],
  ['select', 229],
] as const) {
  test(`a ${kind} in a dialog keeps a height limit of 50%`, async ({ page }) => {
    const panel = await openLimited(page, kind, 'modal', '50%');
    await untilPlaced(page, limited[kind][0]);
    expect(Math.abs((await panel.boundingBox())!.height - height)).toBeLessThan(2);
  });
}

// A limit that is the content's own height is no limit: a list filtered down grows back.
for (const kind of ['combobox', 'picker', 'autocomplete', 'multi-select'] as const) {
  for (const limit of ['fit-content', 'max-content', 'min-content'] as const) {
    test(`a ${kind} limited to ${limit} grows back when its filter is cleared`, async ({
      page,
    }) => {
      const query = { kind, surface: 'page', align: 'top', placement: 'bottom' } as const;
      const extra = kind === 'multi-select' ? ({ filterable: 'yes' } as const) : {};
      await openPanel(page, 1920, { ...query, ...extra }, 1080);
      const selector = kind === 'autocomplete' ? '.cinder-autocomplete__panel' : lists[kind].panel;
      await page.addStyleTag({ content: `${selector} { max-block-size: ${limit}; }` });
      if (kind === 'autocomplete') await page.keyboard.type('Op');
      const panel = page.locator(selector);
      const options = panel.getByRole('option');
      const height = async () => {
        await untilPlaced(page, selector);
        return Math.round((await panel.boundingBox())!.height);
      };
      await expect(options).toHaveCount(30);
      const whole = await height();
      // Opened by a click, `MultiSelect` leaves focus on its trigger.
      if (kind === 'multi-select') await page.locator('#choices-filter').click();
      await page.keyboard.press('ControlOrMeta+a');
      // `Autocomplete` closes on an emptied field, so its text stays long enough to match every row.
      // The others type no space: `MultiSelect` takes that key to tick a row.
      await page.keyboard.type(kind === 'autocomplete' ? 'Option number 12' : '12');
      await expect(options).toHaveCount(1);
      expect(await height()).toBeLessThan(whole);
      if (kind === 'autocomplete') {
        await page.keyboard.press('Backspace');
        await page.keyboard.press('Backspace');
      } else {
        await page.keyboard.press('ControlOrMeta+a');
        await page.keyboard.press('Backspace');
      }
      await expect(options).toHaveCount(30);
      expect(await height()).toBe(whole);
    });
  }
}

test('measuring a percentage limit leaves a scrolled list where it was', async ({ page }) => {
  const panel = await openLimited(page, 'autocomplete', 'page', '50%');
  await untilPlaced(page, limited.autocomplete[0]);
  await panel.evaluate((element) => (element.scrollTop = 200));
  // A resized window positions the panel again, measuring its limit on the way.
  await page.evaluate(() => window.dispatchEvent(new Event('resize')));
  expect(await paintedBoxes(page, limited.autocomplete[0])).toHaveLength(1);
  expect(await panel.evaluate((element) => element.scrollTop)).toBe(200);
});

// Filtering changes a list's height, and with it the side it opens on and the room there. The
// browser reports an observer that could not deliver a size change as a window error.
for (const [surface, width, height] of [
  ['page', 390, 340],
  ['page', 640, 360],
  ['modal', 640, 200],
] as const) {
  test(`filtering a combobox logs no observer error: ${surface}, ${width}x${height}`, async ({
    page,
  }) => {
    await page.addInitScript(() => {
      const messages: string[] = [];
      Object.assign(window, { errorMessages: messages });
      window.addEventListener('error', (event) => messages.push(event.message));
    });
    const query = { kind: 'combobox', surface, align: 'center', placement: 'bottom' } as const;
    await openPanel(page, width, query, height);
    const settle = () =>
      page.evaluate(async () => {
        for (let frame = 0; frame < 6; frame += 1) await new Promise(requestAnimationFrame);
      });
    await settle();
    // Each letter narrows the list; clearing brings all of it back.
    for (const key of 'Option number 12') {
      await page.keyboard.type(key);
      await settle();
    }
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.press('Backspace');
    await settle();
    await page.keyboard.type('Op');
    await settle();
    expect(
      await page.evaluate(() => (window as unknown as { errorMessages: string[] }).errorMessages),
    ).toEqual([]);
  });
}

test('an autocomplete with many matches in a dialog keeps its first ones on the screen', async ({
  page,
}) => {
  const query = { kind: 'autocomplete', surface: 'modal', align: 'center' } as const;
  await openPanel(page, 1280, { ...query, placement: 'bottom' });
  await page.keyboard.type('Op');
  const panel = page.locator('.cinder-autocomplete__panel');
  await expect(panel).toBeVisible();
  expect(await paintedBoxes(page, '.cinder-autocomplete__panel')).toHaveLength(1);
  expect(await isSeen(panel.getByRole('option').first())).toBe(true);
});
