/**
 * The Health Audit log tab on the sample world (`fixtures/sample-world-seed.ts`, the showcase host;
 * COR-2018, rows 82a to 82i, 82l, 82m, 82p, 82q, 82x to 82z, 83f and 83g). The page is read at
 * 1280 pixels, with the browser's clock pinned to the sample "now" so the period and the day
 * headings read as the boards draw them: the frame, the filter row with Export at its end, the
 * table under its day headings, the newest event open, and the pane of a tool call. Three events
 * the sample world does not hold are drawn by answering the Bureau's reads differently: an agent's
 * edit with a long change to its instructions, and a storage key whose name is two thousand
 * characters long, opened beside the table. Then the table and the pane at a phone's width.
 *
 * The sample world's log is what the host actually wrote, so its sentences are the ones the page
 * makes from those records; the design review reads each row against its board.
 */
import type { Page } from '@playwright/test';

import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import { SAMPLE_NOW, SAMPLE_TIME_ZONE } from '~/fixtures/sample-now.ts';
import { chooseAuditFilter } from './audit-support.ts';
import { answerAuditAsDesigned } from './board-activity-world.ts';
import {
  captureForDesignReview,
  captureForDesignReviewWithPhone,
} from './design-review-capture.ts';
import { E2E_SHOWCASE_URL } from './e2e-constants.ts';
import { expect, test } from './fixtures.ts';
import { readBoxes } from './read-boxes.ts';

test.use({ baseURL: E2E_SHOWCASE_URL, timezoneId: SAMPLE_TIME_ZONE });

const SOURCE = 'health-audit.spec.ts';

/** The table's rows. */
const rows = (page: Page) => page.locator('main tbody tr[data-cinder-row-id]');

/** One row as its four cells. */
async function cellsOf(page: Page, index: number): Promise<string[]> {
  return rows(page)
    .nth(index)
    .locator('th, td')
    .evaluateAll((cells) => cells.map((cell) => cell.textContent?.trim() ?? ''));
}

/** Pins the browser's clock to the sample "now" and opens the log. */
async function openAudit(page: Page, address = '/health/audit'): Promise<void> {
  await page.clock.setFixedTime(SAMPLE_NOW);
  await page.goto(address);
  await expect(rows(page).first()).toBeVisible();
}

/**
 * Answers the Bureau's reads of `methods` with `answer`, from the request's own parameters, and
 * leaves every other read to the host.
 */
async function answerBureau(
  page: Page,
  answers: Record<string, (params: Record<string, unknown>) => unknown>,
): Promise<void> {
  await page.route('**/jsonrpc', async (route) => {
    const body = JSON.parse(route.request().postData() ?? '{}') as {
      id: unknown;
      method?: string;
      params?: Record<string, unknown>;
    };
    const answer = body.method === undefined ? undefined : answers[body.method];
    if (answer === undefined) {
      await route.fallback();
      return;
    }
    await route.fulfill({
      json: { jsonrpc: '2.0', id: body.id, result: answer(body.params ?? {}) },
    });
  });
}

/** A record at a Central-time clock time on a day of Oct or Nov 2026. */
function recordAt(
  sequence: number,
  month: 10 | 11,
  day: number,
  hour: number,
  minute: number,
  second: number,
  fields: Record<string, unknown>,
) {
  // Oct 29 is daylight time (UTC−5) and Nov 2 is standard time (UTC−6).
  const offset = month === 10 ? 5 : 6;
  return {
    sequence,
    timestamp: new Date(
      Date.UTC(2026, month - 1, day, hour + offset, minute, second),
    ).toISOString(),
    resource: 'host',
    principal: null,
    detail: null,
    ...fields,
  };
}

