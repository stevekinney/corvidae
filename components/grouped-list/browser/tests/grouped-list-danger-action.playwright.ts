import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { fixtureRoute } from '../../../../testing/testing/src/playwright/layout-fixture.ts';
import { toneOf } from '../../../../testing/testing/src/playwright/reason-tone-support.ts';

// COR-3649: a row's destructive action draws Cinder's danger button, with its icon and words.

async function open(page: Page, width: number): Promise<void> {
  await resizeAndSettle(page, { width, height: 900 });
  await page.goto(fixtureRoute('grouped-list-danger-action'), { waitUntil: 'load' });
}

const danger = (page: Page, row: string): Locator =>
  page.getByTestId(row).getByRole('button', { name: 'Remove access', exact: true });

/** The fill a button paints, and the fill the danger token resolves to. */
function fills(control: Locator) {
  return control.evaluate((button) => {
    const probe = document.createElement('span');
    probe.style.background = 'var(--cinder-status-danger-solid)';
    document.body.append(probe);
    const token = getComputedStyle(probe).backgroundColor;
    probe.remove();
    return { own: getComputedStyle(button).backgroundColor, token };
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
  test(`in ${colorScheme}, a danger action paints the danger fill and reads on it`, async ({
    page,
  }) => {
    await page.addInitScript(
      (theme) => localStorage.setItem('browser-fixture-theme', theme),
      colorScheme,
    );
    await page.emulateMedia({ colorScheme });
    await open(page, 1280);
    await expect(page.locator('html')).toHaveAttribute('data-theme', colorScheme);
    const painted = await fills(danger(page, 'pair'));
    expect(painted.own).toBe(painted.token);
    const ordinary = await fills(page.getByRole('button', { name: 'Rename' }));
    expect(ordinary.own).not.toBe(ordinary.token);
    const words = await danger(page, 'pair').evaluate(toneOf);
    expect(words.contrast).toBeGreaterThanOrEqual(4.5);
  });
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
