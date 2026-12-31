/**
 * `/reviews` against the real host: one inbox of the Bureau's tool approvals and questions and the
 * engine's workflow reviews, a list with the open review beside it. Approving `tool-runner`'s
 * review runs its tool, by the button or by A; Deny sends the note, by the button or by D; Allow
 * for the rest of this chat sends `remember`; a chat that is already open agrees about an approval
 * whichever one decides it, within a few seconds and with no reload; and a question is answered in
 * place. What was decided is under Done. Sessions are started through the AG-UI mount, the way a
 * client other than the page would.
 */
import type { APIRequestContext, Locator, Page } from '@playwright/test';

import { HUMAN_INPUT_PROMPT } from '@lostgradient/plugin-demo';
import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import { SAMPLE_NOW_MILLISECONDS } from '~/fixtures/sample-now.ts';
import { designReviewColorScheme } from '~/scripts/environment-configuration.ts';
import { REVIEWS_COPY } from '~/src/application/copy/reviews.ts';
import { REVIEW_REMEMBER_MARKER, REVIEW_REMEMBER_TOOL } from './access-provider.ts';
import { createAgentFile, removeAgent } from './agent-support.ts';
import { decisionPrimary } from './approval-primary.ts';
import { captureClock } from './capture-clock.ts';
import {
  conversation,
  deleteChats,
  newThreadId,
  runToEnd,
  untilChatLoaded,
} from './chat-support.ts';
import { captureForDesignReview } from './design-review-capture.ts';
import { expandToolCalls } from './expand-tool-calls.ts';
import { expect, goOffline, holdBureauFeed, loggedFailedResponse, test } from './fixtures.ts';
import { readBoxes } from './read-boxes.ts';
import { EXPIRING_APPROVAL_AGENT } from './regeneration-proof-agent.ts';
import { sampleCatalogModels } from './sample-catalog.ts';
import {
  approveReview,
  bureauCall,
  taskOfSession,
  threadMessages,
  waitingReviewOf,
  type WaitingReview,
} from './task-support.ts';

const WIDTHS = [375, 1280] as const;
const REFUND_APPROVAL = {
  toolName: 'issue-refund',
  question: 'Refund order 4471 for $42.00?',
  arguments: { orderId: '4471', amount: '$42.00', reason: 'Arrived damaged' },
  risk: 'high',
  consequence: 'Sends $42.00 back to the original card.',
  irreversible: true,
} as const;
const TRIAGE_APPROVAL = {
  toolName: 'triage-refunds',
  question: 'Triage refund request for order 4398?',
  arguments: { orderId: '4398', amount: '$27.25', reason: 'Arrived damaged' },
  risk: 'medium',
} as const;
type ApprovalCaptureFixture = {
  readonly toolName: string;
  readonly question: string;
  readonly arguments: Readonly<Record<string, string>>;
  readonly risk: 'high' | 'medium';
  readonly consequence?: string;
  readonly irreversible?: boolean;
};

// Wide enough that the list and the open review show side by side (ListDetail shows one pane at a
// time below 900 pixels of its own width), so a row is on the page while its review is open.
test.use({ viewport: { width: 1600, height: 900 } });

const composer = (page: Page) => page.getByRole('textbox');

async function send(page: Page, text: string): Promise<void> {
  await untilChatLoaded(page);
  await composer(page).fill(text);
  await composer(page).press('Enter');
}

/** The session a new chat became once its first run began: the address replaces `/chats/new`. */
async function sessionOf(page: Page): Promise<string> {
  await expect(page).toHaveURL(/\/chats\/(?!new)[^/?]+$/);
  return decodeURIComponent(new URL(page.url()).pathname.split('/').pop() ?? '');
}

/** The AG-UI start requests a page makes, each as the JSON it sent. */
function recordStarts(page: Page): Array<{ messages: unknown[]; resume?: unknown[] }> {
  const starts: Array<{ messages: unknown[]; resume?: unknown[] }> = [];
  page.on('request', (outgoing) => {
    if (outgoing.method() === 'POST' && outgoing.url().includes('/ag-ui/agents/')) {
      starts.push(outgoing.postDataJSON());
    }
  });
  return starts;
}

/** The `bureau.reviews.resolve` calls a page makes, each as the params it sent. */
function recordResolves(page: Page): Array<Record<string, unknown>> {
  const resolves: Array<Record<string, unknown>> = [];
  page.on('request', (outgoing) => {
    if (outgoing.method() !== 'POST' || !outgoing.url().includes('/jsonrpc')) return;
    const body = outgoing.postDataJSON() as { method?: string; params?: Record<string, unknown> };
    if (body.method === 'bureau.reviews.resolve') resolves.push(body.params ?? {});
  });
  return resolves;
}

/** The address of the inbox with `review` open: the key the list selects it by. */
const inboxAt = (review: WaitingReview, tab?: 'done'): string =>
  `/reviews?${tab === undefined ? '' : `tab=${tab}&`}review=${encodeURIComponent(`bureau:${review.id}`)}`;

/** The row of a Bureau review in the list. */
const rowOf = (page: Page, review: WaitingReview) =>
  page.locator(`[data-review-row="bureau:${review.id}"]`);

/** The open review detail, whether it is a shared approval card or a question/workflow pane. */
const paneOf = (page: Page) => page.locator('.ib-reviews__detail');

/** Whether the processor has accepted a refund and its result reached the conversation. */
function refundRan(messages: unknown[]): boolean {
  return JSON.stringify(messages).includes('provider-pending');
}

/** Supplies the board's sample copy and arguments on the real review's read response. */
async function useApprovalCaptureFixture(
  page: Page,
  review: WaitingReview,
  fixture: ApprovalCaptureFixture,
): Promise<void> {
  await page.route('**/jsonrpc', async (route) => {
    const call = route.request().postDataJSON() as { method?: string };
    if (call.method !== 'bureau.reviews.list' && call.method !== 'bureau.reviews.get') {
      return route.fallback();
    }
    const response = await route.fetch();
    const body = (await response.json()) as {
      result?: Record<string, unknown> & { reviews?: Array<Record<string, unknown>> };
    };
    const amend = (candidate: Record<string, unknown>) => {
      const approval = candidate['approval'];
      if (candidate['id'] !== review.id || approval === null || typeof approval !== 'object') {
        return candidate;
      }
      const action = (approval as Record<string, unknown>)['action'];
      return {
        ...candidate,
        agentName: 'tool-runner',
        requestedAt: SAMPLE_NOW_MILLISECONDS - 4 * 60_000,
        approval: {
          ...(approval as Record<string, unknown>),
          ...(fixture === TRIAGE_APPROVAL
            ? {
                reason:
                  'Tool "triage-refunds" (mutating tier) requires approval (mode: on-changes).',
              }
            : {}),
          toolName: fixture.toolName,
          arguments: fixture.arguments,
          action: {
            ...(action as Record<string, unknown>),
            message: fixture.question,
            risk: fixture.risk,
            ...(fixture.consequence === undefined ? {} : { consequence: fixture.consequence }),
            ...(fixture.irreversible === undefined ? {} : { irreversible: fixture.irreversible }),
          },
        },
      };
    };
    if (body.result === undefined) return route.fulfill({ response });
    const result =
      call.method === 'bureau.reviews.list'
        ? {
            ...body.result,
            reviews: (body.result.reviews ?? []).map(amend),
          }
        : amend(body.result);
    await route.fulfill({
      response,
      json: { ...body, result },
    });
  });
}

/** Set the actual demo tool's policy and restore its versioned override afterwards. */
async function withAlwaysRefundMode(
  request: APIRequestContext,
  exercise: () => Promise<void>,
): Promise<void> {
  const id = 'demo:tool-runner';
  const tool = 'issue-refund';
  const { hash, overrides, ownTools } = (await bureauCall(request, 'bureau.agents.overrides.get', {
    id,
  })) as { hash: string; overrides: Record<string, unknown>; ownTools: string[] };
  expect(ownTools).toContain(tool);
  const { hash: appliedHash } = (await bureauCall(request, 'bureau.agents.overrides.update', {
    id,
    expectedHash: hash,
    overrides: { ...overrides, approvals: { [tool]: 'always' } },
  })) as { hash: string };
  try {
    const readback = (await bureauCall(request, 'bureau.agents.overrides.get', { id })) as {
      overrides: Record<string, unknown>;
    };
    expect(readback.overrides['approvals']).toMatchObject({ [tool]: 'always' });
    await exercise();
  } finally {
    await bureauCall(request, 'bureau.agents.overrides.update', {
      id,
      expectedHash: appliedHash,
      overrides,
    });
  }
}

/**
 * Gives this page the same connected provider and available catalog row that its linked Chat
 * composer needs. The real pending run and Chat transition still use the showcase host.
 */
async function showAvailableChatModel(page: Page): Promise<void> {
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
  await page.route('**/jsonrpc', async (route) => {
    const request = route.request().postDataJSON() as { method?: string };
    if (request.method !== 'bureau.agents.catalog') return route.fallback();
    const response = await route.fetch();
    const body = (await response.json()) as {
      result?: { models?: Array<Record<string, unknown>> };
    };
    const models = body.result?.models ?? [];
    await route.fulfill({
      response,
      json: {
        ...body,
        result: {
          ...body.result,
          models:
            models.length === 0
              ? sampleCatalogModels().map((model) => ({
                  ...model,
                  lifecycle: 'stable',
                  availability: 'available',
                  modalities: { text: { input: true } },
                  effort: { portable: [] },
                }))
              : models.map((model) => ({ ...model, availability: 'available' })),
        },
      },
    });
  });
}

/** Starts a refund run that waits on its approval, and opens the inbox on it. */
async function waitingRefund(
  page: Page,
  request: APIRequestContext,
  name: string,
  fixture?: ApprovalCaptureFixture,
): Promise<{ threadId: string; review: WaitingReview }> {
  const threadId = newThreadId(name);
  await runToEnd(request, 'demo:tool-runner', threadId, 'Refund order-1001');
  expect(refundRan(await threadMessages(request, threadId))).toBe(false);
  const review = await waitingReviewOf(request, threadId);
  if (fixture !== undefined) await useApprovalCaptureFixture(page, review, fixture);
  await page.goto(inboxAt(review));
  await expect(paneOf(page)).toContainText(
    fixture?.question ?? 'Refund order order-1001 for 4200 minor units (USD)?',
  );
  return { threadId, review };
}

async function waitingRememberApproval(page: Page, request: APIRequestContext, name: string) {
  const threadId = newThreadId(name);
  const agentId = `e2e-${name}`;
  await createAgentFile(request, agentId, { tools: [REVIEW_REMEMBER_TOOL] });
  try {
    await runToEnd(request, agentId, threadId, REVIEW_REMEMBER_MARKER);
    const review = await waitingReviewOf(request, threadId);
    const current = (await bureauCall(request, 'bureau.reviews.get', { id: review.id })) as {
      approval: { mayRemember?: boolean };
    };
    expect(current.approval.mayRemember).toBe(true);
    await useApprovalCaptureFixture(page, review, TRIAGE_APPROVAL);
    await page.goto(inboxAt(review));
    await expect(paneOf(page)).toContainText(TRIAGE_APPROVAL.question);
    return { threadId, review, agentId };
  } catch (error) {
    await removeAgent(request, agentId);
    throw error;
  }
}

