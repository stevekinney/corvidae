/**
 * The schedules pages against the real host: the list is a table, a schedule made in a time zone
 * shows its next runs in the viewer’s zone, Skip marks exactly the next run,
 * Run now starts one run and links to it, and the runs it started are still listed after a reload.
 * The missed-fire rows are persisted by the engine and read back on every mount; the component
 * tests move the engine's clock to make it miss fires (`schedule-detail.test.ts`), which a running
 * host cannot be asked to do.
 *
 * Every schedule here is made through the host's REST API and removed after the file.
 */
import type { APIRequestContext, Locator, Page } from '@playwright/test';

import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import { AGENTS_COPY } from '~/src/application/copy/agents.ts';
import { SCHEDULE_COPY } from '~/src/application/copy/schedules.ts';
import { PALETTE_COPY } from '~/src/application/copy/shell.ts';
import { assertedWidths } from './asserted-widths.ts';
import { expect, test } from './fixtures.ts';

/**
 * The identifier of the schedule the running spec made. A cancelled schedule keeps its identifier, so
 * each spec makes one of its own.
 */
let SCHEDULE_ID = '';
let made = 0;
const DESCRIPTION = 'Tokyo morning sync';
const WIDTHS = assertedWidths([375, 768, 1280] as const);

async function createSchedule(request: APIRequestContext): Promise<void> {
  made += 1;
  SCHEDULE_ID = `e2e-schedules-tokyo-${String(Date.now())}-${String(made)}`;
  const response = await request.post('/v1/schedules', {
    data: {
      type: 'inventory-sync-sweep',
      id: SCHEDULE_ID,
      description: DESCRIPTION,
      cronExpression: '0 9 * * *',
      timeZone: 'Asia/Tokyo',
      input: { warehouseId: 'wh-main' },
    },
  });
  expect(response.status(), 'creating the schedule').toBe(201);
}

async function settleFrames(page: Page): Promise<void> {
  await page.evaluate(async () => {
    for (let count = 0; count < 4; count += 1) {
      await new Promise((resolve) => requestAnimationFrame(resolve));
    }
  });
}

test.beforeEach(async ({ request }) => {
  await createSchedule(request);
});

test.afterEach(async ({ request }) => {
  await request.delete(`/v1/schedules/${SCHEDULE_ID}`);
});

test('lists every schedule as a row that links to it, with the workflow each one runs', async ({
  page,
  checkA11y,
}) => {
  await page.goto('/schedules');
  const row = page.locator(`li[data-schedule="${SCHEDULE_ID}"]`);
  await expect(row).toBeVisible();
  await expect(row.getByRole('link', { name: DESCRIPTION })).toHaveAttribute(
    'href',
    `/schedules/${SCHEDULE_ID}`,
  );
  // Line two says when it runs, then the workflow, each in its own column.
  await expect(row.locator('.ib-schedule-columns__runs')).toContainText('Inventory sync sweep');
  await expect(row).toHaveAttribute('data-status-word', 'Active');
  await checkA11y('schedules — the list');
});

for (const width of WIDTHS) {
  test(`shows the next three runs in the viewer’s zone, farthest first, at ${width} pixels`, async ({
    page,
    checkA11y,
  }) => {
    await resizeAndSettle(page, { width, height: 900 });
    await page.goto(`/schedules/${SCHEDULE_ID}`);

    await expect(page.getByRole('heading', { level: 1, name: DESCRIPTION })).toBeVisible();
    await expect(page.getByTestId('schedule-zone')).toContainText('times in');
    // The sentence says the schedule's own zone, which the runs below do not use.
    await expect(page.getByTestId('schedule-status-line')).toContainText('9:00\u00a0AM GMT+9');
    const runs = page.getByTestId('schedule-runs').locator('li[data-cinder-tone="pending"] time');
    await expect(runs).toHaveCount(3);
    const stamps = await runs.evaluateAll((nodes) =>
      nodes.map((node) => node.getAttribute('datetime') ?? ''),
    );
    const times = stamps.map((stamp) => Date.parse(stamp));
    expect(times).toEqual(times.toSorted((first, second) => second - first));
    await checkA11y(`schedule detail — next runs at ${width}px`);
  });
}

