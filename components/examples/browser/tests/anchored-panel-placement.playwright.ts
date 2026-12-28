/// <reference lib="dom" />
import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import { expect, test, type Page } from '@playwright/test';
import { fixtureRoute } from '../../../../testing/testing/src/playwright/layout-fixture.ts';

// Where an anchored panel may not end up: in two places by turns, off the screen, over its own
// trigger, or behind the dialog it was opened in.

/** Painted frames a panel has to stay put for. */
const FRAMES = 120;

type Query = {
  kind: 'popover' | 'tooltip' | 'hover-card' | 'date-picker' | 'date-range';
  surface: 'page' | 'modal' | 'drawer';
  align: 'start' | 'near-center' | 'center' | 'end';
  placement: string;
  dir?: 'ltr' | 'rtl';
};

/** Opens the fixture's panel at `width` and returns its trigger. */
async function openPanel(page: Page, width: number, query: Query) {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  // A phone is short as well as narrow.
  await resizeAndSettle(page, { width, height: width < 500 ? 640 : 720 });
  const search = new URLSearchParams({ text: 'long', dir: 'ltr', ...query });
  await page.goto(`${fixtureRoute('anchored-panel-placement')}&${search}`, { waitUntil: 'load' });
  if (query.surface !== 'page') {
    await page.getByRole('button', { name: 'Open hours', exact: true }).click();
  }
  const calendar = { 'date-picker': 'Open Day calendar', 'date-range': 'Open date range calendar' };
  const opensCalendar = query.kind === 'date-picker' || query.kind === 'date-range';
  const trigger = page.getByRole('button', {
    name: opensCalendar ? calendar[query.kind as keyof typeof calendar] : 'Show hours',
    exact: true,
  });
  await expect(trigger).toBeVisible();
  if (query.kind === 'tooltip' || query.kind === 'hover-card') await trigger.hover();
  else await trigger.click();
  return trigger;
}

/** Every distinct box the panel was painted in over {@link FRAMES} visible frames. */
async function paintedBoxes(page: Page, selector: string): Promise<string[]> {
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
    { selector, frames: FRAMES },
  );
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
            await paintedBoxes(page, '.cinder-popover');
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
