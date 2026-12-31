/**
 * The long turn of the ToolCallOptions board on the Chat page (COR-2016, design rows 21o, 21p, 21q,
 * and the comparisons 21a, 21b and 21c): thirty tool calls in one turn, one failed and one waiting
 * on the person, beside the chat list at 1280 pixels with a provider connected. The chat is outside
 * the sample world, so the showcase host's own Bureau operations are answered with this chat's
 * records (`fixtures/tool-call-turn.ts`) and every other chat stays the sample world's, except the
 * Oct 30 chat the Runs board owns, which the frame's list does not draw. The three comparisons the
 * board draws and did not choose (a tree on edge, chips grouped by tool, a dense table) are not
 * built, which the last tests check on the page that is. Each frame is captured for the design
 * review under its own name.
 */
import type { APIRequestContext, Locator, Page, Route } from '@playwright/test';

import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import { SAMPLE_NOW, SAMPLE_TIME_ZONE } from '~/fixtures/sample-now.ts';
import { SAMPLE_WORLD_THREADS } from '~/fixtures/sample-world-records.ts';
import {
  TOOL_CALL_TURN_CALLS,
  TOOL_CALL_TURN_MESSAGE,
  TOOL_CALL_TURN_QUESTION,
  TOOL_CALL_TURN_THREAD,
  TOOL_CALL_TURN_TITLE,
  toolCallTurnContext,
  toolCallTurnMessages,
} from '~/fixtures/tool-call-turn.ts';
import { decisionPrimary } from './approval-primary.ts';
import { deleteChats } from './chat-support.ts';
import { CODEX_DELEGATION_AGENT, CODEX_REVIEW_COMMAND } from './codex-delegation-agent.ts';
import { captureForDesignReview } from './design-review-capture.ts';
import { E2E_BARRIER_URL, E2E_BASE_URL, E2E_SHOWCASE_URL } from './e2e-constants.ts';
import { expect, test } from './fixtures.ts';
import { readBoxes } from './read-boxes.ts';
import { expectReplyLineOnOneRowAtPhoneWidths } from './reply-line.ts';

test.use({ baseURL: E2E_SHOWCASE_URL, timezoneId: SAMPLE_TIME_ZONE });

const SOURCE = 'chat-tool-call-turn.spec.ts';

/** The Oct 30 chat of the Runs board, which the long turn's frame does not list. */
const UNLISTED = 'sample-chat-order-4468';

/** The width the frame draws the chat list at (row 21p); the divider remembers it. */
const LIST_WIDTH = 250;

/** Answers the host's provider list as it would with a key in place. */
async function connectProvider(page: Page): Promise<void> {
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
}

/** What a request to the Bureau's JSON-RPC mount asks. */
interface Operation {
  readonly method?: string;
  readonly id?: unknown;
  readonly params?: {
    readonly contextId?: string;
    readonly origin?: string;
    readonly titleContains?: string;
    readonly activity?: string;
  };
}

const operationOf = (route: Route): Operation =>
  JSON.parse(route.request().postData() ?? '{}') as Operation;

/**
 * Opens the long turn's chat at 1280 pixels on the sample clock with a provider connected. The
 * Bureau answers for this chat from `fixtures/tool-call-turn.ts` (its record, its list entry and its
 * thread) as it would for a chat it held; the run it parks on is not there to attach to, which is
 * how a chat answers once its run is no longer live.
 */
async function openLongTurn(page: Page, request: APIRequestContext, height = 1100): Promise<void> {
  const read = await request.post(`${E2E_SHOWCASE_URL}/bureau/jsonrpc`, {
    data: {
      jsonrpc: '2.0',
      id: 1,
      method: 'bureau.contexts.get',
      params: { contextId: SAMPLE_WORLD_THREADS.refund },
    },
  });
  const kind = ((await read.json()) as { result: Record<string, unknown> }).result;
  const context = toolCallTurnContext(kind);
  await connectProvider(page);
  await page.addInitScript((width) => {
    try {
      localStorage.setItem('interborough-chats', String(width));
    } catch {
      // The divider is left where it is.
    }
  }, LIST_WIDTH);
  await page.route('**/jsonrpc', async (route) => {
    const body = operationOf(route);
    if (body.method === 'bureau.contexts.get' && body.params?.contextId === TOOL_CALL_TURN_THREAD) {
      await route.fulfill({ json: { jsonrpc: '2.0', id: body.id, result: context } });
      return;
    }
    const lists =
      body.method === 'bureau.contexts.list' &&
      (body.params?.origin === undefined || body.params.origin === 'chat') &&
      body.params?.titleContains === undefined &&
      (body.params?.activity === undefined || body.params.activity === 'awaiting-input');
    if (!lists) {
      await route.fallback();
      return;
    }
    const response = await route.fetch();
    const listed = (await response.json()) as {
      result: { contexts: Record<string, unknown>[] };
    };
    const contexts = [...listed.result.contexts, context]
      .filter((entry) => entry['id'] !== UNLISTED)
      .toSorted(
        (left, right) =>
          Date.parse(String(right['updatedAt'])) - Date.parse(String(left['updatedAt'])),
      );
    await route.fulfill({
      response,
      json: { ...listed, result: { ...listed.result, contexts } },
    });
  });
  await page.route(`**/ag-ui/threads/${TOOL_CALL_TURN_THREAD}/messages`, (route) =>
    route.fulfill({
      json: { threadId: TOOL_CALL_TURN_THREAD, messages: toolCallTurnMessages() },
    }),
  );
  await page.route(`**/ag-ui/threads/${TOOL_CALL_TURN_THREAD}/run`, (route) =>
    route.fulfill({
      contentType: 'text/event-stream',
      body: `data: ${JSON.stringify({ type: 'RUN_ERROR', message: 'none', code: 'RUN_NOT_FOUND' })}\n\n`,
    }),
  );
  await page.clock.setFixedTime(SAMPLE_NOW);
  await resizeAndSettle(page, { width: 1280, height });
  await page.goto(`/chats/${TOOL_CALL_TURN_THREAD}`);
  await expect(page.locator('[data-view="chat"]')).toHaveAttribute('data-state', 'ready');
  await expect(rail(page).first()).toBeVisible();
  await expect(page.locator('[data-chat-approval-open]')).toBeVisible();
}

const trail = (page: Page) => page.getByRole('navigation', { name: 'Breadcrumb' });
const sidebar = (page: Page) => page.getByRole('navigation', { name: 'Views' });
const chatList = (page: Page) => page.getByRole('region', { name: 'Chats' });
const openChat = (page: Page) => page.getByRole('region', { name: 'Open chat' });
const rail = (page: Page) => page.locator('.chat-tool-call-timeline');
/**
 * The call's row whose sentence says `words`: a `summary`, not a button. The sentence, not the row,
 * so `^` anchors past the glyph before it; the run's header can say the words too.
 */
