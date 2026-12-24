/** The Workflows list at the sample clock, including captioned states outside the sample world. */
import type { Page } from '@playwright/test';

import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import { SAMPLE_NOW, SAMPLE_TIME_ZONE } from '~/fixtures/sample-now.ts';
import { designReviewCaptureDirectory } from '~/scripts/environment-configuration.ts';
import type { WorkflowFileListing, WorkflowRunCounts } from '~/src/lib/workflow-files.ts';
import { assertedWidths } from './asserted-widths.ts';
import { isBureauCall, rewriteBureauAnswer } from './bureau-answer-support.ts';
import { connectProviderWithModels } from './chat-states-support.ts';
import { captureForDesignReview } from './design-review-capture.ts';
import { E2E_SHOWCASE_URL } from './e2e-constants.ts';
import { expect, goOffline, test } from './fixtures.ts';
import { readBoxes } from './read-boxes.ts';

test.use({ baseURL: E2E_SHOWCASE_URL, timezoneId: SAMPLE_TIME_ZONE });

const SOURCE = 'workflows-list-states.spec.ts';
/**
 * What a row says (a code workflow's run counts, Running, Waiting on you and Waiting, and the first
 * use without a provider) is read in-process by `workflow-list.test.ts` and
 * `workflow-presentation.test.ts`, so those cases run only while the design review captures. Every
 * night the browser keeps the list at 1280 (the offline list and its geometry, the first use with a
 * provider and its journey to a chat, the slow read) and the cases that measure or navigate.
 */
const CAPTURING = designReviewCaptureDirectory() !== undefined;
const LIST_METHOD = 'bureau.workflows.list';
const HOST_REQUESTS = /\/(v1|bureau|api)\/|\/jsonrpc$/;
const row = (page: Page, name: string) => page.locator(`[data-workflow="${name}"]`);
const internal = (page: Page) => page.getByTestId('internal-workflows-action');
const newWorkflow = (page: Page) => page.locator('main a.cinder-page-header__create');
const ask = (page: Page) =>
  page.getByRole('link', { name: 'Ask an agent to write one', exact: true });

async function openWorkflows(page: Page, width: number): Promise<void> {
  await page.clock.setFixedTime(SAMPLE_NOW);
  await resizeAndSettle(page, { width, height: 900 });
  await page.goto('/workflows');
  await expect(page.getByRole('heading', { level: 1, name: 'Workflows' })).toBeVisible();
}

async function emptyFiles(page: Page): Promise<void> {
  await rewriteBureauAnswer(page, LIST_METHOD, (result) => ({
    ...result,
    workflows: [],
    nextOffset: null,
  }));
}

/** Makes independently configured schedules absent while a workflow-list state is exercised. */
async function emptySchedules(page: Page): Promise<void> {
  await page.route(isBureauCall, async (route) => {
    const body = route.request().postDataJSON() as { method?: string; id?: unknown };
    if (body.method !== 'weft.schedules.list') {
      await route.fallback();
      return;
    }
    await route.fulfill({
      json: { jsonrpc: '2.0', id: body.id, result: { items: [], total: 0, offset: 0, limit: 50 } },
    });
  });
}

async function releaseRun(
  page: Page,
  status: 'running' | 'suspended',
  waitingForSignal: string | null,
): Promise<void> {
  await rewriteBureauAnswer(page, LIST_METHOD, (result) => {
    const workflows = result['workflows'] as WorkflowFileListing[];
    return {
      ...result,
      workflows: workflows.map((workflow) => {
        if (workflow.id !== 'release-notes') return workflow;
        const runs: WorkflowRunCounts = {
          total: 2,
          active: 1,
          last24Hours: 1,
          lastRunAt: '2026-11-02T10:45:00-06:00',
          last: { status, failedStep: null },
          current: {
            startedAt: '2026-11-02T10:00:00-06:00',
            status,
            step: 2,
            totalSteps: 4,
            waitingForSignal,
          },
        };
        return { ...workflow, runs };
      }),
    };
  });
}