/** Exercise the checkbox's expanded hit area with real coarse-pointer events. */
async function checkRememberTouchTarget(page: Page, checkbox: Locator): Promise<void> {
  const viewport = page.viewportSize();
  if (!viewport) throw new Error('A fixed viewport is required');
  const session = await page.context().newCDPSession(page);
  try {
    await resizeAndSettle(page, { width: 320, height: 640 });
    await session.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 });
    await expect
      .poll(() => page.evaluate(() => matchMedia('(any-pointer: coarse)').matches))
      .toBe(true);
    const row = checkbox.locator('xpath=ancestor::div[contains(@class,"cinder-checkbox-row")]');
    await row.scrollIntoViewIfNeeded();
    const box = await row.boundingBox();
    if (!box) throw new Error('The remember target is not visible');
    expect(box.width).toBeGreaterThanOrEqual(44);
    expect(box.height).toBeGreaterThanOrEqual(44);
    for (const [index, y] of [box.y + 3, box.y + box.height - 3].entries()) {
      const x = box.x + 3;
      expect(
        await row.evaluate(
          (element, point) => {
            const target = document.elementFromPoint(point.x, point.y);
            return target !== null && (element === target || element.contains(target));
          },
          { x, y },
        ),
      ).toBe(true);
      await session.send('Input.dispatchTouchEvent', {
        type: 'touchStart',
        touchPoints: [{ x, y }],
      });
      await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      if (index === 0) await expect(checkbox).toBeChecked();
      else await expect(checkbox).not.toBeChecked();
    }
  } finally {
    await session.send('Emulation.setTouchEmulationEnabled', { enabled: false });
    await session.detach();
    await resizeAndSettle(page, viewport);
  }
}

/** Captures an approval in the two board widths, restoring the suite's desktop viewport afterwards. */
async function captureApprovalAtWidths(
  page: Page,
  state: string,
  actions: readonly string[] = ['Deny', 'Approve'],
): Promise<void> {
  const originalViewport = page.viewportSize();
  if (originalViewport === null) throw new Error('The Reviews test requires a viewport.');
  try {
    for (const width of WIDTHS) {
      await resizeAndSettle(page, { width, height: 900 });
      if (width === 375) {
        expect(
          await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
        ).toBe(true);
      }
      for (const name of actions) {
        const action = paneOf(page).getByRole('button', { name, exact: true });
        await expect(action).toBeVisible();
        if (width === 375) {
          await expect
            .poll(async () => {
              const box = await action.boundingBox();
              return box === null ? 0 : Math.min(box.height, box.width);
            })
            .toBeGreaterThanOrEqual(44);
        }
      }
      await captureForDesignReview(page, {
        route: '/reviews',
        state,
        source: '31-reviews.spec.ts',
      });
    }
  } finally {
    await resizeAndSettle(page, originalViewport);
  }
}

/** Captures a persistent decision notice at the three requested widths. */
async function captureDecisionNotice(page: Page, state: string, title: string): Promise<void> {
  const originalViewport = page.viewportSize();
  if (originalViewport === null) throw new Error('The Reviews test requires a viewport.');
  try {
    for (const width of [1280, 768, 375]) {
      await resizeAndSettle(page, { width, height: 900 });
      const ready = async (current: Page) => {
        await expect(current.getByText(title)).toBeVisible();
      };
      await ready(page);
      await captureForDesignReview(page, {
        route: '/reviews',
        state,
        source: '31-reviews.spec.ts',
        ready,
      });
    }
  } finally {
    await resizeAndSettle(page, originalViewport);
  }
}

