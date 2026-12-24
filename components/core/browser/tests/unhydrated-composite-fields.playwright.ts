/// <reference lib="dom" />
/**
 * COR-3460: Combobox, MultiSelect, TagInput, PinInput and PhoneInput submit what a person entered
 * when nothing has hydrated them. Each form is posted to an intercepted route and read back.
 *
 * "Unhydrated" is the server HTML with its scripts removed (`scripts/server-rendered-page.ts`),
 * checked with JavaScript both off and on. The other blocks mount the same component.
 */

import { FIXTURE_ORIGIN } from '@lostgradient/testing/browser/fixture-port';
import { fixtureRoute } from '@lostgradient/testing/playwright/overlay-fixture';
import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import { expect, test, type Page } from '@playwright/test';
import {
  openServerRenderedPage,
  renderServerPage,
  type ServerRenderedPage,
} from '../../../examples/browser/fixture-support/scripts/server-rendered-page.ts';

const SOURCE = new URL('../fixtures/composite-fields.svelte', import.meta.url).pathname;
const PATH = '/server-rendered/composite-fields';
const FIELDS = ['combobox', 'multi-select', 'tag-input', 'pin-input', 'phone-input'];

/** What the prefilled form sends from server HTML, unedited. */
const PREFILLED = [
  ['fruit.text', 'Banana'],
  ['tool', 'saw'],
  ['tag', 'svelte'],
  ['tag', ''],
  ['code', '123456'],
  ['phone.country', 'GB'],
  ['phone.national', '020 7946 0958'],
];

/** The same form once mounted. */
const MOUNTED = [
  ['fruit.text', 'Banana'],
  ['fruit', 'banana'],
  ['tool', 'saw'],
  ['tag', 'svelte'],
  ['code', '123456'],
  ['phone.country', 'GB'],
  ['phone.national', '020 7946 0958'],
  ['phone', '+442079460958'],
];

let rendered: ServerRenderedPage;

test.beforeAll(async () => {
  rendered = await renderServerPage(SOURCE);
});

/** Presses the form's button and returns the entries the browser posted. */
async function submit(page: Page, kind: 'empty' | 'prefilled'): Promise<string[][]> {
  const url = new URL(`${PATH}/${kind}`, FIXTURE_ORIGIN).href;
  await page.route(url, (route) =>
    route.fulfill({ status: 200, contentType: 'text/html', body: '<p>received</p>' }),
  );
  const [request] = await Promise.all([
    page.waitForRequest(url),
    page.getByRole('button', { name: `Send ${kind}` }).click(),
  ]);
  expect(request.method()).toBe('POST');
  return [...new URLSearchParams(request.postData() ?? '')];
}

/** Enters a value into each of the five fields of one form, with the controls a person uses. */
async function enterValues(page: Page, kind: 'empty' | 'prefilled'): Promise<void> {
  const form = page.locator(`#composite-${kind}`);
  await form.locator(`#${kind}-fruit`).fill('Apple');
  // Leave the field, so the datalist's own list is closed before the next press.
  await form.locator(`#${kind}-fruit`).blur();
  await form.locator(`#${kind}-tools`).click();
  await form.getByText('Drill', { exact: true }).click();
  await page.keyboard.press('Escape');
  await expect(form.getByText('Drill', { exact: true })).toBeHidden();
  await form.locator(`#${kind}-tags`).fill('bun');
  await form.locator(`#${kind}-code`).fill('654321');
  await form.locator(`#${kind}-phone-country`).selectOption('GB');
  await form.locator(`#${kind}-phone`).fill('02079460000');
}

/** Types `code` into the required PinInput and asks the browser whether its form may submit. */
async function requiredCodeValidity(page: Page, code: string): Promise<boolean> {
  await page.locator('#required-code').fill(code);
  return page.locator('#required-pin').evaluate((form) => {
    if (!(form instanceof HTMLFormElement)) throw new Error('not a form');
    return form.checkValidity();
  });
}