if (CAPTURING) {
  test('/workflows captions code workflow activity as one punctuated sentence (W76)', async ({
    page,
  }) => {
    await rewriteBureauAnswer(page, 'weft.workflows.definitions.list', (result) => ({
      ...result,
      definitions: [
        ...(result['definitions'] as readonly unknown[]),
        {
          name: 'captioned-code-workflow',
          origin: 'code',
          state: 'ready',
          lastFailureCategory: null,
          revision: null,
          workflowVersion: null,
          description: null,
          tags: null,
          signals: null,
          updates: null,
          queries: null,
        },
      ],
    }));
    await page.route(isBureauCall, async (route) => {
      const request = route.request().postDataJSON() as {
        method?: string;
        params?: { type?: string; status?: string[]; createdAt?: { gte: number } };
      };
      if (
        request.method !== 'weft.workflows.list' ||
        request.params?.type !== 'captioned-code-workflow'
      ) {
        await route.fallback();
        return;
      }
      const response = await route.fetch();
      const answer = (await response.json()) as { result?: Record<string, unknown> };
      const isRunning = request.params.status?.join(',') === 'running';
      const startsAtMidnight =
        request.params.createdAt?.gte === Date.parse('2026-11-02T00:00:00-06:00');
      await route.fulfill({
        response,
        json: {
          ...answer,
          result: {
            ...answer.result,
            items: [{ createdAt: Date.parse('2026-11-02T10:44:00-06:00') }],
            total: isRunning || startsAtMidnight ? 1 : 2,
          },
        },
      });
    });
    await openWorkflows(page, 1280);
    const code = row(page, 'captioned-code-workflow');
    await expect(code.locator('.cinder-stacked-list-item__meta')).toHaveText(
      '1 run today 1 running last 2m ago',
    );
    await expect(code.getByTestId('workflow-last-run')).toHaveCount(0);
    await captureForDesignReview(page, {
      route: '/workflows',
      state: 'captioned code workflow activity',
      source: SOURCE,
    });
  });
}

test('/workflows replaces an unreadable first list with recovery, not controls (61d)', async ({
  page,
  pageErrors,
}) => {
  pageErrors.expectEvery({
    pattern: /net::ERR_CONNECTION_REFUSED/,
    reason: 'the test holds the host unavailable while it captures the first-read recovery',
  });
  // The shell has to establish the caller before the host stops answering. Navigating straight to
  // Workflows after the route is held would prevent that bootstrap and never reach the list read.
  await page.clock.setFixedTime(SAMPLE_NOW);
  await resizeAndSettle(page, { width: 1280, height: 900 });
  await page.goto('/chats/new');
  await expect(page.locator('[data-view="chat"]')).toBeVisible();
  await page.route(HOST_REQUESTS, (route) => route.abort('connectionrefused'));
  await page.getByRole('link', { name: 'Workflows' }).first().click();
  await expect(page.getByRole('heading', { level: 1, name: 'Workflows' })).toBeVisible();
  const main = page.locator('main');
  const recovery = main.getByRole('alert');
  await expect(recovery.getByRole('heading', { level: 2 })).toHaveText("Couldn't load workflows");
  await expect(recovery).toContainText(
    "Interborough didn't answer, so nothing changed. Your workflow files are safe. New workflow is off until it answers.",
  );
  await expect(recovery.getByRole('button', { name: 'Try again' })).toBeVisible();
  await expect(recovery).toContainText(/Retrying in \d s \(attempt \d of 8\)\./);
  await expect(newWorkflow(page)).toHaveAttribute('aria-disabled', 'true');
  await expect(main.locator('.cinder-filter-bar')).toHaveCount(0);
  await expect(internal(page)).toHaveCount(0);
  await expect(page.getByRole('region', { name: 'Connection problem' })).toHaveCount(0);
  await captureForDesignReview(page, {
    route: '/workflows',
    state: 'error nothing to show',
    source: SOURCE,
  });
});