test.describe('a tool approval', () => {
  test('/reviews keeps the open approval in a bounded decision column at 1920px', async ({
    page,
    request,
  }) => {
    await resizeAndSettle(page, { width: 1920, height: 1080 });
    await waitingRefund(page, request, 'reviews-wide-decision', REFUND_APPROVAL);
    const pane = paneOf(page);
    const card = pane.locator('.cinder-approval-card--detail');
    const input = card.getByRole('group', { name: 'Input', exact: true });
    const note = card.getByRole('textbox', { name: 'Note (optional)', exact: true });
    const actions = card.getByRole('group', { name: 'Approval actions' });
    const boxes = await readBoxes(page, { pane, card, input, note, actions });
    expect(boxes.card.width).toBeLessThanOrEqual(768);
    expect(
      boxes.pane.x + boxes.pane.width - (boxes.card.x + boxes.card.width),
    ).toBeGreaterThanOrEqual(16);
    for (const child of [boxes.input, boxes.note, boxes.actions]) {
      expect(child.x).toBeGreaterThanOrEqual(boxes.card.x);
      expect(child.x + child.width).toBeLessThanOrEqual(boxes.card.x + boxes.card.width);
    }
    expect(boxes.actions.y).toBeGreaterThanOrEqual(boxes.note.y + boxes.note.height);
    await pane.evaluate((element) => {
      element.style.inlineSize = '600px';
    });
    const constrained = await readBoxes(page, { pane, card });
    expect(constrained.pane.width).toBe(600);
    expect(constrained.card.width).toBeLessThanOrEqual(768);
    expect(
      constrained.pane.x + constrained.pane.width - (constrained.card.x + constrained.card.width),
    ).toBeGreaterThanOrEqual(16);
    await pane.evaluate((element) => {
      element.style.removeProperty('inline-size');
    });
    await captureForDesignReview(page, {
      route: '/reviews',
      state: 'approval bounded decision column',
      source: '31-reviews.spec.ts',
    });
  });

  test('captures an applied decision with an outcome warning', async ({ page, request }) => {
    const { review, threadId } = await waitingRefund(page, request, 'reviews-applied-warning');
    const resolves = recordResolves(page);
    await page.route('**/jsonrpc', async (route) => {
      const call = route.request().postDataJSON() as { method?: string; params?: { id?: string } };
      if (call.method !== 'bureau.reviews.resolve' || call.params?.id !== review.id)
        return route.fallback();
      const response = await route.fetch();
      const body = (await response.json()) as { result?: { receipt?: string } };
      expect(body.result?.receipt).toBe('applied');
      await route.fulfill({
        response,
        json: { ...body, result: { ...body.result, warning: 'APPROVAL_OUTCOME_NOT_WRITTEN' } },
      });
    });
    await approveReview(paneOf(page));
    await expect(
      page.getByText(REVIEWS_COPY.outcomeNotWritten.title, { exact: true }),
    ).toBeVisible();
    await expect.poll(async () => refundRan(await threadMessages(request, threadId))).toBe(true);
    await captureDecisionNotice(
      page,
      'applied decision with outcome warning',
      REVIEWS_COPY.outcomeNotWritten.title,
    );
    expect(resolves).toHaveLength(1);
  });

  test('captures a stale-round conflict without executing the refund', async ({
    page,
    request,
  }) => {
    const { review, threadId } = await waitingRefund(page, request, 'reviews-stale-round');
    const resolves = recordResolves(page);
    await page.route('**/jsonrpc', async (route) => {
      const call = route.request().postDataJSON() as {
        method?: string;
        id?: string;
        params?: { id?: string };
      };
      if (call.method !== 'bureau.reviews.resolve' || call.params?.id !== review.id)
        return route.fallback();
      await route.fulfill({
        json: {
          jsonrpc: '2.0',
          id: call.id,
          error: {
            code: -32000,
            message: 'Review changed',
            data: { httpStatus: 409, weftCode: 'Conflict', reason: 'REVIEW_ROUND_CHANGED' },
          },
        },
      });
    });
    await approveReview(paneOf(page));
    await expect(page.getByText(REVIEWS_COPY.roundChanged.title)).toBeVisible();
    expect(refundRan(await threadMessages(request, threadId))).toBe(false);
    const current = await bureauCall(request, 'bureau.reviews.get', { id: review.id });
    expect(current).toMatchObject({ id: review.id, status: 'pending' });
    await captureDecisionNotice(page, 'stale round conflict', REVIEWS_COPY.roundChanged.title);
    expect(resolves).toHaveLength(1);
  });

  test('reconciles a lost decision response without sending the decision twice', async ({
    page,
    pageErrors,
    request,
  }) => {
    const { review, threadId } = await waitingRefund(page, request, 'reviews-lost-response');
    const resolves = recordResolves(page);
    const reason = 'the fixture drops the refund approval response after the Bureau answers';
    pageErrors.expect({
      pattern: /^request failed: POST \S+\/jsonrpc \(net::ERR_FAILED\)$/,
      reason,
    });
    pageErrors.expect({
      pattern: /^console error: Failed to load resource: net::ERR_FAILED \(\S+\/jsonrpc:0\)$/,
      reason,
    });
    await page.route('**/jsonrpc', async (route) => {
      const call = route.request().postDataJSON() as { method?: string; params?: { id?: string } };
      if (call.method !== 'bureau.reviews.resolve' || call.params?.id !== review.id)
        return route.fallback();
      await route.fetch();
      await route.abort('failed');
    });
    await approveReview(paneOf(page));
    await expect.poll(async () => refundRan(await threadMessages(request, threadId))).toBe(true);
    await expect
      .poll(
        async () =>
          (
            (await bureauCall(request, 'bureau.reviews.get', { id: review.id })) as {
              status: string;
            }
          ).status,
      )
      .not.toBe('pending');
    expect(resolves).toHaveLength(1);
  });

  test('keeps a denied reviewer from deciding the displayed approval', async ({
    page,
    request,
  }) => {
    const { review, threadId } = await waitingRefund(page, request, 'reviews-denied-reviewer');
    const resolves = recordResolves(page);
    await page.route('**/jsonrpc', async (route) => {
      const call = route.request().postDataJSON() as {
        method?: string;
        id?: string;
        params?: { id?: string };
      };
      if (call.method !== 'bureau.reviews.resolve' || call.params?.id !== review.id)
        return route.fallback();
      await route.fulfill({
        json: {
          jsonrpc: '2.0',
          id: call.id,
          error: {
            code: -32000,
            message: 'Forbidden',
            data: { httpStatus: 403, weftCode: 'Forbidden' },
          },
        },
      });
    });
    await approveReview(paneOf(page));
    await expect(page.getByText(REVIEWS_COPY.approvalFailed.approve)).toBeVisible();
    expect(refundRan(await threadMessages(request, threadId))).toBe(false);
    expect(await bureauCall(request, 'bureau.reviews.get', { id: review.id })).toMatchObject({
      status: 'pending',
    });
    expect(resolves).toHaveLength(1);
  });

  test('fences repeated clicks and shortcuts while the decision is in flight', async ({
    page,
    request,
  }) => {
    const { review, threadId } = await waitingRefund(page, request, 'reviews-duplicate-decision');
    const resolves = recordResolves(page);
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route('**/jsonrpc', async (route) => {
      const call = route.request().postDataJSON() as { method?: string; params?: { id?: string } };
      if (call.method !== 'bureau.reviews.resolve' || call.params?.id !== review.id)
        return route.fallback();
      await held;
      await route.continue();
    });
    try {
      await approveReview(paneOf(page));
      await expect.poll(() => resolves.length).toBe(1);
      const pendingButton = paneOf(page).getByRole('button', { name: /Approving/ });
      await pendingButton.dispatchEvent('click');
      await pendingButton.dispatchEvent('click');
      await page.keyboard.press('a');
      await page.keyboard.press('d');
      expect(resolves).toHaveLength(1);
    } finally {
      release();
    }
    await expect.poll(async () => refundRan(await threadMessages(request, threadId))).toBe(true);
    expect(resolves).toHaveLength(1);
  });

  test('keeps a same-round draft and focus during a queue refresh', async ({ page, request }) => {
    await waitingRefund(page, request, 'reviews-draft-refresh');
    let reads = 0;
    await page.route('**/jsonrpc', async (route) => {
      const call = route.request().postDataJSON() as { method?: string };
      if (call.method === 'bureau.reviews.list') reads++;
      await route.fallback();
    });
    const note = paneOf(page).getByRole('textbox', { name: 'Note (optional)' });
    await note.fill('Keep this draft');
    await runToEnd(
      request,
      'demo:tool-runner',
      newThreadId('reviews-refresh-event'),
      'Refund order-1001',
    );
    await expect.poll(() => reads).toBeGreaterThan(0);
    await expect(note).toHaveValue('Keep this draft');
    await expect(note).toBeFocused();
  });

  test('approved from the inbox runs the tool, and its row goes', async ({
    page,
    request,
    checkA11y,
  }) => {
    const threadId = newThreadId('reviews-approve');
    await runToEnd(request, 'demo:tool-runner', threadId, 'Refund order-1001');
    expect(refundRan(await threadMessages(request, threadId))).toBe(false);
    const review = await waitingReviewOf(request, threadId);

    await page.goto('/reviews');
    // The list is the question itself, longest waiting first, and the oldest waiting review is
    // open on arrival (COR-2017); a row opens its own review.
    await expect(rowOf(page, review)).toContainText(
      'Refund order order-1001 for 4200 minor units (USD)?',
    );
    await expect(paneOf(page)).toHaveCount(1);
    await rowOf(page, review).click();
    // The click opened this review: its id is the one in the address.
    await expect(page).toHaveURL(inboxAt(review));

    // The pane says what is asked, who asked it, and what the call was given, and where from.
    await expect(paneOf(page)).toContainText('Refund order order-1001 for 4200 minor units (USD)?');
    const source = paneOf(page).getByRole('paragraph').filter({ hasText: 'Asked by' });
    await expect(source).toContainText('Asked by');
    await expect(source.getByRole('link', { name: /tool runner/i })).toBeVisible();
    await expect(source).toContainText(/waiting \d+ (min|h|days?)/);
    await expect(paneOf(page)).toContainText('order-1001');
    // No raw policy string, no Live toggle, and no separate section for the engine's reviews.
    await expect(page.getByText(/requires approval/)).toHaveCount(0);
    await expect(page.locator('main').getByLabel('Live', { exact: true })).toHaveCount(0);
    await expect(page.getByText('Workflow reviews', { exact: true })).toHaveCount(0);
    await checkA11y('a tool approval in the inbox');
    await approveReview(paneOf(page));

    await expect(rowOf(page, review)).toHaveCount(0);
    // The row going is not the evidence: the tool ran, and its result is in the conversation.
    await expect.poll(async () => refundRan(await threadMessages(request, threadId))).toBe(true);
  });

  test('denied from the inbox with a note never runs the tool', async ({ page, request }) => {
    const { threadId, review } = await waitingRefund(page, request, 'reviews-reject');
    const resolves = recordResolves(page);
    await paneOf(page)
      .getByRole('textbox', { name: 'Note (optional)', exact: true })
      .fill('Wrong customer.');
    await paneOf(page).getByRole('button', { name: 'Deny' }).click();

    await expect(rowOf(page, review)).toHaveCount(0);
    expect(resolves[0]).toMatchObject({
      id: review.id,
      decision: 'reject',
      reason: 'Wrong customer.',
    });
    expect(refundRan(await threadMessages(request, threadId))).toBe(false);
  });

  test('A approves the open approval and D denies it with the note typed, and neither acts while a field is typed in', async ({
    page,
    request,
  }) => {
    const approved = await waitingRefund(page, request, 'reviews-key-approve', REFUND_APPROVAL);
    // Typing an "a" or a "d" into the note is typing, not a decision.
    const note = paneOf(page).getByRole('textbox', { name: 'Note (optional)', exact: true });
    await note.fill('');
    await note.press('a');
    await note.press('d');
    await expect(note).toHaveValue('ad');
    await expect(rowOf(page, approved.review)).toBeVisible();

    await note.fill('');
    await paneOf(page).getByRole('heading', { level: 2 }).click();
    await page.keyboard.press('a');
    await expect(rowOf(page, approved.review)).toBeVisible();
    await expect(
      paneOf(page).getByRole('button', { name: 'Press again to approve' }),
    ).toBeVisible();
    await page.keyboard.press('a');
    await expect(rowOf(page, approved.review)).toHaveCount(0);
    await expect
      .poll(async () => refundRan(await threadMessages(request, approved.threadId)))
      .toBe(true);

    const denied = await waitingRefund(page, request, 'reviews-key-deny');
    const resolves = recordResolves(page);
    await paneOf(page)
      .getByRole('textbox', { name: 'Note (optional)', exact: true })
      .fill('Not this one.');
    await paneOf(page).getByRole('heading', { level: 2 }).click();
    await page.keyboard.press('d');
    await expect(rowOf(page, denied.review)).toHaveCount(0);
    expect(resolves[0]).toMatchObject({
      id: denied.review.id,
      decision: 'reject',
      reason: 'Not this one.',
    });
    expect(refundRan(await threadMessages(request, denied.threadId))).toBe(false);
  });

  test('/reviews shared approval detail remembers an On changes approval only when approved', async ({
    page,
    request,
  }) => {
    const { threadId, review, agentId } = await waitingRememberApproval(
      page,
      request,
      'reviews-remember',
    );
    try {
      const resolves = recordResolves(page);
      const remember = paneOf(page).getByRole('checkbox', {
        name: /allow .* for the rest of this chat/i,
      });
      await checkRememberTouchTarget(page, remember);
      await remember.check();
      await expect.poll(() => resolves).toHaveLength(0);
      const receiptResponse = page.waitForResponse((response) => {
        if (!response.url().includes('/jsonrpc')) return false;
        const body = response.request().postDataJSON() as {
          method?: string;
          params?: { id?: string };
        };
        return body.method === 'bureau.reviews.resolve' && body.params?.id === review.id;
      });
      await approveReview(paneOf(page));
      const response = await receiptResponse;
      const receipt = (await response.json()) as { result?: { remembered?: boolean } };
      expect(receipt.result?.remembered).toBe(true);

      await expect(rowOf(page, review)).toHaveCount(0);
      expect(resolves[0]).toMatchObject({ id: review.id, decision: 'approve', remember: true });
      await expect
        .poll(async () => JSON.stringify(await threadMessages(request, threadId)))
        .toContain('recorded');
    } finally {
      await removeAgent(request, agentId);
    }
  });

  test('the real refund does not offer a remembered bypass', async ({ page, request }) => {
    await waitingRefund(page, request, 'reviews-refund-each-call');
    await expect(
      paneOf(page).getByRole('checkbox', { name: /allow .* for the rest of this chat/i }),
    ).toHaveCount(0);
  });

  test('/reviews shared approval detail captures a pending On changes approval', async ({
    page,
    request,
  }) => {
    const { agentId } = await waitingRememberApproval(page, request, 'reviews-capture-on-changes');
    try {
      await captureApprovalAtWidths(page, 'pending On changes approval');
    } finally {
      await removeAgent(request, agentId);
    }
  });

  test('/reviews shared Reviews approval detail captures a pending Always approval', async ({
    page,
    request,
  }) => {
    await withAlwaysRefundMode(request, async () => {
      await waitingRefund(page, request, 'reviews-capture-always', REFUND_APPROVAL);
      const pane = paneOf(page);
      await expect(pane.getByRole('heading', { level: 2 })).toHaveText(REFUND_APPROVAL.question);
      for (const label of ['Order ID', 'Amount', 'Reason']) {
        await expect(pane.getByText(label, { exact: true })).toBeVisible();
      }
      await expect(pane).toContainText('Arrived damaged');
      await expect(pane).toContainText('Can’t be undone.');
      await expect(pane.getByRole('checkbox')).toHaveCount(0);
      await captureApprovalAtWidths(page, 'pending Always approval');
      const viewport = page.viewportSize();
      if (viewport === null) throw new Error('A fixed viewport is required');
      try {
        await resizeAndSettle(page, { width: 375, height: 812 });
        await captureForDesignReview(page, {
          route: '/reviews',
          state: 'pending approval consequence scrolled',
          source: '31-reviews.spec.ts',
          ready: async () => {
            await pane.getByText('Can’t be undone.').scrollIntoViewIfNeeded();
          },
        });
        await captureForDesignReview(page, {
          route: '/reviews',
          state: 'pending approval actions scrolled',
          source: '31-reviews.spec.ts',
          ready: async () => {
            await pane
              .getByRole('button', { name: 'Approve', exact: true })
              .scrollIntoViewIfNeeded();
          },
        });
        await captureForDesignReview(page, {
          route: '/reviews',
          state: 'pending approval keyboard focus',
          source: '31-reviews.spec.ts',
          ready: async () => {
            await pane.getByRole('textbox', { name: 'Note (optional)' }).focus();
            await page.keyboard.press('Tab');
            const focused = pane.getByRole('button', { name: 'Deny', exact: true });
            await expect(focused).toBeFocused();
            await focused.scrollIntoViewIfNeeded();
            await expect(pane.locator('button:focus-visible')).toHaveCount(1);
            const box = await focused.boundingBox();
            const size = page.viewportSize();
            expect(box).not.toBeNull();
            expect(size).not.toBeNull();
            expect(box!.x).toBeGreaterThanOrEqual(0);
            expect(box!.y).toBeGreaterThanOrEqual(0);
            expect(box!.x + box!.width).toBeLessThanOrEqual(size!.width);
            expect(box!.y + box!.height).toBeLessThanOrEqual(size!.height);
          },
        });
      } finally {
        await resizeAndSettle(page, viewport);
      }
    });
  });

  for (const [decision, active, other] of [
    ['Approve', 'Approving…', 'Deny'],
    ['Deny', 'Denying…', 'Approve'],
  ] as const) {
    test(`/reviews shared Reviews approval detail captures ${decision} held and failing`, async ({
      page,
      request,
    }) => {
      const { review, threadId } = await waitingRefund(
        page,
        request,
        'reviews-capture-held',
        REFUND_APPROVAL,
      );
      const requests = recordResolves(page);
      const release = Promise.withResolvers<void>();
      let failedOnce = false;
      const failureTitle = REVIEWS_COPY.approvalFailed[decision === 'Approve' ? 'approve' : 'deny'];
      // The first decision is rejected here before reaching the Bureau. This fixture can say
      // what did not happen. The page relies on the actual failure message for live responses.
      const reason =
        decision === 'Approve'
          ? 'Interborough couldn’t reach the agent. Nothing was refunded.'
          : 'Interborough couldn’t reach the agent. Nothing changed.';
      await page.route('**/jsonrpc', async (route) => {
        const call = route.request().postDataJSON() as {
          method?: string;
          id?: string;
          params?: { id?: string };
        };
        if (call.method !== 'bureau.reviews.resolve' || call.params?.id !== review.id) {
          return route.fallback();
        }
        if (failedOnce) return route.fallback();
        failedOnce = true;
        await release.promise;
        await route.fulfill({
          json: { jsonrpc: '2.0', id: call.id, error: { code: -32603, message: reason } },
        });
      });
      const pane = paneOf(page);
      await expect(pane.getByRole('checkbox')).toHaveCount(0);
      try {
        if (decision === 'Approve') await approveReview(pane);
        else await pane.getByRole('button', { name: decision, exact: true }).click();
        await expect.poll(() => requests.length).toBe(1);
        await expect(pane.getByRole('button', { name: active, exact: true })).toHaveAttribute(
          'aria-busy',
          'true',
        );
        await expect(pane.getByRole('button', { name: other, exact: true })).toBeDisabled();
        await expect(pane.getByRole('checkbox')).toHaveCount(0);
        await page.keyboard.press(decision === 'Approve' ? 'd' : 'a');
        expect(requests).toHaveLength(1);
        await captureApprovalAtWidths(page, `${decision} in flight`, [active, other]);
      } finally {
        release.resolve();
      }
      await expect(pane.getByText(failureTitle, { exact: true })).toBeVisible();
      await expect(pane).toContainText(reason);
      await expect(page.locator('.cinder-toast-region').getByText(reason)).toHaveCount(0);
      await expect(pane.getByRole('button', { name: decision, exact: true })).toBeEnabled();
      await expect(pane.getByRole('checkbox')).toHaveCount(0);
      await expect(rowOf(page, review)).toBeVisible();
      expect(refundRan(await threadMessages(request, threadId))).toBe(false);
      expect(requests).toHaveLength(1);
      await captureApprovalAtWidths(page, `${decision} failing`);
      const retry = page.waitForResponse((response) => {
        if (!response.url().includes('/jsonrpc')) return false;
        const body = response.request().postDataJSON() as {
          method?: string;
          params?: { id?: string };
        };
        return body.method === 'bureau.reviews.resolve' && body.params?.id === review.id;
      });
      if (decision === 'Approve') await approveReview(pane);
      else await pane.getByRole('button', { name: decision, exact: true }).click();
      const response = await retry;
      const answer = (await response.json()) as {
        result?: { decision?: string; receipt?: string };
        error?: unknown;
      };
      expect(answer.error).toBeUndefined();
      expect(answer.result).toMatchObject({ decision: decision.toLowerCase() });
      expect(answer.result?.receipt).not.toBe('superseded');
      await expect(rowOf(page, review)).toHaveCount(0);
      expect(requests).toHaveLength(2);
      await expect
        .poll(async () => refundRan(await threadMessages(request, threadId)))
        .toBe(decision === 'Approve');
    });
  }

  test('decided in the chat is gone from the inbox once the run goes on', async ({
    page,
    request,
  }) => {
    const threadId = newThreadId('reviews-chat-first');
    await runToEnd(request, 'demo:tool-runner', threadId, 'Refund order-1001');
    const review = await waitingReviewOf(request, threadId);

    await page.goto('/reviews');
    await expect(rowOf(page, review)).toBeVisible();

    await page.goto(`/chats/${threadId}`);
    await decisionPrimary(page.locator('[data-chat-approval-open]')).click();
    // The run goes on after the approval and reports what it did.
    await expect(
      conversation(page).getByText(
        'The refund for order order-1001 is pending with the processor.',
      ),
    ).toBeVisible();

    await page.goto('/reviews');
    await expect(page.getByRole('heading', { level: 1, name: 'Reviews' })).toBeVisible();
    await expect(rowOf(page, review)).toHaveCount(0);
    const listed = (await bureauCall(request, 'bureau.reviews.list', {})) as {
      reviews: Array<{ sessionId?: string }>;
    };
    expect(listed.reviews.filter((candidate) => candidate.sessionId === threadId)).toEqual([]);
  });

  test('decided in the inbox shows its result when the chat is opened, and not the approval', async ({
    page,
    request,
  }) => {
    const { threadId, review } = await waitingRefund(page, request, 'reviews-inbox-first');
    await approveReview(paneOf(page));
    await expect(rowOf(page, review)).toHaveCount(0);

    // A chat opened afterwards reads the conversation the decision wrote into.
    await page.goto(`/chats/${threadId}`);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Refund order-1001');
    await expect(page.locator('[data-chat-approval-open]')).toHaveCount(0);
    // The refund shows as a tool call that succeeded, with its result in the step when it opens.
    await expandToolCalls(page);
    const refund = page.locator('.chat-tool-call-row').filter({ hasText: 'Issue refund' });
    await expect(refund).toBeVisible();
    await expect(refund).toContainText('$42.00 refund pending');
    await refund.click();
    const result = page.locator('.chat-tool-call-details:not([hidden])');
    await expect(result).toContainText('Output');
    await expect(result).toContainText('4200');
    await expect(result).toContainText('provider-pending');
  });

  test('decided in the inbox updates a chat that is already open, with no reload', async ({
    page,
    request,
    context,
  }) => {
    const threadId = newThreadId('reviews-open-chat');
    await runToEnd(request, 'demo:tool-runner', threadId, 'Refund order-1001');
    const review = await waitingReviewOf(request, threadId);
    await page.goto(`/chats/${threadId}`);
    await expect(page.locator('[data-chat-approval-open]')).toContainText(
      'Refund order order-1001 for 4200 minor units (USD)?',
    );

    const inbox = await context.newPage();
    await inbox.goto(inboxAt(review));
    await approveReview(paneOf(inbox));
    await expect(rowOf(inbox, review)).toHaveCount(0);

    // The page that was already open reads the decision within five seconds.
    await expect(page.locator('[data-chat-approval-open]')).toHaveCount(0);
    await expect(page.getByText('1 run is waiting on you')).toHaveCount(0);
  });

  test('/reviews shared Reviews approval detail is listed under Done with its decision and note', async ({
    page,
    request,
  }) => {
    const { review } = await waitingRefund(page, request, 'reviews-done', REFUND_APPROVAL);
    const note = 'Confirmed with the customer.';
    await paneOf(page).getByRole('textbox', { name: 'Note (optional)' }).fill(note);
    await approveReview(paneOf(page));
    await expect(rowOf(page, review)).toHaveCount(0);

    await page.goto(inboxAt(review, 'done'));
    await expect(rowOf(page, review)).toContainText('Approved');
    await expect(paneOf(page)).toContainText('Approved');
    await expect(paneOf(page)).toContainText(note);
    await expect(paneOf(page).getByRole('button', { name: 'Approve' })).toHaveCount(0);
    await expect(paneOf(page).getByRole('button', { name: 'Deny' })).toHaveCount(0);
    await captureApprovalAtWidths(page, 'Done with decision and note', []);
    // Done is read through the same list, asked for what was resolved.
    await page.getByRole('radio', { name: /^Waiting/ }).click();
    await expect(page).not.toHaveURL(/tab=done/);
    await expect(rowOf(page, review)).toHaveCount(0);
  });
});

