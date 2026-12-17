/**
 * An open chat on the sample world (`fixtures/sample-world-seed.ts`, the showcase host) at the
 * browser's sample clock, Monday, Nov 2, 10:46 AM Central time (COR-2016, design rows 16a, 16m,
 * 16u, 16v, 17g): the breadcrumb that names the chat, the approval the chat opens on, the details
 * popover the breadcrumb opens, and the Permissions select open. Its states follow (design rows 16y,
 * 17c, 17e, 17j, 17y, 18e, 18i, 18j): loading, slow loading, a chat that cannot be loaded, the server
 * not answering, and an approval answered in Reviews while the chat is open. A state the sample
 * world does not hold is made by answering the Bureau's own operation with what a different world
 * would answer. Each frame is captured for the design review under its own name.
 */
import type { APIRequestContext, Locator, Page, Route } from '@playwright/test';

import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import { SAMPLE_NOW, SAMPLE_NOW_MILLISECONDS, SAMPLE_TIME_ZONE } from '~/fixtures/sample-now.ts';
import { SAMPLE_WORLD_THREADS } from '~/fixtures/sample-world-records.ts';
import { CHAT_COPY } from '~/src/application/copy/chat.ts';
import { REFUND_DECISIONS, refundPrimary } from './approval-primary.ts';
import { hideModelPicker, revealSettings } from './chat-support.ts';
import { captureForDesignReview } from './design-review-capture.ts';
import { E2E_SHOWCASE_URL } from './e2e-constants.ts';
import { expect, holdBureauFeed, loggedFailedResponse, test } from './fixtures.ts';
import { readBoxes } from './read-boxes.ts';

test.use({ baseURL: E2E_SHOWCASE_URL, timezoneId: SAMPLE_TIME_ZONE });

const SOURCE = 'chat-page.spec.ts';
/** The 4471 refund chat's title, as a generated title reads; its first message is the request. */
const TITLE = 'Refund order 4471';

/**
 * Answers the host's provider list as it would with a key in place. The sample world holds no key,
 * and Tool runner needs a model, so its composer is the blocked row (rows 06m, 06n, 19f); the
 * frames of the Chat page board captioned "Provider connected" show the live composer instead.
 */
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

/** Opens the refund chat and waits until its transcript is drawn. */
async function openRefundChat(page: Page, viewport = { width: 1280, height: 900 }): Promise<void> {
  await connectProvider(page);
  await page.clock.setFixedTime(SAMPLE_NOW);
  await resizeAndSettle(page, viewport);
  await page.goto(`/chats/${SAMPLE_WORLD_THREADS.refund}`);
  await expect(page.locator('[data-view="chat"]')).toHaveAttribute('data-state', 'ready');
  await expect(page.locator('[data-chat-approval-open]')).toBeVisible();
}

const trail = (page: Page) => page.getByRole('navigation', { name: 'Breadcrumb' });

test.describe('an open chat on the sample world', () => {
  test('explains why the full refund is available and keeps reply actions available (16k)', async ({
    page,
  }) => {
    await openRefundChat(page);
    const explanation =
      'Order 4471 is $42.00, delivered Monday, and the carrier flagged it as damaged. It is inside the 30-day window, so I can refund the full amount to the original card.';
    const reply = conversationArea(page).getByText(explanation, { exact: true });
    await expect(reply).toBeVisible();
    const replyRow = reply.locator('xpath=ancestor::article[1]/..');
    const details = replyRow.getByRole('group', { name: 'Message details' });
    await expect(details.getByRole('button', { name: 'Copy' })).toBeVisible();
    await expect(details.getByRole('button', { name: 'Quote message' })).toBeVisible();
    await captureForDesignReview(page, {
      route: '/chats/:chat',
      state: 'refund eligibility reply',
      source: SOURCE,
    });
  });

  test('reads Chat, then a button naming the chat with a chevron (16a)', async ({ page }) => {
    await openRefundChat(page);
    await expect(trail(page).getByRole('link', { name: 'Chat' })).toBeVisible();
    const button = trail(page).getByRole('button', { name: TITLE });
    await expect(button).toBeVisible();
    await expect(button.locator('svg')).toBeVisible();
    await expect(trail(page)).not.toContainText(SAMPLE_WORLD_THREADS.refund);
  });

  test('scrolls the pending approval into view and focuses it without answering it (16m)', async ({
    page,
  }) => {
    await openRefundChat(page);
    const row = page.locator('[data-chat-approval-open]');
    await expect(row).toBeFocused();
    await expect(row).toBeInViewport();
    // Nothing was answered: the approval is still waiting, with both choices enabled.
    await expect(refundPrimary(row)).toBeEnabled();
    await expect(row.getByRole('button', { name: 'Deny' })).toBeEnabled();
    // Issue refund is set to Always, which asks on every call, so allowing it for the rest of the
    // chat is not offered (decision 86).
    await expect(row.getByRole('checkbox')).toHaveCount(0);
    await captureForDesignReview(page, {
      route: '/chats/:chat',
      state: 'approval focused',
      source: SOURCE,
    });
  });

  test('opens the compact details popover from the breadcrumb: agent, started, settings and Copy session ID inside it (16u, 16v, COR-2438 16a to 16f)', async ({
    page,
  }) => {
    await openRefundChat(page, { width: 1280, height: 800 });
    await revealSettings(page, [{ name: 'Model', text: 'Claude Sonnet 5.5' }]);
    await hideModelPicker(page);
    await trail(page).getByRole('button', { name: TITLE }).click();
    const details = page.getByTestId('chat-details');
    await expect(details).toBeVisible();

    const copy = details.getByRole('button', { name: 'Copy session ID' });
    await expect(copy).toBeVisible();
    const agent = details.getByRole('link', { name: 'Tool runner' });
    await expect(agent).toHaveAttribute('href', '/agents/tool-runner');
    // No machine identifier beside a name, and no middle dot.
    await expect(details.locator('code')).toHaveCount(0);
    await expect(details).not.toContainText(SAMPLE_WORLD_THREADS.refund);
    expect(await details.textContent()).not.toContain(String.fromCodePoint(0xb7));
    // The 4471 refund is a chat of its own, started when it was asked at 10:42 AM.
    await expect(details).toContainText(/Started\s*Today, 10:42\sAM/);
    // Last activity rounds to the same displayed minute as the start.
    await expect(details).not.toContainText('Last active');

    const settings = details.getByTestId('chat-details-settings');
    await expect(settings).not.toContainText('As run');
    await expect(settings).toContainText(/Model\s*Claude Sonnet 5\.5/);
    await expect(settings).toContainText(/Effort\s*Medium/);
    await expect(settings).toContainText(/Permissions\s*On changes asks/);

    // 16a: every control sits inside the popover's padding; 16b: the popover is as wide as its
    // content, at most about 360px; 16c: labels muted, values in the body colour.
    const measured = await page.evaluate(() => {
      const list = document.querySelector('[data-testid="chat-details"]');
      const panel = list?.closest('.cinder-popover');
      if (!list || !panel) return undefined;
      const box = panel.getBoundingClientRect();
      const style = getComputedStyle(panel);
      const inner = {
        left: box.left + parseFloat(style.paddingLeft) + parseFloat(style.borderLeftWidth) - 0.5,
        right:
          box.right - parseFloat(style.paddingRight) - parseFloat(style.borderRightWidth) + 0.5,
      };
      const controls = [...list.querySelectorAll('a, button')].map((control) => {
        const rect = control.getBoundingClientRect();
        return { left: rect.left, right: rect.right };
      });
      const term = list.querySelector('dt');
      const value = list.querySelector('dd');
      return {
        inner,
        controls,
        width: box.width,
        term: term ? getComputedStyle(term).color : '',
        value: value ? getComputedStyle(value).color : '',
      };
    });
    expect(measured).toBeDefined();
    for (const control of measured!.controls) {
      expect(control.left).toBeGreaterThanOrEqual(measured!.inner.left);
      expect(control.right).toBeLessThanOrEqual(measured!.inner.right);
    }
    expect(measured!.width).toBeLessThanOrEqual(400);
    expect(measured!.term).not.toBe(measured!.value);
    await captureForDesignReview(page, {
      route: '/chats/:chat',
      state: 'details popover open',
      source: SOURCE,
    });
  });

  test('keeps the details sheet docked on the composer after a resize to 320 by 640 (COR-3196)', async ({
    page,
  }) => {
    await openRefundChat(page, { width: 375, height: 812 });
    await trail(page).getByRole('button', { name: TITLE }).click();
    const sheet = page.getByRole('dialog', { name: TITLE });
    await expect(sheet).toHaveAttribute('data-cinder-sheet', 'docked');
    await resizeAndSettle(page, { width: 320, height: 640 });
    // The sheet's bottom is the docked distance Cinder publishes on the root; reading both says
    // which of the two was wrong when the sheet covers the composer.
    await expect
      .poll(async () => {
        const boxes = await readBoxes(page, { sheet, composer: page.locator('.chat-input-area') });
        const published = await page.evaluate(() =>
          document.documentElement.style.getPropertyValue('--_cinder-docked-action-bar-height'),
        );
        return {
          gap: Math.round(boxes.sheet.y + boxes.sheet.height - boxes.composer.y),
          published,
        };
      })
      .toMatchObject({ gap: 0 });
  });

  test('opens the details as a bottom sheet with Copy session ID inside it at 375 pixels (COR-2438 16g)', async ({
    page,
  }) => {
    await openRefundChat(page, { width: 375, height: 812 });
    await trail(page).getByRole('button', { name: TITLE }).click();
    const details = page.getByTestId('chat-details');
    await expect(details).toBeVisible();
    const sheet = page.getByRole('dialog', { name: TITLE });
    await expect(sheet).toHaveAttribute('data-cinder-sheet', 'docked');
    const boxes = await readBoxes(page, {
      sheet,
      copy: sheet.getByRole('button', { name: 'Copy session ID' }),
      composer: page.locator('.chat-input-area'),
    });
    expect(boxes.composer.y).toBeLessThan(812);
    expect(boxes.sheet.y + boxes.sheet.height).toBeCloseTo(boxes.composer.y, 0);
    expect(boxes.copy.x).toBeGreaterThanOrEqual(boxes.sheet.x);
    expect(boxes.copy.x + boxes.copy.width).toBeLessThanOrEqual(boxes.sheet.x + boxes.sheet.width);
    expect(boxes.copy.x + boxes.copy.width).toBeLessThanOrEqual(375);
    await captureForDesignReview(page, {
      route: '/chats/:chat',
      state: 'details sheet at 375',
      source: SOURCE,
    });
    // At the smallest phone the approval that waits is placed again in view, so no reminder of it
    // is drawn. The browser's own scroll as the layout changed (a coarse pointer, a narrower
    // window) was once taken for the person taking the transcript, and the card was left out of
    // view at 320 behind a reminder. The card counts as in the viewport even under the sheet, so
    // the reminder is what tells a placed card from a released one.
    await resizeAndSettle(page, { width: 320, height: 640 });
    await expect(
      page.locator('[data-chat-approval-open][data-cinder-state="pending"]'),
    ).toBeInViewport();
    await expect(page.locator('[data-chat-approval-drawer]')).toHaveCount(0);
  });

  test('opens the Permissions select with a help line under each option (17g)', async ({
    page,
  }) => {
    await openRefundChat(page);
    // The composer folds its selects into Settings when their values in full do not fit beside Send.
    await revealSettings(page, [{ name: 'Permissions', text: 'On changes asks' }]);
    await page.getByRole('combobox', { name: 'Permissions' }).click();
    // The select keeps all four of the app's modes, in the order of how much they ask.
    await expect(page.getByRole('option')).toHaveCount(4);
    await expect(page.getByRole('option').locator('.cinder-select__option-label')).toHaveText([
      'Always asks',
      'On changes asks',
      'Allow all',
      'Read-only',
    ]);
    const allowAll = page.getByRole('option', { name: /Allow all/ });
    await expect(allowAll).toContainText(
      'Skips the On changes asks for this chat. Tools set to Always still ask; Blocked tools stay blocked.',
    );
    await expect(page.getByRole('option', { name: /^On changes asks/ })).toContainText(
      'Tools set to On changes ask before they run.',
    );
    await captureForDesignReview(page, {
      route: '/chats/:chat',
      state: 'permissions select open',
      source: SOURCE,
    });
  });
});

