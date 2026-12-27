/**
 * The Runs list (`/runs`) on the sample world (`fixtures/sample-world-seed.ts`, the showcase host) at
 * the browser's sample clock, Monday, Nov 2, 10:46 AM Central time (COR-2017, design rows 10k, 10l,
 * 10q, 10r, 12r to 12v, 14m, 14n, 14p, 14s, 15d, 52v to 52z, 53b, 05t to 05y, 06w and 07j): the list
 * on a phone, a tablet and in the dark, and each state of it that is not a list of rows (first use,
 * filtered to nothing, loading, still loading, canceled, failing, and a server that stopped
 * answering). The sample world's run list is All 19 = Waiting on you 2 + Done 15 + Failed 1 +
 * Canceled 1, and a chat another spec runs on the shared showcase host adds a Done run (and one to
 * All), so the Done count is read from the page and All is checked against it. A state the sample world does not hold is made by answering the Bureau's own operation
 * with what a different world would answer, and each is captured for the design review under its own
 * name. The timings the placeholders keep (nothing for 300 ms, a status line at 10 s) are driven with
 * the page's clock, never slept.
 */
import type { Locator, Page, Route, TestInfo } from '@playwright/test';

import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import { SAMPLE_NOW, SAMPLE_NOW_MILLISECONDS, SAMPLE_TIME_ZONE } from '~/fixtures/sample-now.ts';
import { readSampleWorldRecords } from '~/fixtures/sample-world-records.ts';
import { designReviewCaptureDirectory } from '~/scripts/environment-configuration.ts';
import { SIGNAL_WAIT_WORD } from '~/src/application/copy/tasks.ts';
import { assertedWidths } from './asserted-widths.ts';
import { rewriteBureauAnswer } from './bureau-answer-support.ts';
import { captureForDesignReview } from './design-review-capture.ts';
import { E2E_SHOWCASE_URL } from './e2e-constants.ts';
import { expect, loggedFailedResponse, test } from './fixtures.ts';
import { readBoxes } from './read-boxes.ts';
import { textLines } from './text-lines.ts';

test.use({ baseURL: E2E_SHOWCASE_URL, timezoneId: SAMPLE_TIME_ZONE });

const SOURCE = 'runs-states.spec.ts';
/**
 * What the Runs list says (a missed run's cadence line, the sentence for an agent and an origin that
 * match nothing, the Running, Waiting and Scheduled rows) is read in-process by `run-list.test.ts`,
 * `run-list-states.test.ts`, `missed-runs.test.ts` and `run-rows-list.test.ts`, so those cases run
 * only while the design review captures. Every night the browser keeps the list's layout, its axe
 * passes, its loading and failing states and the outage.
 */
const CAPTURING = designReviewCaptureDirectory() !== undefined;
test('Cinder choice facet control on Runs /runs', async ({ page }) => {
  await openRuns(page);
  await page
    .getByRole('search', { name: 'Filter runs' })
    .getByRole('button', { name: 'Started by', exact: true })
    .click();
  await expect(page.getByRole('dialog', { name: 'Started by' })).toBeVisible();
  await captureForDesignReview(page, {
    route: '/runs',
    state: 'choice facet open',
    source: SOURCE,
  });
});
const WIDTHS = assertedWidths([1280, 1920, 375] as const);
/** Every request the page makes of the host, which a test takes away to make the server stop answering. */
const HOST_REQUESTS = /\/(v1|bureau|api)\/|\/jsonrpc$/;

test('/runs cost text shares a trailing edge on desktop and stays visible on a phone', async ({
  page,
}) => {
  const costs = [12.3456, 0.0042, 3.4];
  await page.route('**/jsonrpc', async (route) => {
    const body = JSON.parse(route.request().postData() ?? '{}') as {
      method?: string;
      params?: Record<string, unknown>;
    };
    if (body.method !== 'bureau.tasks.list') return route.fallback();
    const response = await route.fetch();
    const answer = (await response.json()) as {
      result?: { tasks?: Array<Record<string, unknown>> };
    };
    const tasks = costs.map((costUsd, index) => {
      const at = `2026-11-02T16:${String(45 - index).padStart(2, '0')}:00.000Z`;
      return {
        id: `run-cost-edge-${index}`,
        contextId: `run-cost-edge-${index}`,
        agentName: 'tool-runner',
        owner: 'anonymous:local',
        actor: null,
        kind: 'chat',
        origin: { kind: 'api' },
        status: 'completed',
        finishReason: 'stop',
        statusMessage: null,
        createdAt: at,
        updatedAt: at,
        cleanup: null,
        openWaits: [],
        usage: { promptTokens: 8, completionTokens: 2, totalTokens: 10, costUsd },
      };
    });
    await route.fulfill({
      response,
      json: {
        ...answer,
        result: { ...answer.result, tasks: [...tasks, ...(answer.result?.tasks ?? [])] },
      },
    });
  });
  for (const width of [1280, 1920, 375]) {
    await openRuns(page, width);
    const selectors = costs.map(
      (_, index) => `main [data-run="run-cost-edge-${index}"] [data-testid="run-cost"]`,
    );
    for (const selector of selectors) await expect(page.locator(selector)).toBeVisible();
    if (width === 375) {
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= document.documentElement.clientWidth,
        ),
      ).toBe(true);
      continue;
    }
    const edges = await page.locator(selectors.join(', ')).evaluateAll((elements) =>
      elements.map((element) => {
        const range = document.createRange();
        range.selectNodeContents(element);
        return range.getBoundingClientRect().right;
      }),
    );
    expect(edges).toHaveLength(costs.length);
    console.log(`Runs cost text right edges at ${width}px: ${edges.join(', ')}`);
    expect(Math.max(...edges) - Math.min(...edges)).toBeLessThanOrEqual(0.5);
  }
});

/**
 * The runs the sample world holds, as the segments count them and PageRuns draws them (owner
 * decision, COR-2423, 2026-11-19): All 19, the 4472 refund one row (its approval starts no run), and
 * the goal attempt's the one canceled run (the billing chat a restart ended has no run).
 */
const SEGMENTS = [
  ['All', 19],
  ['Waiting on you', 2],
  ['Running', 0],
  ['Done', 15],
  ['Failed', 1],
  ['Canceled', 1],
] as const;

/**
 * Expects every segment with the sample world's count. Done (and so All) also counts the chats
 * other specs ran on the shared host, which end Done, so Done is at least the world's and All is
 * exactly the sum of the other segments.
 */
async function expectSegmentCounts(scope: Page | Locator): Promise<void> {
  const done = scope.getByRole('radio', { name: /^Done\s*,\s*\d+$/ });
  await expect(done).toBeVisible();
  const doneText = (await done.textContent()) ?? '';
  const doneCount = Number(/(\d+)\s*$/.exec(doneText)?.[1]);
  expect(doneCount).toBeGreaterThanOrEqual(15);
  let total = doneCount;
  for (const [word, count] of SEGMENTS) {
    if (word === 'All' || word === 'Done') continue;
    total += count;
    await expect(
      scope.getByRole('radio', { name: new RegExp(`^${word}\\s*,\\s*${String(count)}$`) }),
    ).toBeVisible();
  }
  await expect(
    scope.getByRole('radio', { name: new RegExp(`^All\\s*,\\s*${String(total)}$`) }),
  ).toBeVisible();
}

