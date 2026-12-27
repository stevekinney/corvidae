/// <reference lib="dom" />
/**
 * COR-3672: `SchemaForm` collects its answers with a script, so until that script has mounted the
 * form cannot be submitted, by a click or by Enter. The server HTML of
 * `server-rendered/schema-form-submit.svelte` is served with every script removed, and the hydrated
 * case adds the client build to that same document after a person has typed into it.
 */

import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';

import { buildBrowser } from '@lostgradient/testing';
import { FIXTURE_ORIGIN } from '@lostgradient/testing/browser/fixture-port';
import { expect, test, type Page } from '@playwright/test';
import {
  openServerRenderedPage,
  renderServerPage,
  type ServerRenderedPage,
} from '../../../examples/browser/fixture-support/scripts/server-rendered-page.ts';

const SOURCE = new URL('./server-rendered/schema-form-submit.svelte', import.meta.url).pathname;
const PATH = '/server-rendered/schema-form-submit';
const ACTION = new URL(`${PATH}/save`, FIXTURE_ORIGIN).href;

let rendered: ServerRenderedPage;

/** The client build of `hydrate-schema-form-submit.ts`: its script and the styles it brings. */
let clientOutputs: { path: string; type: string; body: Buffer }[] = [];

async function buildHydration() {
  const directory = await mkdtemp(join(tmpdir(), 'cinder-hydrate-schema-form-'));
  try {
    const entry = new URL('./server-rendered/hydrate-schema-form-submit.ts', import.meta.url)
      .pathname;
    const result = await buildBrowser({
      entrypoints: [entry],
      outdir: directory,
      development: true,
    });
    return await Promise.all(
      result.outputs.map(async (output) => ({
        path: output.path,
        type: output.type,
        body: Buffer.from(await output.arrayBuffer()),
      })),
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

test.beforeAll(async () => {
  rendered = await renderServerPage(SOURCE);
  clientOutputs = await buildHydration();
});

/** The bodies the browser has posted to the action so far. */
async function watchPosts(page: Page): Promise<string[]> {
  const posts: string[] = [];
  await page.route(ACTION, (route) => {
    posts.push(route.request().postData() ?? '');
    return route.fulfill({ status: 204 });
  });
  return posts;
}

/**
 * A request the page makes now is sent after any submit that came before it. It is an image and not
 * a `fetch`, whose promise never settles in Firefox with JavaScript off.
 */
async function afterPendingRequests(page: Page): Promise<void> {
  const sentinel = new URL(`${PATH}/sentinel.png`, FIXTURE_ORIGIN).href;
  await page.route(sentinel, (route) => route.fulfill({ status: 204 }));
  await Promise.all([
    page.waitForRequest(sentinel),
    page.evaluate((url) => {
      new Image().src = url;
    }, sentinel),
  ]);
}

const form = (page: Page, id: string) => page.locator(`form#${id}`);
const submitOf = (page: Page, id: string) => form(page, id).getByRole('button', { name: 'Submit' });

test.describe('before the script, JavaScript off', () => {
  test.use({ javaScriptEnabled: false });

  test('neither a click nor Enter in a field sends a request', async ({ page }) => {
    const posts = await watchPosts(page);
    await openServerRenderedPage(page, rendered, { path: PATH });
    await expect(submitOf(page, 'answers')).toBeDisabled();

    await submitOf(page, 'answers').click({ force: true });
    for (const selector of ['#answers-4_name', '#answers-5_seats', '#lone-4_note']) {
      await page.locator(selector).fill('3');
      await page.locator(selector).press('Enter');
    }

    await afterPendingRequests(page);
    expect(posts).toEqual([]);
  });
});

test('hydration releases Submit, moves nothing and sends what was typed first', async ({
  page,
}) => {
  const warnings: string[] = [];
  page.on('console', (message) => {
    if (['warning', 'error'].includes(message.type())) warnings.push(message.text());
  });
  const posts = await watchPosts(page);
  const styles: string[] = [];
  for (const output of clientOutputs) {
    await page.route(new URL(`/${basename(output.path)}`, FIXTURE_ORIGIN).href, (route) =>
      route.fulfill({ status: 200, contentType: output.type, body: output.body }),
    );
    if (output.path.endsWith('.css')) styles.push(`/${basename(output.path)}`);
  }
  await openServerRenderedPage(page, rendered, { path: PATH });
  for (const url of styles) await page.addStyleTag({ url });

  const name = page.locator('#answers-4_name');
  const seats = page.locator('#answers-5_seats');
  await name.fill('Ada');
  await seats.fill('3');
  await name.press('Enter');

  const boxes = () =>
    Promise.all(
      [name, seats, submitOf(page, 'answers'), form(page, 'lone')].map((locator) =>
        locator.boundingBox(),
      ),
    );
  const before = await boxes();

  await page.addScriptTag({ url: '/hydrate-schema-form-submit.js', type: 'module' });
  await expect(page.locator('body[data-hydrated]')).toBeVisible();

  await expect(submitOf(page, 'answers')).toBeEnabled();
  await expect(form(page, 'lone').locator('button[type="submit"]')).toHaveCount(0);
  expect(await boxes()).toEqual(before);
  await expect(name).toHaveValue('Ada');
  await expect(seats).toHaveValue('3');
  expect(posts).toEqual([]);

  await submitOf(page, 'answers').click();
  await expect.poll(() => posts.length).toBe(1);
  expect(JSON.parse(new URLSearchParams(posts[0]).get('payload') ?? 'null')).toEqual({
    name: 'Ada',
    seats: 3,
  });
  expect(warnings.filter((warning) => /hydrat/i.test(warning))).toEqual([]);
});
