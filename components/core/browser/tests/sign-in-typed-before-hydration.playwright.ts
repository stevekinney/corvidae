/// <reference lib="dom" />
/**
 * COR-3536: what a person types into SignInForm's server HTML is still there, and is what the form
 * sends, once its client bundle has hydrated it. A form served at its code step or with an error
 * takes focus as it hydrates when nothing else has it, and one the page adds always takes it
 * (COR-3696).
 */

import { FIXTURE_ORIGIN } from '@lostgradient/testing/browser/fixture-port';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { buildHydrationScript } from '../../../examples/browser/fixture-support/scripts/hydrate-script.ts';
import {
  openServerRenderedPage,
  renderServerPage,
  type ServerRenderedPage,
} from '../../../examples/browser/fixture-support/scripts/server-rendered-page.ts';

// The server render compiles Svelte for development unless NODE_ENV says otherwise, and server
// HTML and a client bundle from different modes cannot hydrate.
process.env['NODE_ENV'] ??= 'test';

const SOURCE = new URL('../fixtures/account-forms.svelte', import.meta.url).pathname;
const PATH = '/server-rendered/account';
const SCRIPT = '/server-rendered/account-hydrate.js';

let rendered: ServerRenderedPage;
let directory: string;

test.beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'cinder-sign-in-'));
  await buildHydrationScript(directory, SOURCE);
  rendered = await renderServerPage(SOURCE);
});

test.afterAll(async () => {
  await rm(directory, { recursive: true, force: true });
});

test.beforeEach(async ({ page }) => {
  await openServerRenderedPage(page, rendered, { path: PATH });
});

/** Hydrates the served page, and proves the server's own `field` is the one now live. */
async function hydrateAround(page: Page, field: Locator): Promise<void> {
  await page.route(new URL(SCRIPT, FIXTURE_ORIGIN).href, async (route) =>
    route.fulfill({
      contentType: 'text/javascript',
      body: await Bun.file(join(directory, 'scripts/hydrate.js')).text(),
    }),
  );
  const served = await field.elementHandle();
  const passkeyButton = page
    .getByTestId('start')
    .getByRole('button', { name: 'Sign in with a passkey' });
  await expect(passkeyButton).toBeDisabled();
  await page.addScriptTag({ url: SCRIPT, type: 'module' });
  await page.evaluate(() => {
    (window as unknown as { hydrateFixture: (props: unknown) => void }).hydrateFixture({});
  });
  // Only a mounted form enables this, so hydration that did nothing fails here.
  await expect(passkeyButton).toBeEnabled();
  // A mismatch makes Svelte throw the server's nodes away and mount new ones.
  expect(await served?.evaluate((element) => element.isConnected)).toBe(true);
}

/** Presses `control` and returns what the browser posted under `name`. */
async function posted(page: Page, control: Locator, path: string, name: string) {
  const url = new URL(`${PATH}/${path}`, FIXTURE_ORIGIN).href;
  await page.route(url, (route) =>
    route.fulfill({ status: 200, contentType: 'text/html', body: '<p>received</p>' }),
  );
  const [request] = await Promise.all([page.waitForRequest(url), control.click()]);
  return new URLSearchParams(request.postData() ?? '').get(name);
}

for (const [testId, title] of [
  ['start', 'keeps an address typed before hydration'],
  ['supplied', 'keeps an address typed over the one the server supplied'],
] as const) {
  test(title, async ({ page }) => {
    const form = page.getByTestId(testId);
    const field = form.getByRole('textbox', { name: /Email address/ });
    await field.fill('grace@example.com');
    await hydrateAround(page, field);
    await expect(field).toHaveValue('grace@example.com');
    const button = form.getByRole('button', { name: 'Email me a code' });
    expect(await posted(page, button, 'email', 'email')).toBe('grace@example.com');
  });
}

test('keeps an address cleared before hydration', async ({ page }) => {
  const field = page.getByTestId('supplied').getByRole('textbox', { name: /Email address/ });
  await field.fill('');
  await hydrateAround(page, field);
  await expect(field).toHaveValue('');
});

