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

/** How far, in one colour channel, what shows in a strip strays from a surface's colour. */
async function strayFrom(
  page: Page,
  clip: { x: number; y: number; width: number; height: number },
  reference: Locator,
): Promise<number> {
  const picture = await page.screenshot({ clip });
  // A non-modal drawer's header paints nothing of its own: the surface is the nearest one that does.
  const surface = await reference.evaluate((start) => {
    let element: Element = start;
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

/** How far what shows in a strip strays from the dialog's own surface. */
const strayFromSurface = (
  page: Page,
  clip: { x: number; y: number; width: number; height: number },
  panel: Locator,
) => strayFrom(page, clip, panel.locator('.cinder-drawer__header, .cinder-modal__header'));

/** What a filter sheet is made of, each of which paints as a positioned box. */
const underTheEdge = [
  { name: 'a grouped row', selector: '.cinder-grouped-list-item__trailing' },
  { name: 'a segmented option', selector: '.cinder-segmented-control-option' },
  { name: 'a switch', selector: '.cinder-setting-row .cinder-toggle input' },
  { name: 'a pressed chip', selector: '.cinder-chip' },
  { name: 'a checkbox', selector: 'input.cinder-checkbox' },
  { name: 'a clear button at z-index 2', selector: '.cinder-multi-select__clear' },
] as const;

for (const colorScheme of ['light', 'dark'] as const) {
  for (const { name, kind, viewport, block } of surfaces) {
    for (const { form, edges } of [
      { form: 'undivided', edges: ['start', 'end'] },
      // A divided body fades at its end only.
      { form: 'divided', edges: ['end'] },
    ] as const) {
      test(`${colorScheme}: ${name}, ${form}, fades every control that scrolls under its fades`, async ({
        page,
      }) => {
        await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
        await page.addInitScript(
          (theme) => localStorage.setItem('browser-fixture-theme', theme),
          colorScheme,
        );
        await resizeAndSettle(page, viewport);
        const panel = await show(page, block, `Open ${kind} ${form} controls`);
        const body = panel.locator(`.cinder-${block}__body`);
        await expect(body).toHaveAttribute('data-cinder-scrollable', '');
        expect(
          await body
            .locator('.cinder-multi-select__clear')
            .evaluate((element) => Number(getComputedStyle(element).zIndex)),
        ).toBeGreaterThanOrEqual(2);
        for (const edge of edges) {
          for (const control of underTheEdge) {
            const target = body.locator(control.selector).first();
            await expect
              .poll(
                async () => {
                  // Put the control's middle on the body's edge, so half of it has scrolled
                  // under. Placed and read on every attempt, so the picture is where it is now.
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
                  // A control that is not across the edge proves nothing about the fade there.
                  return straddles ? strayFromSurface(page, clip, panel) : Number.POSITIVE_INFINITY;
                },
                { message: `${control.name} stands across the ${edge} edge, faded` },
              )
              .toBeLessThanOrEqual(16);
          }
        }
      });
    }
  }
}

for (const [kind, block, viewport] of [
  ['side', 'drawer', desk],
  ['modal', 'modal', desk],
  ['bottom', 'drawer', phone],
  ['modal', 'modal', phone],
] as const) {
  test(`a popover and a menu from the body of a ${kind} ${block} at ${viewport.width}px stand above the fade`, async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await resizeAndSettle(page, viewport);
    for (const { name, overlay } of [
      { name: 'Show hours', overlay: '.cinder-popover' },
      { name: 'Order', overlay: '.cinder-dropdown-menu' },
    ]) {
      // A dialog of its own for each, so nothing the last one left open is in the way.
      const panel = await show(page, block, `Open ${kind} divided controls`);
      const body = panel.locator(`.cinder-${block}__body`);
      await expect(body).toHaveAttribute('data-cinder-scrollable', '');
      // The fades paint the dialog's surface, which an overlay shares, so give them a colour that
      // would show on one.
      await page.addStyleTag({
        content: `.cinder-${block}__body, .cinder-${block}__footer {
          --_cinder-scroll-fade-color: magenta !important;
          --_cinder-drawer-footer-fade-color: magenta !important;
        }`,
      });
      const trigger = body.getByRole('button', { name, exact: true });
      // Just above the fade, so what opens below the trigger lies over it.
      await trigger.evaluate((element) => {
        const scroller = element.closest('.cinder-drawer__body, .cinder-modal__body')!;
        const own = element.getBoundingClientRect();
        const outer = scroller.getBoundingClientRect();
        scroller.scrollTop += own.bottom - (outer.bottom - 24);
      });
      const edge = await body.evaluate((element) => element.getBoundingClientRect().bottom - 2);
      await trigger.click();
      const opened = page.locator(overlay).filter({ visible: true });
      await expect(opened).toBeVisible();
      await expect
        .poll(async () => {
          // Read on every attempt: a panel that moves leaves an earlier box over the fade.
          const box = (await opened.boundingBox())!;
          if (box.y >= edge || box.y + box.height <= edge) return Number.POSITIVE_INFINITY;
          return strayFrom(page, { x: box.x + 2, y: edge, width: 3, height: 1 }, opened);
        }, `${name} lies across the fade and is not faded`)
        .toBeLessThanOrEqual(16);
    }
  });
}

for (const [kind, block, viewport] of [
  ['bottom', 'drawer', phone],
  ['side', 'drawer', desk],
  ['modal', 'modal', phone],
  ['modal', 'modal', desk],
] as const) {
  test(`Tab scrolls a control clear of the fade of a divided ${kind} ${block} at ${viewport.width}px`, async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await resizeAndSettle(page, viewport);
    const panel = await show(page, block, `Open ${kind} divided controls`);
    const chips = panel.locator(`.cinder-${block}__body button.cinder-chip`);
    await chips.nth(1).evaluate((chip) => {
      const scroller = chip.closest('.cinder-drawer__body, .cinder-modal__body')!;
      scroller.scrollTop +=
        chip.getBoundingClientRect().bottom - scroller.getBoundingClientRect().bottom + 2;
    });
    await chips.nth(0).evaluate((chip: HTMLElement) => chip.focus({ preventScroll: true }));
    await page.keyboard.press('Tab');
    await expect(chips.nth(1)).toBeFocused();
    // The end fade is the body's own, or a bottom sheet footer's where the body draws none.
    const clearance = await chips.nth(1).evaluate((chip) => {
      const scroller = chip.closest('.cinder-drawer__body, .cinder-modal__body')!;
      const own = getComputedStyle(scroller, '::after');
      const fade =
        own.content === 'none' ? getComputedStyle(scroller.nextElementSibling!, '::before') : own;
      return (
        scroller.getBoundingClientRect().bottom -
        chip.getBoundingClientRect().bottom -
        parseFloat(fade.height)
      );
    });
    expect(clearance, 'clear of the fade').toBeGreaterThanOrEqual(-1);
  });
}

/** Where each footer button sits inside its panel, and the space under the last of them. */
async function foot(page: Page, block: string, label: string) {
  const panel = await show(page, block, label);
  const measured = await panel.evaluate((element, name) => {
    const outer = element.getBoundingClientRect();
    const footer = element.querySelector(`.cinder-${name}__footer`)!;
    const buttons = [...footer.querySelectorAll('button')].map((button) => {
      const box = button.getBoundingClientRect();
      return {
        x: Math.round(box.x - outer.x),
        width: Math.round(box.width),
        // Which line the button is on, from inside the footer's rule, which a bottom sheet
        // does not draw.
        line: Math.round(box.y - footer.getBoundingClientRect().y - footer.clientTop),
        below: Math.round(outer.bottom - box.bottom),
      };
    });
    return { paddingEnd: getComputedStyle(footer).paddingBottom, buttons };
  }, block);
  await page.keyboard.press('Escape');
  await expect(panel).toBeHidden();
  return measured;
}

for (const width of [320, 390]) {
  test(`at ${width}px a bottom sheet Drawer lays out its footer as a docked Modal does`, async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await resizeAndSettle(page, { width, height: 844 });
    for (const form of ['', ' wordy']) {
      const modal = await foot(page, 'modal', `Open modal${form}`);
      const drawer = await foot(page, 'drawer', `Open bottom${form}`);
      // The panel owns the space under a docked sheet's last button.
      expect(modal.paddingEnd, `modal${form}`).toBe('0px');
      expect(Math.min(...modal.buttons.map((button) => button.below)), `modal${form}`).toBe(32);
      const layout = ({ buttons }: typeof modal) =>
        buttons.map(({ x, width: size, line }) => ({ x, width: size, line }));
      expect(layout(drawer), `drawer${form}`).toEqual(layout(modal));
      const [reset, confirm] = drawer.buttons;
      expect(confirm!.width, `the confirmation stretches${form}`).toBeGreaterThan(reset!.width);
      if (form !== '') expect(confirm!.line, 'and wraps above').toBeLessThan(reset!.line);
    }
  });
}

test('from 760px a bottom Drawer keeps its compact footer actions at the end', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  for (const [width, stretched] of [
    [759, true],
    [760, false],
  ] as const) {
    await resizeAndSettle(page, { width, height: 844 });
    const { buttons } = await foot(page, 'drawer', 'Open bottom');
    expect(buttons[1]!.width > width / 2, `${width}px`).toBe(stretched);
  }
});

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
    await expect
      .poll(async () => {
        const box = (await body.boundingBox())!;
        const clip = { x: box.x + box.width / 2, y: box.y, width: 8, height: 1 };
        return strayFromSurface(page, clip, panel);
      })
      .toBeGreaterThan(16);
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
      // With no fade, the divided foot ends what scrolls under it at a line; undivided draws none.
      await expect(footer, `footer edge${form}`).toHaveCSS(
        'border-top-width',
        form === '' ? '1px' : '0px',
      );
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
