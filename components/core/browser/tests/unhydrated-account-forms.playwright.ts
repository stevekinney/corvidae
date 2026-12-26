/// <reference lib="dom" />
/**
 * COR-3536: the forms of SignInForm, PasskeyList and SessionList post natively. Each request is
 * intercepted and read back.
 *
 * "Unhydrated" is the server HTML with its scripts removed (`scripts/server-rendered-page.ts`),
 * checked with JavaScript off. The mounted block covers what only script can do.
 */

import { FIXTURE_ORIGIN } from '@lostgradient/testing/browser/fixture-port';
import { fixtureRoute } from '@lostgradient/testing/playwright/overlay-fixture';
import { expect, test, type Locator, type Page } from '@playwright/test';
import {
  openServerRenderedPage,
  renderServerPage,
  type ServerRenderedPage,
} from '../../../examples/browser/fixture-support/scripts/server-rendered-page.ts';

const SOURCE = new URL('../fixtures/account-forms.svelte', import.meta.url).pathname;
const PATH = '/server-rendered/account';

let rendered: ServerRenderedPage;

test.beforeAll(async () => {
  rendered = await renderServerPage(SOURCE);
});

/** Presses `control` and returns what the browser asked for: its method, path and entries. */
async function sent(page: Page, control: Locator, path: string) {
  const url = new URL(`${PATH}/${path}`, FIXTURE_ORIGIN);
  await page.route(
    (requested) => requested.pathname === url.pathname,
    (route) => route.fulfill({ status: 200, contentType: 'text/html', body: '<p>received</p>' }),
  );
  const [request] = await Promise.all([
    page.waitForRequest((candidate) => new URL(candidate.url()).pathname === url.pathname),
    control.click(),
  ]);
  const entries =
    request.method() === 'POST'
      ? new URLSearchParams(request.postData() ?? '')
      : new URL(request.url()).searchParams;
  return { method: request.method(), entries: [...entries] };
}

const box = async (control: Locator) => (await control.boundingBox())!;
const right = async (control: Locator) => {
  const { x, width } = await box(control);
  return x + width;
};

/** The two icon controls a row ends with: a passkey's remove and a session's end. */
const rowControls = (page: Page) => [
  page.getByTestId('passkeys').locator('summary').first(),
  page.getByTestId('sessions').getByRole('button', { name: 'End session on Safari on iPhone' }),
];

const RETURN_TO = ['returnTo', '/dashboard'];
const PURPOSE = ['purpose', 'sign-in'];
const EMAIL = ['email', 'ada@example.com'];

test.describe('unhydrated, with JavaScript off', () => {
  test.use({ javaScriptEnabled: false });

  test.beforeEach(async ({ page }) => {
    await openServerRenderedPage(page, rendered, { path: PATH });
  });

  test('the passkey button is disabled and the other methods are there (AC7)', async ({ page }) => {
    const form = page.getByTestId('start');
    await expect(form.getByRole('button', { name: 'Sign in with a passkey' })).toBeDisabled();
    await expect(form.getByRole('textbox', { name: /Email address/ })).toBeVisible();
    await expect(form.getByRole('link', { name: 'Continue with GitHub' })).toBeVisible();
    await expect(form.getByText('Use a recovery code')).toBeVisible();
  });

  test('the email form posts the address (AC6)', async ({ page }) => {
    const form = page.getByTestId('start');
    await form.getByRole('textbox', { name: /Email address/ }).fill('ada@example.com');
    const button = form.getByRole('button', { name: 'Email me a code' });
    expect(await sent(page, button, 'email')).toEqual({
      method: 'POST',
      entries: [PURPOSE, RETURN_TO, EMAIL],
    });
  });

  test('a service link is followed with returnTo (AC6)', async ({ page }) => {
    const link = page.getByTestId('start').getByRole('link', { name: 'Continue with GitHub' });
    expect(await sent(page, link, 'sign-in/github')).toEqual({
      method: 'GET',
      entries: [RETURN_TO],
    });
  });

  test('the recovery code form posts the code (AC6)', async ({ page }) => {
    const form = page.getByTestId('start');
    await form.getByText('Use a recovery code').click();
    await form.getByRole('textbox', { name: /Recovery code/ }).fill('abcd-efgh');
    const button = form.getByRole('button', { name: 'Use recovery code' });
    expect(await sent(page, button, 'recovery')).toEqual({
      method: 'POST',
      entries: [RETURN_TO, ['code', 'abcd-efgh']],
    });
  });

  test('the code form posts the code (AC6, AC9)', async ({ page }) => {
    const form = page.getByTestId('code');
    await form.getByRole('textbox', { name: /Code/ }).fill('12345678');
    const button = form.getByRole('button', { name: 'Verify code' });
    expect(await sent(page, button, 'email/verify')).toEqual({
      method: 'POST',
      entries: [PURPOSE, RETURN_TO, EMAIL, ['code', '12345678']],
    });
  });

  for (const [name, path] of [
    ['Send a new code', 'email'],
    ['Use a different address', 'email/restart'],
  ] as const) {
    test(`${name} posts with the code field empty (AC9)`, async ({ page }) => {
      const button = page.getByTestId('code').getByRole('button', { name });
      expect(await sent(page, button, path)).toEqual({
        method: 'POST',
        entries: [PURPOSE, RETURN_TO, EMAIL],
      });
    });
  }

  test('a passkey is removed from a confirmation in the page (AC11)', async ({ page }) => {
    const list = page.getByTestId('passkeys');
    await expect(list.locator('details[open]')).toHaveCount(0);
    const control = list.locator('summary').first();
    await expect(control).toHaveAccessibleName('Remove passkey Work laptop');
    await control.click();
    const confirmation = list.locator('details[open]');
    await expect(confirmation).toHaveCount(1);
    await expect(control).toHaveAccessibleName('Close the removal confirmation for Work laptop');
    await expect(confirmation.getByText('Remove this passkey?')).toBeVisible();
    const red = confirmation.getByRole('button', { name: 'Remove passkey', exact: true });
    expect(await right(red)).toBeCloseTo(await right(confirmation), 0);
    await expect(confirmation.getByRole('listitem')).toHaveText([
      'Security key',
      'ada@example.com',
    ]);
    const button = confirmation.getByRole('button', { name: 'Remove passkey', exact: true });
    expect(await sent(page, button, 'passkeys/remove')).toEqual({
      method: 'POST',
      entries: [['id', 'laptop'], RETURN_TO],
    });
  });

  test('the only way in cannot be removed, and the page says why (AC11)', async ({ page }) => {
    const list = page.getByTestId('only-passkey');
    await expect(list.getByRole('button', { name: 'Remove passkey Only laptop' })).toBeDisabled();
    await expect(list.getByText(/only way to sign in/)).toBeVisible();
    await expect(list.locator('details, form')).toHaveCount(0);
  });

  test('one session and all the others can be ended', async ({ page }) => {
    const list = page.getByTestId('sessions');
    const one = list.getByRole('button', { name: 'End session on Safari on iPhone' });
    expect(await sent(page, one, 'sessions/end')).toEqual({
      method: 'POST',
      entries: [['id', 'phone'], RETURN_TO],
    });
    await openServerRenderedPage(page, rendered, { path: PATH });
    const others = list.getByRole('button', { name: 'End all other sessions' });
    expect(await sent(page, others, 'sessions/end')).toEqual({
      method: 'POST',
      entries: [['scope', 'others'], RETURN_TO],
    });
  });
});