test('keeps the address the server supplied when nobody types', async ({ page }) => {
  const field = page.getByTestId('supplied').getByRole('textbox', { name: /Email address/ });
  await hydrateAround(page, field);
  await expect(field).toHaveValue('ada@example.com');
});

test('keeps a recovery code typed before hydration', async ({ page }) => {
  const form = page.getByTestId('start');
  await form.getByText('Use a recovery code').click();
  const field = form.getByRole('textbox', { name: /Recovery code/ });
  await field.fill('abcd-efgh');
  await hydrateAround(page, field);
  await expect(field).toHaveValue('abcd-efgh');
  const button = form.getByRole('button', { name: 'Use recovery code' });
  expect(await posted(page, button, 'recovery', 'code')).toBe('abcd-efgh');
});

/** The component by itself, so no other form on the page takes focus. */
test.describe('a form that arrives alone', () => {
  const COMPONENT = new URL(
    '../../../sign-in-form/src/components/sign-in-form/sign-in-form.svelte',
    import.meta.url,
  ).pathname;
  const methods = [
    { kind: 'email', startAction: '#start', verifyAction: '#verify', restartAction: '#restart' },
    { kind: 'recovery', action: '#recovery' },
  ];
  const start = { purpose: 'sign-in', step: 'start' };
  let alone: string;

  test.beforeAll(async () => {
    alone = await mkdtemp(join(tmpdir(), 'cinder-sign-in-alone-'));
    await buildHydrationScript(alone, COMPONENT);
  });

  test.afterAll(async () => {
    await rm(alone, { recursive: true, force: true });
  });

  /** Serves the form with `attempt` beside a search field of the page's own, with no script yet. */
  async function serve(page: Page, attempt: object): Promise<void> {
    await openServerRenderedPage(page, await renderServerPage(COMPONENT, { methods, attempt }), {
      path: `${PATH}/alone`,
    });
    await page.evaluate(() => {
      const search = document.createElement('input');
      search.type = 'search';
      search.setAttribute('aria-label', 'Search');
      document.body.prepend(search);
    });
  }

  /** Runs the served page's script: hydrates its form, or adds one as a running page does. */
  async function run(
    page: Page,
    how: 'hydrateFixture' | 'mountFixture',
    attempt: object,
  ): Promise<void> {
    await page.addScriptTag({ path: join(alone, 'scripts/hydrate.js'), type: 'module' });
    await page.evaluate(
      ({ name, props }) => {
        (window as unknown as Record<string, (props: unknown) => void>)[name]!(props);
      },
      { name: how, props: { methods, attempt } },
    );
    // Everything in a form drops this once it has mounted. Focus moves in the same task.
    await expect(page.locator('[data-cinder-unhydrated]')).toHaveCount(0);
  }

  /** Serves the form with `attempt`, lets `before` act on it, then hydrates it. */
  async function arrive(page: Page, attempt: object, before?: () => Promise<void>): Promise<void> {
    await serve(page, attempt);
    await before?.();
    await run(page, 'hydrateFixture', attempt);
  }

  const search = (page: Page) => page.getByRole('searchbox', { name: 'Search' });

  test('puts focus on the alert, with no ring and no tab stop', async ({ page }) => {
    await arrive(page, { ...start, error: 'refused' });
    const alert = page.getByRole('alert');
    await expect(alert).toBeFocused();
    await expect(alert).toHaveCSS('outline-style', 'none');
    await expect(alert).toHaveAttribute('tabindex', '-1');
  });

  test('puts focus on the recovery field a wrong code belongs to', async ({ page }) => {
    await arrive(page, { ...start, error: 'invalid-code' });
    const field = page.getByRole('textbox', { name: /Recovery code/ });
    await expect(field).toBeFocused();
    await expect(field).toBeInViewport();
  });

  test('leaves focus with a person who is already typing', async ({ page }) => {
    const field = page.getByRole('textbox', { name: /Email address/ });
    await arrive(page, { ...start, error: 'refused' }, () => field.pressSequentially('gra'));
    await expect(field).toBeFocused();
    await page.keyboard.type('ce');
    await expect(field).toHaveValue('grace');
  });

  const code = { purpose: 'sign-in', step: 'email-code', email: 'ada@example.com' };
  for (const [name, attempt] of [
    ['a wrong recovery code', { ...start, error: 'invalid-code' }],
    ['an error no field takes', { ...start, error: 'refused' }],
    ['a wrong emailed code', { ...code, error: 'invalid-code' }],
  ] as const) {
    test(`leaves focus with a person typing elsewhere on the page: ${name}`, async ({ page }) => {
      await arrive(page, attempt, () => search(page).pressSequentially('invo'));
      await expect(search(page)).toBeFocused();
      await page.keyboard.type('ices');
      await expect(search(page)).toHaveValue('invoices');
      await expect(page.locator('input[name="code"]')).toHaveValue('');
    });
  }

  test('a plain code step leaves focus with a person typing elsewhere on the page', async ({
    page,
  }) => {
    await arrive(page, code, () => search(page).pressSequentially('invoices fr'));
    await expect(search(page)).toBeFocused();
    await page.keyboard.type('om 2026');
    await expect(search(page)).toHaveValue('invoices from 2026');
    await expect(page.locator('input[name="code"]')).toHaveValue('');
  });

  test('a plain code step puts focus on its code field when nothing else has it', async ({
    page,
  }) => {
    await arrive(page, code);
    await expect(page.locator('input[name="code"]')).toBeFocused();
  });

  test('leaves focus on a button of the code step, with a wrong code', async ({ page }) => {
    const resend = page.getByRole('button', { name: 'Send a new code' });
    await arrive(page, { ...code, error: 'invalid-code' }, () => resend.focus());
    await expect(resend).toBeFocused();
  });

  test('a form the page adds takes focus for its recovery field, in an open section', async ({
    page,
  }) => {
    await serve(page, start);
    await page.locator('#app').evaluate((element) => element.remove());
    await search(page).focus();
    await run(page, 'mountFixture', { ...start, error: 'invalid-code' });
    const field = page.getByRole('textbox', { name: /Recovery code/ });
    await expect(field).toBeFocused();
    await expect(field).toBeVisible();
  });

  test('a form the page adds takes focus for its alert', async ({ page }) => {
    await serve(page, start);
    await page.locator('#app').evaluate((element) => element.remove());
    await search(page).focus();
    await run(page, 'mountFixture', { ...start, error: 'refused' });
    await expect(page.getByRole('alert')).toBeFocused();
  });

  test.describe('in Denver', () => {
    test.use({ timezoneId: 'America/Denver' });

    test('the alert says the local time before it takes focus', async ({ page }) => {
      const attempt = { ...start, error: 'wait', retryAt: '2027-03-03T15:40:00.000Z' };
      await serve(page, attempt);
      const alert = page.getByRole('alert');
      await expect(alert).toContainText('3:40 PM UTC');
      await alert.evaluate((element) => {
        element.addEventListener('focus', () => {
          element.setAttribute('data-said-on-focus', element.textContent?.trim() ?? '');
        });
      });
      await run(page, 'hydrateFixture', attempt);
      await expect(alert).toBeFocused();
      await expect(alert).toHaveAttribute('data-said-on-focus', /8:40\sAM MST/u);
      await expect(alert).toContainText(/8:40\sAM MST/u);
    });
  });

  test('takes focus nowhere at the start step without an error', async ({ page }) => {
    await arrive(page, start);
    expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true);
  });
});

test('keeps a one-time code typed before hydration', async ({ page }) => {
  const form = page.getByTestId('code');
  const field = form.locator('input[name="code"]');
  await field.fill('12345678');
  await hydrateAround(page, field);
  await expect(field).toHaveValue('12345678');
  const button = form.getByRole('button', { name: 'Verify code' });
  expect(await posted(page, button, 'email/verify', 'code')).toBe('12345678');
});