test.describe('a phone tool approval', () => {
  test.use({ viewport: { width: 375, height: 640 }, hasTouch: true, isMobile: true });

  test('/runs/:run a healthy pending run opens its linked Chat composer without sending a follow-up (COR-2023 row 06e)', async ({
    page,
    request,
  }) => {
    await withAlwaysRefundMode(request, async () => {
      await showAvailableChatModel(page);
      const { review, threadId } = await waitingRefund(
        page,
        request,
        'run-phone-message-approval',
        REFUND_APPROVAL,
      );
      const task = await taskOfSession(request, threadId);
      const messagesBefore = await threadMessages(request, threadId);

      for (const width of [320, 375]) {
        await resizeAndSettle(page, { width, height: 640 });
        await page.goto(`/runs/${encodeURIComponent(review.runId)}`);

        await expect(page.getByRole('button', { name: 'Deny', exact: true })).toBeVisible();
        await expect(page.getByRole('button', { name: 'Approve', exact: true })).toBeVisible();

        const message = page.getByTestId('run-message-chat');
        await expect(message).toHaveAttribute('href', `/chats/${encodeURIComponent(threadId)}`);
        await expect(message).toHaveAttribute('data-cinder-full-width', '');
        await expect(message).toHaveAttribute('data-cinder-hit-target', '44');
        await message.scrollIntoViewIfNeeded();
        await expect(message).toBeInViewport({ ratio: 1 });
        const targetHeight = await message.evaluate((element) => {
          const box = element.getBoundingClientRect();
          const style = getComputedStyle(element, '::before');
          return box.height - parseFloat(style.top) - parseFloat(style.bottom);
        });
        expect(targetHeight).toBeGreaterThanOrEqual(44);
        await captureForDesignReview(page, {
          route: '/runs/:run',
          state: 'healthy run approval message',
          source: '31-reviews.spec.ts',
        });

        await message.click();
        await expect(page).toHaveURL(`/chats/${encodeURIComponent(threadId)}`);
        await expect(composer(page)).toBeVisible();
        expect(await threadMessages(request, threadId)).toEqual(messagesBefore);
        const taskAfterOpeningChat = await taskOfSession(request, threadId);
        expect(taskAfterOpeningChat.id).toBe(task.id);
      }
    });
  });

  test('/reviews compact Status remains touchable and opens the pending detail', async ({
    page,
    request,
  }) => {
    await withAlwaysRefundMode(request, async () => {
      const { review } = await waitingRefund(
        page,
        request,
        'reviews-mobile-status',
        REFUND_APPROVAL,
      );
      for (const theme of ['light', 'dark'] as const) {
        await page.emulateMedia({ colorScheme: theme });
        for (const width of [320, 375]) {
          await resizeAndSettle(page, { width, height: 640 });
          await page.goto('/reviews');
          const status = page.getByRole('combobox', { name: 'Status' });
          await expect(status).toBeVisible();
          const box = await status.boundingBox();
          if (box === null) throw new Error('Status must have a painted box');
          expect(box.height).toBeGreaterThanOrEqual(31);
          expect(box.height).toBeLessThanOrEqual(33);
          expect(box.width).toBeGreaterThanOrEqual(44);
          const hit = await status.evaluate((element) => {
            const style = getComputedStyle(element, '::before');
            return { top: parseFloat(style.top), bottom: parseFloat(style.bottom) };
          });
          expect(box.height - hit.top - hit.bottom).toBeGreaterThanOrEqual(44);
          if (theme === (designReviewColorScheme() ?? 'light')) {
            await captureForDesignReview(page, {
              route: '/reviews',
              state: `pending refund compact Status ${width}`,
              source: '31-reviews.spec.ts',
            });
          }
          await page.touchscreen.tap(box.x + box.width / 2, box.y - 3);
          await page.getByRole('option', { name: /^Done/ }).tap();
          await expect(page).toHaveURL(/tab=done/);
          await status.focus();
          await status.press('Enter');
          await status.press('Home');
          await status.press('Enter');
          await expect(page).not.toHaveURL(/tab=done/);
          await rowOf(page, review).tap();
          await expect(paneOf(page)).toContainText(REFUND_APPROVAL.question);
          const input = paneOf(page).getByRole('group', { name: 'Input', exact: true });
          const actions = paneOf(page).getByRole('group', { name: 'Approval actions' });
          const boxes = await readBoxes(page, { input, actions });
          expect(boxes.actions.y).toBeGreaterThanOrEqual(boxes.input.y + boxes.input.height);
        }
      }
    });
  });

  test('shared Reviews approval detail shows full Fields values and reachable actions on a phone', async ({
    page,
    request,
  }) => {
    await withAlwaysRefundMode(request, async () => {
      await waitingRefund(page, request, 'reviews-phone-approval', REFUND_APPROVAL);
      const pane = paneOf(page);
      const input = pane.getByRole('group', { name: 'Input', exact: true });
      const reason = input.getByText('Arrived damaged', { exact: true });
      const { input: inputBounds, reason: reasonBounds } = await readBoxes(page, {
        input,
        reason,
      });
      expect
        .soft(reasonBounds.x + reasonBounds.width)
        .toBeLessThanOrEqual(inputBounds.x + inputBounds.width);

      const actions = pane.getByRole('group', { name: 'Approval actions' });
      await actions.scrollIntoViewIfNeeded();
      const targets = await actions.evaluate((group) => {
        const buttons = Array.from(group.querySelectorAll('button'));
        return buttons.map((button) => {
          const { x, y, width, height } = button.getBoundingClientRect();
          const centerX = x + width / 2;
          const centerY = y + height / 2;
          const halfTarget = 21.5;
          const target = [
            [centerX, centerY],
            [centerX - halfTarget, centerY - halfTarget],
            [centerX + halfTarget, centerY - halfTarget],
            [centerX - halfTarget, centerY + halfTarget],
            [centerX + halfTarget, centerY + halfTarget],
          ] as const;
          return {
            width,
            reachable: target.every(([pointX, pointY]) => {
              const hit = document.elementFromPoint(pointX, pointY);
              return hit !== null && button.contains(hit);
            }),
          };
        });
      });
      expect(targets).toHaveLength(2);
      const [deny, approve] = targets;
      if (deny === undefined || approve === undefined) throw new Error('Both actions are required');
      expect.soft(Math.abs(deny.width - approve.width)).toBeLessThanOrEqual(1);
      expect.soft(deny.reachable, 'Deny owns a 44px touch target').toBe(true);
      expect.soft(approve.reachable, 'Approve owns a 44px touch target').toBe(true);

      const note = pane.getByRole('textbox', { name: 'Note (optional)', exact: true });
      await note.scrollIntoViewIfNeeded();
      await expect(note).toBeInViewport();
      await expect(actions).toBeInViewport();
    });
  });

  test('/reviews keeps every approval argument and action reachable at 320px', async ({
    page,
    request,
  }) => {
    await resizeAndSettle(page, { width: 320, height: 640 });
    await withAlwaysRefundMode(request, async () => {
      await waitingRefund(page, request, 'reviews-320-approval-input', REFUND_APPROVAL);
      const pane = paneOf(page);
      const input = pane.getByRole('group', { name: 'Input', exact: true });
      const actions = pane.getByRole('group', { name: 'Approval actions' });
      const restingBoxes = await readBoxes(page, { input, actions });
      expect(restingBoxes.actions.y).toBeGreaterThanOrEqual(
        restingBoxes.input.y + restingBoxes.input.height,
      );
      await captureForDesignReview(page, {
        route: '/reviews',
        state: 'approval input at rest',
        source: '31-reviews.spec.ts',
      });

      async function readAboveActions(value: Locator): Promise<void> {
        await value.evaluate((element) => element.scrollIntoView({ block: 'center' }));
        await expect(value).toBeInViewport({ ratio: 1 });
        const boxes = await readBoxes(page, { actions, value });
        expect(boxes.value.y + boxes.value.height).toBeLessThanOrEqual(boxes.actions.y);
      }

      async function checkActions(): Promise<void> {
        await actions.scrollIntoViewIfNeeded();
        await expect(actions).toBeInViewport();
        for (const name of ['Deny', 'Approve']) {
          const button = actions.getByRole('button', { name, exact: true });
          await expect(button).toBeEnabled();
          expect(
            await button.evaluate((element) => {
              const { x, y, width, height } = element.getBoundingClientRect();
              const hit = document.elementFromPoint(x + width / 2, y + height / 2);
              return hit !== null && element.contains(hit);
            }),
          ).toBe(true);
        }
      }

      async function expectConsequenceAfterInput(): Promise<void> {
        const consequence = pane.locator('.cinder-approval-card__consequence');
        await expect(consequence).toHaveText(REFUND_APPROVAL.consequence);
        const boxes = await readBoxes(page, { consequence, input });
        expect(boxes.consequence.y).toBeGreaterThanOrEqual(boxes.input.y + boxes.input.height);
        await readAboveActions(consequence);
      }

      for (const argument of Object.values(REFUND_APPROVAL.arguments)) {
        await readAboveActions(input.getByText(argument, { exact: true }));
      }
      await expectConsequenceAfterInput();
      await checkActions();
      await captureForDesignReview(page, {
        route: '/reviews',
        // The exact 375 capture below repeats at 320. Keep this real 320 interaction witness
        // distinct so the capture manifest never overwrites either phone width.
        state: 'approval Fields and actions at 320',
        source: '31-reviews.spec.ts',
      });

      await input.getByText('JSON', { exact: true }).tap();
      const tree = input.getByRole('tree', { name: 'JSON tree' });
      await expect(tree).toContainText('reason');
      for (const argument of Object.values(REFUND_APPROVAL.arguments)) {
        await readAboveActions(tree.getByText(argument, { exact: false }).last());
      }
      await expectConsequenceAfterInput();
      await checkActions();
      await captureForDesignReview(page, {
        route: '/reviews',
        state: 'approval JSON and actions at 320',
        source: '31-reviews.spec.ts',
      });

      await resizeAndSettle(page, { width: 375, height: 640 });
      await input.getByText('Fields', { exact: true }).tap();
      for (const argument of Object.values(REFUND_APPROVAL.arguments)) {
        await readAboveActions(input.getByText(argument, { exact: true }));
      }
      await expectConsequenceAfterInput();
      await expect(pane).toContainText('Can’t be undone.');
      await checkActions();
      await captureForDesignReview(page, {
        route: '/reviews',
        state: 'approval Fields and actions',
        source: '31-reviews.spec.ts',
      });

      await input.getByText('JSON', { exact: true }).tap();
      const fieldsAt375 = input.getByRole('tree', { name: 'JSON tree' });
      for (const key of Object.keys(REFUND_APPROVAL.arguments)) {
        await expect(fieldsAt375).toContainText(key);
      }
      for (const argument of Object.values(REFUND_APPROVAL.arguments)) {
        await readAboveActions(fieldsAt375.getByText(argument, { exact: false }).last());
      }
      await expectConsequenceAfterInput();
      await expect(pane).toContainText('Can’t be undone.');
      await checkActions();
      await captureForDesignReview(page, {
        route: '/reviews',
        state: 'approval JSON and actions',
        source: '31-reviews.spec.ts',
      });
    });
  });
});

