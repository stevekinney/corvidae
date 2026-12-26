/**
 * Settings › Models (board SettingsShell, "Models, /settings/models", "Models, provider
 * connected" and "More states"). The sample world has no provider connected, so its page is the
 * empty one: three providers with Connect, an empty catalog and the Decisions waiting on TypeSafe.
 * The main host has Anthropic connected; its page is captured with the sample world's three Anthropic
 * models (the host's own list is longer), and with the list of models failing right after a connect.
 *
 * Each captioned state is captured for the design review (`design-review-capture.ts`) at the widths
 * Settings is drawn at.
 */
import type { Locator, Page } from '@playwright/test';

import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import { MODELS_COPY } from '~/src/application/copy/models.ts';
import { PLUGINS_COPY } from '~/src/application/copy/plugins.ts';
import { captureForDesignReview } from './design-review-capture.ts';
import { E2E_BASE_URL, E2E_SHOWCASE_URL } from './e2e-constants.ts';
import { expect, holdBureauFeed, loggedFailedResponse, test } from './fixtures.ts';
import { readBoxes } from './read-boxes.ts';
import { sampleCatalogModels, withSampleCatalog } from './sample-catalog.ts';

const SOURCE = 'settings-models.spec.ts';
const ROUTE = '/settings/models';

/** Captures the screen at the three widths Settings is drawn at: desktop, tablet and phone. */
async function captureAtEveryWidth(
  page: Page,
  state: string,
  ready?: (page: Page) => Promise<void>,
) {
  for (const width of [1280, 768, 375] as const) {
    await resizeAndSettle(page, { width, height: 900 });
    await ready?.(page);
    await captureForDesignReview(page, { route: ROUTE, state, source: SOURCE, ready });
  }
  await resizeAndSettle(page, { width: 1280, height: 900 });
}

async function open(page: Page, origin: string) {
  await resizeAndSettle(page, { width: 1280, height: 900 });
  await page.goto(`${origin}${ROUTE}`);
  await expect(page.locator('[data-view="settings"]')).toHaveAttribute('data-state', 'ready');
  await expect(page.getByRole('heading', { level: 1, name: 'Models' })).toBeVisible();
}

/**
 * Leaves a select's list open and on screen, whatever a resize or a scroll did to it. Each viewport
 * change (and the capture at 320 by 640) can leave the select below the fold, with its list clipped
 * or closed, so the select is scrolled into view first (the list hangs from it), then closed with
 * Escape, which a closed select ignores, and opened again, so the state does not depend on whether
 * the scroll or the resize closed it. It runs again before each screenshot, so it is idempotent.
 */
async function showListOpen(page: Page, select: Locator) {
  await select.scrollIntoViewIfNeeded();
  await select.press('Escape');
  await expect(select).toHaveAttribute('aria-expanded', 'false');
  await select.click();
  await expect(select).toHaveAttribute('aria-expanded', 'true');
  // The `listbox` element is an empty owner of the options, which are drawn beside it (`aria-owns`),
  // so it has no box and is never "visible": the select's own options are what is on screen. They
  // carry the select's id as their prefix (`<id>-option-<n>`), which keeps this off the page's
  // native options (the Settings tab select holds some).
  const selectId = await select.getAttribute('id');
  await expect(page.locator(`[id^="${selectId}-option-"]`).first()).toBeVisible();
}

const providerRow = (page: Page, name: string) => page.locator(`[data-provider="${name}"]`);

test.describe('Settings › Models, no provider connected', () => {
  test('is Providers, an empty Models and Decisions waiting on TypeSafe, under one heading', async ({
    page,
    checkA11y,
  }) => {
    await open(page, E2E_SHOWCASE_URL);
    await expect(page.getByText(MODELS_COPY.intro)).toBeVisible();
    // The empty Models section is one plain sentence, so it adds no heading.
    await expect(page.locator('main h2')).toHaveText(['Providers', 'Decisions']);
    await expect(page.getByRole('tab')).toHaveCount(0);

    // The shell: breadcrumb, Models active in the section navigation, a 170px column.
    const breadcrumb = page.getByRole('navigation', { name: 'Breadcrumb' });
    await expect(breadcrumb).toContainText('Settings');
    await expect(breadcrumb).toContainText('Models');
    const nav = page.getByRole('navigation', { name: 'Settings sections' });
    await expect(nav.getByRole('link', { name: 'Models', exact: true })).toHaveAttribute(
      'aria-current',
      'page',
    );

    // Providers: only providers with plugins, in order, each with Connect and nothing else.
    await expect(page.getByText(MODELS_COPY.providers.description)).toBeVisible();
    await expect(page.locator('[data-provider]')).toHaveCount(3);
    const names = ['Anthropic', 'OpenAI', 'Gemini'];
    const taglines = ['Claude models', 'GPT models', 'Gemini models'];
    for (const [index, key] of ['anthropic', 'openai', 'gemini'].entries()) {
      const row = providerRow(page, key);
      await expect(row).toContainText(names[index] ?? '');
      await expect(row).toContainText(taglines[index] ?? '');
      await expect(row.getByRole('button')).toHaveText(
        key === 'openai' ? ['Use an API key', 'Continue with ChatGPT'] : ['Connect'],
      );
      await expect(row).not.toContainText(/not connected|needs setup/i);
    }
    // No letter avatars, and no provider banner on the page.
    await expect(page.locator('[data-provider] .cinder-avatar')).toHaveCount(0);
    await expect(page.getByText(/no model provider connected/i)).toHaveCount(0);

    // The empty catalog: one plain sentence, under no heading and with no button back up to Providers.
    await expect(page.getByText(MODELS_COPY.models.emptyDescription)).toHaveCount(0);
    const empty = page.getByTestId('models-empty');
    await expect(empty).toHaveText(MODELS_COPY.models.empty.description);
    await expect(empty.getByRole('link')).toHaveCount(0);
    await expect(empty.getByRole('button')).toHaveCount(0);

    // Decisions: with no provider connected nothing can answer until TypeSafe is, yet every row stays editable.
    await expect(page.getByText(MODELS_COPY.decisions.description)).toBeVisible();
    const model = page.locator('[data-setting="decisions.model"]');
    await expect(model).toContainText('Decision model');
    // The chosen model is named with why it cannot answer yet.
    await expect(model).toContainText(
      MODELS_COPY.decisions.model.providerNotConnected('Jev', 'TypeSafe'),
    );
    await expect(model.getByRole('combobox')).toBeEnabled();
    await expect(model.getByRole('link', { name: 'Connect TypeSafe' })).toBeVisible();
    const fallback = page.locator('[data-setting="decisions.fallbackModel"]');
    await expect(fallback).toContainText('Fallback model');
    await expect(fallback.getByRole('combobox')).toBeEnabled();
    const limit = page.locator('[data-setting="decisions.maximumPerTask"]');
    await expect(limit).toContainText('Maximum per task');
    await expect(limit.getByRole('spinbutton')).toBeEnabled();
    await expect(limit.getByRole('spinbutton')).toHaveValue('10');

    await checkA11y('settings models, no provider, at 1280px');
    await captureAtEveryWidth(page, 'no-provider');
  });

  test('opens the plugin that holds TypeSafe’s key from Connect TypeSafe', async ({ page }) => {
    await open(page, E2E_SHOWCASE_URL);
    await page.getByRole('link', { name: 'Connect TypeSafe' }).click();
    await expect(page).toHaveURL(/\/settings\/plugins\?plugin=typesafe$/);
  });
});

