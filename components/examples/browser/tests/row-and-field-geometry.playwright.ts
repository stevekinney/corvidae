/// <reference lib="dom" />
/**
 * What a stylesheet cannot show on its own: a selected row's accent bar is as tall as the row, a
 * TagInput chip sits on its field's centre and fits its empty height, ShortcutField's clear mark is
 * inside the field, an open SpeedDial paints no box, and ShareCard's button is level with its value.
 */
import { openFixture } from '@lostgradient/testing/playwright/overlay-fixture';
import { expect, test, type Page } from '@playwright/test';

async function barAndRow(page: Page, selector: string) {
  return page
    .locator(selector)
    .first()
    .evaluate((row) => ({
      row: row.getBoundingClientRect().height,
      bar: Number.parseFloat(getComputedStyle(row, '::before').blockSize),
      start: getComputedStyle(row).borderStartStartRadius,
      end: getComputedStyle(row).borderStartEndRadius,
    }));
}

for (const [slug, selector] of [
  ['selectable-row', '.cinder-selectable-row[data-cinder-selected]'],
  ['action-row', '.cinder-action-row[data-cinder-selected]'],
  ['transfer-list', ".cinder-transfer-list__option[aria-selected='true']"],
] as const) {
  for (const direction of ['ltr', 'rtl'] as const) {
    test(`${slug}: the accent bar is as tall as its row, square where it touches (${direction})`, async ({
      page,
    }) => {
      await openFixture(page, slug);
      await page.evaluate((value) => (document.documentElement.dir = value), direction);
      const { row, bar, start, end } = await barAndRow(page, selector);
      expect(row).toBeGreaterThan(20);
      expect(bar).toBeCloseTo(row, 0);
      expect(start).toBe('0px');
      expect(end).not.toBe('0px');
    });
  }
}

test('selectable-row: a row drawn with the tint alone keeps its round corners', async ({
  page,
}) => {
  await openFixture(page, 'selectable-row');
  const selector = '.cinder-selectable-row[data-cinder-selected]';
  await page
    .locator(selector)
    .first()
    .evaluate((row) => row.setAttribute('data-cinder-selected-indicator', 'tint'));
  for (const direction of ['ltr', 'rtl']) {
    await page.evaluate((value) => (document.documentElement.dir = value), direction);
    const { start, end } = await barAndRow(page, selector);
    expect(start).not.toBe('0px');
    expect(end).toBe(start);
  }
});

test('selectable-row: buttons that drop under the words start where the words start', async ({
  page,
}) => {
  await openFixture(page, 'selectable-row');
  const row = page
    .locator('.cinder-selectable-row--has-leading.cinder-selectable-row--has-trailing-actions')
    .first();
  const measure = (inlineSize: string, direction: string) =>
    row.evaluate(
      (element, [size, value]) => {
        document.documentElement.dir = value!;
        (element as HTMLElement).style.inlineSize = size!;
        const box = (selector: string) => element.querySelector(selector)!.getBoundingClientRect();
        const body = box('.cinder-selectable-row__body');
        const action = box('.cinder-selectable-row__trailing-actions > *');
        return {
          offset: value === 'rtl' ? body.right - action.right : action.left - body.left,
          under: action.top >= body.bottom,
        };
      },
      [inlineSize, direction],
    );
  for (const direction of ['ltr', 'rtl']) {
    const narrow = await measure('20rem', direction);
    expect(narrow.under).toBe(true);
    expect(narrow.offset).toBeCloseTo(0, 0);
    const wide = await measure('40rem', direction);
    expect(wide.under).toBe(false);
  }
});

test('parameter-field: only a changed value carries the bar', async ({ page }) => {
  await openFixture(page, 'parameter-field');
  const field = page.locator('.cinder-parameter-field').first();
  const bar = field.locator('.cinder-parameter-field__rail');
  await field.evaluate((element) => element.removeAttribute('data-cinder-overridden'));
  await expect(bar).toHaveCSS('visibility', 'hidden');
  const before = await field.boundingBox();
  await field.evaluate((element) => element.setAttribute('data-cinder-overridden', ''));
  await expect(bar).toHaveCSS('visibility', 'visible');
  expect(await field.boundingBox()).toEqual(before);
});