/** Answers the Bureau operation `method` with `answer`, and leaves every other operation to the host. */
async function answerOperation(
  page: Page,
  method: string,
  answer: (route: Route) => Promise<void> | void,
): Promise<void> {
  await page.route('**/jsonrpc', async (route) => {
    const body = JSON.parse(route.request().postData() ?? '{}') as { method?: string };
    if (body.method === method) {
      await answer(route);
      return;
    }
    await route.fallback();
  });
}

test.describe('an open chat’s shared usage surfaces (COR-2726)', () => {
  test('opens the composer’s context meter to what fills the window, and keeps its percentage and accessible name', async ({
    page,
  }) => {
    await openRefundChat(page);
    const meter = page.locator('.chat-input-footer-right .cinder-chat-context-meter');
    await expect(meter).toBeVisible();
    await expect(meter).toHaveAttribute('aria-label', /^Context window: .* Opens the breakdown$/);
    await expect(meter.locator('.cinder-chat-context-meter__reading')).toBeVisible();

    await meter.click();
    const panel = page.getByTestId('context-window');
    await expect(panel).toBeVisible();
    await expect(panel.locator('[data-category]').first()).toBeVisible();
    await captureForDesignReview(page, {
      route: '/chats/:chat',
      state: 'context window breakdown open',
      source: SOURCE,
    });
  });

  for (const width of [320, 1280] as const) {
    test(`the context window is one segmented bar over a legend that ends with Free and a total footer, at ${String(width)} pixels (16w)`, async ({
      page,
    }) => {
      // The chat's runs report what they used, so the footer has a total to say.
      await page.route('**/jsonrpc', async (route) => {
        const body = JSON.parse(route.request().postData() ?? '{}') as { method?: string };
        if (body.method !== 'bureau.tasks.list') {
          await route.fallback();
          return;
        }
        const response = await route.fetch();
        const answer = (await response.json()) as {
          result?: { tasks?: Record<string, unknown>[] };
        };
        const tasks = (answer.result?.tasks ?? []).map((task) => ({
          ...task,
          usage: {
            promptTokens: 9_000,
            completionTokens: 3_000,
            totalTokens: 12_000,
            costUsd: 0.12,
          },
        }));
        await route.fulfill({
          response,
          json: { ...answer, result: { ...answer.result, tasks } },
        });
      });
      await openRefundChat(page, { width, height: 900 });
      await page.locator('.chat-input-footer-right .cinder-chat-context-meter').click();

      const panel = page.getByTestId('context-window');
      await expect(panel).toBeVisible();
      // One bar, drawn as a segment for each part that holds tokens.
      await expect(panel.locator('.cinder-chat-context-window__bar')).toHaveCount(1);
      expect(
        await panel.locator('.cinder-chat-context-window__segment').count(),
      ).toBeGreaterThanOrEqual(2);
      // The legend names every part, and the capacity still free is its last row.
      const rows = panel.locator('.cinder-chat-context-window__legend [data-category]');
      await expect(rows.last()).toHaveAttribute('data-category', 'free');
      await expect(rows.last()).toContainText('Free');
      await expect(panel.getByTestId('context-window-total')).toBeVisible();

      await captureForDesignReview(page, {
        route: '/chats/:chat',
        state: 'context window open',
        source: SOURCE,
      });
    });
  }
});

/** The product of the opacities from `locator` up to the page: 1 when nothing dims it. */
const opacityOf = (locator: Locator) =>
  locator.first().evaluate((element) => {
    let node: Element | null = element;
    let product = 1;
    while (node !== null) {
      product *= Number(getComputedStyle(node).opacity);
      node = node.parentElement;
    }
    return product;
  });