test.describe('Settings › Models, provider connected', () => {
  test('lists the sample world’s three models with their abilities, context and what is allowed', async ({
    page,
    checkA11y,
  }) => {
    await withSampleCatalog(page);
    await withDecisionRows(page);
    await open(page, E2E_BASE_URL);
    await expect(page.getByText(MODELS_COPY.providers.connectedDescription)).toBeVisible();
    const anthropic = providerRow(page, 'anthropic');
    await expect(anthropic).toContainText('Connected');
    await expect(anthropic.getByRole('button')).toHaveText('Manage');

    await expect(page.getByText(MODELS_COPY.models.description)).toBeVisible();
    const table = page.getByRole('table', { name: MODELS_COPY.models.tableLabel });
    await expect(table.getByRole('columnheader')).toHaveText([
      'Model',
      'Abilities',
      'Context',
      'Allowed',
    ]);
    const rows = table.locator('tbody tr');
    await expect(rows).toHaveCount(3);
    const expected = [
      ['Claude Opus 5.5', 'claude-opus-5-5', 'Tools, images', '1M'],
      ['Claude Sonnet 5.5', 'claude-sonnet-5-5', 'Tools, images', '1M'],
      ['Claude Haiku 5.5', 'claude-haiku-5-5', 'Tools', '200K'],
    ] as const;
    for (const [index, [name, identifier, abilities, context]] of expected.entries()) {
      const row = rows.nth(index);
      // The name is the row's header cell (COR-2364), so the data cells start at abilities.
      await expect(row.locator('th')).toContainText(name);
      await expect(row.locator('code')).toHaveText(identifier);
      await expect(row.locator('td').nth(0)).toHaveText(abilities);
      await expect(row.locator('td').nth(1)).toHaveText(context);
      await expect(row.locator('td').nth(2)).toHaveText('Allowed');
    }
    await expect(page.getByRole('switch')).toHaveCount(0);

    // Decisions: a provider is connected, so something answers while TypeSafe, which has no key on
    // this host, waits. `withSampleCatalog` stubs only the host's providers route, never the
    // Bureau's own catalog, so the Bureau's list of the rows that can answer is stubbed too
    // (`withDecisionRows`): the page names the row the Bureau marks as answering.
    const model = page.locator('[data-setting="decisions.model"]');
    await expect(model).toContainText(
      MODELS_COPY.decisions.model.fallbackAnswers('Claude Haiku 5.5'),
    );
    await expect(model).not.toContainText(MODELS_COPY.decisions.model.nothingAnswers);

    await checkA11y('settings models, provider connected, at 1280px');
    await captureAtEveryWidth(page, 'provider-connected');
  });

  test('keeps the provider Connected and puts the error in the catalog when the list of models does not come back', async ({
    page,
    pageErrors,
    checkA11y,
  }) => {
    pageErrors.expect({
      pattern: loggedFailedResponse(503, /\/host\/providers/),
      reason:
        'the test answers the read of the host’s models with a 503, to see what the page shows',
    });
    await open(page, E2E_BASE_URL);
    await expect(page.locator('table')).toBeVisible();

    // The read that follows a connect fails; a focus read stands in for it here. A focus that lands
    // while the page's own read is still in flight joins that read and starts none, so focus again
    // until one has been refused.
    let refused = 0;
    await page.route('**/host/providers', async (route) => {
      if (route.request().method() !== 'GET') return route.continue();
      refused += 1;
      await route.fulfill({ status: 503, json: { error: 'failed', message: '' } });
    });
    await expect
      .poll(async () => {
        if (refused === 0) {
          await page.evaluate(() => window.dispatchEvent(new Event('visibilitychange')));
        }
        return refused;
      })
      .toBeGreaterThan(0);

    const failed = page.getByTestId('models-catalog-failed');
    await expect(failed).toContainText(MODELS_COPY.models.loadFailed.title);
    await expect(failed).toContainText(
      'Anthropic is connected, but its model list didn’t come back (503).',
    );
    await expect(failed.getByRole('button', { name: 'Try again' })).toBeVisible();
    // The error is in the catalog section, not in the provider row.
    const anthropic = providerRow(page, 'anthropic');
    await expect(anthropic).toContainText('Connected');
    await expect(anthropic.getByRole('button')).toHaveText('Manage');
    await expect(anthropic).not.toContainText('503');
    await expect(page.locator('table')).toHaveCount(0);
    await checkA11y('settings models, catalog failed, at 1280px');
    await captureAtEveryWidth(page, 'catalog-failed');

    await page.unroute('**/host/providers');
    await failed.getByRole('button', { name: 'Try again' }).click();
    await expect(page.locator('table')).toBeVisible();
    await expect(failed).toHaveCount(0);
  });

  test('Decisions, the decision model open: every row the Bureau lists by provider, a row that needs setup marked', async ({
    page,
    checkA11y,
  }) => {
    await withSampleCatalog(page);
    await withDecisionRows(page);
    await open(page, E2E_BASE_URL);
    const model = page.locator('[data-setting="decisions.model"]');
    await model.getByRole('combobox').click();
    // The listbox draws its options through `aria-owns`, so they are found from the page.
    await expect(page.getByRole('option', { name: /GPT 5/ })).toContainText(
      MODELS_COPY.decisions.needsSetup,
    );
    await expect(page.getByRole('option', { name: /Claude Haiku 5.5/ })).not.toContainText(
      MODELS_COPY.decisions.needsSetup,
    );
    await checkA11y('settings models, decision model open, at 1280px');
    await captureAtEveryWidth(page, 'decision-model-open', () =>
      showListOpen(page, model.getByRole('combobox')),
    );
  });

  test('Decisions, the fallback model open: only the rows the fallback can use, the decision-only row left out', async ({
    page,
  }) => {
    await withSampleCatalog(page);
    await withDecisionRows(page);
    await open(page, E2E_BASE_URL);
    await page.locator('[data-setting="decisions.fallbackModel"]').getByRole('combobox').click();
    await expect(page.getByRole('option', { name: /GPT 5/ })).toContainText(
      MODELS_COPY.decisions.needsSetup,
    );
    await expect(page.getByRole('option', { name: /Jev/ })).toHaveCount(0);
  });

  test('Decisions, a registered host and fallback name the decision types each answers', async ({
    page,
    checkA11y,
  }) => {
    await withSampleCatalog(page);
    await page.route('**/jsonrpc', async (route) => {
      const body = route.request().postDataJSON() as { id?: unknown; method?: string } | null;
      if (body?.method !== 'bureau.decisions.models') return route.fallback();
      return route.fulfill({
        json: {
          jsonrpc: '2.0',
          id: body.id ?? null,
          result: {
            hostModel: { name: 'local', kinds: ['boolean'] },
            rows: [
              {
                provider: 'anthropic',
                model: 'claude-haiku-5-5',
                availability: 'available',
                decisionOnly: false,
                answering: true,
                fallback: true,
                canBeFallback: true,
                configured: null,
                configuredFallback: null,
              },
            ],
          },
        },
      });
    });
    await page.route('**/jsonrpc', async (route) => {
      const body = route.request().postDataJSON() as { method?: string } | null;
      if (body?.method !== 'bureau.settings.get') return route.fallback();
      const response = await route.fetch();
      const answer = (await response.json()) as { result: { values: Record<string, unknown> } };
      answer.result.values['decisions.model'] = 'local';
      return route.fulfill({ response, json: answer });
    });
    await open(page, E2E_BASE_URL);
    const model = page.locator('[data-setting="decisions.model"]');
    await expect(model).toContainText(
      MODELS_COPY.decisions.model.hostAndFallback('Local', 'Claude Haiku 5.5'),
    );
    await checkA11y('settings models, host and fallback decision labels, at 1280px');
    await captureAtEveryWidth(page, 'decision-host-and-fallback');
  });

  test('Decisions, the rows that can answer did not load: the row warns with its own Try again, and both selects wait', async ({
    page,
    pageErrors,
    checkA11y,
  }) => {
    pageErrors.expect({
      pattern: loggedFailedResponse(503, /\/jsonrpc/),
      atMost: 2,
      reason:
        'the test answers the read of the rows that can answer decisions with a 503, to see what the row shows',
    });
    await withSampleCatalog(page);
    await withDecisionRows(page);
    await holdBureauFeed(page);
    let failing = true;
    await page.route('**/jsonrpc', async (route) => {
      const body = route.request().postDataJSON() as { id?: unknown; method?: string } | null;
      if (body?.method !== 'bureau.decisions.models' || !failing) return route.fallback();
      return route.fulfill({
        status: 503,
        json: { jsonrpc: '2.0', id: body.id ?? null, error: { code: -32000, message: 'Down' } },
      });
    });
    await open(page, E2E_BASE_URL);
    const model = page.locator('[data-setting="decisions.model"]');
    await expect(model).toContainText(MODELS_COPY.decisions.model.loadFailed);
    await expect(model.getByRole('combobox')).toBeDisabled();
    await expect(
      page.locator('[data-setting="decisions.fallbackModel"]').getByRole('combobox'),
    ).toBeDisabled();
    await checkA11y('settings models, decision rows failed, at 1280px');
    await captureAtEveryWidth(page, 'decision-rows-failed');

    failing = false;
    await model.getByRole('button', { name: MODELS_COPY.decisions.model.tryAgain }).click();
    await expect(model).not.toContainText(MODELS_COPY.decisions.model.loadFailed);
    await expect(model.getByRole('combobox')).toBeEnabled();
  });

  test('Decisions, the rows that can answer are still loading: each select is disabled and names what is saved', async ({
    page,
    checkA11y,
  }) => {
    await withSampleCatalog(page);
    await withDecisionRows(page);
    // A route added later answers first: it holds the read of the rows until the test lets it go.
    let release: (() => void) | undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route('**/jsonrpc', async (route) => {
      const body = route.request().postDataJSON() as { method?: string } | null;
      if (body?.method !== 'bureau.decisions.models') return route.fallback();
      await held;
      return route.fallback();
    });
    await page.route('**/jsonrpc', async (route) => {
      const body = route.request().postDataJSON() as { method?: string } | null;
      if (body?.method !== 'bureau.settings.get') return route.fallback();
      const response = await route.fetch();
      const answer = (await response.json()) as { result: { values: Record<string, unknown> } };
      answer.result.values['decisions.model'] = 'anthropic/claude-sonnet-5-5';
      answer.result.values['decisions.fallbackModel'] = 'anthropic/claude-haiku-5-5';
      return route.fulfill({ response, json: answer });
    });
    await open(page, E2E_BASE_URL);
    const model = page.locator('[data-setting="decisions.model"]');
    const fallback = page.locator('[data-setting="decisions.fallbackModel"]');
    // Each trigger says what is saved, not "(default)" or "Not set" and not a bare id.
    await expect(model.getByRole('combobox')).toBeDisabled();
    await expect(model.getByRole('combobox')).toContainText('Claude Sonnet 5.5');
    await expect(model.getByRole('combobox')).not.toContainText('(default)');
    await expect(fallback.getByRole('combobox')).toBeDisabled();
    await expect(fallback.getByRole('combobox')).toContainText('Claude Haiku 5.5');
    await expect(fallback.getByRole('combobox')).not.toContainText('Not set');
    await checkA11y('settings models, decision rows pending, at 1280px');
    await captureAtEveryWidth(page, 'decision-rows-pending');

    release?.();
    await expect(model.getByRole('combobox')).toBeEnabled();
  });

  test('Decisions, a stored fallback the Bureau’s fallback never uses: a warning on the fallback row', async ({
    page,
    checkA11y,
  }) => {
    await withSampleCatalog(page);
    await withDecisionRows(page);
    await page.route('**/jsonrpc', async (route) => {
      const body = route.request().postDataJSON() as { method?: string } | null;
      if (body?.method !== 'bureau.settings.get') return route.fallback();
      const response = await route.fetch();
      const answer = (await response.json()) as { result: { values: Record<string, unknown> } };
      answer.result.values['decisions.fallbackModel'] = 'typesafe/jev';
      return route.fulfill({ response, json: answer });
    });
    await open(page, E2E_BASE_URL);
    const fallback = page.locator('[data-setting="decisions.fallbackModel"]');
    await expect(fallback).toContainText(
      MODELS_COPY.decisions.fallbackModel.unusable('Jev, TypeSafe'),
    );
    await expect(fallback.getByRole('combobox')).toContainText('Jev, TypeSafe');
    await expect(fallback.locator('[aria-invalid="true"]')).toHaveCount(0);
    await checkA11y('settings models, fallback model unusable, at 1280px');
    await captureAtEveryWidth(page, 'fallback-unusable');
  });

  test('Decisions, a stored decision model the Bureau set aside: a warning on its row, not an error', async ({
    page,
    checkA11y,
  }) => {
    await withSampleCatalog(page);
    await withDecisionRows(page);
    await page.route('**/jsonrpc', async (route) => {
      const body = route.request().postDataJSON() as { method?: string } | null;
      if (body?.method !== 'bureau.settings.get') return route.fallback();
      const response = await route.fetch();
      const answer = (await response.json()) as {
        result: { keys: Record<string, Record<string, unknown>>; values: Record<string, unknown> };
      };
      // The Bureau set the stored value aside, so none is held and the row shows the default.
      delete answer.result.values['decisions.model'];
      answer.result.keys['decisions.model'] = {
        ...answer.result.keys['decisions.model'],
        problem: 'the stored value names the retired catalog row',
      };
      return route.fulfill({ response, json: answer });
    });
    await open(page, E2E_BASE_URL);
    const model = page.locator('[data-setting="decisions.model"]');
    // TypeSafe has no key on this host, so the warning may end with its Connect TypeSafe next step.
    await expect(model).toContainText(
      MODELS_COPY.decisions.model.dropped.replace(' Choose another.', ''),
    );
    await expect(model).not.toContainText('the stored value names the retired catalog row');
    await checkA11y('settings models, decision model dropped, at 1280px');
    await captureAtEveryWidth(page, 'decision-model-dropped');
  });

  test('Decisions, a stored decision model the Bureau does not list: a warning, with its own name still the option', async ({
    page,
    checkA11y,
  }) => {
    await withSampleCatalog(page);
    await withDecisionRows(page);
    await page.route('**/jsonrpc', async (route) => {
      const body = route.request().postDataJSON() as { method?: string } | null;
      if (body?.method !== 'bureau.settings.get') return route.fallback();
      const response = await route.fetch();
      const answer = (await response.json()) as {
        result: { values: Record<string, unknown> };
      };
      answer.result.values['decisions.model'] = 'acme/vanished';
      return route.fulfill({ response, json: answer });
    });
    await open(page, E2E_BASE_URL);
    const model = page.locator('[data-setting="decisions.model"]');
    // Another row answers while TypeSafe, which has no key on this host, waits: the warning ends
    // with both next steps, and the row has no separate Connect TypeSafe link.
    await expect(model).toContainText(MODELS_COPY.decisions.model.missingWaiting('acme/vanished'));
    await expect(model.getByRole('link', { name: 'Connect TypeSafe' })).toHaveCount(0);
    await expect(model.getByRole('combobox')).toContainText('acme/vanished');
    await checkA11y('settings models, decision model missing, at 1280px');
    await captureAtEveryWidth(page, 'decision-model-missing');

    // Opened, the stored name is still an option, unmarked, beside the rows the Bureau lists.
    await model.getByRole('combobox').click();
    await expect(page.getByRole('option', { name: 'acme/vanished' })).toBeVisible();
    await captureAtEveryWidth(page, 'decision-model-missing-open', () =>
      showListOpen(page, model.getByRole('combobox')),
    );
  });
});

