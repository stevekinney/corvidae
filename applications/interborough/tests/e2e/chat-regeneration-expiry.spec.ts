/** Real-host proofs for Chat's ended-answer regeneration and expired approval retry. */
import type { Locator, Page, Route } from '@playwright/test';

import { newThreadId, runToEnd } from './chat-support.ts';
import { captureForDesignReview } from './design-review-capture.ts';
import { E2E_BARRIER_URL, E2E_BASE_URL } from './e2e-constants.ts';
import { expandToolCalls } from './expand-tool-calls.ts';
import { expect, loggedFailedResponse, test } from './fixtures.ts';
import {
  EXPIRING_APPROVAL_AGENT,
  EXPIRING_APPROVAL_TOOL,
  REGENERATION_PROOF_AGENT,
  REGENERATION_PROOF_TOOL,
} from './regeneration-proof-agent.ts';
import { bureauCall, threadMessages } from './task-support.ts';

const VIEWPORTS = [
  { width: 1280, height: 900, label: 'desktop' },
  { width: 390, height: 820, label: 'coarse phone' },
] as const;

function recordRequests(page: Page) {
  const regeneration: Array<Record<string, unknown>> = [];
  const starts: Array<Record<string, unknown>> = [];
  page.on('request', (request) => {
    if (request.method() !== 'POST') return;
    if (request.url().endsWith('/jsonrpc')) {
      const body = request.postDataJSON() as { method?: string; params?: Record<string, unknown> };
      if (body.method === 'bureau.contexts.regenerate') regeneration.push(body.params ?? {});
    }
    if (request.url().includes('/bureau/ag-ui/agents/')) starts.push(request.postDataJSON());
  });
  return { regeneration, starts };
}

/**
 * How far the button of `alert` is from the alert's own corner, at each width the alert is asked to
 * hold (COR-3742). It is on a line of its own, under the words.
 */
async function placeUnderWords(
  page: Page,
  alert: Locator,
  viewport: { readonly width: number; readonly height: number },
) {
  const widths = viewport.width < 500 ? [viewport.width] : [768, 1280, 1920];
  const places: Array<Record<string, number>> = [];
  for (const width of widths) {
    await page.setViewportSize({ width, height: viewport.height });
    const place = await alert.evaluate((element) => {
      const box = element.getBoundingClientRect();
      const button = element.querySelector('button')!.getBoundingClientRect();
      const words = element.querySelector('p')!.getBoundingClientRect();
      return {
        fromStart: Math.round(button.left - box.left),
        underWords: Math.round(button.top - words.bottom),
      };
    });
    expect(place.underWords, `the button's line at ${width}`).toBeGreaterThan(0);
    places.push({ width, ...place });
  }
  await page.setViewportSize({ width: viewport.width, height: viewport.height });
  return places;
}

function approvalCard(page: Page, rawCallId: string) {
  return page.locator(`.cinder-approval-card[data-cinder-tool-approval-call-id$="${rawCallId}"]`);
}

/** The step of a call on Chat's timeline, by the id of the call it is for. */
function toolRow(page: Page, rawCallId: string) {
  return page.locator(
    `.chat-tool-call-item[data-cinder-tool-call-id$="${rawCallId}"] .chat-tool-call-row`,
  );
}

function completedToolRow(page: Page, callId: string) {
  return toolRow(page, callId);
}

async function assertCanonicalCallPair(page: Page, rawCallId: string, reviewId: string) {
  const card = approvalCard(page, rawCallId);
  try {
    await expect(card).toHaveCount(1);
  } catch (error) {
    const cardCount = await card.count();
    const renderedCards = await page.locator('.cinder-approval-card').evaluateAll((cards) =>
      cards.map((candidate) => ({
        approvalCallId: candidate.getAttribute('data-cinder-tool-approval-call-id'),
        state: candidate.getAttribute('data-cinder-state'),
        text: candidate.textContent?.replace(/\s+/g, ' ').trim(),
      })),
    );
    throw new Error(
      `expected one canonical approval card for raw call ${rawCallId}, found ${cardCount}; ` +
        `rendered approval identities: ${JSON.stringify(renderedCards)}`,
      { cause: error },
    );
  }
  const callId = await card.getAttribute('data-cinder-tool-approval-call-id');
  if (callId === null) throw new Error(`approval card omitted canonical call ID for ${rawCallId}`);
  await expandToolCalls(page);
  const row = toolRow(page, rawCallId);
  try {
    await expect(row).toHaveCount(1);
  } catch (error) {
    const rowCount = await row.count();
    const renderedRows = await page.locator('.chat-tool-call-item').evaluateAll((rows) =>
      rows.map((candidate) => ({
        rowId: candidate.getAttribute('data-cinder-tool-call-id'),
        status: candidate.getAttribute('data-cinder-tool-call-status'),
        text: candidate.textContent?.replace(/\s+/g, ' ').trim(),
      })),
    );
    throw new Error(
      `expected one canonical tool row for review ${reviewId}, found ${rowCount}; ` +
        `rendered timeline identities: ${JSON.stringify(renderedRows)}`,
      { cause: error },
    );
  }
  // The step's identity is the call's: one step per call, the same one across a reload.
  const railKey = await row
    .locator('xpath=ancestor::li[1]')
    .getAttribute('data-cinder-tool-call-id');
  if (railKey === null) throw new Error(`the timeline omitted the call of review ${reviewId}`);
  expect(railKey).toContain(rawCallId);
  return { card, callId, railKey, row };
}