/** Opens the list at `width` and waits until the runs are listed. */
async function openRuns(page: Page, width = 1280, path = '/runs'): Promise<void> {
  await page.clock.setFixedTime(SAMPLE_NOW);
  await resizeAndSettle(page, { width, height: 900 });
  await page.goto(path);
  await expect(page.locator('main li[data-run]').first()).toBeVisible();
}

/**
 * The missed-runs group row's date ("Oct 30") and its "Show" each take one line, side by side on the
 * title's line: a phone's narrow time cell never breaks them ("Sh / ow", COR-2181).
 */
async function expectGroupRowOnOneLine(page: Page): Promise<void> {
  const group = page.locator('main li.cinder-stacked-list-item--group').first();
  await expect(group).toBeVisible();
  const cell = group.locator('.cinder-stacked-list-item__time');
  const disclosure = cell.locator('.cinder-stacked-list-item__disclosure');
  await expect(disclosure).toContainText('Show');
  const show = await textLines(disclosure);
  const whole = await textLines(cell);
  const title = await textLines(group.locator('.cinder-stacked-list-item__title'));
  expect(show.lines, 'Show is one line').toBe(1);
  expect(whole.lines, 'the date and Show share one line').toBe(1);
  // The cell sits on the title's baseline in a smaller face, so the middles differ by a few pixels.
  expect(Math.abs(whole.middle - title.middle), 'on the title’s line').toBeLessThan(8);
}

async function expectCompactMissedRuns(
  page: Page,
  width: number,
  testInfo: TestInfo,
): Promise<void> {
  const row = page.locator('main li[data-missed-schedule]');
  await expect(row).toBeVisible();
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  const lineTwo = row.locator('.cinder-stacked-list-item__line-two');
  const show = row.locator('.cinder-stacked-list-item__disclosure');
  const read = await row.evaluate((element) => {
    const meta = element.querySelector('.cinder-stacked-list-item__meta');
    const title = element.querySelector('.cinder-stacked-list-item__title');
    const inline = element.querySelector('.cinder-stacked-list-item__status-inline');
    if (!meta || !title) throw new Error('Missing seeded Missed runs text');
    const range = document.createRange();
    range.selectNodeContents(meta);
    const fragments = [...range.getClientRects()]
      .filter((rect) => rect.width > 0 && rect.height > 0)
      .map(({ left, top, height }) => ({ left, top, middle: top + height / 2 }));
    return {
      viewportWidth: window.innerWidth,
      schedule: element.getAttribute('data-missed-schedule'),
      titleLeft: title.getBoundingClientRect().left,
      inlineBottom: inline?.getBoundingClientRect().bottom,
      fragmentCount: fragments.length,
      fragments,
    };
  });
  await testInfo.attach(`Missed runs geometry at ${width}px.json`, {
    body: JSON.stringify(read, null, 2),
    contentType: 'application/json',
  });
  await testInfo.attach(`Missed runs row at ${width}px.png`, {
    body: await row.screenshot(),
    contentType: 'image/png',
  });

  expect(read.viewportWidth).toBe(width);
  await expect(lineTwo).toBeVisible();
  await expect(lineTwo).toHaveText(/^\s*Missed runs,?\s*4\s*Schedule\s+Assistant\s*$/);
  await expect(row.locator('.cinder-stacked-list-item__status-inline')).toHaveCount(1);
  await expect(row.locator('.cinder-stacked-list-item__time')).toContainText('Since Oct 30');
  await expect(show).toBeVisible();
  await expect(show).toBeEnabled();
  expect(read.fragmentCount).toBeGreaterThanOrEqual(1);
  for (const [index, fragment] of read.fragments.entries()) {
    // Beside the status, or after another fact on the same line: only a line's own start is held to
    // the title's edge. A first fragment below the status starts a line.
    if (fragment.middle <= (read.inlineBottom ?? 0)) continue;
    const before = read.fragments[index - 1];
    if (before !== undefined && Math.abs(before.middle - fragment.middle) < 2) continue;
    expect(Math.abs(fragment.left - read.titleLeft)).toBeLessThanOrEqual(0.5);
  }
}

/** Answers the Bureau operation `method` with `answer`, and leaves every other operation to the host. */
async function answerOperation(
  page: Page,
  method: string,
  answer: (route: Route, id: unknown) => Promise<void> | void,
): Promise<void> {
  await page.route('**/jsonrpc', async (route) => {
    const body = JSON.parse(route.request().postData() ?? '{}') as {
      method?: string;
      id?: unknown;
    };
    if (body.method === method) {
      await answer(route, body.id);
      return;
    }
    await route.fallback();
  });
}

/** The header's "+": a secondary icon button named for what it starts. */
const headerCreate = (page: Page) => page.locator('main .cinder-page-header__create');
/** Every primary button or link on the page, which a list page keeps to the one its state offers. */
const primaries = (page: Page) => page.locator('main .button-variant-primary');
const filterBar = (page: Page) => page.getByRole('search', { name: 'Filter runs' });

for (const { width, touch, reach } of [
  { width: 1280, touch: false, reach: 12 },
  { width: 375, touch: true, reach: 22 },
]) {
  test.describe(`/runs: Missed runs disclosure at ${width}px`, () => {
    test.use({ hasTouch: touch });

    test('hits the center and both vertical edges (COR-2875)', async ({ page }, testInfo) => {
      await openRuns(page, width);
      const missed = page.locator('main li[data-missed-schedule]');
      const show = missed.locator('.cinder-stacked-list-item__disclosure');
      const disclosure = missed.locator('details');
      await expect(show).toHaveText('Show', { useInnerText: true });
      await expect(disclosure).toHaveJSProperty('open', false);
      await page.evaluate(() => document.fonts.ready.then(() => undefined));
      expect(await page.evaluate(() => matchMedia('(pointer: coarse)').matches)).toBe(touch);
      expect(await page.evaluate(() => matchMedia('(pointer: fine)').matches)).toBe(!touch);

      const measurements = await show.evaluate((button, offset) => {
        const row = button.closest('li[data-missed-schedule]');
        const date = button.parentElement?.querySelector('time');
        if (!row || !date) throw new Error('The Missed runs disclosure has no row or date');

        const rectangle = (element: Element) => {
          const { x, y, width, height } = element.getBoundingClientRect();
          return { x, y, width, height };
        };
        const show = rectangle(button);
        const centerX = show.x + show.width / 2;
        const centerY = show.y + show.height / 2;
        const pointAt = (delta: number) => {
          const y = centerY + delta;
          const hit = document.elementFromPoint(centerX, y);
          return {
            x: centerX,
            y,
            owned: button.contains(hit),
            hit: hit?.getAttribute('class') || hit?.localName,
          };
        };
        return {
          row: rectangle(row),
          show,
          date: rectangle(date),
          points: { upper: pointAt(-offset), center: pointAt(0), lower: pointAt(offset) },
        };
      }, reach);
      await testInfo.attach('missed-runs-disclosure-geometry.json', {
        body: JSON.stringify(measurements, null, 2),
        contentType: 'application/json',
      });
      for (const point of Object.values(measurements.points)) {
        expect(point.owned, `(${point.x}, ${point.y}) hit ${point.hit ?? 'nothing'}`).toBe(true);
      }

      const lowerEdge = measurements.points.lower;
      if (touch) await page.touchscreen.tap(lowerEdge.x, lowerEdge.y);
      else await page.mouse.click(lowerEdge.x, lowerEdge.y);
      const occurrences = missed.getByRole('list', { name: 'Missed occurrences' });
      await expect(show).toHaveText('Hide', { useInnerText: true });
      await expect(disclosure).toHaveJSProperty('open', true);
      await expect(occurrences).toBeVisible();
      if (touch) await show.tap();
      else await show.click();
      await expect(disclosure).toHaveJSProperty('open', false);
      await expect(occurrences).toBeHidden();
    });
  });
}