/** A key shaped like Anthropic's, which only ever goes to a mocked route here. */
const PASTED_KEY = 'sk-ant-api03-0000000000000000';

/**
 * Answers the Bureau's list of the rows that can answer decisions (`bureau.decisions.models`) as
 * if Anthropic held a key: Haiku 5.5 is the row that answers, Sonnet 5.5 and Opus 5.5 are listed,
 * and OpenAI's row needs setup. Every other Bureau call goes on to the host.
 */
async function withDecisionRows(page: Page) {
  const row = (provider: string, model: string, extra: Record<string, unknown> = {}) => ({
    provider,
    model,
    availability: 'available',
    decisionOnly: false,
    answering: false,
    fallback: false,
    canBeFallback: true,
    ...extra,
  });
  await page.route('**/jsonrpc', async (route) => {
    const body = route.request().postDataJSON() as { id?: unknown; method?: string } | null;
    if (body?.method !== 'bureau.decisions.models') return route.fallback();
    return route.fulfill({
      json: {
        jsonrpc: '2.0',
        id: body.id ?? null,
        result: {
          rows: [
            row('anthropic', 'claude-opus-5-5'),
            row('anthropic', 'claude-sonnet-5-5'),
            row('anthropic', 'claude-haiku-5-5', { answering: true, fallback: true }),
            row('openai', 'gpt-5', { availability: 'needs-setup' }),
            // Decision-only: the Bureau's fallback never uses it, so it cannot be the fallback.
            row('typesafe', 'jev', {
              availability: 'needs-setup',
              decisionOnly: true,
              canBeFallback: false,
            }),
          ],
        },
      },
    });
  });
}

/** Answers every write to a provider's key and every test of one, so no capture changes the host. */
async function mockKeyRoutes(
  page: Page,
  tests: { ok: true; models: number } | { ok: false; status: number },
) {
  await page.route('**/host/providers/*/test', (route) => route.fulfill({ json: tests }));
  await page.route(/\/host\/providers\/[a-z]+$/, (route) =>
    route.request().method() === 'GET'
      ? route.fallback()
      : route.fulfill({ json: { providers: [], catalogRevision: 2 } }),
  );
}

/** Answers the host's providers as if Anthropic held a key, with the sample world's three models. */
async function withAnthropicConnected(page: Page) {
  await page.route('**/host/providers', async (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    const response = await route.fetch();
    const body = (await response.json()) as {
      providers: { name: string; configured: boolean; hasKey: boolean }[];
    };
    return route.fulfill({
      response,
      json: {
        ...body,
        providers: body.providers.map((entry) =>
          entry.name === 'anthropic'
            ? { ...entry, configured: true, hasKey: true, connected: true }
            : entry,
        ),
        models: sampleCatalogModels(),
      },
    });
  });
}

/**
 * Answers the Bureau's list of provider contributions as if `provider`'s plugin took a `baseURL`, as
 * a plugin that fronts a gateway would, so its Manage dialog draws a field. Its Connect dialog draws
 * the field only when the schema lists it as `required` (COR-2493), so `required` says so.
 */
async function withBaseUrlSetting(page: Page, provider: string, required = false) {
  await page.route('**/jsonrpc', async (route) => {
    const body = route.request().postDataJSON() as { method?: string } | null;
    if (body?.method !== 'bureau.plugins.contributions') return route.fallback();
    const response = await route.fetch();
    const reply = (await response.json()) as {
      result: { providers: { name: string; configuration: unknown }[] };
    };
    return route.fulfill({
      response,
      json: {
        ...reply,
        result: {
          ...reply.result,
          providers: reply.result.providers.map((entry) =>
            entry.name === provider
              ? {
                  ...entry,
                  configuration: {
                    ...OLLAMA_SCHEMA,
                    ...(required ? { required: ['baseURL'] } : {}),
                    properties: {
                      baseURL: { type: 'string', description: 'Where the gateway listens.' },
                    },
                  },
                }
              : entry,
          ),
        },
      },
    });
  });
}

