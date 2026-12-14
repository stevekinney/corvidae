/**
 * The owner's approval at every width (COR-2438): Smoke tester asks to run `bureau__discover-agents`,
 * a read-only tool set to Always, with no arguments (`fixtures/chat-states.ts`, `discover-agents`).
 * At 1280, 768 and 375 pixels, in both themes, the card keeps the messages' measure, the tool-call
 * row and the card share one leading edge, Waiting on you is a warning Badge right after the tool's
 * name, there is no Input and no middle dot, the question is never the policy's reason, an Always
 * tool offers no grant for the rest of the chat, and the raw identifier is not shown. Pressing
 * Approve when nothing waits on the approval says so in one sentence, takes Approve and Deny away
 * and moves nothing on the page. The chat list is flush to the rail and the top bar.
 */
import type { Page } from '@playwright/test';

import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import {
  DISCOVER_AGENTS_ASK,
  DISCOVER_AGENTS_REASON,
  DISCOVER_AGENTS_THREAD,
} from '~/fixtures/chat-states.ts';
import { designReviewColorScheme } from '~/scripts/environment-configuration.ts';
import { CHAT_COPY } from '~/src/application/copy/chat.ts';
import { openStatesChat } from './chat-states-support.ts';
import { captureForDesignReview, ownsCapturePass } from './design-review-capture.ts';
import { expandToolCalls } from './expand-tool-calls.ts';
import { expect, test } from './fixtures.ts';
import { trailingEdgesShared } from './list-edges.ts';
import { readBoxes } from './read-boxes.ts';

const SOURCE = 'tests/e2e/chat-approval-wide.spec.ts';

/** The measure of a message in the transcript: Chat's `--cinder-chat-message-max-width`, 48rem. */
const MESSAGE_MEASURE = 768;

const MIDDLE_DOT = String.fromCodePoint(0xb7);

const card = (page: Page) => page.locator('.cinder-approval-card[data-chat-approval-open]');
const toolRow = (page: Page) =>
  page.locator('.chat-tool-call-row').filter({ hasText: /Discover agents/i });

/**
 * 10: the step of an approval a stopped run left unanswered says so once, as its badge: "No longer
 * waiting" (not "Expired", which is for a deadline that lapsed), and no Waiting word.
 */
async function expectNoLongerWaiting(page: Page): Promise<void> {
  const row = toolRow(page);
  await expect(row.locator('.chat-tool-call-status')).toHaveText(CHAT_COPY.tools.noLongerWaiting);
  await expect(row).not.toContainText('Waiting');
}

async function openAt(
  page: Page,
  request: Parameters<typeof openStatesChat>[1],
  width: number,
  theme: 'light' | 'dark',
): Promise<void> {
  await page.addInitScript((selected) => {
    localStorage.setItem('weft-ui-theme', selected);
  }, theme);
  await openStatesChat(page, request, 'discover-agents');
  await resizeAndSettle(page, { width, height: 900 });
  expect(page.viewportSize()).toEqual({ width, height: 900 });
  await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
  await expect(card(page)).toBeVisible();
  // The card's group of steps is closed while the approval waits; a person opens it to read its step.
  await expandToolCalls(page);
}