const toolStep = (scope: Locator, words: RegExp): Locator =>
  scope.locator('summary.chat-tool-call-row').filter({
    has: scope.page().locator('.chat-tool-call-label', { hasText: words }),
    visible: true,
  });
const railRows = (page: Page): Locator => rail(page).locator('.chat-tool-call-row');
const rowOf = (page: Page, tool: string): Locator => railRows(page).filter({ hasText: tool });
const chatRow = (page: Page, title: string): Locator =>
  page.locator('[data-chat]').filter({ hasText: title });

/** The 4471 refund chat's title, as the list rows read it. */
const REFUND = 'Refund order 4471';

test.describe('the long turn beside the chat list (21o, 21p, 21q)', () => {
  test('copies the shell: Chat active, Reviews still 2, the amber Health dot, the breadcrumb and the top bar (21o)', async ({
    page,
    request,
  }) => {
    await openLongTurn(page, request);
    const navigation = sidebar(page);
    await expect(navigation.getByRole('link', { name: 'Chat' })).toHaveAttribute(
      'aria-current',
      'page',
    );
    // The approval would make it three; the board's frame leaves the badge at the sample world's two.
    await expect(navigation.getByRole('link', { name: 'Reviews, 2 need you' })).toContainText('2');
    await expect(
      navigation.getByRole('link', { name: /^Health/ }).locator('.cinder-status-dot'),
    ).toHaveAttribute('data-cinder-status', 'warning');
    await expect(trail(page).getByRole('link', { name: 'Chat' })).toBeVisible();
    await expect(trail(page).getByRole('button', { name: TOOL_CALL_TURN_TITLE })).toBeVisible();
    const banner = page.getByRole('banner');
    await expect(banner.getByRole('button', { name: /^Search everything/ })).toBeVisible();
    await expect(banner.getByRole('button', { name: /^Notifications/ })).toBeVisible();
    await expect(banner.getByRole('button', { name: 'Quick settings' })).toBeVisible();
    // A provider is connected and nothing is wrong with the connection: no banner on the page.
    await expect(page.locator('.cinder-banner')).toHaveCount(0);
    await captureForDesignReview(page, {
      route: '/chats/:chat',
      state: 'thirty tool calls',
      source: SOURCE,
    });
  });

  test('keeps the chat list at 250px beside the conversation, with its search, days and rows (21p)', async ({
    page,
    request,
  }) => {
    await openLongTurn(page, request);
    const list = chatList(page);
    const { box, conversation } = await readBoxes(page, {
      box: list,
      conversation: openChat(page),
    });
    expect(box.width).toBe(LIST_WIDTH);
    expect(box.x + box.width).toBeLessThanOrEqual(conversation.x + 1);

    await expect(list.getByRole('searchbox', { name: 'Search chats' })).toBeVisible();
    // At 250px the three status segments no longer fit on one line, so the frame draws none.
    await expect(list.getByRole('radiogroup', { name: 'Status' })).toHaveCount(0);
    await expect(list.locator('.cinder-data-list-group__header')).toHaveText([
      /^Today\s*Central time$/,
      'Yesterday, Sunday, Nov 1',
      'Thursday, Oct 29',
    ]);
    const parcelly = chatRow(page, TOOL_CALL_TURN_TITLE);
    await expect(parcelly).toContainText('9:52\u00a0AM');
    await expect(parcelly).toContainText('Waiting on you');
    await expect(parcelly).toContainText(TOOL_CALL_TURN_QUESTION);
    await expect(parcelly.getByRole('link')).toHaveAttribute('aria-current', 'true');
    // The selected row is tinted; the others are not.
    // The row's own surface: the first background at or above it that is not transparent.
    const tint = (row: Locator) =>
      row.evaluate((element) => {
        for (let node: Element | null = element; node !== null; node = node.parentElement) {
          const color = getComputedStyle(node).backgroundColor;
          if (color !== 'rgba(0, 0, 0, 0)') return color;
        }
        return 'rgba(0, 0, 0, 0)';
      });
    const others = [REFUND, 'Say hello', 'Rename the billing tables'];
    expect(await tint(parcelly)).not.toBe(await tint(chatRow(page, 'Say hello')));
    const refund = chatRow(page, REFUND);
    await expect(refund).toContainText('10:42\u00a0AM');
    await expect(refund).toContainText('Waiting on you');
    const hello = chatRow(page, 'Say hello');
    await expect(hello).toContainText('4:12\u00a0PM');
    await expect(hello).toContainText('Done');
    await expect(hello).toContainText('Hello! How can I help?');
    const billing = chatRow(page, 'Rename the billing tables');
    await expect(billing).toContainText('11:05\u00a0AM');
    await expect(billing).toContainText('Ended');
    await expect(billing).toContainText('The server restarted before I finished.');
    for (const title of others) await expect(chatRow(page, title)).toHaveCount(1);
    // The Runs board's Oct 30 chat is not in this frame's list.
    await expect(list).not.toContainText('Look up order 4468');
  });

  test('shows the heading, the message, the reply, and the approval status on the rail (21q)', async ({
    page,
    request,
  }) => {
    await openLongTurn(page, request);
    const heading = page.getByRole('heading', { level: 1, name: TOOL_CALL_TURN_TITLE });
    await expect(heading).toBeVisible();
    await expect(page.getByTestId('chat-header')).not.toContainText('Waiting on you');

    const conversation = openChat(page);
    const message = conversation.locator('.chat-message--user, [data-role="user"]').first();
    await expect(message).toContainText(TOOL_CALL_TURN_MESSAGE);
    await expect(message).toContainText('9:52\u00a0AM');
    await expect(message.getByRole('button', { name: /Branch/ })).toBeVisible();
    await expect(message.getByRole('button', { name: /Copy/ })).toBeVisible();
    await expect(
      conversation.getByText(
        'Checking the Parcelly damaged-carrier batch against the refund policy.',
        {
          exact: true,
        },
      ),
    ).toBeVisible();

    // One group for the turn's contiguous steps (COR-2723): Chat's header counts the steps that
    // worked of the group's 28 and says the failed one; the group opens on its problem. The
    // approved refund keeps its own group, with its receipt, and the waiting one stands after it.
    await expect(rail(page)).toHaveCount(3);
    const header = rail(page).first().locator('.chat-tool-call-summary');
    await expect(header).toContainText('27 of 28 steps');
    await expect(header).toContainText('1 failed');
    await expect(rail(page).locator('.chat-tool-call-item')).not.toHaveCount(0);
    await expect(rowOf(page, 'search-orders').first()).toBeVisible();
    const failed = rowOf(page, 'send-email');
    await expect(failed).toContainText('Failed');
    // The failed step opens on what went wrong, with Copy error; its input and its retry are in the
    // panel its row opens, said once.
    const failure = rail(page).locator('.chat-tool-call-failure');
    await expect(failure).toContainText('No reply from mail.example.com after 10s');
    await expect(failure.getByRole('button', { name: 'Copy error' })).toBeVisible();
    await expect(failure.getByRole('button', { name: 'Retry this step' })).toHaveCount(0);
    const waiting = railRows(page).filter({ hasText: 'Waiting for approval' });
    await expect(waiting).toHaveCount(1);
    // The approval is the waiting row's content, with Deny and Approve at its right.
    const approval = page.locator('[data-chat-approval-open]');
    await expect(approval.getByRole('heading', { level: 4 })).toHaveText(TOOL_CALL_TURN_QUESTION);
    await expect(approval.getByRole('button', { name: 'Deny' })).toBeVisible();
    // The refund names its amount, so its primary is "Refund $27.25", not "Approve".
    await expect(decisionPrimary(approval)).toBeVisible();
    await expect(decisionPrimary(approval)).toHaveAccessibleName('Refund $27.25');
    // Nothing was answered by opening the chat.
    await expect(decisionPrimary(approval)).toBeEnabled();
    await captureForDesignReview(page, {
      route: '/chats/:chat',
      state: 'thirty tool calls, whole conversation',
      source: SOURCE,
    });
    // The top of the turn: the group's header, its first steps and the folded run of identical
    // calls with its total time, which the capture of the whole conversation scrolls past.
    await rail(page).first().scrollIntoViewIfNeeded();
    await captureForDesignReview(page, {
      route: '/chats/:chat',
      state: 'thirty tool calls, top of the turn',
      source: SOURCE,
    });
  });
});

