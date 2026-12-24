/// <reference lib="dom" />
/**
 * COR-3462: the forms NewsletterSignup and GroupedList draw themselves submit natively. Each is
 * posted to an intercepted route and the submitted values are read back.
 *
 * "Unhydrated" is the server HTML with its scripts removed (`scripts/server-rendered-page.ts`),
 * checked with JavaScript both off and on. The last block submits the same component mounted.
 */

import { FIXTURE_ORIGIN } from '@lostgradient/testing/browser/fixture-port';
import { fixtureRoute } from '@lostgradient/testing/playwright/overlay-fixture';
import { expect, test, type Locator, type Page } from '@playwright/test';
import {
  openServerRenderedPage,
  renderServerPage,
  type ServerRenderedPage,
} from '../../../examples/browser/fixture-support/scripts/server-rendered-page.ts';

const SOURCE = new URL('../fixtures/own-forms.svelte', import.meta.url).pathname;
const PATH = '/server-rendered/own-forms';

const CASES = [
  {
    name: 'NewsletterSignup',
    form: '.cinder-newsletter-signup__form',
    field: 'input[type="email"]',
    button: 'Subscribe',
    action: `${PATH}/subscribe`,
    typed: 'ada@example.com',
    values: [
      ['tag', 'blog'],
      ['email_address', 'ada@example.com'],
    ],
  },
  {
    name: 'the GroupedList add row',
    form: '.cinder-grouped-list__add-form',
    field: '.cinder-grouped-list__add-input',
    button: 'Add',
    action: `${PATH}/tasks`,
    typed: 'Buy milk',
    values: [
      ['list', 'errands'],
      ['task', 'Buy milk'],
    ],
  },
] as const;

let rendered: ServerRenderedPage;

test.beforeAll(async () => {
  rendered = await renderServerPage(SOURCE);
});

/** Types into the form, presses its button and returns the request the browser sent to `action`. */
async function submit(page: Page, subject: (typeof CASES)[number]): Promise<void> {
  const url = new URL(subject.action, FIXTURE_ORIGIN).href;
  await page.route(url, (route) =>
    route.fulfill({ status: 200, contentType: 'text/html', body: '<p>received</p>' }),
  );
  const form: Locator = page.locator(subject.form);
  // Checked first, so a form that cannot post natively fails here rather than on a timeout below.
  await expect(form).toHaveAttribute('action', subject.action);
  await expect(form).toHaveAttribute('method', 'post');
  await expect(form.locator(subject.field)).toHaveAttribute('required', '');
  const button = form.getByRole('button', { name: subject.button });
  await expect(button).toBeVisible();

  await form.locator(subject.field).fill(subject.typed);
  const [request] = await Promise.all([page.waitForRequest(url), button.click()]);

  expect(request.method()).toBe('POST');
  expect([...new URLSearchParams(request.postData() ?? '')]).toEqual(subject.values);
  // The route matches the whole URL, so no field value reached the address.
  await expect(page).toHaveURL(url);
}

for (const javaScriptEnabled of [false, true]) {
  test.describe(`unhydrated, with JavaScript ${javaScriptEnabled ? 'on' : 'off'}`, () => {
    test.use({ javaScriptEnabled });

    for (const subject of CASES) {
      test(`${subject.name} posts to its action`, async ({ page }) => {
        await openServerRenderedPage(page, rendered, { path: PATH });
        await submit(page, subject);
      });
    }
  });
}

test.describe('hydrated, with no callback', () => {
  for (const subject of CASES) {
    test(`${subject.name} still posts to its action`, async ({ page }) => {
      await page.goto(fixtureRoute('own-forms'), { waitUntil: 'load' });
      await submit(page, subject);
    });
  }
});