for (const width of assertedWidths([1280, 768, 375] as const)) {
  test(`/workflows retains the sample list and its facts offline at ${width}px (11a, 11b, 60e, 60f, 60h, 61g)`, async ({
    page,
    context,
    pageErrors,
  }) => {
    await openWorkflows(page, width);
    const notes = row(page, 'release-notes');
    const refund = row(page, 'order-refund');
    const triage = row(page, 'triage-inbox');
    const rows = page.locator('[data-workflow]');
    await expect(rows).toHaveCount(3);
    expect(
      await rows.evaluateAll((entries) =>
        entries.map((entry) => entry.getAttribute('data-workflow')),
      ),
    ).toEqual(['release-notes', 'order-refund', 'triage-inbox']);
    // The title "Release notes" already says the identifier, so the row does not repeat it.
    await expect(notes.getByTestId('workflow-identifier')).toHaveCount(0);
    await expect(notes.getByTestId('workflow-last-run')).toHaveText('Oct 30');
    await expect(notes).toHaveAttribute('data-status', 'Failed');
    await expect(notes).toContainText('stopped at step 2');
    await expect(notes.getByTestId('workflow-run-counts')).toHaveText('1 run');
    const bounds = await notes.boundingBox();
    expect(bounds?.width).toBeLessThanOrEqual(Math.min(width, 1152));
    // This sample file declares no title, so its identifier in words is the name of the link.
    await expect(refund.getByRole('link', { name: 'Order refund', exact: true })).toBeVisible();
    await expect(refund).toHaveAttribute('data-status', 'Can’t load');
    await expect(refund.getByTestId('workflow-problem')).toHaveText(
      'order-refund.json, line 12: expected a comma.',
    );
    await expect(triage).toHaveAttribute('data-status', 'Paused');
    await expect(triage.getByTestId('workflow-last-run')).toHaveText('Oct 24');
    await expect(triage.getByTestId('workflow-run-counts')).toHaveText('2 runs');
    await expect(triage).toContainText('last run done');
    await captureForDesignReview(page, {
      route: '/workflows',
      state: 'workflow facts',
      source: SOURCE,
    });

    await goOffline(context, pageErrors);
    try {
      await page.evaluate(() => window.dispatchEvent(new Event('offline')));
      await expect(page.getByRole('region', { name: 'Connection problem' })).toContainText(
        'You’re offline.',
      );
      await expect(newWorkflow(page)).toHaveAttribute('aria-disabled', 'true');
      await expect(notes.getByRole('link')).toHaveAttribute('href', '/workflows/release-notes');
      await expect(refund).toHaveAttribute('data-status', 'Can’t load');
      await expect(triage).toHaveAttribute('data-status', 'Paused');
      await captureForDesignReview(page, {
        route: '/workflows',
        state: 'offline with old data',
        source: SOURCE,
      });
    } finally {
      await context.setOffline(false);
    }
  });

  for (const [status, signal, words] of [
    ['running', null, 'Running, step 2 of 4'],
    ['suspended', null, 'Waiting on you'],
    ['suspended', 'release-ready', 'Waiting'],
  ] as const) {
    if (CAPTURING) {
      test(`/workflows: ${words} at ${width}px (61j, 61k, W76)`, async ({ page }) => {
        await releaseRun(page, status, signal);
        await openWorkflows(page, width);
        const notes = row(page, 'release-notes');
        await expect(notes.getByText(words, { exact: true })).toBeVisible();
        await expect(notes).not.toHaveAttribute('data-status', /.+/);
        await expect(notes.getByTestId('workflow-last-run')).toHaveText('Started 10:00\u00a0AM');
        await expect(notes.getByTestId('workflow-run-counts')).toHaveText('2 runs');
        await captureForDesignReview(page, { route: '/workflows', state: words, source: SOURCE });
      });
    }
  }

  for (const connected of [false, true]) {
    if (CAPTURING || connected) {
      test(`/workflows first use with ${connected ? 'a provider and /chats/new' : 'no provider'} at ${width}px (12i, 12j, 60v)`, async ({
        page,
      }) => {
        await emptyFiles(page);
        if (connected) {
          await connectProviderWithModels(page);
        } else {
          await rewriteBureauAnswer(page, 'weft.workflows.definitions.list', () => ({
            definitions: [],
          }));
        }
        await openWorkflows(page, width);
        await expect(page.getByRole('heading', { name: 'No workflows yet' })).toBeVisible();
        const empty = page.getByTestId('workflows-empty');
        await expect(empty.getByTestId('workflows-file-hint')).toHaveText(/Or add a file to .+\./);
        // Ask an agent alone: the header's New workflow is the one primary (owner, 2026-12-15).
        await expect(empty.locator('.cinder-empty-state-action > a')).toHaveCount(1);
        await captureForDesignReview(page, {
          route: '/workflows',
          state: connected ? 'first use with a provider' : 'first use without a provider',
          source: SOURCE,
        });
        if (!connected) {
          await expect(internal(page)).toHaveCount(0);
          await expect(ask(page)).toHaveAttribute('aria-disabled', 'true');
          await expect(page.getByRole('link', { name: 'Connect a provider' })).toHaveAttribute(
            'href',
            '/settings/models',
          );
        } else {
          await expect(internal(page)).toBeVisible();
          await expect(ask(page)).toBeEnabled();
          const askIcon = ask(page).locator('.cinder-button__icon > svg');
          await expect(askIcon).toBeVisible();
          const geometry = await askIcon.evaluate((icon) => {
            const action = icon.closest('a');
            const slot = icon.parentElement;
            if (action === null || slot === null) return null;
            const walker = document.createTreeWalker(action, NodeFilter.SHOW_TEXT);
            let label: Node | null;
            while ((label = walker.nextNode()) !== null)
              if (label.textContent?.trim() === 'Ask an agent to write one') {
                const range = document.createRange();
                range.selectNode(label);
                const labelBox = range.getBoundingClientRect();
                const iconBox = icon.getBoundingClientRect();
                return {
                  icon: { left: iconBox.left, right: iconBox.right, width: iconBox.width },
                  label: { left: labelBox.left, right: labelBox.right, width: labelBox.width },
                  leadingSlot: slot.classList.contains('cinder-button__icon'),
                };
              }
            return null;
          });
          if (geometry === null) throw new Error('Expected the Ask action icon and visible label.');
          expect(geometry.leadingSlot).toBe(true);
          expect(geometry.icon.width).toBeGreaterThan(0);
          expect(geometry.label.width).toBeGreaterThan(0);
          if (geometry.icon.right >= geometry.label.left)
            throw new Error(
              `Expected the Ask glyph before its label; icon ${JSON.stringify(geometry.icon)}, label ${JSON.stringify(geometry.label)}.`,
            );
        }
        if (connected) {
          await ask(page).click();
          await expect(page.getByRole('heading', { level: 1 })).toHaveText(
            'What should Workflow author do?',
          );
          await expect(page.getByRole('textbox', { name: 'Message' })).toHaveText(
            'Help me build a workflow that ',
          );
          await captureForDesignReview(page, {
            route: '/chats/new',
            state: 'workflow author from the Workflows list',
            source: SOURCE,
          });
        }
      });
    }
  }

  test(`/workflows delays the real list layout, then offers slow-load Cancel at ${width}px (61a, 61b)`, async ({
    page,
  }) => {
    await page.clock.install({ time: Date.parse(SAMPLE_NOW) - 1_000 });
    await page.clock.pauseAt(Date.parse(SAMPLE_NOW));
    await resizeAndSettle(page, { width, height: 900 });
    const answer = Promise.withResolvers<void>();
    await page.route('**/jsonrpc', async (route) => {
      if (route.request().postDataJSON()?.method === LIST_METHOD) await answer.promise;
      await route.fallback().catch(() => undefined);
    });
    const main = page.locator('main');
    try {
      await page.goto('/workflows');
      await expect(main.getByRole('heading', { level: 1, name: 'Workflows' })).toBeVisible();
      await expect(newWorkflow(page)).toBeEnabled();
      await expect(main.locator('.cinder-skeleton-row')).toHaveCount(0);

      await page.clock.runFor(300);
      await expect(main.locator('.cinder-skeleton-row')).toHaveCount(3);
      await expect(main.locator('.cinder-skeleton-status-bar')).toHaveCount(3);
      await expect(main.locator('.cinder-skeleton-title-bar')).toHaveCount(3);
      await expect(main.locator('.cinder-skeleton-meta-bar')).toHaveCount(3);
      await expect(main.locator('.cinder-skeleton-time-bar')).toHaveCount(3);
      await expect(main.getByRole('button', { name: /Starts/ })).toBeVisible();

      await page.clock.runFor(10_000);
      const status = main.locator('.cinder-skeleton-status');
      await expect(status).toContainText(/^Still loading/);
      await expect(status.getByRole('button', { name: 'Cancel' })).toContainClass(
        'button-variant-ghost',
      );
      await expect(main.locator('[role="alert"]')).toHaveCount(0);

      await page.clock.resume();
      await captureForDesignReview(page, {
        route: '/workflows',
        state: 'slow loading',
        source: SOURCE,
      });
      await status.getByRole('button', { name: 'Cancel' }).click();
      await expect(
        main.getByRole('heading', { level: 2, name: 'Loading workflows stopped' }),
      ).toBeVisible();
      const retry = main.getByRole('button', { name: 'Try again' });
      answer.resolve();
      await retry.click();
      await expect(row(page, 'release-notes')).toBeVisible();
    } finally {
      answer.resolve();
      await page.clock.resume().catch(() => undefined);
    }
  });
}