/**
 * Waits for a page that opens on a waiting approval to finish bringing the person to it: the card
 * waits, and the transcript says its arrival placement has settled (`data-chat-arrival`). From then
 * on a scroll the placement did not make (Playwright's scroll into view before a click) takes the
 * transcript, and no placement carries it back. Before COR-3110 the page placed the expired card
 * above while Chat placed the waiting one, so the closed group header above them never stood still
 * and an approval row took the tap (the coarse-phone runs 48048880804 and 48112764546).
 */
async function waitForApprovalArrival(page: Page, rawCallId: string): Promise<void> {
  const card = approvalCard(page, rawCallId);
  await expect(card).toHaveAttribute('data-cinder-state', 'pending');
  await expect(page.locator('.chat-timeline', { has: card })).toHaveAttribute(
    'data-chat-arrival',
    'settled',
  );
}

/** Traverses the live approval card with real Tab events until a decision control is focused. */
async function reachApprovalDecision(page: Page, card: Locator): Promise<void> {
  const focusableSelector =
    'button, input, textarea, select, summary, a[href], [tabindex]:not([tabindex="-1"])';
  const focusableCount = await card.locator(focusableSelector).count();
  if (focusableCount === 0) throw new Error('approval card has no keyboard-focusable controls');
  const seenFocusIndexes = new Set<number>();
  let reachedDecision = false;
  for (let tab = 0; tab < focusableCount + 1; tab += 1) {
    await page.keyboard.press('Tab');
    const focused = await card.evaluate((cardElement, selector) => {
      const focusables = Array.from(cardElement.querySelectorAll<HTMLElement>(selector));
      const active = cardElement.ownerDocument.activeElement;
      const index = active === null ? -1 : focusables.indexOf(active as HTMLElement);
      return {
        index,
        inside: active !== null && cardElement.contains(active),
        approve: active?.tagName === 'BUTTON' && active.textContent?.trim() === 'Approve',
      };
    }, focusableSelector);
    expect(focused.inside).toBe(true);
    if (focused.index < 0) throw new Error('keyboard focus escaped the approval card');
    if (seenFocusIndexes.has(focused.index)) {
      throw new Error(`keyboard focus cycled before reaching a decision at index ${focused.index}`);
    }
    seenFocusIndexes.add(focused.index);
    if (focused.approve) {
      reachedDecision = true;
      break;
    }
  }
  expect(reachedDecision).toBe(true);
}

/** Re-establishes the real Review-to-decision path after a capture helper viewport change. */
async function prepareApprovalCapture(page: Page, card: Locator): Promise<void> {
  const reviewApproval = page.getByRole('button', { name: 'Review approval', exact: true }).last();
  if ((await reviewApproval.count()) > 0 && (await reviewApproval.isVisible())) {
    await reviewApproval.click();
    await expect(card).toBeFocused();
    await expect(card).toBeVisible();
    await expect(card).toBeInViewport();
    await reachApprovalDecision(page, card);
  } else {
    await expect(card).toBeVisible();
    await expect(card).toBeInViewport();
  }
  const approve = card.getByRole('button', { name: 'Approve', exact: true });
  await expect(approve).toBeInViewport({
    ratio: 1,
  });
}

async function assertNoOverflow(page: Page): Promise<void> {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
}

async function reviewsNavigationCount(page: Page): Promise<number> {
  const link = page
    .getByRole('navigation', { name: 'Views' })
    .getByRole('link', { name: /^Reviews(?:, \d+ need you)?$/ });
  await expect(link).toHaveCount(1);
  const label = (await link.getAttribute('aria-label')) ?? (await link.innerText());
  const count = label.match(/^Reviews, (\d+) need you$/)?.[1];
  return count === undefined ? 0 : Number(count);
}

async function chatListWaitingCount(page: Page): Promise<number> {
  const segment = page
    .getByRole('radiogroup', { name: 'Status' })
    .getByRole('radio', { name: /Waiting on you/ });
  await expect(segment).toHaveCount(1);
  const segmentText = await segment.innerText();
  const count = segmentText.match(/Waiting on you\s*,?\s*(\d+)/)?.[1];
  if (count === undefined) throw new Error('Chats list omitted the Waiting on you count');
  return Number(count);
}

async function assertChatListStatus(
  page: Page,
  threadId: string,
  waiting: boolean,
  title: string,
): Promise<number | undefined> {
  await page.goto('/chats');
  if (viewportIsDesktop(page))
    await page.getByRole('searchbox', { name: 'Search chats' }).fill(title);
  const row = page.locator(`[data-chat="${threadId}"]`);
  await expect(row).toHaveCount(1);
  if (waiting) await expect(row).toContainText('Waiting on you');
  else await expect(row).not.toContainText('Waiting on you');
  if (viewportIsDesktop(page))
    await expect.poll(() => chatListWaitingCount(page)).toBe(waiting ? 1 : 0);
  const count = viewportIsDesktop(page) ? await chatListWaitingCount(page) : undefined;
  await page.goto(`/chats/${threadId}`);
  return count;
}

function viewportIsDesktop(page: Page): boolean {
  return page.viewportSize()?.width !== undefined && (page.viewportSize()?.width ?? 0) >= 500;
}