test.describe('Health › Audit log on the sample world', () => {
  test('is the Health frame, one row of filters with Export at its end, and the log under its day headings', async ({
    page,
    checkA11y,
  }) => {
    await resizeAndSettle(page, { width: 1280, height: 900 });
    // The rows the board draws (`board-activity-world.ts`), in the sample world's own words.
    await answerAuditAsDesigned(page);
    await openAudit(page);
    const main = page.locator('main');
    const pane = main.getByTestId('audit-detail');

    // Wait for the board's rows and their lookup-backed labels before capturing the initial view.
    await expect(rows(page)).toHaveCount(11);
    for (const target of [
      'Chat › Refund order 4471',
      'Issue refund, order 4471',
      'Daily summary',
    ]) {
      await expect(rows(page).getByText(target, { exact: true })).toBeVisible();
    }
    await expect(main.getByTestId('audit-count')).toHaveText(/^[\d,]+ events$/);
    await expect(pane.locator('h3')).toHaveText('You removed the Anthropic key');
    await captureForDesignReview(page, {
      route: '/health/audit',
      state: 'ready',
      source: SOURCE,
    });

    // 82a to 82c: Health is active with its dot, the heading is Health, the tab is the leaf, and
    // the four tabs read in order with no Diagnostics tab.
    await expect(page.getByRole('link', { name: /^Health/ }).first()).toHaveAttribute(
      'aria-current',
      'page',
    );
    await expect(page.locator('header').getByText('Audit log', { exact: true })).toBeVisible();
    await expect(main.getByRole('heading', { level: 1, name: 'Health' })).toBeVisible();
    await expect(main.getByTestId('storage-backend')).toContainText('Running on SQLite');
    await expect(main.getByText('Live', { exact: true })).toBeVisible();
    await expect(main.getByRole('tab')).toHaveText([
      // A tab can carry an attention count after its label, so each is matched by how it starts.
      /^Overview\b/,
      /^Runs\b/,
      /^Workers\b/,
      /^Storage\b/,
      /^Audit log\b/,
    ]);
    await expect(main.getByRole('tab', { name: 'Audit log' })).toHaveAttribute(
      'aria-selected',
      'true',
    );

    // 82d: who, period and action selects, the search, and the count, left to right in one row.
    const controls = [
      main.getByLabel('Who', { exact: true }),
      main.getByLabel('Period', { exact: true }),
      main.getByLabel('Action', { exact: true }),
      main.getByPlaceholder('Search by actor, action or target'),
      main.getByTestId('audit-count'),
    ];
    await expect(controls[0]!).toHaveText('Anyone');
    await expect(controls[1]!).toHaveText('Last 7 days');
    await expect(controls[2]!).toHaveText('Any action');
    await controls[2]!.click();
    await expect(page.getByRole('option')).toHaveText([
      'Any action',
      'Approved',
      'Deleted',
      'Edited',
      'Removed',
      'Started',
    ]);
    await page.keyboard.press('Escape');
    const boxes = await Promise.all(controls.map((control) => control.boundingBox()));
    for (const [index, box] of boxes.entries()) {
      expect(box, `control ${index}`).not.toBeNull();
      if (index > 0) expect((box?.x ?? 0) > (boxes[index - 1]?.x ?? 0)).toBe(true);
      expect(Math.abs((box?.y ?? 0) - (boxes[0]?.y ?? 0))).toBeLessThan(20);
    }

    // 82e: Export is a secondary button with a download icon, at the end of the same row.
    const exportButton = main.getByRole('button', { name: 'Export', exact: true });
    await expect(exportButton).toContainClass('button-variant-secondary');
    await expect(exportButton.locator('svg')).toHaveCount(1);
    const exportBox = await exportButton.boundingBox();
    const countBox = boxes[4];
    expect((exportBox?.x ?? 0) > (countBox?.x ?? 0)).toBe(true);
    expect(Math.abs((exportBox?.y ?? 0) - (boxes[0]?.y ?? 0))).toBeLessThan(20);

    // 82f: a data table of four columns in a bordered box beside the pane; What is semibold and
    // the rest regular, and every row is one line.
    await expect(main.locator('thead th')).toHaveText(['When', 'Who', 'What', 'Target']);
    const weights = await rows(page)
      .first()
      .locator('th, td')
      .evaluateAll((cells) =>
        cells.map((cell) => getComputedStyle(cell.querySelector('span') ?? cell).fontWeight),
      );
    expect(Number(weights[2])).toBeGreaterThanOrEqual(600);
    expect(Number(weights[1])).toBeLessThan(600);
    const heights = await rows(page).evaluateAll((all) =>
      all.slice(0, 9).map((row) => row.getBoundingClientRect().height),
    );
    expect(Math.max(...heights)).toBeLessThan(44);
    const layout = main.locator('.ib-audit__layout');
    // The log's frame is drawn exactly once (COR-2843): ListDetail's panels draw the hairline on
    // their overlay, and neither the page's layout wrapper nor the table inside draws a second.
    await expect(layout).toHaveAttribute('data-cinder-layout', 'split');
    const frame = await layout.evaluate((element) => {
      const panels = element.querySelector('.cinder-list-detail__panels');
      const table = element.querySelector('.cinder-table-scroll');
      if (!panels || !table) throw new Error('Expected the split panels and Audit table');
      const clip = getComputedStyle(element);
      const edge = getComputedStyle(panels, '::after');
      return {
        clipBorder: clip.borderTopWidth,
        edgeBorder: edge.borderTopWidth,
        tableBorder: getComputedStyle(table).borderTopWidth,
        clipRadius: clip.borderRadius,
        edgeRadius: edge.borderRadius,
      };
    });
    expect(frame.clipBorder).toBe('0px');
    expect(frame.edgeBorder).toBe('1px');
    expect(frame.tableBorder).toBe('0px');
    expect(frame.clipRadius).not.toBe('0px');
    expect(frame.edgeRadius).toBe(frame.clipRadius);
    const tableBox = await main.locator('table').boundingBox();
    const paneBox = await main.getByTestId('audit-detail').boundingBox();
    expect((paneBox?.x ?? 0) >= (tableBox?.x ?? 0) + (tableBox?.width ?? 0) - 1).toBe(true);

    // 82h: today's rows, newest first as When, Who, What and Target, under a heading that names
    // the day and the zone; a row's target is one line.
    const headings = await main
      .locator('tbody th[colspan], tbody td[colspan]')
      .evaluateAll((cells) => cells.map((cell) => cell.textContent?.replace(/\s+/g, ' ').trim()));
    expect(headings[0]).toBe('Today, Nov 2, Central time');
    expect(await cellsOf(page, 0)).toEqual([
      '10:45\u00a0AM',
      'You',
      'Removed the Anthropic key',
      'Anthropic provider',
    ]);
    expect(await cellsOf(page, 1)).toEqual([
      '10:42\u00a0AM',
      'Tool runner',
      'Asked to refund order 4471',
      'Issue refund, order 4471',
    ]);
    expect(await cellsOf(page, 2)).toEqual([
      '10:42\u00a0AM',
      'You',
      'Started a run',
      'Chat › Refund order 4471',
    ]);
    expect(await cellsOf(page, 3)).toEqual([
      '10:33\u00a0AM',
      'Tool runner',
      'Refunded order 4472',
      '$18.50, Issue refund',
    ]);
    expect(await cellsOf(page, 4)).toEqual([
      '10:33\u00a0AM',
      'You',
      'Approved a tool call',
      'Issue refund, order 4472',
    ]);
    const today = await rows(page).evaluateAll((all) =>
      all.map((row) => row.querySelector('td, th')?.textContent?.trim() ?? ''),
    );
    expect(today.slice(0, 5)).toEqual([
      '10:45\u00a0AM',
      '10:42\u00a0AM',
      '10:42\u00a0AM',
      '10:33\u00a0AM',
      '10:33\u00a0AM',
    ]);
    // 82j: the rest of the timeline holds: order 4472 asked at 10:30 before it was approved and
    // refunded, and the server started at 9:00 AM and logged the Daily summary runs it missed.
    expect(await cellsOf(page, 6)).toEqual([
      '10:30\u00a0AM',
      'Tool runner',
      'Asked to refund order 4472',
      'Issue refund, order 4472',
    ]);
    // Startup and the scheduler can write in either order within the same displayed minute.
    expect(await Promise.all([cellsOf(page, 7), cellsOf(page, 8)])).toEqual(
      expect.arrayContaining([
        ['9:00\u00a0AM', 'Interborough', 'Noticed 4 missed runs', 'Daily summary'],
        ['9:00\u00a0AM', 'Interborough', 'Server started', 'Interborough 2.4.1'],
      ]),
    );
    const [first, second] = await rows(page).evaluateAll((all) =>
      all.slice(7, 9).map((row) => row.getAttribute('data-cinder-row-id')),
    );
    const [firstTimestamp, firstSequence] = first?.split('#') ?? [];
    const [secondTimestamp, secondSequence] = second?.split('#') ?? [];
    const firstTime = Date.parse(firstTimestamp ?? '');
    const secondTime = Date.parse(secondTimestamp ?? '');
    expect(
      firstTime === secondTime
        ? Number(firstSequence) - Number(secondSequence)
        : firstTime - secondTime,
    ).toBeGreaterThan(0);
    // 82i: yesterday's one row follows under a heading of its own, then Thu Oct 29's.
    expect(headings[1]).toBe('Yesterday, Sun Nov 1, Central time');
    expect(await cellsOf(page, 9)).toEqual([
      '4:12\u00a0PM',
      'You',
      'Deleted a chat',
      '“Scratch test”, 12 messages',
    ]);
    expect(headings[2]).toBe('Thu Oct 29, Central time');
    expect(await cellsOf(page, 10)).toEqual([
      '11:38\u00a0AM',
      'You',
      'Edited an agent',
      'Tool runner, version 3 → 4',
    ]);
    const texts = await rows(page).evaluateAll((all) => all.map((row) => row.textContent ?? ''));
    expect(
      texts.some((text) => text.includes('Interborough') && text.includes('Noticed 4 missed runs')),
    ).toBe(true);
    expect(
      texts.some((text) => text.includes('Interborough') && text.includes('Server started')),
    ).toBe(true);
    // 82j: the log holds actions and decisions, and no row is a chat message: the one row that says
    // "messages" is the deleted chat's, which counts them.
    expect(texts.filter((text) => /message/i.test(text) && !text.includes('Scratch test'))).toEqual(
      [],
    );

    // 82l: the newest event is open on load with its row tinted; the pane sits beside the table.
    await expect(rows(page).first()).toHaveAttribute('aria-current', 'true');

    // 82m, 82n: the pane of the key removal, top to bottom, with its footer.
    await expect(pane).toContainText(/^You removed the Anthropic key\s*Today at 10:45:00\sAM/);
    // No record says how its actor signed in, so the pane says nothing about it (COR-3681).
    await expect(pane).not.toContainText('from this browser');
    // One flat list holds every fact, a row each, with no box around any of them.
    await expect(pane.getByTestId('audit-facts').locator('dl')).toHaveCount(1);
    const facts = pane.locator('.ib-audit-detail__fact');
    await expect(facts.nth(0)).toContainText('Provider');
    await expect(facts.nth(0)).toContainText('Anthropic');
    await expect(facts.nth(1)).toContainText('Effect');
    await expect(facts.nth(1)).toContainText(
      'Agents that use a model can’t run until a provider is connected',
    );
    await expect(pane.getByRole('link', { name: 'Open Providers ›' })).toHaveAttribute(
      'href',
      '/settings/models',
    );
    const copyJson = pane.getByRole('button', { name: 'Copy as JSON' });
    await expect(copyJson).toBeVisible();
    await expect(copyJson).toContainClass('button-variant-secondary');
    await expect(pane).toContainText(/90 days/);
    await expect(pane.getByRole('link', { name: 'Settings › Data and retention' })).toHaveAttribute(
      'href',
      '/settings/data-and-retention',
    );

    await checkA11y('health audit log at 1280px');
  });

  test('a tall window holds every day under its heading, down to Thu Oct 29, with no row below the table’s own scroll', async ({
    page,
    checkA11y,
  }) => {
    // The table is as tall as the window less the page around it, and scrolls inside that, so the
    // last day is below the fold of an ordinary window. 1500 pixels hold every day (rows 82h, 82i).
    await resizeAndSettle(page, { width: 1280, height: 1500 });
    await answerAuditAsDesigned(page);
    await openAudit(page);
    const main = page.locator('main');
    const headings = main.locator('tbody th[colspan], tbody td[colspan]');
    await expect(headings.nth(0)).toHaveText('Today, Nov 2, Central time');
    await expect(headings.nth(1)).toHaveText('Yesterday, Sun Nov 1, Central time');
    const oldest = headings.filter({ hasText: /^Thu Oct 29/ });
    await expect(oldest).toHaveCount(1);
    await oldest.scrollIntoViewIfNeeded();
    const box = await oldest.boundingBox();
    expect((box?.y ?? Infinity) + (box?.height ?? 0)).toBeLessThanOrEqual(1500);
    const texts = await rows(page).evaluateAll((all) => all.map((row) => row.textContent ?? ''));
    expect(
      texts.some((text) => text.includes('Edited an agent') && text.includes('Tool runner')),
    ).toBe(true);
    await captureForDesignReview(page, {
      route: '/health/audit',
      state: 'ready all days',
      source: SOURCE,
    });
    await checkA11y('health audit log, every day, at 1280 by 1500');
  });

  test('a tool call that asks is titled by the agent and the tool’s own words, with the tool, its risk, the amount and Waiting on you', async ({
    page,
    checkA11y,
  }) => {
    await resizeAndSettle(page, { width: 1280, height: 900 });
    // The rows the board draws: the sample world also holds the settings changes its own seeding
    // made at 10:45 AM (three `settings.changed` events), which the design's nine rows leave out.
    await answerAuditAsDesigned(page);
    await openAudit(page);
    const main = page.locator('main');
    await rows(page).nth(1).click();
    const pane = main.getByTestId('audit-detail');

    // 82x: the title, and the line that names the chat by its real title.
    await expect(pane.locator('h3')).toHaveText('Tool runner asked to refund order 4471');
    await expect(pane).toContainText('Today at 10:42:20\u00a0AM, in the chat “Refund order 4471”');

    // 82y: Tool with the small identifier, Risk as muted text, Amount, and Status in the warning
    // tone with the shared word; the agent and the chat repeat the title, so they are no rows.
    await expect(pane.getByTestId('audit-facts').locator('dl')).toHaveCount(1);
    const lists = pane.locator('.ib-audit-detail__fact');
    await expect(lists).toHaveCount(4);
    await expect(lists.nth(0)).toContainText('Tool');
    await expect(lists.nth(0)).toContainText('Issue refund');
    await expect(lists.nth(0).locator('code')).toHaveText('issue-refund');
    await expect(lists.nth(1)).toContainText('Risk');
    await expect(lists.nth(1).locator('dd')).toHaveText('Dangerous');
    const riskColor = await lists
      .nth(1)
      .locator('dd span')
      .evaluate((element) => getComputedStyle(element).color);
    const bodyColor = await lists
      .nth(0)
      .locator('dd span')
      .first()
      .evaluate((element) => getComputedStyle(element).color);
    expect(riskColor).not.toBe(bodyColor);
    await expect(lists.nth(2)).toContainText('Amount');
    await expect(lists.nth(2)).toContainText('$42.00');
    await expect(lists.nth(3)).toContainText('Status');
    await expect(lists.nth(3)).toContainText('Waiting on you');
    await expect(pane.getByText('Needs you')).toHaveCount(0);
    await expect(pane.getByText('Agent', { exact: true })).toHaveCount(0);

    // 82z: Open review and Copy as JSON, then the footer.
    await expect(pane.getByRole('link', { name: 'Open review ›' })).toHaveAttribute(
      'href',
      /^\/reviews\?review=approval/,
    );
    await expect(pane.getByRole('button', { name: 'Copy as JSON' })).toBeVisible();
    await expect(pane).toContainText('Audit records are kept 90 days');

    await captureForDesignReview(page, {
      route: '/health/audit',
      state: 'a tool-call event',
      source: SOURCE,
    });
    await checkA11y('health audit log, a tool-call event');
  });

  test('an agent’s edit shows its version, what changed and the instructions’ diff clamped to six lines with Show all', async ({
    page,
    checkA11y,
  }) => {
    await resizeAndSettle(page, { width: 1280, height: 900 });
    const definition = (instructions: string) => ({
      name: 'tool-runner',
      description: null,
      model: 'sonnet',
      tools: [],
      card: [],
      a2a: false,
      instructions,
    });
    const header = 'You handle refund requests and order questions.';
    const footer = 'Escalate refunds over $100 to a person.';
    const before = [header, 'Always answer within two sentences.', footer].join('\n');
    const after = [
      header,
      'Answer in as many sentences as the question needs, and',
      'link the order page whenever an order number appears.',
      footer,
      ...Array.from({ length: 59 }, (_, index) => `Follow rule ${index + 1} before replying.`),
    ].join('\n');
    await answerBureau(page, {
      'bureau.audit.query': (params) =>
        params['includeTotal'] === true
          ? { records: [], nextCursor: null, total: 1 }
          : {
              records: [
                recordAt(26, 10, 29, 7, 40, 12, {
                  type: 'agent.updated',
                  resource: 'agent:tool-runner',
                  principal: 'anonymous:local',
                  detail: {
                    agentName: 'tool-runner',
                    revision: 4,
                    previousRevision: 3,
                    changedKeys: 'instructions,tools',
                    toolsAdded: 'issue-refund',
                  },
                }),
              ],
              nextCursor: null,
            },
      'bureau.agents.versions.list': () => ({
        versions: [
          {
            revision: 4,
            hash: 'b',
            savedAt: '2026-10-29T12:40:12Z',
            savedBy: null,
            definition: definition(after),
            changedKeys: [],
          },
          {
            revision: 3,
            hash: 'a',
            savedAt: '2026-10-20T12:40:12Z',
            savedBy: null,
            definition: definition(before),
            changedKeys: [],
          },
        ],
      }),
    });
    await openAudit(page, '/health/audit?period=30d');
    const main = page.locator('main');
    const pane = main.getByTestId('audit-detail');

    // 82p: the title, the line, and the rows Agent (a link), Version and Changed.
    await expect(pane.locator('h3')).toHaveText('You edited an agent');
    await expect(pane).toContainText('Thu Oct 29 at 7:40:12\u00a0AM');
    const rows = pane.locator('.ib-audit-detail__fact');
    await expect(rows.nth(0)).toContainText('Agent');
    await expect(rows.nth(0).getByRole('link', { name: 'Tool runner' })).toHaveAttribute(
      'href',
      '/agents/tool-runner',
    );
    await expect(rows.nth(1)).toContainText('3 → 4');
    await expect(rows.nth(2)).toContainText('Instructions, Tools, added Issue refund');

    // 82q: a diff clamped to a few lines, with a footer that counts and a Show all at its right.
    const diff = pane.getByTestId('audit-instruction-diff');
    await expect(diff).toContainText('Showing 6 of 64 lines');
    const context = diff.locator('[data-cinder-line-kind="context"]');
    await expect(context.filter({ hasText: header })).toHaveCount(1);
    await expect(context.filter({ hasText: footer })).toHaveCount(1);
    const removed = diff.locator('[data-cinder-line-kind="removal"]');
    await expect(removed.first()).toContainText('Always answer within two sentences.');
    const added = diff.locator('[data-cinder-line-kind="addition"]');
    await expect(added.nth(0)).toContainText(
      'Answer in as many sentences as the question needs, and',
    );
    await expect(added.nth(1)).toContainText(
      'link the order page whenever an order number appears.',
    );
    const showAll = diff.getByRole('button', { name: 'Show all' });
    const expectShowAllTarget = async () => {
      await expect(showAll).toBeVisible();
      const target = await showAll.evaluate((element) => {
        const touch = matchMedia('(any-pointer: coarse)').matches;
        if (touch) element.scrollIntoView({ block: 'center' });
        const { x, y, width, height } = element.getBoundingClientRect();
        const footer = element.parentElement;
        if (footer === null) throw new Error('Show all has no footer');
        const footerRight =
          footer.getBoundingClientRect().right -
          Number.parseFloat(getComputedStyle(footer).paddingRight);
        const centerX = x + width / 2;
        const centerY = y + height / 2;
        const targetHeight = touch ? 44 : 24;
        const targetEdges = [
          { x: centerX, y: centerY - targetHeight / 2 + 1 },
          { x: centerX, y: centerY + targetHeight / 2 - 1 },
        ];
        return {
          width,
          height,
          rightInset: footerRight - (x + width),
          reachesTargetEdges: targetEdges.every(
            ({ x, y }) => document.elementFromPoint(x, y) === element,
          ),
        };
      });
      expect(target.width).toBeGreaterThanOrEqual(24);
      expect(target.height).toBeGreaterThanOrEqual(24);
      expect(Math.abs(target.rightInset)).toBeLessThan(1);
      expect(target.reachesTargetEdges).toBe(true);
    };
    await expectShowAllTarget();

    await captureForDesignReviewWithPhone(page, {
      route: '/health/audit',
      state: 'a long change',
      source: SOURCE,
      ready: expectShowAllTarget,
    });
    await checkA11y('health audit log, a long change');
    await showAll.click();
    await expect(diff.getByRole('button', { name: 'Show all' })).toHaveCount(0);
    await expect(diff).toContainText('Follow rule 59 before replying.');
  });

  test('at 320, a long name wraps beside its label, in line with the other values (COR-3681)', async ({
    page,
  }) => {
    await resizeAndSettle(page, { width: 320, height: 640 });
    const name = 'Wilhelmina Alexandra Featherstonehaugh-Vanterpool of the Night Operations Team';
    await answerBureau(page, {
      'bureau.audit.query': (params) =>
        params['includeTotal'] === true
          ? { records: [], nextCursor: null, total: 1 }
          : {
              records: [
                recordAt(40, 11, 2, 9, 12, 0, {
                  type: 'provider.disconnected',
                  resource: 'provider:anthropic',
                  principal: 'team:wilhelmina',
                  detail: { provider: 'anthropic' },
                  actedBy: { kind: 'person', name },
                }),
              ],
              nextCursor: null,
            },
    });
    await openAudit(page);

    const cells = rows(page).first().locator('th, td');
    await expect(cells.nth(1)).toHaveText(name);
    // Each value is the one element of its line, after the label the card draws. What is the card's
    // title and has no label, so Target is the value beside one.
    const { who, target } = await readBoxes(page, {
      who: cells.nth(1).locator('.ib-audit__who'),
      target: cells.nth(3).locator('.ib-audit__target'),
    });
    expect(who.x).toBe(target.x);
    expect(who.x + who.width).toBeLessThanOrEqual(320);

    // Chosen, the name wraps inside its chip beside a label that stays one word.
    await chooseAuditFilter(page, 'Who', name);
    const chips = page.locator('main .cinder-filter-bar__applied');
    const { label, value, remove } = await readBoxes(page, {
      label: chips.locator('.cinder-filter-bar__chip-label'),
      value: chips.locator('.cinder-filter-bar__chip-value'),
      remove: chips.locator('.cinder-filter-bar__chip-remove'),
    });
    expect(value.height).toBeGreaterThan(label.height * 2);
    expect(label.width).toBeGreaterThan(label.height);
    expect(remove.x + remove.width).toBeLessThanOrEqual(320);
  });

  test('at 1280, a long name wraps and leaves What and Target in the list (COR-3681)', async ({
    page,
  }) => {
    await resizeAndSettle(page, { width: 1280, height: 900 });
    const name = 'Wilhelmina Alexandra Featherstonehaugh-Vanterpool of the Night Operations Team';
    await answerBureau(page, {
      'bureau.audit.query': (params) =>
        params['includeTotal'] === true
          ? { records: [], nextCursor: null, total: 1 }
          : {
              records: [
                recordAt(40, 11, 2, 9, 12, 0, {
                  type: 'provider.disconnected',
                  resource: 'provider:anthropic',
                  principal: 'team:wilhelmina',
                  detail: { provider: 'anthropic' },
                  actedBy: { kind: 'person', name },
                }),
              ],
              nextCursor: null,
            },
    });
    await openAudit(page);

    const cells = rows(page).first().locator('th, td');
    await expect(cells.nth(1)).toHaveText(name);
    const { pane, what, target } = await readBoxes(page, {
      pane: page.locator('main .cinder-table-scroll').first(),
      what: cells.nth(2),
      target: cells.nth(3),
    });
    expect(what.x + what.width).toBeLessThanOrEqual(pane.x + pane.width);
    expect(target.x + target.width).toBeLessThanOrEqual(pane.x + pane.width);
  });

  test('a very long target is one line in its row and whole in the pane, with its length and Copy key', async ({
    page,
    checkA11y,
  }) => {
    await resizeAndSettle(page, { width: 1280, height: 900 });
    const stem = 'workflows/release-notes/checkpoints/9f2c1e7a-4b6d-48aa-b0e3-5d7f1c2a9e11/steps/';
    const key =
      `${stem}${'collect-merged-changes/attempts/3/output/'.repeat(60)}`.slice(0, 1990) +
      'notes.json';
    expect(key).toHaveLength(2000);
    await answerBureau(page, {
      'bureau.audit.query': (params) =>
        params['includeTotal'] === true
          ? { records: [], nextCursor: null, total: 2 }
          : {
              records: [
                recordAt(40, 11, 2, 9, 12, 0, {
                  type: 'storage.key.deleted',
                  resource: `storage:${key}`,
                  principal: 'system:host',
                }),
                recordAt(39, 11, 2, 9, 0, 0, {
                  type: 'host.started',
                  principal: 'system:host',
                }),
              ],
              nextCursor: null,
            },
    });
    await openAudit(page);
    const main = page.locator('main');

    // 83f: the target keeps to one line with an ellipsis, so the row is as tall as any other.
    const cell = rows(page).first().locator('td').last();
    await expect(cell.locator('.cinder-table__cell-text')).toHaveText(`Storage › ${key}`);
    await expect(cell.locator('.cinder-table__cell-text')).toHaveAttribute('tabindex', '0');
    const lineHeights = await rows(page).evaluateAll((all) =>
      all.map((row) => row.getBoundingClientRect().height),
    );
    expect(Math.abs((lineHeights[0] ?? 0) - (lineHeights[1] ?? 0))).toBeLessThan(2);
    const overflow = await cell
      .locator('.cinder-table__cell-text')
      .evaluate((element) => getComputedStyle(element).textOverflow);
    expect(overflow).toBe('ellipsis');

    // 83g: the pane shows the whole value, wrapped, in small monospace, with its length and Copy key.
    const target = main.getByTestId('audit-target');
    await expect(main.getByTestId('audit-detail').locator('dl')).toHaveCount(0);
    await expect(target).toContainText('Target, 2,000 characters');
    await expect(target.locator('p').nth(1)).toHaveText(key);
    const mono = await target
      .locator('p')
      .nth(1)
      .evaluate((element) => getComputedStyle(element).fontFamily);
    expect(mono).toMatch(/mono/i);
    await expect(target.getByRole('button', { name: 'Copy key' })).toBeVisible();
    // A value with no break in it never widens the pane or the page.
    const widths = await page.evaluate(() => ({
      scroll: document.documentElement.scrollWidth,
      client: document.documentElement.clientWidth,
    }));
    expect(widths.scroll).toBeLessThanOrEqual(widths.client);
    const paneBox = await main.getByTestId('audit-detail').boundingBox();
    const targetBox = await target.boundingBox();
    expect((targetBox?.x ?? 0) + (targetBox?.width ?? 0)).toBeLessThanOrEqual(
      (paneBox?.x ?? 0) + (paneBox?.width ?? 0) + 1,
    );

    await captureForDesignReview(page, {
      route: '/health/audit',
      state: 'a very long target',
      source: SOURCE,
    });
    await checkA11y('health audit log, a very long target');
  });

  test('at a phone’s width the table and an event’s pane are one pane at a time, with a Back button', async ({
    page,
    checkA11y,
  }) => {
    await resizeAndSettle(page, { width: 375, height: 812 });
    // The rows the board draws, as above: the sample world's own settings changes are not among them.
    await answerAuditAsDesigned(page);
    await openAudit(page);
    const main = page.locator('main');

    // 82l: below the push breakpoint the list shows alone, and choosing a row pushes its pane.
    await expect(main.getByTestId('audit-detail')).toHaveCount(0);
    await captureForDesignReview(page, { route: '/health/audit', state: 'ready', source: SOURCE });
    await checkA11y('health audit log at 375px');
    // The frame is drawn exactly once here too (COR-2843): ListDetail draws its hairline only side
    // by side, so stacked the page's layout draws the one, and the table inside draws none.
    const frame = main.locator('.ib-audit__layout');
    await expect(frame).toHaveAttribute('data-cinder-layout', 'stacked');
    expect(await frame.evaluate((element) => getComputedStyle(element).borderTopWidth)).toBe('1px');
    expect(
      await frame
        .locator('.cinder-table-scroll')
        .first()
        .evaluate((element) => getComputedStyle(element).borderTopWidth),
    ).toBe('0px');
    // A group's label starts on the edge of the rows it heads.
    const { label, firstRow } = await readBoxes(page, {
      label: frame.locator('.cinder-data-table__group-cell').first(),
      firstRow: rows(page).first(),
    });
    expect(Math.abs(label.x - firstRow.x)).toBeLessThanOrEqual(1);
    await rows(page).nth(1).click();
    await expect(main.getByTestId('audit-detail')).toBeVisible();
    expect(await frame.evaluate((element) => getComputedStyle(element).borderTopWidth)).toBe('1px');
    await expect(main.getByTestId('audit-detail').locator('h3')).toHaveText(
      'Tool runner asked to refund order 4471',
    );
    await expect(rows(page)).toHaveCount(0);
    await captureForDesignReview(page, {
      route: '/health/audit',
      state: 'an event open',
      source: SOURCE,
    });
    await main.getByRole('button', { name: 'Back' }).click();
    await expect(rows(page).first()).toBeVisible();
    const widths = await page.evaluate(() => ({
      scroll: document.documentElement.scrollWidth,
      client: document.documentElement.clientWidth,
    }));
    expect(widths.scroll).toBeLessThanOrEqual(widths.client);
  });

  test('at 320 wide, an Agents row is whole and opens without horizontal clipping', async ({
    page,
  }) => {
    await resizeAndSettle(page, { width: 320, height: 640 });
    await answerAuditAsDesigned(page);
    await openAudit(page);
    await chooseAuditFilter(page, 'Who', 'Agents');

    const row = rows(page).first();
    await expect(row).toContainText('Tool runner');
    await expect(row).toContainText('Asked to refund order 4471');
    const cells = row.locator('th, td');
    await expect(cells).toHaveCount(4);
    await expect(cells.last()).not.toHaveAttribute('data-cinder-truncate');
    const cellWidths = await cells.evaluateAll((all) =>
      all.map((cell) => ({ client: cell.clientWidth, scroll: cell.scrollWidth })),
    );
    for (const cell of cellWidths) expect(cell.scroll).toBeLessThanOrEqual(cell.client);

    await captureForDesignReview(page, {
      route: '/health/audit',
      state: 'Agents filtered at 320px',
      source: SOURCE,
    });
    await row.click();
    await expect(page.getByTestId('audit-detail')).toBeVisible();
  });

  test('at 320, 375 and 768 wide, every event’s What and Target are whole: neither is cut short or clipped (COR-2843)', async ({
    page,
  }) => {
    await answerAuditAsDesigned(page);
    for (const width of [320, 375, 768]) {
      await resizeAndSettle(page, { width, height: 900 });
      await openAudit(page);
      const cells = rows(page).first().locator('th, td');
      await expect(cells).toHaveCount(4);
      const measured = await rows(page).evaluateAll((all) =>
        all.map((row) =>
          [...row.querySelectorAll('th, td')].map((cell) => ({
            text: cell.textContent?.trim() ?? '',
            truncates: cell.hasAttribute('data-cinder-truncate'),
            // The cell's right edge sits inside the visible box of every ancestor that clips on
            // either axis (hidden, clip, auto or scroll: the frame included) and of the viewport,
            // so a cell wider than its frame, cut off at the page edge, fails here (COR-2843).
            inView: (() => {
              const box = cell.getBoundingClientRect();
              const limits = [document.documentElement.clientWidth];
              for (
                let container = cell.parentElement;
                container !== null;
                container = container.parentElement
              ) {
                const { overflowX, overflowY } = getComputedStyle(container);
                if ([overflowX, overflowY].some((value) => value !== 'visible')) {
                  const view = container.getBoundingClientRect();
                  limits.push(view.left + container.clientLeft + container.clientWidth);
                }
              }
              return box.left >= -1 && limits.every((limit) => box.right <= limit + 1);
            })(),
            // The cell or anything in it (a clamped title, a one-line value) holds more than it shows.
            clipped: [cell, ...cell.querySelectorAll('*')].some(
              (element) =>
                element.scrollWidth > element.clientWidth ||
                element.scrollHeight > element.clientHeight + 1,
            ),
          })),
        ),
      );
      expect(measured.length, `${String(width)}px lists events`).toBeGreaterThan(0);
      for (const row of measured) {
        for (const cell of row) {
          expect(cell, `${String(width)}px: ${cell.text}`).toMatchObject({
            truncates: false,
            clipped: false,
            inView: true,
          });
        }
      }
      await captureForDesignReview(page, {
        route: '/health/audit',
        state: `whole What and Target at ${String(width)}px`,
        source: SOURCE,
      });
    }
  });

  test('at 768 wide, an open event’s pane stacks under a table whose cells are all in view (COR-2843)', async ({
    page,
  }) => {
    await answerAuditAsDesigned(page);
    await resizeAndSettle(page, { width: 768, height: 900 });
    await openAudit(page);
    await rows(page).nth(1).click();
    const detail = page.locator('main').getByTestId('audit-detail');
    await expect(detail).toBeVisible();
    const widths = await page.evaluate(() => ({
      scroll: document.documentElement.scrollWidth,
      client: document.documentElement.clientWidth,
    }));
    expect(widths.scroll).toBeLessThanOrEqual(widths.client);
    const detailBox = await detail.boundingBox();
    expect((detailBox?.x ?? 0) + (detailBox?.width ?? 0)).toBeLessThanOrEqual(768 + 1);
    // Opening the event brings its pane into the viewport (it sits under the whole list) and
    // moves focus to it; being visible somewhere below the fold is not enough.
    await expect
      .poll(async () => {
        const box = await detail.boundingBox();
        const viewport = page.viewportSize();
        if (box === null || viewport === null) return false;
        return box.y >= 0 && box.y < viewport.height;
      })
      .toBe(true);
    await expect(page.locator('main .cinder-list-detail__detail')).toBeFocused();
    await captureForDesignReview(page, {
      route: '/health/audit',
      state: 'an event open at 768px',
      source: SOURCE,
    });
  });

  test('narrows by who, action and text, holds the filters in the address, and opens the first event each filter lists', async ({
    page,
  }) => {
    await resizeAndSettle(page, { width: 1280, height: 900 });
    await openAudit(page);
    const main = page.locator('main');
    // The open event is the first row the filters list, named in the address, and the pane never
    // says "Select an event" while there are rows (COR-2445).
    const expectFirstOpen = async (): Promise<void> => {
      await expect
        .poll(async () => {
          const first = await rows(page).first().getAttribute('data-cinder-row-id');
          return first !== null && new URL(page.url()).searchParams.get('record') === first;
        })
        .toBe(true);
      await expect(rows(page).first()).toHaveAttribute('aria-current', 'true');
      await expect(main.getByText('Select an event to see what changed')).toHaveCount(0);
    };

    await chooseAuditFilter(page, 'Who', 'Agents');
    await expect(page).toHaveURL(/actor=agents/);
    await expect(rows(page).first()).toBeVisible();
    for (const cells of await rows(page).evaluateAll((all) =>
      all.map((row) => [...row.querySelectorAll('td, th')].map((cell) => cell.textContent?.trim())),
    )) {
      expect(cells[1]).not.toBe('You');
      expect(cells[1]).not.toBe('Interborough');
    }
    await expectFirstOpen();

    await chooseAuditFilter(page, 'Who', 'Anyone');
    await chooseAuditFilter(page, 'Action', 'Removed');
    await expect(page).toHaveURL(/action=removed/);
    await expect(rows(page)).toHaveCount(1);
    await expect(rows(page).first()).toContainText('Removed the Anthropic key');
    await expect(main.getByTestId('audit-count')).toHaveText('1 event');
    await expectFirstOpen();

    await chooseAuditFilter(page, 'Action', 'Any action');
    await main.getByPlaceholder('Search by actor, action or target').fill('4472');
    await expect(rows(page).first()).toBeVisible();
    for (const text of await rows(page).evaluateAll((all) =>
      all.map((row) => row.textContent ?? ''),
    )) {
      expect(text).toContain('4472');
    }
    await expect(page).toHaveURL(/q=4472/);
    await expectFirstOpen();
  });
});