test('/workflows wraps the Order refund comma diagnostic onto a second line on a phone (61h)', async ({
  page,
}) => {
  await openWorkflows(page, 320);
  const refund = row(page, 'order-refund');
  const problem = refund.getByTestId('workflow-problem');
  await expect(problem).toHaveText('order-refund.json, line 12: expected a comma.');
  const metrics = await problem.evaluate((element) => {
    // On a phone this meta flows inline after the status, so line two is the box to measure.
    const line = element.closest('.cinder-stacked-list-item__line-two');
    if (line === null) throw new Error('Expected the diagnostic in Cinder’s second line.');
    return {
      clientWidth: line.clientWidth,
      scrollWidth: line.scrollWidth,
      // An inline element has one client rect for each line it is drawn on.
      lines: new Set(Array.from(element.getClientRects(), (box) => Math.round(box.top))).size,
    };
  });
  // On a phone the diagnostic reads whole instead of ending in a stub: it wraps onto a second line
  // when it does not fit on the first, and is never cut.
  expect(metrics.clientWidth).toBeGreaterThan(0);
  expect(metrics.scrollWidth).toBeLessThanOrEqual(metrics.clientWidth);
  expect(metrics.lines).toBeGreaterThanOrEqual(1);
  expect(metrics.lines).toBeLessThanOrEqual(2);
  await captureForDesignReview(page, {
    route: '/workflows',
    state: 'long invalid workflow diagnostic',
    source: SOURCE,
  });
});

