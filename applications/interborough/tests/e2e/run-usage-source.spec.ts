/**
 * A run's cost text and billing source agree wherever the run is shown (COR-3266): a reply's
 * details, the Run page's rail and the Runs list, for a plan run, a mixed estimate and a run
 * recorded before the Bureau kept either. The host's stub provider bills no one, so the case gives
 * each chat's run the usage the Bureau would record, in the stream the page watches end and in the
 * Bureau's answers about that chat's task, and reads the words where a person does.
 */
import type { APIRequestContext, Page } from '@playwright/test';

import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import { CHAT_COPY } from '~/src/application/copy/chat.ts';
import { COST_COPY, USAGE_COPY } from '~/src/application/copy/cost.ts';
import { RUN_PAGE_COPY } from '~/src/application/copy/runs.ts';
import { rewriteBureauAnswer } from './bureau-answer-support.ts';
import { deleteChats, untilChatLoaded } from './chat-support.ts';
import { E2E_BASE_URL } from './e2e-constants.ts';
import { expect, test } from './fixtures.ts';

type Json = Record<string, unknown>;

const COUNTS = { promptTokens: 1200, completionTokens: 300, totalTokens: 1500 } as const;

const RUNS = [
  {
    run: 'a plan run',
    recorded: { costUsd: null, costIncomplete: true, billing: ['plan'] },
    cost: 'Price unknown',
    billing: 'Subscription plan',
  },
  {
    run: 'a mixed estimate',
    recorded: { costUsd: 0.12, costBasis: 'mixed', billing: ['api-key'] },
    cost: '$0.12 (estimated)',
    billing: 'Your API key',
  },
  { run: 'an older run', recorded: { costUsd: 0.12 }, cost: '$0.12', billing: undefined },
] as const;

/** The chats this case started, which it deletes whether it passed or not. */
const started: string[] = [];
test.afterAll(async () => {
  await deleteChats(started);
});

/** The task the Bureau lists for the chat's one run. */
async function taskOfChat(request: APIRequestContext, contextId: string): Promise<string> {
  const response = await request.post(`${E2E_BASE_URL}/bureau/jsonrpc`, {
    data: { jsonrpc: '2.0', id: 1, method: 'bureau.tasks.list', params: { contextId } },
  });
  const body = (await response.json()) as { result: { tasks: { id: string }[] } };
  const [task] = body.result.tasks;
  if (task === undefined) throw new Error(`The chat ${contextId} has no run.`);
  return task.id;
}

const fact = (page: Page, term: string) =>
  page
    .getByRole('complementary', { name: RUN_PAGE_COPY.detailsHeading })
    .locator('dt', { hasText: new RegExp(`^${term}$`) })
    .locator('xpath=following-sibling::dd[1]');

test('run usage source', async ({ page, request }) => {
  /** What each chat's run is said to have recorded, by the chat. */
  const recorded = new Map<string, Json>();
  let next: Json = {};

  await page.route('**/bureau/ag-ui/agents/**', async (route) => {
    if (route.request().method() !== 'POST') {
      await route.fallback();
      return;
    }
    const { threadId } = route.request().postDataJSON() as { threadId: string };
    recorded.set(threadId, next);
    const response = await route.fetch();
    const entry = {
      inputTokens: COUNTS.promptTokens,
      outputTokens: COUNTS.completionTokens,
      totalTokens: COUNTS.totalTokens,
      ...next,
    };
    // Each event of the stream is one `data:` line of JSON; the run's end carries its usage.
    const stream = await response.text();
    const lines = stream.split('\n').map((line) => {
      if (!line.startsWith('data:')) return line;
      const event = JSON.parse(line.slice('data:'.length)) as Json;
      if (event['type'] !== 'RUN_FINISHED') return line;
      return `data: ${JSON.stringify({ ...event, usage: [entry] })}`;
    });
    await route.fulfill({ response, body: lines.join('\n') });
  });

  const withUsage = (task: Json): Json => {
    const usage = recorded.get(String(task['contextId']));
    return usage === undefined ? task : { ...task, usage: { ...COUNTS, ...usage } };
  };
  await rewriteBureauAnswer(page, 'bureau.tasks.get', withUsage);
  await rewriteBureauAnswer(page, 'bureau.tasks.list', (result) => ({
    ...result,
    tasks: ((result['tasks'] as Json[] | undefined) ?? []).map(withUsage),
  }));

  for (const width of [320, 1440]) {
    await resizeAndSettle(page, { width, height: 900 });
    for (const expected of RUNS) {
      next = expected.recorded;
      await page.goto('/chats/new?agent=demo:assistant');
      await untilChatLoaded(page);
      const composer = page.getByRole('textbox');
      await composer.fill(`Say hello to ${expected.run} at ${String(width)}`);
      await composer.press('Enter');
      const assistant = page.locator('[data-message-role="assistant"]');
      await expect(assistant).toHaveCount(1);
      await assistant.first().hover();
      await page.getByRole('button', { name: CHAT_COPY.replyDetails.action }).first().click();
      const panel = page.getByTestId('reply-details');
      await expect(panel.getByTestId('reply-cost')).toHaveText(expected.cost);
      if (expected.billing === undefined) {
        await expect(panel).not.toContainText(USAGE_COPY.billingSource);
      } else {
        await expect(panel).toContainText(USAGE_COPY.billingSource);
        await expect(panel).toContainText(expected.billing);
      }

      const contextId = [...recorded.keys()].at(-1)!;
      started.push(contextId);
      const taskId = await taskOfChat(request, contextId);

      await page.goto(`/runs/${encodeURIComponent(taskId)}`);
      await expect(fact(page, COST_COPY.label)).toHaveText(expected.cost);
      if (expected.billing === undefined) {
        await expect(fact(page, USAGE_COPY.billingSource)).toHaveCount(0);
      } else {
        await expect(fact(page, USAGE_COPY.billingSource)).toHaveText(expected.billing);
      }

      await page.goto('/runs');
      await expect(page.locator(`[data-run="${taskId}"]`).getByTestId('run-cost')).toHaveText(
        expected.cost,
      );
    }
  }
});
