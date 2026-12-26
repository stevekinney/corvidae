import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import { expect, test, type Page } from '@playwright/test';
import { fixtureRoute } from '../../../../testing/testing/src/playwright/layout-fixture.ts';
import { toneOf } from '../../../../testing/testing/src/playwright/reason-tone-support.ts';

// COR-3589: the time column's width and its caption's size can be set, and a group can drop its
// edge. Measured at comfortable density, the density of the design that asks for them.

async function open(page: Page): Promise<void> {
  await resizeAndSettle(page, { width: 1280, height: 900 });
  await page.goto(fixtureRoute('grouped-list-settings'), { waitUntil: 'load' });
  await page.evaluate(() => {
    document.documentElement.dataset['density'] = 'comfortable';
  });
}

function measure(page: Page, testId: string) {
  return page
    .getByTestId(testId)
    .getByTestId('soon')
    .evaluate((row) => {
      const part = (name: string) =>
        row.querySelector<HTMLElement>(`.cinder-grouped-list-item__${name}`)!;
      const size = (name: string) => Number.parseFloat(getComputedStyle(part(name)).fontSize);
      return {
        row: row.getBoundingClientRect().width,
        lead: part('lead').getBoundingClientRect().width,
        window: size('lead-window'),
        caption: size('lead-caption'),
        subtitle: size('subtitle'),
        trailing: size('trailing'),
      };
    });
}

test('a wide row takes a 108px lead and a 13px caption, and keeps its 15px subtitle', async ({
  page,
}) => {
  await open(page);
  const row = await measure(page, 'wide-set');
  expect(row.row).toBe(608);
  expect(row.lead).toBe(108);
  expect(row.window).toBe(19);
  expect(row.caption).toBe(13);
  expect(row.subtitle).toBe(15);
  expect(row.trailing).toBe(15);
});

test('a narrow row takes the same settings', async ({ page }) => {
  await open(page);
  const row = await measure(page, 'narrow-set');
  expect(row.lead).toBe(108);
  expect(row.caption).toBe(13);
});

test('unset, the lead is 112px wide and 100px narrow, with its own caption sizes', async ({
  page,
}) => {
  await open(page);
  const wide = await measure(page, 'wide-unset');
  expect(wide.lead).toBe(112);
  expect(wide.caption).toBe(wide.subtitle);
  const narrow = await measure(page, 'narrow-unset');
  expect(narrow.lead).toBe(100);
  expect(narrow.caption).toBe(12);
});

// COR-3608: the README's width holds the longest window the list shows, at the default window size
// and at the settings fixture's 19px.
for (const testId of ['wide-set', 'narrow-set', 'wide-example', 'narrow-example']) {
  test(`in ${testId}, the longest window ends inside its column`, async ({ page }) => {
    await open(page);
    const fit = await page
      .getByTestId(testId)
      .getByTestId('soon')
      .evaluate((row) => {
        const lead = row.querySelector('.cinder-grouped-list-item__lead')!;
        const window_ = row.querySelector('.cinder-grouped-list-item__lead-window')!;
        const range = document.createRange();
        range.selectNodeContents(window_);
        const text = range.getBoundingClientRect();
        const style = getComputedStyle(lead);
        const column = lead.getBoundingClientRect();
        return {
          text: window_.textContent.trim(),
          size: getComputedStyle(window_).fontSize,
          textWidth: text.width,
          columnWidth: column.width - Number.parseFloat(style.paddingInlineEnd),
          past: Math.max(
            column.left - text.left,
            text.right - (column.right - Number.parseFloat(style.paddingInlineEnd)),
          ),
        };
      });
    expect(fit.text).toBe('11 pm–2 am');
    expect(fit.past).toBeLessThanOrEqual(0.5);
  });
}

/** What a group draws: its fill, its border and the overlay that carries the page edge. */
function surface(page: Page, testId: string) {
  return page
    .getByTestId(testId)
    .locator('.cinder-grouped-list__group')
    .evaluate((group) => {
      const own = getComputedStyle(group);
      const overlay = getComputedStyle(group, '::after');
      return {
        fill: own.backgroundColor,
        page: getComputedStyle(document.body).backgroundColor,
        border: own.borderTopWidth,
        overlay: overlay.content,
        overlayBorder: overlay.borderTopWidth,
      };
    });
}

for (const colorScheme of ['light', 'dark'] as const) {
  test(`in ${colorScheme}, a group with edged={false} draws no edge and its text passes contrast`, async ({
    page,
  }) => {
    await page.addInitScript(
      (theme) => localStorage.setItem('browser-fixture-theme', theme),
      colorScheme,
    );
    await page.emulateMedia({ colorScheme });
    await open(page);
    await expect(page.locator('html')).toHaveAttribute('data-theme', colorScheme);
    const edged = await surface(page, 'edged');
    expect(edged.overlayBorder).toBe('1px');
    const edgeless = await surface(page, 'edgeless');
    expect(edgeless.overlay).toBe('none');
    expect(edgeless.border).toBe('0px');
    expect(edgeless.fill).not.toBe(edgeless.page);
    // The default group in light is the page's own white, which is why it needs its edge.
    if (colorScheme === 'light') expect(edged.fill).toBe(edged.page);

    const group = page.getByTestId('edgeless');
    for (const selector of [
      '.cinder-grouped-list-item__title',
      '.cinder-grouped-list-item__subtitle',
      '.cinder-grouped-list-item__trailing',
      '.cinder-grouped-list-item__lead-window',
      '.cinder-grouped-list-item__lead-caption',
      '.cinder-grouped-list-item__suggested',
      '.cinder-grouped-list__add-form button',
    ]) {
      for (const text of await group.locator(selector).all()) {
        const tone = await text.evaluate(toneOf);
        expect(tone.contrast, selector).toBeGreaterThanOrEqual(4.5);
      }
    }
  });
}

test('under forced colors a group with edged={false} keeps a border', async ({ page }) => {
  await page.emulateMedia({ forcedColors: 'active' });
  await open(page);
  const edgeless = await surface(page, 'edgeless');
  expect(edgeless.border).toBe('1px');
});