test('/runs: every desktop facet has a working direct control (COR-2887)', async ({ page }) => {
  await openRuns(page, 1920);
  const bar = filterBar(page);
  const status = page.getByRole('radiogroup', { name: 'Status', exact: true });
  await expectSegmentCounts(status);
  await expect(bar.getByRole('radiogroup', { name: 'Status', exact: true })).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(1920);
  await expect(bar.getByRole('button', { name: /^Filter(?:,|$)/ })).toHaveCount(0);
  await captureForDesignReview(page, { route: '/runs', state: 'desktop facets', source: SOURCE });

  await status.getByRole('radio', { name: /^Failed\s*,/ }).click();
  await expect(page).toHaveURL(/status=failed/);
  await status.getByRole('radio', { name: /^All\s*,/ }).click();
  await expect(page).toHaveURL(/\/runs$/);

  for (const [facet, option, query] of [
    ['Started by', 'Chats', 'startedBy=chat'],
    ['Workflow', 'Chat with an agent', 'workflow=agentRun'],
    ['Agent', 'Assistant', 'agent=assistant'],
  ] as const) {
    await bar.getByRole('button', { name: facet, exact: true }).click();
    const choices = page.getByRole('dialog', { name: facet });
    await choices.getByRole('radio', { name: option, exact: true }).click();
    await expect(page).toHaveURL(new RegExp(query));
    await page.keyboard.press('Escape');
    await expect(choices).toBeHidden();
    await bar.getByRole('button', { name: `Remove filter: ${facet}: ${option}` }).click();
    await expect(page).toHaveURL(/\/runs$/);
  }

  const search = bar.getByRole('searchbox', { name: 'Search runs' });
  await search.fill('refund');
  await expect(page).toHaveURL(/q=refund/);
  await search.fill('');
  await expect(page).toHaveURL(/\/runs$/);

  for (const [name, query] of [
    [/^Needs attention/, /attention=1/],
    [/^Retrying$/, /retrying=true/],
  ] as const) {
    const toggle = bar.getByRole('button', { name });
    await toggle.click();
    await expect(page).toHaveURL(query);
    await expect(toggle).toHaveAttribute('aria-pressed', 'true');
    await toggle.click();
    await expect(page).toHaveURL(/\/runs$/);
  }

  const step = bar.getByRole('combobox', { name: 'Failed at step' });
  await step.fill('Collect merged changes');
  await step.press('Enter');
  await expect(page).toHaveURL(/failedStep=Collect\+merged\+changes/);
  await expect(step).toHaveValue('Collect merged changes');
  await expect(bar.getByRole('button', { name: /^Filter(?:,|$)/ })).toHaveCount(0);
});

