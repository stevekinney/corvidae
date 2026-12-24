/// <reference lib="dom" />
/**
 * COR-3459: seven simple fields submit what the person entered without script. Each is changed by
 * keyboard, the form is posted to an intercepted route and the submitted values are read back.
 *
 * "Unhydrated" is the server HTML with its scripts removed (`scripts/server-rendered-page.ts`),
 * checked with JavaScript both off and on. The last block submits the same component mounted.
 */

import { FIXTURE_ORIGIN } from '@lostgradient/testing/browser/fixture-port';
import { fixtureRoute } from '@lostgradient/testing/playwright/overlay-fixture';
import { expect, test, type Page } from '@playwright/test';
import {
  openServerRenderedPage,
  renderServerPage,
  type ServerRenderedPage,
} from '../../../examples/browser/fixture-support/scripts/server-rendered-page.ts';

const SOURCE = new URL('../fixtures/simple-fields.svelte', import.meta.url).pathname;
const PATH = '/server-rendered/simple-fields';
const ACTION = new URL(`${PATH}/save`, FIXTURE_ORIGIN).href;

/** What the untouched form posts: disabled and unrated fields send nothing. */
const UNEDITED: [string, string][] = [
  ['quantity', '3'],
  ['total', '1234.5'],
  ['starts', '09:30'],
  ['starts-timezone', 'UTC'],
  ['opens', '08:00'],
  ['opens-timezone', 'UTC'],
  ['accent', '#ff0000'],
  ['volume', '30'],
  ['price.min', '20'],
  ['price.max', '80'],
  ['score', '3'],
  ['half', '1.5'],
  ['shown', '4'],
  ['locked', 'yes'],
  ['waiting', 'yes'],
  ['timeout', '1'],
  ['timeout.unit', 'min'],
];

const EDITED: Record<string, string> = {
  quantity: '12',
  starts: '17:45',
  'starts-timezone': 'Europe/Paris',
  accent: '#00ff00',
  volume: '31',
  'price.min': '21',
  score: '4',
  half: '2',
  timeout: '2',
  'timeout.unit': 's',
};

const byName = (entries: [string, string][]): [string, string][] =>
  entries.toSorted(([left], [right]) => left.localeCompare(right));

let rendered: ServerRenderedPage;

test.beforeAll(async () => {
  rendered = await renderServerPage(SOURCE);
});

/** Presses Save by keyboard and returns the entries the browser posted. */
async function submit(page: Page): Promise<[string, string][]> {
  await page.route(ACTION, (route) =>
    route.fulfill({ status: 200, contentType: 'text/html', body: '<p>received</p>' }),
  );
  const [request] = await Promise.all([
    page.waitForRequest(ACTION),
    page.getByRole('button', { name: 'Save' }).press('Enter'),
  ]);
  return byName([...new URLSearchParams(request.postData() ?? '')]);
}

/** The time zone select beside a TimeField's input. */
const zoneOf = (page: Page, id: string) =>
  page.locator('.cinder-time-field__controls', { has: page.locator(`#${id}`) }).locator('select');

/** Changes every editable field with the keyboard. */
async function editByKeyboard(page: Page): Promise<void> {
  await page.locator('#quantity').fill('12');
  await page.locator('#starts').fill('17:45');
  // A closed select steps with the arrows on the Linux runners this suite runs on.
  await zoneOf(page, 'starts').press('ArrowDown');
  await page.getByRole('textbox', { name: 'Accent' }).fill('#00ff00');
  await page.getByRole('slider', { name: 'Volume' }).press('ArrowRight');
  await page.getByRole('slider', { name: /Price.*minimum/ }).press('ArrowRight');
  await page.locator('input[type="radio"][name="score"]:checked').press('ArrowRight');
  await page.locator('input[type="radio"][name="half"]:checked').press('ArrowRight');
  await page.getByRole('switch', { name: 'Alerts' }).press('Space');
  // The unit first: once mounted, a new unit keeps the duration and rewrites the number.
  await page.locator('#timeout-unit').press('ArrowUp');
  await page.locator('#timeout').fill('2');
}

const expectedAfterEditing = (): [string, string][] =>
  byName([
    ...UNEDITED.map(([name, value]): [string, string] => [name, EDITED[name] ?? value]),
    ['alerts', 'yes'],
  ]);

/** How much of each star of a rating is painted, from none to all of it. */
const starsOf = (page: Page, name: string): Promise<number[]> =>
  page
    .getByRole('radiogroup', { name, exact: true })
    .locator('.cinder-rating__star')
    .evaluateAll((stars) =>
      stars.map((star) => {
        const painted = star.firstElementChild!.getBoundingClientRect().width;
        return Math.round((painted / star.getBoundingClientRect().width) * 100) / 100;
      }),
    );

const sliderOf = (page: Page, thumb: string | RegExp) =>
  page.locator('.cinder-slider', { has: page.getByRole('slider', { name: thumb }) });

