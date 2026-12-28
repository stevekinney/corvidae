/// <reference lib="dom" />
/**
 * COR-3672: `SchemaForm` collects its answers with a script, so until that script has mounted the
 * form cannot be submitted, by a click or by Enter. The server HTML of
 * `server-rendered/schema-form-submit.svelte` is served with every script removed, and the hydrated
 * cases add the client build to that same document after a person has used it.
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
const ENTRY = '/hydrate-schema-form-submit.js';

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

function payloadOf(body: string | undefined): unknown {
  return JSON.parse(new URLSearchParams(body).get('payload') ?? 'null');
}

/** Serves the client build, and answers with the addresses of its stylesheets. */
async function serveClient(page: Page): Promise<string[]> {
  const styles: string[] = [];
  for (const output of clientOutputs) {
    await page.route(new URL(`/${basename(output.path)}`, FIXTURE_ORIGIN).href, (route) =>
      route.fulfill({ status: 200, contentType: output.type, body: output.body }),
    );
    if (output.path.endsWith('.css')) styles.push(`/${basename(output.path)}`);
  }
  return styles;
}

/** The server page with no script yet, and the step that adds the script and waits for it. */
async function openHydratable(page: Page): Promise<() => Promise<void>> {
  const styles = await serveClient(page);
  await openServerRenderedPage(page, rendered, { path: PATH });
  for (const url of styles) await page.addStyleTag({ url });
  return async () => {
    await page.addScriptTag({ url: ENTRY, type: 'module' });
    await expect(page.locator('body[data-hydrated]')).toBeVisible();
  };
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
  const hydrate = await openHydratable(page);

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

  await hydrate();

  await expect(submitOf(page, 'answers')).toBeEnabled();
  await expect(form(page, 'lone').locator('button[type="submit"]')).toHaveCount(0);
  expect(await boxes()).toEqual(before);
  await expect(name).toHaveValue('Ada');
  await expect(seats).toHaveValue('3');
  expect(posts).toEqual([]);

  await submitOf(page, 'answers').click();
  await expect.poll(() => posts.length).toBe(1);
  expect(payloadOf(posts[0])).toEqual({ name: 'Ada', seats: 3 });
  expect(warnings.filter((warning) => /hydrat/i.test(warning))).toEqual([]);
});

test('every answer given before the script is shown, kept and sent', async ({
  page,
  browserName,
}) => {
  const posts = await watchPosts(page);
  const hydrate = await openHydratable(page);

  const title = page.locator('#kinds-5_title');
  const token = page.locator('#kinds-5_token');
  const due = page.locator('#kinds-3_due');
  const extra = page.locator('#kinds-5_extra');
  const count = page.locator('#kinds-5_count');
  const amount = page.locator('#kinds-9_timeoutMs');
  const unit = page.locator('#kinds-9_timeoutMs-unit');
  const size = page.locator('#kinds-4_size');
  const agree = page.locator('#kinds-5_agree');
  const notify = page.locator('#switches-6_notify');

  await token.fill('pass');
  await due.fill('2026-03-04');
  await extra.fill('{"a": 1}');
  await count.fill('3');
  await amount.fill('5');
  await unit.selectOption('s');
  await size.selectOption({ label: 'medium' });
  await agree.check();
  await notify.uncheck();
  // Last, so it holds the cursor, two characters from the end.
  await title.fill('Adaline');
  await title.press('ArrowLeft');
  await title.press('ArrowLeft');

  await hydrate();

  await expect(submitOf(page, 'kinds')).toBeEnabled();
  await expect(title).toBeFocused();
  expect(
    await title.evaluate((input: HTMLInputElement) => [input.selectionStart, input.selectionEnd]),
    `${browserName} keeps the cursor`,
  ).toEqual([5, 5]);
  await expect(title).toHaveValue('Adaline');
  await expect(token).toHaveValue('pass');
  await expect(due).toHaveValue('2026-03-04');
  // The editor replaces the served textarea once its own script arrives.
  await expect(extra).toContainText('{"a": 1}');
  await expect(count).toHaveValue('3');
  await expect(amount).toHaveValue('5');
  await expect(unit).toHaveValue('s');
  await expect(size).toHaveValue('"medium"');
  await expect(agree).toBeChecked();
  await expect(notify).not.toBeChecked();

  await submitOf(page, 'kinds').click();
  await expect.poll(() => posts.length).toBe(1);
  expect(payloadOf(posts[0])).toEqual({
    title: 'Adaline',
    token: 'pass',
    due: '2026-03-04',
    extra: { a: 1 },
    count: 3,
    timeoutMs: 5000,
    size: 'medium',
    agree: true,
  });
  await submitOf(page, 'switches').click();
  await expect.poll(() => posts.length).toBe(2);
  expect(payloadOf(posts[1])).toEqual({ notify: false });
});

test('a reload serves Submit disabled, whatever it was before', async ({ page }) => {
  const posts = await watchPosts(page);
  const hydrate = await openHydratable(page);
  await hydrate();
  await expect(submitOf(page, 'answers')).toBeEnabled();

  await page.reload();

  await expect(submitOf(page, 'answers')).toBeDisabled();
  await page.locator('#answers-4_name').press('Enter');
  // The form with no button of its own holds its Enter with a hidden one.
  await page.locator('#lone-4_note').press('Enter');
  await afterPendingRequests(page);
  expect(posts).toEqual([]);
});

test('after Back, what the form shows is what it sends', async ({ page }) => {
  const posts = await watchPosts(page);
  const styles = await serveClient(page);
  const url = new URL(PATH, FIXTURE_ORIGIN).href;
  const links = styles.map((href) => `<link rel="stylesheet" href="${href}">`).join('');
  const document = rendered
    .document()
    .replace('</body>', () => `${links}<script type="module" src="${ENTRY}"></script></body>`);
  await page.route(url, (route) =>
    route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: document }),
  );
  const elsewhere = new URL(`${PATH}/elsewhere`, FIXTURE_ORIGIN).href;
  await page.route(elsewhere, (route) =>
    route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>Elsewhere</title>' }),
  );
  const name = page.locator('#answers-4_name');

  await page.goto(url);
  await expect(submitOf(page, 'answers')).toBeEnabled();
  await name.fill('Ada');
  await page.goto(elsewhere);
  await page.goBack({ waitUntil: 'load' });
  await expect(submitOf(page, 'answers')).toBeEnabled();

  const shown = await name.inputValue();
  await submitOf(page, 'answers').click();
  await expect.poll(() => posts.length).toBe(1);
  // A browser may restore what was typed or serve the form afresh, and sends what it shows.
  expect(payloadOf(posts[0])).toEqual(shown === '' ? {} : { name: shown });
});

test('a validator that cannot load says so', async ({ page }) => {
  const posts = await watchPosts(page);
  const hydrate = await openHydratable(page);
  await hydrate();
  // Everything the page needs at rest is loaded; the validator is fetched at the first submit.
  await page.route(/\.js$/u, (route) => route.abort());

  await page.locator('#answers-4_name').fill('Ada');
  await submitOf(page, 'answers').click();

  await expect(form(page, 'answers')).toContainText('could not load. Reload the page');
  await expect(form(page, 'answers')).toContainText('will be lost');
  await expect(form(page, 'answers')).not.toContainText('Invalid JSON Schema');
  expect(posts).toEqual([]);
});