/**
 * The element that wins a tap at points across every line of `target`'s text, when it is not the
 * text's own element: what a hit region laid over the words would be. Empty when the words answer
 * their own taps.
 */
/**
 * The message text, across every message of the conversation, that a message line's action takes
 * a tap over: the answer above a line and the next message's first line below it. Empty when no
 * action's region reaches any word (owner decision of 2026-11-15 on COR-2406).
 */
async function textUnderLineActions(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const covered = new Set<string>();
    for (const body of document.querySelectorAll('.chat-message')) {
      const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
        if ((node.textContent ?? '').trim() === '') continue;
        const range = document.createRange();
        range.selectNodeContents(node);
        for (const line of range.getClientRects()) {
          for (let y = line.top + 0.5; y < line.bottom; y += 2) {
            for (let x = line.left + 1; x < line.right; x += 6) {
              const hit = document.elementFromPoint(x, y)?.closest('.chat-message-action-button');
              if (hit)
                covered.add(
                  `${(node.textContent ?? '').trim().slice(0, 30)} at y=${Math.round(y)}`,
                );
            }
          }
        }
      }
    }
    return [...covered];
  });
}

async function textCoveredByAnotherElement(target: Locator): Promise<string[]> {
  return target.evaluate((holder) => {
    const range = document.createRange();
    range.selectNodeContents(holder);
    const covered = new Set<string>();
    for (const line of range.getClientRects()) {
      for (let y = line.top + 1; y < line.bottom; y += 2) {
        for (let x = line.left + 2; x < line.right; x += 8) {
          const hit = document.elementFromPoint(x, y);
          if (hit !== null && !holder.contains(hit)) {
            covered.add(`${hit.tagName.toLowerCase()}.${hit.className} at y=${Math.round(y)}`);
          }
        }
      }
    }
    return [...covered];
  });
}

async function assertInteractionProfile(page: Page, isCoarsePhone: boolean): Promise<void> {
  const profile = await page.evaluate(() => ({
    coarsePointer: matchMedia('(pointer: coarse)').matches,
    touchPoints: navigator.maxTouchPoints,
  }));
  expect(profile.coarsePointer).toBe(isCoarsePhone);
  expect(profile.touchPoints > 0).toBe(isCoarsePhone);
}

test('a failed regeneration keeps the answer, says so on its row, and Regenerate retries the same command (COR-2281 M5)', async ({
  page,
  request,
  checkA11y,
}) => {
  const original = 'The verified answer is retained after the real tool step.';
  const regenerated = 'The regenerated answer is distinct after the real tool step.';
  const threadId = newThreadId('regeneration-retry');
  await runToEnd(request, REGENERATION_PROOF_AGENT, threadId, 'Verify the proof record');
  const attempts: Array<Record<string, unknown>> = [];
  await page.route('**/jsonrpc', async (route) => {
    const body = route.request().postDataJSON() as {
      method?: string;
      params?: Record<string, unknown>;
    };
    if (body.method !== 'bureau.contexts.regenerate') return route.continue();
    attempts.push(body.params ?? {});
    if (attempts.length > 1) return route.continue();
    // The first attempt is refused before it reaches the Bureau, as an unavailable service is. The
    // fault travels in the JSON-RPC envelope, so the browser logs no failed response.
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: body.method,
        error: {
          code: -32000,
          message: 'Unavailable.',
          data: { weftCode: 'Unavailable', httpStatus: 503 },
        },
      }),
    });
  });

  await page.goto(`/chats/${threadId}`);
  const conversationRegion = page.getByRole('region', { name: 'Chat conversation', exact: true });
  const answer = conversationRegion.getByText(original, { exact: true });
  await expect(answer).toBeVisible();
  await answer.hover();
  await page.getByRole('button', { name: 'Regenerate', exact: true }).click();

  const failure = page.getByRole('alert').filter({ hasText: 'Regeneration failed. Try again.' });
  await expect(failure).toBeVisible();
  await expect(answer).toBeVisible();
  await checkA11y('a failed regeneration on its answer');

  await failure.getByRole('button', { name: 'Regenerate', exact: true }).click();
  await expect(conversationRegion).toContainText(regenerated);
  await expect(failure).toHaveCount(0);
  await expect(conversationRegion.getByText(original, { exact: true })).toHaveCount(0);
  expect(attempts).toHaveLength(2);
  // The retry is the same command, so a first attempt that did land is not applied twice.
  expect(attempts[1]).toEqual(attempts[0]);
  expect(attempts[0]).toMatchObject({ contextId: threadId, commandId: expect.any(String) });
});

