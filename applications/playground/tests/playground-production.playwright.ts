/**
 * Browser cases of the static production gate. `scripts/check-static-playground.ts` writes the
 * shard's case list and serves `build/`; every HTTP-level property was already checked before this
 * file runs, so it covers only what needs a browser: the documentation, a positively mounted Playground,
 * console and page errors, failed same-origin requests, axe, and overflow at 390px.
 *
 * Timeouts are Playwright's defaults and the configuration sets zero retries.
 */
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { AxeBuilder } from '@axe-core/playwright';
import { test as base, expect, type Page, type Request } from '@playwright/test';

import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import {
  IN_PLACE_NAVIGATION_CASE_ID,
  type StaticCase,
} from '../scripts/static-playground-cases.ts';
import { readEnvironmentConfiguration } from '../src/environment-configuration.ts';
import { COMPOUND_COMPONENT_PARENTS } from '../src/shell-app/compound-families.generated.ts';
import { THEME_BUILDER_PATH } from '../src/theme-builder-page.ts';
import {
  type FailedRequest,
  isMediaCancellation,
  unresolvedRequestFailures,
} from './static-playground-browser-diagnostics.ts';

const environment = readEnvironmentConfiguration();
const casesPath = environment.playgroundStaticCases;
if (casesPath === undefined) throw new Error('PLAYGROUND_STATIC_CASES is required');
const cases = JSON.parse(readFileSync(casesPath, 'utf8')) as StaticCase[];
const screenshotDirectory = environment.playgroundStaticScreenshots;

const AXE_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'];

/**
 * Every case records what the browser reported, and a failing case leaves a screenshot in the
 * gate's output directory. Both reach `report.json` through `tests/static-playground-reporter.ts`.
 */
const test = base.extend<{ diagnostics: string[]; checkRequests: () => Promise<void> }>({
  checkRequests: async ({ page, baseURL, diagnostics }, use) => {
    const failures: FailedRequest[] = [];
    let checked = false;
    const origin = new URL(baseURL ?? 'http://127.0.0.1').origin;
    const browser = page.context().browser()?.browserType().name() ?? '';
    page.on('requestfailed', (request) => {
      const failure = {
        url: request.url(),
        resourceType: request.resourceType(),
        error: request.failure()?.errorText ?? '',
      };
      if (new URL(failure.url).origin !== origin) return;
      if (isMediaCancellation(failure, browser)) failures.push(failure);
      else diagnostics.push(`requestfailed: ${failure.url} ${failure.error}`);
    });
    await use(async () => {
      const media = await page.locator('audio, video').evaluateAll((elements) =>
        elements.map((element) => {
          const mediaElement = element as HTMLMediaElement;
          return {
            currentSrc: mediaElement.currentSrc,
            readyState: mediaElement.readyState,
            hasError: mediaElement.error !== null,
          };
        }),
      );
      diagnostics.push(...unresolvedRequestFailures(failures, media, origin, browser));
      checked = true;
    });
    if (!checked) diagnostics.push(...unresolvedRequestFailures(failures, [], origin, browser));
  },
  diagnostics: [
    async ({ page, baseURL }, use, testInfo) => {
      const origin = new URL(baseURL ?? 'http://127.0.0.1').origin;
      const diagnostics: string[] = [];
      const pending = new Set<Request>();
      page.on('request', (request) => pending.add(request));
      page.on('requestfinished', (request) => pending.delete(request));
      page.on('requestfailed', (request) => pending.delete(request));
      page.on('pageerror', (error) => diagnostics.push(`pageerror: ${error.message}`));
      page.on('console', (message) => {
        if (message.type() === 'error' || message.type() === 'warning') {
          diagnostics.push(`console ${message.type()}: ${message.text()}`);
        }
      });
      page.on('response', (response) => {
        if (new URL(response.url()).origin !== origin || response.status() < 400) return;
        diagnostics.push(`response ${response.status()}: ${response.url()}`);
      });
      await use(diagnostics);
      if (testInfo.status !== testInfo.expectedStatus) {
        for (const request of pending) {
          const url = new URL(request.url());
          if (url.origin === origin)
            diagnostics.push(`pending ${request.resourceType()}: ${url.pathname}`);
        }
      }
      await testInfo.attach('browser-diagnostics', {
        body: JSON.stringify(diagnostics),
        contentType: 'application/json',
      });
      if (testInfo.status === testInfo.expectedStatus || screenshotDirectory === undefined) return;
      mkdirSync(screenshotDirectory, { recursive: true });
      const path = join(
        screenshotDirectory,
        `${testInfo.title.replace(/[^A-Za-z0-9]+/g, '-')}.png`,
      );
      await page.screenshot({ path }).then(
        () => testInfo.attach('failure-screenshot-path', { body: path, contentType: 'text/plain' }),
        () => undefined,
      );
    },
    { auto: true },
  ],
});

