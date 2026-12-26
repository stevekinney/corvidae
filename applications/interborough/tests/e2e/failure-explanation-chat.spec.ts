/**
 * Chat opens the failure explanation inline (COR-2543). A scripted agent asked to explain a failed
 * run calls `bureau:tasks-explain` on it, and Chat draws the failure explanation panel over that
 * call's result, in the tool-call row, from the answer the Bureau stored: the sentence,
 * the tries and what to do next.
 *
 * Captured for the design review in `/chats/:chat`'s `failure explanation inline` state. Not run on
 * this host (the browser suites run on GitHub, `main.yml`).
 */
import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import { deleteChats, newThreadId, runToEnd } from './chat-support.ts';
import { captureForDesignReview } from './design-review-capture.ts';
import {
  EXPLAINER_AGENT_NAME,
  FAILING_AGENT_NAME,
  PLAN_LIMIT_AGENT_NAME,
  PLAN_LIMIT_PARTIAL_REPLY,
  PLAN_LIMIT_RETRIED_REPLY,
} from './failure-explanation-agents.ts';
import { expect, test } from './fixtures.ts';
import { tasksOfSession } from './task-support.ts';

test.describe('/chats/:chat, the failure explanation in Chat', () => {
  const threads: string[] = [];

  test.afterEach(async () => {
    await deleteChats(threads.splice(0));
  });

  test('opens inline over the result of bureau:tasks-explain for a failed run', async ({
    page,
    request,
  }) => {
    const failing = newThreadId('failure-explanation-failed');
    threads.push(failing);
    await runToEnd(request, FAILING_AGENT_NAME, failing, 'Fail on purpose.');
    const [failed] = await tasksOfSession(request, failing);
    expect(failed?.status).toBe('failed');

    // The run is the owner's own, so the explainer, running as the same owner, may read it.
    const thread = newThreadId('failure-explanation-chat');
    threads.push(thread);
    await runToEnd(request, EXPLAINER_AGENT_NAME, thread, `Explain run ${failed!.id}`);
    await page.goto(`/chats/${thread}`);

    const frame = page.frameLocator('iframe[title="Failure explanation"]');
    await expect(
      frame.getByRole('heading', { level: 1, name: 'Why this run failed' }),
    ).toBeVisible();
    await expect(frame.locator('[data-explanation="summary"]')).toHaveText(
      /^The (step “.+”|run) failed (because|for) /,
    );
    await expect(frame.locator('[data-explanation="remediation"]')).toContainText(
      'What to do next.',
    );
    await expect(
      page
        .locator('.chat-tool-call-timeline')
        .getByRole('listitem')
        .filter({ has: page.locator('iframe[title="Failure explanation"]') }),
    ).toHaveCount(1);
    await captureForDesignReview(page, {
      route: '/chats/:chat',
      state: 'failure explanation inline',
      source: 'failure-explanation-chat.spec.ts',
    });
  });

  for (const width of [375, 1280]) {
    test(`/chats/:chat shows the plan-limit recovery before an answer at ${width} pixels`, async ({
      page,
      request,
    }) => {
      const thread = newThreadId('chatgpt-plan-limit');
      threads.push(thread);
      await runToEnd(request, PLAN_LIMIT_AGENT_NAME, thread, 'Summarize my notes.');
      await resizeAndSettle(page, { width, height: 900 });
      await page.goto(`/chats/${thread}`);
      const failure = page
        .getByRole('alert')
        .filter({ hasText: 'Your ChatGPT plan reached its usage limit' });
      await expect(failure).toBeVisible();
      await expect(failure).toContainText('Failed before an answer.');
      await expect(failure.getByRole('button', { name: 'Retry', exact: true })).toBeVisible();
      await captureForDesignReview(page, {
        route: '/chats/:chat',
        state: 'chatgpt-plan-limit-before-answer',
        source: 'failure-explanation-chat.spec.ts',
      });
      await failure.getByRole('link', { name: 'Use an API key' }).click();
      await expect(page.getByRole('dialog', { name: 'Connect OpenAI' })).toBeVisible();
    });
  }

  test('/runs/:run and /runs show the same ChatGPT plan failure', async ({ page, request }) => {
    const thread = newThreadId('chatgpt-plan-limit-runs');
    threads.push(thread);
    await runToEnd(request, PLAN_LIMIT_AGENT_NAME, thread, 'Summarize the meeting.');
    const [run] = await tasksOfSession(request, thread);
    if (run?.status !== 'failed') throw new Error('Expected a failed plan-backed run.');
    const title = 'Your ChatGPT plan reached its usage limit';

    await page.goto(`/runs/${encodeURIComponent(run.id)}`);
    await expect(page.locator('main').getByText(title, { exact: true }).first()).toBeVisible();
    await captureForDesignReview(page, {
      route: '/runs/:run',
      state: 'ChatGPT plan limit in run details',
      source: 'failure-explanation-chat.spec.ts',
    });

    await page.goto('/runs');
    const row = page.locator(`[data-run=${JSON.stringify(run.id)}]`);
    await expect(row).toContainText(title);
    await captureForDesignReview(page, {
      route: '/runs',
      state: 'ChatGPT plan limit in run list',
      source: 'failure-explanation-chat.spec.ts',
    });
  });

  test('keeps a completed part of the reply when the next step reaches the ChatGPT plan limit', async ({
    page,
    request,
  }) => {
    const thread = newThreadId('chatgpt-plan-limit-partial');
    threads.push(thread);
    await runToEnd(request, PLAN_LIMIT_AGENT_NAME, thread, 'Two sections of my notes.');
    await page.goto(`/chats/${thread}`);
    const messages = page.getByRole('log', { name: 'Messages' });
    const partial = messages.getByText(PLAN_LIMIT_PARTIAL_REPLY, { exact: true });
    await expect(partial).toBeVisible();
    const failure = page.getByRole('note', { name: 'Your ChatGPT plan reached its usage limit' });
    await expect(failure).toContainText('This answer is incomplete.');
    await expect(failure).toContainText('Retry keeps what was written so far.');
    await expect(failure.getByRole('button', { name: 'Retry', exact: true })).toBeVisible();
    await captureForDesignReview(page, {
      route: '/chats/:chat',
      state: 'chatgpt-plan-limit-after-completed-step',
      source: 'failure-explanation-chat.spec.ts',
    });
    await failure.getByRole('button', { name: 'Retry', exact: true }).click();
    const retryReply = messages.getByText(PLAN_LIMIT_RETRIED_REPLY, { exact: true });
    await expect(retryReply).toHaveCount(1);
    await expect(retryReply).toBeVisible();
    await expect(partial).toHaveCount(1);
  });

  test('the ineligible ChatGPT plan failure names the affected account and links to model settings', async ({
    page,
    request,
  }) => {
    const thread = newThreadId('chatgpt-plan-ineligible');
    threads.push(thread);
    await page.route('**/host/chatgpt', (route) =>
      route.fulfill({
        json: {
          available: true,
          pending: false,
          signedIn: false,
          email: 'ada@example.test',
          planUse: 'not_granted',
          models: [],
        },
      }),
    );
    await runToEnd(request, PLAN_LIMIT_AGENT_NAME, thread, 'Ineligible account.');
    await page.goto(`/chats/${thread}`);
    const failure = page
      .getByRole('alert')
      .filter({ hasText: 'This ChatGPT account can’t be used for agent runs' });
    await expect(failure).toContainText(
      'The plan of ada@example.test doesn’t include use outside ChatGPT.',
    );
    await captureForDesignReview(page, {
      route: '/chats/:chat',
      state: 'chatgpt-plan-ineligible',
      source: 'failure-explanation-chat.spec.ts',
    });
    await failure.getByRole('link', { name: 'Open model settings' }).click();
    await expect(page).toHaveURL(/\/settings\/models$/);
  });

  test('an expired ChatGPT connection can be restored from the chat by another window’s sign-in', async ({
    page,
    request,
  }) => {
    const thread = newThreadId('chatgpt-plan-expired');
    threads.push(thread);
    let connection = {
      available: true,
      pending: false,
      signedIn: false,
      expired: true,
      attempt: { id: 'old-attempt', outcome: 'failed' },
      models: [],
    };
    await page.route('**/host/chatgpt', (route) => route.fulfill({ json: connection }));
    await page.route('**/host/chatgpt/sign-in', (route) => {
      connection = {
        ...connection,
        pending: true,
        attempt: { id: 'chat-attempt', outcome: 'pending' },
      };
      return route.fulfill({
        json: {
          attemptId: 'chat-attempt',
          authorizationUrl: 'https://auth.openai.com/api/accounts/authorize?fixture=true',
        },
      });
    });
    await page
      .context()
      .route('https://auth.openai.com/api/accounts/authorize?*', (route) =>
        route.fulfill({ contentType: 'text/html', body: 'ChatGPT sign-in fixture' }),
      );
    await runToEnd(request, PLAN_LIMIT_AGENT_NAME, thread, 'Two sections with an expired account.');
    await page.goto(`/chats/${thread}`);
    const messages = page.getByRole('log', { name: 'Messages' });
    const partial = messages.getByText(PLAN_LIMIT_PARTIAL_REPLY, { exact: true });
    await expect(partial).toBeVisible();
    const failure = page.getByRole('note', { name: 'Your ChatGPT sign-in expired' });
    await expect(failure).toContainText('This answer is incomplete.');
    const signIn = failure.getByRole('button', { name: 'Sign in again', exact: true });
    await expect(signIn).toBeVisible();
    await captureForDesignReview(page, {
      route: '/chats/:chat',
      state: 'chatgpt-plan-expired',
      source: 'failure-explanation-chat.spec.ts',
    });

    const popup = page.waitForEvent('popup');
    await signIn.click();
    const signInPage = await popup;
    await expect(failure.getByRole('button', { name: 'Signing in…' })).toBeDisabled();
    connection = {
      ...connection,
      pending: false,
      signedIn: true,
      expired: false,
      attempt: { id: 'superseding-attempt', outcome: 'completed' },
    };
    const retry = failure.getByRole('button', { name: 'Retry', exact: true });
    await expect(retry).toBeEnabled();
    await retry.click();
    const retryReply = messages.getByText(PLAN_LIMIT_RETRIED_REPLY, { exact: true });
    await expect(retryReply).toHaveCount(1);
    await expect(retryReply).toBeVisible();
    await expect(partial).toHaveCount(1);
    await expect(page).toHaveURL(new RegExp(`/chats/${thread}$`));
    await signInPage.close();
  });
});
