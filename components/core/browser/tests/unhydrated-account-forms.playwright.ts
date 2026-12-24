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
    const remaining = list.getByRole('listitem').filter({ hasText: /^ada@example\.com$/ });
    await expect(remaining.first()).toBeHidden();
    await list.locator('summary[aria-label="Remove passkey Work laptop"]').click();
    const confirmation = list.locator('details[open]');
    await expect(confirmation).toHaveCount(1);
    await expect(confirmation.getByRole('listitem')).toHaveText([
      'Security key',
      'ada@example.com',
    ]);
    const button = confirmation.getByRole('button', { name: 'Remove passkey' });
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