test('/workflows: independently scheduled workflows enter Starts results (60c)', async ({
  page,
}) => {
  await rewriteBureauAnswer(page, LIST_METHOD, (result) => ({
    ...result,
    workflows: (result['workflows'] as WorkflowFileListing[]).map((workflow) => ({
      ...workflow,
      trigger: { kind: 'signal', name: 'only-schedule-starts-this' },
    })),
  }));
  await openWorkflows(page, 1280);
  const main = page.locator('main');
  await main.getByRole('button', { name: 'Starts' }).click();
  await page.getByRole('radio', { name: 'On a schedule' }).click();
  await expect(row(page, 'release-notes')).toBeVisible();
});

test('/workflows: unfiltered desktop filters expose the real statuses, Starts, and search (60c)', async ({
  page,
}) => {
  await openWorkflows(page, 1280);
  const main = page.locator('main');
  const rows = page.locator('[data-workflow]');
  await expect(rows).toHaveCount(3);
  await expect(main.getByRole('radio', { name: /^All\b.*3$/ })).toBeVisible();
  await expect(main.getByRole('radio', { name: /^Paused\b.*1$/ })).toBeVisible();
  await expect(main.getByRole('radio', { name: /^Problems\b.*1$/ })).toBeVisible();
  await expect(main.getByRole('button', { name: 'Starts', exact: true })).toBeVisible();
  await expect(main.getByRole('searchbox', { name: 'Search workflows' })).toBeVisible();
  await captureForDesignReview(page, {
    route: '/workflows',
    state: 'unfiltered desktop filters',
    source: SOURCE,
  });
});

