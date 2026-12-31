/**
 * (The file-defined schedule and the run in progress of `ScheduleDetail` are asserted after the
 * Release notes digest's failed run.)
 * (The runs timeline of `ScheduleDetail`, rows 72k, 72v, 72w, 72x to 72z, 73a, 73b, 73f, 73g, 73h,
 * 73k, 73l, 73m and 73p, is asserted at the end of this file.)
 *
 * One schedule's page on the sample world's four schedules (`fixtures/sample-world-seed.ts`, the
 * showcase host; COR-2018, the heading, its actions and the details card of `ScheduleDetail`, rows
 * 72a to 72g, 72l to 72q, 72s to 72u and 73r to 73t): the Active switch named with its visible label
 * first beside the one status word, the sentence under the heading and nothing else before the runs
 * that they already say, Edit and Run now and a menu that holds Delete schedule, a schedule whose workflow is paused, Run now held off for a workflow that
 * cannot load, and the details card beside the runs at a desktop width and below them under 1024
 * pixels. Nothing here leaves the world every other specification reads changed: Delete is only
 * asked, the run that Run now starts is answered by the specification (the Bureau's
 * `bureau.workflows.start`), so no run is made, and a test that skips a run takes the skip back
 * before it ends, whether or not its assertions pass.
 */
import type { Page, Route } from '@playwright/test';

import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import { SAMPLE_NOW, SAMPLE_NOW_MILLISECONDS, SAMPLE_TIME_ZONE } from '~/fixtures/sample-now.ts';
import { readSampleWorldRecords } from '~/fixtures/sample-world-records.ts';
import { assertedWidths } from './asserted-widths.ts';
import { captureForDesignReview } from './design-review-capture.ts';
import { E2E_SHOWCASE_URL } from './e2e-constants.ts';
import { expect, loggedFailedResponse, test } from './fixtures.ts';
import { readBoxes } from './read-boxes.ts';

test.use({ baseURL: E2E_SHOWCASE_URL, timezoneId: SAMPLE_TIME_ZONE });

// The showcase host's engine runs on the sample world's clock (Monday, Nov 2, 10:46 AM Central), and
// the page tells every time against the browser's own. Only a design-review capture pins the browser
// to the same instant, so an ordinary run pins it here, or "in 16 hours" reads "4 days ago".
test.beforeEach(async ({ context }) => {
  await context.clock.setFixedTime(SAMPLE_NOW);
});

const SOURCE = 'schedules-detail.spec.ts';
const WIDTHS = assertedWidths([1280, 768, 375] as const);

for (const width of WIDTHS) {
  test(`/schedules/:schedule a missing schedule has one way back at ${width} pixels`, async ({
    page,
    pageErrors,
    checkA11y,
  }) => {
    await resizeAndSettle(page, { width, height: 1000 });
    pageErrors.expectEvery({
      pattern: loggedFailedResponse(404, /\/v1\/schedules\/does-not-exist(?=[):])/),
      reason: 'the schedule does not exist on the engine',
    });
    await page.goto('/schedules/does-not-exist');

    const main = page.locator('main');
    const state = main.getByRole('group', { name: 'Schedule not found' });
    await expect(state).toHaveAttribute('data-cinder-kind', 'not-found');
    await expect(state.getByRole('heading', { level: 1 })).toHaveText('Schedule not found');
    await expect(state).toContainText(
      'This schedule doesn’t exist, or it was deleted. Check the link, or go back to the list.',
    );
    const back = state.getByRole('link', { name: 'Back to schedules', exact: true });
    await expect(back).toHaveAttribute('href', '/schedules');
    await expect(back).toHaveClass(/\bbutton-variant-secondary\b/);
    await expect(state.getByRole('link')).toHaveCount(1);
    await expect(state.getByRole('button')).toHaveCount(0);
    await expect(main.getByRole('alert')).toHaveCount(0);
    const breadcrumb = page.getByRole('navigation', { name: /breadcrumb/i });
    await expect(breadcrumb.getByRole('link', { name: /^(Back to )?Schedules$/ })).toHaveAttribute(
      'href',
      '/schedules',
    );
    await expect(breadcrumb).not.toContainText('does-not-exist');

    await captureForDesignReview(page, {
      route: '/schedules/:schedule',
      state: 'not found',
      source: SOURCE,
    });
    await checkA11y(`schedule not found at ${width}px`);
    await back.click();
    await expect(page).toHaveURL(/\/schedules$/);
  });
}

/** The address of a schedule's page, read from its link in the list. */
async function openSchedule(page: Page, name: string): Promise<void> {
  await page.goto('/schedules');
  await page.getByRole('link', { name }).first().click();
  await expect(page.locator('main').getByRole('heading', { level: 1, name })).toBeVisible();
}

/** The header stands alone: nothing is drawn between it and the runs with the details beside them. */
async function expectNothingBetweenHeaderAndRuns(page: Page): Promise<void> {
  const between = await page.locator('main .cinder-page-header').evaluate((header) => {
    const follows = header.nextElementSibling;
    return follows?.classList.contains('ib-schedule__layout') ? null : follows?.outerHTML;
  });
  expect(between).toBeNull();
}

for (const width of WIDTHS) {
  test(`Daily summary has its heading, sentence and details card, at ${width} pixels`, async ({
    page,
    checkA11y,
  }) => {
    await resizeAndSettle(page, { width, height: 1000 });
    await openSchedule(page, 'Daily summary');
    const main = page.locator('main');

    // The breadcrumb names the schedule, not its identifier.
    await expect(page.getByRole('navigation', { name: /breadcrumb/i })).toContainText('Schedules');
    await expect(page.getByRole('navigation', { name: /breadcrumb/i })).toContainText(
      'Daily summary',
    );
    // The heading row: the switch (named visible label first) and one status word. How many runs were
    // missed is the Runs list's to say.
    const toggle = main.getByRole('switch', { name: 'Active, Daily summary schedule' });
    await expect(toggle).toBeVisible();
    await expect(toggle).toBeChecked();
    await expect(main.locator('.cinder-page-header [data-status-word]')).toHaveText('Missed runs');
    // The actions: secondary Edit and Run now, and the menu.
    for (const name of ['Edit', 'Run now']) {
      await expect(main.getByRole('button', { name })).toContainClass('button-variant-secondary');
    }
    await expect(main.getByRole('button', { name: 'More actions' })).toBeVisible();
    // On a phone the title has the whole row and the actions drop to a row of their own under it
    // and the status (owner decision, reversing COR-2337); wider, they stay beside the title.
    const titleBox = await main.getByRole('heading', { level: 1 }).boundingBox();
    const editBox = await main.getByRole('button', { name: 'Edit' }).boundingBox();
    const statusBox = await main.locator('.cinder-page-header__status').boundingBox();
    if (titleBox === null || editBox === null || statusBox === null) {
      throw new Error('the title, the status and Edit are drawn');
    }
    if (width === 375) {
      expect(editBox.y).toBeGreaterThanOrEqual(statusBox.y + statusBox.height - 1);
      await expect(main.getByRole('heading', { level: 1 })).toHaveText('Daily summary');
      expect(titleBox.height).toBeLessThan(40);
    } else {
      expect(editBox.y).toBeLessThan(titleBox.y + titleBox.height);
    }
    // The sentence, in the header, and then the runs, which alone say when it runs next and last ran.
    const sentence = main.locator('.cinder-page-header').getByTestId('schedule-status-line');
    await expect(sentence).toContainText(
      'Runs Chat with an agent with Assistant every day at 3:00\u00a0AM (9:00\u00a0AM UTC).',
    );
    await expect(sentence.getByRole('link', { name: 'Chat with an agent' })).toBeVisible();
    await expect(sentence.getByRole('link', { name: 'Assistant' })).toBeVisible();
    await expectNothingBetweenHeaderAndRuns(page);
    await expect(main.getByRole('heading', { level: 2, name: 'Runs' })).toBeVisible();
    await expect(main.getByTestId('schedule-zone')).toHaveText(
      'Upcoming above, past below, times in Central time',
    );

    // The details card says only what the sentence does not: Input (Fields and JSON, one copy
    // button), Behaviour and Created.
    const card = main.getByTestId('schedule-details');
    await expect(card.getByRole('heading', { level: 3 })).toHaveText(['Input', 'Behavior']);
    await expect(card.getByRole('link')).toHaveCount(0);
    const input = card.getByTestId('schedule-input');
    await expect(input.getByRole('radio', { name: 'Fields' })).toBeChecked();
    await expect(input.getByRole('button', { name: 'Copy input' })).toBeVisible();
    await expect(input).toContainText('Message');
    await expect(input).toContainText('Summarize yesterday’s chats and open reviews.');
    await expect(card.getByTestId('schedule-overlap')).toHaveText('Skip this one');
    await expect(card.getByTestId('schedule-catch-up')).toHaveText('Don’t catch up on missed runs');
    await expect(card.getByTestId('schedule-revision')).toHaveText('Latest');
    await card.getByRole('button', { name: 'About the workflow version' }).focus();
    await expect(page.getByRole('tooltip')).toContainText(/latest version/);
    await expect(card.getByTestId('schedule-created')).toHaveText('Created Oct 28');

    // The card sits beside the runs at a desktop width and below them under 1024 pixels.
    const runs = await main.getByRole('heading', { level: 2, name: 'Runs' }).boundingBox();
    const cardBox = await card.boundingBox();
    if (runs === null || cardBox === null) throw new Error('the runs and the card are drawn');
    if (width >= 1024) expect(cardBox.x).toBeGreaterThan(runs.x + 300);
    else expect(cardBox.y).toBeGreaterThan(runs.y);

    // The Input group's switch shows the JSON that is stored behind the fields.
    await input.getByRole('radio', { name: 'JSON' }).check({ force: true });
    await expect(input.locator('dt')).toHaveCount(0);
    await expect(input).toContainText('message');
    await expect(input).toContainText('Summarize yesterday’s chats and open reviews.');
    await input.getByRole('radio', { name: 'Fields' }).check({ force: true });

    await captureForDesignReview(page, {
      route: '/schedules/:schedule',
      state: 'daily summary',
      source: SOURCE,
    });
    await checkA11y(`schedule detail at ${width}px`);
  });
}

