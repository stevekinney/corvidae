/**
 * The Hooks list in the states of its board (COR-2022, rows 84a-84k and 85l-85z): the sample
 * world's five hooks, nothing yet, filters that match nothing, a read in progress, a read that
 * failed with nothing to show, one that failed over hooks on screen, and a hook that gave up. The
 * page keeps its header in every one of them (`ownsStates` in `src/application/views.ts`), so each is read
 * at the header as well as the body. The showcase host holds the sample world's hooks, so a state
 * that is not that world is drawn by answering `bureau.hooks.list` differently, which is also the
 * probe the view frame makes. Each state is a named capture for the design review. The timings the
 * placeholders keep (nothing for 300 ms, a status line at 10 s) are Cinder's own and are not slept
 * here: the still-loading state drives them with the page's clock.
 *
 * Not drawn: the hook that "Can't load" (row 86e). Nothing the list carries says why a workflow hook
 * failed, so the row reads Failed until the Bureau reports it.
 */
import type { Page } from '@playwright/test';

import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import { SAMPLE_NOW, SAMPLE_NOW_MILLISECONDS, SAMPLE_TIME_ZONE } from '~/fixtures/sample-now.ts';
import { designReviewCaptureDirectory } from '~/scripts/environment-configuration.ts';
import { assertedWidths } from './asserted-widths.ts';
import { captureForDesignReview } from './design-review-capture.ts';
import { E2E_SHOWCASE_URL } from './e2e-constants.ts';
import { expect, goOffline, loggedFailedResponse, pressRecorder, test } from './fixtures.ts';

/**
 * What an agent's hook row says (its event, sentence, status word and time) and the Can't load row of
 * a workflow the Bureau cannot load are read in-process by `agent-tabs.test.ts` and
 * `hooks-page.test.ts`, so those two cases run only while the design review captures.
 */
const CAPTURING = designReviewCaptureDirectory() !== undefined;