test.describe('Settings › Models, connect dialogs', () => {
  const copy = MODELS_COPY.connectDialog;

  async function openConnect(page: Page) {
    await open(page, E2E_SHOWCASE_URL);
    await providerRow(page, 'anthropic')
      .getByRole('button', { name: /Connect/ })
      .click();
    const dialog = page.getByRole('dialog', { name: copy.title('Anthropic') });
    await expect(dialog).toBeVisible();
    return dialog;
  }

  test('Connect, empty: the key field, the help line and Cancel, Test and Connect', async ({
    page,
    checkA11y,
  }) => {
    const dialog = await openConnect(page);

    await expect(dialog).toContainText(copy.subtitle);
    const field = dialog.getByLabel(copy.keyLabel);
    await expect(field).toHaveAttribute('placeholder', copy.keyPlaceholder);
    await expect(dialog).toContainText(copy.keyHelp);
    await expect(dialog.getByRole('link', { name: copy.getKey })).toHaveAttribute(
      'href',
      'https://console.anthropic.com/settings/keys',
    );
    await expect(dialog.locator('.cinder-_required-marker')).toHaveCount(1);
    // Anthropic's settings are all optional, so Connect draws none of them and no Settings heading.
    await expect(
      dialog.getByRole('heading', { name: MODELS_COPY.configuration.heading }),
    ).toHaveCount(0);
    await expect(dialog.getByTestId('provider-configuration')).toHaveCount(0);
    await expect(dialog.getByRole('button', { name: copy.connect })).toBeEnabled();
    await checkA11y('settings models, connect empty, at 1280px');
    await captureAtEveryWidth(page, 'connect-empty');
  });

  test('Connect, with settings: the plugin’s own fields below the key field, under one heading, and no box of their own', async ({
    page,
    checkA11y,
  }) => {
    await withBaseUrlSetting(page, 'openai', true);
    await open(page, E2E_SHOWCASE_URL);
    await providerRow(page, 'openai').getByRole('button', { name: 'Use an API key' }).click();
    const dialog = page.getByRole('dialog', { name: copy.title('OpenAI') });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByLabel(copy.keyLabel)).toBeVisible();
    await expect(
      dialog.getByRole('heading', { name: MODELS_COPY.configuration.heading }),
    ).toBeVisible();
    await expect(dialog.getByLabel(/base ?url/i)).toBeVisible();
    await expect(dialog.getByRole('button', { name: copy.connect })).toBeEnabled();
    await checkA11y('settings models, connect with settings, at 1280px');
    await captureAtEveryWidth(page, 'connect-with-settings');
  });

  test('Connect, a refused setting: the host’s words at the field it names, and the key stays unsaved', async ({
    page,
    pageErrors,
    checkA11y,
  }) => {
    pageErrors.expect({
      pattern: loggedFailedResponse(400, /\/host\/plugins\/openai/),
      reason: 'the test makes the host refuse the provider’s configuration with a 400',
    });
    await withBaseUrlSetting(page, 'openai', true);
    await mockKeyRoutes(page, { ok: true, models: 1 });
    await page.route('**/host/plugins/openai', (route) =>
      route.request().method() === 'PUT'
        ? route.fulfill({
            status: 400,
            json: {
              error: 'invalid',
              field: 'configuration.baseURL',
              message: 'baseURL must be a URL.',
            },
          })
        : route.fallback(),
    );
    await open(page, E2E_SHOWCASE_URL);
    await providerRow(page, 'openai').getByRole('button', { name: 'Use an API key' }).click();
    const dialog = page.getByRole('dialog', { name: copy.title('OpenAI') });
    await dialog.getByLabel(/base ?url/i).fill('not a url');
    await dialog.getByLabel(copy.keyLabel).fill(PASTED_KEY);
    await dialog.getByRole('button', { name: copy.connect }).click();

    await expect(dialog.getByText('must be a URL.', { exact: true })).toBeVisible();
    await expect(dialog.getByText('baseURL must be a URL.', { exact: true })).toHaveCount(0);
    await expect(dialog.getByLabel(/base ?url/i)).toHaveAttribute('aria-invalid', 'true');
    await expect(dialog.getByTestId('provider-connect-success')).toHaveCount(0);
    await checkA11y('settings models, connect with a refused setting, at 1280px');
    await captureAtEveryWidth(page, 'connect-refused-setting');
  });

  test('Connect, testing: the masked key, a status with a spinner, a disabled Testing… and an enabled Cancel', async ({
    page,
    checkA11y,
  }) => {
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => (release = resolve));
    await page.route('**/host/providers/*/test', async (route) => {
      await held;
      // A refusal, so releasing the held test never saves the key on the showcase host.
      await route.fulfill({ json: { ok: false, status: 401 } });
    });
    const dialog = await openConnect(page);

    await dialog.getByLabel(copy.keyLabel).fill(PASTED_KEY);
    await dialog.getByRole('button', { name: copy.connect }).click();

    await expect(dialog).toContainText(copy.subtitle);
    await expect(dialog).toContainText(copy.testing);
    await expect(dialog.getByRole('button', { name: copy.connecting })).toBeDisabled();
    await expect(dialog.getByRole('button', { name: copy.cancel })).toBeEnabled();
    await checkA11y('settings models, connect testing, at 1280px');
    await captureAtEveryWidth(page, 'connect-testing');
    release();
  });

  test('Connect, invalid key: the refusal at the field with a warning glyph, and every button still enabled', async ({
    page,
    checkA11y,
  }) => {
    await mockKeyRoutes(page, { ok: false, status: 401 });
    const dialog = await openConnect(page);

    await dialog.getByLabel(copy.keyLabel).fill(PASTED_KEY);
    await dialog.getByRole('button', { name: copy.connect }).click();

    await expect(dialog).toContainText(copy.subtitle);
    await expect(dialog).toContainText(MODELS_COPY.keyTest.rejected('Anthropic', 401));
    await expect(dialog.getByLabel(copy.keyLabel)).toHaveAttribute('aria-invalid', 'true');
    for (const name of [copy.cancel, copy.test, copy.connect]) {
      await expect(dialog.getByRole('button', { name })).toBeEnabled();
    }
    await checkA11y('settings models, connect invalid key, at 1280px');
    await captureAtEveryWidth(page, 'connect-invalid-key');
  });

  test('Connect, connected: a success banner with the model count and a single Done', async ({
    page,
    checkA11y,
  }) => {
    await mockKeyRoutes(page, { ok: true, models: 3 });
    const dialog = await openConnect(page);

    await dialog.getByLabel(copy.keyLabel).fill(PASTED_KEY);
    await dialog.getByRole('button', { name: copy.connect }).click();

    await expect(dialog).toContainText(copy.subtitle);
    const banner = dialog.getByTestId('provider-connect-success');
    await expect(banner).toContainText(copy.connectedTitle);
    await expect(banner).toContainText(copy.models(3));
    await expect(dialog.getByRole('button', { name: copy.done })).toBeVisible();
    await expect(dialog.getByRole('button', { name: copy.connect })).toHaveCount(0);
    await checkA11y('settings models, connect connected, at 1280px');
    await captureAtEveryWidth(page, 'connect-connected');
  });

  test('Test saves edited settings before it tests and says the result once in the dialog', async ({
    page,
    checkA11y,
  }) => {
    const requests: string[] = [];
    page.on('request', (request) => {
      if (request.method() === 'PUT' || request.url().endsWith('/test'))
        requests.push(request.url());
    });
    await withBaseUrlSetting(page, 'openai', true);
    await mockKeyRoutes(page, { ok: true, models: 1 });
    await open(page, E2E_SHOWCASE_URL);
    await providerRow(page, 'openai').getByRole('button', { name: 'Use an API key' }).click();
    const dialog = page.getByRole('dialog', { name: copy.title('OpenAI') });
    await dialog.getByLabel(/base ?url/i).fill('https://proxy.example/v1');
    await dialog.getByLabel(copy.keyLabel).fill(PASTED_KEY);
    await dialog.getByRole('button', { name: copy.test }).click();

    const result = dialog.getByTestId('provider-connect-result');
    await expect(page.getByText(PLUGINS_COPY.configuration.savedNow)).toBeVisible();
    await expect(result).toHaveCount(1);
    await expect(result.getByTestId('provider-connect-success')).toHaveText(
      new RegExp(`${copy.testedTitle}.*${copy.models(1)}`),
    );
    expect(requests.findIndex((url) => url.endsWith('/host/plugins/openai'))).toBeLessThan(
      requests.findIndex((url) => url.endsWith('/host/providers/openai/test')),
    );
    await checkA11y('settings models, tested after saving settings, at 1280px');
    await captureAtEveryWidth(page, 'connect-tested-after-settings');
  });
});

/**
 * The four model agents of the sample world (Tool runner, Request human input, Model switcher and
 * Workflow author) are scripted, so only Model switcher states a model of its own. The board names
 * all four in the removal's question, so the capture answers their definitions as if each stated an
 * Anthropic model, which is what makes them stop answering when the key goes.
 */
async function withModelAgents(page: Page) {
  const agents = new Set([
    'tool-runner',
    'request-human-input',
    'model-switcher',
    'workflow-author',
  ]);
  await page.route('**/jsonrpc', async (route) => {
    const body = route.request().postDataJSON() as {
      method?: string;
      params?: { id?: string };
    };
    if (body.method !== 'bureau.agents.definitions.get' || !agents.has(body.params?.id ?? '')) {
      return route.fallback();
    }
    const response = await route.fetch();
    const payload = (await response.json()) as {
      result?: { codeDefinition?: { model: string | null } | null };
    };
    if (payload.result?.codeDefinition) {
      payload.result.codeDefinition.model = 'anthropic/claude-sonnet-5-5';
    }
    return route.fulfill({ response, json: payload });
  });
}