const conversationArea = (page: Page) => page.getByRole('region', { name: 'Open chat' });

test.describe('an open chat while it loads (17j, 17y)', () => {
  test('draws nothing for 300 ms, then Chat’s skeleton turns, keeps the editor, and the typed text survives the load (17j, COR-2285 V2)', async ({
    page,
  }) => {
    // With a key in place the chat's own composer is live, so the typed text has a box to land in.
    await connectProvider(page);
    await page.clock.pauseAt(SAMPLE_NOW);
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    await answerOperation(page, 'bureau.contexts.get', async (route) => {
      await gate;
      await route.fallback().catch(() => undefined);
    });
    await resizeAndSettle(page, { width: 1280, height: 900 });
    await page.goto(`/chats/${SAMPLE_WORLD_THREADS.refund}`);
    const loading = page.getByTestId('chat-unavailable');
    await expect(loading).toBeAttached();
    // A read that is quick never flashes a placeholder.
    await expect(loading.locator('.cinder-skeleton')).toHaveCount(0);
    await expect(loading.getByRole('textbox')).toHaveCount(0);

    await page.clock.runFor(300);
    const state = loading.locator('[data-chat-availability="loading"]');
    await expect(state.locator('.cinder-skeleton').first()).toBeVisible();
    await expect(state).toContainText('Loading this chat…');
    // The editor stays, with the agent's placeholder, and Send waits for the history.
    const composer = loading.getByRole('textbox', { name: 'Message' });
    await expect(composer).toHaveAttribute('placeholder', 'Message Tool runner…');
    await expect(composer).toBeEditable();
    await expect(loading.getByRole('button', { name: 'Loading…' })).toBeDisabled();
    // The breadcrumb does not show the chat's identifier while the read is out.
    const crumbs = page.getByRole('navigation', { name: 'Breadcrumb' });
    await expect(crumbs).toContainText('This chat');
    await expect(crumbs).not.toContainText(SAMPLE_WORLD_THREADS.refund);
    // The slow notice is for a read that is slow.
    await expect(state).not.toHaveAttribute('data-slow');
    // The list beside it is live: the sample world's seven chats.
    await expect(page.locator('[data-chat]')).toHaveCount(7);
    await captureForDesignReview(page, {
      route: '/chats/:chat',
      state: 'loading',
      source: SOURCE,
    });
    await composer.fill('Typed while it loads');
    await page.clock.resume();
    release();
    await expect(page.getByTestId('chat-unavailable')).toHaveCount(0);
    await expect(page.getByRole('heading', { level: 1, name: TITLE })).toBeVisible();
    await expect(page.getByRole('textbox', { name: 'Message' })).toHaveValue(
      'Typed while it loads',
    );
  });

  test('holds the transcript loading, with no empty state, no Connect state and no prompt, until the chat’s history arrives (COR-2327 B3)', async ({
    page,
  }) => {
    // The chat is read and its header drawn; only the thread (the run to join and the history) is
    // held. The sample world has no provider key, so an empty transcript would be Connect a model
    // provider, and with one the agent's first-use prompts, which send.
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route('**/ag-ui/threads/**', async (route) => {
      await gate;
      await route.fallback().catch(() => undefined);
    });
    const providers = page.waitForResponse((response) =>
      response.url().endsWith('/host/providers'),
    );
    await page.clock.setFixedTime(SAMPLE_NOW);
    await resizeAndSettle(page, { width: 768, height: 900 });
    await page.goto(`/chats/${SAMPLE_WORLD_THREADS.refund}`);
    await expect(page.getByRole('heading', { level: 1, name: TITLE })).toBeVisible();
    await providers;
    // The agents are read: the composer names Tool runner.
    const open = page.getByRole('region', { name: 'Open chat' });
    await expect(open.getByRole('textbox', { name: 'Message' })).toHaveAttribute(
      'placeholder',
      'Message Tool runner…',
    );

    await expect(open.locator('[data-chat-availability="loading"]')).toBeVisible();
    await expect(open.locator('[data-chat-availability="unconfigured"]')).toHaveCount(0);
    await expect(open.locator('.chat-empty')).toHaveCount(0);
    await expect(open.getByRole('group', { name: 'Suggested prompts' })).toHaveCount(0);
    await expect(open.getByText('Connect a model provider')).toHaveCount(0);
    await expect(open.getByRole('button', { name: 'Loading…' })).toBeDisabled();

    release();
    await expect(open.locator('[data-chat-approval-open]')).toBeVisible();
    await expect(open.locator('[data-chat-availability="loading"]')).toHaveCount(0);
  });

  test('says "Still loading this chat…" after 10 s with the elapsed time and Cancel, then offers Try again (17y, COR-2285 V2)', async ({
    page,
    checkA11y,
  }) => {
    await page.clock.pauseAt(SAMPLE_NOW);
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    // Every read of the chat waits while the gate is shut: the pane's read and the list's read of
    // the open chat's row are two, in no fixed order, and the pane must be the one held. The
    // retry after Cancel reads once the gate is open.
    let holding = true;
    await answerOperation(page, 'bureau.contexts.get', async (route) => {
      if (holding) await gate;
      await route.fallback().catch(() => undefined);
    });
    await resizeAndSettle(page, { width: 1280, height: 900 });
    await page.goto(`/chats/${SAMPLE_WORLD_THREADS.refund}`);
    const loading = page.getByTestId('chat-unavailable');
    // The read counts from when the pane mounts, so the clock moves once it has.
    await expect(loading).toBeAttached();
    await page.clock.runFor(300);
    await expect(loading.locator('[data-chat-availability="loading"]')).toBeVisible();
    await page.clock.runFor(10_000);

    // Chat's own slow notice, under the placeholders and above the composer, not a banner.
    const state = loading.locator('[data-chat-availability="loading"][data-slow]');
    await expect(state).toContainText('Still loading this chat…');
    await expect(state.locator('[data-chat-availability-elapsed]')).toHaveText(/^\d+s$/);
    await expect(page.locator('.cinder-banner')).toHaveCount(0);
    const cancel = state.getByRole('button', { name: 'Cancel' });
    const { statusBox, composerBox } = await readBoxes(page, {
      statusBox: state.locator('.chat-availability-status'),
      composerBox: loading.getByRole('textbox', { name: 'Message' }),
    });
    expect(statusBox.y + statusBox.height).toBeLessThanOrEqual(composerBox.y);
    // The accessibility check settles the paint on animation frames, which a stopped clock never
    // delivers, so the clock runs again from here (as `chat-new-states.spec.ts` does). The read
    // stays slow: its count only goes up.
    await page.clock.resume();
    await checkA11y('a slow chat read');
    await captureForDesignReview(page, {
      route: '/chats/:chat',
      state: 'slow loading',
      source: SOURCE,
    });

    await cancel.click();
    const canceled = loading.locator('[data-chat-availability="canceled"]');
    await expect(canceled).toContainText('Loading was canceled');
    await expect(page).toHaveURL(new RegExp(`/chats/${SAMPLE_WORLD_THREADS.refund}$`));
    // One label for one job (COR-2327 Q1): Try again, as a failed read and a failing list say it.
    await expect(canceled.getByRole('button', { name: 'Try again' })).toContainClass(
      'button-variant-primary',
    );
    await expect(canceled.getByRole('button', { name: 'All conversations' })).toBeVisible();
    // Said once (COR-2327 B6): no notice over the composer, only the reason beside Send.
    await expect(loading.locator('[data-chat-composer-drawer]')).toHaveCount(0);
    await expect(loading.locator('.chat-input-paused-reason')).toHaveText(
      'Try again to send messages.',
    );
    await checkA11y('a canceled chat read');
    await captureForDesignReview(page, {
      route: '/chats/:chat',
      state: 'loading canceled',
      source: SOURCE,
    });

    holding = false;
    release();
    await canceled.getByRole('button', { name: 'Try again' }).click();
    await expect(page.getByRole('heading', { level: 1, name: TITLE })).toBeVisible();
    await expect(page.getByTestId('chat-unavailable')).toHaveCount(0);
  });
});