for (const javaScriptEnabled of [false, true]) {
  test.describe(`unhydrated, with JavaScript ${javaScriptEnabled ? 'on' : 'off'}`, () => {
    test.use({ javaScriptEnabled });

    test('submits what was entered into empty fields', async ({ page }) => {
      await openServerRenderedPage(page, rendered, { path: PATH });
      await enterValues(page, 'empty');
      expect(await submit(page, 'empty')).toEqual([
        ['fruit.text', 'Apple'],
        ['tool', 'drill'],
        ['tag', 'bun'],
        ['code', '654321'],
        ['phone.country', 'GB'],
        ['phone.national', '02079460000'],
      ]);
    });

    test('refuses a required code until every character is in', async ({ page }) => {
      await openServerRenderedPage(page, rendered, { path: PATH });
      expect(await requiredCodeValidity(page, '1')).toBe(false);
      expect(await requiredCodeValidity(page, '123456')).toBe(true);
    });

    test('shows each prefilled value and submits it unedited', async ({ page }) => {
      await openServerRenderedPage(page, rendered, { path: PATH });
      const form = page.locator('#composite-prefilled');
      await expect(form.locator('#prefilled-fruit')).toHaveValue('Banana');
      await expect(form.locator('#prefilled-tools')).toContainText('Saw');
      await expect(form.locator('.cinder-tag-input__chip')).toHaveText(/svelte/);
      await expect(form.locator('#prefilled-code')).toHaveValue('123456');
      await expect(form.locator('#prefilled-phone-country')).toHaveValue('GB');
      await expect(form.locator('.cinder-phone-input__country-summary')).toHaveText('GB +44');
      await expect(form.locator('#prefilled-phone')).toHaveValue('020 7946 0958');
      expect(await submit(page, 'prefilled')).toEqual(PREFILLED);
    });

    test('submits the edit, never the original value', async ({ page }) => {
      await openServerRenderedPage(page, rendered, { path: PATH });
      const form = page.locator('#composite-prefilled');
      await form.locator('#prefilled-tools').click();
      await form.getByText('Saw', { exact: true }).last().click();
      await page.keyboard.press('Escape');
      await enterValues(page, 'prefilled');
      expect(await submit(page, 'prefilled')).toEqual([
        ['fruit.text', 'Apple'],
        ['tool', 'drill'],
        ['tag', 'svelte'],
        ['tag', 'bun'],
        ['code', '654321'],
        ['phone.country', 'GB'],
        ['phone.national', '02079460000'],
      ]);
    });
  });
}

test.describe('mounted', () => {
  test('refuses a short required code, and a letter leaves a full one alone', async ({ page }) => {
    await page.goto(fixtureRoute('composite-fields'), { waitUntil: 'load' });
    await expect(page.locator('#prefilled-fruit')).toHaveValue('Banana');
    expect(await requiredCodeValidity(page, '1')).toBe(false);
    expect(await requiredCodeValidity(page, '123456')).toBe(true);
    await page.locator('#required-code').press('Home');
    await page.keyboard.type('x');
    await expect(page.locator('#required-code')).toHaveValue('123456');
  });

  test('submits the same name entries, and the new ones beside them', async ({ page }) => {
    await page.goto(fixtureRoute('composite-fields'), { waitUntil: 'load' });
    await expect(page.locator('#prefilled-fruit')).toHaveValue('Banana');
    expect(await submit(page, 'prefilled')).toEqual(MOUNTED);
  });

  test('submits an edit in place of the original value', async ({ page }) => {
    await page.goto(fixtureRoute('composite-fields'), { waitUntil: 'load' });
    const form = page.locator('#composite-prefilled');
    await form.locator('#prefilled-fruit').fill('Appl');
    await page.getByRole('option', { name: 'Apple' }).click();
    await form.locator('#prefilled-tools').click();
    await page.getByRole('option', { name: 'Drill' }).click();
    await page.keyboard.press('Escape');
    await form.locator('#prefilled-tags').fill('bun');
    await form.locator('#prefilled-tags').press('Enter');
    await form.locator('#prefilled-code').fill('654321');
    await form.locator('#prefilled-phone').fill('02079460000');
    expect(await submit(page, 'prefilled')).toEqual([
      ['fruit.text', 'Apple'],
      ['fruit', 'apple'],
      ['tool', 'saw'],
      ['tool', 'drill'],
      ['tag', 'svelte'],
      ['tag', 'bun'],
      ['code', '654321'],
      ['phone.country', 'GB'],
      ['phone.national', '020 7946 0000'],
      ['phone', '+442079460000'],
    ]);
  });
});

/**
 * For each field of both forms, the box of its wrapper and of every control a person sees in it,
 * measured from the form's corner so the two hosts' page margins do not count.
 */