test.describe('Settings › Models, manage, replace and remove', () => {
  async function openManage(page: Page) {
    await withAnthropicConnected(page);
    await open(page, E2E_SHOWCASE_URL);
    await providerRow(page, 'anthropic')
      .getByRole('button', { name: /Manage/ })
      .click();
    const dialog = page.getByRole('dialog', { name: 'Anthropic' });
    await expect(dialog).toBeVisible();
    return dialog;
  }

  test('Manage, a connected provider: connected, the model count, Remove key, Replace key and Done', async ({
    page,
    checkA11y,
  }) => {
    const dialog = await openManage(page);

    // Said once, by the status beside the model count: the dialog has no description to say it again.
    await expect(dialog.getByText(MODELS_COPY.manageDialog.connected, { exact: true })).toHaveCount(
      1,
    );
    await expect(dialog).toContainText(MODELS_COPY.manageDialog.models(3));
    // The saved key is never shown again: no key field. The plugin's own settings are fields here.
    await expect(dialog.getByLabel(MODELS_COPY.connectDialog.keyLabel)).toHaveCount(0);
    await expect(dialog.locator('input[type="password"]')).toHaveCount(0);
    await checkA11y('settings models, manage, at 1280px');
    await captureAtEveryWidth(page, 'manage');
  });

  test('Manage, with a setting changed: Remove key, Replace key and Save stay inside the dialog at 320', async ({
    page,
  }) => {
    // The plugin takes a `baseURL` here, so changing it turns Done into Save beside both key buttons.
    await withBaseUrlSetting(page, 'anthropic');
    const dialog = await openManage(page);
    await dialog.getByLabel(/base ?url/i).fill('https://proxy.example/v1');
    const buttons = [
      MODELS_COPY.manageDialog.removeKey,
      MODELS_COPY.manageDialog.replaceKey,
      MODELS_COPY.manageDialog.save,
    ].map((name) => dialog.getByRole('button', { name, exact: true }));
    await resizeAndSettle(page, { width: 320, height: 640 });
    const footer = dialog.locator('.cinder-modal__footer');
    await expect(footer).toBeVisible();
    const footerBox = await footer.boundingBox();
    for (const button of buttons) {
      await expect(button).toBeVisible();
      const box = await button.boundingBox();
      // Whole inside the footer's inline edges, so the buttons wrapped to another line instead of
      // one overflowing and being clipped by the panel.
      expect(box!.x).toBeGreaterThanOrEqual(footerBox!.x);
      expect(box!.x + box!.width).toBeLessThanOrEqual(footerBox!.x + footerBox!.width + 1);
    }
    // Wrapped: they do not share one row.
    const rows = new Set(
      await Promise.all(buttons.map(async (button) => Math.round((await button.boundingBox())!.y))),
    );
    expect(rows.size).toBeGreaterThan(1);
    await captureAtEveryWidth(page, 'manage-save-and-key-buttons');
  });

  test('Manage, edited settings: Escape and the backdrop ask before discarding the live draft', async ({
    page,
    checkA11y,
  }) => {
    await withBaseUrlSetting(page, 'anthropic');
    const dialog = await openManage(page);
    const baseUrl = dialog.getByLabel(/base ?url/i);
    await baseUrl.fill('https://proxy.example/v1');
    await page.keyboard.press('Escape');

    const confirm = page.getByRole('dialog', { name: MODELS_COPY.manageDialog.discardTitle });
    await expect(confirm).toContainText(MODELS_COPY.manageDialog.discardDescription);
    await confirm.getByRole('button', { name: MODELS_COPY.manageDialog.keepEditing }).click();
    await expect(confirm).toHaveCount(0);
    await expect(baseUrl).toHaveValue('https://proxy.example/v1');

    await page.mouse.click(4, 4);
    await expect(confirm).toBeVisible();
    await captureAtEveryWidth(page, 'manage-discard-changes-confirm', async () => {
      await expect(confirm).toBeVisible();
    });
    await checkA11y('settings models, manage discard changes confirmation, at 1280px');
  });

  test('Replace key, in progress: the new key tests while the old one stays in use', async ({
    page,
    checkA11y,
  }) => {
    const copy = MODELS_COPY.replaceDialog;
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => (release = resolve));
    await page.route('**/host/providers/*/test', async (route) => {
      await held;
      await route.fulfill({ json: { ok: false, status: 401 } });
    });
    const manage = await openManage(page);
    await manage.getByRole('button', { name: MODELS_COPY.manageDialog.replaceKey }).click();
    const dialog = page.getByRole('dialog', { name: copy.title('Anthropic') });
    await expect(dialog).toContainText(copy.subtitle);

    await dialog.getByLabel(copy.keyLabel).fill(PASTED_KEY);
    await dialog.getByRole('button', { name: copy.replace }).click();

    await expect(dialog).toContainText(copy.testing);
    await expect(dialog.getByRole('button', { name: copy.replace })).toBeDisabled();
    await expect(dialog.getByRole('button', { name: copy.cancel })).toBeEnabled();
    await checkA11y('settings models, replace key testing, at 1280px');
    await captureAtEveryWidth(page, 'replace-key-testing');
    release();
  });

  test('Remove key, confirm: a confirmation that names the model agents and a solid danger button', async ({
    page,
    checkA11y,
  }) => {
    const copy = MODELS_COPY.removeDialog;
    await withModelAgents(page);
    const manage = await openManage(page);
    await manage.getByRole('button', { name: MODELS_COPY.manageDialog.removeKey }).click();
    const dialog = page.getByRole('dialog', { name: copy.title('Anthropic') });
    await expect(dialog).toBeVisible();

    await expect(dialog.getByRole('button', { name: copy.confirm })).toContainClass(
      'button-variant-danger',
    );
    // The agents are named in the order the sample world lists them (SHOWCASE_AGENT_IDENTIFIERS).
    for (const agent of [
      'Tool runner',
      'Request human input',
      'Workflow author',
      'Model switcher',
    ]) {
      await expect(dialog).toContainText(agent);
    }
    await expect(dialog).toContainText(/until you add a key/);
    await expect(dialog).not.toContainText('Assistant');
    await expect(dialog).not.toContainText('Echo');
    await checkA11y('settings models, remove key confirm, at 1280px');
    await captureAtEveryWidth(page, 'remove-key-confirm');
  });

  test('remove-key-embedder-in-use: memory search uses an embedder from this provider, and the confirmation says what removing the key does', async ({
    page,
    checkA11y,
  }) => {
    const copy = MODELS_COPY.removeDialog;
    await withModelAgents(page);
    await withMemoryOnProviderEmbedder(page, 'anthropic');
    const manage = await openManage(page);
    await manage.getByRole('button', { name: MODELS_COPY.manageDialog.removeKey }).click();
    const dialog = page.getByRole('dialog', { name: copy.title('Anthropic') });
    await expect(dialog).toBeVisible();

    await expect(
      dialog.getByText(
        'Memory search uses Anthropic from this provider. Removing the key stops it, so search matches words only until you add a key or switch embedders.',
        { exact: true },
      ),
    ).toBeVisible();
    await checkA11y('settings models, remove key with the embedder in use, at 1280px');
    await captureAtEveryWidth(page, 'remove-key-embedder-in-use');
  });
});

/**
 * Makes memory use an embedder the provider's plugin adds: the status says it is the embedder in
 * use, and the host's plugin list gives the provider's plugin an embedder contribution. The real
 * deployment is not written to; every other request goes on to it.
 */
async function withMemoryOnProviderEmbedder(page: Page, provider: string) {
  const embedder = `${provider}:embedder`;
  await page.route('**/jsonrpc', async (route) => {
    const body = route.request().postDataJSON() as { id?: unknown; method?: string } | null;
    if (body?.method !== 'bureau.memory.embedding') return route.fallback();
    return route.fulfill({
      json: {
        jsonrpc: '2.0',
        id: body.id ?? null,
        result: {
          active: { embedder, dimension: 256, model: 'm' },
          problem: null,
          job: null,
          embedders: [
            { id: 'hashing', dimension: 256, availability: 'available' },
            { id: embedder, dimension: 256, availability: 'available' },
          ],
        },
      },
    });
  });
  const contribution = {
    kind: 'embedder',
    id: embedder,
    references: { agents: 0, schedules: 0, waitingRuns: 0 },
  };
  // The provider's plugin is the host's own when it lists one, and a running stand-in when it does not.
  await page.route('**/host/plugins', async (route) => {
    if (route.request().method() !== 'GET') return route.fallback();
    const response = await route.fetch();
    const body = (await response.json()) as {
      plugins: { descriptor: { name: string }; contributions: unknown[] }[];
    };
    const listed = body.plugins.some((plugin) => plugin.descriptor.name === provider);
    return route.fulfill({
      response,
      json: {
        ...body,
        plugins: listed
          ? body.plugins.map((plugin) =>
              plugin.descriptor.name === provider
                ? { ...plugin, contributions: [...plugin.contributions, contribution] }
                : plugin,
            )
          : [
              ...body.plugins,
              {
                descriptor: {
                  name: provider,
                  title: MODELS_COPY.providerNames[provider] ?? provider,
                  version: '1.0.0',
                  description: `The ${provider} plugin.`,
                  required: false,
                  enabledByDefault: true,
                },
                source: 'package',
                location: `@lostgradient/plugin-${provider}`,
                status: 'running',
                problems: [],
                contributions: [contribution],
                enabled: true,
                configuration: {},
                configurationSchema: null,
                running: { enabled: true, configuration: {} },
                secrets: [],
                restartRequired: false,
              },
            ],
      },
    });
  });
  // The provider names its plugin in the Bureau's contributions; added when the host leaves it out.
  await page.route('**/jsonrpc', async (route) => {
    const body = route.request().postDataJSON() as { method?: string } | null;
    if (body?.method !== 'bureau.plugins.contributions') return route.fallback();
    const response = await route.fetch();
    const reply = (await response.json()) as {
      result: { providers: { plugin: string; name: string }[] };
    };
    const named = reply.result.providers.some((entry) => entry.name === provider);
    return route.fulfill({
      response,
      json: {
        ...reply,
        result: {
          ...reply.result,
          providers: named
            ? reply.result.providers
            : [
                ...reply.result.providers,
                { plugin: provider, name: provider, configuration: null },
              ],
        },
      },
    });
  });
}

const OLLAMA_SCHEMA = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  type: 'object',
  properties: {
    baseURL: { type: 'string', description: 'Where the Ollama server listens.' },
  },
  additionalProperties: false,
};

/**
 * Answers the host as if a local Ollama, which declares no secret, were loaded beside Anthropic: its
 * provider is connected with no key saved, its plugin holds a `baseURL`, and the Bureau reports the
 * provider with that schema. No bundled plugin is keyless, so the showcase host has none of its own.
 */
async function withKeylessOllama(page: Page, schema: Record<string, unknown> = OLLAMA_SCHEMA) {
  await page.route('**/host/providers', async (route) => {
    if (route.request().method() !== 'GET') return route.fallback();
    const response = await route.fetch();
    const body = (await response.json()) as {
      providers: { name: string }[];
    };
    return route.fulfill({
      response,
      json: {
        ...body,
        providers: [
          ...body.providers.map((entry) =>
            entry.name === 'anthropic'
              ? { ...entry, configured: true, hasKey: true, connected: true }
              : entry,
          ),
          { name: 'ollama', configured: false, hasKey: false, connected: true },
        ],
        models: [
          ...sampleCatalogModels(),
          {
            provider: 'ollama',
            model: 'llama-3-2',
            aliases: [],
            contextWindowTokens: 128_000,
            maxOutputTokens: 8_000,
            streaming: true,
            tools: true,
            structuredOutput: false,
            images: false,
            off: false,
          },
        ],
      },
    });
  });
  await page.route('**/host/plugins', async (route) => {
    if (route.request().method() !== 'GET') return route.fallback();
    const response = await route.fetch();
    const body = (await response.json()) as { plugins: { descriptor: { name: string } }[] };
    const configuration = { baseURL: 'http://localhost:11434' };
    return route.fulfill({
      response,
      json: {
        ...body,
        plugins: [
          // The host lists its own Ollama plugin, switched off: this one stands in for it, running.
          ...body.plugins.filter((plugin) => plugin.descriptor.name !== 'ollama'),
          {
            descriptor: {
              name: 'ollama',
              title: 'Ollama',
              version: '0.1.0',
              description: 'Models served by a local Ollama.',
              required: false,
              enabledByDefault: true,
            },
            source: 'package',
            location: '@lostgradient/plugin-ollama',
            status: 'running',
            problems: [],
            contributions: [],
            enabled: true,
            configuration,
            configurationSchema: schema,
            running: { enabled: true, configuration },
            secrets: [],
            restartRequired: false,
          },
        ],
      },
    });
  });
  await page.route('**/jsonrpc', async (route) => {
    const body = route.request().postDataJSON() as { method?: string } | null;
    if (body?.method !== 'bureau.plugins.contributions') return route.fallback();
    const response = await route.fetch();
    const reply = (await response.json()) as {
      result: { providers: { plugin: string }[] };
    };
    return route.fulfill({
      response,
      json: {
        ...reply,
        result: {
          ...reply.result,
          providers: [
            ...reply.result.providers.filter((provider) => provider.plugin !== 'ollama'),
            { plugin: 'ollama', name: 'ollama', configuration: schema },
          ],
        },
      },
    });
  });
}