test.describe('a decision made in the inbox', () => {
  test('reaches the chat tab that started the run, which was never reloaded', async ({
    page,
    request,
    context,
  }) => {
    // The run is started from this page, not found waiting: its first read of the pending reviews
    // can be the shared, cached one that predates the review, and must not take the call as decided.
    await page.goto('/chats/new?agent=demo:tool-runner');
    await send(page, 'Refund order 1234');
    await expect(page.locator('[data-chat-approval-open]')).toBeVisible();
    const threadId = await sessionOf(page);
    const review = await waitingReviewOf(request, threadId);

    const inbox = await context.newPage();
    await inbox.goto(inboxAt(review));
    await approveReview(paneOf(inbox));
    await expect(rowOf(inbox, review)).toHaveCount(0);

    await expect(page.locator('[data-chat-approval-open]')).toHaveCount(0);
  });

  test('settles a question in a chat that never reloaded: it is gone, the next message is a normal turn, and a second question is settled the same way', async ({
    page,
    request,
    context,
  }) => {
    const starts = recordStarts(page);
    const asked = page.locator('.weft-chat-question').filter({ hasText: HUMAN_INPUT_PROMPT });
    await page.goto('/chats/new?agent=demo:request-human-input');
    await send(page, 'Release it');
    await expect(asked).toBeVisible();
    const threadId = await sessionOf(page);

    const inbox = await context.newPage();
    const answer = async (text: string) => {
      const review = await waitingReviewOf(request, threadId);
      await inbox.goto(inboxAt(review));
      await paneOf(inbox).getByLabel('Your answer').fill(text);
      await paneOf(inbox).getByRole('button', { name: 'Send', exact: true }).click();
      await expect(rowOf(inbox, review)).toHaveCount(0);
    };
    await answer('staging');
    await expect(asked).toHaveCount(0);

    // The question is settled, so this is a message and not its answer: no resume, no refusal.
    await send(page, 'Another one');
    await expect(asked).toBeVisible();
    const last = starts.at(-1);
    expect(last?.resume ?? []).toEqual([]);
    expect(JSON.stringify(last?.messages)).toContain('Another one');
    await expect(page.getByText(/was not found/)).toHaveCount(0);

    // The second question is settled elsewhere too, and the chat reads it again.
    await answer('production');
    await expect(asked).toHaveCount(0);
  });
});