test.describe('an open chat that cannot be loaded (17c, 17e)', () => {
  test('is the full error state in place of the conversation, with no banner and no composer, and the list live', async ({
    page,
    pageErrors,
  }) => {
    pageErrors.expectEvery({
      pattern: loggedFailedResponse(500, /\/jsonrpc/),
      reason: 'the test answers the read of the chat with a 500',
    });
    await answerOperation(page, 'bureau.contexts.get', (route) =>
      route.fulfill({ status: 500, json: { error: 'No.' } }),
    );
    await page.clock.setFixedTime(SAMPLE_NOW);
    await resizeAndSettle(page, { width: 1280, height: 900 });
    await page.goto(`/chats/${SAMPLE_WORLD_THREADS.refund}`);

    const area = conversationArea(page);
    // COR-2285 V3: Chat's error state, with the cause, Try again and All conversations.
    const state = area.locator('[data-chat-availability="error"]');
    await expect(
      state.getByRole('heading', { level: 2, name: 'This chat couldn’t be loaded' }),
    ).toBeVisible();
    await expect(state).toContainText(
      'Interborough didn’t send it back. Nothing was lost; the messages are stored with the chat.',
    );
    await expect(state.getByRole('button', { name: 'Try again' })).toContainClass(
      'button-variant-primary',
    );
    await expect(state.getByRole('button', { name: 'All conversations' })).toContainClass(
      'button-variant-secondary',
    );
    // Nothing old to show, so no banner; nothing to send to, so no composer.
    await expect(page.getByRole('region', { name: 'Connection problem' })).toHaveCount(0);
    await expect(area.getByRole('textbox')).toHaveCount(0);
    // The breadcrumb names the chat that could not be read, and the list beside it stays live.
    await expect(trail(page).getByRole('link', { name: 'Chat' })).toBeVisible();
    await expect(trail(page).getByText('This chat', { exact: true })).toBeVisible();
    await expect(trail(page)).not.toContainText(SAMPLE_WORLD_THREADS.refund);
    await expect(page.locator('[data-chat]')).toHaveCount(7);
    await expect(page.getByRole('searchbox', { name: 'Search chats' })).toBeEnabled();
    await captureForDesignReview(page, {
      route: '/chats/:chat',
      state: 'can’t load',
      source: SOURCE,
    });

    const newest = await page.locator('[data-chat]').first().getAttribute('data-chat');
    expect(newest).not.toBeNull();
    await state.getByRole('button', { name: 'All conversations' }).click();
    await expect
      .poll(() => new URL(page.url()).pathname)
      .toBe(`/chats/${encodeURIComponent(newest ?? '')}`);
  });
});

const HOST_REQUESTS = /\/(v1|bureau|api|host)\/|\/jsonrpc$/;
const REFUSED = /net::ERR_CONNECTION_REFUSED/;

test.describe('an open chat while the server does not answer (16y, 18e)', () => {
  test('keeps the list and the transcript at full contrast and turns off only what changes something: Deny, Approve, Retry and New chat, with the reason as their description', async ({
    page,
    pageErrors,
  }) => {
    pageErrors.expectEvery({
      pattern: REFUSED,
      reason: 'the test takes the page’s network away on purpose',
    });
    // Provider connected, so the composer is live: the person's follow-up, sent while the approval
    // waits, is the message that was not sent (frame g).
    await connectProvider(page);
    // Pause before navigation at 10:44 AM, two minutes before the sample "now". Reading a running
    // clock and then pausing at that reading + 500 ms races the next command under load (COR-2553).
    const loadedAt = SAMPLE_NOW_MILLISECONDS - 2 * 60_000;
    // Captures already fix Date at SAMPLE_NOW. Pause there first, then set the paused clock back.
    await page.clock.pauseAt(SAMPLE_NOW);
    await page.clock.setSystemTime(loadedAt);
    await resizeAndSettle(page, { width: 1280, height: 900 });
    await page.goto(`/chats/${SAMPLE_WORLD_THREADS.refund}`);
    await expect(page.locator('[data-chat-approval-open]')).toBeVisible();
    // The connection drops as the message goes out, so it is the transport that fails and the row
    // says "Not sent" (the page names a transport failure there, not in an alert of its own).
    await page.route('**/jsonrpc', async (route) => {
      const body = JSON.parse(route.request().postData() ?? '{}') as { method?: string };
      if (body.method === 'bureau.contexts.input') await route.abort('connectionrefused');
      else await route.fallback();
    });
    const followUp = 'Also look up order 4398, the same carrier.';
    const composerBox = page.getByRole('textbox', { name: /^Message/ });
    await composerBox.fill(followUp);
    await composerBox.press('Enter');
    // While the approval waits the follow-up waits in Up next (COR-2284); Send now instead hands it
    // to the run, which is the request the dropped connection fails.
    const upNext = page.locator('[data-chat-follow-up-drawer]');
    await expect(upNext).toContainText(followUp);
    await upNext.getByRole('button', { name: 'Send now instead' }).click();
    await expect(page.getByRole('status').filter({ hasText: 'Not sent' })).toBeVisible();

    // Setup and interactions must not advance the clock; only the explicit retry steps below do.
    expect(await page.evaluate(() => Date.now())).toBe(loadedAt);
    await page.route(HOST_REQUESTS, (route) => route.abort('connectionrefused'));
    await page.evaluate(() => window.dispatchEvent(new Event('visibilitychange')));
    const banner = page.getByRole('region', { name: 'Connection problem' });
    await expect(banner).toBeVisible();
    // The probes wait 1 s, then 2 s, then 4 s: the third attempt is 4 s away.
    await page.clock.runFor(1_000);
    await expect(banner).toContainText('Retrying in 2 s (attempt 2 of 8)');
    await page.clock.runFor(2_000);
    await expect(banner).toContainText('10:44\u00a0AM');
    await expect(banner).toContainText('Retrying in 4 s (attempt 3 of 8)');
    // The banner is the one account of it: the chat draws none of its own for a dropped stream.
    await expect(page.getByRole('alert').filter({ hasText: /\S/ })).toHaveCount(0);

    // Full contrast: nothing of the list or the transcript is dimmed.
    expect(await opacityOf(page.locator('[data-chat]'))).toBe(1);
    expect(
      await opacityOf(
        conversationArea(page).getByText('Please refund order 4471, it arrived damaged.', {
          exact: true,
        }),
      ),
    ).toBe(1);
    const approval = page.locator('[data-chat-approval-open]');
    expect(await opacityOf(approval.getByRole('heading', { level: 4 }))).toBe(1);

    // Only controls that change things are inert: aria-disabled, still focusable, each with its
    // reason as its description.
    const reason = 'Approving is off until Interborough is reachable';
    await expect(approval).toContainText(reason);
    for (const name of REFUND_DECISIONS) {
      const button = approval.getByRole('button', { name });
      await expect(button).toHaveAttribute('aria-disabled', 'true');
      await expect(button).not.toHaveAttribute('disabled', /.*/);
      await expect(button).toHaveAccessibleDescription(reason);
      await button.focus();
      await expect(button).toBeFocused();
    }
    // The message that was not sent keeps its Retry in the details beside "Not sent", off while the
    // server does not answer, with the reason beside it.
    await page.getByRole('button', { name: 'Not sent: details' }).click();
    const retry = page.getByRole('button', { name: 'Retry', exact: true });
    // Like Deny and Approve: aria-disabled, focusable, and described by the reason beside it.
    await expect(retry).toHaveAttribute('aria-disabled', 'true');
    await expect(retry).not.toHaveAttribute('disabled', /.*/);
    await expect(retry).toHaveAccessibleDescription('Retries when you’re back online.');
    await retry.focus();
    await expect(retry).toBeFocused();
    await expect(
      page
        .getByRole('dialog')
        .or(page.getByRole('group'))
        .filter({ hasText: 'Retries when you’re back online.' })
        .first(),
    ).toBeVisible();
    await captureForDesignReview(page, {
      route: '/chats/:chat',
      state: 'server unreachable, failed message details',
      source: SOURCE,
    });
    await page.keyboard.press('Escape');
    const newChat = page.getByRole('link', { name: 'New chat' }).first();
    await expect(newChat).toHaveAttribute('aria-disabled', 'true');
    await newChat.focus();
    await expect(newChat).toBeFocused();
    // What changes nothing stays live: the facts in the open (Tool, Target, Amount), a note, the
    // list's search and links.
    await expect(approval.locator('.cinder-approval-card__facts')).toContainText('Amount');
    await expect(approval.locator('.cinder-approval-card__facts')).toContainText('$42.00');
    await expect(approval.getByRole('button', { name: 'Add note' })).toBeEnabled();
    await expect(page.getByRole('searchbox', { name: 'Search chats' })).toBeEnabled();
    // The shell's banner says the app's one word for asking again (COR-2489).
    await expect(banner.getByRole('button', { name: 'Try again' })).toBeVisible();
    await captureForDesignReview(page, {
      route: '/chats/:chat',
      state: 'server unreachable',
      source: SOURCE,
    });
  });
});