test.describe('layout of the server HTML', () => {
  test.use({ javaScriptEnabled: false, viewport: { width: 1280, height: 900 } });

  test.beforeEach(async ({ page }) => {
    await openServerRenderedPage(page, rendered, { path: PATH });
  });

  test('both row controls are drawn at one size', async ({ page }) => {
    const [remove, end] = await Promise.all(rowControls(page).map(box));
    expect([remove!.width, remove!.height]).toEqual([end!.width, end!.height]);
  });

  test('the code cells end on the same edge as the buttons', async ({ page }) => {
    const form = page.getByTestId('code');
    const cells = form.locator('[data-cinder-pin-segment]').last();
    const button = form.getByRole('button', { name: 'Verify code' });
    expect(await right(cells)).toBeCloseTo(await right(button), 0);
  });

  for (const [testId, row] of [
    ['passkeys', '.cinder-passkey-list__row'],
    ['sessions', '.cinder-session-list__row'],
  ] as const) {
    test(`a hairline stands between ${testId}, not after the last`, async ({ page }) => {
      const drawn = await page
        .getByTestId(testId)
        .locator(row)
        .evaluateAll((rows) =>
          rows.map((element) => getComputedStyle(element, '::after').borderBottomStyle === 'solid'),
        );
      expect(drawn).toEqual([true, false]);
    });
  }

  // Loaded at this width, not resized to it: with JavaScript off, Firefox never finishes the
  // animation `resizeAndSettle` waits on.
  test.describe('at a phone width', () => {
    test.use({ viewport: { width: 320, height: 900 } });

    test('the add button does not span a phone', async ({ page }) => {
      const list = page.getByTestId('passkeys');
      const add = list.getByRole('button', { name: 'Add a passkey' });
      const [added, listed] = await Promise.all([box(add), box(list)]);
      expect(added.width).toBeLessThan(listed.width);
      expect(await right(add)).toBeCloseTo(await right(list), 0);
    });
  });
});

test.describe('under a coarse pointer', () => {
  test.use({
    javaScriptEnabled: false,
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
  });

  test('both row controls take a touch across 44 pixels', async ({ page }) => {
    await openServerRenderedPage(page, rendered, { path: PATH });
    for (const control of rowControls(page)) {
      const hit = await control.evaluate((element) => {
        // Centred, since a point outside the viewport hits nothing.
        element.scrollIntoView({ block: 'center' });
        const { x, y, width, height } = element.getBoundingClientRect();
        // Just inside the edges of a 44 pixel square on the control's centre.
        return [-21.5, 21.5].flatMap((across) =>
          [-21.5, 21.5].map((down) =>
            element.contains(
              document.elementFromPoint(x + width / 2 + across, y + height / 2 + down),
            ),
          ),
        );
      });
      expect(hit).toEqual([true, true, true, true]);
    }
  });
});

test.describe('mounted', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto(fixtureRoute('account-forms'), { waitUntil: 'load' });
  });

  test('the passkey button works, and was asked once on arrival (AC7, AC8)', async ({ page }) => {
    const form = page.getByTestId('start');
    const button = form.getByRole('button', { name: 'Sign in with a passkey' });
    await expect(button).toBeEnabled();
    await button.click();
    await expect(form.getByTestId('asked')).toHaveText('autofill button');
  });

  test('focus moves to the code field with the code step (AC14)', async ({ page }) => {
    const form = page.getByTestId('moving');
    await form.getByRole('button', { name: 'Send the code' }).click();
    await expect(form.locator('input[name="code"]')).toBeFocused();
  });
});
