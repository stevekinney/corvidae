/**
 * The chat list (`/chats`) on the sample world (`fixtures/sample-world-seed.ts`, the showcase host)
 * at the browser's sample clock, Monday, Nov 2, 10:46 AM Central time (COR-2016, design rows 16c,
 * 16f, 16g, 17u to 17x, 11g, 11h, 06l): the pane's header, the chats under their day bands,
 * and each state of the list (first use, no results, loading, failing). A state the sample world
 * does not hold is made by answering the Bureau's own operation with what a different world would
 * answer, and each is captured for the design review under its own name.
 */
import type { Page, Route } from '@playwright/test';

import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import { tasksOf } from '~/fixtures/chat-states.ts';
import { SAMPLE_NOW, SAMPLE_NOW_MILLISECONDS, SAMPLE_TIME_ZONE } from '~/fixtures/sample-now.ts';
import { SAMPLE_WORLD_THREADS } from '~/fixtures/sample-world-records.ts';
import { captureForDesignReview, ownsCapturePass } from './design-review-capture.ts';
import { E2E_SHOWCASE_URL } from './e2e-constants.ts';
import { expandToolCalls } from './expand-tool-calls.ts';
import { expect, loggedFailedResponse, test } from './fixtures.ts';
import { readBoxes } from './read-boxes.ts';

test.use({ baseURL: E2E_SHOWCASE_URL, timezoneId: SAMPLE_TIME_ZONE });

const SOURCE = 'chat-list.spec.ts';

/** The capped preview the list renders for Tool runner's longer refund explanation. */
const REFUND_LIST_PREVIEW =
  'Order 4471 is $42.00, delivered Monday, and the carrier flagged it as damaged. It is inside the 30-day window, so I can';

/**
 * The chats the sample world holds: the 4471 refund, the 4472 refund (a chat of its own), the
 * release question, Say hello, Look up order 4468 (the chat behind Runs' Friday row) and Rename
 * the billing tables, and Draft notes for 2.4 (the disabled Demo plugin's held chat). The boards'
 * chat list draws four of them.
 */
const CHAT_COUNT = 7;

/** Where ListDetail remembers the divider (`storageKey` of the chat list). */
const DIVIDER_KEY = 'interborough-chats';