test.describe('the shipped turn display is Chat’s one timeline (21a, 21b, 21c)', () => {
  test('docks the retryable failed call’s panel beside the conversation when its row is chosen, and closes it back to the row', async ({
    page,
    request,
  }) => {
    await openLongTurn(page, request);
    await rowOf(page, 'send-email').click();
    const panel = page.locator('.cinder-tool-call-panel');
    await expect(panel).toBeVisible();
    await expect(panel).toContainText('Send email');
    await expect(panel).toContainText('send-email');
    await expect(panel).toContainText('Failed');
    await expect(panel).toContainText('call 28 of 30');
    await expect(panel.getByText('maya@example.com')).toBeVisible();
    await expect(panel).toContainText('No reply from mail.example.com after 10s');
    await expect(panel).toContainText('smtp-timeout');
    // Docked beside the conversation: about 340px wide, to the right of it, and the step's row pressed.
    const { box, conversation } = await readBoxes(page, {
      box: panel,
      conversation: openChat(page),
    });
    expect(Math.round(box.width)).toBeGreaterThanOrEqual(300);
    expect(Math.round(box.width)).toBeLessThanOrEqual(400);
    expect(box.x).toBeGreaterThanOrEqual(conversation.x + conversation.width - 400);
    await expect(rowOf(page, 'send-email')).toHaveAttribute('aria-pressed', 'true');
    await page.mouse.move(0, 0);
    await captureForDesignReview(page, {
      route: '/chats/:chat',
      state: 'thirty tool calls, failed call panel',
      source: SOURCE,
    });
    await panel.getByRole('button', { name: 'Close panel' }).click();
    await expect(panel).toHaveCount(0);
    await expect(rowOf(page, 'send-email')).toBeFocused();
  });

  test('is not a tree on edge: the group header and each step are the only disclosures, and a step opens in place (21a)', async ({
    page,
    request,
  }) => {
    await openLongTurn(page, request);
    // Each group's header is one disclosure.
    await expect(rail(page).locator('details > .chat-tool-call-toggle')).toHaveCount(3);
    await expect(openChat(page).getByRole('tree')).toHaveCount(0);
    // Every step is a disclosure of its own, closed until chosen.
    await expect(railRows(page).filter({ has: page.locator('summary') })).toHaveCount(0);
    await expect(rail(page).locator('details[open] > .chat-tool-call-row')).toHaveCount(0);
  });

  test('is not grouped by tool: no chips, no count per kind, no "Show all" (21b), and time order is kept', async ({
    page,
    request,
  }) => {
    await openLongTurn(page, request);
    await expect(page.getByText(/9 kinds/)).toHaveCount(0);
    await expect(page.getByText(/Showing .* only/)).toHaveCount(0);
    await expect(page.getByRole('button', { name: /^Show all/ })).toHaveCount(0);
    await expect(rail(page).locator('.cinder-chip, [data-cinder-chip]')).toHaveCount(0);
    const names = await rail(page)
      .locator('.chat-tool-call-name')
      .evaluateAll((codes) =>
        codes.map((code) => code.textContent?.replace(/\s*×\d+$/, '').trim()),
      );
    // Time order: the search first, and the refunds last, whatever the tool.
    expect(names[0]).toBe('search-orders');
    expect(names.slice(-3)).toEqual(['send-email', 'issue-refund', 'issue-refund']);
    expect(names.indexOf('check-inventory')).toBeGreaterThan(names.lastIndexOf('lookup-order'));
  });

  test('is not a table: no columns for the tool, key input, result, status and duration (21c)', async ({
    page,
    request,
  }) => {
    await openLongTurn(page, request);
    await expect(openChat(page).getByRole('table')).toHaveCount(0);
    await expect(openChat(page).getByRole('columnheader')).toHaveCount(0);
    await expect(openChat(page).getByText('Key input', { exact: true })).toHaveCount(0);
    // Every step is a list item of one list.
    await expect(rail(page).getByRole('list').first()).toBeAttached();
    expect(TOOL_CALL_TURN_CALLS).toBeGreaterThan(1);
  });
});