test.describe('Settings › Models, a keyless provider', () => {
  test('is Connected with Manage and no Connect, and its Manage holds its settings and no key action', async ({
    page,
    checkA11y,
  }) => {
    await withKeylessOllama(page);
    await open(page, E2E_SHOWCASE_URL);
    const ollama = providerRow(page, 'ollama');
    await expect(ollama).toContainText('Ollama');
    await expect(ollama).toContainText(MODELS_COPY.providers.connected);
    await expect(ollama.getByRole('button', { name: /^Connect/ })).toHaveCount(0);
    await expect(ollama.getByRole('button')).toHaveText(MODELS_COPY.providers.manage);
    await expect(page.getByRole('table', { name: MODELS_COPY.models.tableLabel })).toContainText(
      'llama-3-2',
    );
    await checkA11y('settings models, keyless provider, at 1280px');
    await captureAtEveryWidth(page, 'keyless-provider');

    await ollama.getByRole('button', { name: /Manage/ }).click();
    const dialog = page.getByRole('dialog', { name: 'Ollama' });
    await expect(dialog).toContainText(MODELS_COPY.manageDialog.connected);
    await expect(dialog.getByLabel(/base ?url/i)).toHaveValue('http://localhost:11434');
    await expect(
      dialog.getByRole('button', { name: MODELS_COPY.manageDialog.removeKey }),
    ).toHaveCount(0);
    await expect(
      dialog.getByRole('button', { name: MODELS_COPY.manageDialog.replaceKey }),
    ).toHaveCount(0);
    await expect(dialog.getByRole('button', { name: MODELS_COPY.manageDialog.done })).toBeVisible();
    await checkA11y('settings models, keyless manage, at 1280px');
    await captureAtEveryWidth(page, 'keyless-manage');
  });

  test('with no settings and no key, its row is only Connected: no button and no dialog to open', async ({
    page,
    checkA11y,
  }) => {
    // The same schema the page's own test reads as "no settings": an object with no properties.
    await withKeylessOllama(page, { type: 'object', properties: {} });
    await open(page, E2E_SHOWCASE_URL);
    const ollama = providerRow(page, 'ollama');
    await expect(ollama).toContainText(MODELS_COPY.providers.connected);
    await expect(ollama.getByRole('button')).toHaveCount(0);
    await expect(page.getByRole('table', { name: MODELS_COPY.models.tableLabel })).toContainText(
      'llama-3-2',
    );
    await checkA11y('settings models, keyless provider with no settings, at 1280px');
    await captureAtEveryWidth(page, 'keyless-no-fields');
  });
});

test.describe('ChatGPT plan in Models settings', () => {
  for (const width of [375, 1280] as const) {
    test(`signs in, cancels, reports plan state, and signs out at ${width} pixels`, async ({
      page,
    }) => {
      await page
        .context()
        .route('https://auth.openai.com/api/accounts/authorize?*', (route) =>
          route.fulfill({ contentType: 'text/html', body: 'ChatGPT sign-in fixture' }),
        );
      let attemptNumber = 0;
      let hasSavedKey = false;
      let state: {
        signedIn: boolean;
        pending: boolean;
        planUse?: string;
        email?: string;
        expired?: boolean;
        issue?: string;
        attempt?: { id: string; outcome: string };
      } = { signedIn: false, pending: false };
      await page.route('**/host/chatgpt', (route) => {
        if (route.request().method() === 'DELETE') {
          state = { signedIn: false, pending: false };
          return route.fulfill({ json: { clearedLocally: true, revocation: 'confirmed' } });
        }
        return route.fulfill({ json: { ...state, available: true, models: [] } });
      });
      await page.route('**/host/providers', async (route) => {
        const response = await route.fetch();
        const body = (await response.json()) as {
          providers: { name: string }[];
          models: unknown[];
        };
        const planShown = state.signedIn || state.expired === true;
        const providers = body.providers.map((provider) =>
          provider.name === 'openai' && hasSavedKey
            ? { ...provider, hasKey: true, configured: true, connected: true }
            : provider,
        );
        return route.fulfill({
          response,
          json: {
            ...body,
            providers: planShown
              ? [
                  ...providers,
                  { name: 'chatgpt', hasKey: false, configured: false, connected: state.signedIn },
                ]
              : providers,
            models: planShown
              ? [
                  ...body.models,
                  {
                    provider: 'chatgpt',
                    model: 'gpt-5',
                    aliases: [],
                    contextWindowTokens: 128_000,
                    maxOutputTokens: 16_384,
                    streaming: true,
                    tools: true,
                    structuredOutput: true,
                    images: false,
                    off: false,
                  },
                ]
              : body.models,
          },
        });
      });
      await page.route('**/host/chatgpt/sign-in*', (route) => {
        if (route.request().method() === 'DELETE') {
          expect(new URL(route.request().url()).searchParams.get('attempt')).toBe(
            state.attempt?.id,
          );
          state = {
            signedIn: false,
            pending: false,
            attempt: { id: state.attempt?.id ?? '', outcome: 'failed' },
          };
          return route.fulfill({ json: {} });
        }
        if (route.request().method() === 'GET') {
          expect(new URL(route.request().url()).searchParams.get('attempt')).toBe(
            state.attempt?.id,
          );
          return route.fulfill({
            json: {
              attemptId: state.attempt?.id,
              authorizationUrl: 'https://auth.openai.com/api/accounts/authorize?fixture=true',
            },
          });
        }
        const attemptId = `fixture-attempt-${String(++attemptNumber)}`;
        state = { ...state, pending: true, attempt: { id: attemptId, outcome: 'pending' } };
        return route.fulfill({
          json: {
            attemptId,
            authorizationUrl: 'https://auth.openai.com/api/accounts/authorize?fixture=true',
          },
        });
      });

      await open(page, E2E_SHOWCASE_URL);
      await resizeAndSettle(page, { width, height: 900 });
      const row = providerRow(page, 'openai');
      const signIn = row.getByRole('button', { name: 'Continue with ChatGPT' });
      await expect(signIn).toBeEnabled();
      if (width === 375) {
        const useKey = row.getByRole('button', { name: 'Use an API key' });
        const title = row.getByText('OpenAI', { exact: true });
        // Under the text and side by side, at a phone's widths. They are drawn compact, as every
        // provider's button is, and reach a finger's size through their hit area.
        await expect(useKey).toHaveAttribute('data-cinder-hit-target', '44');
        await expect(signIn).toHaveAttribute('data-cinder-hit-target', '44');
        for (const phoneWidth of [320, 375]) {
          await resizeAndSettle(page, { width: phoneWidth, height: 900 });
          const { keyBox, signInBox, titleBox } = await readBoxes(page, {
            keyBox: useKey,
            signInBox: signIn,
            titleBox: title,
          });
          expect(keyBox.y).toBeGreaterThanOrEqual(titleBox.y + titleBox.height);
          expect(Math.abs(keyBox.y - signInBox.y)).toBeLessThan(1);
          expect(Math.abs(keyBox.x - titleBox.x)).toBeLessThan(1);
          expect(signInBox.x).toBeGreaterThanOrEqual(keyBox.x + keyBox.width);
        }
        await resizeAndSettle(page, { width, height: 900 });
      }
      await captureForDesignReview(page, {
        route: ROUTE,
        state: 'chatgpt-signed-out',
        source: SOURCE,
      });
      const popupOpened = page.waitForEvent('popup');
      await signIn.click();
      const popup = await popupOpened;
      await expect(popup).toHaveURL(/auth\.openai\.com\/api\/accounts\/authorize\?fixture=true/);
      await expect(row).toContainText('Waiting for you to sign in in your browser');
      if (width === 375) {
        await resizeAndSettle(page, { width: 320, height: 900 });
        const cancel = row.getByRole('button', { name: 'Cancel' });
        await expect(cancel).toHaveCSS('white-space', 'nowrap');
        await expect(cancel).toHaveCSS('flex-shrink', '0');
        await expect(cancel).toHaveAttribute('data-cinder-hit-target', '44');
        await resizeAndSettle(page, { width, height: 900 });
      }
      await captureForDesignReview(page, {
        route: ROUTE,
        state: 'chatgpt-signing-in',
        source: SOURCE,
      });
      await page.reload();
      await expect(row).toContainText('Waiting for you to sign in in your browser');
      const reopenPopup = page.waitForEvent('popup');
      await row.getByRole('button', { name: 'Open the sign-in page again' }).click();
      const reopened = await reopenPopup;
      await expect(reopened).toHaveURL(popup.url());
      await reopened.close();
      await row.getByRole('button', { name: 'Cancel' }).click();
      await expect(signIn).toBeEnabled();
      await popup.close();

      const failedPopupOpened = page.waitForEvent('popup');
      await signIn.click();
      const failedPopup = await failedPopupOpened;
      await expect(row.getByRole('button', { name: 'Cancel' })).toBeVisible();
      state = {
        pending: false,
        signedIn: false,
        attempt: { id: state.attempt?.id ?? '', outcome: 'failed' },
      };
      await expect(row.getByText('ChatGPT sign-in didn’t finish. Try again.')).toBeVisible();
      await expect(signIn).toBeEnabled();
      await captureForDesignReview(page, {
        route: ROUTE,
        state: 'chatgpt-sign-in-failed',
        source: SOURCE,
      });
      await failedPopup.close();

      const secondPopupOpened = page.waitForEvent('popup');
      await signIn.click();
      const secondPopup = await secondPopupOpened;
      await expect(row.getByRole('button', { name: 'Cancel' })).toBeVisible();
      await page.reload();
      await expect(row.getByRole('button', { name: 'Cancel' })).toBeVisible();
      state = {
        pending: false,
        signedIn: true,
        email: 'ada@example.test',
        planUse: 'granted',
        attempt: { id: state.attempt?.id ?? '', outcome: 'completed' },
      };
      await expect(row).toContainText('ada@example.test');
      await expect(row).toContainText('GPT models on your ChatGPT plan');
      await expect(page.getByText('Signed in to ChatGPT', { exact: true })).toBeVisible();
      await expect(row.getByText('ChatGPT sign-in didn’t finish. Try again.')).toHaveCount(0);
      await expect(page.locator('tr[data-model="chatgpt/gpt-5"]')).toBeVisible();
      await captureForDesignReview(page, {
        route: ROUTE,
        state: 'chatgpt-signed-in',
        source: SOURCE,
      });
      await secondPopup.close();

      state = { ...state, issue: 'usage-limit' };
      await expect(row).toContainText('Plan limit reached');
      await expect(row.getByRole('link', { name: 'Manage usage' })).toBeVisible();
      await captureForDesignReview(page, { route: ROUTE, state: 'chatgpt-limit', source: SOURCE });

      state = {
        pending: false,
        signedIn: false,
        email: 'ada@example.test',
        planUse: 'not_granted',
      };
      await expect(row).toContainText('Plan use not granted');
      await expect(page.getByText('Agents can’t answer until one is connected.')).toBeVisible();
      await expect(page.locator('tr[data-model="chatgpt/gpt-5"]')).toHaveCount(0);
      await captureForDesignReview(page, {
        route: ROUTE,
        state: 'chatgpt-plan-not-granted',
        source: SOURCE,
      });

      state = { ...state, planUse: 'granted', expired: true };
      await expect(row.getByRole('button', { name: 'Sign in again' })).toBeVisible();
      await expect(page.locator('tr[data-model="chatgpt/gpt-5"]')).toBeVisible();
      await captureForDesignReview(page, {
        route: ROUTE,
        state: 'chatgpt-expired',
        source: SOURCE,
      });

      const renewPopupOpened = page.waitForEvent('popup');
      await row.getByRole('button', { name: 'Sign in again' }).click();
      const renewPopup = await renewPopupOpened;
      await expect(row).toContainText('Waiting for you to sign in in your browser');
      state = {
        pending: false,
        signedIn: true,
        email: 'ada@example.test',
        planUse: 'granted',
        attempt: { id: state.attempt?.id ?? '', outcome: 'completed' },
      };
      await expect(row).toContainText('GPT models on your ChatGPT plan');
      await expect(page.getByText('Signed in to ChatGPT', { exact: true })).toBeVisible();
      await renewPopup.close();
      await captureForDesignReview(page, {
        route: ROUTE,
        state: 'chatgpt-sign-in-restored',
        source: SOURCE,
      });

      hasSavedKey = true;
      await page.reload();
      const manageKey = row.getByRole('button', { name: 'Manage OpenAI' });
      await expect(manageKey).toBeVisible();
      await expect(row).toContainText('The saved API key is used for OpenAI API models.');
      await captureForDesignReview(page, {
        route: ROUTE,
        state: 'chatgpt-signed-in-with-saved-key',
        source: SOURCE,
      });

      await row.getByRole('button', { name: 'Sign out' }).click();
      await expect(signIn).toBeEnabled();
      await expect(manageKey).toBeVisible();
    });
  }
});

