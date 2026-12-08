/**
 * What the chat specs that draw a state the sample world does not hold share
 * (`chat-states.spec.ts`, `chat-new-workflows.spec.ts`): the host's provider list answered as it
 * would with a key in place, and a chat from `fixtures/chat-states.ts` opened by answering the
 * Bureau's own operations with the records such a chat would have.
 */
import type { APIRequestContext, Page, Route } from '@playwright/test';

import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import {
  contextOf,
  messagesOf,
  STATES_CONTEXT_WINDOW,
  tasksOf,
  threadOf,
  type StatesChat,
} from '~/fixtures/chat-states.ts';
import { SAMPLE_NOW } from '~/fixtures/sample-now.ts';
import { SAMPLE_WORLD_THREADS } from '~/fixtures/sample-world-records.ts';
import { E2E_SHOWCASE_URL } from './e2e-constants.ts';
import { expandToolCalls } from './expand-tool-calls.ts';
import { expect } from './fixtures.ts';

/**
 * Holds `chat`'s run stream open, as a live run's is: the page's attach to the thread is answered
 * with a run that has started, with the thread's messages, and never ends. Call it before the chat
 * is opened.
 */
export async function holdRunStream(page: Page, chat: StatesChat, runId: string): Promise<void> {
  await page.addInitScript(
    ({ threadId, heldRunId, messages }) => {
      const original = window.fetch.bind(window);
      const holding = async (
        input: Parameters<typeof fetch>[0],
        init?: Parameters<typeof fetch>[1],
      ): Promise<Response> => {
        const url =
          typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        if (!url.includes(`/ag-ui/threads/${threadId}/run`)) return original(input, init);
        const encoder = new TextEncoder();
        return new Response(
          new ReadableStream({
            start(controller) {
              // The run starts and the thread's messages arrive, so the chat finishes loading;
              // only the end of the run is held back.
              for (const frame of [
                { type: 'RUN_STARTED', threadId, runId: heldRunId },
                { type: 'MESSAGES_SNAPSHOT', messages },
              ]) {
                controller.enqueue(encoder.encode(`data: ${JSON.stringify(frame)}\n\n`));
              }
            },
          }),
          { headers: { 'content-type': 'text/event-stream' } },
        );
      };
      window.fetch = Object.assign(holding, { preconnect: window.fetch.preconnect });
    },
    { threadId: threadOf(chat), heldRunId: runId, messages: messagesOf(chat) },
  );
}