test.describe('the workflow-version explanation on a coarse phone', () => {
  test.use({ hasTouch: true, isMobile: true });

  for (const width of [320, 375] as const) {
    test(`a ${width}px phone reaches the compact info button without taking its linked run`, async ({
      page,
    }) => {
      await resizeAndSettle(page, { width, height: 900 });
      await answerGoingRun(page);
      await openSchedule(page, 'Release notes digest');
      const main = page.locator('main');
      const card = page.getByTestId('schedule-details');
      const info = card.getByRole('button', { name: 'About the workflow version' });
      const run = main.locator(`a[href="/runs/${GOING_RUN}"]`).first();
      await run.scrollIntoViewIfNeeded();
      expect(
        await run.evaluate((element) => {
          const box = element.getBoundingClientRect();
          return element.contains(
            document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2),
          );
        }),
      ).toBe(true);
      // In the middle of the screen, so the touches above and below it are on the screen too.
      await info.evaluate((element) => element.scrollIntoView({ block: 'center' }));
      await expect(info).toBeInViewport();

      // The face stays compact, but a real touch 21px above or below its middle is still owned by
      // this Button. The linked running result remains independently reachable.
      const hit = await info.evaluate((element) => {
        const box = element.getBoundingClientRect();
        const x = box.left + box.width / 2;
        const y = box.top + box.height / 2;
        const reaches = (offsetX: number, offsetY: number) => {
          const target = document.elementFromPoint(x + offsetX, y + offsetY);
          return target !== null && element.contains(target);
        };
        return {
          x,
          above: y - 21,
          faceHeight: box.height,
          reaches44Pixels: [reaches(0, -21), reaches(0, 21), reaches(-21, 0), reaches(21, 0)],
        };
      });
      expect(hit.faceHeight).toBeLessThanOrEqual(36);
      expect(hit.reaches44Pixels).toEqual([true, true, true, true]);
      await expect(run).toHaveAttribute('href', `/runs/${GOING_RUN}`);

      await page.touchscreen.tap(hit.x, hit.above);
      await expect(info).toBeFocused();
      await captureForDesignReview(page, {
        route: '/schedules/:schedule',
        state: 'workflow version help after touch',
        source: SOURCE,
      });
      await page.keyboard.press('Escape');
      await expect(page.getByRole('tooltip')).toHaveCount(0);
      await expect(info).toBeFocused();
    });
  }
});

