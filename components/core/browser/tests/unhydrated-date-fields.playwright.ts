/// <reference lib="dom" />
/**
 * COR-3461: DatePicker and DateRangeField submit a value in a native form. Each form is posted to an
 * intercepted route and the submitted values are read back.
 *
 * "Unhydrated" is the server HTML with its scripts removed (`scripts/server-rendered-page.ts`),
 * checked with JavaScript both off and on. The last block drives the same forms mounted.
 */

import { FIXTURE_ORIGIN } from '@lostgradient/testing/browser/fixture-port';
import { fixtureRoute } from '@lostgradient/testing/playwright/overlay-fixture';
import { expect, test, type Page } from '@playwright/test';
import {
  openServerRenderedPage,
  renderServerPage,
  type ServerRenderedPage,
} from '../../../examples/browser/fixture-support/scripts/server-rendered-page.ts';

const SOURCE = new URL('../fixtures/date-fields.svelte', import.meta.url).pathname;
const PATH = '/server-rendered/date-fields';

let rendered: ServerRenderedPage;

test.beforeAll(async () => {
  rendered = await renderServerPage(SOURCE);
});

/** Answers both forms' actions and collects every body posted to them. */
async function collectSubmissions(page: Page): Promise<string[]> {
  const bodies: string[] = [];
  for (const form of ['empty', 'filled']) {
    await page.route(new URL(`${PATH}/${form}`, FIXTURE_ORIGIN).href, (route) => {
      bodies.push(route.request().postData() ?? '');
      return route.fulfill({ status: 200, contentType: 'text/html', body: '<p>received</p>' });
    });
  }
  return bodies;
}

/** Presses a form's submit button and returns what the browser posted. */
async function submit(page: Page, form: 'empty' | 'filled'): Promise<Array<[string, string]>> {
  const url = new URL(`${PATH}/${form}`, FIXTURE_ORIGIN).href;
  const [request] = await Promise.all([
    page.waitForRequest(url),
    page.getByRole('button', { name: `Send ${form} form` }).click(),
  ]);
  return [...new URLSearchParams(request.postData() ?? '')];
}

for (const javaScriptEnabled of [false, true]) {
  test.describe(`unhydrated, with JavaScript ${javaScriptEnabled ? 'on' : 'off'}`, () => {
    test.use({ javaScriptEnabled });

    test('blocks an empty required field, then posts what was typed', async ({ page }) => {
      const bodies = await collectSubmissions(page);
      await openServerRenderedPage(page, rendered, { path: PATH });
      for (const id of ['due', 'stay-start', 'stay-end']) {
        await expect(page.locator(`#${id}`)).toHaveAttribute('required', '');
      }

      await page.getByRole('button', { name: 'Send empty form' }).click();
      await expect(page.locator('#due:invalid')).toBeFocused();

      await page.locator('#due').fill('2026-06-29');
      await page.locator('#stay-start').fill('2026-07-01');
      await page.locator('#stay-end').fill('2026-07-04');
      await page.locator('#at').fill('2026-06-29T09:30');

      // `note` is empty and enabled, so it posts an empty string; the disabled fields post nothing.
      expect(await submit(page, 'empty')).toEqual([
        ['due', '2026-06-29'],
        ['stay.start', '2026-07-01'],
        ['stay.end', '2026-07-04'],
        ['at', '2026-06-29T09:30'],
        ['note', ''],
      ]);
      // The blocked press posted nothing.
      expect(bodies).toHaveLength(1);
    });
  });
}

test.describe('hydrated', () => {
  test.beforeEach(async ({ page }) => {
    await collectSubmissions(page);
    await page.goto(fixtureRoute('date-fields'), { waitUntil: 'load' });
  });

  test('posts the dates chosen from the calendar', async ({ page }) => {
    await page.getByRole('button', { name: 'Open When calendar' }).click();
    await page.locator('[id$="-day-2026-06-15"]').click();
    await page.locator('#filled').getByRole('button', { name: 'Open date range calendar' }).click();
    await page.locator('[id$="-day-2026-06-16"]').click();
    await page.locator('[id$="-day-2026-06-18"]').click();
    expect(await submit(page, 'filled')).toEqual([
      ['when', '2026-06-15'],
      ['trip.start', '2026-06-16'],
      ['trip.end', '2026-06-18'],
    ]);
  });

  test('posts the range a preset chose', async ({ page }) => {
    await page.getByRole('button', { name: 'July' }).click();
    expect(await submit(page, 'filled')).toEqual([
      ['when', '2026-06-10'],
      ['trip.start', '2026-07-01'],
      ['trip.end', '2026-07-31'],
    ]);
  });

  test('posts the clamped range after an out-of-order entry', async ({ page }) => {
    await page.locator('#trip-start').fill('2026-06-20');
    await page.locator('#trip-start').press('Tab');
    await expect(page.locator('#trip-start')).toHaveValue('2026-06-12');
    expect(await submit(page, 'filled')).toEqual([
      ['when', '2026-06-10'],
      ['trip.start', '2026-06-12'],
      ['trip.end', '2026-06-12'],
    ]);
  });

  test('a reset button empties the text along with the value', async ({ page }) => {
    await page.locator('#when').fill('2026-06-20');
    await page.getByRole('button', { name: 'Reset' }).click();
    for (const id of ['when', 'trip-start', 'trip-end']) {
      await expect(page.locator(`#${id}`)).toHaveValue('');
    }
    // The value emptied too: the range calendar draws no range.
    await page.locator('#filled').getByRole('button', { name: 'Open date range calendar' }).click();
    await expect(page.locator('.cinder-calendar__day[data-range-start]')).toHaveCount(0);
    await page.keyboard.press('Escape');
    expect(await submit(page, 'filled')).toEqual([
      ['when', ''],
      ['trip.start', ''],
      ['trip.end', ''],
    ]);
  });
});