for (const viewport of VIEWPORTS) {
  test.describe(`real ${viewport.label} interaction profile`, () => {
    test.use({
      hasTouch: viewport.width < 500,
      isMobile: viewport.width < 500,
      viewport: { width: viewport.width, height: viewport.height },
    });

    test(`no line action takes a tap over the words above or below it at ${viewport.label}`, async ({
      page,
      request,
    }) => {
      const threadId = newThreadId('line-action-region');
      await runToEnd(request, REGENERATION_PROOF_AGENT, threadId, 'Verify the proof record');
      await runToEnd(request, REGENERATION_PROOF_AGENT, threadId, 'Verify it once more');
      await page.goto(`/chats/${threadId}`);
      const conversationRegion = page.getByRole('region', {
        name: 'Chat conversation',
        exact: true,
      });
      await expect(conversationRegion).toContainText(
        'The verified answer is retained after the real tool step.',
      );
      await expect(conversationRegion.locator('.chat-message-line').nth(3)).toBeVisible();
      expect(await textUnderLineActions(page)).toEqual([]);
    });

    test(`a new answer the page cannot read is said to be saved, and is loaded with no second request at ${viewport.label}`, async ({
      page,
      request,
      checkA11y,
      pageErrors,
    }) => {
      const original = 'The verified answer is retained after the real tool step.';
      const regenerated = 'The regenerated answer is distinct after the real tool step.';
      const threadId = newThreadId('regeneration-unread');
      await runToEnd(request, REGENERATION_PROOF_AGENT, threadId, 'Verify the proof record');
      await page.goto(`/chats/${threadId}`);
      const conversationRegion = page.getByRole('region', {
        name: 'Chat conversation',
        exact: true,
      });
      const answer = conversationRegion.getByText(original, { exact: true });
      await expect(answer).toBeVisible();
      const requests = recordRequests(page);
      // The Bureau writes the answer, and the page's first read of it is never answered. The second
      // fails, and later ones wait for the press: the page also reads when it gets the focus back.
      let reads = 0;
      const pressed = Promise.withResolvers<void>();
      await page.route('**/ag-ui/threads/*/messages', async (route) => {
        reads += 1;
        if (reads === 1) return;
        if (reads === 2) return route.fulfill({ status: 500, body: '' });
        await pressed.promise;
        return route.fallback();
      });
      pageErrors.expect({
        pattern: loggedFailedResponse(500, /\/messages/),
        reason: 'the test fails the second read of the thread',
      });
      await answer.hover();
      const regenerate = page.getByRole('button', { name: 'Regenerate', exact: true });
      await regenerate.click();
      // Said once the read is slow; until then the line stays as it was.
      await expect(conversationRegion).toContainText('Regenerating…');
      const slow = page.getByRole('alert').filter({ hasText: 'Loading the new answer…' });
      await expect(slow).toBeVisible();
      await expect(conversationRegion).not.toContainText('Regenerating…');
      await expect(answer).toBeVisible();
      const places = [await placeUnderWords(page, slow, viewport)];
      await captureForDesignReview(page, {
        route: '/chats/:chat',
        state: `a regenerated answer being read at ${viewport.label}`,
        source: 'chat-regeneration-expiry.spec.ts',
      });

      // The sentence offers to read it again, and that read fails.
      await conversationRegion.getByRole('button', { name: 'Load it again', exact: true }).click();
      const unread = page
        .getByRole('alert')
        .filter({ hasText: 'The new answer is saved, but it couldn’t be loaded.' });
      await expect(unread).toBeVisible();
      await expect(answer).toBeVisible();
      // `Load it again` is where it was, whatever the sentence says and however wide the page is.
      places.push(await placeUnderWords(page, unread, viewport));
      expect(places[1]).toEqual(places[0]);
      await checkA11y(`a regenerated answer not read at ${viewport.label}`);
      await assertNoOverflow(page);
      await captureForDesignReview(page, {
        route: '/chats/:chat',
        state: `a regenerated answer not read at ${viewport.label}`,
        source: 'chat-regeneration-expiry.spec.ts',
      });

      await unread.getByRole('button', { name: 'Load it again', exact: true }).click();
      pressed.resolve();
      await expect(conversationRegion).toContainText(regenerated);
      await expect(unread).toHaveCount(0);
      await expect(answer).toHaveCount(0);
      await expect(regenerate).toBeFocused();
      expect(requests.regeneration).toHaveLength(1);
    });

    test(`regenerates the latest ended answer through the real Bureau RPC at ${viewport.label}`, async ({
      page,
      request,
      checkA11y,
    }) => {
      await assertInteractionProfile(page, viewport.width < 500);
      const threadId = newThreadId('regeneration-proof');
      await runToEnd(request, REGENERATION_PROOF_AGENT, threadId, 'Verify the proof record');
      const before = await threadMessages(request, threadId);
      expect(JSON.stringify(before)).toContain(REGENERATION_PROOF_TOOL);
      expect(JSON.stringify(before)).toContain('real-host-tool-step');
      const beforeNonTargetMessages = before.filter(
        (message) =>
          !JSON.stringify(message).includes(
            'The verified answer is retained after the real tool step.',
          ),
      );

      await page.goto(`/chats/${threadId}`);
      const conversationRegion = page.getByRole('region', {
        name: 'Chat conversation',
        exact: true,
      });
      await expect(conversationRegion).toContainText(
        'The verified answer is retained after the real tool step.',
      );
      const requests = recordRequests(page);
      const answer = conversationRegion.getByText(
        'The verified answer is retained after the real tool step.',
        { exact: true },
      );
      // A message action's 44px hit region never covers the answer's own text, whether the answer
      // fits on one line (Linux fonts) or wraps to two (macOS): a tap on the words is a tap on the
      // words (COR-2406).
      expect(await textCoveredByAnotherElement(answer)).toEqual([]);
      await answer.hover();
      let recordRegenerationResponse: (witness: {
        readonly request: {
          readonly id?: unknown;
          readonly jsonrpc?: unknown;
          readonly method?: unknown;
        };
        readonly body: string;
        readonly ok: boolean;
        readonly status: number;
      }) => void;
      const regenerationResponsePromise = new Promise<{
        readonly request: {
          readonly id?: unknown;
          readonly jsonrpc?: unknown;
          readonly method?: unknown;
        };
        readonly body: string;
        readonly ok: boolean;
        readonly status: number;
      }>((resolve) => {
        recordRegenerationResponse = resolve;
      });
      const forwardRegenerationResponse = async (route: Route) => {
        const request = route.request();
        const envelope = request.postDataJSON() as {
          id?: unknown;
          jsonrpc?: unknown;
          method?: unknown;
        };
        if (request.method() !== 'POST' || envelope.method !== 'bureau.contexts.regenerate') {
          await route.fallback();
          return;
        }
        const response = await route.fetch();
        const body = await response.text();
        await route.fulfill({ response, body });
        recordRegenerationResponse({
          request: envelope,
          body,
          ok: response.ok(),
          status: response.status(),
        });
      };
      await page.route('**/jsonrpc', forwardRegenerationResponse);
      await page.getByRole('button', { name: 'Regenerate', exact: true }).click();
      const regenerationResponse = await regenerationResponsePromise;
      await page.unroute('**/jsonrpc', forwardRegenerationResponse);
      expect(regenerationResponse.ok).toBe(true);
      expect(regenerationResponse.status).toBeGreaterThanOrEqual(200);
      expect(regenerationResponse.status).toBeLessThan(300);
      expect(regenerationResponse.request).toMatchObject({
        id: expect.anything(),
        jsonrpc: '2.0',
        method: 'bureau.contexts.regenerate',
      });
      const regenerationBody = JSON.parse(regenerationResponse.body) as {
        result?: unknown;
        error?: unknown;
      };
      expect(regenerationBody.error).toBeUndefined();
      expect(regenerationBody.result).toEqual(expect.anything());

      await expect(conversationRegion).toContainText(
        'The regenerated answer is distinct after the real tool step.',
      );
      await expect.poll(() => requests.regeneration.length).toBe(1);
      expect(requests.regeneration[0]).toMatchObject({
        contextId: threadId,
        commandId: expect.any(String),
        messageId: expect.any(String),
      });
      expect(requests.starts).toHaveLength(0);
      await expect(conversationRegion.locator('.chat-tool-call-row')).toHaveCount(1);
      await expect(page.locator('.cinder-approval-card')).toHaveCount(0);
      await page.reload();
      await expect(conversationRegion).toContainText(
        'The regenerated answer is distinct after the real tool step.',
      );
      const after = await threadMessages(request, threadId);
      const serializedAfter = JSON.stringify(after);
      expect(serializedAfter).toContain(REGENERATION_PROOF_TOOL);
      expect(serializedAfter).toContain('real-host-tool-step');
      expect(serializedAfter).toContain(
        'The regenerated answer is distinct after the real tool step.',
      );
      expect(serializedAfter).not.toContain(
        'The verified answer is retained after the real tool step.',
      );
      expect(
        after.filter((message) => !JSON.stringify(message).includes('regenerated answer')),
      ).toEqual(beforeNonTargetMessages);
      await checkA11y(`regenerated ended answer at ${viewport.label}`);
      await assertNoOverflow(page);
      await captureForDesignReview(page, {
        route: '/chats/:chat',
        state: `real Bureau regeneration at ${viewport.label}`,
        source: 'chat-regeneration-expiry.spec.ts',
      });
    });
  });
}