async function expectAccessible(page: Page, label: string): Promise<void> {
  const { violations } = await new AxeBuilder({ page }).withTags(AXE_TAGS).analyze();
  expect(
    violations.map((violation) => `${violation.id}: ${violation.nodes.length} nodes`),
    `${label} axe violations`,
  ).toEqual([]);
}

async function expectNoHorizontalOverflow(page: Page, testCase: StaticCase): Promise<void> {
  if (testCase.width !== 390) return;
  const scrollWidth = await page.evaluate(() => document.documentElement.scrollWidth);
  expect(scrollWidth, `${testCase.id} document width`).toBeLessThanOrEqual(testCase.width);
}

/** A Playground passes only on a positive mounted signal, never on an empty frame. */
async function expectMountedPlayground(page: Page, route: string): Promise<void> {
  const panel = page.locator('.dx-playground');
  const name = route.split('/').at(-1) ?? '';
  const parent = COMPOUND_COMPONENT_PARENTS[name];
  const ready = panel.locator('.dx-stage__canvas > .example-preview[data-example-preview-ready]');
  const composed = panel.locator('[data-stage-composed]');
  // Wait for a settled stage before choosing which one to check, so the choice never reads a
  // frame the page is about to replace.
  await expect(ready.first().or(composed), `${route} settled stage`).toBeAttached();
  if (parent === undefined || (await composed.count()) === 0) {
    await expect(ready.first(), `${route} mounted preview`).toBeAttached();
  } else {
    await expect(composed.locator(`a[href="/page/${parent}"]`)).toBeVisible();
  }
  await expect(panel.getByText(/failed to render/)).toHaveCount(0);
}

for (const testCase of cases.filter((candidate) => candidate.view !== 'navigation')) {
  test(testCase.id, async ({ page, diagnostics, checkRequests }) => {
    await resizeAndSettle(page, { width: testCase.width, height: testCase.height });
    const response = await page.goto(testCase.route, { waitUntil: 'load' });
    expect(response?.status(), `${testCase.route} status`).toBe(200);
    await expect(page.locator('h1')).toHaveCount(1);

    if (testCase.view === 'component') {
      await expect(page.locator('[data-component-page][data-page-hydrated]')).toBeAttached();
      await expect(page.locator('.dx-layout')).toBeVisible();
      await expectMountedPlayground(page, testCase.route);
      // A mounted example can still be loading its editor. Wait for every composer before
      // running the accessibility scan and inspecting the page's final diagnostics.
      await expect(page.locator('.chat-input-editor:not([data-ready])')).toHaveCount(0);
    } else if (testCase.route === THEME_BUILDER_PATH) {
      // The builder evaluates the draft in a worker. Its frame can still be rendering examples
      // when requests stop, and unrelated requests can keep going after the preview is ready.
      await page.getByTestId('draft-ready').waitFor({ state: 'attached' });
      await page.locator('[data-testid="preview-pane"][data-preview-applied="true"]').waitFor();
      const frame = page.frameLocator('[data-testid="theme-preview-frame"]');
      const preview = frame.locator(
        '#theme-preview-root[aria-busy="false"] [data-testid="everything"]',
      );
      await preview.waitFor({ state: 'attached' });
      await expect(preview.locator('[data-example]').first()).toBeVisible();
      await expect(preview.locator('.example__problem')).toHaveCount(0);
    } else {
      // The landing documentation hydrates in place, just like a component page.
      await expect(page.locator('[data-page-hydrated]')).toBeAttached();
    }

    await expectNoHorizontalOverflow(page, testCase);
    await expectAccessible(page, testCase.id);
    await checkRequests();
    expect(diagnostics, `${testCase.id} browser diagnostics`).toEqual([]);
  });
}

// Registered only in the shard whose case list holds it, under the case's own id.
const inPlaceNavigationCase = cases.find(
  (candidate) => candidate.id === IN_PLACE_NAVIGATION_CASE_ID,
);
if (inPlaceNavigationCase !== undefined) {
  test(inPlaceNavigationCase.id, async ({ page, diagnostics, checkRequests }) => {
    await page.goto('/page/button', { waitUntil: 'load' });
    await expect(page.locator('[data-component-page][data-page-hydrated]')).toBeAttached();
    await page.evaluate(() => {
      (window as unknown as Record<string, unknown>)['__productionNavigationMarker'] = 'alive';
    });

    await page.locator('nav.dx-nav a[href="/page/chat"]').click();

    await expect(page).toHaveURL(/\/page\/chat$/);
    await expect(page.locator('#app h1').first()).toHaveText('Chat');
    await expect(page.locator('[data-component-page][data-page-hydrated]')).toBeAttached();
    // A fallback to a full load would have discarded the window and its marker.
    expect(
      await page.evaluate(
        () => (window as unknown as Record<string, unknown>)['__productionNavigationMarker'],
      ),
    ).toBe('alive');
    await checkRequests();
    expect(diagnostics, 'browser diagnostics').toEqual([]);
  });
}
