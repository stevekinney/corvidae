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
  [...entries].sort(([left], [right]) => left.localeCompare(right));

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

/** Changes every editable field with the keyboard. */
async function editByKeyboard(page: Page): Promise<void> {
  await page.locator('#quantity').fill('12');
  await page.locator('#starts').fill('17:45');
  const startsControls = page.locator('.cinder-time-field__controls', {
    has: page.locator('#starts'),
  });
  // A closed select steps with the arrows on the Linux runners this suite runs on.
  await startsControls.locator('select').press('ArrowDown');
  await page.getByRole('textbox', { name: 'Accent' }).fill('#00ff00');
  await page.getByRole('slider', { name: 'Volume' }).press('ArrowRight');
  await page.getByRole('slider', { name: /Price.*minimum/ }).press('ArrowRight');
  await page.locator('input[type="radio"][name="score"]:checked').press('ArrowRight');
  await page.locator('input[type="radio"][name="half"]:checked').press('ArrowRight');
  await page.getByRole('switch', { name: 'Alerts' }).press('Space');
  await page.locator('#timeout').fill('2');
  await page.locator('#timeout-unit').press('ArrowUp');
}

const expectedAfterEditing = (): [string, string][] =>
  byName([
    ...UNEDITED.map(([name, value]): [string, string] => [name, EDITED[name] ?? value]),
    ['alerts', 'yes'],
  ]);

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

    test('a locked switch cannot be changed', async ({ page }) => {
      await expect(page.getByRole('switch', { name: 'Locked' })).toBeDisabled();
      await expect(page.locator('#opens')).toHaveAttribute('readonly', '');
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

  test('a read-only switch keeps focus and refuses a press', async ({ page }) => {
    const locked = page.getByRole('switch', { name: 'Locked' });
    await locked.press('Space');
    await expect(locked).toBeFocused();
    await expect(locked).toBeChecked();
  });
});