test.describe('the approval on a chat (/chats/:chat)', () => {
  for (const theme of ['light', 'dark'] as const) {
    for (const width of [1280, 768, 375]) {
      test(`draws the Always approval with no arguments as agreed, at ${width} pixels (${theme})`, async ({
        page,
        request,
      }) => {
        await openAt(page, request, width, theme);
        const approval = card(page);
        const row = toolRow(page);
        await expect(row).toBeVisible();

        const label = row.locator('.chat-tool-call-label');
        const badge = row.locator('.chat-tool-call-status');
        await expect(badge).toHaveText('Waiting for approval');
        const {
          card: cardBox,
          surface,
          row: rowBox,
          label: labelBox,
          badge: badgeBox,
          marker: markerBox,
          composer: composerBox,
        } = await readBoxes(page, {
          card: approval,
          surface: page.locator('.weft-chat-surface'),
          row,
          label,
          badge,
          marker: row.locator('.chat-tool-call-status-icon').first(),
          composer: page.getByRole('form', { name: 'Chat message composer' }),
        });

        // 1. The card keeps the messages' measure, never the whole pane: no wider than the
        // composer's column, and inside it at both ends (it stood 6px outside at each).
        expect(cardBox.width).toBeLessThanOrEqual(MESSAGE_MEASURE + 0.5);
        expect(cardBox.x + cardBox.width).toBeLessThanOrEqual(surface.x + surface.width + 0.5);
        expect(cardBox.x).toBeGreaterThanOrEqual(composerBox.x - 0.5);
        expect(cardBox.x + cardBox.width).toBeLessThanOrEqual(
          composerBox.x + composerBox.width + 0.5,
        );

        // 2. The step lines up with its group header: its marker, where its visible row starts,
        // stands in the header's chevron column on the card's inline edge (owner, 2026-12-12: an
        // indent of its own left the marker and the words between the header's two edges); the
        // row's own box reaches no further out than that.
        expect(Math.abs(markerBox.x - cardBox.x)).toBeLessThanOrEqual(1);
        expect(rowBox.x).toBeLessThanOrEqual(markerBox.x);

        // 3. The step's status badge follows the sentence that names the tool, on the same line.
        expect(badgeBox.x).toBeGreaterThanOrEqual(labelBox.x + labelBox.width - 1);
        expect(
          Math.abs(badgeBox.y + badgeBox.height / 2 - (labelBox.y + labelBox.height / 2)),
        ).toBeLessThanOrEqual(2);

        // 4. No arguments, so no Input.
        await expect(approval.getByRole('group', { name: 'Input' })).toHaveCount(0);
        await expect(approval).not.toContainText('Empty');

        // 5. No middle dot anywhere in the card.
        expect(await approval.textContent()).not.toContain(MIDDLE_DOT);

        // 6. The question, never the policy's reason.
        const question = approval.getByRole('heading', { level: 4 });
        await expect(question).not.toContainText('requires approval');
        await expect(question).toHaveText(/^Run .*Discover agents\?$/i);
        await expect(approval).not.toContainText(DISCOVER_AGENTS_REASON);

        // 7. An Always tool offers no grant for the rest of the chat.
        await expect(approval.getByRole('checkbox')).toHaveCount(0);

        // 8. The display name only, never the raw identifier.
        await expect(approval).not.toContainText('bureau__discover-agents');
        await expect(approval.locator('code')).toHaveCount(0);

        // 9. Beside the list, narrow as it is at 768, the day heading's label and the row times
        // end on one edge (COR-2725).
        if (width >= 768) await expect.poll(() => trailingEdgesShared(page)).toBe('shared');
        if (ownsCapturePass(theme)) {
          await captureForDesignReview(page, {
            route: '/chats/:chat',
            state: 'Always approval with no arguments',
            source: SOURCE,
          });
        }
      });
    }
  }

  test('a decision on an approval nothing waits on says so once, ends the pending card and moves nothing', async ({
    page,
    request,
  }) => {
    await openAt(page, request, 1280, designReviewColorScheme() ?? 'dark');
    const lastMessage = page.locator('[data-message-role="user"]').last();
    const composer = page.locator('.chat-input-area').first();
    const header = page.getByTestId('chat-header');
    const status = header.locator('.cinder-page-header__status .cinder-badge');
    await expect(lastMessage).toContainText(DISCOVER_AGENTS_ASK);
    await expect(status).toBeHidden();
    await page.evaluate(async () => {
      await document.fonts.ready;
    });
    const approve = card(page).getByRole('button', { name: 'Approve' });
    // Read the baseline after the click's actionability checks have brought Approve into view.
    await approve.click({ trial: true });
    const before = await readBoxes(page, { message: lastMessage, composer, header });

    // The run that asked is gone (the thread has nothing to attach to), so nothing waits on it.
    await approve.click();

    // 11. One error that says one thing, not "The agent did not answer" over the refusal.
    const alerts = page.getByTestId('chat-alerts');
    await expect(alerts).toContainText(CHAT_COPY.approval.notWaiting);
    await expect(alerts).not.toContainText(CHAT_COPY.failureTitle);
    await expect(alerts).not.toContainText('No approval is waiting for this tool call.');
    await expect(alerts.locator('.cinder-alert')).toHaveCount(1);

    // 10. The card leaves the pending state and says what happened; the row's badge goes with it.
    await expect(card(page)).toContainText(CHAT_COPY.approval.lapsed);
    await expect(card(page).getByRole('button', { name: 'Approve' })).toHaveCount(0);
    await expect(card(page).getByRole('button', { name: 'Deny' })).toHaveCount(0);
    await expectNoLongerWaiting(page);

    // 14. The list's row (which the segment counts read) and the header say what the card says.
    await expect(status).toBeVisible();
    await expect(status).toHaveText(CHAT_COPY.status.done);
    const listed = page.locator('[data-chat]').filter({ hasText: DISCOVER_AGENTS_ASK });
    await expect(listed).toHaveCount(1);
    await expect(listed).not.toContainText(CHAT_COPY.status.waiting);
    await expect(listed).toContainText(CHAT_COPY.status.done);

    // 12. The error moved nothing: the last message and the composer are where they were.
    const after = await readBoxes(page, {
      message: lastMessage,
      composer,
      header,
      notice: alerts.getByRole('alert'),
      date: page.locator('.chat-date-separator-text').first(),
    });
    for (const key of ['message', 'composer', 'header'] as const) {
      expect(Math.abs(after[key].x - before[key].x), key).toBeLessThanOrEqual(0.5);
      expect(
        Math.abs(after[key].y - before[key].y),
        `${key} top before ${before[key].y}, after ${after[key].y}`,
      ).toBeLessThanOrEqual(0.5);
      expect(Math.abs(after[key].height - before[key].height), key).toBeLessThanOrEqual(0.5);
    }
    expect(after.notice.x + after.notice.width).toBeLessThanOrEqual(after.date.x);
    await captureForDesignReview(page, {
      route: '/chats/:chat',
      state: 'a decision on an approval no longer waiting',
      source: SOURCE,
    });
  });
});