// Every title names `/runs`, so a design review's route filter (`--grep '/runs'`) runs it.
test.describe('/runs: the list on a phone, a tablet and in the dark', () => {
  test('on a phone is two-line rows under day bands with a Status select, Filter and a labelled Start run (05t, 05v)', async ({
    page,
    checkA11y,
  }, testInfo) => {
    await openRuns(page, 375);
    const main = page.locator('main');
    await expect(main.getByRole('heading', { level: 1, name: 'Runs' })).toBeVisible();
    await expect(main.getByText('What your agents have done, newest first.')).toBeHidden();
    await expect(headerCreate(page)).toContainClass('button-variant-primary');
    await expect(headerCreate(page)).toHaveText('Start run');
    // The segments fold into one select and the chips into a Filter menu.
    await expect(filterBar(page).locator('.cinder-filter-bar__segments-select')).toContainText(
      'Status: All',
    );
    await expect(filterBar(page).getByRole('button', { name: 'Filter' })).toBeVisible();
    await expect(filterBar(page).getByRole('radio')).toHaveCount(0);
    // The day bands name the zone at the right.
    const bands = main.locator('.cinder-data-list-group__header');
    await expect(bands.nth(0)).toHaveText(/^Today, Monday, Nov 2\s*Central time$/);
    await expect(bands.nth(1)).toHaveText(/^Yesterday, Sunday, Nov 1\s*Central time$/);
    const scrolls = await page.evaluate(
      () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
    );
    expect(scrolls, 'the page never scrolls sideways').toBe(false);
    const geometry = await readBoxes(page, {
      outlet: page.locator('.weft-shell-outlet'),
      start: headerCreate(page),
      filter: filterBar(page).getByRole('button', { name: 'Filter' }),
    });
    process.stdout.write(`COR-2880 /runs at 375px ${JSON.stringify(geometry)}\n`);
    for (const action of [geometry.start, geometry.filter]) {
      expect(action.x).toBeGreaterThanOrEqual(geometry.outlet.x - 1);
      expect(action.x + action.width).toBeLessThanOrEqual(
        geometry.outlet.x + geometry.outlet.width + 1,
      );
    }
    expect(
      await main.evaluate((element) => element.scrollWidth - element.clientWidth),
    ).toBeLessThanOrEqual(0);
    await expectCompactMissedRuns(page, 375, testInfo);
    await expectGroupRowOnOneLine(page);
    await captureForDesignReview(page, { route: '/runs', state: 'ready', source: SOURCE });
    await checkA11y('runs on a phone');

    const bar = filterBar(page);
    const step = page.getByRole('combobox', { name: 'Failed at step' });
    await expect(step).toHaveCount(0);
    await bar.getByRole('button', { name: 'Filter', exact: true }).click();
    const menu = page.getByRole('dialog', { name: 'Filter', exact: true });
    await menu.getByRole('button', { name: 'Failed at step' }).click();
    await step.fill('Collect merged changes');
    await step.press('Enter');
    await expect(page).toHaveURL(/failedStep=Collect\+merged\+changes/);
  });

  test('at 320 pixels the missed-runs row keeps compact meta and Show', async ({
    page,
  }, testInfo) => {
    await openRuns(page, 320);
    await expectCompactMissedRuns(page, 320, testInfo);
    await expectGroupRowOnOneLine(page);
  });

  test('on a tablet folds the segments into a Status select, keeps the Started by and Agent chips, and turns search into an icon button (05x, 05y)', async ({
    page,
    checkA11y,
  }) => {
    await openRuns(page, 768);
    const bar = filterBar(page);
    await expect(bar.locator('.cinder-filter-bar__segments-select')).toContainText('Status: All');
    await expect(bar.getByRole('radio')).toHaveCount(0);
    await expect(bar.getByRole('button', { name: 'Started by', exact: true })).toBeVisible();
    await expect(bar.getByRole('button', { name: 'Agent', exact: true })).toBeVisible();
    await expect(bar.getByRole('button', { name: 'Search runs' })).toBeVisible();
    await expect(headerCreate(page)).toContainClass('button-variant-primary');
    // The status leads each row in its fixed column, never on line two (05x): the rows follow the
    // window, which is no phone, though the rail leaves each row under 640px.
    const main = page.locator('main');
    const rows = main.locator('li[data-run], li[data-missed-schedule]');
    await expect(rows.first()).toBeVisible();
    await expect(main.locator('.cinder-stacked-list-item__status-inline')).toHaveCount(0);
    const { status, title } = await readBoxes(page, {
      status: rows.first().locator('.cinder-stacked-list-item__status'),
      title: rows.first().locator('.cinder-stacked-list-item__title'),
    });
    expect(status.x + status.width).toBeLessThanOrEqual(title.x + 1);
    // The missed runs' line two leaves the cadence out (05x).
    await expect(
      main.locator('li[data-missed-schedule] .cinder-stacked-list-item__line-two'),
    ).toHaveText('Schedule Assistant');
    await captureForDesignReview(page, { route: '/runs', state: 'ready', source: SOURCE });
    await checkA11y('runs on a tablet');
  });

  test('on a tablet with a Started by and an Agent filter applied, those chips stay in the row and the unapplied Workflow chip folds into the Filter menu (52x)', async ({
    page,
  }) => {
    // Filtered to nothing by Request human input and Interborough, as row 52x draws it: the row
    // cannot hold the two applied chips beside the Workflow chip. These are the longest labels the
    // showcase offers, so the row overflows by about 50 pixels in CI's Linux fonts and more in
    // macOS's. Shorter chips fit the 720-pixel row a 768-pixel tablet has since the tablet rail
    // went (COR-2647): Agent: Model switcher with Started by: Goals is 24 pixels short of
    // overflowing on Linux, and then nothing folds.
    await resizeAndSettle(page, { width: 768, height: 900 });
    await page.goto('/runs?agent=request-human-input&startedBy=system');
    const bar = filterBar(page);
    await expect(bar).toBeVisible();
    await expect(bar).toHaveAttribute('data-cinder-layout', 'medium');
    await expect(bar).toHaveAttribute('data-cinder-folded', '1');
    await expect(bar.getByRole('button', { name: /^Remove filter: Started by/ })).toBeVisible();
    await expect(bar.getByRole('button', { name: /^Remove filter: Agent/ })).toBeVisible();
    await expect(bar.getByRole('button', { name: 'Workflow', exact: true })).toHaveCount(0);
    await expect(bar.locator('.cinder-filter-bar__menu-button')).toBeVisible();
    await captureForDesignReview(page, {
      route: '/runs',
      state: 'filtered, tablet',
      source: SOURCE,
    });
  });

  if (CAPTURING) {
    test('wide, the missed runs say the schedule’s cadence (09q)', async ({ page }) => {
      await openRuns(page, 1280);
      await expect(
        page.locator('main li[data-missed-schedule] .cinder-stacked-list-item__line-two'),
      ).toHaveText(/^\s*Schedule\s+Assistant\s+Every day at .+\s*$/);
      // This ordinary ready frame owns the paired light and dark desktop captures. The dedicated
      // dark case below remains an accessibility and legibility check only.
      await captureForDesignReview(page, { route: '/runs', state: 'ready', source: SOURCE });
    });
  }

  test('in the dark keeps every segment with its count, the day bands and the rows legible (07j)', async ({
    page,
    checkA11y,
  }) => {
    await page.emulateMedia({ colorScheme: 'dark' });
    await openRuns(page, 1280);
    await expectSegmentCounts(page);
    await expect(page.locator('main .cinder-data-list-group__header').first()).toContainText(
      'Central time',
    );
    await checkA11y('runs in the dark');
  });
});