test('Skip skips exactly the run it sits beside, crosses its time out, the mark survives a reload, and Undo takes it back', async ({
  page,
  request,
}) => {
  await page.goto(`/schedules/${SCHEDULE_ID}`);
  const pending = page.getByTestId('schedule-runs').locator('li[data-cinder-tone="pending"]');
  await expect(pending).toHaveCount(3);

  // The skip names the run the page showed, the one after the next, so a fire between the read
  // and the write cannot make it take a different one.
  const shown = Date.parse(
    (await pending.nth(1).locator('time').getAttribute('datetime')) ?? 'not a time',
  );
  const skipRequest = page.waitForRequest(
    (candidate) => candidate.method() === 'POST' && candidate.url().endsWith('/skip-next'),
  );
  await pending
    .nth(1)
    .getByRole('button', { name: /^Skip / })
    .click();
  const sent = await skipRequest;
  expect(sent.postDataJSON()).toEqual({ occurrence: shown });

  const struck = page.getByTestId('schedule-runs').locator('time[data-cinder-struck]');
  await expect(struck).toHaveCount(1);
  await expect(pending.nth(1).locator('time')).toHaveAttribute('data-cinder-struck', '');
  await expect(page.getByTestId('schedule-skipped')).toHaveText('Skipped');
  await expect(page.getByRole('button', { name: /^Skip / })).toHaveCount(2);
  const read = await request.get(`/v1/schedules/${SCHEDULE_ID}`);
  const schedule = (await read.json()) as {
    skippedOccurrences?: number[];
    skipIdentities?: { occurrence: number; identity: string }[];
  };
  expect(schedule.skippedOccurrences).toEqual([shown]);
  // Undo names the skip it takes back, as well as its run.
  const named = schedule.skipIdentities?.find(({ occurrence }) => occurrence === shown)?.identity;
  expect(named).toBeDefined();

  await page.reload();
  await expect(struck).toHaveCount(1);
  await expect(page.getByRole('button', { name: /^Skip / })).toHaveCount(2);

  const unskipRequest = page.waitForRequest(
    (candidate) => candidate.method() === 'POST' && candidate.url().endsWith('/unskip'),
  );
  await page.getByRole('button', { name: /^Undo skipping / }).click();
  const unskipSent = await unskipRequest;
  expect(unskipSent.postDataJSON()).toEqual({ occurrence: shown, skipIdentity: named });
  await expect(struck).toHaveCount(0);
  await expect(page.getByRole('button', { name: /^Skip / })).toHaveCount(3);
  const after = await request.get(`/v1/schedules/${SCHEDULE_ID}`);
  const undone = (await after.json()) as { skippedOccurrences?: number[] };
  expect(undone.skippedOccurrences).toBeUndefined();
});