test('autocomplete: the active option bar stands clear of its words', async ({ page }) => {
  await openFixture(page, 'autocomplete');
  const input = page.getByRole('combobox').first();
  await input.fill('a');
  await input.press('ArrowDown');
  const option = page.locator('.cinder-autocomplete__option[data-cinder-active]').first();
  await expect(option).toBeVisible();
  const gap = await option.evaluate(
    (element) =>
      Number.parseFloat(getComputedStyle(element).paddingLeft) -
      Number.parseFloat(getComputedStyle(element, '::before').inlineSize),
  );
  expect(gap).toBeGreaterThanOrEqual(8);
});

test('autocomplete: the active option bar is as tall as the option', async ({ page }) => {
  await openFixture(page, 'autocomplete');
  const input = page.getByRole('combobox').first();
  await input.fill('a');
  await input.press('ArrowDown');
  const active = '.cinder-autocomplete__option[data-cinder-active]';
  await expect(page.locator(active).first()).toBeVisible();
  const { row, bar } = await barAndRow(page, active);
  expect(bar).toBeCloseTo(row, 0);
});

test('tag-input: the first chip sits on the field centre and does not make it taller', async ({
  page,
}) => {
  await openFixture(page, 'tag-input');
  const field = page.locator('.cinder-tag-input__control').first();
  const empty = await field.evaluate((element) => element.getBoundingClientRect().height);
  const input = field.locator('input');
  await input.fill('Maps');
  await input.press('Enter');
  await expect(field.locator('.cinder-tag-input__chip')).toHaveCount(1);
  const measured = await field.evaluate((element) => {
    const box = element.getBoundingClientRect();
    const chip = element.querySelector('.cinder-tag-input__chip')!.getBoundingClientRect();
    const label = element.querySelector('.cinder-tag-input__chip-label')!.getBoundingClientRect();
    const mark = element.querySelector('.cinder-tag-input__remove svg')!.getBoundingClientRect();
    return {
      height: box.height,
      above: chip.top - box.top,
      below: box.bottom - chip.bottom,
      start: label.left - chip.left,
      between: mark.left - label.right,
      end: chip.right - mark.right,
    };
  });
  expect(measured.height).toBe(empty);
  expect(measured.above).toBeCloseTo(measured.below, 0);
  // The mark is as far from the label and the end as the label is from the start, within 2px.
  expect(Math.abs(measured.between - measured.start)).toBeLessThanOrEqual(2);
  expect(Math.abs(measured.end - measured.start)).toBeLessThanOrEqual(2);
});

test('tag-input: two short tags on a phone leave no empty second line', async ({ page }) => {
  await openFixture(page, 'tag-input');
  const field = page.locator('.cinder-tag-input__control').first();
  const input = field.locator('input');
  const empty = await field.evaluate((element) => element.getBoundingClientRect().height);
  for (const tag of ['Maps', 'Trips']) {
    await input.fill(tag);
    await input.press('Enter');
  }
  await expect(field.locator('.cinder-tag-input__chip')).toHaveCount(2);
  // The room a 390px phone leaves beside two such tags: about 100px.
  const height = await field.evaluate((element) => {
    const chips = element.querySelector('.cinder-tag-input__listbox')!.getBoundingClientRect();
    const style = getComputedStyle(element);
    const inset = parseFloat(style.paddingInlineStart) + parseFloat(style.paddingInlineEnd) + 2;
    (element as HTMLElement).style.inlineSize =
      `${chips.width + parseFloat(style.columnGap) + 100 + inset}px`;
    return element.getBoundingClientRect().height;
  });
  expect(height).toBe(empty);
});

test('shortcut-field: the clear mark is inside the field and clearing moves nothing', async ({
  page,
}) => {
  await openFixture(page, 'shortcut-field');
  const field = page.getByRole('textbox').first();
  const before = (await field.boundingBox())!;
  const clear = page.getByRole('button', { name: 'Clear shortcut' }).first();
  const mark = (await clear.boundingBox())!;
  expect(mark.x).toBeGreaterThan(before.x);
  expect(mark.x + mark.width).toBeLessThan(before.x + before.width);
  expect(mark.y + mark.height / 2).toBeCloseTo(before.y + before.height / 2, 0);
  await clear.click();
  await expect(clear).toHaveCount(0);
  await expect(field).toBeFocused();
  expect(await field.boundingBox()).toEqual(before);
});