test.describe('/reviews: a question a run asks', () => {
  test('is answered in the inbox in the shape it asks for, and the run goes on', async ({
    page,
    request,
    checkA11y,
  }) => {
    const threadId = newThreadId('reviews-question');
    await runToEnd(request, 'demo:request-human-input', threadId, 'Ship the release notes fix');
    const review = await waitingReviewOf(request, threadId);
    const otherThread = newThreadId('reviews-question-other');
    await runToEnd(request, 'demo:request-human-input', otherThread, 'Ship another fix');
    const otherReview = await waitingReviewOf(request, otherThread);
    await page.route('**/jsonrpc', async (route) => {
      const call = route.request().postDataJSON() as { method?: string };
      if (call.method !== 'bureau.reviews.list') return route.fallback();
      const response = await route.fetch();
      const body = (await response.json()) as {
        result?: { reviews?: Array<{ id: string; prompt?: string; said?: string }> };
      };
      if (body.result?.reviews === undefined) return route.fulfill({ response });
      await route.fulfill({
        response,
        json: {
          ...body,
          result: {
            ...body.result,
            reviews: body.result.reviews.map((candidate) =>
              candidate.id === review.id || candidate.id === otherReview.id
                ? {
                    ...candidate,
                    prompt: 'Which environment should the release go to?',
                    said: 'Before I ship, which environment should the release go to?',
                  }
                : candidate,
            ),
          },
        },
      });
    });

    await page.goto(inboxAt(review));
    const prompt = 'Which environment should the release go to?';
    const said = 'Before I ship, which environment should the release go to?';
    await expect(rowOf(page, review)).toContainText(prompt);
    await expect(paneOf(page)).toContainText(prompt);
    await expect(paneOf(page).getByTestId('review-source')).toContainText(
      /Asked by .*request human input/i,
    );
    await expect(paneOf(page)).toContainText('The agent continues as soon as you answer.');
    const disclosure = paneOf(page).getByTestId('review-said');
    await expect(disclosure).toBeVisible();
    await expect(disclosure.locator('summary')).toContainText(`Request human input said “${said}”`);
    await expect(disclosure.locator('details')).toHaveJSProperty('open', false);
    await expect(disclosure.locator('.ib-review-detail__said-text')).not.toBeVisible();
    await resizeAndSettle(page, { width: 375, height: 900 });
    await disclosure.locator('summary').click();
    await expect(disclosure.locator('details')).toHaveJSProperty('open', true);
    await resizeAndSettle(page, { width: 1280, height: 900 });
    await resizeAndSettle(page, { width: 375, height: 900 });
    await expect(disclosure.locator('details')).toHaveJSProperty('open', true);
    await disclosure.locator('summary').click();
    await resizeAndSettle(page, { width: 1280, height: 900 });
    await resizeAndSettle(page, { width: 375, height: 900 });
    await expect(disclosure.locator('details')).toHaveJSProperty('open', false);
    await disclosure.locator('summary').click();
    await resizeAndSettle(page, { width: 1280, height: 900 });
    await rowOf(page, otherReview).click();
    await expect(disclosure.locator('details')).toHaveJSProperty('open', false);
    await rowOf(page, review).click();
    await expect(disclosure.locator('details')).toHaveJSProperty('open', false);
    await checkA11y('a question in the inbox');
    const originalViewport = page.viewportSize();
    if (originalViewport === null) throw new Error('The Reviews test requires a viewport.');
    for (const width of [...WIDTHS, 1920]) {
      await resizeAndSettle(page, { width, height: 900 });
      await expect(paneOf(page).getByLabel('Your answer')).toBeVisible();
      await expect(paneOf(page).getByRole('button', { name: 'Send', exact: true })).toBeVisible();
      if (width === 1920) {
        const pane = paneOf(page);
        const detail = pane.locator('.ib-review-detail');
        const answer = detail.getByLabel('Your answer');
        const boxes = await readBoxes(page, { pane, detail, answer });
        expect(boxes.detail.width).toBeLessThanOrEqual(768);
        expect(
          boxes.pane.x + boxes.pane.width - (boxes.detail.x + boxes.detail.width),
        ).toBeGreaterThanOrEqual(16);
        expect(boxes.answer.x + boxes.answer.width).toBeLessThanOrEqual(
          boxes.detail.x + boxes.detail.width,
        );
        await pane.evaluate((element) => {
          element.style.inlineSize = '600px';
        });
        const constrained = await readBoxes(page, { pane, detail, answer });
        expect(constrained.pane.width).toBe(600);
        expect(constrained.detail.width).toBeLessThanOrEqual(768);
        expect(
          constrained.pane.x +
            constrained.pane.width -
            (constrained.detail.x + constrained.detail.width),
        ).toBeGreaterThanOrEqual(16);
        expect(constrained.answer.x + constrained.answer.width).toBeLessThanOrEqual(
          constrained.detail.x + constrained.detail.width,
        );
        await pane.evaluate((element) => {
          element.style.removeProperty('inline-size');
        });
      }
      await captureForDesignReview(page, {
        route: '/reviews',
        state: 'pending human question with request disclosure',
        source: '31-reviews.spec.ts',
      });
    }
    await resizeAndSettle(page, originalViewport);
    await paneOf(page).getByLabel('Your answer').fill('staging');
    await paneOf(page).getByRole('button', { name: 'Send', exact: true }).click();

    await expect(rowOf(page, review)).toHaveCount(0);
    const task = await taskOfSession(request, threadId);
    await expect
      .poll(
        async () =>
          (
            (await bureauCall(request, 'bureau.tasks.get', {
              taskId: task.id,
            })) as {
              status: string;
            }
          ).status,
      )
      .toBe('completed');

    // What was answered is under Done, as answered, and the answer itself is not shown.
    await page.goto(inboxAt(review, 'done'));
    await expect(rowOf(page, review)).toContainText('Answered');
    await expect(paneOf(page).getByTestId('review-resolution')).toContainText(
      'The answer was sent to the agent.',
    );
    await expect(paneOf(page).getByLabel('Your answer')).toHaveCount(0);
  });
});

test.describe('a scheduled run’s human wait', () => {
  test('answered in the inbox lets that run continue', async ({ page, request }) => {
    // A schedule whose agent asks a question. A fire that is still going is not fired over
    // (`overlap: 'skip'`), so the first fire is the only one while its question is open.
    const schedule = (await bureauCall(request, 'bureau.schedules.create', {
      agentName: 'demo:request-human-input',
      spec: '1s',
      input: 'Ask which environment the scheduled release goes to',
      description: `Asks which environment (${crypto.randomUUID()})`,
      overlap: 'skip',
    })) as { id: string };
    type Review = {
      id: string;
      runId: string;
      sessionId?: string;
      kind: string;
      prompt?: string;
    };
    let fire: Review | undefined;
    try {
      // The one fire's question is the one that carries this prompt, which only the fire's model
      // asks, so no question another case left open can be taken for it.
      await expect
        .poll(async () => {
          const listed = (await bureauCall(request, 'bureau.reviews.list', {})) as {
            reviews: Review[];
          };
          fire = listed.reviews.find(
            (candidate) =>
              candidate.kind === 'human-wait' && candidate.prompt === HUMAN_INPUT_PROMPT,
          );
          return fire?.id;
        })
        .toBeTruthy();
    } finally {
      // Whatever came of the poll, the schedule's cadence is moved out of reach, so no later fire
      // parks a second question for the cases that follow.
      const current = (await bureauCall(request, 'bureau.schedules.get', {
        scheduleId: schedule.id,
      })) as { revision: number };
      await bureauCall(request, 'bureau.schedules.update', {
        scheduleId: schedule.id,
        expectedRevision: current.revision,
        spec: '365d',
      });
    }
    if (fire === undefined) throw new Error('No fire parked on its question.');
    const question = fire;

    await page.goto(inboxAt(question));
    const row = rowOf(page, question);
    await expect(row).toContainText(HUMAN_INPUT_PROMPT);
    await paneOf(page).getByLabel('Your answer').fill('staging');
    await paneOf(page).getByRole('button', { name: 'Send', exact: true }).click();

    await expect(row).toHaveCount(0);
    // The run the wait belongs to goes on and finishes.
    await expect
      .poll(
        async () =>
          (
            (await bureauCall(request, 'bureau.tasks.get', {
              taskId: question.runId,
            })) as {
              status: string;
            }
          ).status,
      )
      .toBe('completed');
  });
});

test.describe('/reviews: a Bureau that fails', () => {
  for (const delivery of ['immediate', 'held'] as const) {
    test(`renders the Reviews failure with exactly two pending reads (${delivery})`, async ({
      page,
      checkA11y,
      pageErrors,
    }) => {
      const time = Date.parse('2026-11-10T15:00:00Z');
      await page.clock.install({ time: time - 1_000 });
      await page.clock.pauseAt(time);
      await holdBureauFeed(page);
      const release = Promise.withResolvers<void>();
      const counts = { waiting: 0, resolved: 0 };
      const broken = { error: 'The Bureau broke.' };
      // Set once the exact count is proven. The page polls every five seconds for as long as the
      // checks take, and this reply shows the same failure without Chromium logging an error for
      // each poll.
      let countProven = false;
      pageErrors.expect({
        pattern: loggedFailedResponse(500, /\/jsonrpc/),
        reason: 'the two pending reads and the independent resolved read receive a 500',
        count: 3,
      });
      await page.route('**/jsonrpc', async (route) => {
        const call = route.request().postDataJSON() as {
          method?: string;
          params?: { status?: string };
        };
        if (call.method !== 'bureau.reviews.list') return route.fallback();
        if (countProven) return route.fulfill({ status: 200, json: broken });
        if (call.params?.status === 'resolved') counts.resolved += 1;
        else if (call.params?.status === undefined || call.params.status === 'pending') {
          counts.waiting += 1;
        } else return route.fallback();
        if (delivery === 'held') await release.promise;
        await route.fulfill({ status: 500, json: broken });
      });

      try {
        await page.goto('/reviews');
        if (delivery === 'held') {
          await expect(page.getByRole('heading', { level: 1, name: 'Reviews' })).toBeVisible();
          await expect.poll(() => counts.waiting).toBeGreaterThanOrEqual(2);
        }
      } finally {
        release.resolve();
      }
      await expect(page.locator('[data-view="reviews"]')).toHaveAttribute('data-state', 'ready');
      const expectFailure = (shown: Page) =>
        expect(shown.getByRole('alert').filter({ hasText: 'Couldn’t load reviews' })).toBeVisible();
      await expectFailure(page);
      await expect(page.getByText('Nothing waiting on you')).toHaveCount(0);
      await expect.poll(() => counts.resolved).toBeGreaterThanOrEqual(1);
      expect(counts).toEqual({ waiting: 2, resolved: 1 });
      // The fake clock stops animation frames; resume only after the exact read assertion so the
      // accessibility and capture helpers can observe a painted frame.
      countProven = true;
      await page.clock.resume();
      await checkA11y(`the inbox with the Bureau failing (${delivery})`);
      // A poll in flight takes the alert down until it settles, so the capture waits for it.
      await expectFailure(page);
      await captureForDesignReview(page, {
        route: '/reviews',
        state: `waiting list failed, ${delivery} response`,
        source: '31-reviews.spec.ts',
        ready: expectFailure,
      });
    });
  }
});

/** What is waiting, as the two services say it: the Bureau's reviews and the engine's pending ones. */
async function waitingCount(request: APIRequestContext): Promise<number> {
  // The merged list already holds the engine's workflow reviews, which is what the count reads.
  const merged = (await bureauCall(request, 'bureau.reviews.list', {})) as {
    reviews: unknown[];
  };
  return merged.reviews.length;
}

/** The navigation's Reviews entry says exactly `count`, which is no number at all for none. */
const showsCount = (count: number) => new RegExp(`Reviews\\s*${count === 0 ? '' : count}$`);

/** Starts `agent` over A2A, as another agent does, and gives the chat its call waits in. */
async function askOverA2A(
  request: APIRequestContext,
  agent: string,
  text: string,
  callerName?: string,
  key?: string,
) {
  const metadata = callerName === undefined ? {} : { metadata: { callerName } };
  const response = await request.post(`/bureau/a2a/${encodeURIComponent(agent)}`, {
    headers: {
      'A2A-Version': '1.0',
      ...(key === undefined ? {} : { authorization: `Bearer ${key}` }),
    },
    data: {
      jsonrpc: '2.0',
      id: 1,
      method: 'SendMessage',
      params: {
        message: {
          messageId: crypto.randomUUID(),
          role: 'ROLE_USER',
          parts: [{ text }],
          ...metadata,
        },
        configuration: { returnImmediately: true },
      },
    },
  });
  const body = (await response.json()) as { result?: { task: { id: string; contextId: string } } };
  if (body.result === undefined) throw new Error(`SendMessage answered ${JSON.stringify(body)}`);
  return body.result.task;
}

/** Shares `agent` over A2A, or gives `a2a.agents` back what it held. */
async function shareOverA2A(request: APIRequestContext, value: unknown): Promise<unknown> {
  const { revision, values } = (await bureauCall(request, 'bureau.settings.get', {})) as {
    revision: number;
    values: Record<string, unknown>;
  };
  await bureauCall(request, 'bureau.settings.update', {
    // Null clears a setting: one that held nothing reads as `undefined`, which JSON leaves out.
    patch: { 'a2a.agents': value ?? null },
    expectedRevision: revision,
  });
  return values['a2a.agents'];
}