for (const width of WIDTHS) {
  test.describe(`/runs: the states of the list, at ${width} pixels`, () => {
    test('first use is "No runs yet" under the header’s Start run, with a secondary Chat with an agent (52v, 52w)', async ({
      page,
      checkA11y,
    }) => {
      await answerOperation(page, 'bureau.tasks.list', (route, id) =>
        route.fulfill({
          json: { jsonrpc: '2.0', id, result: { tasks: [], nextPageToken: null } },
        }),
      );
      await answerOperation(page, 'bureau.goals.list', (route, id) =>
        route.fulfill({ json: { jsonrpc: '2.0', id, result: { goals: [], nextOffset: null } } }),
      );
      await page.clock.setFixedTime(SAMPLE_NOW);
      await resizeAndSettle(page, { width, height: 900 });
      await page.goto('/runs');
      const main = page.locator('main');

      await expect(main.getByRole('heading', { level: 1, name: 'Runs' })).toBeVisible();
      await expect(main.getByRole('heading', { level: 2, name: 'No runs yet' })).toBeVisible();
      // The empty state is the page: no filter bar.
      await expect(filterBar(page)).toHaveCount(0);
      // The header's Start run is the one primary; the state repeats it not (owner, 2026-12-15).
      await expect(headerCreate(page)).toContainClass('button-variant-primary');
      await expect(
        main.locator('.cinder-empty-state').getByRole('link', { name: 'Start run' }),
      ).toHaveCount(0);
      await expect(main.getByRole('link', { name: 'Chat with an agent' })).toContainClass(
        'button-variant-secondary',
      );
      const disc = main.locator('.cinder-empty-state-icon');
      await expect(disc).toHaveCount(1);
      await expect(disc.locator('svg')).toHaveCount(1);

      await captureForDesignReview(page, { route: '/runs', state: 'first use', source: SOURCE });
      await checkA11y(`runs first use at ${width}px`);

      await headerCreate(page).click();
      await expect(page).toHaveURL(/\/runs\/new$/);
    });

    test('filtered to nothing keeps the bar, every segment at 0 and the chip, over a Clear filters state that names the agent (10q, 10r, 12r to 12t)', async ({
      page,
      checkA11y,
    }) => {
      await page.clock.setFixedTime(SAMPLE_NOW);
      await resizeAndSettle(page, { width, height: 900 });
      await page.goto('/runs?agent=model-switcher');
      const main = page.locator('main');

      await expect(
        main.getByRole('heading', { level: 2, name: 'No runs match these filters' }),
      ).toBeVisible();
      await expect(main).toContainText('Model switcher has no runs. Try another agent.');
      await expect(headerCreate(page)).toContainClass('button-variant-primary');
      if (width >= 1024) {
        // The bar draws its segments as radios when its row fits; with the Workflow and Started by
        // chips beside the Agent chip it steps down to a Status select that holds the same counts.
        const status = main.getByRole('combobox', { name: 'Status' });
        if ((await main.getByRole('radio').count()) > 0 || (await status.count()) === 0) {
          for (const [word] of SEGMENTS) {
            await expect(
              main.getByRole('radio', { name: new RegExp(`^${word}\\s*,\\s*0$`) }),
            ).toBeVisible();
          }
          await expect(main.getByRole('radio', { name: /^Waiting\s*,/ })).toHaveCount(0);
        } else {
          await status.click();
          for (const [word] of SEGMENTS) {
            await expect(
              page.getByRole('option', { name: new RegExp(`^${word}\\s*0$`) }),
            ).toBeVisible();
          }
          await expect(page.getByRole('option', { name: /^Waiting\s*\d/ })).toHaveCount(0);
          await page.keyboard.press('Escape');
        }
        await expect(
          main.getByRole('button', { name: 'Agent: Model switcher', exact: true }),
        ).toBeVisible();
      }
      // A neutral disc with a funnel, and the secondary Clear filters as the only action.
      const state = main.locator('.cinder-empty-state');
      await expect(state).toHaveAttribute('data-cinder-kind', 'filtered');
      await expect(state.getByRole('button')).toHaveCount(1);
      const clear = state.getByRole('button', { name: 'Clear filters' });
      await expect(clear).toContainClass('button-variant-secondary');
      await expect(primaries(page)).toHaveCount(1);

      await captureForDesignReview(page, {
        route: '/runs',
        state: 'filtered to nothing',
        source: SOURCE,
      });
      await checkA11y(`runs filtered to nothing at ${width}px`);

      await clear.click();
      await expect(page).toHaveURL(/\/runs$/);
      await expect(main.locator('li[data-run]').first()).toBeVisible();
    });

    if (CAPTURING) {
      test('an agent and an origin together are named in the sentence (52x, 52y)', async ({
        page,
      }) => {
        await page.clock.setFixedTime(SAMPLE_NOW);
        await resizeAndSettle(page, { width, height: 900 });
        await page.goto('/runs?agent=model-switcher&startedBy=goal');
        const main = page.locator('main');
        await expect(main).toContainText(
          'Model switcher has no runs started by a goal. Try another agent or origin.',
        );
        await expect(headerCreate(page)).toBeVisible();
        await captureForDesignReview(page, {
          route: '/runs',
          state: 'filtered to nothing (agent and origin)',
          source: SOURCE,
        });
      });
    }

    test('failing is the full error state under the header, with Try again as the only primary and Check Health beside it (12u, 12v, 14s, 53b)', async ({
      page,
      pageErrors,
      checkA11y,
    }) => {
      // The test answers the runs' read with a 500, and Chromium logs each such response.
      pageErrors.expectEvery({
        pattern: loggedFailedResponse(500, /\/jsonrpc/),
        reason: 'the test answers the runs list with a 500',
      });
      await answerOperation(page, 'bureau.tasks.list', (route) =>
        route.fulfill({ status: 500, json: { error: 'The server broke.' } }),
      );
      await page.clock.setFixedTime(SAMPLE_NOW);
      await resizeAndSettle(page, { width, height: 900 });
      await page.goto('/runs');
      const main = page.locator('main');

      await expect(
        main.getByRole('heading', { level: 2, name: 'Couldn’t load runs' }),
      ).toBeVisible();
      await expect(main.getByRole('heading', { level: 1, name: 'Runs' })).toBeVisible();
      await expect(main).toContainText(/\(500\)/);
      // The full state replaces the list: no rows, no filter bar, and no banner beside it.
      await expect(main.locator('li[data-run]')).toHaveCount(0);
      await expect(filterBar(page)).toHaveCount(0);
      await expect(main.getByRole('region', { name: /problem/ })).toHaveCount(0);
      await expect(primaries(page)).toHaveCount(1);
      await expect(primaries(page).first()).toHaveText('Try again');
      await expect(main.getByRole('link', { name: 'Check Health' })).toContainClass(
        'button-variant-secondary',
      );
      await expect(main.getByText('Show the error details')).toBeVisible();
      // The header's "+" is the secondary icon button, muted: inert, so Try again is the one strong action.
      await expect(headerCreate(page)).toContainClass('button-variant-secondary');
      await expect(headerCreate(page)).toHaveAttribute('aria-disabled', 'true');

      await captureForDesignReview(page, { route: '/runs', state: 'failing', source: SOURCE });
      await checkA11y(`runs failing at ${width}px`);

      // The server comes back, and Try again reads the runs.
      await page.unroute('**/jsonrpc');
      await primaries(page).first().click();
      await expect(main.locator('li[data-run]').first()).toBeVisible();
      await expect(headerCreate(page)).not.toHaveAttribute('aria-disabled', 'true');
    });
  });
}

/** A workflow instance's task, as `bureau.tasks.list` answers it, for the states the sample world lacks. */
function instanceTask(
  id: string,
  type: string,
  fields: {
    readonly createdAt: string;
    readonly status: 'working';
    readonly steps: { readonly total: number; readonly at: number };
    readonly awaitingSignal?: string;
    readonly wakeAt?: string;
    readonly scheduleName?: string;
    /** The agent its steps run as, which line two names after the kind (10h). */
    readonly agentName: string;
  },
) {
  return {
    id,
    contextId: id,
    agentName: fields.agentName,
    owner: 'anonymous:local',
    actor: null,
    kind: 'catalog',
    origin: null,
    status: fields.status,
    finishReason: null,
    statusMessage: null,
    createdAt: fields.createdAt,
    updatedAt: fields.createdAt,
    cleanup: null,
    openWaits: [],
    wakeAt: fields.wakeAt ?? null,
    workflow: {
      type,
      scheduleId: null,
      scheduleName: fields.scheduleName ?? null,
      tick: null,
      steps: fields.steps,
      awaitingSignal: fields.awaitingSignal ?? null,
    },
  };
}

/**
 * A schedule's own run, as `bureau.tasks.list` answers it: started by the scheduler for the
 * schedule `scheduleId`, and asleep until `wakeAt`, so the list reads it Scheduled (row 10h).
 */
function scheduleRunTask(
  id: string,
  scheduleId: string,
  fields: { readonly createdAt: string; readonly wakeAt: string; readonly agentName: string },
) {
  return {
    id,
    contextId: id,
    agentName: fields.agentName,
    owner: 'anonymous:local',
    actor: 'system:scheduler',
    kind: 'schedule-fire',
    origin: { kind: 'schedule', scheduleId, fireId: `${id}-fire` },
    status: 'working',
    finishReason: null,
    statusMessage: null,
    createdAt: fields.createdAt,
    updatedAt: fields.createdAt,
    cleanup: null,
    openWaits: [],
    wakeAt: fields.wakeAt,
  };
}

/** The task of the step an instance is at, which names the agent the step runs as. */
function stepTask(instance: ReturnType<typeof instanceTask>, agentName: string) {
  return {
    ...instance,
    id: `${instance.id}-step`,
    contextId: `${instance.id}-step`,
    agentName,
    origin: { kind: 'parent', parentRunId: instance.id },
    workflow: undefined,
  };
}