for (const width of [375, 1280]) {
  test(`delegates to Codex and reviews its command from chat at ${width} pixels`, async ({
    page,
  }) => {
    let thread: string | undefined;
    const reviewPage = await page.context().newPage();
    try {
      await resizeAndSettle(page, { width, height: 900 });
      await page.goto(
        `${E2E_BASE_URL}/chats/new?agent=${encodeURIComponent(CODEX_DELEGATION_AGENT)}`,
      );
      await page.getByRole('textbox').fill('Review the notes.');
      await page.getByRole('textbox').press('Enter');
      await expect(page).toHaveURL(/\/chats\/(?!new(?:$|\?))[^/?]+$/);
      thread = decodeURIComponent(new URL(page.url()).pathname.split('/').at(-1) ?? '');

      const child = page
        .locator('.chat-tool-call-group [data-kind="child-run"]')
        .filter({ hasText: 'Codex' });
      await expect(child.getByText('On your ChatGPT plan')).toBeVisible();
      await expect(child.getByText('Waiting on you')).toBeVisible();
      await expect(child.getByRole('link', { name: 'View run' })).toHaveAttribute(
        'href',
        /^\/runs\/run-/,
      );
      await child.getByText('Ran cat notes.txt → exit 0').click();
      await expect(child.getByText('The fixture contains two notes.')).toBeVisible();
      await child.getByText('Edited notes.txt').click();
      await expect(child.getByText('+new', { exact: true })).toBeVisible();
      const review = child.getByRole('link', { name: 'Review', exact: true });
      await expect(review).toBeVisible();
      await captureForDesignReview(page, {
        route: '/chats/:chat',
        state: 'codex delegation awaiting approval',
        source: SOURCE,
      });

      const href = await review.getAttribute('href');
      if (href === null) throw new Error('The child review has no address.');
      await reviewPage.goto(new URL(href, E2E_BASE_URL).href);
      await expect(
        reviewPage.getByRole('heading', { name: `Run ${CODEX_REVIEW_COMMAND}?`, exact: true }),
      ).toBeVisible();
      await reviewPage.getByRole('button', { name: 'Deny', exact: true }).click();
      await expect(child.getByText('Asked to change draft.txt')).toBeVisible();
      const fileReview = await review.getAttribute('href');
      if (fileReview === null) throw new Error('The file review has no address.');
      await resizeAndSettle(reviewPage, { width, height: 900 });
      await reviewPage.goto(new URL(fileReview, E2E_BASE_URL).href);
      await expect(
        reviewPage.getByRole('heading', { name: 'Change draft.txt?', exact: true }),
      ).toBeVisible();
      const patch = reviewPage.getByRole('region', { name: 'Changes to draft.txt' });
      await expect(patch.getByText('Removed line 1: unreviewed draft')).toBeAttached();
      await expect(patch.getByText('Added line 1: reviewed draft')).toBeAttached();
      const risk = reviewPage.getByText('It wants to change 1 file in', { exact: false });
      const boxes = await readBoxes(reviewPage, { risk, patch });
      expect(boxes.risk.y + boxes.risk.height).toBeLessThan(boxes.patch.y);
      await captureForDesignReview(reviewPage, {
        route: '/reviews',
        state: 'codex file change approval',
        source: SOURCE,
      });
      await reviewPage.getByRole('button', { name: 'Deny', exact: true }).click();
      await expect(child.getByText('Finished', { exact: true })).toBeVisible();
      await expect(page.getByText(/"untrusted":/)).toHaveCount(0);
      await expect(child.getByText('1 command, 1 file change')).toBeVisible();
      await captureForDesignReview(page, {
        route: '/chats/:chat',
        state: 'codex delegation finished',
        source: SOURCE,
      });
    } finally {
      await reviewPage.close();
      if (thread) await deleteChats([thread], E2E_BASE_URL);
    }
  });
}

/**
 * Rests the transcript on its newest message and waits until it has stayed there: its end is where
 * a frame of a finished turn is taken. A viewport resize or an opened output leaves the transcript
 * wherever the layout put it, and where that is differs from one run to the next (a frame of one
 * run rested 78px higher than the same frame of another, COR-3319); a transcript that rests on its
 * end is the one place every run agrees on. It waits on the transcript settling, not on a time.
 */
async function restTranscriptAtLatest(page: Page): Promise<void> {
  let previousHeight: number | undefined;
  await expect
    .poll(
      async () => {
        const reading = await page.evaluate(() => {
          const transcript = document.querySelector<HTMLElement>('.chat-timeline');
          if (!transcript) return undefined;
          transcript.scrollTop = transcript.scrollHeight;
          return {
            height: transcript.scrollHeight,
            gap: transcript.scrollHeight - transcript.scrollTop - transcript.clientHeight,
          };
        });
        const settled =
          reading !== undefined && reading.gap < 1 && reading.height === previousHeight;
        previousHeight = reading?.height;
        return settled;
      },
      { message: 'the transcript rests on its newest message' },
    )
    .toBe(true);
}

/** How far the page's outlet could scroll: nothing, on a chat in a window of ordinary height. */
function outletOverflow(page: Page): Promise<number> {
  return page
    .locator('main.weft-shell-outlet')
    .evaluate((outlet) => outlet.scrollHeight - outlet.clientHeight);
}

for (const width of [375, 1280, 1920]) {
  test(`lays the chat out around a failed-refresh notice at ${width} pixels`, async ({ page }) => {
    await page.clock.setFixedTime(new Date(SAMPLE_NOW));
    await resizeAndSettle(page, { width, height: 900 });
    await page.goto(`${E2E_BASE_URL}/chats`);
    // The list with no chat open, which has the spacer after it too.
    await expect(page.locator('.ib-chats, [data-chat-first-use]').first()).toBeVisible();
    expect(await outletOverflow(page)).toBe(0);
    await page.goto(`${E2E_BASE_URL}/chats/new?agent=${encodeURIComponent('demo:assistant')}`);
    await expect(page.getByRole('textbox', { name: 'Message', exact: true })).toBeVisible();
    // The new chat's one probe, the agent list, fails when it is asked again.
    await page.route('**/jsonrpc', async (route) => {
      const body = route.request().postData() ?? '';
      if (!body.includes('"bureau.agents.list"')) return route.fallback();
      const { id } = JSON.parse(body) as { id: unknown };
      await route.fulfill({
        json: { jsonrpc: '2.0', id, error: { code: -32603, message: 'unavailable' } },
      });
    });
    await page.clock.setFixedTime(new Date(new Date(SAMPLE_NOW).getTime() + 60_000));
    await page.evaluate(() => window.dispatchEvent(new Event('visibilitychange')));
    await expect(page.locator('.weft-view__refresh-error')).toBeVisible();
    expect(await outletOverflow(page)).toBe(0);
    await expect(page.getByRole('textbox', { name: 'Message', exact: true })).toBeInViewport({
      ratio: 1,
    });
  });
}

/**
 * In a window shorter than the chat's least height (a zoomed desktop, a phone on its side) the page
 * itself scrolls, so the composer and Send can still be brought wholly into view (COR-3318).
 */
async function expectComposerReachable(page: Page): Promise<void> {
  const composer = page.getByRole('textbox', { name: 'Message', exact: true });
  const send = page.getByRole('button', { name: 'Send message', exact: true });
  for (const control of [composer, send]) {
    await control.evaluate((element) => element.scrollIntoView({ block: 'nearest' }));
    await expect(control).toBeInViewport({ ratio: 1 });
  }
}

/**
 * A Codex chat that ends at its stopped notice, scrolled to that notice (COR-3317, COR-3318). The
 * title row stays fully below the top bar, because only the transcript scrolls; and on a phone the
 * notice's sentence wraps across the column in at most two lines, with the whole sentence on screen.
 */
