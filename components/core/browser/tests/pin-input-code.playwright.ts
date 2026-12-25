/// <reference lib="dom" />
/**
 * COR-3536: PinInput sends what a person typed or pasted, with the same value from server HTML
 * with JavaScript off and from that HTML once its client bundle has hydrated it.
 */

import { FIXTURE_ORIGIN } from '@lostgradient/testing/browser/fixture-port';
import { expect, test, type Page } from '@playwright/test';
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

const SOURCE = new URL('../fixtures/composite-fields.svelte', import.meta.url).pathname;
const PATH = '/server-rendered/pin-input-code';
const SCRIPT = '/server-rendered/pin-input-code-hydrate.js';

let rendered: ServerRenderedPage;
let directory: string;

test.beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'cinder-pin-input-'));
  await buildHydrationScript(directory, SOURCE);
  rendered = await renderServerPage(SOURCE);
});

test.afterAll(async () => {
  await rm(directory, { recursive: true, force: true });
});

/** Hydrates the served page, and proves the server's own field is the one now live. */
async function hydrateServedPage(page: Page): Promise<void> {
  await page.route(new URL(SCRIPT, FIXTURE_ORIGIN).href, async (route) =>
    route.fulfill({
      contentType: 'text/javascript',
      body: await Bun.file(join(directory, 'scripts/hydrate.js')).text(),
    }),
  );
  const served = await input(page).elementHandle();
  await expect(input(page)).toHaveAttribute('data-cinder-unhydrated', '');
  await page.addScriptTag({ url: SCRIPT, type: 'module' });
  await page.evaluate(() => {
    (window as unknown as { hydrateFixture: (props: unknown) => void }).hydrateFixture({});
  });
  // The field drops this once it has mounted, so hydration that did nothing fails here.
  await expect(input(page)).not.toHaveAttribute('data-cinder-unhydrated');
  // A mismatch makes Svelte throw the server's nodes away and mount new ones.
  expect(await served.evaluate((element) => element.isConnected)).toBe(true);
}

const input = (page: Page) => page.locator('#empty-code');

/** Submits the form holding the empty code field and returns the code the browser posted. */
async function submittedCode(page: Page): Promise<string | null> {
  const url = new URL('/server-rendered/composite-fields/empty', FIXTURE_ORIGIN).href;
  await page.route(url, (route) =>
    route.fulfill({ status: 200, contentType: 'text/html', body: '<p>received</p>' }),
  );
  const [request] = await Promise.all([
    page.waitForRequest(url),
    page.getByRole('button', { name: 'Send empty' }).click(),
  ]);
  return new URLSearchParams(request.postData() ?? '').get('code');
}

/** Pastes `text` into the code field from the clipboard with the keyboard. */
async function paste(page: Page, text: string): Promise<void> {
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.evaluate((value) => navigator.clipboard.writeText(value), text);
  await input(page).focus();
  await page.keyboard.press('ControlOrMeta+V');
}

const HOSTS = [
  { host: 'with JavaScript off', javaScriptEnabled: false },
  { host: 'after hydration', javaScriptEnabled: true },
];

for (const { host, javaScriptEnabled } of HOSTS) {
  test.describe(host, () => {
    test.use({ javaScriptEnabled });

    test.beforeEach(async ({ page }) => {
      await openServerRenderedPage(page, rendered, { path: PATH });
      if (javaScriptEnabled) await hydrateServedPage(page);
    });

    test('sends a typed code', async ({ page }) => {
      await input(page).pressSequentially('042917');
      expect(await submittedCode(page)).toBe('042917');
    });

    test('sends a whole pasted code', async ({ page }) => {
      await paste(page, '042917');
      await expect(input(page)).toHaveValue('042917');
      expect(await submittedCode(page)).toBe('042917');
    });

    test('offers a one-time code', async ({ page }) => {
      await expect(input(page)).toHaveAttribute('autocomplete', 'one-time-code');
    });
  });
}