for (const javaScriptEnabled of [false, true]) {
  test.describe(`unhydrated, with JavaScript ${javaScriptEnabled ? 'on' : 'off'}`, () => {
    test.use({ javaScriptEnabled });

    test.beforeEach(async ({ page }) => {
      await openServerRenderedPage(page, rendered, { path: PATH });
    });

    test('an unedited form posts each field once', async ({ page }) => {
      expect(await submit(page)).toEqual(byName(UNEDITED));
    });

    test('a value changed by keyboard is what posts', async ({ page }) => {
      await editByKeyboard(page);
      expect(await submit(page)).toEqual(expectedAfterEditing());
    });

    test('the stars drawn are the stars picked', async ({ page }) => {
      expect(await starsOf(page, 'Score')).toEqual([1, 1, 1, 0, 0]);
      expect(await starsOf(page, 'Half score')).toEqual([1, 0.5, 0, 0, 0]);
      expect(await starsOf(page, 'Unrated')).toEqual([0, 0, 0, 0, 0]);
      expect(await starsOf(page, 'Closed')).toEqual([1, 1, 0, 0, 0]);

      const score = page.locator('input[type="radio"][name="score"]:checked');
      await score.press('ArrowLeft');
      await score.press('ArrowLeft');
      await page.locator('input[type="radio"][name="half"]:checked').press('ArrowRight');
      await page.locator('input[type="radio"][name="half"]:checked').press('ArrowRight');
      await page.locator('input[type="radio"][name="half"]:checked').press('ArrowRight');
      await page.getByRole('radiogroup', { name: 'Unrated' }).getByRole('radio').last().check();

      expect(await starsOf(page, 'Score')).toEqual([1, 0, 0, 0, 0]);
      expect(await starsOf(page, 'Half score')).toEqual([1, 1, 1, 0, 0]);
      expect(await starsOf(page, 'Unrated')).toEqual([1, 1, 1, 1, 1]);
    });

    test('a half star picked right to left fills from the right, in forced colors too', async ({
      page,
    }) => {
      await page.emulateMedia({ forcedColors: 'active' });
      await page.locator('html').evaluate((element) => element.setAttribute('dir', 'rtl'));
      await page.getByRole('radio', { name: '3.5 stars of 5' }).check();

      expect(await starsOf(page, 'Half score')).toEqual([1, 1, 1, 0.5, 0]);
      const halfFilled = page
        .getByRole('radiogroup', { name: 'Half score' })
        .locator('.cinder-rating__star')
        .nth(3);
      const star = (await halfFilled.boundingBox())!;
      const fill = (await halfFilled.locator('.cinder-rating__star-fill').boundingBox())!;
      expect(fill.x + fill.width).toBeCloseTo(star.x + star.width, 0);
    });

    test('a slider draws no fill or number that script would have to keep true', async ({
      page,
    }) => {
      await page.getByRole('slider', { name: 'Volume' }).press('End');
      await page.getByRole('slider', { name: /Price.*minimum/ }).press('ArrowRight');

      for (const slider of [sliderOf(page, 'Volume'), sliderOf(page, /Price.*minimum/)]) {
        // Without script nothing redraws them. A page still waiting for its script keeps them.
        for (const drawn of ['.cinder-slider__range', '.cinder-slider__value']) {
          await expect(slider.locator(drawn)).toBeVisible({ visible: javaScriptEnabled });
        }
        await expect(slider.locator('.cinder-slider__track')).toBeVisible();
      }
      // A disabled slider cannot move, so what it was served with stays true.
      await expect(sliderOf(page, 'Muted').locator('.cinder-slider__value')).toBeVisible();
      await expect(sliderOf(page, 'Muted').locator('.cinder-slider__range')).toBeVisible();
    });

    test('a locked switch and a read-only time zone cannot be changed', async ({ page }) => {
      await expect(page.getByRole('switch', { name: 'Locked' })).toBeDisabled();
      await expect(page.getByRole('switch', { name: 'Waiting' })).toBeDisabled();
      await expect(page.locator('#opens')).toHaveAttribute('readonly', '');
      await expect(zoneOf(page, 'opens')).toBeDisabled();
    });

    test('a half-step rating offers every half value', async ({ page }) => {
      await expect(page.locator('input[type="radio"][name="half"]')).toHaveCount(10);
    });
  });
}

test.describe('hydrated', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto(fixtureRoute('simple-fields'), { waitUntil: 'load' });
  });

  test('an unedited form posts each field once', async ({ page }) => {
    await expect(page.locator('#total')).toHaveValue('1,234.5');
    expect(await submit(page)).toEqual(byName(UNEDITED));
  });

  test('a value changed by keyboard is what posts', async ({ page }) => {
    await editByKeyboard(page);
    expect(await submit(page)).toEqual(expectedAfterEditing());
  });

  test('draws the stars and the sliders the server HTML drew', async ({ page }) => {
    expect(await starsOf(page, 'Score')).toEqual([1, 1, 1, 0, 0]);
    expect(await starsOf(page, 'Half score')).toEqual([1, 0.5, 0, 0, 0]);
    await expect(sliderOf(page, 'Volume').locator('.cinder-slider__value')).toHaveText('30');
    await expect(sliderOf(page, 'Volume').locator('.cinder-slider__range')).toBeVisible();
  });

  test('read-only and pending switches keep focus and refuse a press', async ({ page }) => {
    for (const name of ['Locked', 'Waiting']) {
      const locked = page.getByRole('switch', { name });
      await locked.press('Space');
      await expect(locked).toBeFocused();
      await expect(locked).toBeChecked();
    }
    await expect(zoneOf(page, 'opens')).toBeDisabled();
  });
});