test('/workflows: Starts stays visible and removable when no workflows match (60c, 60x)', async ({
  page,
}) => {
  await emptySchedules(page);
  await rewriteBureauAnswer(page, LIST_METHOD, (result) => ({
    ...result,
    workflows: (result['workflows'] as WorkflowFileListing[]).map((workflow) => ({
      ...workflow,
      trigger: { kind: 'signal', name: 'only-manual-starts' },
    })),
  }));
  const touch = await page.context().newCDPSession(page);
  await touch.send('Emulation.setTouchEmulationEnabled', { enabled: true });
  await openWorkflows(page, 320);
  const main = page.locator('main');
  await main.getByRole('button', { name: 'Filter' }).click();
  await main.locator('.cinder-filter-bar__menu-row').filter({ hasText: 'Starts' }).click();
  await page.getByRole('radio', { name: 'On a schedule' }).click();
  await expect(
    main.getByRole('heading', { level: 2, name: 'No workflows match these filters' }),
  ).toBeVisible();
  // Starts is the only filter, so the description names the schedule (row 60y).
  await expect(
    main.getByText('None of your workflows start on a schedule. Try another filter.'),
  ).toBeVisible();
  await expect(main.locator('.cinder-filter-bar__segments-select')).toContainText('Status: All 0');
  const applied = main.getByRole('button', { name: 'Starts: On a schedule', exact: true });
  const remove = main.getByRole('button', { name: 'Remove filter: Starts: On a schedule' });
  await expect(applied).toBeVisible();
  await expect(remove).toBeVisible();
  const { statusBox, appliedBox, removeBox } = await readBoxes(page, {
    statusBox: main.locator('.cinder-filter-bar__segments-select'),
    appliedBox: applied,
    removeBox: remove,
  });
  expect(appliedBox.y).toBeGreaterThan(statusBox.y);
  expect(appliedBox.x).toBeGreaterThanOrEqual(0);
  expect(appliedBox.x + appliedBox.width).toBeLessThanOrEqual(320);
  expect(removeBox.x).toBeGreaterThanOrEqual(0);
  expect(removeBox.x + removeBox.width).toBeLessThanOrEqual(320);
  const contactOwners = await remove.evaluate(
    (removeButton, { appliedBox, removeBox }) => {
      const trigger = removeButton
        .closest('.cinder-filter-bar__chip')
        ?.querySelector<HTMLButtonElement>('button.cinder-filter-bar__chip-trigger');
      const buttonAt = (x: number, y: number) => document.elementFromPoint(x, y)?.closest('button');
      const removeCenterY = removeBox.y + removeBox.height / 2;
      return {
        coarse: window.matchMedia('(any-pointer: coarse)').matches,
        // Stay inside the painted trigger after Chromium rounds fractional device pixels.
        triggerTrailingEdge:
          buttonAt(appliedBox.x + appliedBox.width - 1.5, appliedBox.y + appliedBox.height / 2) ===
          trigger,
        removeNearEdge: buttonAt(removeBox.x + 0.5, removeCenterY) === removeButton,
        removeOuterEdge: buttonAt(removeBox.x + 43.5, removeCenterY) === removeButton,
        removeTop: buttonAt(removeBox.x + 1, removeCenterY - 21.5) === removeButton,
        removeBottom: buttonAt(removeBox.x + 1, removeCenterY + 21.5) === removeButton,
      };
    },
    { appliedBox, removeBox },
  );
  expect(contactOwners.coarse).toBe(true);
  expect(contactOwners.triggerTrailingEdge).toBe(true);
  expect(contactOwners.removeNearEdge).toBe(true);
  expect(contactOwners.removeOuterEdge).toBe(true);
  expect(contactOwners.removeTop).toBe(true);
  expect(contactOwners.removeBottom).toBe(true);
  await captureForDesignReview(page, {
    route: '/workflows',
    state: 'Starts filtered to nothing',
    source: SOURCE,
  });
  await remove.click();
  await expect(row(page, 'release-notes')).toBeVisible();
});

test('/workflows keeps each wrapped first-use touch target reachable at 320px', async ({
  page,
}) => {
  await emptyFiles(page);
  await connectProviderWithModels(page);
  const touch = await page.context().newCDPSession(page);
  await touch.send('Emulation.setTouchEmulationEnabled', { enabled: true });
  try {
    await openWorkflows(page, 320);
    const empty = page.getByTestId('workflows-empty');
    await expect(empty.getByRole('link', { name: 'New workflow' })).toHaveCount(0);
    await expect(ask(page)).toBeEnabled();
    const targets = empty.locator('.cinder-empty-state-action > a');
    await expect(targets).toHaveCount(1);
    const contacts = await targets.evaluateAll((elements) =>
      elements.map((element) => {
        const box = element.getBoundingClientRect();
        const x = box.left + box.width / 2;
        const y = box.top + box.height / 2;
        // Sample just inside the 44px target, where hit testing is defined on both edges.
        return [-21.5, 21.5].map((offset) =>
          element.contains(document.elementFromPoint(x, y + offset)),
        );
      }),
    );
    expect(contacts.flat()).not.toContain(false);
  } finally {
    await touch.detach();
  }
});
