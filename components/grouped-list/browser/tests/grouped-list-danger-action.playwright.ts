import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { fixtureRoute } from '../../../../testing/testing/src/playwright/layout-fixture.ts';
import { toneOf } from '../../../../testing/testing/src/playwright/reason-tone-support.ts';

// COR-3649: a row's destructive action draws Cinder's ghost-danger button, with its icon and words,
// and on a narrow row one that starts a line has its icon on the text edge.

async function open(page: Page, width: number): Promise<void> {
  await resizeAndSettle(page, { width, height: 900 });
  await page.goto(fixtureRoute('grouped-list-danger-action'), { waitUntil: 'load' });
}

const danger = (page: Page, row: string): Locator =>
  page.getByTestId(row).getByRole('button', { name: 'Remove access', exact: true });

/** A button's fill and text color, beside what the danger text token resolves to. */
function paint(control: Locator) {
  return control.evaluate((button) => {
    const probe = document.createElement('span');
    probe.style.color = 'var(--cinder-status-danger-text)';
    document.body.append(probe);
    const token = getComputedStyle(probe).color;
    probe.remove();
    const own = getComputedStyle(button);
    return { face: own.backgroundColor, text: own.color, token };
  });
}

/**
 * Where a row's action sits against its title, along the start edge of the writing direction: how
 * far the icon and the border are from the text edge, whether the button starts a line, the gap to the button
 * before it, and how much room is left for the focus ring inside the group.
 */
function placement(control: Locator) {
  return control.evaluate((button) => {
    const row = button.closest('li')!;
    const rtl = getComputedStyle(button).direction === 'rtl';
    const start = (element: Element) => {
      const rect = element.getBoundingClientRect();
      return rtl ? -rect.right : rect.left;
    };
    const end = (element: Element) => {
      const rect = element.getBoundingClientRect();
      return rtl ? -rect.left : rect.right;
    };
    const own = button.getBoundingClientRect();
    const before = [...button.parentElement!.querySelectorAll('.cinder-button')].filter(
      (other) =>
        other !== button && Math.abs(other.getBoundingClientRect().top - own.top) < own.height / 2,
    )[0];
    const style = getComputedStyle(button);
    // What a focus ring reaches past the button: the outline forced colors draws, or the shadow.
    const outline =
      style.outlineStyle === 'none'
        ? 0
        : Number.parseFloat(style.outlineOffset) + Number.parseFloat(style.outlineWidth);
    const spreads = [...style.boxShadow.matchAll(/0px 0px 0px ([\d.]+)px/g)].map((match) =>
      Number(match[1]),
    );
    const group = row.closest('.cinder-grouped-list__group')!;
    return {
      icon: start(button.querySelector('svg')!) - start(row.querySelector('[class*="__title"]')!),
      border: start(button) - start(row.querySelector('[class*="__title"]')!),
      startsLine: before === undefined,
      gap: before === undefined ? undefined : start(button) - end(before),
      room: start(button) - start(group),
      ring: Math.max(outline, ...spreads),
    };
  });
}

/** How far the icon and the words reach past the button, and the button past its row. */
function overflow(control: Locator) {
  return control.evaluate((button) => {
    const own = button.getBoundingClientRect();
    const row = button.closest('li')!.getBoundingClientRect();
    const range = document.createRange();
    range.selectNodeContents(button);
    const icon = button.querySelector('svg')!.getBoundingClientRect();
    const content = [...range.getClientRects(), icon].filter((rect) => rect.width > 0);
    return {
      icon: Math.min(icon.width, icon.height),
      content: Math.max(
        ...content.map((rect) =>
          Math.max(
            own.left - rect.left,
            rect.right - own.right,
            own.top - rect.top,
            rect.bottom - own.bottom,
          ),
        ),
      ),
      row: Math.max(row.left - own.left, own.right - row.right),
      page: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    };
  });
}

for (const colorScheme of ['light', 'dark'] as const) {
  test(`in ${colorScheme}, a danger action has no fill at rest and danger words that read`, async ({
    page,
  }) => {
    await page.addInitScript(
      (theme) => localStorage.setItem('browser-fixture-theme', theme),
      colorScheme,
    );
    await page.emulateMedia({ colorScheme });
    await open(page, 1280);
    await expect(page.locator('html')).toHaveAttribute('data-theme', colorScheme);
    const rest = await paint(danger(page, 'pair'));
    expect(rest.face).toBe('rgba(0, 0, 0, 0)');
    expect(rest.text).toBe(rest.token);
    const words = await danger(page, 'pair').evaluate(toneOf);
    expect(words.contrast).toBeGreaterThanOrEqual(4.5);
    await danger(page, 'pair').hover();
    // Hovering fills it, which is the button's shape.
    await expect(danger(page, 'pair')).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  });
}