async function fieldBoxes(page: Page): Promise<string[]> {
  const boxes: string[] = [];
  for (const form of await page.locator('form[id^="composite-"]').all()) {
    const origin = (await form.boundingBox())!;
    for (const field of FIELDS) {
      const wrapper = form.locator(`[data-field="${field}"]`);
      // A mounted required field adds a one-pixel `aria-hidden` validity proxy, which nobody sees.
      // MultiSelect's clear button lies over its trigger and is hidden until it works.
      const controls = wrapper.locator(
        ':is(input, button, select):visible:not([aria-hidden="true"], .cinder-multi-select__clear)',
      );
      for (const element of [wrapper, ...(await controls.all())]) {
        const box = await element.boundingBox();
        expect(box, field).not.toBeNull();
        const edges = [box!.x - origin.x, box!.y - origin.y, box!.width, box!.height];
        boxes.push(`${field} ${edges.map((edge) => Math.round(edge)).join(' ')}`);
      }
    }
  }
  return boxes;
}

/** At 320px all twelve cells are on screen, inside the field, and a press on the last one focuses it. */
async function expectWholeCodeAt320(page: Page): Promise<void> {
  const input = page.locator('#long-code');
  await expect(input).toHaveValue('123456789012');
  const field = page.locator('.cinder-pin-input', { has: input });
  const row = (await field.boundingBox())!;
  expect(row.x + row.width).toBeLessThanOrEqual(320);
  const cells = field.locator('.cinder-pin-input__segment');
  await expect(cells).toHaveCount(12);
  const digit = await input.evaluate((element) => {
    const context = document.createElement('canvas').getContext('2d')!;
    context.font = getComputedStyle(element).font;
    return context.measureText('0').width;
  });
  for (const cell of await cells.all()) {
    const box = (await cell.boundingBox())!;
    expect(box.width).toBeGreaterThan(digit);
    expect(box.x + box.width).toBeLessThanOrEqual(row.x + row.width + 0.5);
  }
  const last = (await cells.last().boundingBox())!;
  await page.mouse.click(last.x + last.width / 2, last.y + last.height / 2);
  await expect(input).toBeFocused();
  expect(await input.evaluate((element) => element.scrollLeft)).toBe(0);
}

for (const host of ['unhydrated', 'mounted']) {
  test(`at 320px a twelve-character code fits, ${host}`, async ({ page }) => {
    await resizeAndSettle(page, { width: 320, height: 900 });
    if (host === 'unhydrated') await openServerRenderedPage(page, rendered, { path: PATH });
    else {
      await page.goto(fixtureRoute('composite-fields'), { waitUntil: 'load' });
      await expect(page.locator('#prefilled-fruit')).toHaveValue('Banana');
    }
    await expectWholeCodeAt320(page);
  });
}

test('before mount the clear button is hidden and the chevron follows the popover', async ({
  page,
}) => {
  await openServerRenderedPage(page, rendered, { path: PATH });
  const control = page.locator('#composite-prefilled [data-field="multi-select"]');
  await expect(control.locator('.cinder-multi-select__clear')).toBeHidden();
  const chevron = control.locator('.cinder-multi-select__chevron');
  const turned = () => chevron.evaluate((element) => getComputedStyle(element).transform);
  const closed = await turned();
  await control.locator('#prefilled-tools').click();
  await expect.poll(turned).not.toBe(closed);
});

for (const width of [320, 1280]) {
  test(`at ${width}px hydration changes no field's box`, async ({ page, browser }) => {
    await resizeAndSettle(page, { width, height: 900 });
    await openServerRenderedPage(page, rendered, { path: PATH });
    await page.evaluate(() => document.fonts.ready);
    const served = await fieldBoxes(page);
    expect(served.length).toBeGreaterThan(FIELDS.length * 2);

    const context = await browser.newContext({ viewport: { width, height: 900 } });
    try {
      const mounted = await context.newPage();
      await mounted.goto(fixtureRoute('composite-fields'), { waitUntil: 'load' });
      await expect(mounted.locator('#prefilled-fruit')).toHaveValue('Banana');
      await mounted.evaluate(() => document.fonts.ready);
      await expect.poll(() => fieldBoxes(mounted)).toEqual(served);
    } finally {
      await context.close();
    }
  });
}