test('Run now starts one run, links to it, and lists it under past runs after a reload', async ({
  page,
  request,
  checkA11y,
}) => {
  await page.goto(`/schedules/${SCHEDULE_ID}`);
  await expect(page.getByRole('group', { name: 'No runs yet.' })).toBeVisible();

  await page.getByRole('button', { name: 'Run now' }).click();

  // A toast says so, and links to the run.
  await expect(page.getByText(/^Started /)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Open run' })).toBeVisible();
  const past = page.getByTestId('schedule-runs').locator('li[data-cinder-kind="run"]');
  await expect(past).toHaveCount(1);
  const listed = await request.get(`/v1/workflows?schedule_id=${SCHEDULE_ID}`);
  const runs = (await listed.json()) as { items: unknown[] };
  expect(runs.items).toHaveLength(1);
  await checkA11y('schedule detail — a run started now');

  await page.reload();
  await expect(past).toHaveCount(1);
});

test('the Active switch turns the schedule off and on, and Run now still works while it is off', async ({
  page,
}) => {
  await page.goto(`/schedules/${SCHEDULE_ID}`);
  const toggle = page.getByRole('switch', { name: /^Active, / });
  await expect(toggle).toBeChecked();

  await toggle.click();

  await expect(toggle).not.toBeChecked();
  await expect(page.locator('.cinder-page-header').getByText('Paused')).toBeVisible();
  await expect(
    page.getByTestId('schedule-runs').locator('li[data-cinder-tone="pending"]'),
  ).toHaveCount(0);
  await page.getByRole('button', { name: 'Run now' }).click();
  await expect(page.getByText(/^Started /)).toBeVisible();

  await expect(toggle).toBeEnabled();
  await toggle.click();
  await expect(toggle).toBeChecked();
  await expect(
    page.getByTestId('schedule-runs').locator('li[data-cinder-tone="pending"]'),
  ).toHaveCount(3);
});

test('a schedule made on the new schedule page fires in the zone that was chosen', async ({
  page,
  request,
  checkA11y,
}) => {
  await page.goto('/schedules/new');
  await expect(
    page.getByRole('heading', { level: 1, name: SCHEDULE_COPY.create.title }),
  ).toBeVisible();

  // Chosen from the picker, which shows the workflow's name and, under it, what it says it is for.
  // A loading picker ignores a press, so it is opened once its workflows are read.
  await expect(page.getByRole('combobox', { name: /^Workflow/ })).not.toHaveAttribute(
    'aria-busy',
    'true',
  );
  await page.getByRole('combobox', { name: /^Workflow/ }).click();
  await page.getByRole('option', { name: /Inventory sync sweep/ }).click();
  await expect(page.getByRole('combobox', { name: /^Workflow/ })).toContainText(
    'Inventory sync sweep',
  );

  await page.getByLabel('Repeats', { exact: true }).selectOption('daily');
  await page.getByLabel('At', { exact: true }).fill('9:00 AM');
  await page.getByRole('combobox', { name: /^Time zone/ }).click();
  await page.getByRole('combobox', { name: 'Search time zones' }).fill('Tokyo');
  await page.getByRole('option', { name: /Tokyo/ }).first().click();
  await page.getByLabel(/^Name/).fill('Made on the page');
  await expect(page.getByText('Every day at 9:00\u00a0AM Japan').first()).toBeVisible();
  await checkA11y('new schedule — a workflow and a zone chosen');
  await page.getByRole('button', { name: SCHEDULE_COPY.create.submit }).click();

  await expect(page).toHaveURL(/\/schedules\/[^/?]+$/);
  const id = decodeURIComponent(new URL(page.url()).pathname.split('/').pop() ?? '');
  try {
    // The next three runs are listed in the viewer's zone; the sentence names the Tokyo clock.
    await expect(
      page.getByTestId('schedule-runs').locator('li[data-cinder-tone="pending"] time'),
    ).toHaveCount(3);
    await expect(page.getByTestId('schedule-status-line')).toContainText('9:00\u00a0AM GMT+9');
  } finally {
    await request.delete(`/v1/schedules/${encodeURIComponent(id)}`);
  }
});

test('an invalid custom cron field moves focus to it on Create, and nothing is made', async ({
  page,
  request,
}) => {
  await page.goto('/schedules/new');
  // A loading picker ignores a press, so it is opened once its workflows are read.
  await expect(page.getByRole('combobox', { name: /^Workflow/ })).not.toHaveAttribute(
    'aria-busy',
    'true',
  );
  await page.getByRole('combobox', { name: /^Workflow/ }).click();
  await page.getByRole('option', { name: /Inventory sync sweep/ }).click();
  await page.getByLabel('Repeats', { exact: true }).selectOption('cron');
  await page.getByLabel('Hour', { exact: true }).fill('99');
  await page.getByLabel(/^Name/).fill('Refused for its cron');

  await page.getByRole('button', { name: SCHEDULE_COPY.create.submit }).click();

  // Create stays enabled; focus moves to the field with its message beside it.
  await expect(page.getByLabel('Hour', { exact: true })).toBeFocused();
  await expect(page).toHaveURL(/\/schedules\/new$/);
  const listed = await request.get('/v1/schedules');
  const body = (await listed.json()) as { items: Array<{ description?: string }> };
  expect(body.items.some((item) => item.description === 'Refused for its cron')).toBe(false);
});

// A page that changes under an overlay loses no focus: it stays on the body, where the router puts
// it. With reduced motion an overlay is often gone too soon to show this.
for (const motion of ['no-preference', 'reduce'] as const) {
  for (const input of ['mouse', 'keyboard'] as const) {
    for (const from of ['button', 'field'] as const) {
      test(`a palette command chosen from a ${from} leaves the next page alone (${input}, ${motion})`, async ({
        page,
      }) => {
        await page.emulateMedia({ reducedMotion: motion });
        // The schedules list has no field, so that case starts on the agents list.
        await page.goto(from === 'button' ? '/schedules' : '/agents');
        const main = page.locator('main');
        const origin =
          from === 'button'
            ? main.getByRole('button').first()
            : main.getByRole('searchbox', { name: AGENTS_COPY.searchLabel });
        await expect(origin).toBeVisible();
        // The palette's key is registered once the shell's search button is drawn.
        await expect(page.getByRole('button', { name: /^Search everything/ })).toBeVisible();
        if (input === 'mouse') await origin.click();
        else await origin.focus();
        await page.keyboard.press('Control+k');
        const palette = page.getByRole('dialog', { name: PALETTE_COPY.label });
        await expect(palette).toBeVisible();
        await page.keyboard.type('Hooks');
        const command = palette.getByRole('option', { name: 'Go to Hooks', exact: true });
        await expect(command).toBeVisible();
        if (input === 'mouse') await command.click();
        else await page.keyboard.press('Enter');

        await expect(page).toHaveURL(/\/hooks$/);
        await expect(palette).toBeHidden();
        await settleFrames(page);
        await expect(page.locator('body')).toBeFocused();
      });
    }

    test(`deleting a schedule leaves the list alone (${input}, ${motion})`, async ({ page }) => {
      await page.emulateMedia({ reducedMotion: motion });
      await page.goto(`/schedules/${SCHEDULE_ID}`);
      const activate = async (target: Locator): Promise<void> => {
        if (input === 'mouse') return target.click();
        await target.focus();
        await page.keyboard.press('Enter');
      };
      await activate(page.locator('main').getByRole('button', { name: 'More actions' }));
      await activate(page.getByRole('menuitem', { name: 'Delete schedule' }));
      const dialog = page.getByRole('dialog', { name: `Delete ${DESCRIPTION}?` });
      await activate(dialog.getByRole('button', { name: 'Delete schedule' }));

      await expect(page).toHaveURL(/\/schedules$/);
      await expect(dialog).toBeHidden();
      await settleFrames(page);
      await expect(page.locator('body')).toBeFocused();
    });
  }

  test(`a page chosen in the phone's navigation drawer takes no focus (${motion})`, async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: motion });
    await resizeAndSettle(page, { width: 390, height: 800 });
    await page.goto('/schedules');
    await page.getByRole('button', { name: 'Open navigation' }).click();
    const views = page.getByRole('navigation', { name: 'Views' });
    await views.getByRole('link', { name: /^Hooks/ }).click();

    await expect(page).toHaveURL(/\/hooks$/);
    await expect(views).toBeHidden();
    await settleFrames(page);
    const focused = await page.evaluate(
      () => document.activeElement?.getAttribute('aria-label') ?? document.activeElement?.tagName,
    );
    console.log(`navigation drawer left focus on ${String(focused)}`);
    expect(await page.evaluate(() => document.activeElement?.closest('main') ?? null)).toBeNull();
  });
}