test('a page that loads the chat after its approval stopped waiting never shows it pending', async ({
  page,
  request,
}) => {
  // The Bureau no longer says the chat waits on its person, and its thread has no run to attach to.
  await openStatesChat(page, request, 'discover-agents', undefined, { activity: 'idle' });
  await expect(page).toHaveURL(new RegExp(DISCOVER_AGENTS_THREAD));
  await expect(card(page)).toContainText(CHAT_COPY.approval.lapsed);
  await expect(card(page).getByRole('button', { name: 'Approve' })).toHaveCount(0);
  await expect(card(page).getByRole('button', { name: 'Deny' })).toHaveCount(0);
  await expectNoLongerWaiting(page);
});

// 13. The chat list is flush to the navigation rail and the top bar, with no frame of its own.
for (const width of [1280, 1440, 1920]) {
  test(`puts the chat list flush to the rail and the top bar, at ${width} pixels`, async ({
    page,
    request,
  }) => {
    await openAt(page, request, width, 'dark');
    const edges = await page.evaluate(() => {
      const box = (selector: string) => document.querySelector(selector)?.getBoundingClientRect();
      const list = document.querySelector<HTMLElement>('.cinder-list-detail__list');
      const style = list === null ? undefined : getComputedStyle(list);
      const root = document.querySelector<HTMLElement>('.cinder-list-detail');
      const rootStyle = root === null ? undefined : getComputedStyle(root);
      return {
        list: box('.cinder-list-detail__list'),
        main: box('.weft-shell-main'),
        topbar: box('header.weft-shell-topbar'),
        borderStart: style?.borderInlineStartWidth,
        borderTop: style?.borderTopWidth,
        radius: style?.borderTopLeftRadius,
        rootBorder: rootStyle?.borderTopWidth,
        rootRadius: rootStyle?.borderTopLeftRadius,
      };
    });
    expect(edges.list).toBeDefined();
    expect(Math.abs(edges.list!.left - edges.main!.left)).toBeLessThanOrEqual(0.5);
    expect(Math.abs(edges.list!.top - edges.topbar!.bottom)).toBeLessThanOrEqual(0.5);
    expect(edges.borderStart).toBe('0px');
    expect(edges.borderTop).toBe('0px');
    expect(edges.radius).toBe('0px');
    expect(edges.rootBorder).toBe('0px');
    expect(edges.rootRadius).toBe('0px');
  });
}