test.describe('an open chat whose message send fails while it remains online (17l)', () => {
  test('keeps the message, explains the online failure, and retries the one unsent request', async ({
    page,
    pageErrors,
  }) => {
    pageErrors.expectEvery({
      pattern: loggedFailedResponse(503, /\/jsonrpc/),
      reason: 'the test answers only the message send with a retryable server failure',
    });
    await connectProvider(page);
    await resizeAndSettle(page, { width: 1280, height: 900 });
    const inputBodies: unknown[] = [];
    await page.route('**/jsonrpc', async (route) => {
      const body = JSON.parse(route.request().postData() ?? '{}') as { method?: string };
      if (body.method !== 'bureau.contexts.input') {
        await route.fallback();
        return;
      }
      inputBodies.push(body);
      if (inputBodies.length === 1) {
        await route.fulfill({ status: 503, json: { error: 'Temporarily unavailable.' } });
        return;
      }
      await route.fallback();
    });
    await page.goto(`/chats/${SAMPLE_WORLD_THREADS.refund}`);

    const approval = page.locator('[data-chat-approval-open]');
    await expect(approval).toBeVisible();
    const followUp = 'Also look up order 4398, the same carrier.';
    const composerBox = page.getByRole('textbox', { name: /^Message/ });
    await composerBox.fill(followUp);
    await composerBox.press('Enter');
    const upNext = page.locator('[data-chat-follow-up-drawer]');
    await expect(upNext).toContainText(followUp);
    await upNext.getByRole('button', { name: 'Send now instead' }).click();

    const conversation = conversationArea(page);
    const message = conversation.getByText(followUp, { exact: true });
    await expect(message).toBeVisible();
    await expect(conversation.getByRole('status').filter({ hasText: 'Not sent' })).toBeVisible();
    await expect(page.getByRole('region', { name: 'Connection problem' })).toHaveCount(0);
    const detailsButton = conversation.getByRole('button', { name: 'Not sent: details' });
    const failedRow = message.locator('xpath=ancestor::article[1]/..');
    // The optimistic write is stamped by BureauClock, which has observed the real server's AG-UI
    // timestamp. It is therefore not the page's fixed sample time; verify the rendered time and
    // its actual ISO boundary rather than claiming the screenshot says 10:45 AM.
    const timestamp = failedRow.locator('time[datetime]');
    await expect(timestamp).toBeVisible();
    await expect(timestamp).toHaveText(/\S/u);
    const timestampValue = await timestamp.getAttribute('datetime');
    expect(Number.isNaN(Date.parse(timestampValue ?? ''))).toBe(false);
    await expect(failedRow.getByRole('button', { name: 'Copy' })).toBeVisible();
    await expect(detailsButton).toBeVisible();
    await detailsButton.focus();
    await expect(detailsButton).toBeFocused();
    await captureForDesignReview(page, {
      route: '/chats/:chat',
      state: 'online failed message',
      source: SOURCE,
    });
    await detailsButton.click();
    const details = page
      .getByRole('dialog')
      .or(page.getByRole('group'))
      .filter({ hasText: CHAT_COPY.notSent.online })
      .first();
    await expect(details).toContainText(CHAT_COPY.notSent.online);
    const retry = details.getByRole('button', { name: 'Retry', exact: true });
    await expect(retry).toBeEnabled();
    await expect(composerBox).toBeEditable();
    await expect(conversation.getByRole('button', { name: 'Send message' })).toBeVisible();
    await captureForDesignReview(page, {
      route: '/chats/:chat',
      state: 'online failed message details',
      source: SOURCE,
    });

    await retry.click();
    await expect.poll(() => inputBodies.length).toBe(2);
    const messages = inputBodies.map((body) => JSON.stringify(body));
    expect(messages).toHaveLength(2);
    for (const body of messages) expect(body).toContain(followUp);
  });
});

/**
 * The stream of a run that is going, held open as a live run's is: the page reads it through
 * `fetch`, so a run the sample world does not hold can be joined. Installed before the page loads,
 * it answers the thread's attach once `window.__continuationFrames` holds the frames to send. Its
 * small witness makes a stalled continuation distinguish a task that was never published, one that
 * was never attached, and one that attached before its frames were ready.
 */
type ContinuationWitness = {
  attaches: number;
  attachesBeforeFrames: number;
  phase: string;
};

type ContinuationWindow = Window & {
  __continuationFrames?: unknown[];
  __continuationWitness?: ContinuationWitness;
};

async function continuationWitness(page: Page): Promise<ContinuationWitness> {
  return page.evaluate(() => {
    const witness = (window as ContinuationWindow).__continuationWitness;
    return witness === undefined
      ? { attaches: 0, attachesBeforeFrames: 0, phase: 'unavailable' }
      : witness;
  });
}

function continuationDelta(
  before: ContinuationWitness,
  after: ContinuationWitness,
): ContinuationWitness {
  return {
    attaches: after.attaches - before.attaches,
    attachesBeforeFrames: after.attachesBeforeFrames - before.attachesBeforeFrames,
    phase: after.phase,
  };
}

async function holdContinuationStream(page: Page, thread: string): Promise<void> {
  await page.addInitScript((threadId: string) => {
    const original = window.fetch.bind(window);
    const holding = async (
      input: Parameters<typeof fetch>[0],
      init?: Parameters<typeof fetch>[1],
    ): Promise<Response> => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      const continuation = window as unknown as ContinuationWindow;
      const isAttach = url.includes(`/ag-ui/threads/${threadId}/run`);
      if (!isAttach) {
        return original(input, init);
      }
      const witness = continuation.__continuationWitness;
      if (witness !== undefined) witness.attaches += 1;
      const frames = continuation.__continuationFrames;
      if (frames === undefined) {
        if (witness !== undefined) witness.attachesBeforeFrames += 1;
        return original(input, init);
      }
      const encoder = new TextEncoder();
      return new Response(
        new ReadableStream({
          start(controller) {
            for (const frame of frames) {
              controller.enqueue(encoder.encode(`data: ${JSON.stringify(frame)}\n\n`));
            }
          },
        }),
        { headers: { 'content-type': 'text/event-stream' } },
      );
    };
    (window as unknown as ContinuationWindow).__continuationWitness = {
      attaches: 0,
      attachesBeforeFrames: 0,
      phase: 'waiting-for-continuation',
    };
    window.fetch = Object.assign(holding, { preconnect: window.fetch.preconnect });
  }, thread);
}