/** What a caller calls itself, by the picture that shows it, and the words a review says it with. */
const REMOTE_CALLERS = [
  ['unnamed', undefined, 'for a remote agent'],
  ['long-name', 'nightly-planner'.repeat(7).slice(0, 100), undefined],
  ['markup-name', '<b>Admin</b><img src=x>', undefined],
  ['arabic-name', 'مخطط الليل', undefined],
] as const;

test('/reviews says what became of a remote agent’s review', async ({ page, request }) => {
  const agents = { 'demo:tool-runner': true, [EXPIRING_APPROVAL_AGENT]: true };
  const held = await shareOverA2A(request, agents);
  const chats: string[] = [];
  try {
    const asked = async (agent: string) => {
      const chat = await askOverA2A(request, agent, 'Refund order-1001', 'Nightly planner');
      chats.push(chat.contextId);
      return waitingReviewOf(request, chat.contextId);
    };
    const approved = await asked('demo:tool-runner');
    const denied = await asked('demo:tool-runner');
    const expired = await asked(EXPIRING_APPROVAL_AGENT);
    const resolve = (review: WaitingReview, decision: object) =>
      bureauCall(request, 'bureau.reviews.resolve', { id: review.id, ...decision });
    await resolve(approved, { decision: 'approve' });
    await resolve(denied, { decision: 'deny', reason: 'The order is a wholesale one.' });
    await expect
      .poll(async () => {
        const read = await bureauCall(request, 'bureau.reviews.get', { id: expired.id });
        return (read as { status: string }).status;
      })
      .toBe('expired');

    // Nobody decided the one that expired, so its own address says what became of it.
    for (const [state, address, words] of [
      ['approved', inboxAt(approved, 'done'), 'Approved'],
      ['denied', inboxAt(denied, 'done'), REVIEWS_COPY.taskNote.denied],
      ['expired', inboxAt(expired), REVIEWS_COPY.noLongerWaiting.message],
    ] as const) {
      for (const width of [390, 1280] as const) {
        await resizeAndSettle(page, { width, height: 900 });
        await page.goto(address);
        const place = state === 'expired' ? page.getByTestId('review-gone') : paneOf(page);
        await expect(place).toContainText(words);
        await captureForDesignReview(page, {
          route: '/reviews',
          state: `remote-agent-done-${state}`,
          source: '31-reviews.spec.ts',
        });
      }
    }
  } finally {
    await shareOverA2A(request, held);
    await deleteChats(chats);
  }
});

test('/reviews says which remote agent asked, after the rest, and links the chat and run the owner can open', async ({
  page,
  request,
  checkA11y,
}) => {
  const own = newThreadId('reviews-own');
  const held = await shareOverA2A(request, { 'demo:tool-runner': true });
  const chats = [own];
  try {
    const remoteChat = await askOverA2A(
      request,
      'demo:tool-runner',
      'Refund order-1001',
      'Nightly planner',
    );
    chats.push(remoteChat.contextId);
    const remote = await waitingReviewOf(request, remoteChat.contextId);
    await runToEnd(request, 'demo:tool-runner', own, 'Refund order-1001');
    const mine = await waitingReviewOf(request, own);
    const said = 'Asked by Tool runner for remote agent “Nightly planner” in ';

    const asked = 'For remote agent “Nightly planner”';
    for (const width of [320, 375, 390, 1280, 1920] as const) {
      await resizeAndSettle(page, { width, height: 900 });
      await page.goto('/reviews');
      await expect(rowOf(page, mine)).toBeVisible();
      await expect(rowOf(page, mine)).not.toContainText('remote agent');
      const group = page.locator('.cinder-data-list-group', {
        hasText: 'From remote agents and API keys',
      });
      await expect(group.locator(`[data-review-row="bureau:${remote.id}"]`)).toHaveCount(1);
      await expect(group.locator(`[data-review-row="bureau:${mine.id}"]`)).toHaveCount(0);
      // The words are whole: nothing cuts them, and they stay inside their row.
      const line = rowOf(page, remote).locator('.ib-remote-agent-name');
      await expect(line).toHaveText(asked);
      await line.scrollIntoViewIfNeeded();
      const { words, room } = await readBoxes(page, {
        words: line,
        room: rowOf(page, remote).locator('.ib-review-row__from'),
      });
      expect(words.x + words.width).toBeLessThanOrEqual(room.x + room.width + 1);
      expect(words.y + words.height).toBeLessThanOrEqual(room.y + room.height + 1);
      // An ellipsis for the fact after them would take their last letters, so none is drawn.
      const cut = await rowOf(page, remote)
        .locator('.ib-review-row__from')
        .evaluate((facts) => facts.scrollWidth - facts.clientWidth);
      expect(cut).toBeLessThanOrEqual(0);
      await captureForDesignReview(page, {
        route: '/reviews',
        state: 'remote-agent-list',
        source: '31-reviews.spec.ts',
      });

      await page.goto(inboxAt(remote));
      const source = paneOf(page).getByTestId('review-source');
      await expect(source).toContainText(said);
      // No key is set, so the call is the owner's own: its agent, chat and run are links.
      await expect(source.getByRole('link')).toHaveCount(3);
      await captureForDesignReview(page, {
        route: '/reviews',
        state: 'remote-agent-review',
        source: '31-reviews.spec.ts',
      });
    }
    await checkA11y('a remote agent’s review at 1920px');

    for (const [state, name, words = `for remote agent “${name}”`] of REMOTE_CALLERS) {
      const chat = await askOverA2A(request, 'demo:tool-runner', 'Refund order-1001', name);
      chats.push(chat.contextId);
      const review = await waitingReviewOf(request, chat.contextId);
      for (const width of [390, 1280] as const) {
        await resizeAndSettle(page, { width, height: 900 });
        await page.goto(inboxAt(review));
        const source = paneOf(page).getByTestId('review-source');
        await expect(source).toContainText(words);
        await expect(source.locator('b, img')).toHaveCount(0);
        // A name stays inside the pane, however long its one word is, and the decision in view.
        const { asker, room } = await readBoxes(page, {
          asker: source.locator('.ib-review-source__outside'),
          room: source,
        });
        expect(asker.x + asker.width).toBeLessThanOrEqual(room.x + room.width + 1);
        if (width === 1280) {
          const deny = paneOf(page).getByRole('button', { name: 'Deny', exact: true });
          await expect(deny).toBeInViewport({ ratio: 1 });
          await expect(decisionPrimary(paneOf(page))).toBeInViewport({ ratio: 1 });
        }
        await captureForDesignReview(page, {
          route: '/reviews',
          state: `remote-agent-review-${state}`,
          source: '31-reviews.spec.ts',
        });
      }
      if (state !== 'long-name') continue;
      // The tallest pane of these: a long name, and the line that says the call was asked before.
      await page.route('**/jsonrpc', async (route) => {
        const { method } = route.request().postDataJSON() as { method?: string };
        if (method !== 'bureau.reviews.list' && method !== 'bureau.reviews.get') {
          return route.fallback();
        }
        type Held = { id?: string; caller?: object; reviews?: Held[] };
        const response = await route.fetch();
        const body = (await response.json()) as { result?: Held };
        const earlierDecision = { decision: 'deny', decidedAt: Date.now() - 60_000 };
        const change = (held: Held): Held =>
          held.id === review.id ? { ...held, caller: { ...held.caller, earlierDecision } } : held;
        const { result } = body;
        const changed =
          result?.reviews === undefined
            ? result && change(result)
            : { ...result, reviews: result.reviews.map(change) };
        return route.fulfill({ response, json: { ...body, result: changed } });
      });
      await page.goto(inboxAt(review));
      await expect(paneOf(page).getByTestId('review-asked-again')).toBeVisible();
      const deny = paneOf(page).getByRole('button', { name: 'Deny', exact: true });
      await expect(deny).toBeInViewport({ ratio: 1 });
      await expect(decisionPrimary(paneOf(page))).toBeInViewport({ ratio: 1 });
      // Its caption takes one line, which leaves the buttons their room.
      const lines = await paneOf(page)
        .getByText('Saved for you, not the agent. It continues either way.')
        .evaluate((caption) => {
          const words = document.createRange();
          words.selectNodeContents(caption);
          return new Set([...words.getClientRects()].map(({ top }) => Math.round(top))).size;
        });
      expect(lines).toBe(1);
      await captureForDesignReview(page, {
        route: '/reviews',
        state: 'remote-agent-review-asked-again',
        source: '31-reviews.spec.ts',
      });
      await page.unroute('**/jsonrpc');
    }
    for (const width of [390, 1280] as const) {
      await resizeAndSettle(page, { width, height: 900 });
      // Each caller's row, side by side: a long name takes the ellipsis inside its own.
      await page.goto('/reviews');
      await expect(rowOf(page, remote)).toBeVisible();
      const names = page.locator('.ib-review-row__from .ib-remote-agent-name');
      await expect(names).toHaveCount(4);
      for (const name of await names.all()) {
        const over = await name.evaluate((words) => {
          const room = words.closest('.ib-review-row__from')!.getBoundingClientRect();
          return words.getBoundingClientRect().right - room.right;
        });
        expect(over).toBeLessThanOrEqual(1);
      }
      await captureForDesignReview(page, {
        route: '/reviews',
        state: 'remote-agent-names-list',
        source: '31-reviews.spec.ts',
      });
      await page.getByRole('button', { name: /^Notifications/ }).click();
      await expect(page.locator('.weft-notification-panel')).toContainText(
        'Waiting for your approval from Tool runner for a remote agent',
      );
      await captureForDesignReview(page, {
        route: '/reviews',
        state: 'remote-agent-bell',
        source: '31-reviews.spec.ts',
      });
    }
    await page.goto(inboxAt(remote));

    await approveReview(paneOf(page));
    await expect(rowOf(page, remote)).toHaveCount(0);
    await page.goto(inboxAt(remote, 'done'));
    await expect(rowOf(page, remote)).toContainText(asked);
    await expect(paneOf(page).getByTestId('review-source')).toContainText(said);
  } finally {
    await shareOverA2A(request, held);
    await deleteChats(chats);
  }
});

test('/chats/$chatId says that the note on a remote agent’s approval is not given to its agent', async ({
  page,
  request,
}) => {
  const held = await shareOverA2A(request, { 'demo:tool-runner': true });
  const chats: string[] = [];
  try {
    const chat = await askOverA2A(request, 'demo:tool-runner', 'Refund order-1001');
    chats.push(chat.contextId);
    const review = await waitingReviewOf(request, chat.contextId);
    const capture = (state: string) =>
      captureForDesignReview(page, {
        route: '/chats/$chatId',
        state,
        source: '31-reviews.spec.ts',
      });
    await page.goto(`/chats/${encodeURIComponent(chat.contextId)}`);
    await untilChatLoaded(page);
    await page.getByRole('button', { name: 'Add note' }).click();
    await expect(page.getByText(REVIEWS_COPY.taskNote.field)).toBeVisible();
    await capture('remote-agent-approval-note');

    await bureauCall(request, 'bureau.reviews.resolve', {
      id: review.id,
      decision: 'deny',
      reason: 'The order is a wholesale one.',
    });
    await expect(page.getByText(REVIEWS_COPY.taskNote.denied)).toBeVisible();
    await capture('remote-agent-approval-denied');
  } finally {
    await shareOverA2A(request, held);
    await deleteChats(chats);
  }
});

