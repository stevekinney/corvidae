/**
 * The states of the Agents and Reviews pages that COR-2429 and COR-2426 drew and no other
 * specification opens, each captured for the design review (`design-review-capture.ts`): on an
 * agent, the Disable question, a disabled agent with Enable agent, the read-only composer of its
 * chat, the Forgot toast with Undo, a memory whose chat was deleted, the Restore question, an agent
 * with skills of its own (its header and Access tab) and one with reference documents; in Reviews,
 * the list loading, an approval resolved elsewhere leaving its row, more than one page of Done, a
 * workflow's review with its step and its author's message, and a denied approval under Done.
 *
 * Everything runs on the real host. Where a state depends on what another client did first (an
 * approval decided elsewhere, a memory's chat deleted, a Done list longer than a page, a workflow
 * review), the one Bureau answer that says so is stood in for in the page, and everything else is
 * real. Each case puts back
 * what it changed: the agent it disabled is enabled, the memory it forgot is kept, and the agents
 * and chats it made are removed.
 */
import type { APIRequestContext, BrowserContext, Locator, Page, Route } from '@playwright/test';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { SAMPLE_NOW, SAMPLE_NOW_MILLISECONDS, SAMPLE_TIME_ZONE } from '~/fixtures/sample-now.ts';

import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import { designReviewCaptureDirectory } from '~/scripts/environment-configuration.ts';
import { AGENTS_COPY, AGENT_EDITOR_COPY, AGENT_PAGE_COPY } from '~/src/application/copy/agents.ts';
import { MEMORY_COPY } from '~/src/application/copy/memory.ts';
import { REVIEWS_COPY } from '~/src/application/copy/reviews.ts';
import { CONNECTION_COPY } from '~/src/application/copy/views.ts';
import { REVIEW_ALREADY_RESOLVED } from '~/src/lib/bureau-reviews.ts';
import {
  agentDirectory,
  bureau,
  createAgentFile,
  readAgent,
  removeAgent,
} from './agent-support.ts';
import { assertedWidths } from './asserted-widths.ts';
import { deleteChats, newThreadId, runToEnd } from './chat-support.ts';
import { captureForDesignReview, nextFrame } from './design-review-capture.ts';
import {
  DESIGN_FIXTURE_CREATED_AT,
  stabilizeDesignFixtureData,
} from './design-review-fixture-data.ts';
import { E2E_SHOWCASE_URL } from './e2e-constants.ts';
import { expect, goOffline, loggedFailedResponse, test } from './fixtures.ts';
import { touchHeight } from './hit-area.ts';
import { SINGLE_MODEL_AGENT_NAME } from './model-agents.ts';
import { readBoxes } from './read-boxes.ts';
import { E2E_SKILLS } from './skills-support.ts';
import { approveReview, bureauCall, waitingReviewOf } from './task-support.ts';
import { TEXT_ECHO_AGENT_NAME } from './text-echo-agent.ts';
import { createWorkflowFile, removeWorkflow } from './workflow-support.ts';

const WIDTHS = assertedWidths([1280, 768, 375] as const, { phone: true });
const REVIEW_STATUS_WIDTHS = assertedWidths([1920, 1280, 768, 375, 320] as const, { phone: true });
const SOURCE = 'agents-reviews-design-states.spec.ts';
const AGENTS_LIST_METHOD = 'bureau.agents.list';
const settingsCopy = AGENT_PAGE_COPY.settings;
const editorCopy = AGENT_EDITOR_COPY;

/** The chats a case started, deleted once it ends, whether it passed or not. */
const threads: string[] = [];

test.afterEach(async () => {
  await deleteChats(threads.splice(0));
});

const labelsMade = new Map<string, number>();

/**
 * A label no other case stores: it is both what the echo agent is sent and what it remembers. A
 * design-review capture photographs these labels, and a random suffix made the same revision
 * differ from itself, so a capture counts them instead: the nth label of a prefix is the same in
 * every run (COR-2952).
 */
const uniqueLabel = (prefix: string) => {
  if (designReviewCaptureDirectory() === undefined)
    return `${prefix} ${crypto.randomUUID().slice(0, 8)}`;
  const count = (labelsMade.get(prefix) ?? 0) + 1;
  labelsMade.set(prefix, count);
  return `${prefix} ${count.toString(16).padStart(8, '0')}`;
};

/** Enables `id` again when a case left it disabled; an agent already enabled is left as it is. */
async function enableAgain(request: APIRequestContext, id: string): Promise<void> {
  await bureau(request, 'bureau.agents.enable', { id });
}

/**
 * Answers every Bureau call named `method` with `answer(route)`, and sends the rest on. The browser's
 * generated client posts to the host's composed `/jsonrpc`, so that is the route stood in for.
 */
async function standIn(
  page: Page,
  method: string,
  answer: (route: Route, call: { id?: unknown; params?: Record<string, unknown> }) => Promise<void>,
): Promise<void> {
  await page.route('**/jsonrpc', async (route) => {
    const call = route.request().postDataJSON() as {
      method?: string;
      id?: unknown;
      params?: Record<string, unknown>;
    };
    if (call.method !== method) {
      await route.fallback();
      return;
    }
    await answer(route, call);
  });
}

/** The real answer to a call, with its `result` changed by `change`. */
async function changedAnswer(route: Route, change: (result: Record<string, unknown>) => void) {
  const response = await route.fetch();
  const body = (await response.json()) as { result?: Record<string, unknown> };
  if (body.result !== undefined) change(body.result);
  await route.fulfill({ response, json: body });
}

/** Makes the real run's volatile server records repeatable only for this captured chat. */
async function stabilizeChatWitness(page: Page, threadId: string): Promise<void> {
  await standIn(page, 'bureau.contexts.get', async (route, call) => {
    if (call.params?.['contextId'] !== threadId) {
      await route.fallback();
      return;
    }
    await changedAnswer(route, (result) => {
      Object.assign(result, stabilizeDesignFixtureData(result));
    });
  });
  await standIn(page, 'bureau.contexts.list', (route) =>
    changedAnswer(route, (result) => {
      if (!Array.isArray(result['contexts'])) return;
      result['contexts'] = result['contexts'].map((context) =>
        typeof context === 'object' && context !== null && context['id'] === threadId
          ? stabilizeDesignFixtureData(context)
          : context,
      );
    }),
  );
  await page.route(
    `**/bureau/ag-ui/threads/${encodeURIComponent(threadId)}/messages`,
    async (route) => {
      const response = await route.fetch();
      await route.fulfill({ response, json: stabilizeDesignFixtureData(await response.json()) });
    },
  );
}

/** The version numbers stay real while their save times use the fixture clock. */
async function stabilizeAgentVersions(page: Page, agentId: string): Promise<void> {
  await standIn(page, 'bureau.agents.versions.list', async (route, call) => {
    if (call.params?.['id'] !== agentId) {
      await route.fallback();
      return;
    }
    await changedAnswer(route, (result) => {
      result['versions'] = stabilizeDesignFixtureData(result['versions']);
    });
  });
}

/** Makes the one real review this witness resolved repeatable without standing in its interaction. */
async function stabilizeReviewWitness(page: Page, reviewId: string): Promise<void> {
  await standIn(page, 'bureau.reviews.list', async (route, call) => {
    if (call.params?.['status'] !== 'resolved') {
      await route.fallback();
      return;
    }
    await changedAnswer(route, (result) => {
      const reviews = result['reviews'];
      if (!Array.isArray(reviews)) return;
      result['reviews'] = reviews.map((review) =>
        typeof review === 'object' && review !== null && review['id'] === reviewId
          ? stabilizeDesignFixtureData(review)
          : review,
      );
    });
  });
}

/** Turns the ready showcase Tool runner into a file-backed row without changing the host. */
async function showFileBackedToolRunner(page: Page): Promise<void> {
  await standIn(page, 'bureau.agents.list', async (route) => {
    await changedAnswer(route, (result) => {
      const agents = result['agents'];
      if (!Array.isArray(agents))
        throw new Error('The Agent action witness expected a Bureau agents-list result.');
      const toolRunner = agents.find(
        (agent): agent is Record<string, unknown> =>
          typeof agent === 'object' && agent !== null && agent['name'] === 'tool-runner',
      );
      if (toolRunner === undefined)
        throw new Error('The Agent action witness needs the showcase Tool runner.');
      toolRunner['kind'] = 'file';
      toolRunner['displayName'] = 'Tool runner';
    });
  });
}

/**
 * Gives the sample-world Tool runner a connected provider so New chat is a live action. The
 * returned promise settles once the first answer is fulfilled: the phone layout shows no action
 * that depends on it, so a test that goes offline must wait for it, because the browser fails an
 * intercepted request the moment the context goes offline and `fulfill` then finds the route
 * already handled.
 */
async function connectProvider(page: Page): Promise<{ readonly firstAnswer: Promise<void> }> {
  let answered!: () => void;
  const firstAnswer = new Promise<void>((resolve) => {
    answered = resolve;
  });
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
    answered();
  });
  // Boxed: an async function would otherwise wait for the answer before the test navigates.
  return { firstAnswer };
}

/**
 * Stops intercepting once every request already being answered has its answer. `unrouteAll` alone
 * does not: with no route left, Playwright stops intercepting as soon as the first of the answers
 * in flight is done, and the others fail with "Route is already handled!". A route that matches
 * nothing, added while `unrouteAll` waits, keeps interception on until they are all done.
 */
async function drainRoutes(page: Page): Promise<void> {
  const matchesNothing = (): boolean => false;
  const drained = page.unrouteAll({ behavior: 'wait' });
  await page.route(matchesNothing, (route) => route.fallback());
  await drained;
  await page.unroute(matchesNothing);
}

/** Drain every intercepted request before Chromium aborts requests at the offline boundary. */
async function goOfflineAfterRoutes(
  page: Page,
  context: BrowserContext,
  pageErrors: Parameters<typeof goOffline>[1],
): Promise<void> {
  await drainRoutes(page);
  await goOffline(context, pageErrors);
}