async function expectStoppedNoticeLayout(
  page: Page,
  retainedChanges: Locator,
  continueTurn: Locator,
): Promise<void> {
  await retainedChanges.evaluate((element) => element.scrollIntoView({ block: 'center' }));
  await expect(retainedChanges).toBeInViewport({ ratio: 1 });
  await expect(continueTurn).toBeInViewport({ ratio: 1 });
  const { header, topbar, sentence } = await readBoxes(page, {
    header: page.getByTestId('chat-header'),
    topbar: page.locator('header.weft-shell-topbar'),
    sentence: retainedChanges,
  });
  expect(header.y).toBeGreaterThanOrEqual(topbar.y + topbar.height - 0.5);
  expect(await outletOverflow(page)).toBe(0);
  const viewport = page.viewportSize();
  if (viewport !== null && viewport.width < 500) {
    const lineHeight = await retainedChanges.evaluate((element) => {
      const style = getComputedStyle(element);
      // `line-height: normal` reads as no number: the roomiest ordinary line is 1.5 times the size.
      return Number.parseFloat(style.lineHeight) || Number.parseFloat(style.fontSize) * 1.5;
    });
    expect(lineHeight).toBeGreaterThan(0);
    expect(sentence.height).toBeLessThanOrEqual(lineHeight * 2 + 1);
    expect(sentence.y + sentence.height).toBeLessThanOrEqual(viewport.height);
  }
}

for (const [width, textSize] of [
  [320, '100%'],
  [1280, '200%'],
] as const) {
  test(`keeps several files and a long move inside the approval at ${width} pixels, ${textSize} text`, async ({
    page,
    request,
  }) => {
    const prepared = await request.get(`${E2E_BARRIER_URL}/codex-chat/origin`);
    const { origin } = (await prepared.json()) as { origin: string };
    await resizeAndSettle(page, { width, height: 900 });
    await page.goto(`${origin}/chats/new?agent=codex-chat-proof`);
    await page.evaluate((size) => {
      document.documentElement.style.fontSize = size;
    }, textSize);
    const composer = page.getByRole('textbox').last();
    await composer.fill('approve-files');
    await composer.press('Enter');

    const approval = page.getByRole('alert').filter({ hasText: 'Change 3 files?' });
    const approve = approval.getByRole('button', { name: 'Approve', exact: true });
    await expect(approve).toBeVisible();
    await expect(approval.getByText('moves to')).toHaveCount(2);
    const card = await readBoxes(page, { approval, approve });
    expect(card.approve.x).toBeGreaterThanOrEqual(card.approval.x);
    expect(card.approve.x + card.approve.width).toBeLessThanOrEqual(
      card.approval.x + card.approval.width,
    );
    // The lines of a patch scroll in their own box; everything else ends inside the card.
    const outside = await approval.evaluate((element) => {
      const edge = element.getBoundingClientRect().right + 0.5;
      return [...element.querySelectorAll('*')]
        .filter((child) => child.closest('.cinder-source-diff-viewer__lines') === null)
        .filter((child) => child.getBoundingClientRect().right > edge)
        .map((child) => `${child.tagName} ${child.textContent?.trim().slice(0, 40)}`);
    });
    expect(outside).toEqual([]);
    expect(await approval.evaluate((element) => element.scrollWidth - element.clientWidth)).toBe(0);
    await approval.getByRole('button', { name: 'Deny', exact: true }).click();
    await expect(approval).toBeHidden();
  });
}