for (const [settled, settle] of [
  [
    'answered in another session',
    async (request: APIRequestContext, { review }: { review: string }) => {
      await bureauCall(request, 'bureau.reviews.resolve', { id: review, decision: 'deny' });
    },
  ],
  [
    'canceled',
    async (request: APIRequestContext, { task }: { task: string }) => {
      await bureauCall(request, 'bureau.tasks.cancel', { taskId: task });
    },
  ],
] as const) {
  test(`/reviews says a remote agent’s review that was ${settled} needs nothing, and takes its buttons away`, async ({
    page,
    request,
  }) => {
    const held = await shareOverA2A(request, { 'demo:tool-runner': true });
    const chats: string[] = [];
    try {
      const task = await askOverA2A(request, 'demo:tool-runner', 'Refund order-1001');
      chats.push(task.contextId);
      const review = await waitingReviewOf(request, task.contextId);
      // The page keeps the waiting list it read until its person decides, as one that is behind does.
      let behind = true;
      let list: unknown;
      await page.route('**/jsonrpc', async (route) => {
        const body = route.request().postDataJSON() as Record<string, any>;
        if (body['method'] === 'bureau.reviews.get') behind = false;
        const waitingList =
          body['method'] === 'bureau.reviews.list' && body['params']?.status !== 'resolved';
        if (!waitingList || !behind) return route.fallback();
        if (list === undefined) {
          const response = await route.fetch();
          list = ((await response.json()) as { result: unknown }).result;
        }
        return route.fulfill({ json: { jsonrpc: '2.0', id: body['id'], result: list } });
      });
      await resizeAndSettle(page, { width: 1280, height: 900 });
      await page.goto(inboxAt(review));
      await expect(paneOf(page).getByRole('button', { name: 'Deny', exact: true })).toBeVisible();
      await settle(request, { review: review.id, task: task.id });

      await approveReview(paneOf(page));

      const gone = page.getByTestId('review-gone');
      await expect(gone).toContainText(
        'No longer waiting. It was answered or canceled, or it expired, so you don’t need to do anything.',
      );
      await expect(page.getByRole('button', { name: 'Deny', exact: true })).toHaveCount(0);
      await expect(page.getByRole('main')).not.toContainText(review.id);
      await captureForDesignReview(page, {
        route: '/reviews',
        state: `remote-agent-${settled.replaceAll(' ', '-')}`,
        source: '31-reviews.spec.ts',
      });
    } finally {
      await shareOverA2A(request, held);
      await deleteChats(chats);
    }
  });
}

test.describe('an open approval whose time runs out', () => {
  // A capture holds the page's clock still, so no deadline passes on it.
  test.skip(captureClock() !== undefined, 'the page has to live through a real deadline');

  /** An approval that waits for 20 real seconds, open in Reviews beside one that goes on waiting. */
  async function openExpiring(page: Page, request: APIRequestContext, chats: string[]) {
    const kept = newThreadId('reviews-kept');
    const ending = newThreadId('reviews-ending');
    chats.push(kept, ending);
    await runToEnd(request, 'demo:tool-runner', kept, 'Refund order-1001');
    const other = await waitingReviewOf(request, kept);
    await runToEnd(request, EXPIRING_APPROVAL_AGENT, ending, 'Prove the expiry');
    const review = await waitingReviewOf(request, ending);
    await resizeAndSettle(page, { width: 1280, height: 900 });
    await page.goto(inboxAt(review));
    await expect(paneOf(page).getByRole('button', { name: 'Deny', exact: true })).toBeVisible();
    return { other, review };
  }
  const statusOf = async (request: APIRequestContext, id: string) => {
    const read = (await bureauCall(request, 'bureau.reviews.get', { id })) as { status: string };
    return read.status;
  };

  test('says when it expired, as the Bureau does', async ({ page, request }) => {
    const chats: string[] = [];
    try {
      const { other, review } = await openExpiring(page, request, chats);
      const gone = page.getByTestId('review-gone');
      await expect(gone).toContainText(
        /It expired at \d+:\d\d\s[AP]M \S+, so you don’t need to do/,
      );
      expect(await statusOf(request, review.id)).toBe('expired');
      await expect(rowOf(page, other)).toBeVisible();
    } finally {
      await deleteChats(chats);
    }
  });

  test('does not say so of one answered elsewhere while the page is offline', async ({
    context,
    page,
    pageErrors,
    request,
  }) => {
    const chats: string[] = [];
    try {
      const { other, review } = await openExpiring(page, request, chats);
      const gone = page.getByTestId('review-gone');
      await goOffline(context, pageErrors);
      await bureauCall(request, 'bureau.reviews.resolve', { id: review.id, decision: 'deny' });
      await expect(gone).toContainText('It was answered or canceled, or it expired');
      await context.setOffline(false);
      await expect(rowOf(page, review)).toHaveCount(0);
      await expect(rowOf(page, other)).toBeVisible();
      await expect(gone).not.toContainText('It expired at');
    } finally {
      await context.setOffline(false);
      await deleteChats(chats);
    }
  });
});

test.describe('the count in the navigation', () => {
  test('is what is waiting across both services, and follows it with no reload', async ({
    page,
    request,
  }) => {
    const before = await waitingCount(request);
    await page.goto('/reviews');
    const link = page
      .getByRole('navigation', { name: 'Views' })
      .getByRole('link', { name: /^Reviews/ });
    await expect(link).toHaveText(showsCount(before));

    await runToEnd(request, 'demo:tool-runner', newThreadId('reviews-count'), 'Refund order-1001');

    // The page asks again every five seconds, so a new approval shows without a reload.
    await expect(link).toHaveText(showsCount(before + 1));
  });
});

for (const width of WIDTHS) {
  test(`the inbox fits at ${width} pixels, and passes axe`, async ({
    page,
    request,
    checkA11y,
  }) => {
    await resizeAndSettle(page, { width, height: 900 });
    const threadId = newThreadId('reviews-width');
    await runToEnd(request, 'demo:tool-runner', threadId, 'Refund order-1001');
    const review = await waitingReviewOf(request, threadId);

    await page.goto('/reviews');

    await expect(rowOf(page, review)).toBeVisible();
    const fits = () =>
      page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
    expect(await fits()).toBeLessThanOrEqual(0);
    await checkA11y(`the inbox at ${width}px`);

    // Below 900 pixels one pane shows at a time, so the open review replaces the list.
    await page.goto(inboxAt(review));
    await expect(paneOf(page)).toBeVisible();
    expect(await fits()).toBeLessThanOrEqual(0);
    await checkA11y(`an open review at ${width}px`);
  });
}

test('/reviews captures a Codex command approval on phone and desktop', async ({
  page,
  request,
}) => {
  const threadId = newThreadId('reviews-codex-command');
  try {
    await runToEnd(request, 'demo:tool-runner', threadId, 'Refund order-1001');
    const original = await waitingReviewOf(request, threadId);
    let submitted: Record<string, unknown> | undefined;
    await page.route('**/jsonrpc', async (route) => {
      const call = route.request().postDataJSON() as {
        method?: string;
        id?: unknown;
        params?: Record<string, unknown>;
      };
      if (call.method === 'bureau.reviews.resolve') {
        submitted = call.params;
        return route.fulfill({
          json: {
            jsonrpc: '2.0',
            id: call.id,
            result: {
              id: original.id,
              kind: 'human-wait',
              decision: 'deny',
              receipt: 'applied',
            },
          },
        });
      }
      if (call.method !== 'bureau.reviews.list' && call.method !== 'bureau.reviews.get') {
        return route.fallback();
      }
      const response = await route.fetch();
      const body = (await response.json()) as {
        result?: Record<string, unknown> & { reviews?: Array<Record<string, unknown>> };
      };
      const change = (review: Record<string, unknown>) => {
        if (review['id'] !== original.id) return review;
        const { approval: _approval, round: _round, ...pending } = review;
        return {
          ...pending,
          kind: 'human-wait',
          signalName: 'child-approval',
          child: {
            protocol: 'codex',
            childRunId: 'codex-review-example',
            action: 'command',
            command: 'bun test',
            cwd: 'workbench',
            reason: 'Verify the current changes.',
          },
        };
      };
      if (body.result !== undefined) {
        body.result =
          body.result.reviews === undefined
            ? change(body.result)
            : { ...body.result, reviews: body.result.reviews.map(change) };
      }
      return route.fulfill({ response, json: body });
    });

    await page.goto(inboxAt(original));
    const pane = paneOf(page);
    await expect(pane.getByRole('heading', { name: 'Run bun test?' })).toBeVisible();
    await expect(pane.getByText('Command approval', { exact: true })).toBeVisible();
    await expect(
      pane.getByRole('group', { name: 'Input' }).getByText('workbench', { exact: true }),
    ).toBeVisible();
    await expect(pane.getByText('bun test', { exact: true })).toHaveCount(1);
    await captureApprovalAtWidths(page, 'pending Codex command approval');
    await pane.getByLabel('Note (optional)', { exact: true }).fill('Tests are already running.');
    await pane.getByRole('button', { name: 'Deny', exact: true }).click();
    await expect
      .poll(() => submitted)
      .toMatchObject({
        id: original.id,
        decision: 'deny',
        reason: 'Tests are already running.',
      });
  } finally {
    await deleteChats([threadId]);
  }
});

// Last: the first key makes every A2A call to this host need one, and those above go without.
test('/reviews links neither the chat nor the run of a review that a remote agent’s key asked for', async ({
  page,
  request,
}) => {
  const apiKeys = async (method: string, params: object): Promise<unknown> => {
    const response = await request.post('/host/api-keys/jsonrpc', {
      data: { jsonrpc: '2.0', id: 1, method, params },
    });
    const body = (await response.json()) as { result?: unknown };
    if (body.result === undefined) throw new Error(`${method} answered ${JSON.stringify(body)}`);
    return body.result;
  };
  const agent = 'demo:tool-runner';
  const held = await shareOverA2A(request, { [agent]: true });
  const key = (await apiKeys('api.keys.issue', {
    subject: 'a2a',
    label: 'Nightly planner',
    scopes: ['bureau.assets:read', 'bureau.assets:write'],
  })) as { id: string; secret: string };
  try {
    const text = 'Refund order-1001';
    const chat = await askOverA2A(request, agent, text, 'Nightly planner', key.secret);
    const review = await waitingReviewOf(request, chat.contextId);
    await page.goto(inboxAt(review));
    const source = paneOf(page).getByTestId('review-source');
    await expect(source).toContainText('for remote agent “Nightly planner”');
    await expect(paneOf(page).getByRole('button', { name: 'Deny', exact: true })).toBeVisible();
    // The chat and the run are the key's, so only the agent is a link.
    await expect(source.getByRole('link')).toHaveCount(1);
    for (const width of [390, 1280] as const) {
      await resizeAndSettle(page, { width, height: 900 });
      await captureForDesignReview(page, {
        route: '/reviews',
        state: 'remote-agent-review-with-key',
        source: '31-reviews.spec.ts',
      });
    }
    await approveReview(paneOf(page));
    await expect(rowOf(page, review)).toHaveCount(0);
  } finally {
    await apiKeys('api.keys.revoke', { id: key.id });
    await shareOverA2A(request, held);
  }
});
