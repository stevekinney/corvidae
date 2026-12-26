/// <reference lib="dom" />
import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { fixtureRoute } from '../../../../testing/testing/src/playwright/layout-fixture.ts';

// COR-3598: `divided={false}` draws no rule under a Drawer's or a Modal's header or over its
// footer, and what scrolls behind the header fades out under it instead.

const phone = { width: 390, height: 844 };
const desk = { width: 1280, height: 900 };

const surfaces = [
  // The phone docks a Modal as a sheet; the desk draws it as a centred card.
  { name: 'a bottom sheet Drawer', kind: 'bottom', viewport: phone, block: 'drawer' },
  { name: 'a side Drawer', kind: 'side', viewport: desk, block: 'drawer' },
  { name: 'a non-modal Drawer', kind: 'beside', viewport: desk, block: 'drawer' },
  { name: 'a docked Modal', kind: 'modal', viewport: phone, block: 'modal' },
  { name: 'a centred Modal', kind: 'modal', viewport: desk, block: 'modal' },
] as const;

async function show(page: Page, block: string, label: string): Promise<Locator> {
  await page.goto(fixtureRoute('dialog-divided'), { waitUntil: 'load' });
  await page.getByRole('button', { name: label, exact: true }).click();
  const panel = page.locator(`.cinder-${block}__panel`);
  await expect(panel).toBeVisible();
  return panel;
}

/** The width of the rule under the header and of the one over the footer. */
function rules(panel: Locator, block: string): Promise<string[]> {
  return panel.evaluate(
    (element, name) => [
      getComputedStyle(element.querySelector(`.cinder-${name}__header`)!).borderBottomWidth,
      getComputedStyle(element.querySelector(`.cinder-${name}__footer`)!).borderTopWidth,
    ],
    block,
  );
}

const startFade = (body: Locator) =>
  body.evaluate((element) => {
    const fade = getComputedStyle(element, '::before');
    return {
      drawn: fade.content !== 'none',
      opacity: Number(fade.opacity),
      top: fade.top,
      paddingTop: getComputedStyle(element).paddingTop,
    };
  });

async function startOpacity(body: Locator): Promise<number> {
  const fade = await startFade(body);
  return fade.opacity;
}

for (const colorScheme of ['light', 'dark'] as const) {
  for (const forcedColors of ['none', 'active'] as const) {
    test.describe(`${colorScheme}, forced colors ${forcedColors}`, () => {
      test.beforeEach(async ({ page }) => {
        await page.emulateMedia({ colorScheme, forcedColors, reducedMotion: 'reduce' });
        await page.addInitScript(
          (theme) => localStorage.setItem('browser-fixture-theme', theme),
          colorScheme,
        );
      });

      for (const { name, kind, viewport, block } of surfaces) {
        test(`${name} with divided={false} draws no rule and fades what scrolls under its header`, async ({
          page,
        }) => {
          await resizeAndSettle(page, viewport);
          const panel = await show(page, block, `Open ${kind} undivided`);
          await expect(page.locator('html')).toHaveAttribute('data-theme', colorScheme);
          const body = panel.locator(`.cinder-${block}__body`);
          await expect(body).toHaveAttribute('data-cinder-scrollable', '');
          expect(await rules(panel, block)).toEqual(['0px', '0px']);
          const atStart = await startFade(body);
          expect(atStart.opacity, 'nothing is above the start').toBe(0);

          await body.evaluate((element) => {
            element.scrollTop = element.scrollHeight / 2;
          });
          await body.evaluate((element) => {
            element.scrollTop = element.scrollHeight / 2;
          });
          // The attribute is what draws the fade where no scroll timeline does.
          await expect(body).toHaveAttribute('data-cinder-overflows-start', '');
          expect(await rules(panel, block)).toEqual(['0px', '0px']);
          // Forced colours draws no fade, as a GroupedList with no lines draws none there either.
          await expect.poll(() => startOpacity(body)).toBe(forcedColors === 'active' ? 0 : 1);
          const fade = await startFade(body);
          expect(fade.drawn).toBe(true);
          expect(fade.top, 'the fade meets the header').toBe(`-${fade.paddingTop}`);
        });
      }

      test('a body that fits draws no rule and no fade', async ({ page }) => {
        await resizeAndSettle(page, phone);
        for (const [kind, block] of [
          ['bottom', 'drawer'],
          ['modal', 'modal'],
        ] as const) {
          const panel = await show(page, block, `Open ${kind} undivided short`);
          expect(await rules(panel, block), kind).toEqual(['0px', '0px']);
          expect(await startOpacity(panel.locator(`.cinder-${block}__body`)), kind).toBe(0);
        }
      });
    });
  }
}

