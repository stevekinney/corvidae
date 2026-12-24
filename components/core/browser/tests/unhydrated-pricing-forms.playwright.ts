/// <reference lib="dom" />
/**
 * COR-3566: the form calls to action of the pricing components post natively. Each is posted to an
 * intercepted route and the submitted values are read back.
 *
 * "Unhydrated" is the server HTML with its scripts removed (`scripts/server-rendered-page.ts`),
 * checked with JavaScript off. The hydrated blocks cover a second press while the form is being
 * sent, and the page coming back.
 */

import { FIXTURE_ORIGIN } from '@lostgradient/testing/browser/fixture-port';
import { fixtureRoute } from '@lostgradient/testing/playwright/overlay-fixture';
import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import { expect, test, type Locator, type Page, type Request, type Route } from '@playwright/test';
import {
  openServerRenderedPage,
  renderServerPage,
  type ServerRenderedPage,
} from '../../../examples/browser/fixture-support/scripts/server-rendered-page.ts';

const SOURCE = new URL('../fixtures/pricing-forms.svelte', import.meta.url).pathname;
const PATH = '/server-rendered/pricing-forms';
const FIELDS = [
  ['plan', 'pro'],
  ['period', 'month'],
];

// The comparison chooses its table or its stacked block in CSS, so its stylesheet joins the served
// page, after the ones it is built from.
const STYLESHEETS = [
  '../../../button/src/components/button/button.css',
  '../../../pricing-comparison/src/components/pricing-comparison/pricing-comparison.css',
];

const SUBJECTS = [
  { name: 'PricingCard', route: 'card', scope: '[data-testid="card"]', button: 'Choose Pro' },
  {
    name: 'PricingComparison table',
    route: 'comparison',
    scope: '[data-testid="comparison"] thead',
    button: 'Start Pro',
    width: 1280,
  },
  {
    name: 'PricingComparison stacked',
    route: 'comparison',
    scope: '[data-testid="comparison"] .cinder-pricing-comparison__stacked',
    button: 'Start Pro',
    width: 320,
  },
  {
    name: 'PlanSummary',
    route: 'summary',
    scope: '[data-testid="summary"]',
    button: 'Manage plan',
  },
  { name: 'UpgradePrompt', route: 'prompt', scope: '[data-testid="prompt"]', button: 'Upgrade' },
] as const;

type Subject = (typeof SUBJECTS)[number];

let rendered: ServerRenderedPage;

test.beforeAll(async () => {
  const css = await Promise.all(
    STYLESHEETS.map((path) => Bun.file(new URL(path, import.meta.url)).text()),
  );
  const page = await renderServerPage(SOURCE);
  rendered = {
    ...page,
    document: (theme) =>
      page.document(theme).replace('</head>', () => `<style>${css.join('\n')}</style></head>`),
  };
});

const target = (subject: Subject): string =>
  new URL(`${PATH}/${subject.route}`, FIXTURE_ORIGIN).href;

async function prepare(page: Page, subject: Subject): Promise<Locator> {
  if ('width' in subject) await resizeAndSettle(page, { width: subject.width, height: 800 });
  const form = page.locator(`${subject.scope} form`);
  await expect(form).toHaveAttribute('action', `${PATH}/${subject.route}`);
  await expect(form).toHaveAttribute('method', 'post');
  return form;
}

function expectFields(request: Request): void {
  expect(request.method()).toBe('POST');
  expect([...new URLSearchParams(request.postData() ?? '')]).toEqual(FIELDS);
}

const received = { status: 200, contentType: 'text/html', body: '<p>received</p>' };

async function press(page: Page, subject: Subject): Promise<void> {
  const form = await prepare(page, subject);
  const url = target(subject);
  await page.route(url, (route) => route.fulfill(received));
  const [request] = await Promise.all([
    page.waitForRequest(url),
    form.getByRole('button', { name: subject.button }).click(),
  ]);
  expectFields(request);
  await expect(page).toHaveURL(url);
}

/*
 * A locator's `click()` and `press()` wait for a navigation they start to commit, so they never
 * return while its response is held. Raw mouse and keyboard input do not wait.
 */
async function clickWithoutWaiting(page: Page, button: Locator): Promise<void> {
  await button.scrollIntoViewIfNeeded();
  const box = await button.boundingBox();
  if (box === null) throw new Error('the button is not drawn');
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
}

async function pressEnterWithoutWaiting(page: Page, button: Locator): Promise<void> {
  await button.focus();
  await page.keyboard.press('Enter');
}

test.describe('unhydrated, with JavaScript off', () => {
  test.use({ javaScriptEnabled: false });

  for (const subject of SUBJECTS) {
    test(`${subject.name} posts its fields to its action`, async ({ page }) => {
      await openServerRenderedPage(page, rendered, { path: PATH });
      await press(page, subject);
    });
  }
});

test.describe('hydrated', () => {
  for (const subject of SUBJECTS) {
    test(`${subject.name} sends once however often it is pressed`, async ({ page }) => {
      await page.goto(fixtureRoute('pricing-forms'), { waitUntil: 'load' });
      const form = await prepare(page, subject);
      const url = target(subject);
      const held: Route[] = [];
      await page.route(url, (route) => {
        held.push(route);
      });
      const button = form.getByRole('button', { name: subject.button });

      await Promise.all([page.waitForRequest(url), clickWithoutWaiting(page, button)]);
      await expect(button).toHaveAttribute('aria-busy', 'true');
      await clickWithoutWaiting(page, button);
      await pressEnterWithoutWaiting(page, button);
      // A round trip to the page, after which a second request would have been reported.
      await expect(button).toHaveAttribute('aria-busy', 'true');

      expect(held).toHaveLength(1);
      expectFields(held[0]!.request());
      await held[0]!.fulfill(received);
      await expect(page).toHaveURL(url);
    });

    // Chromium under Playwright keeps no back/forward cache, so the way back loads the page anew.
    test(`${subject.name} loads usable again after the back button`, async ({ page }) => {
      const start = fixtureRoute('pricing-forms');
      await page.goto(start, { waitUntil: 'load' });
      await press(page, subject);

      await page.goBack({ waitUntil: 'load' });

      const button = page.locator(`${subject.scope} form button`);
      await expect(button).not.toHaveAttribute('aria-busy', 'true');
      await press(page, subject);
    });

    // The saved-page case: the restore is announced by hand on a page whose form is still being sent.
    test(`${subject.name} is usable when told a saved page was restored`, async ({ page }) => {
      await page.goto(fixtureRoute('pricing-forms'), { waitUntil: 'load' });
      const form = await prepare(page, subject);
      const url = target(subject);
      const held: Route[] = [];
      await page.route(url, (route) => {
        held.push(route);
      });
      const button = form.getByRole('button', { name: subject.button });
      await Promise.all([page.waitForRequest(url), clickWithoutWaiting(page, button)]);
      await expect(button).toHaveAttribute('aria-busy', 'true');

      await page.evaluate(() =>
        window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })),
      );

      await expect(button).not.toHaveAttribute('aria-busy', 'true');
      await Promise.all([page.waitForRequest(url), clickWithoutWaiting(page, button)]);
      await expect.poll(() => held.length).toBe(2);
    });
  }
});