for (const width of WIDTHS) {
  if (CAPTURING) {
    test(`/runs: the row states the sample world lacks, a Running, a Waiting for a signal and a Scheduled row, at ${width} pixels (10h)`, async ({
      page,
    }) => {
      // The sample world's own runs, with three more the Bureau would list in a busier world: a
      // workflow running at step 2 of 4, one parked on the signal notes-approved, and one asleep until
      // its due time (Monday, Nov 2, 11:00 AM Central, after the sample clock's 10:46 AM).
      const instances = [
        instanceTask('row-states-running', 'release-notes', {
          createdAt: '2026-11-02T16:31:00.000Z',
          status: 'working',
          steps: { total: 4, at: 2 },
          agentName: 'assistant',
        }),
        instanceTask('row-states-waiting', 'release-notes', {
          createdAt: '2026-11-02T16:20:00.000Z',
          status: 'working',
          steps: { total: 4, at: 2 },
          awaitingSignal: 'notes-approved',
          agentName: 'assistant',
        }),
      ];
      // Each instance with the task of the step it is at, which names the agent that step runs as,
      // and the Weekly refund audit schedule's own run, due at 11:00 AM: a schedule's row, which says
      // what holds the schedule (its Order refund file can't load, and no provider is connected).
      const world = await readSampleWorldRecords(E2E_SHOWCASE_URL);
      const extra = [
        ...instances.flatMap((instance) => [instance, stepTask(instance, instance.agentName)]),
        scheduleRunTask('row-states-scheduled', world.schedules.weeklyRefundAudit, {
          createdAt: '2026-11-02T16:40:00.000Z',
          wakeAt: '2026-11-02T17:00:00.000Z',
          agentName: 'tool-runner',
        }),
      ];
      await rewriteBureauAnswer(page, 'bureau.tasks.list', (listing) => {
        const tasks = (listing['tasks'] as unknown[] | undefined) ?? [];
        return { ...listing, tasks: [...tasks, ...extra] };
      });
      await page.clock.setFixedTime(SAMPLE_NOW);
      await resizeAndSettle(page, { width, height: 900 });
      await page.goto('/runs');
      const main = page.locator('main');
      await expect(main.locator('li[data-run="row-states-running"]')).toBeVisible();
      await expect(main.locator('li[data-run="row-states-running"]')).toHaveAttribute(
        'data-status',
        'Running',
      );
      await expect(main.locator('li[data-run="row-states-waiting"]')).toHaveAttribute(
        'data-status',
        SIGNAL_WAIT_WORD,
      );
      const scheduled = main.locator('li[data-run="row-states-scheduled"]');
      await expect(scheduled).toHaveAttribute('data-status', 'Scheduled');
      // A schedule's row, as 10h draws it: named by the schedule, and what holds it before its agent.
      await expect(scheduled.locator('.cinder-stacked-list-item__title')).toHaveText(
        'Weekly refund audit',
      );
      const lineTwo = scheduled.locator('.cinder-stacked-list-item__line-two');
      await expect(lineTwo).toContainText('Schedule');
      await expect(lineTwo).toContainText('Order refund can’t load');
      await expect(lineTwo).toContainText('No provider is connected');
      await expect(lineTwo).toContainText('Tool runner');
      await expect(lineTwo).toContainText('Due today at 11:00\u00a0AM');
      await captureForDesignReview(page, { route: '/runs', state: 'row states', source: SOURCE });
    });
  }
}

test.describe('/runs: a read in progress (10k, 10l, 14m, 14n, 14p, 52z)', () => {
  /** Holds every read of the runs until `release`, with the page's clock paused at the sample instant. */
  async function openLoading(page: Page, width: number): Promise<() => void> {
    await page.clock.install({ time: SAMPLE_NOW_MILLISECONDS - 1_000 });
    await page.clock.pauseAt(SAMPLE_NOW);
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    await answerOperation(page, 'bureau.tasks.list', async (route) => {
      await gate;
      await route.fallback().catch(() => undefined);
    });
    await resizeAndSettle(page, { width, height: 900 });
    await page.goto('/runs');
    // The placeholders' timers start when the page mounts, so the clock is moved only after it has.
    await expect(
      page.locator('main').getByRole('heading', { level: 1, name: 'Runs' }),
    ).toBeVisible();
    return release;
  }

  test('is skeleton rows under the live header and "+", after 300 ms, with the six segments and no counts', async ({
    page,
    checkA11y,
  }) => {
    const release = await openLoading(page, 1280);
    const main = page.locator('main');
    await expect(main.getByRole('heading', { level: 1, name: 'Runs' })).toBeVisible();
    await expect(headerCreate(page)).toBeVisible();
    await expect(headerCreate(page)).not.toHaveAttribute('aria-disabled', 'true');
    await expect(main.locator('.cinder-skeleton-list')).toHaveCount(0);
    await expect(filterBar(page)).toHaveCount(0);

    await page.clock.runFor(300);
    await expect(main.locator('.cinder-skeleton-list')).toBeVisible();
    await expect(main.locator('.cinder-skeleton-day-band')).toHaveCount(1);
    await expect(main.locator('.cinder-skeleton-row')).not.toHaveCount(0);
    for (const [word] of SEGMENTS) {
      await expect(
        main.getByRole('radio', { name: new RegExp(`^${word}\\s*,\\s*loading$`) }),
      ).toBeVisible();
    }
    await expect(main.locator('li[data-run]')).toHaveCount(0);

    await captureForDesignReview(page, { route: '/runs', state: 'loading', source: SOURCE });
    // The accessibility check waits on animation frames, which a paused clock never runs.
    await page.clock.resume();
    await checkA11y('runs loading');
    release();
    await expect(main.locator('li[data-run]').first()).toBeVisible();
    await expect(main.locator('.cinder-skeleton-row')).toHaveCount(0);
  });

  test('in the narrow bar form is skeleton rows under the real day band, with a Status select and a Filter button (52z)', async ({
    page,
  }) => {
    // A phone's width, where the bar takes its narrow form; the capture repeats it at 320 pixels.
    const release = await openLoading(page, 375);
    const main = page.locator('main');
    await expect(main.locator('.cinder-skeleton-row')).toHaveCount(0);
    await page.clock.runFor(300);
    // Nothing is drawn for the first 300 ms: the capture waits for the skeleton rows, and proves
    // them again after its own resize to 320 pixels.
    const skeletonDrawn = async (shown: Page) => {
      const shownMain = shown.locator('main');
      await expect(shownMain.locator('.cinder-skeleton-row').first()).toBeVisible();
      await expect(shownMain.locator('.cinder-skeleton-day-band')).toHaveCount(1);
    };
    await skeletonDrawn(page);
    // The narrow bar: a Status select with no count, and a Filter button.
    const bar = filterBar(page);
    await expect(bar.getByRole('button', { name: /^Filter/ })).toBeVisible();
    await expect(bar).toContainText('Status');
    await expect(main.getByRole('heading', { level: 1, name: 'Runs' })).toBeVisible();
    await captureForDesignReview(page, {
      route: '/runs',
      state: 'loading, narrow bar',
      source: SOURCE,
      ready: skeletonDrawn,
    });
    await page.clock.resume();
    release();
    await expect(main.locator('li[data-run]').first()).toBeVisible();
  });

  test('keeps the Started by menu open when loading finishes (runs filter race)', async ({
    page,
  }) => {
    const release = await openLoading(page, 1280);
    try {
      const main = page.locator('main');
      const chip = filterBar(page).getByRole('button', { name: 'Started by', exact: true });
      const choices = page.locator('.cinder-filter-bar__options');
      await page.clock.runFor(300);

      await chip.click();
      await expect(choices).toBeVisible();

      await page.clock.resume();
      release();
      await expect(main.locator('li[data-run]').first()).toBeVisible();
      expect(await chip.getAttribute('aria-expanded')).toBe('true');
      await expect(choices).toBeVisible();
      await captureForDesignReview(page, {
        route: '/runs',
        state: 'filter menu open after loading',
        source: SOURCE,
      });
      await choices.getByText('Schedules', { exact: true }).click();
      await expect(page).toHaveURL(/startedBy=schedule/);
    } finally {
      release();
    }
  });

  test('says it is taking longer than usual after 10 s, and Cancel leaves Loading canceled with Try again', async ({
    page,
    checkA11y,
  }) => {
    const release = await openLoading(page, 1280);
    const main = page.locator('main');
    await page.clock.runFor(300);
    await expect(main.locator('.cinder-skeleton-list')).toBeVisible();
    await expect(main).not.toContainText('Still loading runs.');

    await page.clock.runFor(10_000);
    await expect(main).toContainText('Still loading runs. This is taking longer than usual.');
    await captureForDesignReview(page, { route: '/runs', state: 'still loading', source: SOURCE });

    await main.getByRole('button', { name: 'Cancel' }).click();
    await expect(main.getByRole('heading', { level: 2, name: 'Loading canceled' })).toBeVisible();
    await expect(main).toContainText(
      'Runs didn’t finish loading. Nothing is missing; it just wasn’t fetched.',
    );
    // The header and the six segments stay; nothing that had data is blanked.
    await expect(main.getByRole('heading', { level: 1, name: 'Runs' })).toBeVisible();
    for (const [word] of SEGMENTS) {
      await expect(
        main.getByRole('radio', { name: new RegExp(`^${word}\\s*,\\s*loading$`) }),
      ).toBeVisible();
    }
    await expect(main.locator('.cinder-skeleton-row')).toHaveCount(0);
    const retry = main.getByRole('button', { name: 'Try again' });
    await expect(retry).toContainClass('button-variant-primary');
    await captureForDesignReview(page, {
      route: '/runs',
      state: 'loading canceled',
      source: SOURCE,
    });
    await page.clock.resume();
    await checkA11y('runs loading canceled');

    release();
    await retry.click();
    await expect(main.locator('li[data-run]').first()).toBeVisible();
  });
});