/** How far, in one colour channel, what shows in a strip strays from the dialog's surface. */
async function strayFromSurface(
  page: Page,
  clip: { x: number; y: number; width: number; height: number },
  panel: Locator,
): Promise<number> {
  const picture = await page.screenshot({ clip });
  // A non-modal drawer's header paints nothing of its own: the surface is the nearest one that does.
  const surface = await panel
    .locator('.cinder-drawer__header, .cinder-modal__header')
    .evaluate((header) => {
      let element: Element = header;
      while (getComputedStyle(element).backgroundColor === 'rgba(0, 0, 0, 0)') {
        element = element.parentElement!;
      }
      return getComputedStyle(element).backgroundColor;
    });
  return page.evaluate(
    async ({ encoded, colour }) => {
      const response = await fetch(`data:image/png;base64,${encoded}`);
      const bitmap = await createImageBitmap(await response.blob());
      const context = new OffscreenCanvas(bitmap.width, bitmap.height).getContext('2d')!;
      context.fillStyle = colour;
      context.fillRect(0, 0, 1, 1);
      const expected = context.getImageData(0, 0, 1, 1).data;
      context.drawImage(bitmap, 0, 0);
      const { data } = context.getImageData(0, 0, bitmap.width, bitmap.height);
      let stray = 0;
      for (let index = 0; index < data.length; index += 4) {
        for (const channel of [0, 1, 2]) {
          stray = Math.max(stray, Math.abs(data[index + channel]! - expected[channel]!));
        }
      }
      return stray;
    },
    { encoded: picture.toString('base64'), colour: surface },
  );
}

/** What a filter sheet is made of, each of which paints as a positioned box. */
const underTheEdge = [
  { name: 'a grouped row', selector: '.cinder-grouped-list-item__trailing' },
  { name: 'a segmented option', selector: '.cinder-segmented-control-option' },
  { name: 'a switch', selector: '.cinder-setting-row .cinder-toggle input' },
  { name: 'a pressed chip', selector: '.cinder-chip' },
  { name: 'a checkbox', selector: 'input.cinder-checkbox' },
] as const;

for (const colorScheme of ['light', 'dark'] as const) {
  for (const { name, kind, viewport, block } of surfaces) {
    test(`${colorScheme}: ${name} with divided={false} fades every control under its header and footer`, async ({
      page,
    }) => {
      await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
      await page.addInitScript(
        (theme) => localStorage.setItem('browser-fixture-theme', theme),
        colorScheme,
      );
      await resizeAndSettle(page, viewport);
      const panel = await show(page, block, `Open ${kind} undivided controls`);
      const body = panel.locator(`.cinder-${block}__body`);
      await expect(body).toHaveAttribute('data-cinder-scrollable', '');
      for (const edge of ['start', 'end'] as const) {
        for (const control of underTheEdge) {
          const target = body.locator(control.selector).first();
          // Put the control's middle on the body's edge, so half of it has scrolled under.
          const { straddles, ...clip } = await target.evaluate((element, side) => {
            const scroller = element.closest('.cinder-drawer__body, .cinder-modal__body')!;
            const own = element.getBoundingClientRect();
            const outer = scroller.getBoundingClientRect();
            const line = side === 'start' ? outer.top : outer.bottom;
            scroller.scrollTop += own.top + own.height / 2 - line;
            const moved = element.getBoundingClientRect();
            return {
              straddles: moved.top < line - 1 && moved.bottom > line + 1,
              x: moved.x,
              y: side === 'start' ? line : line - 1,
              width: moved.width,
              height: 1,
            };
          }, edge);
          expect(straddles, `${control.name} stands across the ${edge} edge`).toBe(true);
          await expect
            .poll(() => strayFromSurface(page, clip, panel), {
              message: `${control.name} at the ${edge} edge`,
            })
            .toBeLessThanOrEqual(16);
        }
      }
    });
  }
}

