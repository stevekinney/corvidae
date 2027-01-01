/**
 * The Schedules list on the sample world's four schedules (`fixtures/sample-world-seed.ts`, the
 * showcase host; COR-2018, rows 10v–10y, 70a–70n, 11o–11q), and the row states that sample world
 * does not hold (rows 70z, 71b, 71c). The list is read at 1280 and 375 pixels: the status leads
 * each row on a desktop and moves to line two on a phone, where a third line says why a schedule
 * will not run and ends in its cadence.
 *
 * A schedule whose workflow was deleted cannot exist in the sample world: deleting a workflow's
 * file cancels its schedule. The captioned frame is drawn by answering the two reads that make the
 * list (the engine's schedules and the Bureau's saved versions of the workflow) with the one extra
 * schedule, Weekly cleanup, paused since its workflow was deleted, and with Inbox triage resumed,
 * so the frame's own counts hold: All 5, Active 4, Paused 1. Everything else is the sample world.
 */
import type { Page, Route } from '@playwright/test';

import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import { SAMPLE_TIME_ZONE } from '~/fixtures/sample-now.ts';
import { captureForDesignReview } from './design-review-capture.ts';
import { E2E_SHOWCASE_URL } from './e2e-constants.ts';
import { expect, test } from './fixtures.ts';
import { textLines } from './text-lines.ts';

test.use({ baseURL: E2E_SHOWCASE_URL, timezoneId: SAMPLE_TIME_ZONE });

const SOURCE = 'schedules-list.spec.ts';
const WIDTHS = [1280, 375] as const;

/** Waits for the rows to hold what the Bureau says of them, which is read after the list. */
async function listed(page: Page, rows: number): Promise<void> {
  const list = page.locator('main li[data-schedule]');
  await expect(list).toHaveCount(rows);
  // The workflow that can't load names its agent from its last saved version, and says a provider is
  // missing once the agent's model is read; both come after the list.
  const refund = list.filter({ hasText: 'Weekly refund audit' });
  await expect(refund.locator('.ib-schedule-reason').filter({ hasText: 'provider' })).toHaveCount(
    1,
  );
}