test('the offline boundary waits for a later provider answer', async ({
  page,
  context,
  pageErrors,
}) => {
  await page.goto(`${E2E_SHOWCASE_URL}/agents`);
  let requestCount = 0;
  let releaseSecond!: () => void;
  let secondStarted!: () => void;
  const secondGate = new Promise<void>((resolve) => {
    releaseSecond = resolve;
  });
  const started = new Promise<void>((resolve) => {
    secondStarted = resolve;
  });
  let secondFulfilled = false;

  await page.route(
    (url) => url.pathname === '/host/providers' && url.searchParams.has('route-fence'),
    async (route) => {
      const response = await route.fetch();
      requestCount += 1;
      const second = requestCount === 2;
      if (second) {
        secondStarted();
        await secondGate;
      }
      await route.fulfill({ response });
      if (second) secondFulfilled = true;
    },
  );

  try {
    await page.evaluate(async () => {
      await fetch('/host/providers?route-fence=1');
    });
    const secondRequest = page.evaluate(async () => {
      await fetch('/host/providers?route-fence=1');
    });
    await started;
    const goingOffline = goOfflineAfterRoutes(page, context, pageErrors);
    expect(await page.evaluate(() => navigator.onLine)).toBe(true);
    expect(secondFulfilled).toBe(false);
    releaseSecond();
    await goingOffline;
    await secondRequest;
    expect(secondFulfilled).toBe(true);
  } finally {
    releaseSecond();
    await context.setOffline(false);
    if (!page.isClosed()) await drainRoutes(page);
  }
});

test('draining routes lets a slower answer finish after a quicker one', async ({ page }) => {
  await page.goto(`${E2E_SHOWCASE_URL}/agents`);
  const gates = { quick: Promise.withResolvers<void>(), slow: Promise.withResolvers<void>() };
  const started = { quick: Promise.withResolvers<void>(), slow: Promise.withResolvers<void>() };
  for (const name of ['quick', 'slow'] as const) {
    await page.route(
      (url) => url.searchParams.get('drain') === name,
      async (route) => {
        started[name].resolve();
        await gates[name].promise;
        await route.fulfill({ body: name });
      },
    );
  }
  const answer = (name: string): Promise<string> =>
    page.evaluate(async (drain) => {
      const response = await fetch(`/host/providers?drain=${drain}`);
      return response.text();
    }, name);

  try {
    const answers = { quick: answer('quick'), slow: answer('slow') };
    await Promise.all([started.quick.promise, started.slow.promise]);
    const drained = drainRoutes(page);
    gates.quick.resolve();
    expect(await answers.quick).toBe('quick');
    // A round trip to the browser: whatever the quick answer set off has reached it by now.
    await page.evaluate(() => navigator.onLine);
    gates.slow.resolve();
    expect(await answers.slow).toBe('slow');
    await drained;
  } finally {
    gates.quick.resolve();
    gates.slow.resolve();
  }
});

for (const { path, line } of [
  { path: '/reviews', line: '.ib-review-row__from' },
  { path: '/hooks', line: '.ib-hooks__line' },
] as const) {
  test(`${path} keeps each fact after the first in one piece where its line wraps`, async ({
    page,
  }) => {
    await resizeAndSettle(page, { width: 768, height: 900 });
    await page.goto(`${E2E_SHOWCASE_URL}${path}`);
    await expect(page.locator(line).first()).toBeVisible();
    const read = await page.locator(line).evaluateAll((lines) => {
      const linesOf = (element: Element): number => {
        const range = document.createRange();
        range.selectNodeContents(element);
        return new Set([...range.getClientRects()].map((box) => Math.round(box.top))).size;
      };
      return {
        wrapped: lines.filter((element) => linesOf(element) > 1).length,
        broken: lines.flatMap((element) =>
          [...element.querySelectorAll('.ib-row-facts__fact:not(:first-child)')]
            .filter((fact) => linesOf(fact) > 1)
            .map((fact) => fact.textContent),
        ),
      };
    });
    expect(read.wrapped, 'a line wraps at this width, or the check sees nothing').toBeGreaterThan(
      0,
    );
    expect(read.broken).toEqual([]);
  });
}

/** The phone list must keep its readable facts inside their row. */
async function agentPhoneInkBounds(page: Page, ids: readonly string[]) {
  return page.locator('[data-agent]').evaluateAll(
    (rows, expectedIds) =>
      rows
        .filter((row) => expectedIds.includes(row.getAttribute('data-agent') ?? ''))
        .map((row) => {
          const bounds = row.getBoundingClientRect();
          const read = (selector: string) => {
            const element = row.querySelector<HTMLElement>(selector);
            const box = element?.getBoundingClientRect();
            return {
              text: element?.innerText.trim() ?? '',
              scrollWidth: element?.scrollWidth ?? 0,
              clientWidth: element?.clientWidth ?? 0,
              left: box?.left ?? 0,
              right: box?.right ?? 0,
            };
          };
          return {
            id: row.getAttribute('data-agent'),
            bounds: { left: bounds.left, right: bounds.right },
            name: read('.ib-agent-name'),
            count: read('[data-testid="agent-chat-count"]'),
          };
        }),
    ids,
  );
}

const ORDERS = ['4471', '4472', '4480', '4493', '4501'] as const;

/** Twenty-five approvals decided over the last day, latest first, as `bureau.reviews.list` gives them. */
function decidedApprovals(now: number): Record<string, unknown>[] {
  return Array.from({ length: 25 }, (_, index) => {
    const decidedAt = now - (index + 1) * 47 * 60_000;
    const denied = index % 4 === 1;
    const order = ORDERS[index % ORDERS.length] ?? '4471';
    return {
      source: 'bureau',
      kind: 'tool-approval',
      id: `design-decided-${String(index)}`,
      runId: `design-run-${String(index)}`,
      sessionId: `design-session-${String(index)}`,
      agentName: 'demo:tool-runner',
      requestedAt: decidedAt - 90_000,
      ageMilliseconds: now - decidedAt + 90_000,
      status: denied ? 'denied' : 'approved',
      round: 0,
      approval: {
        callId: `design-call-${String(index)}`,
        toolName: 'demo:issue-refund',
        arguments: { orderId: `order-${order}`, cents: 4200 + index * 100 },
        action: { type: 'approval', risk: 'medium', operation: { kind: 'other' } },
      },
      resolution: {
        decision: denied ? 'deny' : 'approve',
        decidedBy: 'anonymous:local',
        decidedAt,
        decisionSurface: 'reviews',
      },
    };
  });
}

test('the Agents page scrolls whole groups and fits a short search result', async ({ page }) => {
  await resizeAndSettle(page, { width: 1280, height: 900 });
  await page.goto(`${E2E_SHOWCASE_URL}/agents`);
  const groups = [page.getByTestId('agents-available'), page.getByTestId('agents-unavailable')];
  for (const group of groups) {
    await expect(group.locator('[data-agent]').last()).toBeVisible();
    expect(
      await group.evaluate((element) => element.scrollHeight - element.clientHeight),
    ).toBeLessThanOrEqual(1);
  }

  await page.getByRole('searchbox', { name: AGENTS_COPY.searchLabel }).fill('Tool runner');
  for (const group of groups) {
    const row = group.locator('[data-agent]');
    await expect(row).toHaveCount(1);
    const remaining = await row.evaluate((element) => {
      const card = element.closest('[data-testid^="agents-"]');
      if (card === null) throw new Error('Missing the result group');
      const bounds = element.getBoundingClientRect();
      return (card.getBoundingClientRect().bottom - bounds.bottom) / bounds.height;
    });
    expect(remaining).toBeGreaterThanOrEqual(0);
    expect(remaining).toBeLessThan(1);
  }
});

test('[agents-row-actions-witness] /agents shows the ready file-agent action slot and provider reason', async ({
  page,
}) => {
  await resizeAndSettle(page, { width: 1280, height: 900 });
  await showFileBackedToolRunner(page);

  try {
    await page.goto(`${E2E_SHOWCASE_URL}/agents`);
    const available = page.getByTestId('agents-available');
    await expect(available).toBeVisible();
    const toolRunner = available.locator('[data-agent="tool-runner"]');
    const actions = toolRunner.locator('.ib-agent-row__actions');
    await expect(toolRunner).toBeVisible();
    const actionIds = await actions
      .locator('[data-testid]')
      .evaluateAll((elements) => elements.map((element) => element.getAttribute('data-testid')));
    expect(actionIds).toEqual(['agent-memory', 'agent-new-chat', 'agent-edit']);

    const memory = toolRunner.getByTestId('agent-memory');
    const blockedChat = toolRunner.getByTestId('agent-new-chat');
    const edit = toolRunner.getByTestId('agent-edit');
    await expect(memory).toHaveAccessibleName('Memory of Tool runner');
    await expect(blockedChat).toHaveAccessibleName('New chat with Tool runner');
    await expect(edit).toHaveAccessibleName('Edit Tool runner');
    await expect(blockedChat).toHaveAttribute('aria-disabled', 'true');
    await expect(toolRunner.locator('#tool-runner-new-chat-reason')).toHaveText(
      AGENTS_COPY.row.connectToChat,
    );
    await expect(blockedChat).toHaveAttribute(
      'aria-describedby',
      expect.stringContaining('tool-runner-new-chat-reason'),
    );
    for (const action of [memory, blockedChat, edit]) {
      await expect(action).not.toHaveAttribute('title');
      await expect(action.locator('xpath=..')).toHaveClass(/cinder-tooltip-wrapper/);
    }

    await blockedChat.locator('xpath=..').hover();
    await expect(page.getByRole('tooltip', { name: AGENTS_COPY.row.connectToChat })).toBeVisible();

    await captureForDesignReview(page, {
      route: '/agents',
      state: 'ready file-backed Tool runner actions and provider reason',
      source: SOURCE,
    });
  } finally {
    if (!page.isClosed()) await drainRoutes(page);
  }
});