test.describe('/hooks: the hooks list states', () => {
  test.use({ baseURL: E2E_SHOWCASE_URL, timezoneId: SAMPLE_TIME_ZONE });

  const SOURCE = 'hooks-states.spec.ts';
  const WIDTHS = assertedWidths([1280, 375] as const);
  const BUREAU_CALLS = '**/jsonrpc';
  const BUREAU_LOGGED = /\/jsonrpc/;
  const HOOK_AGENT = 'tool-runner';

  /** The header's New hook: a labelled primary button (owner report, 2026-11-19). */
  const headerCreate = (page: Page) => page.locator('main .cinder-page-header__create');
  /** Every primary button under the header, which a list page keeps to the one its state offers. */
  const primaryButtons = (page: Page) =>
    page.locator('main button.button-variant-primary:not(.cinder-page-header__create)');

  /** A hook as `bureau.hooks.list` answers it, field for field, with the newest delivery. */
  function listedHook(overrides: Record<string, unknown> = {}) {
    return {
      id: 'hook-stub',
      owner: 'anonymous:local',
      name: 'Page on-call when a run fails',
      action: { type: 'webhook', url: 'https://events.pagerduty.com/v2/enqueue' },
      events: ['schedule.failed'],
      scope: null,
      enabled: true,
      createdAt: Date.UTC(2026, 9, 21, 20),
      updatedAt: Date.UTC(2026, 9, 21, 20),
      revision: 1,
      lastDelivery: null,
      ...overrides,
    };
  }

  /** What `bureau.hooks.list` answers while the page is open: the hooks given, or a fault. */
  async function answerList(
    page: Page,
    answer: readonly unknown[] | { status: number },
    recovered: () => Promise<boolean> = async () => false,
  ) {
    await page.route(BUREAU_CALLS, async (route) => {
      const body = route.request().postData() ?? '';
      if (!body.includes('"bureau.hooks.list"') || (await recovered())) {
        await route.fallback();
        return;
      }
      if ('status' in answer) {
        await route.fulfill({ status: answer.status, json: { error: 'The server broke.' } });
        return;
      }
      const { id } = JSON.parse(body) as { id: unknown };
      await route.fulfill({ json: { jsonrpc: '2.0', id, result: { hooks: answer } } });
    });
  }

  /** Answers the editor's read of the hook a list-row witness links to. */
  async function answerHook(page: Page, hook: Record<string, unknown>) {
    await page.route(BUREAU_CALLS, async (route) => {
      const body = route.request().postData() ?? '';
      if (!body.includes('"bureau.hooks.get"')) {
        await route.fallback();
        return;
      }
      const { id } = JSON.parse(body) as { id: unknown };
      await route.fulfill({ json: { jsonrpc: '2.0', id, result: hook } });
    });
  }

  test('lists the sample world as status-first rows, in the order drawn, with Refund audit off', async ({
    page,
    checkA11y,
  }) => {
    await resizeAndSettle(page, { width: 1280, height: 900 });
    await page.goto('/hooks');
    const main = page.locator('main');

    await expect(main.getByRole('heading', { level: 1, name: 'Hooks' })).toBeVisible();
    await expect(headerCreate(page)).toHaveAccessibleName('New hook');
    await expect(headerCreate(page)).toHaveText('New hook');
    await expect(headerCreate(page)).toContainClass('button-variant-primary');
    await expect(main.getByTestId('hooks-count')).toHaveText('5 hooks');

    const rows = main.locator('li[data-hook]');
    await expect(rows).toHaveCount(5);
    await expect(rows.locator('.cinder-stacked-list-item__title')).toHaveText([
      'Page on-call when a run fails',
      'Notify Slack when a review is waiting',
      'Tell me when triage finishes',
      'Tell me when a schedule misses',
      'Refund audit',
    ]);
    await expect(rows.nth(0)).toContainText(
      'When a run fails, send a webhook to events.pagerduty.com',
    );
    // The hook that is off says Off once, on its switch, says no time, and keeps its switch off.
    const refund = rows.nth(4);
    await expect(refund.locator('[data-status-word]')).toHaveCount(0);
    await expect(refund.locator('.cinder-stacked-list-item__time')).toHaveCount(0);
    await expect(refund.getByRole('switch')).toHaveAttribute('aria-checked', 'false');
    await expect(refund).toContainText('only for Tool runner');
    await expect(refund).not.toContainText(String.fromCodePoint(0xb7));

    await captureForDesignReview(page, { route: '/hooks', state: 'ready', source: SOURCE });
    await checkA11y('hooks list, the sample world');
  });

  for (const width of WIDTHS) {
    test(`nothing yet is the page, with no filter row and the header's New hook as its one primary, at ${width} pixels`, async ({
      page,
      checkA11y,
    }) => {
      await resizeAndSettle(page, { width, height: 900 });
      await answerList(page, []);
      await page.goto('/hooks');
      const main = page.locator('main');

      await expect(main.getByRole('heading', { level: 1, name: 'Hooks' })).toBeVisible();
      await expect(main).toContainText('Run something when something happens.');
      await expect(main.getByRole('heading', { level: 2, name: 'No hooks yet' })).toBeVisible();
      await expect(main).toContainText(
        'A hook runs something when an event happens, for example sending a webhook when a run fails.',
      );
      await expect(main.getByRole('searchbox')).toHaveCount(0);
      // The header's New hook is the one primary; the state repeats it not (owner, 2026-12-15).
      await expect(headerCreate(page)).toHaveAccessibleName('New hook');
      await expect(headerCreate(page)).toContainClass('button-variant-primary');
      await expect(primaryButtons(page)).toHaveCount(0);

      await captureForDesignReview(page, { route: '/hooks', state: 'empty', source: SOURCE });
      await checkA11y(`hooks first use at ${width}px`);
    });

    test(`filtered to nothing keeps the filter row over a Clear filters state, at ${width} pixels`, async ({
      page,
      checkA11y,
    }) => {
      await resizeAndSettle(page, { width, height: 900 });
      await page.goto('/hooks?q=Slack&event=schedule.missed');
      const main = page.locator('main');

      await expect(
        main.getByRole('heading', { level: 2, name: 'No hooks match these filters' }),
      ).toBeVisible();
      await expect(main).toContainText(
        'No hook watches that event for Slack. Try another event or search.',
      );
      await expect(main.getByRole('searchbox', { name: 'Search hooks' })).toHaveValue('Slack');
      await expect(main.locator('li[data-hook]')).toHaveCount(0);
      const state = main.locator('.cinder-empty-state');
      await expect(state).toHaveAttribute('data-cinder-kind', 'filtered');
      await expect(state.getByRole('button')).toHaveCount(1);
      await expect(primaryButtons(page)).toHaveCount(0);

      await captureForDesignReview(page, { route: '/hooks', state: 'filtered', source: SOURCE });
      await checkA11y(`hooks filtered at ${width}px`);

      await state.getByRole('button', { name: 'Clear filters' }).click();
      await expect(page).toHaveURL(/\/hooks$/);
      await expect(main.locator('li[data-hook]')).toHaveCount(5);
    });

    test(`a read in progress keeps the header and shows placeholder rows, at ${width} pixels`, async ({
      page,
      checkA11y,
    }) => {
      await resizeAndSettle(page, { width, height: 900 });
      let release!: () => void;
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      await page.route(BUREAU_CALLS, async (route) => {
        if ((route.request().postData() ?? '').includes('"bureau.hooks.list"')) await held;
        await route.fallback();
      });
      await page.goto('/hooks');
      const main = page.locator('main');

      await expect(main.getByRole('heading', { level: 1, name: 'Hooks' })).toBeVisible();
      await expect(main).toContainText('Run something when something happens:');
      await expect(headerCreate(page)).not.toHaveAttribute('aria-disabled', 'true');
      await expect(main.locator('.cinder-skeleton-row')).not.toHaveCount(0);
      await expect(main.locator('li[data-hook]')).toHaveCount(0);

      await captureForDesignReview(page, { route: '/hooks', state: 'loading', source: SOURCE });
      await checkA11y(`hooks loading at ${width}px`);

      release();
      await expect(main.locator('li[data-hook]')).toHaveCount(5);
    });

    test(`a read that runs long says so after 10 s, and Cancel leaves Stopped loading hooks, at ${width} pixels`, async ({
      page,
    }) => {
      // The placeholders' timers are driven with the page's clock, never slept.
      await page.clock.install({ time: SAMPLE_NOW_MILLISECONDS - 1_000 });
      await page.clock.pauseAt(SAMPLE_NOW);
      await resizeAndSettle(page, { width, height: 900 });
      let release!: () => void;
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      await page.route(BUREAU_CALLS, async (route) => {
        if ((route.request().postData() ?? '').includes('"bureau.hooks.list"')) await held;
        await route.fallback().catch(() => undefined);
      });
      await page.goto('/hooks');
      const main = page.locator('main');
      await expect(main.getByRole('heading', { level: 1, name: 'Hooks' })).toBeVisible();

      await page.clock.runFor(300);
      await expect(main.locator('.cinder-skeleton-row').first()).toBeVisible();
      await expect(main).not.toContainText('Still loading.');
      await page.clock.runFor(10_000);
      await expect(main).toContainText('Still loading. This is taking longer than usual.');
      // A capture at a phone width waits on animation frames, which a paused clock never runs; the
      // read is still held, so the line stays.
      await page.clock.resume();
      await captureForDesignReview(page, {
        route: '/hooks',
        state: 'still loading',
        source: SOURCE,
      });

      await main.getByRole('button', { name: 'Cancel' }).click();
      await expect(
        main.getByRole('heading', { level: 2, name: 'Stopped loading hooks' }),
      ).toBeVisible();
      await captureForDesignReview(page, { route: '/hooks', state: 'stopped', source: SOURCE });
      release();
    });

    test(`a first load that failed is the error state under the header, with the plus inert, at ${width} pixels`, async ({
      page,
      checkA11y,
      pageErrors,
    }) => {
      await resizeAndSettle(page, { width, height: 900 });
      pageErrors.expectEvery({
        pattern: loggedFailedResponse(500, BUREAU_LOGGED),
        reason: 'the test answers the hooks list with a 500',
      });
      await answerList(page, { status: 500 });
      await page.goto('/hooks');
      const main = page.locator('main');

      await expect(
        main.getByRole('heading', { level: 2, name: 'Couldn’t load hooks' }),
      ).toBeVisible();
      await expect(main.getByRole('heading', { level: 1, name: 'Hooks' })).toBeVisible();
      await expect(main).toContainText(/\(500\)/);
      await expect(primaryButtons(page)).toHaveCount(1);
      await expect(primaryButtons(page).first()).toHaveText('Try again');
      await expect(main.getByRole('link', { name: 'Open Health' })).toBeVisible();
      await expect(headerCreate(page)).toHaveAttribute('aria-disabled', 'true');
      await expect(main.locator('li[data-hook]')).toHaveCount(0);

      await captureForDesignReview(page, { route: '/hooks', state: 'error', source: SOURCE });
      await checkA11y(`hooks failed first load at ${width}px`);

      await page.unroute(BUREAU_CALLS);
      await primaryButtons(page).first().click();
      await expect(main.locator('li[data-hook]')).toHaveCount(5);
    });

    test(`a refresh that failed over hooks on screen keeps them under a banner, with the switches held, at ${width} pixels`, async ({
      page,
      checkA11y,
      pageErrors,
    }) => {
      await resizeAndSettle(page, { width, height: 900 });
      pageErrors.expectEvery({
        pattern: loggedFailedResponse(500, BUREAU_LOGGED),
        reason: 'the test answers the hooks list with a 500 once the page holds it',
      });
      await page.goto('/hooks');
      const main = page.locator('main');
      await expect(main.locator('li[data-hook]')).toHaveCount(5);

      // The read keeps failing until Try again is pressed, so the banner's own countdown cannot
      // recover it and remove the button under the click.
      let pressed: () => Promise<boolean> = async () => false;
      await answerList(page, { status: 500 }, () => pressed());
      // The person comes back to the tab, which reads the list again.
      await page.evaluate(() => window.dispatchEvent(new Event('visibilitychange')));
      const banner = main.getByRole('region', { name: 'Refresh problem' });
      await expect(banner).toBeVisible();
      await expect(banner).toContainText('Showing what loaded as of');
      await expect(banner.getByRole('button', { name: 'Try again' })).toBeVisible();
      pressed = await pressRecorder(page, 'Try again');
      await expect(banner.getByRole('button', { name: /dismiss/i })).toHaveCount(0);
      // The rows stay at full contrast, links stay live, and what changes something is held.
      await expect(main.locator('li[data-hook]')).toHaveCount(5);
      await expect(main.locator('li[data-hook]').first()).toHaveCSS('opacity', '1');
      await expect(main.locator('li[data-hook]').first().getByRole('switch')).toHaveAttribute(
        'aria-disabled',
        'true',
      );
      await expect(headerCreate(page)).toHaveAttribute('aria-disabled', 'true');
      await expect(main.getByRole('searchbox', { name: 'Search hooks' })).toBeEnabled();

      await captureForDesignReview(page, {
        route: '/hooks',
        state: 'refresh-failed',
        source: SOURCE,
      });
      await checkA11y(`hooks failed refresh at ${width}px`);

      await banner.getByRole('button', { name: 'Try again' }).click();
      await expect(banner).toHaveCount(0);
    });

    test(`offline Hooks keeps its filters and links live while writes are held, at ${width} pixels`, async ({
      page,
      context,
      pageErrors,
    }) => {
      await resizeAndSettle(page, { width, height: 900 });
      await page.goto('/hooks');
      const main = page.locator('main');
      const rows = main.locator('li[data-hook]');
      await expect(rows).toHaveCount(5);

      await goOffline(context, pageErrors);
      try {
        await page.evaluate(() => {
          window.dispatchEvent(new Event('offline'));
          window.dispatchEvent(new Event('visibilitychange'));
        });
        await expect(page.getByRole('region', { name: 'Connection problem' })).toBeVisible();
        const create = headerCreate(page);
        const firstSwitch = rows.first().getByRole('switch');
        await expect(create).toHaveAttribute('aria-disabled', 'true');
        await expect(firstSwitch).toHaveAttribute('aria-disabled', 'true');
        await expect(firstSwitch).toHaveAccessibleDescription('Off until it’s back');
        await create.focus();
        await expect(create).toBeFocused();
        await expect(rows).toHaveCount(5);
        await expect(rows.first().getByRole('link').first()).toHaveAttribute('href', /^\/hooks\//);
        await expect(main.getByRole('searchbox', { name: 'Search hooks' })).toBeEnabled();
        await captureForDesignReview(page, {
          route: '/hooks',
          state: 'offline with held writes',
          source: SOURCE,
        });
      } finally {
        await context.setOffline(false);
      }
    });

    test(`a hook that gave up sorts first and reads Gave up in red, at ${width} pixels`, async ({
      page,
      checkA11y,
    }) => {
      await resizeAndSettle(page, { width, height: 900 });
      const quiet = listedHook({
        id: 'hook-quiet',
        name: 'Tell me when a schedule misses',
        events: ['schedule.missed'],
        action: { type: 'notify', title: null },
        lastDelivery: {
          id: 'delivery-quiet',
          kind: 'schedule.missed',
          test: false,
          status: 'delivered',
          lastAttempt: null,
          createdAt: Date.UTC(2026, 10, 2, 15),
          updatedAt: Date.UTC(2026, 10, 2, 15),
        },
      });
      const gaveUp = listedHook({
        id: 'hook-gave-up',
        lastDelivery: {
          id: 'delivery-gave-up',
          kind: 'schedule.failed',
          test: false,
          status: 'exhausted',
          lastAttempt: {
            number: 5,
            startedAt: Date.UTC(2026, 9, 30, 15),
            finishedAt: Date.UTC(2026, 9, 30, 15),
            outcome: 'response',
            status: 410,
            error: null,
          },
          createdAt: Date.UTC(2026, 9, 30, 15),
          updatedAt: Date.UTC(2026, 9, 30, 15),
        },
      });
      await answerList(page, [quiet, gaveUp]);
      await page.goto('/hooks');
      const main = page.locator('main');

      const rows = main.locator('li[data-hook]');
      await expect(rows).toHaveCount(2);
      await expect(rows.first()).toHaveAttribute('data-hook', 'hook-gave-up');
      await expect(rows.first().locator('[data-status-word="Gave up"]')).toBeVisible();
      // Line one's status word says Gave up; line two adds only how many tries it made.
      await expect(rows.first()).toContainText(
        'After 5 tries When a run fails, send a webhook to events.pagerduty.com',
      );

      // Gave up is said once, by the status word, and never again on line two.
      const gaveUpText = await rows.first().innerText();
      expect(gaveUpText.match(/Gave up/g)).toHaveLength(1);

      await captureForDesignReview(page, { route: '/hooks', state: 'gave up', source: SOURCE });
      await checkA11y(`hooks with a hook that gave up at ${width}px`);
    });

    test(`a delivery being retried reads Retrying and says when the next try is, at ${width} pixels (84j)`, async ({
      page,
      checkA11y,
    }) => {
      await page.clock.setFixedTime(SAMPLE_NOW);
      await resizeAndSettle(page, { width, height: 900 });
      const retrying = listedHook({
        id: 'hook-retrying',
        lastDelivery: {
          id: 'delivery-retrying',
          kind: 'schedule.failed',
          test: false,
          status: 'pending',
          lastAttempt: {
            number: 2,
            startedAt: SAMPLE_NOW_MILLISECONDS - 60_000,
            finishedAt: SAMPLE_NOW_MILLISECONDS - 59_000,
            outcome: 'response',
            status: 503,
            error: null,
          },
          nextAttemptAt: SAMPLE_NOW_MILLISECONDS + 4 * 60_000,
          createdAt: SAMPLE_NOW_MILLISECONDS - 120_000,
          updatedAt: SAMPLE_NOW_MILLISECONDS - 59_000,
        },
      });
      await answerList(page, [retrying]);
      await page.goto('/hooks');
      const row = page.locator('main li[data-hook="hook-retrying"]');

      await expect(row.locator('[data-status-word="Retrying"]')).toBeVisible();
      // Line two leads with when the next try is, then the sentence; Retrying is not repeated.
      await expect(row).toContainText(
        'Next try in 4 minutes When a run fails, send a webhook to events.pagerduty.com',
      );
      const retryingText = await row.innerText();
      expect(retryingText.match(/Retrying/g)).toHaveLength(1);

      await captureForDesignReview(page, { route: '/hooks', state: 'retrying', source: SOURCE });
      await checkA11y(`hooks with a delivery being retried at ${width}px`);
    });

    if (CAPTURING) {
      test(`/agents/:agent/hooks: an active delivered hook names its approved-review event at ${width} pixels (38t)`, async ({
        page,
      }) => {
        await page.clock.setFixedTime(SAMPLE_NOW);
        await resizeAndSettle(page, { width, height: 900 });
        await answerList(page, [
          listedHook({
            id: 'hook-delivered',
            name: 'Refund audit',
            events: ['review.approved'],
            action: { type: 'webhook', url: 'https://audit.example.com/refunds' },
            scope: { kind: 'agent', id: HOOK_AGENT },
            lastDelivery: {
              id: 'delivery-delivered',
              kind: 'review.approved',
              test: false,
              status: 'delivered',
              lastAttempt: null,
              createdAt: Date.UTC(2026, 10, 2, 16, 33),
              updatedAt: Date.UTC(2026, 10, 2, 16, 33),
            },
          }),
        ]);
        await page.goto(`/agents/${encodeURIComponent(HOOK_AGENT)}/hooks`);
        const row = page.locator('li[data-hook="hook-delivered"]');

        await expect(
          page.getByText('This is the Hooks list filtered to this agent.', { exact: false }),
        ).toBeVisible();
        await expect(row.locator('[data-status-word="Delivered"]')).toBeVisible();
        await expect(row.getByRole('switch')).toHaveAttribute('aria-checked', 'true');
        await expect(row.locator('.ib-hooks__event')).toHaveText('review.approved');
        await expect(row).toContainText(
          'When a review is approved, send a webhook to audit.example.com only for Tool runner',
        );
        // The sentence starts beside the event it explains, never on the line below it.
        const drop = await row.evaluate((element) => {
          const event = element.querySelector('.ib-hooks__event');
          const sentence = element.querySelector('.ib-row-facts__fact')?.getClientRects()[0];
          if (event === null || sentence === undefined) throw new Error('The row lost its line.');
          return sentence.top - event.getBoundingClientRect().bottom;
        });
        expect(drop).toBeLessThan(0);
        // A phone says the time beside the status, not on the name's line.
        await expect(
          row.locator(
            width < 640 ? '.cinder-status-dot__qualifier' : '.cinder-stacked-list-item__time',
          ),
        ).toContainText('10:33\u00a0AM');
        await captureForDesignReview(page, {
          route: '/agents/:agent/hooks',
          state: '38t delivered active hook',
          source: SOURCE,
        });
      });
    }

    if (CAPTURING) {
      test(`a start-workflow target the Bureau cannot load reads Can't load, at ${width} pixels`, async ({
        page,
      }) => {
        await resizeAndSettle(page, { width, height: 900 });
        await answerList(page, [
          listedHook({
            name: 'Start Weekly cleanup after a run fails',
            events: ['run.error'],
            action: { type: 'start-workflow', workflowId: 'weekly-cleanup' },
            problems: [{ code: 'workflow-unavailable' }],
            updatedAt: Date.UTC(2026, 9, 24, 20),
          }),
        ]);
        await page.goto('/hooks');
        const row = page.locator('li[data-hook="hook-stub"]');

        await expect(row.locator('[data-status-word]')).toHaveAttribute(
          'data-status-word',
          'Can’t load',
        );
        await expect(row).toContainText('When a run fails, start the Weekly cleanup workflow');
        await captureForDesignReview(page, {
          route: '/hooks',
          state: 'workflow-unavailable',
          source: SOURCE,
        });
      });
    }
  }

  test('/hooks and /hooks/:hook show a long webhook address by its host, whole in its tooltip, and the full value in the editor', async ({
    page,
  }) => {
    const token = 't'.repeat(300);
    const url = `https://events.example.com/v2/enqueue?token=${token}`;
    const hook = listedHook({
      id: 'hook-long',
      name: 'Send a webhook to a very long address',
      action: { type: 'webhook', url },
      events: ['schedule.failed'],
    });
    await answerList(page, [hook]);
    await answerHook(page, hook);

    for (const width of [1280, 320, 375] as const) {
      await resizeAndSettle(page, { width, height: 900 });
      await page.goto('/hooks');
      const row = page.locator('main li[data-hook="hook-long"]');
      const lineTwo = row.locator('.ib-hooks__line');

      await expect(row).toBeVisible();
      await expect(lineTwo).toContainText('send a webhook to events.example.com');
      await expect(lineTwo).not.toContainText('/v2/enqueue');
      await expect(lineTwo).not.toContainText(token);
      // The whole line is on screen, on the page's own edge under the count.
      const fit = await row.evaluate((element) => {
        const line = element.querySelector('.ib-hooks__line')!;
        const heading = document.querySelector('main h1')!.getBoundingClientRect();
        const title = element
          .querySelector('.cinder-stacked-list-item__title')!
          .getBoundingClientRect();
        const count = document
          .querySelector('[data-testid="hooks-count"]')!
          .getBoundingClientRect();
        return {
          cut: line.scrollHeight > line.clientHeight + 1,
          scrollHeight: line.scrollHeight,
          clientHeight: line.clientHeight,
          display: getComputedStyle(line).display,
          overflow: getComputedStyle(line).overflowY,
          titleInset: title.left - heading.left,
          countInset: count.left - heading.left,
        };
      });
      expect(fit.cut, `at ${width}px ${JSON.stringify(fit)}`).toBe(false);
      // A wide row leads with its status column, so its title is not on the page's edge.
      if (width < 640) {
        expect(Math.abs(fit.titleInset)).toBeLessThanOrEqual(1);
        expect(Math.abs(fit.countInset)).toBeLessThanOrEqual(1);
      }
      // A linked row owns the native tooltip: its full title and the hook's whole address (COR-2227).
      await row.hover();
      expect(await row.getAttribute('title')).toContain(url);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
        width,
      );
    }

    await captureForDesignReview(page, { route: '/hooks', state: 'long address', source: SOURCE });

    const row = page.locator('main li[data-hook="hook-long"]');
    await row.getByRole('link', { name: 'Send a webhook to a very long address' }).click();
    const then = page.getByTestId('hook-step-summary-then');
    await then.getByRole('button', { name: 'Edit', exact: true }).click();
    const urlField = page.getByLabel('URL');
    await expect(urlField).toHaveValue(url);
    // The field wraps the address, so none of it is scrolled out of sight.
    expect(
      await urlField.evaluate(
        (field) =>
          field.scrollWidth <= field.clientWidth && field.scrollHeight <= field.clientHeight + 1,
      ),
    ).toBe(true);
    // Browser-native title bubbles cannot be captured. Its title is asserted above; this witness
    // instead records the editor's unredacted field at both supported phone widths.
    await captureForDesignReview(page, {
      route: '/hooks/:hook',
      state: 'long address editor',
      source: SOURCE,
    });
  });
});