for (const [kind, block, viewport] of [
  ['bottom', 'drawer', phone],
  ['modal', 'modal', desk],
] as const) {
  test(`the fades of an undivided ${block} hide no focus ring`, async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await resizeAndSettle(page, viewport);
    const panel = await show(page, block, `Open ${kind} undivided controls`);
    const body = panel.locator(`.cinder-${block}__body`);
    await expect(body).toHaveAttribute('data-cinder-scrollable', '');

    // The fade is whole after scrolling its own height, however long the body is.
    await body.evaluate((element) => {
      element.scrollTop = parseFloat(getComputedStyle(element, '::before').height);
    });
    await expect.poll(() => startOpacity(body)).toBe(1);

    // A control the keyboard reaches while it stands just inside an edge is scrolled clear of the
    // fade there, ring and all.
    for (const { edge, from, key, to } of [
      { edge: 'start', from: 1, key: 'Shift+Tab', to: 0 },
      { edge: 'end', from: 0, key: 'Tab', to: 1 },
    ] as const) {
      const chips = body.locator('button.cinder-chip');
      await chips.nth(to).evaluate((chip, side) => {
        const scroller = chip.closest('.cinder-drawer__body, .cinder-modal__body')!;
        const own = chip.getBoundingClientRect();
        const outer = scroller.getBoundingClientRect();
        scroller.scrollTop +=
          side === 'start' ? own.top - outer.top - 2 : own.bottom - outer.bottom + 2;
      }, edge);
      await chips.nth(from).evaluate((chip: HTMLElement) => chip.focus({ preventScroll: true }));
      await page.keyboard.press(key);
      await expect(chips.nth(to)).toBeFocused();
      const clearance = await chips.nth(to).evaluate((chip, side) => {
        const scroller = chip.closest('.cinder-drawer__body, .cinder-modal__body')!;
        const own = chip.getBoundingClientRect();
        const outer = scroller.getBoundingClientRect();
        const fade = parseFloat(getComputedStyle(scroller, '::before').height);
        return (side === 'start' ? own.top - outer.top : outer.bottom - own.bottom) - fade;
      }, edge);
      expect(clearance, `clear of the ${edge} fade`).toBeGreaterThanOrEqual(-1);
    }

    // The body's own inset ring still shows along its top, over the fade.
    await body.focus();
    await page.keyboard.press('ArrowDown');
    await body.evaluate((element) => {
      element.scrollTop = element.scrollHeight / 2;
    });
    await expect(body).toBeFocused();
    const box = (await body.boundingBox())!;
    const clip = { x: box.x + box.width / 2, y: box.y, width: 8, height: 1 };
    await expect.poll(() => strayFromSurface(page, clip, panel)).toBeGreaterThan(16);
  });
}

/** Whether an element's pseudo-element paints anything: it has content and is not transparent. */
const paints = (target: Locator, pseudo: '::before' | '::after') =>
  target.evaluate((element, name) => {
    const style = getComputedStyle(element, name);
    return style.content !== 'none' && Number(style.opacity) > 0;
  }, pseudo);

for (const [kind, block, viewport] of [
  ['bottom', 'drawer', phone],
  ['side', 'drawer', desk],
  ['modal', 'modal', phone],
  ['modal', 'modal', desk],
] as const) {
  test(`forced colors: a scrolling ${kind} ${block} at ${viewport.width}px paints no fade`, async ({
    page,
  }) => {
    await page.emulateMedia({ forcedColors: 'active', reducedMotion: 'reduce' });
    await resizeAndSettle(page, viewport);
    for (const form of ['', ' undivided']) {
      const panel = await show(page, block, `Open ${kind}${form}`);
      const body = panel.locator(`.cinder-${block}__body`);
      await body.evaluate((element) => {
        element.scrollTop = (element.scrollHeight - element.clientHeight) / 2;
      });
      // Both attributes must be set, or nothing is being asked of the stylesheet.
      await expect(body).toHaveAttribute('data-cinder-overflows', '');
      if (form !== '') await expect(body).toHaveAttribute('data-cinder-overflows-start', '');
      for (const pseudo of ['::before', '::after'] as const) {
        await expect.poll(() => paints(body, pseudo), `body${form} ${pseudo}`).toBe(false);
      }
      const footer = panel.locator(`.cinder-${block}__footer`);
      await expect.poll(() => paints(footer, '::before'), `footer${form}`).toBe(false);
      await page.keyboard.press('Escape');
      await expect(panel).toBeHidden();
    }
  });
}

test('left divided, a scrolling Drawer and Modal keep both rules and draw no start fade', async ({
  page,
}) => {
  await resizeAndSettle(page, desk);
  for (const [kind, block] of [
    ['side', 'drawer'],
    ['modal', 'modal'],
  ] as const) {
    const panel = await show(page, block, `Open ${kind}`);
    const body = panel.locator(`.cinder-${block}__body`);
    await expect(body).toHaveAttribute('data-cinder-scrollable', '');
    expect(await rules(panel, block), kind).toEqual(['1px', '1px']);
    const fade = await startFade(body);
    expect(fade.drawn, kind).toBe(false);
  }
});