for (const width of WIDTHS) {
  test(`the sample world's four schedules, missed runs first, with the reason and the cadence as the design says, at ${width} pixels`, async ({
    page,
  }) => {
    await resizeAndSettle(page, { width, height: 900 });
    await page.goto('/schedules');
    await listed(page, 4);
    const main = page.locator('main');

    await expect(main.getByRole('heading', { level: 1, name: 'Schedules' })).toBeVisible();
    await expect(main).toContainText('Runs that start on a timetable. Times are in Central time.');
    await expect(main.getByRole('button', { name: 'New schedule' })).toBeVisible();
    if (width >= 1024) {
      for (const name of [/^All\s*,\s*4$/, /^Active\s*,\s*3$/, /^Paused\s*,\s*1$/]) {
        await expect(main.getByRole('radio', { name })).toBeVisible();
      }
    }

    const titles = main.locator('li[data-schedule] .cinder-stacked-list-item__title');
    // A phone lists the set by name, as the list pattern's phone frame draws it (row 10v); wider
    // rows put the schedule that missed runs first, then the soonest, then the paused.
    const phone = width < 640;
    await expect(titles).toHaveText(
      phone
        ? ['Daily summary', 'Inbox triage', 'Release notes digest', 'Weekly refund audit']
        : ['Daily summary', 'Weekly refund audit', 'Release notes digest', 'Inbox triage'],
    );
    const words = main.locator('li[data-schedule]');
    await expect(words.nth(0)).toHaveAttribute('data-status-word', 'Missed runs');
    await expect(words.nth(0).locator('.cinder-status-dot__qualifier')).toHaveText('4');
    // An active schedule that will not start names its blocking state on both layouts.
    await expect(words.nth(phone ? 3 : 1)).toHaveAttribute('data-status-word', 'Needs attention');
    await expect(words.nth(phone ? 3 : 1)).toHaveAttribute('data-status-key', 'active');
    await expect(words.nth(phone ? 3 : 1).locator('[data-cinder-status="warning"]')).toBeVisible();
    await expect(words.nth(phone ? 1 : 3)).toHaveAttribute('data-status-word', 'Paused');

    const refund = words.nth(phone ? 3 : 1);
    await expect(refund).toContainText('can’t load');
    const release = words.filter({ hasText: 'Release notes digest' });
    const releaseMetadata = release.locator('.cinder-stacked-list-item__meta');
    if (phone) {
      // A phone's line two is one run of text that wraps to the row's leading edge, so nothing on
      // it is cut and it never starts with the word "Workflow".
      await expect(releaseMetadata).toHaveCSS('white-space', 'normal');
      await expect(releaseMetadata).not.toContainText('Workflow,');
      expect(await release.getAttribute('title')).toContain('Release notes');
    } else {
      await expect(releaseMetadata).toHaveCSS('white-space', 'nowrap');
      await expect(releaseMetadata).toHaveCSS('text-overflow', 'ellipsis');
      await expect(releaseMetadata).toContainText('Last ran Oct 30 and failed');
      // The cadence, what runs and the last run each start or end at one edge down the list.
      const columns = await main.locator('.ib-schedule-columns').evaluateAll((rows) =>
        rows.map((row) => {
          const [cadence, runs, last] = [...row.children].map((cell) =>
            cell.getBoundingClientRect(),
          );
          return [cadence?.left, runs?.left, last?.right].map((edge) => Math.round(edge ?? -1));
        }),
      );
      expect(columns).toHaveLength(4);
      expect(new Set(columns.map(String)).size).toBe(1);
    }
    if (width >= 640) {
      // Both problems are on a line of their own; the time says only when the run is due.
      await expect(refund.getByTestId('schedule-next')).toHaveText(/^Due /);
      await expect(refund.getByTestId('schedule-next')).not.toContainText('won’t start');
      await expect(refund.locator('.ib-schedule-reason')).toHaveText([
        'Order refund can’t load.',
        'Won’t run until a provider is connected.',
      ]);
    } else {
      // A phone puts the cadence beside the status, then each reason on a line of its own.
      const facts = refund.getByTestId('schedule-line-three').locator('.ib-schedule-fact');
      await expect(refund.locator('.cinder-stacked-list-item__meta')).toHaveText(/^\s*Mondays at/);
      await expect(facts.filter({ hasText: 'Order refund can’t load' })).toHaveCount(1);
      await expect(
        facts.filter({ hasText: 'Won’t run until a provider is connected' }),
      ).toHaveCount(1);
      // Rows are at least 44px tall.
      for (const row of await words.all()) {
        const box = await row.boundingBox();
        expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);
      }
      // The next run is a line of its own and is never broken ("Next Fri Nov / 6, 11:00 AM",
      // COR-2181); a title keeps line one to itself, so it is never squeezed into two lines.
      for (const next of await main.getByTestId('schedule-next').all()) {
        const { lines } = await textLines(next);
        expect(lines, await next.innerText()).toBeLessThanOrEqual(1);
      }
      for (const title of await titles.all()) {
        const { lines } = await textLines(title);
        expect(lines, await title.innerText()).toBeLessThanOrEqual(1);
      }
    }
    await captureForDesignReview(page, { route: '/schedules', state: 'ready', source: SOURCE });
    if (!phone) {
      await main.getByRole('radio', { name: /^Active\s*,\s*3$/ }).click();
      await expect(
        main.locator('li[data-schedule]').filter({ hasText: 'Weekly refund audit' }),
      ).toHaveCount(1);
    }
  });
}

test('the schedule list uses the content width at 1920 pixels and keeps its 1280-pixel layout', async ({
  page,
}) => {
  for (const width of [1920, 1280] as const) {
    await resizeAndSettle(page, { width, height: 900 });
    await page.goto('/schedules');
    await listed(page, 4);
    const geometry = await page.locator('[data-page="schedules"]').evaluate((section) => {
      const root = document.documentElement;
      const rootStyle = getComputedStyle(root);
      const contentWidth = parseFloat(rootStyle.getPropertyValue('--cinder-content-width'));
      const outlet = section.closest('main');
      if (outlet === null) throw new Error('the schedule outlet is drawn');
      const outletStyle = getComputedStyle(outlet);
      return {
        width: section.getBoundingClientRect().width,
        maxInlineSize: getComputedStyle(section).maxInlineSize,
        contentWidth: contentWidth * parseFloat(rootStyle.fontSize),
        available:
          outlet.clientWidth -
          parseFloat(outletStyle.paddingInlineStart) -
          parseFloat(outletStyle.paddingInlineEnd),
      };
    });
    if (width === 1920) {
      expect(geometry.width).toBeLessThanOrEqual(geometry.contentWidth + 1);
    } else {
      expect(geometry.maxInlineSize).toBe('none');
      expect(Math.abs(geometry.width - geometry.available)).toBeLessThanOrEqual(1);
    }
  }
});

