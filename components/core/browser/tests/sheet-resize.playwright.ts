/// <reference lib="dom" />
/**
 * COR-3718: a surface that is a bottom sheet on a phone, when the window changes size while it is
 * open. A `Popover` chose between the sheet and the anchored panel once for each opening, so one
 * narrowed afterwards ran off the bottom of the screen with nothing to scroll.
 */
import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { fixtureRoute } from '../../../../testing/testing/src/playwright/layout-fixture.ts';

const DESKTOP = { width: 1280, height: 900 };
const PHONE = { width: 320, height: 568 };

/** What opens each surface, the surface, and the form it opens in on a phone. */
const SURFACES = {
  popover: { trigger: 'Open settings', panel: '.cinder-popover', phone: 'drawer' },
  served: { trigger: 'Open settings', panel: '.cinder-popover', phone: 'docked' },
  arrow: { trigger: 'Open settings', panel: '.cinder-popover', phone: 'drawer' },
  'arrow-served': { trigger: 'Open settings', panel: '.cinder-popover', phone: 'docked' },
  preserve: { trigger: 'Open settings', panel: '.cinder-popover', phone: 'docked' },
  // The page gives the anchored panel a width of its own.
  sized: { trigger: 'Open settings', panel: '.cinder-popover', phone: 'drawer' },
  'sized-served': { trigger: 'Open settings', panel: '.cinder-popover', phone: 'docked' },
  'color-picker': { trigger: 'Any color', panel: '.cinder-popover', phone: 'drawer' },
  'color-field': {
    trigger: '.cinder-color-field__swatch-button',
    panel: '.cinder-popover',
    phone: 'drawer',
  },
  select: { trigger: '#pick', panel: '.cinder-select__panel', phone: 'docked' },
  'select-served': { trigger: '#pick', panel: '.cinder-select__panel', phone: 'docked' },
  picker: { trigger: '#pick', panel: '.cinder-combobox__panel', phone: 'docked' },
  'picker-served': { trigger: '#pick', panel: '.cinder-combobox__panel', phone: 'docked' },
  // A typed field keeps its list beside it at every width.
  combobox: { trigger: '#pick', panel: '.cinder-combobox__panel', phone: 'anchored' },
  'multi-select': { trigger: '#pick', panel: '.cinder-multi-select__panel', phone: 'docked' },
  'date-picker': { trigger: 'Open Day calendar', panel: '.cinder-popover', phone: 'drawer' },
  'date-range': { trigger: 'Open date range calendar', panel: '.cinder-popover', phone: 'drawer' },
  citation: { trigger: '.cinder-citation__marker', panel: '.cinder-popover', phone: 'drawer' },
  dropdown: { trigger: 'Actions', panel: '.cinder-dropdown-menu', phone: 'docked' },
} as const;

type Kind = keyof typeof SURFACES;

const KINDS = Object.keys(SURFACES) as Kind[];

