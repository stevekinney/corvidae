/// <reference lib="dom" />
/**
 * COR-3536: what a person types into SignInForm's server HTML is still there, and is what the form
 * sends, once its client bundle has hydrated it.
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

test('keeps a one-time code typed before hydration', async ({ page }) => {
  const form = page.getByTestId('code');
  const field = form.locator('input[name="code"]');
  await field.fill('12345678');
  await hydrateAround(page, field);
  await expect(field).toHaveValue('12345678');
  const button = form.getByRole('button', { name: 'Verify code' });
  expect(await posted(page, button, 'email/verify', 'code')).toBe('12345678');
});