/** Opens the chat list at `width` and waits until the chats are listed. */
async function openChats(page: Page, width = 1280, path = '/chats'): Promise<void> {
  await page.clock.setFixedTime(SAMPLE_NOW);
  await resizeAndSettle(page, { width, height: 900 });
  await page.goto(path);
  await expect(page.locator('[data-chat]')).toHaveCount(CHAT_COUNT);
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

const list = (page: Page) => page.getByRole('region', { name: 'Chats' });
const row = (page: Page, title: string) => page.locator('[data-chat]').filter({ hasText: title });

test.describe('the chat list on the sample world', () => {
  test('is "Chats" with a labelled primary New chat and a Search chats field below it (16c)', async ({
    page,
  }) => {
    await openChats(page);
    const header = list(page).locator('header');
    // Beside the list the latest chat opens (COR-2445), whose title is the page's level-one
    // heading, so the list's own heading is a level below it.
    await expect(header.getByRole('heading', { name: 'Chats' })).toBeVisible();
    const plus = header.getByRole('link', { name: 'New chat' });
    // Its words are on the button, never a "+" alone (owner report, 2026-11-19).
    await expect(plus).toContainClass('button-variant-primary');
    await expect(plus).toHaveText('New chat');
    await expect(plus).toHaveAttribute('href', '/chats/new');
    const field = header.getByRole('searchbox', { name: 'Search chats' });
    const { plus: plusBox, field: fieldBox } = await readBoxes(page, { plus, field });
    expect(fieldBox.y, 'the field sits under the title row').toBeGreaterThan(
      plusBox.y + plusBox.height,
    );
  });

  test('lists chats by day and names the time zone once (16f, 16g, 11g, COR-2451)', async ({
    page,
  }) => {
    await openChats(page);
    const bands = list(page).locator('.cinder-data-list-group__header');
    await expect(bands).toHaveText([
      /^Today\s*Central time$/,
      'Yesterday, Sunday, Nov 1',
      'Friday, Oct 30',
      'Thursday, Oct 29',
    ]);
    const refund = row(page, 'Refund order 4471');
    await expect(refund).toContainText('10:42\u00a0AM');
    await expect(refund).toContainText('Waiting on you');
    // Line two is the agent's own last words, which is what it needs from you (16f); a chat that
    // waits on a question says the question instead.
    await expect(refund).toContainText(REFUND_LIST_PREVIEW);
    const release = row(page, 'Ship the release notes fix.');
    await expect(release).toContainText('9:46\u00a0AM');
    await expect(release).toContainText('Waiting on you');
    await expect(release).toContainText('Which environment should the release go to?');
    const hello = row(page, 'Say hello');
    await expect(hello).toContainText('4:12\u00a0PM');
    await expect(hello).toContainText('Done');
    await expect(hello).toContainText('Hello! How can I help?');
    const billing = row(page, 'Rename the billing tables');
    await expect(billing).toContainText('11:05\u00a0AM');
    await expect(billing).toContainText('Ended');
    await expect(billing).toContainText('The server restarted before I finished.');
    await expect(row(page, 'Look up order 4468')).toContainText('Done');
    // The rows are in order: the day bands newest first, and each day newest first.
    await expect(page.locator('[data-chat] a').first()).toContainText('Refund order 4471');
    await captureForDesignReview(page, { route: '/chats', state: 'ready', source: SOURCE });
  });

  test('has the status segments All 7, Waiting on you 2 and Done 4, and Ended is under All only (11g)', async ({
    page,
  }) => {
    await openChats(page);
    const segments = list(page).getByRole('radiogroup', { name: 'Status' });
    await expect(segments.getByRole('radio')).toHaveText([
      /^\s*All\s*,?\s*7\s*$/,
      /^\s*Waiting on you\s*,?\s*2\s*$/,
      /^\s*Done\s*,?\s*4\s*$/,
    ]);
    await segments.locator('[data-cinder-segment-value="waiting"]').click();
    await expect(page.locator('[data-chat]')).toHaveCount(2);
    await segments.locator('[data-cinder-segment-value="done"]').click();
    await expect(page.locator('[data-chat]')).toHaveCount(4);
    await expect(row(page, 'Rename the billing tables')).toHaveCount(0);
    await segments.locator('[data-cinder-segment-value="all"]').click();
    await expect(page.locator('[data-chat]')).toHaveCount(CHAT_COUNT);
  });

  test('puts status and message on line two in one fixed column, so the messages line up (frame a)', async ({
    page,
  }) => {
    await openChats(page);
    const left = async (title: string) => {
      const meta = row(page, title).locator('.cinder-stacked-list-item__meta');
      const box = await meta.boundingBox();
      return Math.round(box!.x);
    };
    // The meta of each row starts under its title, and the status column ahead of it is one width.
    const waiting = await left('Refund order 4471');
    expect(await left('Say hello')).toBe(waiting);
    expect(await left('Rename the billing tables')).toBe(waiting);
  });

  test('marks the open chat and opens a row in place when it is chosen', async ({ page }) => {
    await openChats(page);
    await row(page, 'Say hello').getByRole('link').click();
    await expect(page).toHaveURL(/\/chats\/[^/]+$/);
    await expect(row(page, 'Say hello').getByRole('link')).toHaveAttribute('aria-current', 'true');
    await expect(page.getByRole('region', { name: 'Open chat' })).toContainText('Say hello');
  });

  test('opens the first chat the search finds when it hides the automatic selection', async ({
    page,
  }) => {
    await openChats(page);
    const hello = row(page, 'Say hello').getByRole('link');
    await expect(page.locator('[data-chat]').first().getByRole('link')).toHaveAttribute(
      'aria-current',
      'true',
    );
    await expect(hello).not.toHaveAttribute('aria-current', 'true');
    const search = list(page).getByRole('searchbox', { name: 'Search chats' });
    await search.fill('Say hello');
    await expect(hello).toHaveAttribute('aria-current', 'true');
    await expect(search).toBeFocused();
    await expect(page.getByRole('region', { name: 'Open chat' })).toContainText('Say hello');
  });

  test('keeps the open chat open when a search leaves it out of the list', async ({ page }) => {
    await openChats(page);
    await row(page, 'Say hello').getByRole('link').click();
    await expect(page.getByRole('region', { name: 'Open chat' })).toContainText('Say hello');
    await list(page).getByRole('searchbox', { name: 'Search chats' }).fill('refund');
    // The two refund requests, each its own chat.
    await expect(page.locator('[data-chat]')).toHaveCount(2);
    await expect(page.getByRole('region', { name: 'Open chat' })).toContainText('Say hello');
  });
});

test.describe('the chat list keeps its inset inside a square frame (COR-3154)', () => {
  for (const width of [1280, 390]) {
    test(`starts the header on the rows' inset, not on the pane's edge, at ${width} pixels`, async ({
      page,
    }) => {
      await openChats(page, width);
      const edges = await page.evaluate(() => {
        const pane = document.querySelector('.cinder-list-detail__list');
        const title = document.querySelector('.cinder-list-detail__header :is(h1, h2)');
        const first = document.querySelector('[data-chat]');
        if (pane === null || title === null || first === null) return null;
        const rowInset =
          first.getBoundingClientRect().left +
          Number.parseFloat(getComputedStyle(first).paddingInlineStart);
        return {
          pane: pane.getBoundingClientRect().left,
          title: title.getBoundingClientRect().left,
          rowInset,
        };
      });
      expect(edges).not.toBeNull();
      // The header's text keeps off the pane's edge, within 4px of where the rows' text starts.
      expect(edges!.title - edges!.pane).toBeGreaterThanOrEqual(12);
      expect(Math.abs(edges!.title - edges!.rowInset)).toBeLessThanOrEqual(4);
    });
  }
});

test.describe('the chat list hidden beside an open chat (COR-2327 AC1)', () => {
  test('hides with Hide chats, leaves Show chats on a rail, and stays hidden across a reload', async ({
    page,
    checkA11y,
  }, testInfo) => {
    const refund = 'Refund order 4471';
    await openChats(page);
    await row(page, refund).getByRole('link').first().click();
    const detail = page.getByRole('region', { name: 'Open chat' });
    await expect(detail.getByRole('heading', { level: 1, name: refund })).toBeVisible();
    const { detail: beforeBox } = await readBoxes(page, { detail });
    const detailBefore = beforeBox.width;

    // One control: a handle on the divider, never in the header beside the list's "+" (COR-2438).
    const hide = page.getByRole('button', { name: 'Hide chats' });
    await expect(hide).toBeVisible();
    await expect(list(page).getByRole('button', { name: 'Hide chats' })).toHaveCount(0);
    await hide.click();

    // The list is gone, not squeezed: nothing of it is on the page, and the chat takes its width.
    await expect(list(page)).toHaveCount(0);
    const show = page.getByRole('button', { name: 'Show chats' });
    // The same control, in the same rail, now saying what it does next.
    await expect(show).toBeFocused();
    const readCollapseGeometry = () =>
      page.locator('.cinder-list-detail').evaluate((root) => {
        const rect = root.getBoundingClientRect();
        const listPane = root.querySelector<HTMLElement>(
          '.cinder-resizable-panels__pane:first-child',
        );
        const detailPane = root.querySelector<HTMLElement>(
          '.cinder-resizable-panels__pane:last-child',
        );
        const rail = root.querySelector<HTMLElement>('.cinder-list-detail__rail');
        return {
          collapsed: root.hasAttribute('data-cinder-list-collapsed'),
          layout: root.getAttribute('data-cinder-layout'),
          listPaneDisplay: listPane === null ? null : getComputedStyle(listPane).display,
          listRendered: root.querySelector('.cinder-list-detail__list') !== null,
          railWidth: rail?.getBoundingClientRect().width ?? null,
          rootWidth: rect.width,
          detailWidth: detailPane?.getBoundingClientRect().width ?? null,
        };
      });
    const immediateGeometry = await readCollapseGeometry();
    await testInfo.attach('chat-list-collapse-immediate.json', {
      body: JSON.stringify({ detailBefore, geometry: immediateGeometry }),
      contentType: 'application/json',
    });
    expect(immediateGeometry.collapsed).toBe(true);
    expect(immediateGeometry.listRendered).toBe(false);
    expect(immediateGeometry.listPaneDisplay).toBe('none');
    expect(immediateGeometry.railWidth).toBeGreaterThan(0);

    // Hiding removes a flex pane. In a loaded host Chromium can expose the changed DOM before its
    // next layout pass, so wait for the same expansion contract before reading its stable geometry.
    const readDetailWidth = async () => {
      const { detail: box } = await readBoxes(page, { detail });
      return box.width;
    };
    await expect.poll(readDetailWidth).toBeGreaterThan(detailBefore + 150);
    const detailAfter = await readDetailWidth();
    await testInfo.attach('chat-list-collapse-settled.json', {
      body: JSON.stringify({
        detailBefore,
        geometry: await readCollapseGeometry(),
      }),
      contentType: 'application/json',
    });
    expect(detailAfter).toBeGreaterThan(detailBefore + 150);
    // The capture is of the chat as it is, with its history in (COR-2327 B3): its waiting approval.
    await expect(detail.locator('[data-chat-approval-open]')).toBeVisible();
    await checkA11y('the chat list hidden beside an open chat');
    await captureForDesignReview(page, {
      route: '/chats/:chat',
      state: 'chat list hidden',
      source: SOURCE,
    });

    // The choice is kept: a reload opens the chat with the list still hidden.
    await page.reload();
    await expect(detail.getByRole('heading', { level: 1, name: refund })).toBeVisible();
    await expect(list(page)).toHaveCount(0);

    await page.getByRole('button', { name: 'Show chats' }).click();
    await expect(page.locator('[data-chat]')).toHaveCount(CHAT_COUNT);
    await expect(page.getByRole('button', { name: 'Hide chats' })).toBeFocused();
  });

  test('puts Hide chats on the divider inside the list pane, with its own icon, and starts the title on the search field’s edge, at 1280 pixels (COR-2438)', async ({
    page,
  }) => {
    await openChats(page, 1280, `/chats/${SAMPLE_WORLD_THREADS.sayHello}`);
    await expect(
      page.getByRole('region', { name: 'Open chat' }).getByRole('heading', { name: 'Say hello' }),
    ).toBeVisible();
    const read = await page.evaluate(() => {
      const pane = document.querySelector('.cinder-list-detail__list');
      const title = pane?.querySelector(
        '.cinder-chat-conversation-list-header__title h1, .cinder-chat-conversation-list-header__title h2',
      );
      const search = pane?.querySelector('.cinder-search-field, input[type="search"]');
      const toggle = document.querySelector('.cinder-list-detail__list-toggle');
      if (!pane || !title || !search || !toggle) return undefined;
      const range = document.createRange();
      range.selectNodeContents(title);
      const words = [...range.getClientRects()].find((rect) => rect.width > 0);
      const box = (element: Element) => element.getBoundingClientRect();
      return {
        pane: box(pane).toJSON(),
        titleLeft: words?.left ?? box(title).left,
        searchLeft: box(search).left,
        toggle: box(toggle).toJSON(),
        inHeader: toggle.closest('.cinder-list-detail__header') !== null,
        icon: toggle.querySelector('svg')?.getAttribute('class') ?? '',
      };
    });
    expect(read).toBeDefined();
    expect(Math.abs(read!.titleLeft - read!.searchLeft)).toBeLessThanOrEqual(1);
    expect(read!.inHeader).toBe(false);
    expect(read!.toggle.left).toBeGreaterThanOrEqual(read!.pane.left - 0.5);
    expect(read!.toggle.right).toBeLessThanOrEqual(read!.pane.right + 0.5);
    expect(read!.toggle.top).toBeGreaterThanOrEqual(read!.pane.top - 0.5);
    expect(read!.toggle.bottom).toBeLessThanOrEqual(read!.pane.bottom + 0.5);
    // Its own icon, not the sidebar's panel icon.
    expect(read!.icon).not.toMatch(/panel-left/);
    // Reachable by keyboard, and shown once it has focus.
    const hide = page.getByRole('button', { name: 'Hide chats' });
    await hide.focus();
    await expect(hide).toBeFocused();
    await expect(page.locator('.cinder-list-detail__toggle')).toHaveCSS('opacity', '1');
  });
});

test.describe('one left edge for the open chat (COR-2327 B4)', () => {
  const refund = 'Refund order 4471';

  /**
   * The left edges of the title, the runs line and each alert when drawn, the transcript's content
   * and the composer's, read in one pass so a scroll or a late layout cannot fall between them.
   */
  const leftEdges = (page: Page) =>
    page.evaluate(() => {
      const region = document.querySelector('[aria-label="Open chat"]') ?? document;
      const left = (element: Element | null, inner = false): number | null => {
        if (element === null) return null;
        const box = element.getBoundingClientRect();
        if (box.width === 0 && box.height === 0) return null;
        return inner
          ? box.left + Number.parseFloat(getComputedStyle(element).paddingLeft)
          : box.left;
      };
      const edges: Record<string, number | null> = {
        title: left(region.querySelector('h1.cinder-page-header__title')),
        runs: left(region.querySelector('.weft-chat-strip')),
        transcript: left(region.querySelector('.chat-timeline'), true),
        composer: left(region.querySelector('.chat-input-area'), true),
      };
      region
        .querySelectorAll('.weft-chat-alerts > .cinder-alert, .weft-chat-alerts > [role="alert"]')
        .forEach((alert, index) => (edges[`alert ${index}`] = left(alert)));
      return edges;
    });

  async function expectOneEdge(
    page: Page,
    label: string,
    expected: readonly string[] = ['title', 'transcript', 'composer'],
  ): Promise<void> {
    const open = page.getByRole('region', { name: 'Open chat' });
    await expect(open.getByRole('heading', { level: 1, name: refund })).toBeVisible();
    // The transcript is drawn once the chat's history is read (COR-2327 B3).
    await expect(page.locator('.chat-timeline').first()).toBeVisible();
    if (expected.includes('runs')) await expect(open.locator('.weft-chat-strip')).toBeVisible();
    if (expected.includes('alert 0')) {
      await expect(open.locator('.weft-chat-alerts > .cinder-alert').first()).toBeVisible();
    }
    const edges = await leftEdges(page);
    const drawn = Object.entries(edges).filter(
      (entry): entry is [string, number] => entry[1] !== null,
    );
    expect(
      drawn.map(([name]) => name),
      label,
    ).toEqual(expect.arrayContaining([...expected]));
    const title = drawn.find(([name]) => name === 'title')![1];
    for (const [name, edge] of drawn) {
      expect(
        Math.abs(edge - title),
        `${label}: ${name} at ${edge}, title at ${title}`,
      ).toBeLessThanOrEqual(1);
    }
  }

  test('the title, runs line, alerts, transcript and composer share one left edge at 375, 768 and 1280, with the list shown and hidden', async ({
    page,
  }) => {
    for (const width of [768, 1280]) {
      await openChats(page, width);
      await row(page, refund).getByRole('link').first().click();
      await expectOneEdge(page, `${width}, list shown`);
      await page.getByRole('button', { name: 'Hide chats' }).click();
      await expect(list(page)).toHaveCount(0);
      await expectOneEdge(page, `${width}, list hidden`);
      await page.getByRole('button', { name: 'Show chats' }).click();
      await expect(page.locator('[data-chat]')).toHaveCount(CHAT_COUNT);
    }
    // A phone shows the chat as a screen of its own.
    await openChats(page, 375);
    await row(page, refund).getByRole('link').first().click();
    await expectOneEdge(page, '375');
  });

  test('a runs line and the alerts over the transcript share that edge too, at 375 and 1280', async ({
    page,
    pageErrors,
  }) => {
    // The chat's runs say one failed, so the runs line is drawn, and its thread cannot be read in a
    // way a retry cannot change, so the failure and Disconnected alerts are drawn above it.
    pageErrors.expectEvery({
      pattern: loggedFailedResponse(403, /\/ag-ui\/threads\//),
      reason: 'the test refuses the open chat’s thread with a 403',
    });
    await answerOperation(page, 'bureau.tasks.list', async (route, id) => {
      await route.fulfill({
        json: {
          jsonrpc: '2.0',
          id,
          result: {
            tasks: [
              {
                ...tasksOf('failed-partway')[0],
                id: 'run-edge',
                contextId: SAMPLE_WORLD_THREADS.refund,
                status: 'failed',
              },
            ],
            nextPageToken: null,
          },
        },
      });
    });
    await page.route('**/ag-ui/threads/**', (route) => route.fulfill({ status: 403, body: '' }));
    // With no provider key, an unread chat is the Connect a model provider state in place of the
    // transcript and the composer; with one, the transcript and the composer are drawn to measure.
    await page.route('**/host/providers', async (route) => {
      const response = await route.fetch();
      const body = (await response.json()) as { providers: { hasKey: boolean }[] };
      await route.fulfill({
        response,
        json: {
          ...body,
          providers: body.providers.map((provider) => ({
            ...provider,
            hasKey: true,
            connected: true,
          })),
        },
      });
    });
    const expected = ['title', 'runs', 'alert 0', 'alert 1', 'transcript', 'composer'];
    for (const width of [1280, 375]) {
      await openChats(page, width);
      await row(page, refund).getByRole('link').first().click();
      await expectOneEdge(page, `${width}, runs line and alerts`, expected);
    }
  });
});

test.describe('the chat list at other widths', () => {
  test('in a pane dragged wide names today’s date, and the agent before each message (11g, 11h)', async ({
    page,
  }) => {
    await page.addInitScript((key) => window.localStorage.setItem(key, '560'), DIVIDER_KEY);
    await openChats(page);
    await expect(list(page).locator('.cinder-data-list-group__header').first()).toHaveText(
      /^Today, Monday, Nov 2\s*Central time$/,
    );
    await expect(row(page, 'Refund order 4471')).toContainText(
      /Tool runner\W+Order 4471 is \$42\.00, delivered Monday/,
    );
    await expect(row(page, 'Ship the release notes fix.')).toContainText(
      /Request human input\W+Which environment should the release go to\?/,
    );
    await expect(row(page, 'Say hello')).toContainText(/Assistant\W+Hello! How can I help\?/);
    // The pane opens the first chat beside the list, and its history is read after the rows are
    // drawn: the frame is the loaded conversation, never the placeholder that stands in for it.
    const open = page.getByRole('region', { name: 'Open chat' });
    await expect(open.locator('[data-chat-availability="loading"]')).toHaveCount(0);
    await expandToolCalls(page);
    await expect(
      open.locator('.chat-tool-call-row').filter({ hasText: 'Issue refund' }),
    ).toBeVisible();
    await captureForDesignReview(page, {
      route: '/chats',
      state: 'wide pane',
      source: SOURCE,
    });
  });

  test('/chats phone search and status filters use their own list screen (06l)', async ({
    page,
  }) => {
    await openChats(page, 375);
    const phoneList = list(page);
    const header = phoneList.locator('header');
    await expect(header.getByRole('heading', { level: 1, name: 'Chat' })).toBeVisible();
    await expect(header.getByRole('link', { name: 'New chat' })).toContainClass(
      'button-variant-primary',
    );
    const search = header.getByRole('searchbox', { name: 'Search chats' });
    expect(await search.count()).toBe(1);
    await expect(search).toBeVisible();
    await expect(phoneList.locator('.cinder-data-list-group__header')).toHaveText([
      /^Today\s*Central time$/,
      'Yesterday',
      'Friday, Oct 30',
      'Thursday, Oct 29',
    ]);
    const segments = header.getByRole('radiogroup', { name: 'Status' });
    const all = segments.getByRole('radio', { name: /^All/ });
    const waiting = segments.getByRole('radio', { name: /^Waiting on you/ });
    const done = segments.getByRole('radio', { name: /^Done/ });
    await expect(segments.getByRole('radio')).toHaveText([
      /^\s*All\s*,?\s*7\s*$/,
      /^\s*Waiting on you\s*,?\s*2\s*$/,
      /^\s*Done\s*,?\s*4\s*$/,
    ]);
    await expect(all).toBeChecked();
    const widths = await phoneList.evaluate((region) => ({
      page: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      list: region.scrollWidth - region.clientWidth,
    }));
    expect(widths.page, 'the page fits the phone').toBeLessThanOrEqual(0);
    expect(widths.list, 'the list fits the phone').toBeLessThanOrEqual(0);
    await captureForDesignReview(page, { route: '/chats', state: 'ready', source: SOURCE });
    await captureForDesignReview(page, {
      route: '/chats',
      state: 'phone search and status filters',
      source: SOURCE,
      ready: async () => {
        await expect(search).toBeVisible();
        await expect(all).toBeChecked();
      },
    });

    await waiting.press('Space');
    await expect(waiting).toBeChecked();
    await expect(waiting).toBeFocused();
    await expect(page.locator('[data-chat]')).toHaveCount(2);
    await done.click();
    await expect(done).toBeChecked();
    await expect(page.locator('[data-chat]')).toHaveCount(4);
    await search.fill('Say hello');
    await expect(search).toBeFocused();
    await expect(page.locator('[data-chat]')).toHaveCount(1);
    const matching = row(page, 'Say hello').getByRole('link');
    await expect(matching).toBeVisible();
    await captureForDesignReview(page, {
      route: '/chats',
      state: 'phone Done filtered by search',
      source: SOURCE,
      ready: async () => {
        await expect(search).toHaveValue('Say hello');
        await expect(done).toBeChecked();
        await expect(matching).toBeVisible();
      },
    });

    await search.clear();
    await expect(page.locator('[data-chat]')).toHaveCount(4);
    await all.click();
    await expect(page.locator('[data-chat]')).toHaveCount(CHAT_COUNT);
    await expect(row(page, 'Rename the billing tables')).toBeVisible();
    await search.fill('parcelly');
    await expect(
      phoneList.getByRole('heading', { name: 'No chats match “parcelly”' }),
    ).toBeVisible();
    await search.fill('Say hello');
    await matching.click();
    await expect(page.getByRole('region', { name: 'Open chat' })).toContainText('Say hello');
    await expect(phoneList).toHaveCount(0);
    await expect(page.getByRole('searchbox', { name: 'Search chats' })).toHaveCount(0);
    await page
      .getByRole('navigation', { name: 'Breadcrumb' })
      .getByRole('link', { name: 'Chat' })
      .click();
    await expect(phoneList.getByRole('heading', { name: 'Chat', exact: true })).toBeVisible();
  });

  test('the archived Chat list keeps search on desktop and no status selectors at either width', async ({
    page,
  }) => {
    await resizeAndSettle(page, { width: 375, height: 900 });
    await page.goto('/chats?view=archived');
    const archived = list(page);
    await expect(
      archived.getByRole('heading', { level: 1, name: 'Archived chats', exact: true }),
    ).toBeVisible();
    await expect(archived.getByRole('searchbox', { name: 'Search chats' })).toHaveCount(0);
    await expect(archived.getByRole('radiogroup', { name: 'Status' })).toHaveCount(0);
    await resizeAndSettle(page, { width: 1280, height: 900 });
    await expect(archived.getByRole('searchbox', { name: 'Search chats' })).toBeVisible();
    await expect(archived.getByRole('radiogroup', { name: 'Status' })).toHaveCount(0);
  });

  test('on a tablet sits beside the open chat', async ({ page }) => {
    await openChats(page, 768);
    await row(page, 'Refund order 4471').getByRole('link').click();
    await expect(page.getByRole('region', { name: 'Open chat' })).toBeVisible();
    await expect(list(page)).toBeVisible();
    // The capture is of the chat as it is, with its history in (COR-2327 B3): its waiting approval.
    await expect(page.locator('[data-chat-approval-open]')).toBeVisible();
    // Branch on the person's message ends on the bubble's edge, the column the bubble and the
    // approval card share, not 7px past it (COR-2725).
    const branch = page.getByRole('button', { name: 'Branch before this message' });
    await expect(branch).toBeVisible();
    const placed = await readBoxes(page, {
      branch,
      bubble: page.locator('.chat-message-wrapper[data-role="user"] .chat-message').first(),
    });
    expect(placed.branch.x + placed.branch.width).toBeLessThanOrEqual(
      placed.bubble.x + placed.bubble.width + 0.5,
    );
    // The step's answer takes the room the title, the tool and the time leave, so "$42.00,
    // delivered Mon" is cut only by the row's own edge (COR-2723: Chat's one timeline).
    const result = page.locator('.chat-tool-call-result', { hasText: '$42.00' }).first();
    await expect(result).toBeAttached();
    // The row times, the day heading's trailing label ("Central time") and the Archived chats
    // chevron end on one edge, with the handle's inset applied to all three (COR-2725).
    const edges = await page.evaluate(() => {
      const right = (element: Element | null): number => {
        if (element === null) return Number.NaN;
        const range = document.createRange();
        range.selectNodeContents(element);
        return Math.max(...[...range.getClientRects()].map((rect) => rect.right));
      };
      const pane = document.querySelector('.cinder-list-detail__list')!;
      return {
        times: [...pane.querySelectorAll('[data-chat] time')].map(right),
        labels: [...pane.querySelectorAll('.cinder-data-list-group__detail')].map(right),
        chevron: right(
          pane.querySelector(
            '.cinder-chat-conversation-list__entry .cinder-stacked-list-item__trailing',
          ),
        ),
      };
    });
    const shared = edges.times[0] ?? Number.NaN;
    expect(edges.times.length).toBeGreaterThan(0);
    // The Archived chats entry is there only when the world holds an archived chat.
    const chevrons = Number.isNaN(edges.chevron) ? [] : [edges.chevron];
    for (const edge of [...edges.times, ...edges.labels, ...chevrons]) {
      expect(Math.abs(edge - shared), JSON.stringify(edges)).toBeLessThanOrEqual(1);
    }
    // No row's text sits under the Hide chats handle (a mouse here), so the Say hello time reads
    // "4:12 PM" whole: every run of text in the list pane is clear of the handle's box.
    const covered = await page.evaluate(() => {
      const pane = document.querySelector('.cinder-list-detail__list');
      const toggle = document.querySelector('.cinder-list-detail__toggle');
      if (pane === null || toggle === null) return ['no list or handle'];
      const handle = toggle.getBoundingClientRect();
      const hits: string[] = [];
      const walker = document.createTreeWalker(pane, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
        if ((node.textContent ?? '').trim() === '') continue;
        const range = document.createRange();
        range.selectNodeContents(node);
        // Text a box clips (a preview ending in an ellipsis) is seen only inside that box.
        const box = node.parentElement!.getBoundingClientRect();
        for (const rect of range.getClientRects()) {
          const left = Math.max(rect.left, box.left);
          const right = Math.min(rect.right, box.right);
          if (
            right > left &&
            left < handle.right &&
            right > handle.left &&
            rect.top < handle.bottom &&
            rect.bottom > handle.top
          ) {
            hits.push((node.textContent ?? '').trim());
          }
        }
      }
      return hits;
    });
    expect(covered).toEqual([]);
    await captureForDesignReview(page, {
      route: '/chats/:chat',
      state: 'list beside the chat',
      source: SOURCE,
    });
  });
});

test.describe('the Chat list on a touch phone', () => {
  test.use({ hasTouch: true, isMobile: true });

  test('/chats phone search and status filters leave the New chat hit area reachable', async ({
    page,
  }) => {
    for (const width of [320, 375]) {
      await openChats(page, width);
      expect(await page.evaluate(() => matchMedia('(any-pointer: coarse)').matches)).toBe(true);
      const button = list(page).getByRole('link', { name: 'New chat' });
      const verticalHits = await button.evaluate((element) => {
        const bounds = element.getBoundingClientRect();
        const centerX = bounds.x + bounds.width / 2;
        const centerY = bounds.y + bounds.height / 2;
        return [-21.5, 21.5].map((offset) =>
          element.contains(document.elementFromPoint(centerX, centerY + offset)),
        );
      });
      expect(verticalHits, `New chat hit area at ${width}px`).toEqual([true, true]);
    }
  });
});

test.describe('the states of the chat list', () => {
  test('first use is one page with "No chats yet" and the only primary New chat, with no list pane (17u, COR-2438 21a)', async ({
    page,
  }) => {
    // Nothing is waiting on anyone either: a chat a pending review names is listed on its own.
    await answerOperation(page, 'bureau.reviews.list', (route, id) =>
      route.fulfill({ json: { jsonrpc: '2.0', id, result: { reviews: [] } } }),
    );
    await answerOperation(page, 'bureau.contexts.list', (route, id) =>
      route.fulfill({
        json: { jsonrpc: '2.0', id, result: { contexts: [], nextOffset: null } },
      }),
    );
    await page.clock.setFixedTime(SAMPLE_NOW);
    await resizeAndSettle(page, { width: 1280, height: 900 });
    await page.goto('/chats');
    const state = page.getByTestId('chats-first-use');
    await expect(state.getByRole('heading', { level: 2, name: 'No chats yet' })).toBeVisible();
    await expect(state).toContainText('Start one with an agent.');
    await expect(state.getByRole('link', { name: 'New chat' })).toContainClass(
      'button-variant-primary',
    );
    await expect(page.locator('main .button-variant-primary')).toHaveCount(1);
    // One empty state: no list pane and no "No chat open" beside it.
    await expect(list(page)).toHaveCount(0);
    await expect(page.locator('main .cinder-empty-state')).toHaveCount(1);
    await expect(page.getByText('No chat open')).toHaveCount(0);
    await captureForDesignReview(page, { route: '/chats', state: 'first use', source: SOURCE });
    await resizeAndSettle(page, { width: 375, height: 900 });
    await expect(state.getByRole('heading', { name: 'No chats yet' })).toBeVisible();
    await expect(list(page).getByRole('searchbox')).toHaveCount(0);
    await expect(list(page).getByRole('radiogroup', { name: 'Status' })).toHaveCount(0);
  });

  // COR-2438 21b, 21e: with no chat, the page follows whether a chat can work: no provider asks for
  // one first, a provider with no agent asks for an agent, and New chat is never offered then.
  for (const theme of ['light', 'dark'] as const) {
    for (const width of [1280, 375]) {
      for (const setup of [
        {
          name: 'no provider',
          connected: false,
          title: 'Connect a provider first',
          action: 'Connect a provider',
          href: '/settings/models',
        },
        {
          name: 'no agent',
          connected: true,
          title: 'Create an agent first',
          action: 'Create an agent',
          href: '/agents/new',
        },
      ] as const) {
        test(`first use with ${setup.name} says so and links to the missing step, at ${width} pixels (${theme})`, async ({
          page,
          checkA11y,
        }) => {
          await page.addInitScript((selected) => {
            localStorage.setItem('weft-ui-theme', selected);
          }, theme);
          await answerOperation(page, 'bureau.reviews.list', (route, id) =>
            route.fulfill({ json: { jsonrpc: '2.0', id, result: { reviews: [] } } }),
          );
          await answerOperation(page, 'bureau.contexts.list', (route, id) =>
            route.fulfill({
              json: { jsonrpc: '2.0', id, result: { contexts: [], nextOffset: null } },
            }),
          );
          await answerOperation(page, 'bureau.agents.list', (route, id) =>
            route.fulfill({ json: { jsonrpc: '2.0', id, result: { agents: [] } } }),
          );
          await page.route('**/host/providers', (route) =>
            route.fulfill({
              json: {
                configurationRevision: null,
                providers: [
                  {
                    name: 'anthropic',
                    configured: setup.connected,
                    hasKey: setup.connected,
                    connected: setup.connected,
                  },
                ],
                catalog: [],
                models: [],
              },
            }),
          );
          await page.clock.setFixedTime(SAMPLE_NOW);
          await resizeAndSettle(page, { width, height: 900 });
          await page.goto('/chats');

          const state = page.getByTestId('chats-first-use');
          await expect(state.getByRole('heading', { level: 1 })).toHaveText(
            width === 375 ? 'Chat' : 'Chats',
          );
          await expect(state.getByRole('heading', { level: 2, name: setup.title })).toBeVisible();
          await expect(state.getByRole('link', { name: setup.action })).toHaveAttribute(
            'href',
            setup.href,
          );
          await expect(page.locator('main a[href="/chats/new"]')).toHaveCount(0);
          await expect(list(page)).toHaveCount(0);
          await expect(page.locator('main .cinder-empty-state')).toHaveCount(1);
          await checkA11y(`chat first use with ${setup.name} at ${width}px (${theme})`);
          if (ownsCapturePass(theme)) {
            await captureForDesignReview(page, {
              route: '/chats',
              state: `first use with ${setup.name} at ${width}`,
              source: SOURCE,
            });
          }
        });
      }
    }
  }

  test('a search with no results says what was searched and offers Clear search (17v)', async ({
    page,
  }) => {
    await openChats(page);
    await list(page).getByRole('searchbox', { name: 'Search chats' }).fill('parcelly');
    const state = list(page).locator('.cinder-empty-state');
    await expect(
      state.getByRole('heading', { level: 3, name: 'No chats match “parcelly”' }),
    ).toBeVisible();
    await expect(state).toContainText('Check the spelling or try another word.');
    await expect(page).toHaveURL(/\/chats$/);
    await expect(page.getByRole('heading', { name: 'Pick a chat' })).toHaveCount(0);
    await captureForDesignReview(page, { route: '/chats', state: 'no results', source: SOURCE });
    await state.getByRole('button', { name: 'Clear search' }).click();
    await expect(page.locator('[data-chat]')).toHaveCount(CHAT_COUNT);
  });

  test('loading is skeleton rows under the live header and "+", after 300 ms (17w)', async ({
    page,
  }) => {
    await page.clock.install({ time: SAMPLE_NOW_MILLISECONDS - 1_000 });
    await page.clock.pauseAt(SAMPLE_NOW);
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    await answerOperation(page, 'bureau.contexts.list', async (route) => {
      await gate;
      await route.fallback().catch(() => undefined);
    });
    await resizeAndSettle(page, { width: 1280, height: 900 });
    await page.goto('/chats');
    const pane = list(page);
    await expect(pane.getByRole('heading', { level: 1, name: 'Chats' })).toBeVisible();
    await expect(pane.getByRole('link', { name: 'New chat' })).toBeVisible();
    await expect(pane.locator('.cinder-skeleton-list')).toHaveCount(0);
    await page.clock.runFor(300);
    await expect(pane.locator('.cinder-skeleton-list')).toBeVisible();
    await expect(pane.locator('[data-chat]')).toHaveCount(0);
    await captureForDesignReview(page, { route: '/chats', state: 'loading', source: SOURCE });
    await page.clock.resume();
    release();
    await expect(page.locator('[data-chat]')).toHaveCount(CHAT_COUNT);
  });

  test('failing keeps the error in the list, and the rest of the page live (17x)', async ({
    page,
    pageErrors,
  }) => {
    // The test answers the list's read with a 500, and Chromium logs each such response.
    pageErrors.expectEvery({
      pattern: loggedFailedResponse(500, /\/jsonrpc/),
      reason: 'the test answers the chat list with a 500',
    });
    await answerOperation(page, 'bureau.contexts.list', (route) =>
      route.fulfill({ status: 500, json: { error: 'No.' } }),
    );
    await page.clock.setFixedTime(SAMPLE_NOW);
    await resizeAndSettle(page, { width: 1280, height: 900 });
    await page.goto('/chats');
    const state = list(page).locator('.cinder-error-state');
    await expect(
      state.getByRole('heading', { level: 3, name: 'Couldn’t load chats' }),
    ).toBeVisible();
    await expect(state).toContainText('Interborough didn’t send them back.');
    await expect(state.getByRole('button', { name: 'Try again' })).toContainClass(
      'button-variant-secondary',
    );
    // The rest of the page is live: the shell, the header, and the pane beside the list.
    await expect(page.getByRole('navigation', { name: 'Views' })).toBeVisible();
    await expect(list(page).getByRole('searchbox', { name: 'Search chats' })).toBeVisible();
    await expect(page.getByRole('region', { name: 'Open chat' })).toBeVisible();
    await captureForDesignReview(page, { route: '/chats', state: 'failing', source: SOURCE });
  });
});