test('the schedule detail uses the content width at 1920 pixels and keeps its 1280-pixel layout', async ({
  page,
}) => {
  for (const width of [1920, 1280] as const) {
    await resizeAndSettle(page, { width, height: 1000 });
    await openSchedule(page, 'Daily summary');
    const geometry = await page.locator('[data-page="schedule"]').evaluate((section) => {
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

test('the runs keep half the page beside the details at 200% text', async ({ page }) => {
  await resizeAndSettle(page, { width: 1280, height: 900 });
  await openSchedule(page, 'Daily summary');
  await page.evaluate(() => {
    document.documentElement.style.fontSize = '200%';
  });
  const clipped = await page
    .locator('.ib-schedule__main .cinder-stacked-list-item__band-toggle')
    .evaluateAll((bands) => bands.map((band) => band.scrollWidth - band.clientWidth));
  expect(clipped.length).toBeGreaterThan(0);
  expect(Math.max(...clipped)).toBeLessThanOrEqual(1);
});

test('a detail label keeps its info button inside its column on a 320px phone', async ({
  page,
}) => {
  await resizeAndSettle(page, { width: 320, height: 812 });
  await openSchedule(page, 'Inbox triage');
  const label = page.locator('.ib-schedule-card__row dt').filter({ has: page.locator('button') });
  await expect(label.first()).toBeVisible();
  const overflow = await label.evaluateAll((terms) =>
    terms.map((term) => term.scrollWidth - term.clientWidth),
  );
  expect(Math.max(...overflow)).toBeLessThanOrEqual(1);
  // The label is one line, so its row is no taller than the button.
  const lines = await label.evaluateAll((terms) => terms.map((term) => term.clientHeight));
  expect(Math.max(...lines)).toBeLessThanOrEqual(30);
});

test('the missed band says all of its title on a 320px phone', async ({ page }) => {
  await resizeAndSettle(page, { width: 320, height: 812 });
  await openSchedule(page, 'Daily summary');
  const title = runsList(page).locator('.cinder-stacked-list-item__band-title');
  await expect(title).toHaveText('Missed 4 times since Oct 30');
  expect(await title.evaluate((part) => part.scrollWidth - part.clientWidth)).toBeLessThanOrEqual(
    1,
  );
});

test('Inbox triage is paused and its workflow is paused too,with the link that resumes the workflow', async ({
  page,
  checkA11y,
}) => {
  await resizeAndSettle(page, { width: 1280, height: 1000 });
  await openSchedule(page, 'Inbox triage');
  const main = page.locator('main');

  const toggle = main.getByRole('switch', { name: 'Active, Inbox triage schedule' });
  await expect(toggle).not.toBeChecked();
  await expect(main.locator('.cinder-page-header')).toContainText('Paused');
  await expect(main.getByTestId('schedule-status-line')).toContainText(
    'Runs Triage inbox with Assistant every day at 8:00\u00a0AM.',
  );
  const note = main.getByTestId('schedule-workflow-paused');
  await expect(note).toContainText('Triage inbox is paused, so this schedule won’t run it.');
  await expect(note.getByRole('button', { name: 'Resume workflow' })).toBeVisible();
  // The switch is described by what resuming it would do, and offers the workflow's resume.
  const described = await toggle.getAttribute('aria-describedby');
  await expect(page.locator(`[id="${described}"]`)).toContainText(
    'Resuming this schedule would schedule runs that won’t start',
  );
  // Edit opens the workflow's editor, so it is a link; the rest are buttons.
  await expect(
    main.locator('.cinder-page-header').getByRole('link', { name: 'Edit' }),
  ).toBeVisible();
  await expect(main.getByRole('button', { name: 'More actions' })).toBeVisible();
  // The Bureau starts nothing from a paused workflow, so Run now is off and says why.
  const runNow = main.getByRole('button', { name: 'Run now' });
  await expect(runNow).toHaveAttribute('aria-disabled', 'true');
  await expect(runNow).toHaveAccessibleDescription('Triage inbox is paused.');

  await captureForDesignReview(page, {
    route: '/schedules/:schedule',
    state: 'paused, workflow paused',
    source: SOURCE,
  });
  await checkA11y('schedule detail, paused workflow');
});

test('Weekly refund audit holds Run now off with its reason as its description, and Assistant never does', async ({
  page,
  checkA11y,
}) => {
  await resizeAndSettle(page, { width: 1280, height: 1000 });
  await openSchedule(page, 'Weekly refund audit');
  const main = page.locator('main');

  const runNow = main.getByRole('button', { name: 'Run now' });
  await expect(runNow).toHaveAttribute('aria-disabled', 'true');
  await expect(runNow).toHaveAccessibleDescription(
    'Order refund can’t load. No model provider is connected.',
  );
  await expect(main.getByTestId('schedule-status-line')).toContainText(
    'Runs Order refund with Tool runner every Monday at 11:00\u00a0AM.',
  );
  // A schedule that will not start is held: the header says what it needs, not that it is on.
  await expect(main.locator('.cinder-page-header')).toContainText('Needs attention');

  await captureForDesignReview(page, {
    route: '/schedules/:schedule',
    state: 'run now held off',
    source: SOURCE,
  });
  await checkA11y('schedule detail, run now held off');

  await openSchedule(page, 'Daily summary');
  const assistant = page.locator('main').getByRole('button', { name: 'Run now' });
  await expect(assistant).toBeEnabled();
  await expect(assistant).not.toHaveAttribute('aria-disabled', 'true');
});

test('the menu holds Delete schedule only, below its button, and deleting asks first', async ({
  page,
  checkA11y,
}) => {
  await resizeAndSettle(page, { width: 1280, height: 1000 });
  await openSchedule(page, 'Daily summary');
  const main = page.locator('main');

  const more = main.getByRole('button', { name: 'More actions' });
  await more.click();
  const items = page.getByRole('menuitem');
  await expect(items).toHaveCount(1);
  await expect(items).toHaveText('Delete schedule');
  // Opening the menu moves focus to its first item (Cinder's dropdown.a11y.md). The move follows
  // the popover's toggle event, so the trigger holds focus only for an instant after the click;
  // reading what has focus names the holder if the move does not happen.
  await expect(page.locator(':focus')).toHaveText('Delete schedule');
  const moreBox = await more.boundingBox();
  const itemBox = await items.boundingBox();
  if (moreBox === null || itemBox === null) throw new Error('the button and the menu are drawn');
  expect(itemBox.y).toBeGreaterThan(moreBox.y + moreBox.height - 1);
  await captureForDesignReview(page, {
    route: '/schedules/:schedule',
    state: 'more actions',
    source: SOURCE,
  });
  await checkA11y('schedule detail, actions menu');

  // Escape closes the menu and returns focus to its button; opening it again focuses the item.
  await page.keyboard.press('Escape');
  await expect(more).toHaveAttribute('aria-expanded', 'false');
  await expect(more).toBeFocused();
  await more.click();
  await expect(page.locator(':focus')).toHaveText('Delete schedule');

  await items.click();
  const dialog = page.getByRole('dialog', { name: 'Delete Daily summary?' });
  await expect(dialog).toContainText(
    'It stops running and its upcoming runs are removed. Past runs stay on Runs. This can’t be undone.',
  );
  await expect(dialog.getByRole('button', { name: 'Cancel' })).toContainClass(
    'button-variant-secondary',
  );
  await expect(dialog.getByRole('button', { name: 'Delete schedule' })).toContainClass(
    'button-variant-danger',
  );
  await captureForDesignReview(page, {
    route: '/schedules/:schedule',
    state: 'delete dialog',
    source: SOURCE,
  });
  await checkA11y('schedule detail, delete dialog');

  // Cancel changes nothing: the schedule is still there.
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(dialog).toBeHidden();
  await expect(main.getByRole('heading', { level: 1, name: 'Daily summary' })).toBeVisible();
});

/** Answers the Bureau's start of a workflow with a run, so Run now makes none in the world. */
async function answerStart(page: Page): Promise<void> {
  await page.route('**/jsonrpc', async (route: Route) => {
    const body = route.request().postDataJSON() as { id?: unknown; method?: string };
    if (body.method !== 'bureau.workflows.start') {
      await route.fallback();
      return;
    }
    await route.fulfill({
      json: {
        jsonrpc: '2.0',
        id: body.id,
        result: { runId: 'run-release-notes-now', workflow: 'release-notes', workflowVersion: '1' },
      },
    });
  });
}

test('Run now on Release notes digest says so in a toast that opens the run, and its actions are Open file and Run now', async ({
  page,
  checkA11y,
}) => {
  await resizeAndSettle(page, { width: 1280, height: 1000 });
  await answerStart(page);
  await openSchedule(page, 'Release notes digest');
  const main = page.locator('main');

  await expect(main.getByRole('link', { name: 'Open file' })).toBeVisible();
  const runNow = main.getByRole('button', { name: 'Run now' });
  await expect(runNow).toContainClass('button-variant-secondary');
  await expect(main.getByRole('button', { name: 'Edit' })).toHaveCount(0);
  await expect(main.getByRole('button', { name: 'More actions' })).toHaveCount(0);

  // The page asks the engine for the schedule's runs again once the run has started, and the one
  // that started is among them (row 73t); until then the engine's list is the world's own.
  let started = false;
  const world = await readSampleWorldRecords(E2E_SHOWCASE_URL);
  const scheduleId = world.schedules.releaseNotesDigest;
  await page.route('**/jsonrpc', async (route) => {
    const body = route.request().postDataJSON() as {
      method?: string;
      params?: { scheduleId?: string };
    };
    if (body.method !== 'weft.workflows.list' || body.params?.scheduleId !== scheduleId) {
      await route.fallback();
      return;
    }
    const response = await route.fetch();
    if (!started) {
      await route.fulfill({ response });
      return;
    }
    const json = (await response.json()) as {
      result: { items: Record<string, unknown>[]; total: number };
    };
    const [newest] = json.result.items;
    if (newest === undefined) {
      await route.fulfill({ response, json });
      return;
    }
    // Started at the sample world's now, as the page itself counts it.
    const now = Date.parse(SAMPLE_NOW);
    const { completedAt: _completedAt, ...unfinished } = newest;
    const running = {
      ...unfinished,
      id: 'run-release-notes-now',
      status: 'running',
      createdAt: now,
      updatedAt: now,
    };
    await route.fulfill({
      response,
      json: {
        ...json,
        result: {
          ...json.result,
          items: [running, ...json.result.items],
          total: json.result.total + 1,
        },
      },
    });
  });
  const timeline = runsList(page);
  const before = await timeline.locator('a[href]').count();
  started = true;
  await runNow.click();
  const toast = page.getByText('Started Release notes digest.');
  await expect(toast).toBeVisible();
  // The new run is in the timeline beside the ones that were there.
  await expect(timeline.locator('a[href$="/run-release-notes-now"]')).toHaveCount(1);
  expect(await timeline.locator('a[href]').count()).toBe(before + 1);
  const open = page.getByRole('button', { name: 'Open run' });
  await expect(open).toBeVisible();
  // Docked at the bottom right of the page, and it dismisses itself.
  const box = await toast.boundingBox();
  const viewport = page.viewportSize();
  if (box === null || viewport === null) throw new Error('the toast is drawn');
  expect(box.x).toBeGreaterThan(viewport.width / 2);
  expect(box.y).toBeGreaterThan(viewport.height / 2);
  await captureForDesignReview(page, {
    route: '/schedules/:schedule',
    state: 'run now toast',
    source: SOURCE,
  });
  await checkA11y('schedule detail, run now toast');
  await expect(toast).toBeHidden();

  // The run it started is going now, so the same button says a press starts another.
  await expect(runNow).toHaveCount(0);
  await main.getByRole('button', { name: 'Start a second run' }).click();
  await expect(page.getByText('Started Release notes digest.')).toBeVisible();
  await page.getByRole('button', { name: 'Open run' }).click();
  await expect(page).toHaveURL(/\/runs\/run-release-notes-now$/);
  await page.unrouteAll({ behavior: 'ignoreErrors' });
});

/** The Runs list of the page that is open. */
function runsList(page: Page) {
  return page.getByTestId('schedule-runs');
}

for (const width of WIDTHS) {
  test(`Daily summary's runs: three upcoming above Now, one band of misses, the clock break and the Done run, at ${width} pixels`, async ({
    page,
    checkA11y,
  }) => {
    await resizeAndSettle(page, { width, height: 1000 });
    await openSchedule(page, 'Daily summary');
    const list = runsList(page);

    // Upcoming runs are listed farthest first, with how far away each is; each offers Skip.
    const upcoming = list.locator('li[data-cinder-tone="pending"]');
    await expect(upcoming).toHaveCount(3);
    await expect(upcoming.nth(0)).toContainText('Thu Nov 5, 3:00\u00a0AM');
    await expect(upcoming.nth(0)).toContainText('in 3 days');
    await expect(upcoming.nth(1)).toContainText('Wed Nov 4, 3:00\u00a0AM');
    await expect(upcoming.nth(2)).toContainText('Tue Nov 3, 3:00\u00a0AM');
    await expect(upcoming.nth(2)).toContainText('in 16 hours');
    await expect(list.getByRole('button', { name: /^Skip / })).toHaveCount(3);
    for (let index = 0; index < 3; index += 1) {
      await expect(upcoming.nth(index).getByRole('button', { name: /^Skip / })).toBeVisible();
      await expect(upcoming.nth(index).locator('.cinder-timeline-item__marker')).toBeHidden();
    }

    // The Now marker splits upcoming from past, with the time the page reads.
    const now = list.locator('li[data-cinder-kind="now"]');
    await expect(now).toBeVisible();
    await expect(now).toContainText('Now');
    await expect(now).toContainText('Mon Nov 2, 10:46\u00a0AM');

    // The four misses are one collapsed amber band, with a break where the clock changed under it.
    const band = list.locator('li[data-cinder-kind="band"]');
    await expect(band).toContainText('Missed 4 times since Oct 30');
    // The band finishes its sentence at every width.
    await expect(band.getByText('while Interborough was off')).toBeVisible();
    const toggle = band.locator('summary');
    const disclosure = band.locator('details');
    await expect(disclosure).toHaveJSProperty('open', false);
    await expect(list.locator('> li[data-cinder-kind="separator"]')).toHaveText(
      'Daylight saving time ended Nov 1',
    );

    // The one past row links to the run and shows its status and how long it took.
    const done = list.locator('li[data-cinder-kind="run"]');
    await expect(done).toHaveCount(1);
    await expect(done).toContainText('Done');
    await expect(done.getByRole('img', { name: 'Done' })).toBeVisible();
    const pastTime = done.locator('time');
    await expect(pastTime).toBeVisible();
    await expect(pastTime).toHaveText('Thu Oct 29, 4:00\u00a0AM');
    const duration = done.getByText('14 s', { exact: true });
    await expect(duration).toBeVisible();
    const runLink = done.getByRole('link');
    await expect(runLink).toBeVisible();
    await expect(runLink).toHaveAttribute('href', /\/runs\/.+/);

    await captureForDesignReview(page, {
      route: '/schedules/:schedule',
      state: 'daily summary runs',
      source: SOURCE,
    });

    // Read the text Ranges together. Cell edges can agree while their text is inset or offset.
    const { upcomingDates, pastDate, durationText, pageWidth, scrollWidth } = await list.evaluate(
      (element) => {
        function textBox(text: Element) {
          const range = document.createRange();
          range.selectNodeContents(text);
          const { x, y, width, height } = range.getBoundingClientRect();
          return { x, y, width, height };
        }

        const past = element.querySelector(':scope > li[data-cinder-kind="run"]');
        const date = past?.querySelector('time');
        const duration = past?.querySelector('.cinder-timeline-item__duration');
        if (!date || !duration) throw new Error('Expected a past run date and duration');
        return {
          upcomingDates: Array.from(
            element.querySelectorAll(':scope > li[data-cinder-tone="pending"] time'),
            textBox,
          ),
          pastDate: textBox(date),
          durationText: textBox(duration),
          pageWidth: document.documentElement.clientWidth,
          scrollWidth: document.documentElement.scrollWidth,
        };
      },
    );
    expect(upcomingDates).toHaveLength(3);
    for (const box of [...upcomingDates, pastDate, durationText]) {
      expect(box.width).toBeGreaterThan(0);
      expect(box.height).toBeGreaterThan(0);
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(pageWidth);
    }
    expect(scrollWidth).toBeLessThanOrEqual(pageWidth);
    if (width === 1280) {
      const dateEdges = [...upcomingDates, pastDate].map(({ x }) => x);
      expect(Math.max(...dateEdges) - Math.min(...dateEdges)).toBeLessThanOrEqual(0.5);
      const dateCenter = pastDate.y + pastDate.height / 2;
      const durationCenter = durationText.y + durationText.height / 2;
      expect(Math.abs(dateCenter - durationCenter)).toBeLessThanOrEqual(1);
    }

    // Open, the band lists when each was missed, in the viewer's zone, and nothing else; the break
    // moves inside it, between the misses either side of the change, and the Done run follows.
    await toggle.click();
    await expect(disclosure).toHaveJSProperty('open', true);
    await expect(band.getByText('Hide')).toBeVisible();
    await expect(band.locator('summary, button')).toHaveCount(1);
    const misses = band.locator('li[data-cinder-plain]');
    await expect(misses).toHaveCount(4);
    await expect(misses.nth(0)).toContainText('Mon Nov 2, 3:00\u00a0AM');
    await expect(misses.nth(1)).toContainText('Sun Nov 1, 3:00\u00a0AM');
    await expect(misses.nth(2)).toContainText('Sat Oct 31, 4:00\u00a0AM');
    await expect(misses.nth(3)).toContainText('Fri Oct 30, 4:00\u00a0AM');
    await expect(band.getByText(/Interborough was off/)).toHaveCount(1);
    await expect(band.locator('li[data-cinder-kind="separator"]')).toHaveText(
      'Daylight saving time ended Nov 1',
    );
    await expect(list.locator('> li[data-cinder-kind="separator"]')).toHaveCount(0);
    await expect(done).toContainText('Thu Oct 29, 4:00\u00a0AM');
    await captureForDesignReview(page, {
      route: '/schedules/:schedule',
      state: 'daily summary misses expanded',
      source: SOURCE,
    });
    await checkA11y(`schedule detail, runs at ${width}px`);

    // No row makes the page scroll sideways.
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow).toBeLessThanOrEqual(0);
  });
}

for (const width of WIDTHS) {
  test(`a skipped occurrence is struck through, says Skipped and offers Undo on its row, and Undo restores it, at ${width} pixels`, async ({
    page,
    checkA11y,
  }) => {
    await resizeAndSettle(page, { width, height: 1000 });
    await openSchedule(page, 'Daily summary');
    const list = runsList(page);
    const upcoming = list.locator('li[data-cinder-tone="pending"]');
    await expect(upcoming).toHaveCount(3);
    const undo = list.getByRole('button', { name: 'Undo skipping Tue Nov 3, 3:00\u00a0AM' });
    try {
      await upcoming.nth(2).getByRole('button', { name: 'Skip Tue Nov 3, 3:00\u00a0AM' }).click();

      // The Tue Nov 3 run is struck through and says Skipped, with Undo in place of its Skip.
      await expect(upcoming.nth(2).locator('time')).toHaveAttribute('data-cinder-struck', '');
      await expect(upcoming.nth(2).getByTestId('schedule-skipped')).toHaveText('Skipped');
      await expect(upcoming.nth(2)).toContainText('in 16 hours');
      await expect(undo).toBeVisible();
      await expect(undo).toHaveText('Undo');
      await expect(undo.locator('svg')).toHaveCount(1);
      await expect(upcoming.nth(2).getByRole('button', { name: /^Skip / })).toHaveCount(0);
      // The Thu Nov 5 and Wed Nov 4 rows keep Skip, and nothing but the row says so: no toast.
      await expect(
        upcoming.nth(0).getByRole('button', { name: 'Skip Thu Nov 5, 3:00\u00a0AM' }),
      ).toBeVisible();
      await expect(
        upcoming.nth(1).getByRole('button', { name: 'Skip Wed Nov 4, 3:00\u00a0AM' }),
      ).toBeVisible();
      await expect(list.locator('time[data-cinder-struck]')).toHaveCount(1);
      await expect(page.locator('[data-cinder-toast-id]')).toHaveCount(0);
      // The heading, its status and the Now marker are as the main frame draws them.
      await expect(
        page.getByRole('switch', { name: 'Active, Daily summary schedule' }),
      ).toBeChecked();
      await expect(page.locator('.cinder-page-header [data-status-word]')).toHaveText(
        'Missed runs',
      );
      await expect(list.locator('li[data-cinder-kind="now"]')).toContainText(
        'Mon Nov 2, 10:46\u00a0AM',
      );
      // The pointer leaves the row, so the capture shows Undo at rest rather than hovered.
      await page.mouse.move(0, 0);
      await captureForDesignReview(page, {
        route: '/schedules/:schedule',
        state: 'skipped occurrence',
        source: SOURCE,
      });
      await checkA11y(`schedule detail, skipped occurrence at ${width}px`);
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      expect(overflow).toBeLessThanOrEqual(0);

      // The skip is the engine's, so it is there after a reload.
      await page.reload();
      await expect(undo).toBeVisible();

      await undo.click();
      await expect(list.locator('time[data-cinder-struck]')).toHaveCount(0);
      await expect(list.getByRole('button', { name: /^Skip / })).toHaveCount(3);
      await expect(undo).toHaveCount(0);
    } finally {
      // Leave the world as every other specification reads it.
      if ((await undo.count()) > 0) await undo.click();
      await expect(list.locator('time[data-cinder-struck]')).toHaveCount(0);
    }
  });
}

test('Weekly refund audit, held for its workflow, skips a run and takes the skip back', async ({
  page,
}) => {
  await resizeAndSettle(page, { width: 1280, height: 1000 });
  await openSchedule(page, 'Weekly refund audit');
  const upcoming = runsList(page).locator('li[data-cinder-kind="event"]');
  await expect(upcoming).toHaveCount(2);
  const undo = upcoming
    .nth(0)
    .getByRole('button', { name: 'Undo skipping Mon Nov 9, 11:00\u00a0AM' });
  try {
    await upcoming.nth(0).getByRole('button', { name: 'Skip Mon Nov 9, 11:00\u00a0AM' }).click();
    await expect(upcoming.nth(0).locator('time')).toHaveAttribute('data-cinder-struck', '');
    await expect(upcoming.nth(0).getByTestId('schedule-skipped')).toHaveText('Skipped');
    // The run that is due keeps its Skip.
    await expect(upcoming.nth(1).getByRole('button', { name: /^Skip / })).toBeVisible();

    await undo.click();
    await expect(runsList(page).locator('time[data-cinder-struck]')).toHaveCount(0);
    await expect(runsList(page).getByRole('button', { name: /^Skip / })).toHaveCount(2);
  } finally {
    if ((await undo.count()) > 0) await undo.click();
    await expect(runsList(page).locator('time[data-cinder-struck]')).toHaveCount(0);
  }
});

test('Run now starts one run of a schedule that missed four', async ({ page }) => {
  await resizeAndSettle(page, { width: 1280, height: 1000 });
  // The Bureau's run now is answered by the specification, so no run is made in the world.
  const starts: string[] = [];
  await page.route('**/jsonrpc', async (route: Route) => {
    const body = route.request().postDataJSON() as { id?: unknown; method?: string };
    if (body.method !== 'bureau.schedules.runnow') {
      await route.fallback();
      return;
    }
    starts.push(body.method);
    await route.fulfill({
      json: {
        jsonrpc: '2.0',
        id: body.id,
        result: { outcome: 'started', taskId: 'run-daily-summary-now' },
      },
    });
  });
  await openSchedule(page, 'Daily summary');
  await page.getByRole('button', { name: 'Run now' }).click();
  await expect(page.getByRole('button', { name: 'Open run' })).toBeVisible();
  expect(starts).toEqual(['bureau.schedules.runnow']);
});

test('Inbox triage, paused with its workflow, has no upcoming runs and two Done runs', async ({
  page,
  checkA11y,
}) => {
  await resizeAndSettle(page, { width: 1280, height: 1000 });
  await openSchedule(page, 'Inbox triage');
  const list = runsList(page);

  await expect(page.getByTestId('schedule-no-upcoming')).toHaveCount(0);
  await expect(page.getByTestId('schedule-zone')).toHaveText('Times in Central time');
  await expect(list.locator('li[data-cinder-tone="pending"]')).toHaveCount(0);
  await expect(list.locator('li[data-cinder-kind="now"]')).toHaveCount(0);
  const done = list.locator('li[data-cinder-kind="run"]');
  await expect(done).toHaveCount(2);
  await expect(done.nth(0)).toContainText('Sat Oct 24, 8:00\u00a0AM');
  await expect(done.nth(0)).toContainText('41 s');
  await expect(done.nth(1)).toContainText('Fri Oct 23, 8:00\u00a0AM');
  await expect(done.nth(1)).toContainText('38 s');
  for (const row of await done.all()) {
    await expect(row).toContainText('Done');
    await expect(row.getByRole('link')).toHaveAttribute('href', /\/runs\/.+/);
  }
  await captureForDesignReview(page, {
    route: '/schedules/:schedule',
    state: 'paused runs',
    source: SOURCE,
  });
  await checkA11y('schedule detail, paused runs');
});

test('Release notes digest: a failed run says where it stopped and why, in one line', async ({
  page,
  checkA11y,
}) => {
  await resizeAndSettle(page, { width: 1280, height: 1000 });
  await openSchedule(page, 'Release notes digest');
  const list = runsList(page);

  const upcoming = list.locator('li[data-cinder-tone="pending"]');
  await expect(upcoming).toHaveCount(1);
  await expect(upcoming).toContainText('Fri Nov 6, 11:00\u00a0AM');
  await expect(upcoming).toContainText('in 4 days');
  await expect(list.locator('li[data-cinder-kind="now"]')).toContainText(
    'Mon Nov 2, 10:46\u00a0AM',
  );
  const failed = list.locator('li[data-cinder-kind="run"]');
  await expect(failed).toHaveCount(1);
  await expect(failed).toContainText('Failed');
  await expect(failed).toContainText('Fri Oct 30, 11:00\u00a0AM');
  await expect(failed).toContainText('At step 2: GitHub didn’t answer');
  await expect(failed).toContainText('3 s');
  // The Release notes cadence follows the viewer's own clock, so nothing marks a change in it.
  await expect(list.locator('li[data-cinder-kind="separator"]')).toHaveCount(0);
  await captureForDesignReview(page, {
    route: '/schedules/:schedule',
    state: 'file-defined runs',
    source: SOURCE,
  });
  await checkA11y('schedule detail, a failed run');
});

for (const width of WIDTHS) {
  test(`Release notes digest, set in its file: Active, one sentence, and Open file and Run now only, at ${width} pixels`, async ({
    page,
    checkA11y,
  }) => {
    await resizeAndSettle(page, { width, height: 1000 });
    await openSchedule(page, 'Release notes digest');
    const main = page.locator('main');

    // The switch only shows its state, and is the one word of it.
    const toggle = main.getByRole('switch', { name: 'Active, Release notes digest schedule' });
    await expect(toggle).toBeChecked();
    await expect(toggle).toHaveAttribute('aria-readonly', 'true');
    await expect(toggle).toHaveAccessibleDescription('Set in the workflow’s file.');
    // The switch says Active, so the heading row draws no second status word.
    await expect(main.locator('.cinder-page-header [data-status-word]')).toHaveCount(0);
    // The file's trigger says America/Chicago, the viewer's own zone, so no second time follows.
    await expect(main.getByTestId('schedule-status-line')).toHaveText(
      'Runs Release notes with Assistant every Friday at 11:00\u00a0AM, set in the workflow’s file.',
    );
    // The file's path is a machine value: Open file goes to it, and the header never spells it out.
    await expect(main.locator('.cinder-page-header')).not.toContainText('.json');
    await expectNothingBetweenHeaderAndRuns(page);
    // The only actions: Open file and Run now, both secondary.
    await expect(main.getByRole('link', { name: 'Open file' })).toBeVisible();
    await expect(main.getByRole('button', { name: 'Run now' })).toContainClass(
      'button-variant-secondary',
    );
    await expect(main.getByRole('button', { name: 'Edit' })).toHaveCount(0);
    await expect(main.getByRole('button', { name: 'More actions' })).toHaveCount(0);
    await captureForDesignReview(page, {
      route: '/schedules/:schedule',
      state: 'file-defined',
      source: SOURCE,
    });
    await checkA11y(`schedule detail, file-defined, at ${width}px`);
  });
}

const GOING_RUN = 'run-release-notes-going';

/**
 * Makes the Release notes digest's runs as the captioned state draws them: one that Run now
 * started 38 seconds ago and that is on "Collect merged changes", ahead of the runs the host
 * holds. The world has no run going (`tmp/design-review/decisions.md`: "Captioned state outside the
 * sample world"), so the specification answers the reads the page makes of it.
 */
async function answerGoingRun(page: Page): Promise<void> {
  const clock = await page.evaluate(() => Date.now());
  const startedAt = clock - 38_000;
  const world = await readSampleWorldRecords(E2E_SHOWCASE_URL);
  const scheduleId = world.schedules.releaseNotesDigest;
  // The version of the last run the host holds, whose steps name the one this run is on.
  let version: string | undefined;
  await page.route('**/jsonrpc', async (route: Route) => {
    const request = route.request().postDataJSON() as {
      id?: unknown;
      method?: string;
      params?: { scheduleId?: string; workflowId?: string };
    };
    if (request.method === 'weft.workflows.list' && request.params?.scheduleId === scheduleId) {
      const response = await route.fetch();
      const body = (await response.json()) as {
        result: { items: { version?: string }[]; total: number };
      };
      version = body.result.items[0]?.version;
      await route.fulfill({
        response,
        json: {
          ...body,
          result: {
            ...body.result,
            items: [
              {
                id: GOING_RUN,
                type: 'release-notes',
                status: 'running',
                version,
                createdAt: startedAt,
                updatedAt: startedAt,
              },
              ...body.result.items,
            ],
            total: body.result.total + 1,
          },
        },
      });
      return;
    }
    if (
      request.method === 'weft.workflows.timeline.get' &&
      request.params?.workflowId === GOING_RUN
    ) {
      await route.fulfill({
        json: {
          jsonrpc: '2.0',
          id: request.id,
          result: [
            {
              step: 1,
              stepIndex: 1,
              status: 'running',
              // What the engine calls every step that asks an agent.
              operationLabel: 'agent',
              documentStep: 1,
              operationType: 'activity',
              inputSummary: '',
              timestamp: startedAt,
            },
          ],
        },
      });
      return;
    }
    if (request.method === 'weft.workflows.get' && request.params?.workflowId === GOING_RUN) {
      await route.fulfill({
        json: {
          jsonrpc: '2.0',
          id: request.id,
          result: {
            id: GOING_RUN,
            type: 'release-notes',
            status: 'running',
            input: {},
            versionTuple: { workflowVersion: version },
            createdAt: startedAt,
            updatedAt: startedAt,
          },
        },
      });
      return;
    }
    await route.fallback();
  });
  await page.route('**/jsonrpc', async (route: Route) => {
    const body = route.request().postDataJSON() as {
      id?: unknown;
      method?: string;
      params?: unknown;
    };
    const params = body.params as { workflowId?: string } | undefined;
    if (
      body.method !== 'weft.workflows.scheduleprovenance.get' ||
      params?.workflowId !== GOING_RUN
    ) {
      await route.fallback();
      return;
    }
    await route.fulfill({
      json: {
        jsonrpc: '2.0',
        id: body.id,
        result: { scheduleId, manual: true },
      },
    });
  });
}

for (const width of WIDTHS) {
  test(`Release notes digest while a run is going: the button says it starts a second run, and only the runs say one is going, at ${width} pixels`, async ({
    page,
    checkA11y,
  }) => {
    await resizeAndSettle(page, { width, height: 1000 });
    await answerGoingRun(page);
    await openSchedule(page, 'Release notes digest');
    const main = page.locator('main');

    // The button carries the warning itself: a press starts a second run beside the one going.
    const header = main.locator('.cinder-page-header');
    const second = header.getByRole('button', { name: 'Start a second run' });
    await expect(second).toBeEnabled();
    await expect(second).toContainClass('button-variant-secondary');
    await expect(main.getByRole('button', { name: 'Run now' })).toHaveCount(0);
    await expect(header.getByRole('link', { name: 'Open file' })).toBeVisible();
    await expect(main.getByRole('button', { name: 'Edit' })).toHaveCount(0);
    await expect(main.getByRole('button', { name: 'More actions' })).toHaveCount(0);
    // Both actions share one row, at a phone's width too.
    const boxes = await readBoxes(page, {
      open: header.getByRole('link', { name: 'Open file' }),
      second,
    });
    expect(Math.abs(boxes.open.y - boxes.second.y)).toBeLessThanOrEqual(1);

    // The header says nothing of the run: the schedule is Active, as it was, and the list has the rest.
    const toggle = main.getByRole('switch', { name: 'Active, Release notes digest schedule' });
    await expect(toggle).toBeChecked();
    await expect(toggle).toHaveAttribute('aria-readonly', 'true');
    await expect(header.locator('[data-status-word]')).toHaveCount(0);
    await expect(header).not.toContainText(/running|open run/i);
    await expect(main.getByTestId('schedule-status-line')).toHaveText(
      'Runs Release notes with Assistant every Friday at 11:00\u00a0AM, set in the workflow’s file.',
    );
    await expectNothingBetweenHeaderAndRuns(page);

    // The Runs list: the upcoming run, Now, the run that is going, then the one that failed.
    const list = runsList(page);
    await expect(list.locator('li[data-cinder-tone="pending"]')).toHaveCount(1);
    const going = list.locator('li[data-cinder-kind="run"]').first();
    await expect(going).toContainText('Running');
    await expect(going).toContainText('Mon Nov 2, 10:45\u00a0AM');
    await expect(going).toContainText('Started with Run now. Current step: Collect merged changes');
    await expect(going).toContainText('38 s so far');
    await expect(list.locator('li[data-cinder-kind="run"]').last()).toContainText('Failed');

    // The pointer rests where it opened the schedule, over a row, which the capture would tint.
    await page.mouse.move(0, 0);
    await captureForDesignReview(page, {
      route: '/schedules/:schedule',
      state: 'file-defined run in progress',
      source: SOURCE,
    });
    // The card's rule is for the runs the schedule starts, so it doesn't contradict the button.
    await expect(main.getByTestId('schedule-overlap')).toHaveText('Skip the scheduled one');
    await checkA11y(`schedule detail, a run in progress, at ${width}px`);
  });
}

/**
 * Answers Daily summary, which skips an overlapping run, as the engine does while the run it last
 * started is going, until `ended` says that run finished.
 */
async function answerCurrentRun(page: Page, ended: () => boolean): Promise<void> {
  const world = await readSampleWorldRecords(E2E_SHOWCASE_URL);
  const scheduleId = world.schedules.dailySummary;
  const startedAt = SAMPLE_NOW_MILLISECONDS - 38_000;
  await page.route('**/jsonrpc', async (route: Route) => {
    const request = route.request().postDataJSON() as {
      method?: string;
      params?: { scheduleId?: string; id?: string };
    };
    const { method, params } = request;
    if (method === 'weft.schedules.get') {
      const response = await route.fetch();
      const body = (await response.json()) as { result: { id: string } };
      await route.fulfill({
        response,
        json:
          body.result.id === scheduleId
            ? { ...body, result: { ...body.result, currentWorkflowId: GOING_RUN } }
            : body,
      });
      return;
    }
    if (method === 'weft.workflows.list' && params?.scheduleId === scheduleId) {
      const response = await route.fetch();
      const body = (await response.json()) as { result: { items: unknown[]; total: number } };
      const run = {
        id: GOING_RUN,
        type: 'agentRun',
        status: ended() ? 'completed' : 'running',
        version: '1',
        createdAt: startedAt,
        updatedAt: startedAt,
      };
      await route.fulfill({
        response,
        json: {
          ...body,
          result: {
            ...body.result,
            items: [run, ...body.result.items],
            total: body.result.total + 1,
          },
        },
      });
      return;
    }
    await route.fallback();
  });
}

for (const width of [375, 1280]) {
  test(`Daily summary while its run is going: the button is off and says so, and is Run now again once the run ends, at ${width} pixels`, async ({
    page,
    checkA11y,
  }) => {
    let ended = false;
    await resizeAndSettle(page, { width, height: 1000 });
    await answerCurrentRun(page, () => ended);
    await openSchedule(page, 'Daily summary');
    const header = page.locator('main .cinder-page-header');

    const runNow = header.getByRole('button', { name: 'Run now' });
    const waiting = header.getByRole('button', { name: 'A run is going' });
    await expect(waiting).toHaveAttribute('aria-disabled', 'true');
    await expect(waiting).toBeInViewport({ ratio: 1 });
    await expect(runNow).toHaveCount(0);
    await expect(runsList(page)).toContainText('Running');
    // The longer label keeps the actions on one row, at a phone's width too.
    const boxes = await readBoxes(page, {
      edit: header.getByRole('button', { name: 'Edit' }),
      waiting,
      more: header.getByRole('button', { name: 'More actions' }),
    });
    expect(Math.abs(boxes.edit.y - boxes.waiting.y)).toBeLessThanOrEqual(1);
    expect(Math.abs(boxes.more.y - boxes.waiting.y)).toBeLessThanOrEqual(2);

    await page.mouse.move(0, 0);
    await captureForDesignReview(page, {
      route: '/schedules/:schedule',
      state: 'run now waits for the run going',
      source: SOURCE,
    });
    await checkA11y(`schedule detail, Run now waits for a run, at ${width}px`);

    // The run that is going started after the newest miss, so it sits between Now and the band.
    const order = await runsList(page)
      .locator('> li')
      .evaluateAll((items) => items.map((item) => item.getAttribute('data-cinder-kind')));
    expect(order.slice(order.indexOf('now'), order.indexOf('band') + 1)).toEqual([
      'now',
      'run',
      'band',
    ]);

    // The missed runs offer no second button for what the header's is waiting to do.
    await runsList(page).locator('summary', { hasText: 'Show each' }).click();
    await expect(runsList(page).getByText('Hide', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'A run is going' })).toHaveCount(1);
    // The Runs list links to the run that is going, so the card does not name it again.
    await expect(page.getByTestId('schedule-details')).not.toContainText('Running now');
    await captureForDesignReview(page, {
      route: '/schedules/:schedule',
      state: 'missed runs opened while a run is going',
      source: SOURCE,
    });

    ended = true;
    await page.reload();
    await expect(header).toBeVisible();
    await expect(runsList(page)).not.toContainText('Running');
    await expect(runNow).toBeEnabled();
    await expect(waiting).toHaveCount(0);
  });
}

for (const width of WIDTHS) {
  test(`Weekly refund audit says why it will not start, and never ran, at ${width} pixels`, async ({
    page,
    checkA11y,
  }) => {
    await resizeAndSettle(page, { width, height: 1000 });
    await openSchedule(page, 'Weekly refund audit');
    const main = page.locator('main');

    // The blocker card lists the workflow first, then the provider, each with where to fix it.
    const card = main.getByTestId('schedule-blockers');
    const reasons = card.getByRole('listitem');
    await expect(reasons).toHaveCount(2);
    await expect(reasons.nth(0)).toContainText('Order refund can’t load');
    await expect(reasons.nth(0)).toContainText('order-refund.json, line 12');
    await expect(reasons.nth(0).getByRole('link', { name: 'Open workflow' })).toBeVisible();
    await expect(reasons.nth(1)).toContainText('No model provider is connected.');
    await expect(reasons.nth(1).getByRole('link', { name: 'Connect a provider' })).toHaveAttribute(
      'href',
      '/settings/models',
    );

    // The reasons above say why it will not start once; each run says only that it won't.
    const list = runsList(page);
    const upcoming = list.locator('li[data-cinder-kind="event"]');
    await expect(upcoming).toHaveCount(2);
    await expect(upcoming.nth(0)).toContainText('Mon Nov 9, 11:00\u00a0AM');
    await expect(upcoming.nth(0)).toContainText('Won’t start');
    await expect(upcoming.nth(1)).toContainText('Mon Nov 2, 11:00\u00a0AM');
    await expect(upcoming.nth(1)).toContainText('Won’t start');
    await expect(list).not.toContainText('in 14 minutes');
    // Both keep Skip, because skipping one prevents its start once things are fixed.
    await expect(
      upcoming.nth(0).getByRole('button', { name: 'Skip Mon Nov 9, 11:00\u00a0AM' }),
    ).toBeVisible();
    await expect(
      upcoming.nth(1).getByRole('button', { name: 'Skip Mon Nov 2, 11:00\u00a0AM' }),
    ).toBeVisible();
    await expect(list.locator('li[data-cinder-kind="now"]')).toContainText(
      'Mon Nov 2, 10:46\u00a0AM',
    );

    // Below Now, a compact empty state says only that nothing has run.
    await expect(main.getByRole('group', { name: 'No runs yet.' })).not.toContainText(
      'won’t start',
    );
    await captureForDesignReview(page, {
      route: '/schedules/:schedule',
      state: 'never run, blocked',
      source: SOURCE,
    });
    await checkA11y(`schedule detail, never run at ${width}px`);
  });
}

/** What the page says of each reason a schedule can't go on in its chat (COR-3729). */
const CHAT_CAUSES = [
  ['chat-deleted', 'Its chat was deleted'],
  ['chat-archived', 'Its chat is archived'],
  ['chat-of-another-agent', 'Its chat belongs to another agent'],
  ['chat-not-found', 'Its chat can’t be found'],
] as const;

/** Serves Daily summary as a schedule the Bureau holds for its chat; the world itself is unchanged. */
async function holdDailySummary(
  page: Page,
  kind: string,
  status: 'active' | 'paused' = 'active',
): Promise<void> {
  await page.route('**/jsonrpc', async (route: Route) => {
    const body = route.request().postDataJSON() as { method?: string };
    if (body.method !== 'bureau.schedules.list') {
      await route.fallback();
      return;
    }
    const response = await route.fetch();
    const json = (await response.json()) as {
      result: { schedules: { description: string | null }[] };
    };
    const schedules = json.result.schedules.map((schedule) =>
      schedule.description === 'Daily summary'
        ? { ...schedule, status, continuesChat: true, blocker: { kind } }
        : schedule,
    );
    await route.fulfill({ response, json: { ...json, result: { ...json.result, schedules } } });
  });
}

for (const width of assertedWidths([1280, 390] as const, { phone: true })) {
  for (const [kind, says] of CHAT_CAUSES) {
    test(`Daily summary says that ${says.toLowerCase()} and offers a new chat, at ${width} pixels`, async ({
      page,
      checkA11y,
    }) => {
      await resizeAndSettle(page, { width, height: 1000 });
      await holdDailySummary(page, kind);
      await page.goto('/schedules');
      const row = page.getByRole('listitem').filter({ hasText: 'Daily summary' });
      await expect(row).toContainText('Needs attention');
      await expect(row).toContainText(says);
      await expect(row).toContainText('No next run');
      await captureForDesignReview(page, {
        route: '/schedules',
        state: kind,
        source: SOURCE,
      });

      await openSchedule(page, 'Daily summary');
      const main = page.locator('main');
      const reasons = main.getByTestId('schedule-blockers').getByRole('listitem');
      await expect(reasons).toHaveCount(1);
      await expect(reasons).toContainText(says);
      const action = reasons.getByRole('button', { name: 'Continue in a new chat' });
      await expect(action).toBeEnabled();
      await expect(main.getByRole('switch')).toHaveCount(0);
      // Nothing is coming until its owner acts, so the page lists no run ahead of Now.
      await expect(main.locator('.cinder-page-header')).toContainText('No next run.');
      await expect(runsList(page).locator('li[data-cinder-kind]').first()).toHaveAttribute(
        'data-cinder-kind',
        'now',
      );
      await expect(main.getByRole('button', { name: 'Run now' })).toHaveAccessibleDescription(
        `${says}.`,
      );

      // The action keeps to the card: under the sentence on a phone, beside it on a desktop.
      const { card, text, button } = await readBoxes(page, {
        card: reasons,
        text: reasons.getByText(says),
        button: action,
      });
      expect(button.x + button.width).toBeLessThanOrEqual(card.x + card.width + 0.5);
      if (width < 640) expect(button.y).toBeGreaterThanOrEqual(text.y + text.height);
      else {
        expect(button.x).toBeGreaterThanOrEqual(text.x + text.width);
        // One line of text sits on the button's middle.
        const middles = [text, button].map((box) => box.y + box.height / 2);
        expect(Math.abs(middles[0]! - middles[1]!)).toBeLessThanOrEqual(1);
      }

      await captureForDesignReview(page, {
        route: '/schedules/:schedule',
        state: kind,
        source: SOURCE,
      });
      await checkA11y(`schedule detail, ${kind} at ${width}px`);
    });
  }

  test(`Daily summary, paused, says why its switch stays off and why its edit form lists no runs, and offers a new chat, at ${width} pixels`, async ({
    page,
    checkA11y,
  }) => {
    await resizeAndSettle(page, { width, height: 1000 });
    await holdDailySummary(page, 'chat-deleted', 'paused');
    await openSchedule(page, 'Daily summary');
    const main = page.locator('main');
    const toggle = main.getByRole('switch');
    await expect(toggle).toHaveAttribute('aria-readonly', 'true');
    await expect(toggle).toHaveAccessibleDescription('Its chat was deleted.');
    await captureForDesignReview(page, {
      route: '/schedules/:schedule',
      state: 'chat-deleted-paused',
      source: SOURCE,
    });
    await checkA11y(`schedule detail, paused with its chat deleted at ${width}px`);

    await main.getByRole('button', { name: 'Edit', exact: true }).click();
    const preview = main.getByTestId('schedule-when').locator('.cinder-schedule-builder__preview');
    await expect(preview.getByRole('listitem')).toHaveText(['Its chat was deleted.']);
    await preview.scrollIntoViewIfNeeded();
    await captureForDesignReview(page, {
      route: '/schedules/:schedule/edit',
      state: 'chat-deleted',
      source: SOURCE,
    });
  });
}

/** Reports a principal that may read what a schedule's page shows and change nothing. */
async function mayOnlyRead(page: Page): Promise<void> {
  const actual = await page.request.get('/api/v1/principal');
  const { workspace } = await actual.json();
  const scopes = ['schedules:read', 'workflows:read', 'runs:read', 'contexts:read', 'agents:read'];
  const principal = { method: 'api-key', subject: 'anonymous:local', scopes, workspace };
  await page.route('**/api/v1/principal', (route) => route.fulfill({ json: principal }));
}

for (const width of assertedWidths([1280, 390, 320] as const, { phone: true })) {
  test(`why a new chat is not on offer shows beside its reason and not over it, at ${width} pixels`, async ({
    page,
    checkA11y,
  }) => {
    await resizeAndSettle(page, { width, height: 1000 });
    await mayOnlyRead(page);
    await holdDailySummary(page, 'chat-deleted');
    await openSchedule(page, 'Daily summary');
    const reasons = page.locator('main').getByTestId('schedule-blockers').getByRole('listitem');
    await reasons.getByRole('button', { name: 'Continue in a new chat' }).focus();
    const tooltip = page.getByRole('tooltip').filter({ hasText: 'permission to change schedules' });
    await expect(tooltip).toBeVisible();

    const { shown, reason } = await readBoxes(page, {
      shown: tooltip,
      reason: reasons.getByText('Its chat was deleted'),
    });
    expect(shown.y).toBeGreaterThanOrEqual(reason.y + reason.height);
    expect(shown.x).toBeGreaterThanOrEqual(0);
    expect(shown.x + shown.width).toBeLessThanOrEqual(width);
    await captureForDesignReview(page, {
      route: '/schedules/:schedule',
      state: 'chat-deleted-read-only',
      source: SOURCE,
    });
    await checkA11y(`schedule detail, its chat deleted, read only at ${width}px`);
  });
}

test('Daily summary shown stale: the header and the runs are as they were, and Skip is inert (73p)', async ({
  page,
  pageErrors,
  checkA11y,
}) => {
  const refused = 'net::ERR_CONNECTION_REFUSED';
  for (const pattern of [
    new RegExp(`^request failed: .* \\(${refused}\\)$`),
    new RegExp(`^console error: .*${refused}`),
  ]) {
    pageErrors.expectEvery({ pattern, reason: 'the test took the page’s network away on purpose' });
  }
  await resizeAndSettle(page, { width: 1280, height: 1000 });
  await openSchedule(page, 'Daily summary');
  const main = page.locator('main');
  const sentence = main.getByTestId('schedule-status-line');
  await expect(sentence).toContainText('every day at 3:00\u00a0AM');
  const upcoming = runsList(page).locator('li[data-cinder-tone="pending"]');
  const rows = await upcoming.count();
  const skip = main.getByRole('button', { name: /^Skip Tue Nov 3, 3:00\sAM/ });
  await expect(skip).toBeEnabled();

  await page.route(/\/(v1|bureau|api)\/|\/jsonrpc$/, (route) => route.abort('connectionrefused'));
  await page.evaluate(() => window.dispatchEvent(new Event('visibilitychange')));
  const banner = page.getByRole('region', { name: 'Connection problem' });
  await expect(banner).toBeVisible();
  await expect(banner).toContainText('Can’t reach the Interborough server.');

  // Old data, controls inert: the same sentence, the same runs, Skip held.
  await expect(sentence).toContainText('every day at 3:00\u00a0AM');
  await expect(upcoming).toHaveCount(rows);
  await expect(skip).toBeDisabled();
  await expect(runsList(page).locator('li[data-cinder-kind="now"]')).toBeVisible();
  await captureForDesignReview(page, {
    route: '/schedules/:schedule',
    state: 'stale',
    source: SOURCE,
  });
  await checkA11y('schedule detail, shown stale');
});