/** Answers a read with the response the host gave, changed by `change`. */
async function changed(route: Route, change: (body: Record<string, unknown>) => void) {
  const response = await route.fetch();
  const body = (await response.json()) as Record<string, unknown>;
  change(body);
  await route.fulfill({ response, json: body });
}

/** The Bureau's JSON-RPC method a request carries, and its parameters. */
function bureauRequest(route: Route): { method: string; params: Record<string, unknown> } {
  const body = route.request().postDataJSON() as {
    method?: string;
    params?: Record<string, unknown>;
  };
  return { method: body.method ?? '', params: body.params ?? {} };
}

const RELEASE_RUN_STATES = [
  { state: 'running', engineStatus: 'running', label: 'Running step 2 of 4', tone: 'info' },
  { state: 'external signal', engineStatus: 'suspended', label: 'Waiting', tone: 'pending' },
  { state: 'human review', engineStatus: 'suspended', label: 'Waiting on you', tone: 'warning' },
] as const;

for (const scenario of RELEASE_RUN_STATES) {
  for (const width of WIDTHS) {
    test(`Release notes schedule run state ${scenario.state} at ${width} pixels (71a)`, async ({
      page,
    }) => {
      await resizeAndSettle(page, { width, height: 900 });
      const releaseRun = Promise.withResolvers<string>();
      let runId: string | undefined;
      await page.route('**/jsonrpc', async (route) => {
        const { method, params } = bureauRequest(route);
        if (method !== 'weft.workflows.list' || params['scheduleId'] === undefined) {
          await route.fallback();
          return;
        }
        await changed(route, (body) => {
          const result = body['result'] as Record<string, unknown>;
          const items = result['items'] as Record<string, unknown>[];
          const run = items.find((item) => item['type'] === 'release-notes');
          if (run === undefined) return;
          runId = String(run['id']);
          releaseRun.resolve(runId);
          run['status'] = scenario.engineStatus;
        });
      });
      await page.route('**/jsonrpc', async (route) => {
        const { method, params } = bureauRequest(route);
        if (method !== 'weft.workflows.get' || params['workflowId'] !== runId) {
          await route.fallback();
          return;
        }
        await changed(route, (body) => {
          const result = body['result'] as Record<string, unknown>;
          result['status'] = scenario.engineStatus;
          result['waitingForSignals'] = scenario.state === 'running' ? [] : ['notes-approved'];
        });
      });
      await page.route('**/jsonrpc', async (route) => {
        const { method, params } = bureauRequest(route);
        if (method === 'bureau.workflows.runs.history' && params['runId'] === runId) {
          await changed(route, (body) => {
            const result = body['result'] as Record<string, unknown>;
            result['events'] = [
              {
                type: 'file-workflow:step-started',
                step: '1',
                summary: '',
                timestamp: '2026-10-30T16:00:00Z',
              },
            ];
          });
        } else if (method === 'bureau.reviews.list' && scenario.state === 'human review') {
          const id = await releaseRun.promise;
          await changed(route, (body) => {
            const result = body['result'] as { reviews: Record<string, unknown>[] };
            const review = result.reviews[0];
            if (review === undefined) throw new Error('The sample review inbox is empty');
            review['runId'] = id;
          });
        } else {
          await route.fallback();
        }
      });
      await page.goto('/schedules');
      await listed(page, 4);
      const row = page
        .locator('main li[data-schedule]')
        .filter({ hasText: 'Release notes digest' });
      await expect(row).toHaveAttribute('data-status-word', 'Active');
      await expect(row.getByTestId('schedule-next')).toHaveText(
        /^Next Fri Nov 6(?:, \d{4})?, 11:00\u00a0AM$/,
      );
      const status = row.getByTestId('schedule-last-fire').getByRole('img');
      await expect(status).toHaveText(scenario.label);
      await expect(status).toHaveAttribute('data-cinder-status', scenario.tone);
      if (width >= 640) {
        await expect(row).toHaveAttribute('title', new RegExp(`${scenario.label}$`));
      }
      await captureForDesignReview(page, {
        route: '/schedules',
        state: `last run ${scenario.state}`,
        source: SOURCE,
      });
    });
  }
}