for (const viewport of VIEWPORTS) {
  test.describe(`expired approval ${viewport.label} interaction profile`, () => {
    test.use({
      hasTouch: viewport.width < 500,
      isMobile: viewport.width < 500,
      viewport: { width: viewport.width, height: viewport.height },
    });

    test(`shows durable expired approval history and retries through a fresh real turn at ${viewport.label}`, async ({
      page,
      request,
      checkA11y,
    }) => {
      await assertInteractionProfile(page, viewport.width < 500);
      await page.goto(`/chats/new?agent=${EXPIRING_APPROVAL_AGENT}`);
      await expect(page.getByRole('textbox')).toBeVisible();
      await page.getByRole('textbox').fill('Approve the proof mutation');
      await page.getByRole('textbox').press('Enter');
      await expect(page).toHaveURL(/\/chats\/(?!new(?:$|\?))/);
      const threadId = decodeURIComponent(new URL(page.url()).pathname.split('/').at(-1) ?? '');
      let review:
        { id?: string; status?: string; requestedAt?: number; sessionId?: string } | undefined;
      let pendingReviewCount: number | undefined;
      await expect
        .poll(async () => {
          const response = await request.post(`${E2E_BASE_URL}/bureau/jsonrpc`, {
            data: {
              jsonrpc: '2.0',
              id: 'expiry-review-before',
              method: 'bureau.reviews.list',
              params: { status: 'pending' },
            },
          });
          const body = (await response.json()) as {
            result?: {
              total?: number;
              reviews?: Array<{
                id?: string;
                status?: string;
                requestedAt?: number;
                sessionId?: string;
              }>;
            };
          };
          pendingReviewCount = body.result?.total ?? body.result?.reviews?.length;
          review = body.result?.reviews?.find(
            (candidate) => candidate.status === 'pending' && candidate.sessionId === threadId,
          );
          return review;
        })
        .toMatchObject({ status: 'pending', id: expect.any(String) });
      expect(review?.requestedAt).toEqual(expect.any(Number));
      const reviewId = review?.id;
      if (reviewId === undefined)
        throw new Error('the real pending approval did not name its review');
      const chatTitle = `Expiry ${threadId}`;
      await bureauCall(request, 'bureau.contexts.rename', {
        contextId: threadId,
        title: chatTitle,
      });

      await expect(page.locator('.cinder-approval-card')).toHaveCount(1);
      const initialCall = await assertCanonicalCallPair(page, 'expiring-approval-1', reviewId);
      const approval = initialCall.card;
      await expect(approval).toBeVisible();
      await expect(approval).toHaveAttribute('data-cinder-state', 'pending');
      const initialReviewsCount = viewport.width >= 500 ? pendingReviewCount : undefined;
      // The card can render before the sidebar's pending query has counted the new approval.
      // Use the server list that contained this approval as the baseline, then wait for the badge.
      if (initialReviewsCount !== undefined) {
        expect(initialReviewsCount).toBeGreaterThan(0);
        await expect.poll(() => reviewsNavigationCount(page)).toBe(initialReviewsCount);
      }
      const initialChatWaitingCount =
        viewport.width >= 500
          ? await assertChatListStatus(page, threadId, true, chatTitle)
          : undefined;
      if (initialChatWaitingCount !== undefined) expect(initialChatWaitingCount).toBe(1);
      // Leave the page open through the configured 20-second binding expiry, then reread the durable
      // history. The host sweep, not a mocked response or page route, transitions this receipt.
      await expect
        .poll(async () => {
          const response = await request.post(`${E2E_BASE_URL}/bureau/jsonrpc`, {
            data: {
              jsonrpc: '2.0',
              id: 'expiry-proof',
              method: 'bureau.reviews.list',
              params: {},
            },
          });
          const body = (await response.json()) as {
            result?: { reviews?: Array<{ id?: string; runId?: string; sessionId?: string }> };
          };
          return (
            body.result?.reviews?.filter(
              (candidate) =>
                candidate.sessionId === threadId ||
                candidate.id === reviewId ||
                candidate.runId === threadId,
            ).length ?? 0
          );
        })
        .toBe(0);
      const maintainResponse = await request.post(`${E2E_BARRIER_URL}/maintain`);
      expect(maintainResponse.ok()).toBe(true);
      await expect
        .poll(async () => {
          const response = await request.get(`${E2E_BARRIER_URL}/maintain/status`);
          return (await response.json()) as { done: boolean; error?: string };
        })
        .toMatchObject({ done: true });

      const readReview = async (id: string = reviewId) => {
        const response = await request.post(`${E2E_BASE_URL}/bureau/jsonrpc`, {
          data: {
            jsonrpc: '2.0',
            id: 'expiry-review-after',
            method: 'bureau.reviews.get',
            params: { id },
          },
        });
        return (await response.json()) as {
          result?: { status?: string; resolution?: { decidedAt?: number } };
          error?: { code?: string; message?: string };
        };
      };
      await expect
        .poll(async () => {
          const reviewResponse = await readReview();
          return reviewResponse.result;
        })
        .toMatchObject({ status: 'expired' });
      const afterReviewBody = await readReview();
      expect(afterReviewBody.error).toBeUndefined();
      expect(afterReviewBody.result).toMatchObject({ status: 'expired' });
      expect(afterReviewBody.result?.resolution?.decidedAt).toEqual(expect.any(Number));
      const expiredCall = await assertCanonicalCallPair(page, 'expiring-approval-1', reviewId);
      expect(expiredCall.callId).toBe(initialCall.callId);
      expect(expiredCall.railKey).toBe(initialCall.railKey);
      const expiredApproval = expiredCall.card;
      await expect(expiredApproval).toHaveAttribute('data-cinder-state', 'expired');
      await expect(expiredApproval.locator('.cinder-approval-card__settled-row')).toBeVisible();
      await expect(expiredApproval).toContainText('Expired');
      await expect(expiredApproval).toContainText('Ask again');
      const expiredToolRow = expiredCall.row;
      // Chat's timeline words the step as a sentence; the canonical call identity above proves
      // which call rendered, and the row keeps the tool's identifier beside it.
      await expect(expiredToolRow).toContainText('Expiring approval mutation');
      await expect(expiredToolRow).toContainText('Expired');
      await expect(expiredToolRow).not.toContainText('Waiting on you');
      await expect(expiredToolRow).not.toContainText('Needs you');
      // The expired card and tool row carry the review state. The header has no duplicate status.
      await expect(page.getByTestId('chat-header')).not.toContainText('Waiting on you');
      // The navigation's count follows the review's expiry on its next refresh.
      if (initialReviewsCount !== undefined) {
        await expect.poll(() => reviewsNavigationCount(page)).toBeLessThan(initialReviewsCount);
      }
      const expiredReviewsCount =
        viewport.width >= 500 ? await reviewsNavigationCount(page) : undefined;
      // The step opens its payload in place, and closes back.
      await expiredToolRow.click();
      await expect(expiredToolRow.locator('xpath=..')).toHaveAttribute('open', '');
      await expect(expiredToolRow).toContainText(EXPIRING_APPROVAL_TOOL);
      await expiredToolRow.click();
      await expect(expiredToolRow.locator('xpath=..')).not.toHaveAttribute('open');
      await expect(page.locator('[data-chat-composer-status="waiting"]')).toHaveCount(0);
      const expiredChatWaitingCount = await assertChatListStatus(page, threadId, false, chatTitle);
      if (initialChatWaitingCount !== undefined && expiredChatWaitingCount !== undefined) {
        expect(expiredChatWaitingCount).toBe(0);
        expect(expiredChatWaitingCount).toBeLessThan(initialChatWaitingCount);
      }
      // assertChatListStatus navigates away and back; re-prove the expired card after that remount
      // so the following screenshot cannot capture the pre-hydration empty transcript.
      await expect(page.locator('.cinder-approval-card[data-cinder-state="expired"]')).toHaveCount(
        1,
      );
      await expect(page.locator('.chat-tool-call-row')).toHaveCount(1);
      await captureForDesignReview(page, {
        route: '/chats/:chat',
        state: `durable expired approval before Ask again at ${viewport.label}`,
        source: 'chat-regeneration-expiry.spec.ts',
        ready: async (capturePage) => {
          await expect(
            capturePage.locator('.cinder-approval-card[data-cinder-state="expired"]'),
          ).toHaveCount(1);
          await expect(capturePage.locator('.chat-tool-call-row')).toHaveCount(1);
        },
      });

      const requests = recordRequests(page);
      await expiredApproval.getByRole('button', { name: 'Ask again', exact: true }).click();
      await expect.poll(() => requests.starts.length).toBe(1);
      expect(requests.starts[0]?.['resume']).toBeUndefined();
      expect(requests.starts[0]?.['messages']).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ role: 'user', content: 'Approve the proof mutation' }),
        ]),
      );
      let retryReviewId: string | undefined;
      await expect
        .poll(async () => {
          const response = await request.post(`${E2E_BASE_URL}/bureau/jsonrpc`, {
            data: {
              jsonrpc: '2.0',
              id: 'expiry-review-retry',
              method: 'bureau.reviews.list',
              params: {},
            },
          });
          const body = (await response.json()) as {
            result?: { reviews?: Array<{ id?: string; status?: string; sessionId?: string }> };
          };
          const candidate = body.result?.reviews?.find(
            (entry) =>
              entry.status === 'pending' &&
              entry.sessionId === threadId &&
              entry.id !== undefined &&
              entry.id !== reviewId,
          );
          retryReviewId = candidate?.id;
          return candidate;
        })
        .toMatchObject({ status: 'pending', id: expect.any(String) });
      if (retryReviewId === undefined)
        throw new Error('the retry approval did not name its review');
      expect(retryReviewId).not.toBe(reviewId);

      // The retry is a real server run. Reread its durable transcript so the new approval is pending
      // while the old receipt remains expired history.
      await page.reload();
      await waitForApprovalArrival(page, 'expiring-approval-2');
      const reloadedExpiredCall = await assertCanonicalCallPair(
        page,
        'expiring-approval-1',
        reviewId,
      );
      expect(reloadedExpiredCall.callId).toBe(expiredCall.callId);
      expect(reloadedExpiredCall.railKey).toBe(expiredCall.railKey);
      const reloadedExpiredApproval = reloadedExpiredCall.card;
      await expect(reloadedExpiredApproval).toHaveAttribute('data-cinder-state', 'expired');
      await expect(
        reloadedExpiredApproval.locator('.cinder-approval-card__settled-row'),
      ).toBeVisible();
      const reloadedPendingCall = await assertCanonicalCallPair(
        page,
        'expiring-approval-2',
        retryReviewId,
      );
      expect(reloadedPendingCall.callId).not.toBe(reloadedExpiredCall.callId);
      expect(reloadedPendingCall.railKey).not.toBe(reloadedExpiredCall.railKey);
      const reloadedPendingApproval = reloadedPendingCall.card;
      await expect(reloadedPendingApproval).toHaveAttribute('data-cinder-state', 'pending');
      await expect(reloadedPendingApproval).toContainText('durable-expiry-proof');
      await expect(reloadedPendingApproval).toContainText('Expiring approval mutation');
      await expect(
        reloadedPendingApproval.getByRole('button', { name: 'Approve', exact: true }),
      ).toBeEnabled();
      await expect(page.getByTestId('chat-header')).not.toContainText('Waiting on you');
      if (expiredReviewsCount !== undefined) {
        await expect.poll(() => reviewsNavigationCount(page)).toBe(expiredReviewsCount + 1);
      }
      const freshChatWaitingCount = await assertChatListStatus(page, threadId, true, chatTitle);
      if (expiredChatWaitingCount !== undefined && freshChatWaitingCount !== undefined) {
        expect(freshChatWaitingCount).toBe(1);
        expect(freshChatWaitingCount).toBe(expiredChatWaitingCount + 1);
      }
      const reloadedExpiredToolRow = reloadedExpiredCall.row;
      await expect(reloadedExpiredToolRow).not.toContainText('Waiting on you');
      await expect(reloadedExpiredToolRow).not.toContainText('Needs you');
      const reloadedPendingToolRow = reloadedPendingCall.row;
      await expect(reloadedPendingToolRow).toContainText('Waiting for approval');
      const messages = await threadMessages(request, threadId);
      const serialized = JSON.stringify(messages);
      expect(serialized).toContain(EXPIRING_APPROVAL_TOOL);
      expect(serialized).toContain('expiring-approval-1');
      expect(serialized).toContain('expiring-approval-2');
      await checkA11y('expired approval with fresh Ask again approval');
      await assertNoOverflow(page);
      // The list-status probe above remounts the route; assert the fresh card again immediately
      // before capture, including its identity and pending state.
      await expect(reloadedPendingApproval).toHaveCount(1);
      await expect(reloadedPendingApproval).toHaveAttribute('data-cinder-state', 'pending');
      await expect(reloadedPendingApproval).toContainText('Expiring approval mutation');
      await captureForDesignReview(page, {
        route: '/chats/:chat',
        state: `fresh pending approval after Ask again at ${viewport.label}`,
        source: 'chat-regeneration-expiry.spec.ts',
        ready: async (capturePage) => {
          const captureApproval = approvalCard(capturePage, 'expiring-approval-2');
          await expect(captureApproval).toHaveCount(1);
          await expect(captureApproval).toHaveAttribute('data-cinder-state', 'pending');
          await expect(captureApproval).toContainText('Expiring approval mutation');
          await expect(toolRow(capturePage, 'expiring-approval-2')).toHaveCount(1);
        },
      });

      const approveFreshCall = reloadedPendingApproval.getByRole('button', {
        name: 'Approve',
        exact: true,
      });
      await expect(approveFreshCall).toBeEnabled();
      if (viewport.width < 500) {
        // Use the visible host action, not a test-only scroll or focus operation. The Chat handler
        // must bring the approval card into view and focus the non-answering card; then normal
        // keyboard traversal must reach a real decision control inside it. The reminder that holds
        // Review is drawn only while the decision row is out of view (COR-2327 B1), and the page
        // opens with it in view, so the person first reads back up the transcript.
        await page.locator('.chat-timeline').first().hover();
        await page.mouse.wheel(0, -4000);
        await expect(page.locator('[data-chat-approval-drawer]')).toBeVisible();
        const reviewApproval = page
          .getByRole('button', { name: 'Review approval', exact: true })
          .last();
        await expect(reviewApproval).toBeVisible();
        await reviewApproval.click();
        await expect(reloadedPendingApproval).toBeFocused();
        await expect(reloadedPendingApproval).toBeInViewport();
        await expect(approveFreshCall).toBeVisible();
        await reachApprovalDecision(page, reloadedPendingApproval);
        await expect(approveFreshCall).toBeInViewport({ ratio: 1 });
        await captureForDesignReview(page, {
          route: '/chats/:chat',
          state: 'post-review approval focus at coarse phone',
          source: 'chat-regeneration-expiry.spec.ts',
          ready: async (capturePage) => {
            const captureApproval = approvalCard(capturePage, 'expiring-approval-2');
            const captureApprove = captureApproval.getByRole('button', {
              name: 'Approve',
              exact: true,
            });
            await expect(captureApproval).toHaveAttribute('data-cinder-state', 'pending');
            await expect(captureApprove).toBeVisible();
            await prepareApprovalCapture(capturePage, captureApproval);
          },
        });
      }
      await (viewport.width < 500 ? approveFreshCall.tap() : approveFreshCall.click());
      await expect.poll(() => requests.starts.length).toBe(2);
      expect(requests.starts[1]?.['resume']).toMatchObject([
        {
          interruptId: retryReviewId,
          status: 'resolved',
          payload: { decision: 'approve', decisionSurface: 'chat' },
        },
      ]);
      await expect
        .poll(async () => {
          const response = await readReview(retryReviewId);
          return response.result;
        })
        .toMatchObject({ status: 'approved', resolution: { decision: 'approve' } });
      await expect
        .poll(async () => JSON.stringify(await threadMessages(request, threadId)))
        .toContain('The approved proof mutation completed on the real host.');
      const completedMessages = await threadMessages(request, threadId);
      const completedProofMessages = completedMessages.filter((message) => {
        if (typeof message !== 'object' || message === null) return false;
        const candidate = message as { content?: unknown; role?: unknown };
        return (
          candidate.role === 'assistant' &&
          candidate.content === 'The approved proof mutation completed on the real host.'
        );
      });
      expect(completedProofMessages).toHaveLength(1);
      const completedSerialized = JSON.stringify(completedMessages);
      expect(completedSerialized).toContain('expiring-approval-2');
      expect(completedSerialized).toContain('"outcome":"success"');

      await page.reload();
      const retainedExpiredCall = await assertCanonicalCallPair(
        page,
        'expiring-approval-1',
        reviewId,
      );
      expect(retainedExpiredCall.callId).toBe(reloadedExpiredCall.callId);
      expect(retainedExpiredCall.railKey).toBe(reloadedExpiredCall.railKey);
      await expect(retainedExpiredCall.card).toHaveAttribute('data-cinder-state', 'expired');
      await expect(retainedExpiredCall.row).not.toContainText('Waiting on you');
      await expect(retainedExpiredCall.row).not.toContainText('Needs you');
      expect(reloadedPendingCall.callId).toContain('expiring-approval-2');
      expect(reloadedPendingCall.railKey).toContain('expiring-approval-2');
      const settledNewRow = completedToolRow(page, 'expiring-approval-2');
      await expect(settledNewRow).toHaveCount(1);
      const settledNewItem = settledNewRow.locator('xpath=ancestor::li[1]');
      await expect(settledNewItem).toHaveCount(1);
      await expect(settledNewItem).toHaveAttribute('data-cinder-tool-call-status', 'succeeded');
      await expect(settledNewRow).not.toContainText('Waiting for approval');
      await expect(settledNewRow).not.toContainText('Needs you');
    });
  });
}