test.describe('an open chat whose approval is answered in Reviews (18i, 18j)', () => {
  test('collapses the approval in place to who decided, where and when, says so once to a screen reader, and offers no Deny or Approve, then joins the run that continues it', async ({
    page,
    request,
  }) => {
    await connectProvider(page);
    await holdContinuationStream(page, SAMPLE_WORLD_THREADS.refund);
    // This fixture exercises the chat's supported fallback when its Bureau event feed is not live.
    // Hold it before navigation so the continuation query keeps its polling interval instead of
    // waiting for an event this local fixture does not publish.
    await holdBureauFeed(page);
    await page.clock.setFixedTime(SAMPLE_NOW);
    await resizeAndSettle(page, { width: 1280, height: 900 });
    await page.goto(`/chats/${SAMPLE_WORLD_THREADS.refund}`);
    const waiting = page.locator('[data-chat-approval-open]');
    await expect(waiting).toBeVisible();
    const asked = await waiting.getByRole('heading', { level: 4 }).innerText();
    const question = asked.trim();
    expect(question).toBe('Refund order 4471 for $42.00?');

    // The review the page shows, from the Bureau, so the answer below is the same call's.
    const listed = await request.post(`${E2E_SHOWCASE_URL}/bureau/jsonrpc`, {
      data: { jsonrpc: '2.0', id: 1, method: 'bureau.reviews.list', params: {} },
    });
    const reviews = ((await listed.json()) as { result: { reviews: ReviewRow[] } }).result.reviews;
    const callId = reviews.find((review) => review.sessionId === SAMPLE_WORLD_THREADS.refund)
      ?.approval?.callId;
    expect(callId).toBeDefined();

    // Reviews answers it: the Bureau no longer lists it, and the thread says who decided and when.
    // Both are the Bureau's own answers for a world where the person approved it at 10:46 AM.
    await answerOperation(page, 'bureau.reviews.list', (route) =>
      route.fulfill({ json: { jsonrpc: '2.0', id: 1, result: { reviews: [] } } }),
    );
    // The chat's runs: none going until the Bureau starts the run that continues the chat. Once it
    // has, the chat is running wherever the Bureau says what it is doing (`activity`).
    let continuing = false;
    let workingTasksServed = 0;
    await page.route('**/jsonrpc', async (route) => {
      const body = JSON.parse(route.request().postData() ?? '{}') as {
        method?: string;
        params?: { contextId?: string; activity?: string };
      };
      if (
        continuing &&
        body.method === 'bureau.contexts.get' &&
        body.params?.contextId === SAMPLE_WORLD_THREADS.refund
      ) {
        const response = await route.fetch();
        const read = (await response.json()) as { result: Record<string, unknown> };
        await route.fulfill({
          response,
          json: { ...read, result: { ...read.result, activity: 'running' } },
        });
        return;
      }
      if (continuing && body.method === 'bureau.contexts.list') {
        const response = await route.fetch();
        const page = (await response.json()) as {
          result: { contexts: Array<{ id: string; activity: string }> };
        };
        const running = page.result.contexts
          .filter(
            (context) =>
              context.id !== SAMPLE_WORLD_THREADS.refund ||
              body.params?.activity !== 'awaiting-input',
          )
          .map((context) =>
            context.id === SAMPLE_WORLD_THREADS.refund
              ? { ...context, activity: 'running' }
              : context,
          );
        await route.fulfill({
          response,
          json: { ...page, result: { ...page.result, contexts: running } },
        });
        return;
      }
      if (
        body.method !== 'bureau.tasks.list' ||
        body.params?.contextId !== SAMPLE_WORLD_THREADS.refund ||
        !continuing
      ) {
        await route.fallback();
        return;
      }
      const at = new Date(SAMPLE_NOW_MILLISECONDS).toISOString();
      workingTasksServed += 1;
      await route.fulfill({
        json: {
          jsonrpc: '2.0',
          id: 1,
          result: {
            tasks: [
              {
                id: 'run-refund-continued',
                contextId: SAMPLE_WORLD_THREADS.refund,
                agentName: 'tool-runner',
                owner: 'anonymous:local',
                actor: null,
                kind: 'chat',
                origin: { kind: 'chat' },
                status: 'working',
                finishReason: null,
                statusMessage: null,
                createdAt: at,
                updatedAt: at,
                cleanup: null,
                openWaits: [],
                wakeAt: null,
              },
            ],
            nextPageToken: null,
          },
        },
      });
    });
    let decidedMessages: unknown[] = [];
    await page.route('**/ag-ui/threads/*/messages', async (route) => {
      const response = await route.fetch();
      const body = (await response.json()) as { messages: Array<Record<string, unknown>> };
      // The approved refund of order 4472 is the same tool's outcome, as the Bureau wrote it when
      // the person approved it at 10:33 AM: its row, for the one the person approves at 10:46 AM.
      // It is in the 4472 refund's own chat.
      const earlier = await page.request.get(
        route.request().url().replace(SAMPLE_WORLD_THREADS.refund, SAMPLE_WORLD_THREADS.refund4472),
      );
      const earlierMessages = (
        (await earlier.json()) as { messages: Array<Record<string, unknown>> }
      ).messages;
      // Its own chat's first turn, so its call carries the same turn identifier as this one's.
      const approved = earlierMessages.find(
        (message) =>
          message['role'] === 'tool' && JSON.stringify(message).includes('approvalDecision'),
      );
      expect(approved, 'the sample world holds the approved 4472 refund').toBeDefined();
      const outcome = JSON.parse(
        JSON.stringify(approved)
          .replaceAll('4472', '4471')
          .replaceAll('1850', '4200')
          .replaceAll(
            /"decidedAt":"[^"]+"/g,
            `"decidedAt":"${new Date(SAMPLE_NOW_MILLISECONDS).toISOString()}"`,
          ),
      ) as Record<string, unknown>;
      decidedMessages = body.messages.map((message) =>
        message['role'] === 'tool' && message['toolCallId'] === callId
          ? {
              ...outcome,
              id: message['id'],
              toolCallId: callId,
              metadata: {
                ...(outcome['metadata'] as Record<string, unknown>),
                approvalDecision: {
                  ...(outcome['metadata'] as { approvalDecision?: object }).approvalDecision,
                  asked: 'Refund order 4471 for $42.00',
                  // Where it was decided, as the Bureau records a decision made in Reviews
                  // (COR-2292). The sample row it is copied from was decided in the chat. A page
                  // that mounts again (the phone width below stacks the list and the chat) reads
                  // the receipt from this, having lost what it watched.
                  decisionSurface: 'reviews',
                },
              },
            }
          : message,
      );
      await route.fulfill({ response, json: { ...body, messages: decidedMessages } });
    });
    await page.route('**/ag-ui/threads/*/run', (route) =>
      route.fulfill({
        contentType: 'text/event-stream',
        body: `data: ${JSON.stringify({ type: 'RUN_ERROR', message: 'none', code: 'RUN_NOT_FOUND' })}\n\n`,
      }),
    );
    await page.evaluate(() => window.dispatchEvent(new Event('visibilitychange')));

    // A settled approval uses the explicit decision layout. Its public layout/state attributes are
    // stable across the receipt's initial arrival and the subsequent transcript refresh.
    const decided = page
      .locator('[data-cinder-layout="decision"][data-cinder-state="approved"]')
      // A receipt names what was approved, with the order it was for, not the question it asked
      // (Approvals A4).
      .filter({ hasText: '4471' });
    await expect(decided).toBeVisible();
    await expect(decided.locator('.cinder-approval-card__settled-note')).toContainText(
      'Approved by you in Reviews',
    );
    await expect(decided.locator('.cinder-approval-card__settled-note')).toContainText(
      '10:46\u00a0AM',
    );
    await expect(decided.getByRole('link', { name: 'Reviews' })).toHaveAttribute(
      'href',
      /\/reviews\?tab=done&review=/,
    );
    await expect(decided.getByRole('button', { name: 'Deny' })).toHaveCount(0);
    await expect(decided.getByRole('button', { name: 'Approve' })).toHaveCount(0);
    await expect(page.locator('[data-chat-approval-open]')).toHaveCount(0);
    // The receipt is one settled title and status line: no pending tool input or controls remain.
    await expect(
      // The settled form: the action and its subject, with no question mark.
      decided.getByRole('heading', {
        name: /^Approved: (Refund \$42\.00|Issue refund), order 4471$/,
      }),
    ).toBeVisible();
    await expect(decided.locator('.cinder-approval-card__settled-row')).toHaveAttribute(
      'data-cinder-tone',
      'success',
    );
    // The step says the same as the run the decision continues: approved, and resuming, from the
    // moment it is told, since the Bureau is starting that run.
    await expect(
      conversationArea(page)
        .locator('.chat-tool-call-item[data-cinder-tool-call-status="approved"]')
        .filter({ hasText: '4471' }),
    ).toContainText('Approved, resuming');
    // A polite live region says it once.
    const live = page.getByTestId('chat-decision-announcement');
    await expect(live).toHaveAttribute('aria-live', 'polite');
    await expect(live).toHaveText('Approved in Reviews. Refund order 4471 for $42.00.');
    // The decision is told before the Bureau's continuing run is going, so the chat has not
    // joined it yet: this is the moment between frame r's two halves, not the frame.
    await captureForDesignReview(page, {
      route: '/chats/:chat',
      state: 'answered in Reviews, run not joined yet',
      source: SOURCE,
    });

    // The mounted page may have attached a settled run while it loaded. Keep the diagnostic local
    // to the continuation we advertise below, rather than treating that earlier traffic as its own.
    const witnessBeforeContinuation = await continuationWitness(page);

    // The decision was the last the run waited on, so the Bureau continues the chat with a run of
    // its own (`bureau.reviews.resolve`), which starts just after the decision is told. Once the
    // chat's runs show it, the page joins it: Running, Stop in Send's place, and a message steers.
    // The held stream must be available before this fixture publishes its working task. The Bureau
    // feed was held before navigation, so the chat's supported fallback asks its latest-runs query
    // again; wait for that observed request rather than relying on a synthetic visibility event.
    await page.evaluate(
      ({ thread, messages }) => {
        const continuation = window as unknown as ContinuationWindow;
        continuation.__continuationFrames = [
          { type: 'RUN_STARTED', threadId: thread, runId: 'run-refund-continued' },
          { type: 'MESSAGES_SNAPSHOT', messages },
        ];
        if (continuation.__continuationWitness !== undefined) {
          continuation.__continuationWitness.phase = 'frames-installed';
        }
      },
      { thread: SAMPLE_WORLD_THREADS.refund, messages: decidedMessages },
    );
    continuing = true;
    await expect.poll(() => workingTasksServed).toBeGreaterThan(0);
    const composer = page.getByRole('form', { name: 'Chat message composer' });
    try {
      await expect(composer.getByRole('button', { name: 'Stop generating' })).toBeVisible();
    } catch (error) {
      const witness = continuationDelta(witnessBeforeContinuation, await continuationWitness(page));
      throw new Error(
        `Continuation Stop was not visible: ${JSON.stringify({
          workingTasksServed,
          ...witness,
        })}\n${error instanceof Error ? error.message : String(error)}`,
        { cause: error },
      );
    }
    const witness = continuationDelta(witnessBeforeContinuation, await continuationWitness(page));
    expect(workingTasksServed).toBeGreaterThan(0);
    expect(witness.attaches).toBeGreaterThan(0);
    expect(witness.attachesBeforeFrames).toBe(0);
    await expect(composer.getByRole('button', { name: 'Send message' })).toHaveCount(0);
    await expect(conversationArea(page).locator('.chat-input-status')).toHaveText(
      'A message sent now waits until this run finishes.',
    );
    // The header's status is a Badge now (COR-2438, criterion 18b), not a dot named for its word.
    await expect(
      conversationArea(page).locator(
        '[data-testid="chat-header"] .cinder-page-header__status .cinder-badge',
      ),
    ).toHaveText('Running');
    // The decision stays as it was, and is not told again.
    await expect(decided.locator('.cinder-approval-card__settled-note')).toContainText(
      'Approved by you in Reviews',
    );
    await expect(decided.locator('.cinder-approval-card__settled-note')).toContainText(
      '10:46\u00a0AM',
    );
    await expect(
      page.locator('[data-cinder-layout="decision"][data-cinder-state="approved"]'),
    ).toHaveCount(1);
    await expect(live).toHaveText('Approved in Reviews. Refund order 4471 for $42.00.');
    // While the continuing run is going the step says approved and resuming in place of the
    // result (18i), and the chat's status and its row in the list say Running too.
    await expect(
      conversationArea(page)
        .locator('.chat-tool-call-item[data-cinder-tool-call-status="approved"]')
        .filter({ hasText: '4471' }),
    ).toContainText('Approved, resuming');
    // Its group is closed, so the header line turns and says how long the call has run (COR-2978).
    const resuming = conversationArea(page)
      .locator('.chat-tool-call-timeline')
      .filter({ has: page.locator('[data-cinder-tool-call-status="approved"]') })
      .filter({ hasText: '4471' });
    await expect(resuming.locator('.chat-tool-call-summary .chat-tool-call-spinner')).toBeVisible();
    await expect(resuming.locator('.chat-tool-call-summary [data-elapsed]')).toBeVisible();
    await expect(conversationArea(page).getByTestId('chat-header')).toContainText('Running');
    // The transcript rests at the top of the chat, so its first reply is read whole and not from
    // its last line. (The 4472 refund, approved at 10:33 AM, is a chat of its own.)
    await resizeAndSettle(page, { width: 1280, height: 1400 });
    await conversationArea(page)
      .getByText('Please refund order 4471, it arrived damaged.', { exact: true })
      .first()
      .evaluate((element) => {
        for (let node = element.parentElement; node !== null; node = node.parentElement) {
          if (node.scrollHeight > node.clientHeight) node.scrollTop = 0;
        }
      });
    await expect(
      conversationArea(page)
        .getByText(
          'Order 4471 is $42.00, delivered Monday, and the carrier flagged it as damaged.',
          {
            exact: false,
          },
        )
        .first(),
    ).toBeInViewport();
    for (const state of ['approved in Reviews', 'running after Reviews']) {
      await captureForDesignReview(page, { route: '/chats/:chat', state, source: SOURCE });
    }

    // The same receipt on a phone (COR-2282 A5). A phone width stacks the list and the chat, so the
    // chat page mounts again, last, after everything this page watched has been checked: the
    // receipt is read from the decision the Bureau recorded, once, with Reviews a link to it.
    await resizeAndSettle(page, { width: 375, height: 812 });
    await expect(decided).toHaveCount(1);
    await expect(decided).toBeVisible();
    await expect(decided.locator('.cinder-approval-card__settled-note')).toHaveText(
      'Approved by you in Reviews, 10:46\u00a0AM',
    );
    await expect(decided.getByRole('link', { name: 'Reviews' })).toHaveAttribute(
      'href',
      /\/reviews\?tab=done&review=bureau%3Aapproval%3A/,
    );
    await captureForDesignReview(page, {
      route: '/chats/:chat',
      state: 'approved in Reviews at 375',
      source: SOURCE,
    });
  });
});