if (CAPTURING) {
  test('/runs: filtered to nothing on a tablet keeps the bar with the Status select and both applied chips (52x)', async ({
    page,
  }) => {
    await page.clock.setFixedTime(SAMPLE_NOW);
    await resizeAndSettle(page, { width: 768, height: 900 });
    await page.goto('/runs?agent=model-switcher&startedBy=goal');
    const main = page.locator('main');
    await expect(main).toContainText(
      'Model switcher has no runs started by a goal. Try another agent or origin.',
    );
    await expect(filterBar(page)).toBeVisible();
    await captureForDesignReview(page, {
      route: '/runs',
      state: 'filtered to nothing, tablet',
      source: SOURCE,
    });
  });
}

test('/runs: a server that stops answering over the list keeps it at full contrast and holds the header "+" with its reason (06w, 15d)', async ({
  page,
  pageErrors,
}) => {
  // The refusals this test causes on purpose are the routed host's, however many the page makes
  // while the outage lasts. They are declared here, where the outage starts, so a timeout further
  // on shows its own failure and not these lines, and a refusal from anywhere else still fails.
  const refused = 'net::ERR_CONNECTION_REFUSED';
  const hostAddress = '\\S*(?:/(?:v1|bureau|api)/|/jsonrpc)\\S*?';
  const reason = 'the test took the page’s network away on purpose';
  pageErrors.expectEvery({
    pattern: new RegExp(`^request failed: [A-Z]+ http${hostAddress} \\(${refused}\\)$`),
    reason,
  });
  pageErrors.expectEvery({
    pattern: new RegExp(
      `^console error: Failed to load resource: ${refused} \\(http${hostAddress}:\\d+\\)$`,
    ),
    reason,
  });
  await page.clock.install();
  await resizeAndSettle(page, { width: 1920, height: 900 });
  await page.goto('/runs');
  const main = page.locator('main');
  const rows = main.locator('li[data-run]:visible');
  const loadMore = main.getByRole('button', { name: 'Load more', exact: true });
  const visibleRunIds = () =>
    rows.evaluateAll((items) => items.map((row) => row.getAttribute('data-run')));
  await expect(rows.first()).toBeVisible();
  await expect(loadMore).toBeVisible();
  await expect(loadMore).toBeEnabled();
  const savedRunIds = await visibleRunIds();
  await expect(main.getByText('What your agents have done, newest first.')).toBeVisible();
  await expect(headerCreate(page)).not.toHaveAttribute('aria-disabled', 'true');

  await page.route(HOST_REQUESTS, (route) => route.abort('connectionrefused'));
  await page.evaluate(() => window.dispatchEvent(new Event('visibilitychange')));

  // The notice says it once, with the unreachable preset’s words; the list stays on screen.
  const banner = page.getByRole('region', { name: 'Connection problem' });
  await expect(banner).toHaveCount(1);
  await expect(banner).toBeVisible();
  await expect(banner).toContainText('Can’t reach the Interborough server.');
  await expect(headerCreate(page)).toHaveAttribute('aria-disabled', 'true');
  await expect(loadMore).toBeVisible();
  await expect(loadMore).toBeDisabled();
  await expect.poll(visibleRunIds).toEqual(savedRunIds);
  await expect(rows.first()).toHaveCSS('opacity', '1');
  await expectSegmentCounts(main);
  // The filter can still open while the saved list stays on the same page.
  const originFilter = filterBar(page).getByRole('button', { name: 'Started by', exact: true });
  const originChoices = page.getByRole('dialog', { name: 'Started by' });
  await originFilter.click();
  await expect(originChoices).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(originChoices).toBeHidden();
  // Reading controls stay live: a segment narrows the list.
  await main.getByRole('radio', { name: /^Failed\s*,\s*1$/ }).click();
  await expect(page).toHaveURL(/status=failed/);

  const retry = banner.getByRole('button', { name: 'Try again' });
  for (const width of [1920, 375] as const) {
    await resizeAndSettle(page, { width, height: 900 });
    await expect(banner).toHaveCount(1);
    await expect(banner).toBeInViewport({ ratio: 1 });
    await expect(retry).toBeInViewport({ ratio: 1 });
    await captureForDesignReview(page, { route: '/runs', state: 'stale', source: SOURCE });
    const { notice, content } = await readBoxes(page, {
      notice: banner,
      content: main.locator('.ib-records[data-page="runs"]'),
    });
    console.log('COR-2887 offline Runs notice ' + JSON.stringify({ width, notice, content }));
    expect(notice.x).toBeGreaterThanOrEqual(0);
    expect(notice.x + notice.width).toBeLessThanOrEqual(width);
    if (width === 1920) {
      expect(Math.abs(notice.x - content.x)).toBeLessThanOrEqual(1);
      expect(Math.abs(notice.x + notice.width - (content.x + content.width))).toBeLessThanOrEqual(
        1,
      );
      // Reading controls stay live during the outage.
      await main.getByRole('radio', { name: /^Failed\s*,\s*1$/ }).click();
      await expect(page).toHaveURL(/status=failed/);
      await main.getByRole('radio', { name: /^All\s*,/ }).click();
      await expect(page).toHaveURL(/\/runs$/);
    }
  }

  // The paused clock keeps the automatic probe from racing the phone's Try again button.
  await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 500);
  await page.unroute(HOST_REQUESTS);
  // Once the server answers, the shell asks again for everything the page holds. Wait for the
  // list's own read to come back before the list is used, as a person waits for it to settle:
  // Load more pressed while it re-renders is pressed under a moving list.
  const listReadAgain = page.waitForResponse((response) => {
    const body = response.request().postData();
    return response.url().endsWith('/jsonrpc') && body?.includes('bureau.tasks.list') === true;
  });
  await retry.click();
  await expect(banner).toHaveCount(0);
  await page.clock.resume();
  await listReadAgain;
  await expect(headerCreate(page)).not.toHaveAttribute('aria-disabled', 'true');
  await expect(loadMore).toBeEnabled();
  await expect.poll(visibleRunIds).toEqual(savedRunIds);
  // A pointer click first scrolls the button into view, where Load more's sentinel loads the page
  // on its own and takes the button away. Dispatching the click presses it without scrolling.
  await loadMore.dispatchEvent('click');
  await expect.poll(() => rows.count()).toBeGreaterThan(savedRunIds.length);
});