const CLEANUP = 'weekly-cleanup';
const NOW_MS = Date.parse('2026-11-02T16:46:00.000Z');

/** Weekly cleanup paused since its workflow was deleted, and Inbox triage resumed. */
async function drawRowStatesOutsideTheSampleWorld(page: Page): Promise<void> {
  await page.route('**/jsonrpc', async (route) => {
    const { method } = bureauRequest(route);
    if (method !== 'weft.schedules.list') {
      await route.fallback();
      return;
    }
    await changed(route, (body) => {
      const result = body['result'] as Record<string, unknown>;
      const items = result['items'] as Record<string, unknown>[];
      const triage = items.find((item) => item['description'] === 'Inbox triage');
      if (triage === undefined) throw new Error('the sample world lists Inbox triage');
      triage['status'] = 'active';
      triage['nextFireAt'] = NOW_MS + 21 * 3_600_000;
      items.push({
        ...triage,
        id: 'schedule-weekly-cleanup',
        description: 'Weekly cleanup',
        workflowType: CLEANUP,
        status: 'paused',
        cronExpression: '0 2 * * 0',
        timeZone: 'America/Chicago',
        lastFireAt: Date.parse('2026-10-25T07:00:00.000Z'),
        nextFireAt: Date.parse('2026-11-08T08:00:00.000Z'),
      });
      result['total'] = items.length;
    });
  });
  await page.route('**/jsonrpc', async (route) => {
    const { method, params } = bureauRequest(route);
    if (method === 'bureau.schedules.list') {
      await changed(route, (body) => {
        const result = (body['result'] ?? body) as { schedules: Record<string, unknown>[] };
        for (const schedule of result.schedules) {
          if (schedule['description'] === 'Inbox triage') schedule['status'] = 'active';
        }
      });
      return;
    }
    if (method === 'bureau.workflows.history' && params['id'] === CLEANUP) {
      await route.fulfill({
        json: {
          jsonrpc: '2.0',
          id: method,
          result: {
            revisions: [
              { current: false, steps: [{ handler: 'agent', input: { agent: 'tool-runner' } }] },
            ],
          },
        },
      });
      return;
    }
    await route.fallback();
  });
}

for (const width of WIDTHS) {
  test(`a schedule whose workflow was deleted is Can't find workflow in red with no next run, beside counts that are the frame's own, at ${width} pixels`, async ({
    page,
  }) => {
    await resizeAndSettle(page, { width, height: 900 });
    await drawRowStatesOutsideTheSampleWorld(page);
    await page.goto('/schedules');
    await listed(page, 5);
    const main = page.locator('main');

    const cleanup = main.locator('li[data-schedule]', { hasText: 'Weekly cleanup' });
    await expect(cleanup).toHaveAttribute('data-status-word', 'Can’t find workflow');
    await expect(cleanup).toContainText('weekly-cleanup was deleted');
    if (width >= 640) await expect(cleanup).toContainText('No next run');
    else await expect(cleanup).not.toContainText('—');
    // The dot and the word are red, because it can't run at all.
    await expect(cleanup.locator('[data-cinder-status="danger"]')).toBeVisible();
    // The frame's own counts: All 5, Active 4, Paused 1, and the Missed runs chip.
    for (const name of [/^All\s*,\s*5$/, /^Active\s*,\s*4$/, /^Paused\s*,\s*1$/]) {
      if (width >= 1024) await expect(main.getByRole('radio', { name })).toBeVisible();
    }
    await captureForDesignReview(page, {
      route: '/schedules (row states outside the sample world)',
      state: 'ready',
      source: SOURCE,
    });
  });
}