for (const width of [1280, 375] as const) {
  test(`[agents-offline-actions-witness] /agents holds mutations but keeps reads at ${width}px`, async ({
    page,
    context,
    pageErrors,
  }) => {
    await resizeAndSettle(page, { width, height: 900 });
    await showFileBackedToolRunner(page);
    const { firstAnswer: providersAnswered } = await connectProvider(page);
    // Show the first retry consistently while the browser is offline and the list stays usable.
    await page.clock.install({ time: SAMPLE_NOW_MILLISECONDS - 1_000 });
    await page.clock.pauseAt(SAMPLE_NOW);

    try {
      await page.goto(`${E2E_SHOWCASE_URL}/agents`);
      const newAgent = page.getByRole('link', { name: AGENT_EDITOR_COPY.newAction, exact: true });
      const toolRunner = page.locator('[data-agent="tool-runner"]');
      await expect(newAgent).toBeEnabled();
      await expect(toolRunner).toBeVisible();
      const initialRows = await page
        .locator('[data-agent]')
        .evaluateAll((rows) => rows.map((row) => row.getAttribute('data-agent')).filter(Boolean));
      const otherRetainedId = initialRows.find((id) => id !== 'tool-runner');
      if (otherRetainedId === undefined)
        throw new Error('The offline Agents witness needs a second retained row to filter.');
      const otherRetainedRow = page.locator(`[data-agent="${otherRetainedId}"]`);

      const desktopActions = width >= 640;
      const memory = toolRunner.getByTestId('agent-memory');
      const newChat = toolRunner.getByTestId('agent-new-chat');
      const edit = toolRunner.getByTestId('agent-edit');
      if (desktopActions) {
        await expect(memory).toBeEnabled();
        await expect(newChat).toBeEnabled();
        await expect(edit).toBeEnabled();
      } else {
        await expect(memory).toHaveCount(0);
        await expect(newChat).toHaveCount(0);
        await expect(edit).toHaveCount(0);
      }

      await providersAnswered;
      await goOfflineAfterRoutes(page, context, pageErrors);
      await page.evaluate(() => window.dispatchEvent(new Event('offline')));
      await expect(page.getByRole('region', { name: 'Connection problem' })).toBeVisible();
      await expect(newAgent).toHaveAttribute('aria-disabled', 'true');
      await expect(newAgent).toHaveAttribute('aria-describedby', /.+/);
      const reasonId = await newAgent.getAttribute('aria-describedby');
      if (reasonId === null) throw new Error('The held New agent action must describe its reason.');
      await expect(page.locator(`#${reasonId}`)).toHaveText(CONNECTION_COPY.changesOff);

      // Both pointer and keyboard leave a held create action on the readable list.
      const bounds = await newAgent.boundingBox();
      if (bounds === null) throw new Error('The held New agent action must have a pointer target.');
      await page.mouse.click(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
      await expect(page).toHaveURL(/\/agents$/);
      await newAgent.focus();
      await page.keyboard.press('Enter');
      await expect(page).toHaveURL(/\/agents$/);

      if (desktopActions) {
        for (const action of [memory, newChat]) {
          await expect(action).toHaveAttribute('aria-disabled', 'true');
          await expect(action).toHaveAttribute('aria-describedby', /.+/);
        }
        await expect(edit).not.toHaveAttribute('aria-disabled', 'true');
        await expect(edit).toHaveAttribute('href', '/agents/tool-runner/edit');
      }

      if (desktopActions) {
        // The already-loaded list remains locally filterable while the host is unreachable; this
        // reads retained data instead of asking an uncached route chunk to load offline.
        const search = page.getByRole('searchbox', { name: AGENTS_COPY.searchLabel, exact: true });
        await search.fill('tool');
        await expect(toolRunner).toBeVisible();
        await expect(otherRetainedRow).toHaveCount(0);
        await search.fill('');
        await expect(search).toHaveValue('');
        await expect(otherRetainedRow).toBeVisible();
      }

      const expectFirstRetry = async (shown: Page): Promise<void> => {
        await expect(shown.getByRole('region', { name: 'Connection problem' })).toContainText(
          'Retrying in 1 s.',
        );
      };
      await expectFirstRetry(page);
      await captureForDesignReview(page, {
        route: '/agents',
        state: `offline actions held at ${width}px`,
        source: SOURCE,
        ready: expectFirstRetry,
      });

      await showFileBackedToolRunner(page);
      await connectProvider(page);
      await context.setOffline(false);
      await page.clock.resume();
      // Keep the mounted list alive while recovery refetches retained queries.
      await expect(page.getByRole('region', { name: 'Connection problem' })).toBeHidden();
      await expect(newAgent).not.toHaveAttribute('aria-disabled', 'true');
      if (desktopActions) {
        await expect(memory).not.toHaveAttribute('aria-disabled', 'true');
        await expect(newChat).not.toHaveAttribute('aria-disabled', 'true');
      }
    } finally {
      await context.setOffline(false);
      if (!page.isClosed()) await drainRoutes(page);
    }
  });
}

for (const width of [320, 375] as const) {
  test(`[agents-phone-meta-witness] /agents keeps readable facts inside their rows, and no IDs, at ${width}px online and offline`, async ({
    page,
    context,
    pageErrors,
  }) => {
    const ids = ['tool-runner', 'request-human-input'] as const;
    await resizeAndSettle(page, { width, height: 900 });
    await page.goto(`${E2E_SHOWCASE_URL}/agents`);
    for (const id of ids) await expect(page.locator(`[data-agent="${id}"]`)).toBeVisible();

    const assertInkBounds = async () => {
      const rows = await agentPhoneInkBounds(page, ids);
      expect(rows).toHaveLength(ids.length);
      for (const row of rows) {
        for (const fact of [row.name, row.count]) {
          expect(fact.text).not.toBe('');
          expect(fact.left).toBeGreaterThanOrEqual(row.bounds.left);
          expect(fact.right).toBeLessThanOrEqual(row.bounds.right);
        }
      }
    };

    await assertInkBounds();
    await expect(page.locator('[data-agent]').getByTestId('agent-identifier')).toHaveCount(0);
    await captureForDesignReview(page, {
      route: '/agents',
      state: `phone metadata fits at ${width}px`,
      source: SOURCE,
    });
    await goOffline(context, pageErrors);
    try {
      await page.evaluate(() => window.dispatchEvent(new Event('offline')));
      await expect(page.getByRole('region', { name: 'Connection problem' })).toBeVisible();
      await assertInkBounds();
    } finally {
      await context.setOffline(false);
    }
  });
}

for (const width of [1280, 375] as const) {
  test.describe(`Agents loading at ${width}px`, () => {
    test.use({ hasTouch: width < 640, isMobile: width < 640 });
    test(`[agents-loading-witness] /agents reveals Status controls with its four rows at ${width}px`, async ({
      page,
    }) => {
      await resizeAndSettle(page, { width, height: 900 });
      await page.clock.install({ time: SAMPLE_NOW_MILLISECONDS - 1_000 });
      await page.clock.pauseAt(SAMPLE_NOW);
      const pending = Promise.withResolvers<void>();
      let requests = 0;
      await page.route('**/jsonrpc', async (route) => {
        if (route.request().postDataJSON()?.method !== AGENTS_LIST_METHOD) {
          await route.fallback();
          return;
        }
        requests += 1;
        await pending.promise;
        await route.fallback();
      });

      try {
        await page.goto(`${E2E_SHOWCASE_URL}/agents`);
        await expect(page.getByRole('heading', { level: 1, name: 'Agents' })).toBeVisible();
        await expect(page.getByRole('link', { name: 'New agent', exact: true })).toBeEnabled();
        await expect.poll(() => requests).toBe(1);
        await nextFrame(page);

        const loading = page.getByTestId('agents-list-loading');
        const list = loading.locator('.cinder-skeleton-group[data-cinder-variant="list"]');
        await page.clock.runFor(299);
        await expect(loading).toHaveCount(0);

        await page.clock.runFor(1);
        await expect(list.locator('.cinder-skeleton-row')).not.toHaveCount(0);
        await expect(list.locator('.cinder-skeleton-row-status')).not.toHaveCount(0);
        await expect(list.locator('.cinder-skeleton-title-bar')).not.toHaveCount(0);
        await expect(list.locator('.cinder-skeleton-meta-bar')).not.toHaveCount(0);
        await expect(list.locator('.cinder-skeleton-row-time')).not.toHaveCount(0);
        if (width >= 640) {
          await expect(loading.locator('[data-cinder-count-pending]')).toHaveCount(2);
          for (const name of ['All', 'Available']) {
            await expect(
              loading.getByRole('radio', { name: new RegExp(`^${name}\\s*,\\s*loading$`) }),
            ).toBeVisible();
          }
        } else {
          const status = loading.getByRole('combobox', { name: 'Status', exact: true });
          await expect(status).toContainText('All –');
          const geometry = await loading.evaluate((element) => {
            const control = element.querySelector('[role="combobox"]')!;
            const controls = control.getBoundingClientRect();
            const x = controls.left + controls.width / 2;
            const y = controls.top + controls.height / 2;
            const listBounds = element
              .querySelector('.cinder-skeleton-group[data-cinder-variant="list"]')!
              .getBoundingClientRect();
            return {
              reachesTouchArea: [-21.5, 21.5].every((offset) =>
                control.contains(document.elementFromPoint(x, y + offset)),
              ),
              gap: listBounds.top - controls.bottom,
            };
          });
          expect(geometry.reachesTouchArea).toBe(true);
          expect(geometry.gap).toBeGreaterThanOrEqual(12);
        }
        await captureForDesignReview(page, {
          route: '/agents',
          state: 'list loading',
          source: SOURCE,
        });

        await page.clock.runFor(9_699);
        const slow = page
          .locator('.cinder-skeleton-group[data-cinder-variant="custom"]')
          .filter({ has: loading })
          .locator(':scope > .cinder-skeleton-status');
        await expect(slow.getByRole('button', { name: 'Cancel', exact: true })).toHaveCount(0);
        await page.clock.runFor(1);
        await expect(slow.getByText(AGENTS_COPY.stillLoading, { exact: true })).toBeVisible();
        await expect(slow.getByRole('button', { name: 'Cancel', exact: true })).toBeEnabled();
        await captureForDesignReview(page, {
          route: '/agents',
          state: 'list still loading',
          source: SOURCE,
        });
      } finally {
        pending.resolve();
        await drainRoutes(page);
      }
    });
  });
}

for (const width of [375, 1280]) {
  test(`/agents/:agent/access and /agents/:agent/settings show agent limit controls at ${width} pixels`, async ({
    page,
    request,
  }) => {
    const id = `e2e-agent-limits-${String(width)}`;
    const fits = () =>
      page
        .locator('main.weft-shell-outlet')
        .evaluate((outlet) => outlet.scrollWidth <= outlet.clientWidth);
    await resizeAndSettle(page, { width, height: 900 });
    try {
      await createAgentFile(request, id, {
        name: 'Refund helper',
        limits: { steps: 20, cost: { run: 7, chat: 21, warn: [0.5] } },
      });

      await page.goto(`/agents/${id}/access`);
      const access = page.getByTestId('agent-access-spend');
      await expect(
        access.getByRole('spinbutton', { name: AGENT_PAGE_COPY.access.spendLabel }),
      ).toHaveValue('21');
      await expect(
        access.getByRole('spinbutton', { name: AGENT_PAGE_COPY.access.spendRunLabel }),
      ).toHaveValue('7');
      await expect(access.getByText(AGENT_PAGE_COPY.access.spendUnit, { exact: true })).toHaveCount(
        2,
      );
      await expect(
        access.getByText(AGENT_PAGE_COPY.access.spendNote, { exact: true }),
      ).toBeVisible();
      expect(await fits()).toBe(true);
      await captureForDesignReview(page, {
        route: '/agents/:agent/access',
        state: 'run and chat spend limits',
        source: SOURCE,
      });

      await stabilizeAgentVersions(page, id);
      await page.goto(`/agents/${id}/settings`);
      await expect(page.getByRole('spinbutton', { name: settingsCopy.stepLimitLabel })).toHaveValue(
        '20',
      );
      await expect(page.getByText(settingsCopy.stepLimitNote, { exact: true })).toBeVisible();
      expect(await fits()).toBe(true);
      await captureForDesignReview(page, {
        route: '/agents/:agent/settings',
        state: 'step limit',
        source: SOURCE,
      });
    } finally {
      await removeAgent(request, id);
    }
  });
}

for (const width of REVIEW_STATUS_WIDTHS) {
  test.describe(`/agents design states at ${width} pixels`, () => {
    test(`/agents/:agent/hooks keeps its loaded result and holds Edit after a refresh fails at ${width} pixels`, async ({
      page,
      request,
    }) => {
      test.skip(width !== 1280, 'The phone tab select has its own compact interaction witness.');
      await resizeAndSettle(page, { width, height: 900 });
      const agentId = uniqueLabel('stale-hooks-agent').replaceAll(' ', '-');
      let hookId: string | undefined;
      try {
        await createAgentFile(request, agentId, { name: 'Stale Hooks agent' });
        hookId = (
          (await bureauCall(request, 'bureau.hooks.create', {
            name: 'Stale Hooks witness',
            events: ['review.requested'],
            scope: { kind: 'agent', id: agentId },
            action: { type: 'notify' },
          })) as { id: string }
        ).id;
        await page.goto(`/agents/${agentId}/hooks`);
        const hooks = page.getByTestId('agent-hooks');
        await expect(hooks).toBeVisible();
        const edit = page.getByRole('link', { name: 'Edit' });
        await expect(edit).toBeVisible();
        await expect(edit).not.toHaveAttribute('aria-disabled', 'true');
        const retained = hooks.locator(`[data-hook="${hookId}"]`);
        await expect(retained).toBeVisible();

        await standIn(page, 'bureau.hooks.list', async (route, call) => {
          await route.fulfill({
            json: {
              jsonrpc: '2.0',
              id: call.id,
              error: {
                code: -32000,
                message: 'Hooks read failed.',
                data: { httpStatus: 500, weftCode: 'EngineFailure' },
              },
            },
          });
        });
        await page.getByRole('tab', { name: 'Instructions' }).click();
        await page.getByRole('tab', { name: /^Hooks/ }).click();

        await expect(page.getByTestId('agent-tab-stale')).toBeVisible();
        await expect(hooks).toBeVisible();
        await expect(retained).toBeVisible();
        await expect(edit).toHaveAttribute('aria-disabled', 'true');
        await captureForDesignReview(page, {
          route: '/agents/:agent/hooks',
          state: 'stale Hooks retained, Edit held',
          source: SOURCE,
        });
      } finally {
        if (hookId !== undefined) await bureauCall(request, 'bureau.hooks.delete', { hookId });
        await removeAgent(request, agentId);
      }
    });

    test(`/agents/:agent/edit, /agents/:agent/settings and /agents/:agent/access show shared agent delete states at ${width} pixels`, async ({
      page,
      request,
    }) => {
      await resizeAndSettle(page, { width, height: 900 });
      const id = `e2e-design-shared-delete-${String(width)}`;
      const workflow = `${id}-dependent`;
      const workflowTitle = 'Shared delete dependent';
      const threadId = newThreadId(id);
      threads.push(threadId);
      let release: () => void = () => undefined;
      const held = new Promise<void>((resolve) => (release = resolve));
      try {
        await createAgentFile(request, id, { name: 'Shared delete agent' });
        await createWorkflowFile(request, workflow, {
          title: workflowTitle,
          steps: [
            { kind: 'activity', handler: 'agent', input: { agent: id, message: 'Review it' } },
          ],
        });
        await runToEnd(request, id, threadId, 'Keep this chat');

        await page.goto(`/agents/${id}/edit`);
        const openEdit = page.getByRole('button', { name: AGENT_EDITOR_COPY.deleteAction });
        await openEdit.click();
        const editDialog = page.getByRole('dialog', { name: 'Delete Shared delete agent?' });
        const editField = editDialog.getByLabel(`Type ${id} to confirm`);
        const cancel = editDialog.getByRole('button', { name: 'Cancel', exact: true });
        const confirm = editDialog.getByRole('button', {
          name: AGENT_EDITOR_COPY.deleteDialog.confirm,
          exact: true,
        });
        await expect(cancel).toBeFocused();
        await expect(editField).toHaveValue('');
        await page.keyboard.press('Escape');
        await expect(editDialog).not.toBeVisible();
        await openEdit.click();
        await editField.fill(id);
        await cancel.click();
        await expect(editDialog).not.toBeVisible();
        await openEdit.click();
        await expect(cancel).toBeFocused();
        await expect(editField).toHaveValue('');
        await expect(editDialog).toContainText('Its 1 chat stays, read-only.');
        await expect(editDialog).toContainText(`1 workflow (${workflowTitle})`);
        if (width === 375) {
          const { danger, safe } = await readBoxes(page, { danger: confirm, safe: cancel });
          expect(danger.y + danger.height).toBeLessThan(safe.y);
          expect(danger.x).toBeCloseTo(safe.x, 0);
          expect(danger.width).toBeCloseTo(safe.width, 0);
        }
        await captureForDesignReview(page, {
          route: '/agents/:agent/edit',
          state: 'shared agent delete open',
          source: SOURCE,
        });
        await editField.fill(id);
        await captureForDesignReview(page, {
          route: '/agents/:agent/edit',
          state: 'shared agent delete typed confirmed',
          source: SOURCE,
        });

        await standIn(page, 'bureau.agents.definitions.delete', async (route, call) => {
          await held;
          await route.fulfill({
            json: {
              jsonrpc: '2.0',
              id: call.id,
              error: {
                code: -32000,
                message: 'The disk is full.',
                data: { httpStatus: 500, weftCode: 'EngineFailure' },
              },
            },
          });
        });
        await editDialog
          .getByRole('button', { name: AGENT_EDITOR_COPY.deleteDialog.confirm })
          .click();
        await expect(editDialog.getByRole('button', { name: 'Deleting…' })).toBeVisible();
        await captureForDesignReview(page, {
          route: '/agents/:agent/edit',
          state: 'shared agent delete held',
          source: SOURCE,
        });
        release();
        await expect(editDialog.getByRole('alert')).toContainText('The disk is full.');
        await captureForDesignReview(page, {
          route: '/agents/:agent/edit',
          state: 'shared agent delete error',
          source: SOURCE,
        });
        await drainRoutes(page);

        await stabilizeAgentVersions(page, id);
        await page.goto(`/agents/${id}/settings`);
        await page.getByRole('button', { name: settingsCopy.deleteAction }).click();
        const settingsDialog = page.getByRole('dialog', { name: 'Delete Shared delete agent?' });
        await expect(settingsDialog).toBeVisible();
        await expect(settingsDialog).toContainText('Its 1 chat stays, read-only.');
        await expect(settingsDialog).toContainText(`1 workflow (${workflowTitle})`);
        await settingsDialog.getByLabel(`Type ${id} to confirm`).fill(id);
        await captureForDesignReview(page, {
          route: '/agents/:agent/settings',
          state: 'shared agent delete typed confirmed',
          source: SOURCE,
        });

        await page.goto(`/agents/${id}/access`);
        // The Delete button is also absent while the next route loads. Wait for its actual tool
        // data before asserting the absence or taking the Access screenshot.
        const expectAccessWithoutDelete = async (shown: Page): Promise<void> => {
          const tools = shown.getByTestId('agent-access-table');
          await expect(tools.locator('[data-tool="bureau:assets-publish"]')).toBeVisible();
          await expect(shown.getByRole('button', { name: settingsCopy.deleteAction })).toHaveCount(
            0,
          );
        };
        await expectAccessWithoutDelete(page);
        await captureForDesignReview(page, {
          route: '/agents/:agent/access',
          state: 'shared agent delete absent',
          source: SOURCE,
          ready: expectAccessWithoutDelete,
        });
      } finally {
        release();
        await drainRoutes(page);
        await removeWorkflow(request, workflow);
        await removeAgent(request, id);
      }
    });

    test(`/agents/:agent/settings asks before Disable, offers Enable agent once disabled, and /chats/:chat of the agent is read-only, at ${width} pixels`, async ({
      page,
      request,
    }) => {
      await resizeAndSettle(page, { width, height: 900 });
      const threadId = newThreadId('design-disabled-agent');
      threads.push(threadId);
      await runToEnd(request, SINGLE_MODEL_AGENT_NAME, threadId, 'Which model is this?');
      try {
        await stabilizeChatWitness(page, threadId);
        await page.goto(`/agents/${SINGLE_MODEL_AGENT_NAME}/settings`);
        await page.getByRole('button', { name: settingsCopy.disable.action }).click();
        const question = page.getByRole('dialog');
        await expect(question).toBeVisible();
        await captureForDesignReview(page, {
          route: '/agents/:agent/settings',
          state: 'disable question',
          source: SOURCE,
          ready: async (shown) => {
            await expect(shown.getByRole('dialog')).toBeVisible();
            // Keep the Disable section in view behind the dialog at every capture width.
            await shown.locator('main.weft-shell-outlet').evaluate((outlet) => {
              outlet.scrollTo({ top: outlet.scrollHeight, behavior: 'instant' });
            });
          },
        });

        await question.getByRole('button', { name: settingsCopy.disable.dialog.confirm }).click();
        await expect(
          page.getByRole('button', { name: settingsCopy.disable.enable, exact: true }),
        ).toBeVisible();
        await captureForDesignReview(page, {
          route: '/agents/:agent/settings',
          state: 'disabled, with Enable agent',
          source: SOURCE,
        });

        await page.goto(`/chats/${encodeURIComponent(threadId)}`);
        // The composer says so in place (its live region repeats it for a screen reader).
        await expect(
          page
            .getByRole('group', { name: 'Composer unavailable' })
            .getByText(/is disabled, so this chat is read-only/),
        ).toBeVisible();
        await expect(
          page.locator('.chat-message-wrapper[data-role="user"] time').first(),
        ).toHaveAttribute('datetime', DESIGN_FIXTURE_CREATED_AT);
        await captureForDesignReview(page, {
          route: '/chats/:chat',
          state: 'its agent disabled, read-only composer',
          source: SOURCE,
        });
      } finally {
        await enableAgain(request, SINGLE_MODEL_AGENT_NAME);
      }
    });

    test(`/agents/:agent/memory shows Forgot with Undo, and a memory whose chat was deleted, at ${width} pixels`, async ({
      page,
      request,
    }) => {
      await resizeAndSettle(page, { width, height: 900 });
      const forgotten = uniqueLabel('Order 4471 arrived damaged');
      const forgotThread = newThreadId('design-forgot');
      threads.push(forgotThread);
      await runToEnd(request, TEXT_ECHO_AGENT_NAME, forgotThread, forgotten);
      const orphan = uniqueLabel('Prefers refunds to store credit');
      const deletedThread = newThreadId('design-deleted-source');
      threads.push(deletedThread);
      await runToEnd(request, TEXT_ECHO_AGENT_NAME, deletedThread, orphan);
      // The chat it came from was deleted: the Bureau answers it as one it does not hold.
      await standIn(page, 'bureau.contexts.get', async (route, call) => {
        if (call.params?.['contextId'] !== deletedThread) {
          await route.fallback();
          return;
        }
        await route.fulfill({
          json: {
            jsonrpc: '2.0',
            id: call.id,
            error: {
              code: -32000,
              message: `No context with id "${deletedThread}"`,
              data: { httpStatus: 404, weftCode: 'NotFound', resource: 'session' },
            },
          },
        });
      });

      await page.goto(`/agents/${TEXT_ECHO_AGENT_NAME}/memory`);
      const detail = page.getByRole('region', { name: MEMORY_COPY.detail.heading });
      const rowOf = (text: string) => page.locator('[data-memory]', { hasText: text });

      await rowOf(orphan).locator('.ib-memory__content').click();
      await expect(detail.locator('h2', { hasText: orphan })).toBeVisible();
      await expect(detail).toContainText(MEMORY_COPY.detail.cameFrom.deleted);
      await captureForDesignReview(page, {
        route: '/agents/:agent/memory',
        state: 'a memory whose chat was deleted',
        source: SOURCE,
      });

      await page.goto(`/agents/${TEXT_ECHO_AGENT_NAME}/memory`);
      await rowOf(forgotten).locator('.ib-memory__content').click();
      await expect(detail.locator('h2', { hasText: forgotten })).toBeVisible();
      await detail.getByRole('button', { name: MEMORY_COPY.forget.iconLabel }).click();
      const toast = page.locator('.cinder-toast[data-cinder-undo]');
      await expect(toast).toContainText('Forgot');
      await captureForDesignReview(page, {
        route: '/agents/:agent/memory',
        state: 'forgot, with Undo',
        source: SOURCE,
      });
      // Undo keeps it, while the toast is still up; the captures can outlast it, and then the
      // memory, which only this case stored, is simply forgotten.
      const undo = toast.getByRole('button', { name: 'Undo' });
      if (await undo.isVisible()) {
        await undo.click();
        // At a phone width the open memory fills the page, so the list is read on its own.
        await page.goto(`/agents/${TEXT_ECHO_AGENT_NAME}/memory`);
        await expect(rowOf(forgotten)).toHaveCount(1);
      }
    });

    test(`/agents/:agent/settings asks before Restore, at ${width} pixels`, async ({
      page,
      request,
    }) => {
      await resizeAndSettle(page, { width, height: 900 });
      const id = `e2e-design-restore-${String(width)}`;
      try {
        const created = await createAgentFile(request, id, {
          name: 'Refund helper',
          instructions: 'Answer refund questions.',
        });
        const before = await readAgent(request, id);
        const saved = await bureau(request, 'bureau.agents.definitions.update', {
          id,
          expectedHash: created.hash,
          definition: {
            ...before.definition,
            instructions: 'Answer refund questions.\nRefunds over $25 need approval.',
          },
        });
        expect(saved.fault).toBeUndefined();

        await stabilizeAgentVersions(page, id);
        await page.goto(`/agents/${id}/settings`);
        const versions = page.getByTestId('agent-versions');
        await expect(versions.locator('[data-revision]')).toHaveCount(2);
        await versions
          .getByRole('button', { name: AGENT_PAGE_COPY.versions.restoreLabel(1) })
          .click();
        await expect(page.getByRole('dialog', { name: 'Restore Version 1?' })).toBeVisible();
        await captureForDesignReview(page, {
          route: '/agents/:agent/settings',
          state: 'restore question',
          source: SOURCE,
        });
        let refuse = true;
        await standIn(page, 'bureau.agents.versions.restore', async (route, call) => {
          if (!refuse) {
            await route.fallback();
            return;
          }
          refuse = false;
          await route.fulfill({
            json: {
              jsonrpc: '2.0',
              id: call.id,
              error: {
                code: -32000,
                message: 'The model is unavailable.',
                data: { httpStatus: 422, weftCode: 'Unprocessable' },
              },
            },
          });
        });
        const dialog = page.getByRole('dialog', { name: 'Restore Version 1?' });
        const restore = dialog.getByRole('button', { name: 'Restore Version 1' });
        await restore.click();
        const failure = dialog.getByRole('alert');
        await expect(failure).toContainText('Nothing changed; Version 2 is still current.');
        await expect(restore).toBeEnabled();
        await captureForDesignReview(page, {
          route: '/agents/:agent/settings',
          state: 'restore failure',
          source: SOURCE,
        });
        await restore.click();
        await expect(dialog).toBeHidden();
        await expect(versions.locator('[data-revision]')).toHaveCount(3);
      } finally {
        await removeAgent(request, id);
      }
    });

    test(`/agents/:agent, /agents/:agent/access and /agents/:agent/instructions show the agent’s own skills in its header and on Access, and its reference documents, at ${width} pixels`, async ({
      page,
      request,
    }) => {
      await resizeAndSettle(page, { width, height: 900 });
      const id = `e2e-design-skills-${String(width)}`;
      const directory = await agentDirectory(request);
      const references = join(directory, 'references');
      await mkdir(references, { recursive: true });
      const policy = join(references, `refund-policy-${String(width)}.md`);
      await writeFile(policy, '# Refund policy\n\nRefunds over $25 need approval.\n');
      try {
        await createAgentFile(request, id, {
          name: 'Support lead',
          skills: [E2E_SKILLS.summarize.name],
          references: [`references/refund-policy-${String(width)}.md`],
        });

        await page.goto(`/agents/${id}/access`);
        await expect(page.getByTestId('agent-header')).toBeVisible();
        await expect(
          page
            .getByTestId('agent-access-skills')
            .locator(`[data-skill="${E2E_SKILLS.summarize.name}"] input[type="checkbox"]`),
        ).toBeChecked();
        await captureForDesignReview(page, {
          route: '/agents/:agent/access',
          state: 'its own skills',
          source: SOURCE,
        });

        await page.goto(`/agents/${id}/instructions`);
        await expect(page.getByTestId('agent-references')).toContainText('refund-policy');
        await captureForDesignReview(page, {
          route: '/agents/:agent/instructions',
          state: 'with reference documents',
          source: SOURCE,
        });
      } finally {
        await removeAgent(request, id);
        await rm(policy, { force: true });
      }
    });
  });

  test.describe(`/reviews design states at ${width} pixels`, () => {
    test.use({ hasTouch: width < 640, isMobile: width < 640 });

    test(`/reviews recovers 12 past decisions from an empty Waiting list at ${width} pixels`, async ({
      page,
    }) => {
      test.skip(width !== 1280 && width !== 375, 'This recovery witness covers desktop and phone.');
      await page.clock.setFixedTime(SAMPLE_NOW);
      await resizeAndSettle(page, { width, height: 900 });
      const now = await page.evaluate(() => Date.now());
      const pastDecisions = decidedApprovals(now).slice(0, 12);
      await standIn(page, 'bureau.reviews.list', async (route, call) => {
        await changedAnswer(route, (result) => {
          if (call.params?.['status'] === 'resolved') {
            result['reviews'] = pastDecisions;
            result['total'] = pastDecisions.length;
            result['nextPageToken'] = null;
            return;
          }
          result['reviews'] = [];
          result['total'] = 0;
          result['nextPageToken'] = null;
        });
      });

      try {
        await page.goto('/reviews');
        if (width < 640) {
          // At phone width FilterBar collapses the segments into its Status combobox; its current
          // value is the visible Waiting count until the recovery link opens Done.
          await expect(page.getByRole('combobox', { name: 'Status' })).toContainText('Waiting 0');
        } else {
          await expect(page.getByRole('radio', { name: /^Waiting\s*,\s*0$/ })).toBeVisible();
          await expect(page.getByRole('radio', { name: /^Done\s*,\s*12$/ })).toBeVisible();
        }
        // Capture the shared Waiting-empty state before the candidate-only recovery assertion, so
        // an absent link still leaves the comparable empty screen for the design review.
        await captureForDesignReview(page, {
          route: '/reviews',
          state: 'waiting empty, with past decisions',
          source: SOURCE,
        });

        const past = page.getByRole('link', { name: REVIEWS_COPY.pastDecisions, exact: true });
        await expect(past).toHaveAttribute('data-underline', 'hover');
        await expect(past).toHaveAttribute('data-variant', 'more');
        if (await page.evaluate(() => matchMedia('(hover: hover)').matches)) {
          await past.hover();
          await expect(past).toHaveCSS('text-decoration-line', 'underline');
        }
        if (await page.evaluate(() => matchMedia('(any-pointer: coarse)').matches)) {
          expect(await touchHeight(past)).toBeGreaterThanOrEqual(44);
          const target = await past.evaluate((element) => {
            const face = element.getBoundingClientRect();
            const hit = getComputedStyle(element, '::before');
            const extension = Number.parseFloat(hit.top);
            const x = face.left + face.width / 2;
            const y = face.top + extension + 1;
            return {
              extension,
              x,
              y,
              reachesLink: element.contains(document.elementFromPoint(x, y)),
            };
          });
          expect(target.extension).toBeLessThan(-1);
          expect(target.reachesLink).toBe(true);
          await page.touchscreen.tap(target.x, target.y);
        } else {
          await past.focus();
          await past.press('Enter');
        }
        await expect.poll(() => new URL(page.url()).searchParams.get('tab')).toBe('done');
        if (width < 640) {
          await expect(page.getByRole('combobox', { name: 'Status' })).toContainText('Done 12');
        } else {
          await expect(
            page.getByRole('radio', { name: /^Done\s*,\s*12$/, checked: true }),
          ).toBeVisible();
        }
        await expect(page.locator('[data-review-row]')).toHaveCount(12);
      } finally {
        await drainRoutes(page);
      }
    });

    test(`/reviews loads, and an approval resolved elsewhere leaves its row, then is Denied under Done, at ${width} pixels`, async ({
      page,
      request,
    }) => {
      await resizeAndSettle(page, { width, height: 900 });
      // Held until the capture is taken, so the list is still loading.
      let release: () => void = () => {};
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      await standIn(page, 'bureau.reviews.list', async (route) => {
        await held;
        await route.fallback();
      });
      await page.goto('/reviews');
      // The page draws its own loading (row 26a): its heading and segments at once, and three
      // placeholder rows in the list.
      await expect(
        page.getByRole('main').getByRole('heading', { name: REVIEWS_COPY.heading, level: 1 }),
      ).toBeVisible();
      await expect(page.locator('.cinder-list-detail__loading')).toBeVisible();
      await captureForDesignReview(page, {
        route: '/reviews',
        state: 'loading',
        source: SOURCE,
      });
      release();
      await drainRoutes(page);

      const threadId = newThreadId('design-resolved-elsewhere');
      threads.push(threadId);
      await runToEnd(request, 'demo:tool-runner', threadId, 'Refund order-1001');
      const review = await waitingReviewOf(request, threadId);
      // Another client denies it first, for real, so the Bureau no longer lists it, and the page's
      // decision is answered as one already resolved, as the Bureau answers it.
      await standIn(page, 'bureau.reviews.resolve', async (route, call) => {
        await bureauCall(request, 'bureau.reviews.resolve', {
          id: review.id,
          decision: 'deny',
          reason: 'Not this order',
        });
        await route.fulfill({
          json: {
            jsonrpc: '2.0',
            id: call.id,
            error: {
              code: -32000,
              message: 'Review is already resolved',
              data: {
                httpStatus: 409,
                weftCode: 'Conflict',
                reason: REVIEW_ALREADY_RESOLVED,
              },
            },
          },
        });
      });
      await page.goto(`/reviews?review=${encodeURIComponent(`bureau:${review.id}`)}`);
      const pane = page.locator('.ib-reviews__detail');
      await expect(pane).toContainText('Refund order order-1001');
      await approveReview(pane);
      await expect(page.getByTestId('review-gone')).toBeVisible();
      await expect(page.getByTestId('review-gone')).toContainText(
        REVIEWS_COPY.noLongerWaiting.message,
      );
      await expect(
        pane.getByRole('button', { name: REVIEWS_COPY.noLongerWaiting.next, exact: true }),
      ).toBeVisible();
      await captureForDesignReview(page, {
        route: '/reviews',
        state: 'resolved elsewhere, row leaving',
        source: SOURCE,
      });
      // After a moment the row leaves the list, and that is announced as a decision is (row 26h).
      await expect(page.locator(`[data-review-row="bureau:${review.id}"]`)).toHaveCount(0);
      await expect(page.getByTestId('reviews-announcement')).toContainText('Refund order');
      await captureForDesignReview(page, {
        route: '/reviews',
        state: 'resolved elsewhere, row left',
        source: SOURCE,
      });
      await drainRoutes(page);

      await stabilizeReviewWitness(page, review.id);
      await page.goto('/reviews?tab=done');
      await expect(page.locator(`[data-review-row="bureau:${review.id}"]`)).toContainText('Denied');
      await captureForDesignReview(page, {
        route: '/reviews',
        tab: 'done',
        state: 'a denied approval',
        source: SOURCE,
      });
    });

    test(`/reviews shows a workflow’s review with its step and message, and a Done list longer than a page, at ${width} pixels`, async ({
      page,
      pageErrors,
    }) => {
      pageErrors.expect({
        pattern: loggedFailedResponse(500, /\/jsonrpc/),
        reason: 'the test answers the workflow review’s decision with a 500, for its error toast',
      });
      await resizeAndSettle(page, { width, height: 900 });
      // The capture fixture fixes the browser's clock to the sample world. Use that clock rather
      // than the Node runner's real time, otherwise this review can land in the browser's future.
      const now = await page.evaluate(() => Date.now());
      const waitingAge = 25 * 60 * 60_000;
      const workflowReview = {
        source: 'engine',
        kind: 'engine-review',
        id: 'design-release-notes-review',
        runId: 'release-notes-7f3a',
        requestedAt: now - waitingAge,
        ageMilliseconds: waitingAge,
        status: 'pending',
        reviewType: 'content',
        reviewers: ['you'],
        allowPartial: false,
        workflowName: 'release-notes',
        step: 'Collect merged changes',
        message: 'Here is the draft. Approve it to publish, or send it back with a note.',
        artifact: {
          title: 'Release notes for 2.4',
          release: 'Release 2.4',
          summary: 'Refunds now ask for approval before money moves. Order lookups are faster.',
        },
      };
      await standIn(page, 'bureau.reviews.list', async (route, call) => {
        const resolved = call.params?.['status'] === 'resolved';
        await changedAnswer(route, (result) => {
          if (resolved) {
            // A first page of 25 of the 40 decided, the real ones first.
            const real = Array.isArray(result['reviews']) ? result['reviews'] : [];
            result['reviews'] = [...real, ...decidedApprovals(now)].slice(0, 25);
            result['total'] = 40;
            result['nextPageToken'] = 'design-next-page';
            return;
          }
          const reviews = Array.isArray(result['reviews']) ? result['reviews'] : [];
          result['reviews'] = [workflowReview, ...reviews];
          if (typeof result['total'] === 'number') result['total'] += 1;
        });
      });

      await page.goto(`/reviews?review=${encodeURIComponent(`engine:${workflowReview.id}`)}`);
      await expect(page.getByTestId('review-intro')).toHaveText(workflowReview.message);
      // The list row says the draft's title, as the pane's heading does (row 25o).
      await expect(
        page.getByRole('heading', { level: 2, name: 'Release notes for 2.4' }),
      ).toBeVisible();
      const draftFields = page.getByTestId('review-draft-fields');
      await expect(draftFields.getByText('Title', { exact: true })).toBeVisible();
      await expect(draftFields.getByText('Release notes for 2.4', { exact: true })).toBeVisible();
      await expect(draftFields.getByText('Release', { exact: true })).toBeVisible();
      await expect(draftFields.getByText('Release 2.4', { exact: true })).toBeVisible();
      await expect(draftFields.getByText('Summary', { exact: true })).toBeVisible();
      await expect(
        draftFields.getByText(
          'Refunds now ask for approval before money moves. Order lookups are faster.',
          { exact: true },
        ),
      ).toBeVisible();
      await expect(page.locator('.ib-review-detail__eyebrow')).toHaveText(
        'Review requested by a workflow',
      );
      await expect(page.getByTestId('review-source')).toContainText(
        'Asked by the Release notes workflow step Collect merged changes waiting 1 day',
      );
      // On a phone, Send back and Approve are in view above the tab bar before anything is
      // scrolled (row 25q).
      const approve = page.locator('.cinder-docked-action-bar').getByRole('button', {
        name: 'Approve',
      });
      await expect(approve).toBeInViewport();
      // Both edges read in one pass: the Approve button ends above where the tab bar starts.
      const overlap = await page.evaluate(() => {
        const tabs = document.querySelector('.weft-shell-tab-bar');
        const buttons = [...document.querySelectorAll('.cinder-docked-action-bar button')];
        const button = buttons.find((candidate) => candidate.textContent?.trim() === 'Approve');
        if (tabs === null || button === undefined || tabs.getBoundingClientRect().height === 0) {
          return 0;
        }
        return button.getBoundingClientRect().bottom - tabs.getBoundingClientRect().top;
      });
      expect(overlap).toBeLessThanOrEqual(0);
      await captureForDesignReview(page, {
        route: '/reviews',
        state: 'a workflow review',
        source: SOURCE,
      });

      // The decision fails: an error toast that stays until it is dismissed comes up while the
      // docked Send back and Approve are on screen, so the two are drawn together (design review 3).
      let failedDecisions = 0;
      await standIn(page, 'weft.reviews.decision.submit', async (route, call) => {
        if (call.params?.['reviewId'] !== workflowReview.id) {
          await route.fallback();
          return;
        }
        failedDecisions++;
        await route.fulfill({ status: 500, json: { error: 'The engine broke.' } });
      });
      await approve.click();
      const toast = page.locator('.cinder-toast').first();
      await expect(toast).toBeVisible();
      await toast.evaluate((element) =>
        Promise.all(
          element.getAnimations({ subtree: true }).map((animation) => animation.finished),
        ),
      );
      await captureForDesignReview(page, {
        route: '/reviews',
        state: 'a workflow review, with an error toast',
        source: SOURCE,
      });
      expect(failedDecisions).toBe(1);

      await page.goto('/reviews?tab=done');
      await expect(page.getByRole('button', { name: REVIEWS_COPY.loadMore })).toBeVisible();
      await captureForDesignReview(page, {
        route: '/reviews',
        tab: 'done',
        state: 'more than one page',
        source: SOURCE,
      });
    });
  });

  test.describe(`/reviews named approvals at ${width} pixels`, () => {
    test.use({ timezoneId: SAMPLE_TIME_ZONE });

    test(`/reviews captures named approvals under Today and Yesterday at ${width} pixels`, async ({
      page,
    }) => {
      await page.clock.setFixedTime(SAMPLE_NOW);
      await resizeAndSettle(page, { width, height: 900 });
      const now = await page.evaluate(() => Date.now());
      const today = now - 13 * 60_000;
      const yesterday = now - (23 * 60 + 41) * 60_000;
      const review = (
        id: string,
        toolName: string,
        orderId: string,
        cents: number,
        message: string,
        status: 'approved' | 'denied',
        decidedAt: number,
      ) => ({
        source: 'bureau',
        kind: 'tool-approval',
        id,
        runId: `${id}-run`,
        sessionId: `${id}-session`,
        agentName: 'demo:tool-runner',
        requestedAt: decidedAt - 60_000,
        ageMilliseconds: now - decidedAt + 60_000,
        status,
        round: 0,
        approval: {
          callId: `${id}-call`,
          toolName,
          arguments: { orderId, cents },
          action: { type: 'approval', message, risk: 'medium', operation: { kind: 'other' } },
        },
        resolution: {
          decision: status === 'approved' ? 'approve' : 'deny',
          decidedBy: 'anonymous:local',
          decidedAt,
          decisionSurface: 'reviews',
        },
      });
      const reviews = [
        review(
          'design-today-refund',
          'demo:issue-refund',
          '4472',
          1850,
          'Refund order 4472 for $18.50?',
          'approved',
          today,
        ),
        review(
          'design-yesterday-triage',
          'demo:triage-refunds',
          '4398',
          4200,
          'Triage refund request for order 4398?',
          'denied',
          yesterday,
        ),
      ];
      await standIn(page, 'bureau.reviews.list', async (route, call) => {
        await changedAnswer(route, (result) => {
          if (call.params?.['status'] === 'resolved') {
            result['reviews'] = reviews;
            result['total'] = reviews.length;
            result['nextPageToken'] = null;
          }
        });
      });
      await page.goto('/reviews?tab=done');
      const done = page.getByRole('main');
      await expect(done).toContainText('Today');
      await expect(done).toContainText('Yesterday');
      const todayRow = page.locator('[data-review-row="bureau:design-today-refund"]');
      const yesterdayRow = page.locator('[data-review-row="bureau:design-yesterday-triage"]');
      await expect(todayRow).toContainText('Refund order 4472 for $18.50?');
      await expect(todayRow).toContainText('Approved by you');
      await expect(todayRow).toContainText(/10:33\s*AM/);
      await expect(todayRow).toContainText('Tool runner');
      await expect(yesterdayRow).toContainText('Triage refund request for order 4398?');
      await expect(yesterdayRow).toContainText('Denied by you');
      await expect(yesterdayRow).toContainText(/11:05\s*AM/);
      await expect(yesterdayRow).toContainText('Tool runner');
      const viewportFits = await page
        .locator('main.weft-shell-outlet')
        .evaluate((outlet) => outlet.scrollWidth <= outlet.clientWidth);
      expect(viewportFits).toBe(true);
      const todayLayout = await todayRow.evaluate((row) => {
        const status = row.querySelector<HTMLElement>('.cinder-selectable-row__status');
        const title = row.querySelector<HTMLElement>('.cinder-selectable-row__title');
        const time = row.querySelector<HTMLElement>('.cinder-selectable-row__time');
        const description = row.querySelector<HTMLElement>('.cinder-selectable-row__description');
        if (!status || !title || !time || !description) {
          throw new Error('The review status row is incomplete.');
        }
        const box = (element: HTMLElement) => element.getBoundingClientRect();
        const statusBox = box(status);
        const titleBox = box(title);
        return {
          rowFits: row.scrollWidth <= row.clientWidth,
          status: statusBox,
          title: titleBox,
          titleText: title.textContent,
          titleFits: title.scrollWidth <= title.clientWidth,
          time: box(time),
          description: box(description),
          compact: Math.abs(statusBox.left - titleBox.left) < 1,
        };
      });
      expect(todayLayout.rowFits).toBe(true);
      expect(todayLayout.titleText?.trim()).toBe('Refund order 4472 for $18.50?');
      expect(todayLayout.titleFits).toBe(true);
      if (!todayLayout.compact) {
        expect(todayLayout.status.left).toBeLessThan(todayLayout.title.left);
        expect(todayLayout.time.right).toBeGreaterThan(todayLayout.title.right);
        expect(todayLayout.description.top).toBeGreaterThanOrEqual(todayLayout.title.bottom);
      } else {
        expect(todayLayout.title.top).toBeLessThanOrEqual(todayLayout.status.top);
        expect(todayLayout.status.top).toBeGreaterThanOrEqual(todayLayout.title.bottom - 1);
        if (todayLayout.description.top >= todayLayout.status.bottom) {
          // A phone gives the status word a line of its own under the title, so the description
          // reads across the row's full width beneath it (SelectableRow stacked default).
          expect(todayLayout.status.left).toBeCloseTo(todayLayout.description.left, 0);
        } else {
          // A narrow pane on a wider screen keeps the description beside the status word.
          expect(todayLayout.status.left).toBeLessThan(todayLayout.description.left);
        }
      }
      if (todayLayout.compact) {
        const agentPaintsWithinRow = await todayRow.evaluate((row) => {
          const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
          let node: Text | null = walker.nextNode() as Text | null;
          while (node !== null && !node.textContent?.includes('Tool runner')) {
            node = walker.nextNode() as Text | null;
          }
          if (node === null) throw new Error('Tool runner is missing from the review row.');
          const start = node.textContent.indexOf('Tool runner');
          const range = document.createRange();
          range.setStart(node, start);
          range.setEnd(node, start + 'Tool runner'.length);
          const rect = range.getBoundingClientRect();
          const rowRect = row.getBoundingClientRect();
          return rect.width > 0 && rect.left >= rowRect.left && rect.right <= rowRect.right;
        });
        expect(agentPaintsWithinRow).toBe(true);
      }
      await captureForDesignReview(page, {
        route: '/reviews',
        tab: 'done',
        state: 'status hierarchy, named approvals by day',
        source: SOURCE,
      });
    });
  });
}

async function expectSavedSummaryOnOneLine(actions: Locator): Promise<void> {
  const savedCopy = editorCopy.edit.saved(1);
  const status = actions.getByTestId('agent-save-status');
  await expect(status).toHaveText(savedCopy);
  const textLayout = await status.evaluate((element, copy) => {
    const text = Array.from(element.childNodes).find(
      (node) => node.nodeType === Node.TEXT_NODE && node.textContent?.includes(copy),
    );
    const icon = element.querySelector('svg');
    if (text === undefined || icon === null) throw new Error('The saved status is incomplete.');
    const textRange = document.createRange();
    textRange.selectNodeContents(text);
    const textBox = textRange.getBoundingClientRect();
    const iconBox = icon.getBoundingClientRect();
    return {
      lines: Array.from(textRange.getClientRects()).filter((rect) => rect.width > 0).length,
      width: textBox.width,
      availableWidth: element.getBoundingClientRect().width,
      iconBesideText:
        iconBox.right <= textBox.left &&
        Math.abs((iconBox.top + iconBox.bottom - textBox.top - textBox.bottom) / 2) <= 2,
    };
  }, savedCopy);
  expect(textLayout.lines).toBe(1);
  expect(textLayout.width).toBeLessThanOrEqual(textLayout.availableWidth);
  expect(textLayout.iconBesideText).toBe(true);
}

test.describe('Agent shared FormActions', () => {
  for (const width of WIDTHS) {
    test(`/agents/:agent/edit captures a saved agent's shared FormActions at ${width} pixels`, async ({
      page,
      request,
    }) => {
      await resizeAndSettle(page, { width, height: 900 });
      const id = `e2e-design-shared-actions-${String(width)}`;
      try {
        await createAgentFile(request, id, {
          name: 'Shared actions agent',
          instructions: 'Answer the question.',
        });
        await page.goto(`/agents/${id}/edit`);
        const form = page.getByRole('form', { name: editorCopy.formLabel });
        const actions = form.getByRole('group', { name: 'Form actions' });
        await expect(actions).toBeVisible();
        await expectSavedSummaryOnOneLine(actions);
        const a2a = form.getByRole('switch', { name: editorCopy.a2aLabel });
        const description = form.getByText(editorCopy.a2aDescription, { exact: true });
        await expect(a2a).toBeVisible();
        await expect(description).toBeVisible();
        await expect(actions.getByRole('switch', { name: editorCopy.a2aLabel })).toHaveCount(0);
        expect(
          await description.evaluate((element) => {
            const footer = element.closest('form')?.querySelector('.cinder-form-actions');
            return (
              footer != null &&
              Boolean(element.compareDocumentPosition(footer) & Node.DOCUMENT_POSITION_FOLLOWING)
            );
          }),
        ).toBe(true);
        const checked = await a2a.isChecked();
        await a2a.focus();
        await expect(a2a).toBeFocused();
        await page.keyboard.press('Space');
        await expect(a2a).toBeChecked({ checked: !checked });
        await page.keyboard.press('Space');
        await expect(a2a).toBeChecked({ checked });
        await expect(actions.getByRole('button')).toHaveText([
          editorCopy.cancelAction,
          editorCopy.saveAction,
        ]);
        await captureForDesignReview(page, {
          route: '/agents/:agent/edit',
          state: 'shared FormActions, saved agent',
          source: SOURCE,
        });
      } finally {
        await removeAgent(request, id);
      }
    });
  }

  for (const width of WIDTHS) {
    test(`/agents/new keeps the shared FormActions beside a duplicate refusal at ${width} pixels`, async ({
      page,
      pageErrors,
    }) => {
      pageErrors.expectEvery({
        pattern: loggedFailedResponse(409, /\/jsonrpc/),
        reason: 'the Bureau refuses the identifier that the new agent name generated',
      });
      await resizeAndSettle(page, { width, height: 900 });
      let attempts = 0;
      await standIn(page, 'bureau.agents.definitions.create', async (route, call) => {
        attempts += 1;
        await route.fulfill({
          status: 409,
          json: {
            jsonrpc: '2.0',
            id: call.id,
            error: {
              code: -32000,
              message: 'That identifier is taken.',
              data: {
                weftCode: 'Conflict',
                httpStatus: 409,
                reason: 'agent-file-exists',
              },
            },
          },
        });
      });
      await page.goto('/agents/new');
      const name = page.getByRole('textbox', { name: editorCopy.nameLabel });
      await name.fill('Shared refusal');
      await page
        .getByRole('textbox', { name: editorCopy.instructionsLabel })
        .fill('Keep the refused draft visible.');
      await page.getByRole('combobox', { name: 'Model', exact: true }).click();
      await page.getByRole('option', { name: /^Claude Sonnet 5(?:,|$)/ }).click();
      const create = page.getByRole('button', { name: editorCopy.createAction });
      await create.click();
      await expect(name).toHaveAttribute('aria-invalid', 'true');
      await expect(
        page.getByText(editorCopy.newAgent.nameTaken('Shared refusal'), { exact: true }),
      ).toBeVisible();
      await expect(name).toHaveValue('Shared refusal');
      await expect(
        page.getByRole('group', { name: 'Form actions' }).getByRole('button'),
      ).toHaveText([editorCopy.cancelAction, editorCopy.createAction]);
      expect(attempts).toBe(1);
      await expect(create).toBeEnabled();
      await captureForDesignReview(page, {
        route: '/agents/new',
        state: 'shared FormActions, duplicate refusal',
        source: SOURCE,
      });
      await create.click();
      await expect(name).toBeFocused();
    });
  }

  for (const width of WIDTHS) {
    test(`/agents/:agent/edit keeps the shared FormActions visible while saving at ${width} pixels`, async ({
      page,
      request,
    }) => {
      await resizeAndSettle(page, { width, height: 900 });
      const id = `e2e-design-shared-actions-held-${String(width)}`;
      let release: () => void = () => undefined;
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      let attempts = 0;
      try {
        await createAgentFile(request, id, {
          name: 'Held shared actions',
          instructions: 'Answer the question.',
        });
        await standIn(page, 'bureau.agents.definitions.update', async (route) => {
          attempts += 1;
          await held;
          await changedAnswer(route, () => undefined);
        });
        await page.goto(`/agents/${id}/edit`);
        const description = page.getByRole('textbox', { name: editorCopy.descriptionLabel });
        await description.fill('Keep this saving state visible.');
        const save = page.getByRole('button', { name: editorCopy.saveAction });
        await save.click();
        await expect(save).toHaveAttribute('data-cinder-loading', '');
        await expect(page.getByTestId('agent-save-status')).toHaveText(editorCopy.newAgent.saving);
        await expect(page.getByRole('button', { name: editorCopy.cancelAction })).toBeEnabled();
        await save.press('Enter');
        expect(attempts).toBe(1);
        await captureForDesignReview(page, {
          route: '/agents/:agent/edit',
          state: 'shared FormActions, held save',
          source: SOURCE,
        });
        release();
        await expect(page).toHaveURL(new RegExp(`/agents/${id}$`));
        const savedAgent = await readAgent(request, id);
        expect(savedAgent.definition).toMatchObject({
          description: 'Keep this saving state visible.',
        });
        expect(attempts).toBe(1);
      } finally {
        release();
        await removeAgent(request, id);
      }
    });
  }

  for (const width of [320, 375]) {
    test.describe(`at ${width} pixels with a coarse pointer`, () => {
      test.use({ viewport: { width, height: 640 }, hasTouch: true, isMobile: true });

      test('/agents/new keeps the shared FormActions actions reachable above phone navigation', async ({
        page,
      }) => {
        await page.goto('/agents/new');
        const actions = page.getByRole('group', { name: 'Form actions' });
        const instructions = page.getByRole('textbox', { name: editorCopy.instructionsLabel });
        await instructions.scrollIntoViewIfNeeded();
        await expect(instructions).toBeInViewport();
        expect(
          await instructions.evaluate((field) => {
            const box = field.getBoundingClientRect();
            return field.contains(
              document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2),
            );
          }),
        ).toBe(true);
        await expect(actions.getByTestId('agent-save-status')).toHaveText(
          editorCopy.try.notSavedYet,
        );
        await expect(actions).toHaveCSS('position', 'sticky');
        for (const name of [editorCopy.cancelAction, editorCopy.createAction]) {
          const action = actions.getByRole('button', { name });
          await action.scrollIntoViewIfNeeded();
          await expect(action).toBeInViewport();
          const reachability = await action.evaluate((button) => {
            const box = button.getBoundingClientRect();
            const centerX = box.left + box.width / 2;
            const centerY = box.top + box.height / 2;
            const halfTouchTarget = 21.5;
            const touchPoints = [
              [centerX - halfTouchTarget, centerY],
              [centerX + halfTouchTarget, centerY],
              [centerX, centerY - halfTouchTarget],
              [centerX, centerY + halfTouchTarget],
            ] as const;
            return {
              coarse: matchMedia('(pointer: coarse)').matches,
              receivesPointer: touchPoints.every(([x, y]) =>
                button.contains(document.elementFromPoint(x, y)),
              ),
            };
          });
          expect(reachability.coarse).toBe(true);
          expect(reachability.receivesPointer).toBe(true);
        }
        await captureForDesignReview(page, {
          route: '/agents/new',
          state: `shared FormActions, ${width} coarse pointer`,
          source: SOURCE,
        });
        await resizeAndSettle(page, { width, height: 480 });
        await expect(actions).toHaveCSS('position', 'static');
        await captureForDesignReview(page, {
          route: '/agents/new',
          state: `shared FormActions, ${width} short viewport`,
          source: SOURCE,
        });
      });
    });
  }

  test('/agents/:agent/edit keeps the same shared FormActions after Try it opens and closes at 768 pixels', async ({
    page,
    request,
  }) => {
    await resizeAndSettle(page, { width: 768, height: 900 });
    const id = 'e2e-design-shared-actions-try';
    try {
      await createAgentFile(request, id, {
        name: 'Shared actions trial',
        instructions: 'Answer the question.',
      });
      await page.goto(`/agents/${id}/edit`);
      const actions = page.getByRole('group', { name: 'Form actions' });
      await expect(actions).toBeVisible();
      await expectSavedSummaryOnOneLine(actions);
      const description = page.getByRole('textbox', { name: editorCopy.descriptionLabel });
      await description.fill('Keep this form state while trying the agent.');
      await page.getByRole('button', { name: editorCopy.try.action }).click();
      const trial = page.getByRole('dialog', { name: editorCopy.try.title });
      await expect(trial).toBeVisible();
      await trial.getByRole('button', { name: editorCopy.try.closeSheet }).click();
      await expect(trial).toBeHidden();
      await expect(actions).toBeVisible();
      await expect(actions.getByTestId('agent-save-status')).toHaveText(editorCopy.try.notSavedYet);
      await expect(description).toHaveValue('Keep this form state while trying the agent.');
      await captureForDesignReview(page, {
        route: '/agents/:agent/edit',
        state: 'shared FormActions, Try it closed at 768',
        source: SOURCE,
      });
    } finally {
      await removeAgent(request, id);
    }
  });
});