for (const width of [375, 1280]) {
  test(`uses a direct Codex agent in Chat at ${width} pixels`, async ({ page, request }) => {
    const prepared = await request.get(`${E2E_BARRIER_URL}/codex-chat/origin`);
    expect(prepared.ok()).toBe(true);
    const { origin } = (await prepared.json()) as { origin: string };
    await resizeAndSettle(page, { width, height: 900 });
    await page.goto(`${origin}/chats/new?agent=codex-chat-proof`);

    async function send(message: string) {
      const composer = page.getByRole('textbox').last();
      await composer.fill(message);
      await composer.press('Enter');
    }

    const transcript = page.getByRole('log', { name: 'Messages' });
    const stop = page.getByRole('button', { name: 'Stop generating' });
    await send('approve-file');
    await expect(page).toHaveURL(/\/chats\/(?!new(?:$|\?))[^/?]+$/);
    const approval = page.getByRole('alert').filter({ hasText: 'Change notes.txt?' });
    const patch = approval.getByRole('region', { name: 'Changes to notes.txt' });
    await expect(patch.getByText('Removed line 1: old')).toBeAttached();
    await expect(patch.getByText('Added line 1: new')).toBeAttached();
    await expect(patch).toHaveCSS('border-inline-start-width', '1px');
    await expect(patch.locator('.cinder-source-diff-viewer__lines')).toHaveCSS(
      'border-radius',
      '0px',
    );
    await expect(patch.locator('[data-cinder-line-kind=addition]')).toHaveCSS(
      'background-color',
      'rgba(0, 0, 0, 0)',
    );
    await expect(approval.getByRole('link', { name: 'Review in deck' })).toHaveAttribute(
      'href',
      /\/reviews\?review=bureau(?:%3A|:)/,
    );
    await captureForDesignReview(page, {
      route: '/chats/:chat',
      state: 'direct codex file approval',
      source: SOURCE,
    });
    await approval.getByRole('button', { name: 'Deny', exact: true }).click();
    await expect(transcript.getByText('{"decision":"decline"}')).toBeVisible();

    await expect(stop).toBeHidden();
    await send('approve-command');
    const commandApproval = page.getByRole('alert').filter({ hasText: 'Run rm -rf build?' });
    await expect(
      commandApproval.getByRole('checkbox', {
        name: 'Allow this exact command for the rest of this chat',
      }),
    ).toBeVisible();
    await expect(commandApproval.locator('time')).toHaveText(/just now|\d+ (?:sec|min)\.? ago/);
    await captureForDesignReview(page, {
      route: '/chats/:chat',
      state: 'direct codex command approval',
      source: SOURCE,
    });
    await commandApproval.getByRole('button', { name: 'Add note' }).click();
    await commandApproval.getByRole('textbox', { name: 'Note' }).fill('Keep the existing build.');
    await captureForDesignReview(page, {
      route: '/chats/:chat',
      state: 'direct codex approval with denial note',
      source: SOURCE,
    });
    await commandApproval.getByRole('button', { name: 'Deny', exact: true }).click();
    await expect(
      transcript.getByText(
        'steered:Approval denied. The operator’s reason: Keep the existing build.',
      ),
    ).toBeVisible();

    await expect(stop).toBeHidden();
    await send('approve-command');
    await commandApproval
      .getByRole('checkbox', { name: 'Allow this exact command for the rest of this chat' })
      .check();
    await commandApproval.getByRole('button', { name: 'Approve', exact: true }).click();
    await expect(transcript.getByText('{"decision":"accept"}')).toBeVisible();

    await expect(stop).toBeHidden();
    await send('run-command-slow');
    const runningCommand = toolStep(transcript, /^Running printf ready…/);
    try {
      await expect(runningCommand.locator('[data-elapsed]')).toBeVisible();
      const composer = page.getByRole('textbox', { name: 'Message', exact: true });
      const model = page.getByLabel('Model', { exact: true });
      const sendButton = page.getByRole('button', { name: 'Send message', exact: true });
      const runClock = page.locator('[data-chat-running]');
      await expect(composer).toHaveAttribute('aria-placeholder', 'Message Codex Chat Proof…');
      await expect(sendButton).toBeVisible();
      await expect(sendButton).toBeDisabled();
      // The page can't tell whether anything waits under Up next, so the hint covers both.
      await expect(page.locator('[data-chat-composer-status="note"]')).toHaveText(
        'A message sent now reaches Codex Chat Proof while it works, unless one is waiting under Up next.',
      );
      if (width === 375) {
        for (const phoneWidth of [320, 375]) {
          await resizeAndSettle(page, { width: phoneWidth, height: 900 });
          await expect(runClock).toBeHidden();
          const boxes = await readBoxes(page, { model, stop, send: sendButton });
          const centerY = (box: typeof boxes.model) => box.y + box.height / 2;
          expect(Math.abs(centerY(boxes.model) - centerY(boxes.stop))).toBeLessThan(1);
          expect(Math.abs(centerY(boxes.stop) - centerY(boxes.send))).toBeLessThan(1);
          expect(boxes.model.x).toBeLessThan(boxes.stop.x);
          expect(boxes.stop.x).toBeLessThan(boxes.send.x);
          const value = model.getByText('gpt-5', { exact: true });
          await expect(value).toBeVisible();
          expect(
            await value.evaluate((element) => element.scrollWidth <= element.clientWidth),
          ).toBe(true);
        }
      } else {
        await expect(runClock).toContainText('Running');
        await expect(runClock).toBeVisible();
      }
      await captureForDesignReview(page, {
        route: '/chats/:chat',
        state: 'direct codex command running',
        source: SOURCE,
        ready: async () => {
          await runningCommand.scrollIntoViewIfNeeded();
          await expect(runningCommand).toBeInViewport();
        },
      });
    } finally {
      const released = await request.post(`${E2E_BARRIER_URL}/codex-chat/release-command`);
      expect(released.ok()).toBe(true);
    }
    const completedCommand = toolStep(transcript, /^Ran printf ready/).filter({
      hasText: /exit 0/,
    });
    await expect(completedCommand).toContainText('3.0s');
    await expect(stop).toBeHidden();
    const outputText = 'Fixture command output';
    const commandOutput = transcript.getByText(outputText, { exact: true });
    await expect(commandOutput).toBeHidden();
    const targetGap = width === 375 ? 42 : 32;
    // The last turn can still settle after Stop disappears. Establish the reading position
    // across a layout before opening the command. The disclosure itself is pressed just once.
    await expect
      .poll(async () => {
        const before = await readBoxes(page, { timeline: transcript, command: completedCommand });
        const gap =
          before.timeline.y + before.timeline.height - before.command.y - before.command.height;
        await transcript.evaluate(
          (node, shift) => node.scrollBy({ top: shift, behavior: 'instant' }),
          targetGap - gap,
        );
        await page.evaluate(
          () =>
            new Promise<void>((resolve) =>
              requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
            ),
        );
        const after = await readBoxes(page, { timeline: transcript, command: completedCommand });
        return Math.round(
          after.timeline.y + after.timeline.height - after.command.y - after.command.height,
        );
      })
      .toBe(targetGap);
    await completedCommand.click();
    await expect(commandOutput).toBeVisible();
    const outputPanel = transcript.locator('.cinder-code-block').filter({ hasText: outputText });
    const endPadding = await transcript.evaluate((node) =>
      parseFloat(getComputedStyle(node).scrollPaddingBottom),
    );
    await expect
      .poll(async () => {
        const { timeline, panel } = await readBoxes(page, {
          timeline: transcript,
          panel: outputPanel,
        });
        return panel.y + panel.height <= timeline.y + timeline.height - endPadding;
      })
      .toBe(true);
    const edge = await commandOutput.evaluate(
      (node) => getComputedStyle(node.closest('.cinder-code-block')!, '::after').boxShadow,
    );
    expect(edge).not.toContain('rgba(0, 0, 0, 0)');
    expect(edge).not.toBe('none');
    if (width === 1280) {
      const selected = page.locator(
        '.cinder-chat-conversation-list__rows [data-chat]:has([aria-current])',
      );
      await expect(selected).toHaveCount(1);
      const alignment = await selected.evaluate((row) => {
        const header = row
          .closest('.cinder-data-list-group')!
          .querySelector('.cinder-data-list-group__header')!;
        const edge = (node: Element) => {
          const box = node.getBoundingClientRect();
          const rule = getComputedStyle(node, '::after');
          return [box.left + parseFloat(rule.left), box.right - parseFloat(rule.right)];
        };
        const box = row.getBoundingClientRect();
        return {
          row: [box.left, box.right],
          separator: row.nextElementSibling ? edge(row) : null,
          header: edge(header),
          background: getComputedStyle(row).backgroundColor,
        };
      });
      expect(alignment.row).toEqual(alignment.header);
      if (alignment.separator) expect(alignment.separator).toEqual(alignment.row);
      expect(alignment.background).not.toBe('rgba(0, 0, 0, 0)');
    }
    const startupRecovery = transcript.getByText(
      'Check the command and working folder, then ask Codex to try again.',
      { exact: true },
    );
    await expect(startupRecovery).toHaveCount(0);
    await captureForDesignReview(page, {
      route: '/chats/:chat',
      state: 'direct codex command completed',
      source: SOURCE,
      ready: () => restTranscriptAtLatest(page),
    });

    await expect(stop).toBeHidden();
    await send('fail-command');
    const failedCommand = toolStep(transcript, /^Failed to run missing-command/);
    await expect(failedCommand.locator('[data-status=failed]')).toBeVisible();
    await expect(failedCommand).toHaveAccessibleName('Failed to run missing-command');
    await expect(transcript.getByText('Executable not found', { exact: true })).toBeVisible();
    await expect(startupRecovery).toBeVisible();
    await expect(page.getByTestId('chat-header').getByText('Done', { exact: true })).toBeVisible();
    await captureForDesignReview(page, {
      route: '/chats/:chat',
      state: 'direct codex command failed to start',
      source: SOURCE,
      ready: () => restTranscriptAtLatest(page),
    });

    await expect(stop).toBeHidden();
    await send('hold');
    await expect(stop).toBeVisible();
    await send('Use the latest notes.');
    await expect(transcript.getByText('steered:Use the latest notes.')).toBeVisible();
    await expect(transcript.getByText('Sent while Codex Chat Proof was working')).toBeVisible();
    if (width === 375) await expectReplyLineOnOneRowAtPhoneWidths(page);
    await captureForDesignReview(page, {
      route: '/chats/:chat',
      state: 'direct codex delivered follow-up',
      source: SOURCE,
      ready: () => restTranscriptAtLatest(page),
    });
    // Revisit the completed command in history: opening it must not move the reader.
    await completedCommand.evaluate((node) => node.scrollIntoView({ block: 'center' }));
    await completedCommand.click();
    await expect(commandOutput).toBeHidden();
    const historyPosition = await transcript.evaluate((node) => node.scrollTop);
    await completedCommand.click();
    await expect(commandOutput).toBeVisible();
    await page.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    );
    expect(await transcript.evaluate((node) => node.scrollTop)).toBe(historyPosition);

    await expect(stop).toBeHidden();
    await send('hold');
    await stop.click();
    const stopped = transcript.getByText('Stopped by you', { exact: true });
    const retainedChanges = transcript.getByText(
      'Changes Codex Chat Proof already made stay in the folder.',
      { exact: true },
    );
    const continueTurn = transcript.getByRole('button', { name: 'Continue', exact: true });
    await expect(stopped).toBeVisible();
    await expect(retainedChanges).toBeVisible();
    await expect(transcript.getByRole('button', { name: 'Discard', exact: true })).toHaveCount(0);
    if (width === 1280) {
      const { badge, action } = await readBoxes(page, { badge: stopped, action: continueTurn });
      expect(action.x).toBeGreaterThan(badge.x + badge.width);
      expect(Math.abs(action.y + action.height / 2 - badge.y - badge.height / 2)).toBeLessThan(1);
    }
    await expectStoppedNoticeLayout(page, retainedChanges, continueTurn);
    if (width === 375) {
      // The narrowest phone: a capture reaches it only when one is being made.
      await resizeAndSettle(page, { width: 320, height: 900 });
      await expectStoppedNoticeLayout(page, retainedChanges, continueTurn);
      await resizeAndSettle(page, { width, height: 900 });
    }
    await captureForDesignReview(page, {
      route: '/chats/:chat',
      state: 'direct codex stopped',
      source: SOURCE,
      ready: () => expectStoppedNoticeLayout(page, retainedChanges, continueTurn),
    });
    if (width === 375) {
      for (const short of [
        { width: 640, height: 400 },
        { width: 844, height: 390 },
      ]) {
        await resizeAndSettle(page, short);
        await expectComposerReachable(page);
      }
      await resizeAndSettle(page, { width, height: 900 });
    }
    await continueTurn.click();
    await expect(transcript.getByText('ready', { exact: true })).toBeVisible();
    await page.reload();
    await expect(transcript.getByText('steered:Use the latest notes.')).toBeVisible();
    await expect(transcript.getByText('ready', { exact: true })).toBeVisible();
  });
}