test('speed-dial: the open actions have no box, and the space beside them is the page’s', async ({
  page,
}) => {
  await openFixture(page, 'speed-dial');
  await page.getByRole('button', { name: 'Quick actions' }).first().click();
  const actions = page.locator('.cinder-speed-dial__actions[data-cinder-open]').first();
  await expect(actions).toBeVisible();
  await expect(actions).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  await expect(actions).toHaveCSS('border-top-width', '0px');
  await expect(actions).toHaveCSS('box-shadow', 'none');
  const box = (await actions.boundingBox())!;
  const hit = await page.evaluate(
    ([x, y]) =>
      document.elementFromPoint(x!, y!)?.closest('.cinder-speed-dial__actions') !== null &&
      document.elementFromPoint(x!, y!) !== null,
    [box.x + 3, box.y + box.height / 2],
  );
  expect(hit).toBe(false);
});

test('share-card: the copy button is level with the value and beside it', async ({ page }) => {
  await openFixture(page, 'share-card');
  const card = page.locator('.cinder-share-card').first();
  const value = (await card.locator('.cinder-share-card__value').boundingBox())!;
  const button = (await card.locator('.cinder-share-card__action').first().boundingBox())!;
  expect(button.x).toBeGreaterThanOrEqual(value.x + value.width);
  expect(button.y).toBeCloseTo(value.y, 0);
});

test('invocation-rule-builder: under touch a line is compact and still takes a 44px press, and its editor is one height', async ({
  browser,
}) => {
  const context = await browser.newContext({
    hasTouch: true,
    isMobile: true,
    viewport: { width: 390, height: 844 },
  });
  try {
    const page = await context.newPage();
    await openFixture(page, 'invocation-rule-builder');
    const heightsIn = (selector: string, controls: string) =>
      page
        .locator(selector)
        .first()
        .evaluate(
          (row, wanted) =>
            [...row.querySelectorAll(wanted)].map((control) =>
              Math.round(control.getBoundingClientRect().height),
            ),
          controls,
        );
    const line = await heightsIn('[data-irb-clause="action"]', 'button');
    expect(line).toEqual([32, 32]);

    // What a press just inside 44px reaches, measured from each part's middle.
    const reached = await page.locator('[data-irb-part]').evaluateAll((parts) =>
      parts.map((part) => {
        part.scrollIntoView({ block: 'center' });
        const box = part.getBoundingClientRect();
        const middle = box.top + box.height / 2;
        return [middle - 21, middle + 21].every(
          (y) => document.elementFromPoint(box.left + box.width / 2, y)?.closest('button') === part,
        );
      }),
    );
    expect(reached.length).toBeGreaterThan(1);
    expect(reached).not.toContain(false);

    await page.locator('[data-irb-part]').first().click();
    await expect(page.getByRole('dialog')).toBeVisible();
    const editor = await heightsIn(
      '.cinder-invocation-rule-builder__editor',
      '.cinder-select, input, button',
    );
    expect(editor).toEqual([44, 44, 44, 44, 44]);
  } finally {
    await context.close();
  }
});

test('each button of a rule keeps its own 44px on a wide touch screen', async ({ browser }) => {
  const context = await browser.newContext({
    hasTouch: true,
    viewport: { width: 1024, height: 768 },
  });
  try {
    const page = await context.newPage();
    await openFixture(page, 'invocation-rule-builder');
    const controls = page.locator('.cinder-invocation-rule-builder__rule-controls').first();
    await expect(controls).toBeVisible();
    const reached = await controls.locator('button').evaluateAll((buttons) =>
      buttons.map((button) => {
        button.scrollIntoView({ block: 'center' });
        const box = button.getBoundingClientRect();
        const middle = box.left + box.width / 2;
        return [middle - 21, middle + 21].every(
          (x) =>
            document.elementFromPoint(x, box.top + box.height / 2)?.closest('button') === button,
        );
      }),
    );
    expect(reached).toEqual([true, true, true]);
  } finally {
    await context.close();
  }
});