test.describe('an open chat whose approval was denied with a note (18h)', () => {
  const NOTE = 'Check the carrier’s claim first.';
  const THREAD = 'sample-chat-denied-refund';
  const TITLE = 'Please refund order 4398, it arrived damaged.';
  const at = (time: string) => `2026-11-02T${time}${time.includes('.') ? 'Z' : '.000Z'}`;
  const stamped = (time: string) => ({ 'conversationalist:createdAt': at(time) });

  /**
   * What the Bureau answers for a chat in which the person denied the refund of order 4398 and left
   * a note, and the agent then answered from it: the thread holds the denial's record (who, when and
   * the note) on the call's outcome row, and the reply is the agent's own.
   */
  async function serveDeniedChat(page: Page, request: APIRequestContext): Promise<void> {
    // The chat is the refund chat's own kind: the same agent, model and settings the Bureau holds
    // for it, with this chat's identity and times.
    const read = await request.post(`${E2E_SHOWCASE_URL}/bureau/jsonrpc`, {
      data: {
        jsonrpc: '2.0',
        id: 1,
        method: 'bureau.contexts.get',
        params: { contextId: SAMPLE_WORLD_THREADS.refund },
      },
    });
    const real = ((await read.json()) as { result: Record<string, unknown> }).result;
    await page.route('**/jsonrpc', async (route) => {
      const body = JSON.parse(route.request().postData() ?? '{}') as {
        method?: string;
        id?: unknown;
        params?: { contextId?: string };
      };
      if (body.method === 'bureau.contexts.get' && body.params?.contextId === THREAD) {
        await route.fulfill({
          json: {
            jsonrpc: '2.0',
            id: body.id,
            result: {
              ...real,
              id: THREAD,
              title: TITLE,
              lastMessagePreview: 'I haven’t issued it.',
              messageCount: 6,
              createdAt: at('16:38:00'),
              updatedAt: at('16:40:00'),
              activity: 'idle',
            },
          },
        });
        return;
      }
      await route.fallback();
    });
    await page.route(`**/ag-ui/threads/${THREAD}/messages`, (route) =>
      route.fulfill({
        json: {
          threadId: THREAD,
          messages: [
            { id: 'u1', role: 'user', content: TITLE, metadata: stamped('16:38:00') },
            {
              id: 'a1',
              role: 'assistant',
              content: '',
              metadata: stamped('16:39:59.900'),
              toolCalls: [
                {
                  id: 'call-lookup',
                  type: 'function',
                  function: { name: 'lookup-order', arguments: '{"orderId":4398}' },
                },
                {
                  id: 'call-refund',
                  type: 'function',
                  function: {
                    name: 'issue-refund',
                    arguments: '{"orderId":4398,"amount":"$27.25","reason":"Arrived damaged"}',
                  },
                },
              ],
            },
            {
              id: 'r1',
              role: 'tool',
              toolCallId: 'call-lookup',
              content: JSON.stringify({
                amount: '$27.25',
                delivered: 'Friday',
                flagged: 'damaged',
              }),
              metadata: stamped('16:39:59.950'),
            },
            {
              id: 'r2',
              role: 'tool',
              toolCallId: 'call-refund',
              content: `Tool call denied: ${NOTE}`,
              error: `Tool call denied: ${NOTE}`,
              metadata: {
                toolTiming: { startedAt: at('16:39:59.900'), endedAt: at('16:40:00') },
                ...stamped('16:40:00'),
                approvalDecision: {
                  decision: 'deny',
                  decidedBy: 'anonymous:local',
                  decidedAt: at('16:40:00'),
                  reason: NOTE,
                  asked: 'Refund order 4398 for $27.25',
                },
              },
            },
            {
              // The Bureau names a run's reply `<run>:step:<n>`.
              id: 'sample-run-denied-refund:step:2',
              role: 'assistant',
              content: `You denied this refund and said: “${NOTE}” I haven’t issued it, and I’ll wait for the claim before trying again.`,
              metadata: {
                ...stamped('16:40:05'),
                'bureau:replyModel': { provider: 'anthropic', model: 'claude-sonnet-5-5' },
              },
            },
          ],
        },
      }),
    );
    await page.route(`**/ag-ui/threads/${THREAD}/run`, (route) =>
      route.fulfill({
        contentType: 'text/event-stream',
        body: `data: ${JSON.stringify({ type: 'RUN_ERROR', message: 'none', code: 'RUN_NOT_FOUND' })}\n\n`,
      }),
    );
  }

  test('keeps the denial in the transcript as a neutral decision with the note, and the agent’s reply uses it, beside the normal live composer', async ({
    page,
    request,
  }) => {
    await connectProvider(page);
    await serveDeniedChat(page, request);
    await page.clock.setFixedTime(SAMPLE_NOW);
    await resizeAndSettle(page, { width: 1280, height: 900 });
    await page.goto(`/chats/${THREAD}`);

    const denied = page
      .locator('[data-cinder-layout="decision"][data-cinder-state="denied"]')
      // The receipt names the action and its order, not the question it asked.
      .filter({ hasText: '4398' });
    await expect(denied).toBeVisible();
    await expect(denied.locator('.cinder-approval-card__settled-note')).toContainText(
      'Denied by you, 10:40\u00a0AM',
    );
    await expect(
      denied.locator('xpath=following-sibling::*[1][contains(@class, "chat-approval-time")]'),
    ).toHaveCount(0);
    // The reason is quoted once, in the receipt's body, with no Details to open first.
    await expect(denied.locator('.cinder-approval-card__decision-quote')).toContainText(NOTE);
    await expect(denied.locator('.cinder-approval-card__decision-quote')).toContainText(
      'Your note: Check the carrier’s claim first. Sent to the agent as the reason.',
    );
    const refusalOutcome = denied.locator('.cinder-approval-card__result');
    await expect(refusalOutcome).toBeVisible();
    await expect(refusalOutcome).toContainText(
      'No refund issued because approval stopped this call before execution.',
    );
    const deniedRail = conversationArea(page).locator(
      '.chat-tool-call-item[data-cinder-tool-call-status="denied"]',
    );
    const deniedGroup = deniedRail.locator('xpath=ancestor::ol[1]');
    const deniedToggle = deniedGroup.locator('xpath=preceding-sibling::h3[1]').getByRole('button');
    // The receipt says the decision, so the denied step's group arrives closed (COR-2978 R9). Open
    // it to read the step's durable decision facts, and close it again: the capture below shows the
    // chat as it is opened.
    await expect(deniedToggle).toHaveAttribute('aria-expanded', 'false');
    await deniedToggle.click();
    await expect(deniedToggle).toHaveAttribute('aria-expanded', 'true');
    await expect(deniedRail).toBeVisible();
    await expect(deniedRail).toContainText('Asked to use Issue refund 4398');
    await expect(deniedRail).toContainText('Denied by you 10:40\u00a0AM');
    await expect(deniedRail).toContainText('nothing refunded');
    const deniedDuration = deniedToggle.locator('.chat-tool-call-summary-duration');
    await expect(deniedDuration).toBeVisible();
    await expect(deniedDuration).toHaveText('0.1s');
    await expect(
      conversationArea(page).locator(
        '.chat-tool-call-item[data-cinder-tool-call-status="denied"] svg',
      ),
    ).toHaveClass(/lucide-ban/);
    await deniedToggle.click();
    await expect(deniedToggle).toHaveAttribute('aria-expanded', 'false');
    await expect(
      conversationArea(page).getByText(
        `You denied this refund and said: “${NOTE}” I haven’t issued it, and I’ll wait for the claim before trying again.`,
      ),
    ).toBeVisible();
    // The reply's line reads the time, Copy, the model and Reply details the host adds (COR-2281),
    // then Quote message and Regenerate (the latest reply offers all three, each an icon-only
    // button; 16k).
    const details = conversationArea(page)
      .getByRole('group', { name: 'Message details' })
      .filter({
        hasText: /^\s*10:40\sAM\s*Copy\s*Claude Sonnet 5\.5[\s\S]*Quote message\s*Regenerate/,
      });
    await expect(details).toHaveCount(1);
    await expect(details.getByRole('button', { name: 'Copy' })).toBeVisible();
    await expect(details.getByRole('button', { name: 'Quote message' })).toBeVisible();
    // The composer is the normal live one with Send, and the chat is Done.
    const composer = conversationArea(page).getByRole('textbox', { name: 'Message' });
    await expect(composer).toBeEnabled();
    await composer.fill('Thanks.');
    await expect(
      conversationArea(page).getByRole('button', { name: 'Send message' }),
    ).toBeEnabled();
    await expect(page.getByRole('heading', { level: 1, name: TITLE }).locator('..')).toContainText(
      'Done',
    );
    await captureForDesignReview(page, {
      route: '/chats/:chat',
      state: 'denied approval and note',
      source: SOURCE,
    });
  });
});

/** The part of a review row the test reads. */
interface ReviewRow {
  readonly sessionId?: string;
  readonly approval?: { readonly callId?: string };
}