test('scrolls wide Codex command output and numbered file changes inside Chat on a phone', async ({
  page,
  request,
}) => {
  const prepared = await request.get(`${E2E_BARRIER_URL}/codex-chat/origin`);
  expect(prepared.ok()).toBe(true);
  const { origin } = (await prepared.json()) as { origin: string };
  await resizeAndSettle(page, { width: 320, height: 900 });
  await page.goto(`${origin}/chats/new?agent=codex-chat-proof`);
  const transcript = page.getByRole('log', { name: 'Messages' });
  const composer = page.getByRole('textbox', { name: 'Message', exact: true });
  await composer.fill('run-command-wide');
  await composer.press('Enter');
  try {
    await expect(toolStep(transcript, /^Running printf ready…/)).toBeVisible();
  } finally {
    const released = await request.post(`${E2E_BARRIER_URL}/codex-chat/release-command`);
    expect(released.ok()).toBe(true);
  }

  const command = toolStep(transcript, /^Ran printf ready/);
  const change = toolStep(transcript, /^Edited wide-notes.txt/);
  await command.click();
  await change.click();
  const output = transcript.locator('.cinder-code-block__viewport');
  const diff = transcript.getByRole('region', { name: 'Changes to wide-notes.txt' });
  await expect(diff.locator('.cinder-source-diff-viewer__line-number')).toHaveCount(4);
  await expect(diff.getByText(/^Removed line 1: old/)).toBeAttached();
  await expect(diff.getByText(/^Added line 1: new/)).toBeAttached();

  for (const width of [320, 375]) {
    await resizeAndSettle(page, { width, height: 900 });
    const dimensions = await output.evaluate((element) => {
      const panel = element.closest<HTMLElement>('.weft-chat-codex-output');
      if (!panel) throw new Error('Missing command output panel');
      panel.scrollTop = 80;
      return {
        height: panel.clientHeight,
        scrollTop: panel.scrollTop,
        cap: parseFloat(getComputedStyle(document.documentElement).fontSize) * 16,
      };
    });
    expect(dimensions.height).toBeLessThanOrEqual(dimensions.cap);
    expect(dimensions.scrollTop).toBeGreaterThan(0);

    for (const viewport of [output, diff]) {
      await expect(viewport).toHaveAttribute('tabindex', '0');
      expect(
        await viewport.evaluate((element) => {
          element.scrollLeft = 80;
          return element.scrollLeft;
        }),
      ).toBeGreaterThan(0);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
  }
});

test('sends a message to Codex while a command approval is waiting', async ({ page, request }) => {
  const prepared = await request.get(`${E2E_BARRIER_URL}/codex-chat/origin`);
  expect(prepared.ok()).toBe(true);
  const { origin } = (await prepared.json()) as { origin: string };
  await page.goto(`${origin}/chats/new?agent=codex-chat-proof`);
  const composer = page.getByRole('textbox', { name: 'Message', exact: true });
  await composer.fill('approve-command');
  await composer.press('Enter');
  const approval = page.getByRole('alert').filter({ hasText: 'Run rm -rf build?' });
  await expect(approval).toBeVisible();
  const steerRequest = page.waitForRequest((candidate) => {
    if (candidate.method() !== 'POST' || !candidate.url().endsWith('/jsonrpc')) return false;
    try {
      return (candidate.postDataJSON() as { method?: unknown }).method === 'bureau.contexts.input';
    } catch {
      return false;
    }
  });
  const steers = async () => {
    const response = await request.get(`${E2E_BARRIER_URL}/codex-chat/steers`);
    expect(response.ok()).toBe(true);
    return ((await response.json()) as { steers: number }).steers;
  };
  const steersBefore = await steers();
  await composer.fill('Check the project notes first.');
  await composer.press('Enter');
  const transcript = page.getByRole('log', { name: 'Messages' });
  await expect(
    transcript.getByText('Check the project notes first.', { exact: true }),
  ).toBeVisible();
  // The row shows before the run has the message: the Codex runner takes waiting input on its own
  // poll, and an input its turn ends without taking is canceled, never steered. A Deny sent first
  // ended the turn ahead of it (COR-3157, run 49820984788), so the decision waits for the Bureau's
  // receipt to say the run took the message into the turn, read by an exact replay of the input.
  const steer = await steerRequest;
  const steerParams = steer.postDataJSON() as { params?: unknown };
  await expect
    .poll(async () => {
      const response = await request.post(steer.url(), {
        data: {
          jsonrpc: '2.0',
          id: 'steer-receipt',
          method: 'bureau.contexts.input',
          params: steerParams.params,
        },
      });
      const body = (await response.json()) as {
        result?: { receipt?: { state?: string } };
        error?: unknown;
      };
      // A fault is returned whole, so a deadline that passes on one says which.
      return body.result?.receipt?.state ?? JSON.stringify(body.error ?? body);
    })
    .toBe('promoted');
  await expect(approval).toBeVisible();
  // The runner claims a message sent during a turn on its next poll and steers the turn with it.
  // Denied before that, the turn ends first and the message starts a turn of its own instead.
  await expect.poll(steers).toBeGreaterThan(steersBefore);
  await approval.getByRole('button', { name: 'Deny', exact: true }).click();
  await expect(transcript.getByText('steered:Check the project notes first.')).toBeVisible();
});

test('restores a waiting Codex approval in Chat and Reviews after restart', async ({
  page,
  request,
}) => {
  test.slow();
  const endpoint = `${E2E_BARRIER_URL}/codex-chat/restartable`;
  const prepared = await request.get(endpoint);
  expect(prepared.ok()).toBe(true);
  const { origin } = (await prepared.json()) as { origin: string };
  await page.goto(`${origin}/chats/new?agent=codex-chat-proof`);
  const composer = page.getByRole('textbox').last();
  await composer.fill('approve-command');
  await composer.press('Enter');
  await expect(page).toHaveURL(/\/chats\/(?!new(?:$|\?))[^/?]+$/);
  const chatUrl = page.url();
  const approval = page.getByRole('alert').filter({ hasText: 'Run rm -rf build?' });
  const reviewLink = approval.getByRole('link', { name: 'Review in deck' });
  await expect(reviewLink).toBeVisible();
  const reviewAddress = await reviewLink.getAttribute('href');
  expect(reviewAddress).toMatch(/\/reviews\?review=bureau(?:%3A|:)/);

  await page.goto('about:blank');
  const restarted = await request.post(endpoint);
  expect(restarted.ok()).toBe(true);
  await page.goto(chatUrl);
  await expect(approval).toBeVisible();
  await expect(page.getByText('Answer below', { exact: true })).toHaveCount(0);
  await expect(page.getByText('Waiting for approval', { exact: true })).toBeVisible();
  await expect(reviewLink).toHaveAttribute('href', reviewAddress ?? '');
  await captureForDesignReview(page, {
    route: '/chats/:chat',
    state: 'direct codex approval restored after restart',
    source: SOURCE,
  });
  await reviewLink.click();
  await expect(page).toHaveURL(/\/reviews\?review=/);
  const review = page.getByRole('region', { name: 'Review' });
  await expect(review.getByRole('heading', { name: 'Run rm -rf build?' })).toBeVisible();
  await captureForDesignReview(page, {
    route: '/reviews',
    state: 'direct codex review restored after restart',
    source: SOURCE,
  });
  await review.getByRole('button', { name: 'Deny', exact: true }).click();
  await page.goto(chatUrl);
  await expect(approval).toBeHidden();
  const transcript = page.getByRole('log', { name: 'Messages' });
  await expect(transcript.getByText('{"decision":"decline"}')).toBeVisible();
  await expect(transcript.getByText(/Denied by you in Reviews/)).toBeVisible();
  await captureForDesignReview(page, {
    route: '/chats/:chat',
    state: 'direct codex command denied in Reviews',
    source: SOURCE,
  });
});

test('reopens interrupted and idle Codex chats on the same thread', async ({ page, request }) => {
  test.slow();
  const endpoint = `${E2E_BARRIER_URL}/codex-chat/restartable`;
  const prepared = await request.get(endpoint);
  expect(prepared.ok()).toBe(true);
  const { origin } = (await prepared.json()) as { origin: string };
  await page.goto(`${origin}/chats/new?agent=codex-chat-proof`);
  const composer = page.getByRole('textbox', { name: 'Message', exact: true });
  const transcript = page.getByRole('log', { name: 'Messages' });
  const replies = transcript.getByText('ready', { exact: true });
  const stop = page.getByRole('button', { name: 'Stop generating' });
  const first = 'First turn before we close.';

  async function send(text: string) {
    await composer.fill(text);
    await composer.press('Enter');
  }

  async function restart(chatUrl: string) {
    await page.goto('about:blank');
    const restarted = await request.post(endpoint);
    expect(restarted.ok()).toBe(true);
    await page.goto(chatUrl);
  }

  await send(first);
  await expect(page).toHaveURL(/\/chats\/(?!new(?:$|\?))[^/?]+$/);
  const chatUrl = page.url();
  await expect(replies).toHaveCount(1);
  await expect(stop).toBeHidden();
  await send('hold');
  await expect(stop).toBeVisible();

  await restart(chatUrl);
  const closed = transcript.getByText(
    'Interborough closed while Codex Chat Proof was working. What it finished is kept.',
    { exact: true },
  );
  await expect(closed).toBeVisible();
  await expect(replies).toHaveCount(1);
  await expect(composer).toBeVisible();
  const chatRow = page
    .getByRole('list', { name: 'Chats' })
    .getByRole('listitem')
    .filter({ hasText: first });
  await expect(chatRow.getByText('Stopped', { exact: true })).toBeVisible();
  await captureForDesignReview(page, {
    route: '/chats/:chat',
    state: 'direct Codex chat reopened after host stop',
    source: SOURCE,
  });
  await transcript.getByRole('button', { name: 'Continue', exact: true }).click();
  await expect(page).toHaveURL(chatUrl);
  await expect(replies).toHaveCount(2);
  await expect(stop).toBeHidden();
  await expect(closed).toHaveCount(0);

  await restart(chatUrl);
  await expect(replies).toHaveCount(2);
  await expect(closed).toHaveCount(0);
  await expect(composer).toHaveAttribute('aria-placeholder', 'Message Codex Chat Proof…');
});