test.describe('COR-2886 phone Runs', () => {
  test.use({ viewport: { width: 320, height: 640 }, hasTouch: true });
  test('/runs keeps the full-width list readable after a connection refusal', async ({
    page,
    pageErrors,
  }) => {
    const refused = 'net::ERR_CONNECTION_REFUSED';
    let requests = 0;
    let consoles = 0;
    page.on('requestfailed', (request) => {
      if (request.failure()?.errorText === refused) requests += 1;
    });
    page.on('console', (message) => {
      if (message.type() === 'error' && message.text().includes(refused)) consoles += 1;
    });
    await page.goto('/runs');
    await expect(page.locator('main li[data-run]').first()).toBeVisible();
    await expect(headerCreate(page)).not.toHaveAttribute('aria-disabled', 'true');
    const status = page.getByRole('combobox', { name: 'Status' });
    await expect(status).toBeVisible();
    await page.route(HOST_REQUESTS, (route) => route.abort('connectionrefused'));
    await page.evaluate(() => window.dispatchEvent(new Event('visibilitychange')));
    const notice = page.getByRole('region', { name: 'Connection problem' });
    await expect(notice).toBeVisible();
    await expect(page.getByRole('heading', { level: 1, name: 'Runs' })).toBeVisible();
    await expect(page.getByRole('navigation', { name: 'Main tabs', exact: true })).toBeVisible();
    await expect(notice).toContainText('Can’t reach the Interborough server.');
    await expect(notice).toContainText('Changes are off until it’s back.');
    await expect(headerCreate(page)).toHaveAttribute('aria-disabled', 'true');
    await expect(page.getByText(/^\d+ new runs?$/)).toHaveCount(0);
    const layout = await page.locator('main [data-page="runs"]').evaluate((view) => {
      const header = view.querySelector('h1')!.getBoundingClientRect();
      const filter = view.querySelector('.cinder-filter-bar')!.getBoundingClientRect();
      const list = view.querySelector('.cinder-data-list')!.getBoundingClientRect();
      const title = view
        .querySelector('li[data-run] .cinder-stacked-list-item__title')!
        .getBoundingClientRect();
      const outlet = document.querySelector('.weft-shell-outlet')!;
      const outletFrame = outlet.getBoundingClientRect();
      const scroller = [outlet, document.documentElement].find(
        (element) => element.scrollHeight > element.clientHeight,
      );
      const lastRow = [...view.querySelectorAll('li[data-run]')].at(-1)!;
      lastRow.scrollIntoView({ block: 'end' });
      const scrolled = (scroller?.scrollTop ?? 0) > 0;
      scroller?.scrollTo(0, 0);
      return {
        titleInset: title.left - header.left,
        scrolled,
        left: list.left,
        right: list.right,
        width: window.innerWidth,
        outletLeft: outletFrame.left,
        outletRight: outletFrame.right,
        outletContentRight: outletFrame.left + outlet.clientWidth,
        overflow:
          document.documentElement.scrollWidth > window.innerWidth ||
          outlet.scrollWidth > outlet.clientWidth,
        headerGap: filter.top - header.bottom,
        listGap: list.top - filter.bottom,
      };
    });
    expect(layout.width).toBe(320);
    expect(layout.left).toBeCloseTo(0);
    expect(layout.outletLeft).toBeCloseTo(0);
    expect(layout.outletRight).toBeCloseTo(layout.width);
    expect(layout.right).toBeCloseTo(layout.outletContentRight);
    expect(layout.overflow).toBe(false);
    // Row text keeps the page's own edge, and the list scrolls to its last row instead of
    // fitting a fixed number of rows above the tab bar.
    expect(Math.abs(layout.titleInset)).toBeLessThanOrEqual(1);
    expect(layout.scrolled).toBe(true);
    // A filled phone list keeps the compact 8px rhythm (COR-3016).
    expect(layout.headerGap).toBeGreaterThanOrEqual(8);
    expect(layout.listGap).toBeGreaterThanOrEqual(8);
    await captureForDesignReview(page, {
      route: '/runs',
      state: 'offline at 320px',
      source: SOURCE,
    });

    const retry = notice.getByRole('button', { name: 'Try again' });
    await expect(retry).toBeInViewport({ ratio: 1 });
    await retry.press('Enter');
    await page.unroute(HOST_REQUESTS);
    await expect(notice).toHaveCount(0);
    await expect(headerCreate(page)).not.toHaveAttribute('aria-disabled', 'true');
    await expect(page.locator('main li[data-run]').first()).toBeInViewport({ ratio: 1 });
    await status.click();
    await page.getByRole('option', { name: /^Failed\s*1$/ }).click();
    await expect(page).toHaveURL(/status=failed/);
    const reason = 'the test took the page’s network away on purpose';
    expect(requests).toBeGreaterThan(0);
    pageErrors.expect({
      pattern: new RegExp(`^request failed: .* \\(${refused}\\)$`),
      reason,
      count: requests,
    });
    if (consoles > 0)
      pageErrors.expect({
        pattern: new RegExp(`^console error: .*${refused}`),
        reason,
        count: consoles,
      });
  });
});