// COR-3649: 240px wraps the second action of the `pair` row, so it starts a line there too.
for (const direction of ['ltr', 'rtl'] as const) {
  for (const width of [240, 320, 390]) {
    for (const size of ['100%', '200%'] as const) {
      test(`at ${width}px, ${direction}, ${size} text, an action that starts a line has its icon on the text edge`, async ({
        page,
      }) => {
        await open(page, width);
        await page.evaluate(
          ([dir, fontSize]) => {
            document.documentElement.dir = dir!;
            document.documentElement.style.fontSize = fontSize!;
          },
          [direction, size],
        );
        for (const row of ['pair', 'alone']) {
          // Focused from the keyboard, so the ring that is drawn is measured.
          await danger(page, row).focus();
          await page.keyboard.press('Shift+Tab');
          await page.keyboard.press('Tab');
          await expect(danger(page, row)).toBeFocused();
          const placed = await placement(danger(page, row));
          if (placed.startsLine) {
            expect.soft(Math.abs(placed.icon), `${row}: on the text edge`).toBeLessThanOrEqual(0.5);
          } else {
            expect.soft(placed.gap, `${row}: clear of the one before`).toBeGreaterThanOrEqual(7.5);
          }
          expect.soft(placed.ring, `${row}: draws a ring`).toBeGreaterThan(0);
          expect.soft(placed.room, `${row}: the ring fits`).toBeGreaterThanOrEqual(placed.ring);
        }
      });
    }
  }
}

test('at 240px a wrapped action is measured as starting its own line', async ({ page }) => {
  await open(page, 240);
  const placed = await placement(danger(page, 'pair'));
  expect(placed.startsLine).toBe(true);
});

// Forced colors draws the border, which is then what the eye reads as the start of the action.
for (const direction of ['ltr', 'rtl'] as const) {
  for (const width of [320, 390]) {
    test(`under forced colors at ${width}px, ${direction}, the border starts on the text edge`, async ({
      page,
    }) => {
      await page.emulateMedia({ forcedColors: 'active' });
      await open(page, width);
      await page.evaluate((dir) => {
        document.documentElement.dir = dir;
      }, direction);
      const control = danger(page, 'alone');
      await expect(control).not.toHaveCSS('border-top-width', '0px');
      const placed = await placement(control);
      expect(placed.startsLine).toBe(true);
      expect(Math.abs(placed.border)).toBeLessThanOrEqual(0.5);
    });
  }
}

test('under forced colors the icon and the words still carry the action', async ({ page }) => {
  await page.emulateMedia({ forcedColors: 'active' });
  await open(page, 1280);
  const control = danger(page, 'pair');
  await expect(control).toHaveText('Remove access');
  const icon = await control.locator('svg').evaluate((svg) => {
    const box = svg.getBoundingClientRect();
    const own = getComputedStyle(svg);
    return {
      size: Math.min(box.width, box.height),
      stroke: own.stroke,
      text: getComputedStyle(svg.closest('button')!).color,
      face: getComputedStyle(svg.closest('button')!).backgroundColor,
    };
  });
  expect(icon.size).toBeGreaterThan(0);
  // The glyph follows the forced text color, so it is drawn where the words are.
  expect(icon.stroke).toBe(icon.text);
  expect(icon.stroke).not.toBe(icon.face);
});

for (const direction of ['ltr', 'rtl'] as const) {
  for (const size of ['100%', '200%'] as const) {
    test(`at 320px, ${direction}, ${size} text, a danger action is not cut off`, async ({
      page,
    }) => {
      await open(page, 320);
      await page.evaluate(
        ([dir, fontSize]) => {
          document.documentElement.dir = dir!;
          document.documentElement.style.fontSize = fontSize!;
        },
        [direction, size],
      );
      for (const row of ['pair', 'alone']) {
        const past = await overflow(danger(page, row));
        expect.soft(past.icon, row).toBeGreaterThan(0);
        expect.soft(past.content, `${row}: inside the button`).toBeLessThanOrEqual(0.5);
        expect.soft(past.row, `${row}: inside the row`).toBeLessThanOrEqual(0.5);
        expect.soft(past.page, `${row}: no page scroll`).toBeLessThanOrEqual(0);
      }
    });
  }
}
