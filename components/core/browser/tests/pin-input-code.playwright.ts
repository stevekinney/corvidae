/// <reference lib="dom" />
/**
 * COR-3536: PinInput sends what a person typed or pasted, with the same value from server HTML
 * with JavaScript off and from the mounted component.
 */

import { FIXTURE_ORIGIN } from '@lostgradient/testing/browser/fixture-port';
import { fixtureRoute } from '@lostgradient/testing/playwright/overlay-fixture';
import { expect, test, type Page } from '@playwright/test';
import {
  openServerRenderedPage,
  renderServerPage,
  type ServerRenderedPage,
} from '../../../examples/browser/fixture-support/scripts/server-rendered-page.ts';

const SOURCE = new URL('../fixtures/composite-fields.svelte', import.meta.url).pathname;
const PATH = '/server-rendered/pin-input-code';

let rendered: ServerRenderedPage;

test.beforeAll(async () => {
  rendered = await renderServerPage(SOURCE);
});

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
  { host: 'with JavaScript off', javaScriptEnabled: false, mounted: false },
  { host: 'mounted', javaScriptEnabled: true, mounted: true },
];

for (const { host, javaScriptEnabled, mounted } of HOSTS) {
  test.describe(host, () => {
    test.use({ javaScriptEnabled });

    test.beforeEach(async ({ page }) => {
      if (mounted) await page.goto(fixtureRoute('composite-fields'), { waitUntil: 'load' });
      else await openServerRenderedPage(page, rendered, { path: PATH });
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