/** Answers the host's provider list as it would with a key in place. */
export async function connectProvider(page: Page): Promise<void> {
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

/**
 * Provider connected, as the board draws it: the host lists a key, and the Bureau lists Claude
 * Sonnet 5.5 for each model agent, which is what the Model select reads.
 */
export async function connectProviderWithModels(page: Page): Promise<void> {
  await connectProvider(page);
  await page.route('**/jsonrpc', async (route) => {
    const body = JSON.parse(route.request().postData() ?? '{}') as {
      method?: string;
      id?: unknown;
    };
    if (body.method !== 'bureau.agents.models') {
      await route.fallback();
      return;
    }
    const sonnet = {
      provider: 'anthropic',
      model: 'claude-sonnet-5-5',
      displayName: 'Claude Sonnet 5.5',
    };
    await route.fulfill({
      json: {
        jsonrpc: '2.0',
        id: body.id,
        result: { selectable: true, models: [sonnet], default: sonnet },
      },
    });
  });
}

/** What a request to the Bureau's JSON-RPC mount asks. */
interface Operation {
  readonly method?: string;
  readonly id?: unknown;
  readonly params?: { readonly contextId?: string };
}

const operationOf = (route: Route): Operation =>
  JSON.parse(route.request().postData() ?? '{}') as Operation;

/** The sample world’s durable failed workflow run, which Chat’s failure link can open. */
async function failedRunId(request: APIRequestContext): Promise<string> {
  const response = await request.post(`${E2E_SHOWCASE_URL}/bureau/jsonrpc`, {
    data: {
      jsonrpc: '2.0',
      id: 1,
      method: 'bureau.workflows.runs.list',
      params: { workflow: 'release-notes', limit: 10 },
    },
  });
  const body = (await response.json()) as {
    result?: { runs?: Array<{ id?: unknown; status?: unknown }> };
  };
  const run = body.result?.runs?.find((candidate) => candidate.status === 'failed');
  if (typeof run?.id !== 'string')
    throw new Error('The sample world has no failed Release notes run.');
  return run.id;
}

/** Opens `path` at 1280 pixels on the sample clock (or at `now`) and waits until the page holds its state. */
export async function open(
  page: Page,
  path: string,
  now: string | number = SAMPLE_NOW,
): Promise<void> {
  await page.clock.setFixedTime(now);
  await resizeAndSettle(page, { width: 1280, height: 900 });
  await page.goto(path);
}

/**
 * Opens one of the board's chats the sample world does not hold: the Bureau answers for its record,
 * its thread and its runs as it would for a chat it held, and the run it would attach to is not
 * there, which is how a chat answers once its run is no longer live.
 */
export async function openStatesChat(
  page: Page,
  request: APIRequestContext,
  chat: StatesChat,
  now: string | number = SAMPLE_NOW,
  /** Fields of the chat's record to answer differently, such as the Bureau's `activity`. */
  contextOverrides: Record<string, unknown> = {},
  /**
   * A state with only a grouped approval has no ordinary tool timeline to open. Callers opt out
   * only when their assertions prove that grouped shape.
   */
  openToolCalls = true,
): Promise<{ readonly failedRunId?: string }> {
  const read = await request.post(`${E2E_SHOWCASE_URL}/bureau/jsonrpc`, {
    data: {
      jsonrpc: '2.0',
      id: 1,
      method: 'bureau.contexts.get',
      params: { contextId: SAMPLE_WORLD_THREADS.refund },
    },
  });
  const kind = ((await read.json()) as { result: Record<string, unknown> }).result;
  const thread = threadOf(chat);
  const context = { ...contextOf(chat, kind), ...contextOverrides };
  const explanationRunId = chat === 'failed-partway' ? await failedRunId(request) : undefined;
  const tasks = tasksOf(chat).map((task) =>
    explanationRunId === undefined ? task : { ...task, id: explanationRunId },
  );
  await page.route('**/jsonrpc', async (route) => {
    const body = operationOf(route);
    // The chat list and the bell read the Bureau's recent runs of every chat; this chat's run is
    // among them, so its row says what became of the run (Failed, for a reply that stopped).
    if (body.method === 'bureau.tasks.list' && body.params?.contextId === undefined) {
      const response = await route.fetch();
      const listed = (await response.json()) as {
        result?: { tasks?: Record<string, unknown>[] };
      };
      await route.fulfill({
        response,
        json: {
          ...listed,
          result: {
            ...listed.result,
            tasks: [...tasks, ...(listed.result?.tasks ?? [])],
          },
        },
      });
      return;
    }
    if (body.params?.contextId !== thread) {
      await route.fallback();
      return;
    }
    if (body.method === 'bureau.contexts.get') {
      await route.fulfill({ json: { jsonrpc: '2.0', id: body.id, result: context } });
      return;
    }
    if (body.method === 'bureau.contexts.window') {
      await route.fulfill({
        json: { jsonrpc: '2.0', id: body.id, result: STATES_CONTEXT_WINDOW },
      });
      return;
    }
    if (body.method === 'bureau.tasks.list') {
      await route.fulfill({
        json: {
          jsonrpc: '2.0',
          id: body.id,
          result: { tasks, nextPageToken: null },
        },
      });
      return;
    }
    await route.fallback();
  });
  await page.route(`**/ag-ui/threads/${thread}/messages`, (route) =>
    route.fulfill({ json: { threadId: thread, messages: messagesOf(chat) } }),
  );
  await page.route(`**/ag-ui/threads/${thread}/run`, (route) =>
    route.fulfill({
      contentType: 'text/event-stream',
      body: `data: ${JSON.stringify({ type: 'RUN_ERROR', message: 'none', code: 'RUN_NOT_FOUND' })}\n\n`,
    }),
  );
  await open(page, `/chats/${thread}`, now);
  await expect(page.locator('[data-view="chat"]')).toHaveAttribute('data-state', 'ready');
  // A turn's steps are drawn once their group is open; the board's frames read them open.
  if (openToolCalls && JSON.stringify(messagesOf(chat)).includes('"toolCalls"')) {
    await expandToolCalls(page);
  }
  return explanationRunId === undefined ? {} : { failedRunId: explanationRunId };
}