/** Opens the surface at `size` and returns whatever holds its content. */
async function openAt(page: Page, kind: Kind, size: typeof DESKTOP): Promise<Locator> {
  await resizeAndSettle(page, size);
  await page.goto(`${fixtureRoute('sheet-resize')}&kind=${kind}`, { waitUntil: 'load' });
  const { trigger, panel, phone } = SURFACES[kind];
  const opener = /^[.#]/.test(trigger)
    ? page.locator(trigger)
    : page.getByRole('button', { name: trigger, exact: true });
  await opener.click();
  const surface =
    size === PHONE && phone === 'drawer'
      ? page.locator('dialog.cinder-drawer')
      : page.locator(panel);
  await expect(surface).toBeVisible();
  await settled(surface);
  return surface;
}

/** Waits until the surface has kept one box for twelve frames. */
async function settled(surface: Locator): Promise<void> {
  await expect(surface).toBeVisible();
  await surface.evaluate(
    (element) =>
      new Promise<void>((resolve) => {
        let last = '';
        let same = 0;
        const sample = () => {
          const { x, y, width, height } = element.getBoundingClientRect();
          const box = [x, y, width, height].map(Math.round).join();
          same = box === last ? same + 1 : 0;
          last = box;
          if (same >= 12) resolve();
          else requestAnimationFrame(sample);
        };
        sample();
      }),
  );
}

async function resizeTo(page: Page, surface: Locator, size: typeof DESKTOP): Promise<void> {
  await resizeAndSettle(page, size);
  await settled(surface);
}

/** The controls of the surface that no scrolling brings onto the screen where a press reaches them. */
function unreachable(surface: Locator): Promise<string[]> {
  return surface.evaluate((root) => {
    const controls = [
      ...root.querySelectorAll<HTMLElement>(
        'a[href], button:not([disabled]), input:not([type="hidden"], [inert]), [role="option"], [role="menuitem"], [role="slider"]',
      ),
    ].filter(
      (control) =>
        control.checkVisibility() && !control.matches('.cinder-sr-only, [aria-disabled="true"]'),
    );
    if (controls.length === 0) return ['the surface holds no control'];
    return controls.flatMap((control) => {
      control.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      const { left, top, width, height } = control.getBoundingClientRect();
      const hit = document.elementFromPoint(left + width / 2, top + height / 2);
      const label = hit?.closest('label');
      if (control.contains(hit) || label?.contains(control)) return [];
      // A control drawn by what is around it, such as a slider's thumb or an option's radio.
      if (hit && hit.contains(control) && hit !== root && root.contains(hit)) return [];
      const name = control.getAttribute('aria-label') ?? control.textContent?.trim() ?? control.id;
      return [`${name || control.tagName} at ${Math.round(top)}`];
    });
  });
}

/** Whether the surface is inside the window, whatever its content does. */
async function expectOnScreen(surface: Locator, size: typeof DESKTOP): Promise<void> {
  const box = await surface.evaluate((element) => {
    const { left, top, right, bottom } = element.getBoundingClientRect();
    return { left, top, right, bottom };
  });
  expect(box.left).toBeGreaterThanOrEqual(-0.5);
  expect(box.top).toBeGreaterThanOrEqual(-0.5);
  expect(box.right).toBeLessThanOrEqual(size.width + 0.5);
  expect(box.bottom).toBeLessThanOrEqual(size.height + 0.5);
}

for (const kind of KINDS) {
  test(`${kind}: opened wide, every control can be reached after the window narrows, and back`, async ({
    page,
  }) => {
    const surface = await openAt(page, kind, DESKTOP);
    await resizeTo(page, surface, PHONE);
    await expectOnScreen(surface, PHONE);
    expect(await unreachable(surface)).toEqual([]);
    if (SURFACES[kind].phone !== 'anchored') {
      // A sheet leaves no strip of the page beside it.
      expect((await surface.boundingBox())!.width).toBeCloseTo(PHONE.width, 0);
    }

    await resizeTo(page, surface, DESKTOP);
    await expectOnScreen(surface, DESKTOP);
    expect(await unreachable(surface)).toEqual([]);
  });

  test(`${kind}: opened on a phone, every control can be reached after the window grows`, async ({
    page,
  }) => {
    const surface = await openAt(page, kind, PHONE);
    await resizeTo(page, surface, DESKTOP);
    await expectOnScreen(surface, DESKTOP);
    expect(await unreachable(surface)).toEqual([]);
  });
}

for (const kind of ['popover', 'served', 'arrow', 'preserve'] as const) {
  for (const [from, to] of [
    [DESKTOP, PHONE],
    [PHONE, DESKTOP],
  ] as const) {
    test(`${kind}: focus, typed text and a scrolled list survive ${from.width} to ${to.width}`, async ({
      page,
    }) => {
      const surface = await openAt(page, kind, from);
      const field = surface.getByLabel('Project name');
      const history = surface.getByRole('region', { name: 'History' });
      await field.fill('Apollo');
      await field.evaluate((element: HTMLInputElement) => element.setSelectionRange(2, 4));
      await history.evaluate((element) => {
        element.scrollTop = 60;
      });

      for (const size of [to, from]) {
        await resizeTo(page, surface, size);
        await expect(field).toBeFocused();
        await expect(field).toHaveValue('Apollo');
        expect(
          await field.evaluate((element: HTMLInputElement) => [
            element.selectionStart,
            element.selectionEnd,
          ]),
        ).toEqual([2, 4]);
        expect(await history.evaluate((element) => element.scrollTop)).toBe(60);
      }
    });
  }
}

test('a served panel that scrolls itself keeps its place when it docks and returns', async ({
  page,
}) => {
  const surface = await openAt(page, 'served', DESKTOP);
  const place = () => surface.evaluate((element) => element.scrollTop);
  // In view throughout: WebKit scrolls to a focused field that the sheet's title would cover.
  await surface.getByRole('button', { name: 'Use preset 4', exact: true }).focus();
  await surface.evaluate((element) => {
    // Within what the sheet can scroll too: it is taller, so less of the content is out of view.
    element.scrollTop = 40;
  });
  expect(await place()).toBe(40);
  await resizeTo(page, surface, PHONE);
  await expect(surface).toHaveAttribute('data-cinder-sheet', 'docked');
  expect(await place()).toBe(40);
  await resizeTo(page, surface, DESKTOP);
  await expect(surface).not.toHaveAttribute('data-cinder-sheet', /.*/u);
  expect(await place()).toBe(40);
});

test('the Close button of a sheet hands its focus to the panel when the sheet goes back', async ({
  page,
}) => {
  const surface = await openAt(page, 'popover', DESKTOP);
  await resizeTo(page, surface, PHONE);
  await surface.getByRole('button', { name: 'Close', exact: true }).focus();
  await resizeTo(page, surface, DESKTOP);
  await expect(surface).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(surface).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Open settings', exact: true })).toBeFocused();
});