test('shows ChatGPT as unavailable on a remote home', async ({ page }) => {
  await page.route('**/host/chatgpt', (route) =>
    route.fulfill({
      json: { available: false, reason: 'deployment', signedIn: false, pending: false, models: [] },
    }),
  );
  await page.route('**/host/providers', async (route) => {
    const response = await route.fetch();
    const body: unknown = await response.json();
    if (typeof body !== 'object' || body === null) return route.fulfill({ response });
    return route.fulfill({
      response,
      json: { ...body, lockReason: 'deployment', credentialLockReason: 'deployment' },
    });
  });
  await open(page, E2E_SHOWCASE_URL);
  const row = providerRow(page, 'openai');
  await expect(row.getByRole('button', { name: 'Continue with ChatGPT' })).toBeDisabled();
  await expect(row.getByRole('button', { name: 'Use an API key' })).toBeDisabled();
  await expect(row).toContainText('it is unavailable on this host.');
  await expect(page.getByTestId('providers-locked')).toBeVisible();
  await captureAtEveryWidth(page, 'chatgpt-remote');
});

test.describe('model connections', () => {
  /** An address long enough to force a horizontal scroll where it cannot break. */
  const LONG_EMAIL =
    'avery.thelongestaccountnameanyoneeverchose.withoutasingleplacetobreak@example.test';
  const SIGNED_OUT = { available: true, pending: false, signedIn: false, models: [] };
  const SIGNED_IN = { ...SIGNED_OUT, signedIn: true, planUse: 'granted', email: LONG_EMAIL };
  const REFUSED = { ...SIGNED_OUT, planUse: 'granted', email: LONG_EMAIL };

  type Fake = {
    /** What `GET /host/chatgpt` answers. */
    plan: Record<string, unknown>;
    /** Whether OpenAI holds an API key. */
    key?: boolean;
    /** Whether the plan lists a model; `'limited'` lists it on a plan that cannot run it for now. */
    planProvider?: boolean | 'limited';
    /** What the plan answers once a sign-in starts; a pending attempt when left out. */
    started?: Record<string, unknown>;
    /** Whether a local provider with no key lists the same model. */
    local?: boolean;
    locked?: boolean;
    /** The status a sign-in start is answered with; a pending attempt when left out. */
    startStatus?: number;
  };

  const sharedModel = (provider: string) => ({
    provider,
    model: 'gpt-5',
    aliases: [],
    contextWindowTokens: 128_000,
    maxOutputTokens: 16_384,
    streaming: true,
    tools: true,
    structuredOutput: true,
    images: false,
    off: false,
  });

  /** Puts fake providers and a fake plan under the page, which the test may change as it goes. */
  async function connect(page: Page, fake: Fake): Promise<Fake> {
    await page
      .context()
      .route('https://auth.openai.com/api/accounts/authorize?*', (route) =>
        route.fulfill({ contentType: 'text/html', body: 'ChatGPT sign-in fixture' }),
      );
    await page.route('**/host/chatgpt', (route) => route.fulfill({ json: fake.plan }));
    await page.route('**/host/chatgpt/sign-in*', (route) => {
      if (route.request().method() === 'DELETE') {
        fake.plan = { ...SIGNED_OUT, attempt: { id: 'attempt', outcome: 'failed' } };
        return route.fulfill({ json: {} });
      }
      if (fake.startStatus !== undefined) {
        return route.fulfill({ status: fake.startStatus, json: { error: 'refused' } });
      }
      fake.plan = fake.started ?? {
        ...SIGNED_OUT,
        pending: true,
        attempt: { id: 'attempt', outcome: 'pending' },
      };
      return route.fulfill({
        json: {
          attemptId: 'attempt',
          authorizationUrl: 'https://auth.openai.com/api/accounts/authorize?fixture=true',
        },
      });
    });
    await page.route('**/host/providers', async (route) => {
      const response = await route.fetch();
      const body = (await response.json()) as {
        providers: { name: string }[];
        models: { provider: string }[];
      };
      const added = [
        ...(fake.planProvider === undefined || fake.planProvider === false ? [] : ['chatgpt']),
        ...(fake.local === true ? ['ollama'] : []),
      ];
      const offering = [...added, ...(fake.key === true ? ['openai'] : [])];
      return route.fulfill({
        response,
        json: {
          ...body,
          ...(fake.locked === true
            ? { lockReason: 'deployment', credentialLockReason: 'deployment' }
            : {}),
          providers: [
            ...body.providers.map((provider) =>
              provider.name === 'openai' && fake.key === true
                ? { ...provider, hasKey: true, configured: true, connected: true }
                : provider,
            ),
            ...added.map((name) => ({
              name,
              hasKey: false,
              configured: false,
              ...(name === 'chatgpt' && fake.planProvider === 'limited'
                ? { connected: false, showModelsWhenUnavailable: true }
                : { connected: true }),
            })),
          ],
          models: [...body.models, ...offering.map(sharedModel)],
        },
      });
    });
    return fake;
  }

  /** Opens the page and waits for the plan's first answer to reach the row. */
  async function openConnections(page: Page) {
    const answered = page.waitForResponse('**/host/chatgpt');
    await open(page, E2E_SHOWCASE_URL);
    await answered;
    return providerRow(page, 'openai');
  }

  /**
   * Captures the state at each width and then holds that nothing scrolls sideways. The capture
   * comes first, so the same state can be pictured on a build that draws it otherwise.
   */
  async function pictured(page: Page, state: string, route: string = ROUTE) {
    for (const width of [320, 375, 768, 1280] as const) {
      await resizeAndSettle(page, { width, height: 900 });
      await captureForDesignReview(page, { route, state, source: SOURCE });
      expect(await sidewaysOverflow(page), `${state} at ${String(width)}`).toEqual([]);
    }
  }

  /**
   * What does not fit: the document or the shell's outlet (which is what scrolls) scrolling
   * sideways, anything on a provider's row reaching past the row, and a word of a row's button
   * broken across lines.
   */
  function sidewaysOverflow(page: Page): Promise<string[]> {
    return page.evaluate(() => {
      const outlet = document.querySelector('main.weft-shell-outlet');
      const found = [document.documentElement, ...(outlet === null ? [] : [outlet])]
        .filter((box) => box.scrollWidth > box.clientWidth + 1)
        .map((box) => `${box.tagName} scrolls`);
      for (const row of document.querySelectorAll('[data-provider]')) {
        const edge = row.getBoundingClientRect().right + 1;
        for (const inner of row.querySelectorAll('*')) {
          if (inner.getBoundingClientRect().right > edge) {
            found.push(`${inner.tagName} reaches past its row`);
          }
        }
        for (const button of row.querySelectorAll('button')) {
          const texts = document.createTreeWalker(button, NodeFilter.SHOW_TEXT);
          for (let text = texts.nextNode(); text !== null; text = texts.nextNode()) {
            for (const word of (text.textContent ?? '').matchAll(/\S+/g)) {
              const range = document.createRange();
              range.setStart(text, word.index);
              range.setEnd(text, word.index + word[0].length);
              if (range.getClientRects().length > 1) found.push(`${word[0]} breaks in its button`);
            }
          }
        }
      }
      return found;
    });
  }

  test('shows an API key alone as connected', async ({ page }) => {
    await connect(page, { plan: SIGNED_OUT, key: true });
    const row = await openConnections(page);
    // The dot's own markup puts a space before the comma in the text, which is not drawn.
    await expect(row).toContainText(/Connected ?, GPT models/);
    await expect(row.getByRole('button')).toHaveText(['Manage', 'Continue with ChatGPT']);
    await pictured(page, 'connections-key-only');
  });

  test('tells the plan and the API key apart where they offer the same model', async ({ page }) => {
    await connect(page, { plan: SIGNED_IN, key: true, planProvider: true });
    const row = await openConnections(page);
    await expect(row).toContainText(LONG_EMAIL);
    await pictured(page, 'models-same-name-providers');
    const table = page.getByRole('table', { name: MODELS_COPY.models.tableLabel });
    await expect(table.locator('[data-model="chatgpt/gpt-5"]')).toContainText('ChatGPT plan');
    await expect(table.locator('[data-model="openai/gpt-5"]')).toContainText('OpenAI');

    await page.goto(`${E2E_SHOWCASE_URL}/settings/allowed-models`);
    const headings = page.locator('.weft-allowed__provider');
    await expect(headings.first()).toBeVisible();
    await pictured(page, 'allowed-models-same-name-providers', '/settings/allowed-models');
    await expect(headings.filter({ hasText: 'ChatGPT plan' })).toHaveCount(1);
    await expect(headings.filter({ hasText: /^OpenAI$/ })).toHaveCount(1);
  });

  test('names a local provider that shares a model identifier', async ({ page }) => {
    await connect(page, { plan: SIGNED_OUT, key: true, local: true });
    await openConnections(page);
    const table = page.getByRole('table', { name: MODELS_COPY.models.tableLabel });
    await expect(table).toBeVisible();
    await pictured(page, 'models-local-provider-sharing-a-model');
    await expect(table.locator('[data-model="ollama/gpt-5"]')).toContainText('ollama');
    await expect(table.locator('[data-model="openai/gpt-5"]')).toContainText('OpenAI');
  });

  test('keeps a usage limit’s words when the plan is denied too', async ({ page }) => {
    await connect(page, { plan: { ...REFUSED, issue: 'usage-limit', denied: 'selection' } });
    const row = await openConnections(page);
    await pictured(page, 'chatgpt-limit-denied');
    await expect(row).toContainText('Plan limit reached');
    await expect(row).toContainText('After it resets, sign in again so agents can use it.');
    await expect(row.getByRole('button')).toHaveText([
      'Use an API key',
      'Sign out',
      'Sign in again',
    ]);
  });

  test('keeps a limited plan’s models listed', async ({ page }) => {
    await connect(page, {
      plan: { ...REFUSED, issue: 'usage-limit', denied: 'selection' },
      planProvider: 'limited',
    });
    const row = await openConnections(page);
    const table = page.getByRole('table', { name: MODELS_COPY.models.tableLabel });
    await expect(table).toBeVisible();
    await pictured(page, 'chatgpt-limit-denied-models-listed');
    await expect(row).toContainText('Plan limit reached');
    await expect(table.locator('[data-model="chatgpt/gpt-5"]')).toBeVisible();
    await expect(page.getByText(MODELS_COPY.providers.listedDescription)).toBeVisible();
  });

  test('names a saved API key rather than suggesting one', async ({ page }) => {
    await connect(page, { plan: { ...REFUSED, denied: 'permission' }, key: true });
    const row = await openConnections(page);
    await pictured(page, 'chatgpt-plan-denied-with-a-saved-key');
    await expect(row).toContainText(
      'Agents can’t run on this plan here. The saved API key is used for OpenAI API models.',
    );
    await expect(row.getByRole('button', { name: 'Manage OpenAI' })).toBeVisible();
  });

  test('never says Connected beside a sign-in that did not finish', async ({ page }) => {
    await connect(page, {
      plan: SIGNED_OUT,
      started: { ...SIGNED_IN, attempt: { id: 'attempt', outcome: 'failed' } },
      planProvider: true,
    });
    const row = await openConnections(page);
    await row.getByRole('button', { name: 'Continue with ChatGPT' }).click();
    await expect(row.getByRole('button')).toHaveText(['Use an API key', 'Sign out']);
    await pictured(page, 'chatgpt-connected-after-unfinished-attempt');
    await expect(row).toContainText('Connected');
    await expect(row).not.toContainText('didn’t finish');
  });

  test('says an unknown account could not be checked and reads it again on Retry', async ({
    page,
  }) => {
    const fake = await connect(page, {
      plan: { ...SIGNED_OUT, accountUnknown: true, email: LONG_EMAIL },
    });
    const row = await openConnections(page);
    await pictured(page, 'chatgpt-account-unknown');
    await expect(row).toContainText(
      'Your ChatGPT account couldn’t be checked. Retry, or use an API key.',
    );
    await expect(row).not.toContainText(LONG_EMAIL);
    await expect(row.getByRole('button')).toHaveText(['Use an API key', 'Retry']);

    fake.plan = SIGNED_IN;
    await row.getByRole('button', { name: 'Retry' }).click();
    await expect(row.getByRole('button')).toHaveText(['Use an API key', 'Sign out']);
  });

  for (const denied of [
    {
      reason: 'selection',
      says: 'Sign in again to choose the plan',
      actions: ['Use an API key', 'Sign out', 'Sign in again'],
    },
    {
      reason: 'unavailable',
      says: 'The plan couldn’t be checked',
      actions: ['Use an API key', 'Sign out', 'Retry'],
    },
    {
      reason: 'permission',
      says: 'Agents can’t run on this plan here. Use an API key instead.',
      actions: ['Use an API key', 'Sign out'],
    },
  ]) {
    test(`keeps a plan denied for ${denied.reason} signed in`, async ({ page }) => {
      await connect(page, { plan: { ...REFUSED, denied: denied.reason } });
      const row = await openConnections(page);
      await pictured(page, `chatgpt-plan-denied-${denied.reason}`);
      await expect(row).toContainText(denied.says);
      await expect(row.getByRole('button')).toHaveText(denied.actions);
    });
  }

  test('says the person cannot sign in here when the start is refused', async ({
    page,
    pageErrors,
  }) => {
    pageErrors.expect({
      pattern: loggedFailedResponse(403, /\/host\/chatgpt\/sign-in/),
      reason: 'the test refuses the sign-in as the host refuses one who may not',
    });
    await connect(page, { plan: SIGNED_OUT, startStatus: 403 });
    const row = await openConnections(page);
    await row.getByRole('button', { name: 'Continue with ChatGPT' }).click();
    await expect(row.getByRole('status').last()).toBeVisible();
    await pictured(page, 'chatgpt-sign-in-refused');
    await expect(row).toContainText('You can’t sign in to ChatGPT here. Use an API key instead.');
    await expect(row.getByRole('button', { name: 'Continue with ChatGPT' })).toBeDisabled();
  });

  test('keeps an ineligible account signed in', async ({ page }) => {
    await connect(page, { plan: { ...REFUSED, issue: 'not-eligible' } });
    const row = await openConnections(page);
    await expect(row).toContainText('Account not eligible');
    await expect(row.getByRole('button')).toHaveText(['Use an API key', 'Sign out']);
    await pictured(page, 'connections-not-eligible');
  });

  test('offers nothing to change on a remote home', async ({ page }) => {
    await connect(page, {
      plan: { ...SIGNED_OUT, available: false, reason: 'deployment' },
      locked: true,
    });
    const row = await openConnections(page);
    await expect(row).toContainText('it is unavailable on this host.');
    await expect(row.getByRole('button', { name: 'Continue with ChatGPT' })).toBeDisabled();
    await pictured(page, 'connections-remote-home');
  });

  /** Focus is on one of the row's own actions, not the document. */
  const focusedAction = (row: Locator) => expect(row.locator('button:focus')).toHaveCount(1);

  test('keeps focus on the row after Cancel, by keyboard', async ({ page }) => {
    await connect(page, { plan: SIGNED_OUT });
    const row = await openConnections(page);
    await row.getByRole('button', { name: 'Continue with ChatGPT' }).press('Enter');
    await row.getByRole('button', { name: 'Cancel' }).press('Enter');
    await expect(row.getByRole('button', { name: 'Continue with ChatGPT' })).toBeEnabled();
    await focusedAction(row);
  });

  test('keeps focus on the row after a start that fails, by keyboard', async ({
    page,
    pageErrors,
  }) => {
    pageErrors.expect({
      pattern: loggedFailedResponse(500, /\/host\/chatgpt\/sign-in/),
      reason: 'the test fails the sign-in start',
    });
    await connect(page, { plan: SIGNED_OUT, startStatus: 500 });
    const row = await openConnections(page);
    await row.getByRole('button', { name: 'Continue with ChatGPT' }).press('Enter');
    await expect(row).toContainText('ChatGPT sign-in didn’t finish.');
    await focusedAction(row);
  });

  for (const action of ['Open the sign-in page again', 'Cancel']) {
    test(`keeps focus on the row when the attempt fails while ${action} is focused`, async ({
      page,
    }) => {
      const fake = await connect(page, { plan: SIGNED_OUT });
      const row = await openConnections(page);
      await row.getByRole('button', { name: 'Continue with ChatGPT' }).press('Enter');
      await row.getByRole('button', { name: action }).focus();
      fake.plan = { ...SIGNED_OUT, attempt: { id: 'attempt', outcome: 'failed' } };
      await expect(row).toContainText('ChatGPT sign-in didn’t finish.');
      await focusedAction(row);
    });
  }

  test('leaves focus where the person moved it when the attempt fails', async ({ page }) => {
    const fake = await connect(page, { plan: SIGNED_OUT });
    const row = await openConnections(page);
    await row.getByRole('button', { name: 'Continue with ChatGPT' }).press('Enter');
    await expect(row.getByRole('button', { name: 'Cancel' })).toBeVisible();
    const elsewhere = providerRow(page, 'anthropic').getByRole('button').first();
    await elsewhere.focus();
    fake.plan = { ...SIGNED_OUT, attempt: { id: 'attempt', outcome: 'failed' } };
    await expect(row).toContainText('ChatGPT sign-in didn’t finish.');
    await expect(elsewhere).toBeFocused();
  });
});
