/**
 * An agent whose payer Codex isn't using (COR-3265), over two real hosts: one pays with an API key,
 * where an agent on the plan can't run, and one is signed in to a (fake) ChatGPT plan, where an agent
 * on the key can't. Only the words a stopped run left are put in the answer here; which run leaves
 * which words is tested in `agent-file-codex-billing.test.ts` and `codex-payer-switch.integration.test.ts`.
 */
import { request as playwrightRequest, type APIRequestContext, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';

import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import { AGENT_EDITOR_COPY, AGENTS_COPY } from '~/src/application/copy/agents.ts';
import { agentDuplicatePath, agentEditPath } from '~/src/lib/agent-paths.ts';
import {
  agentFilePath,
  bureau,
  createAgentFile,
  readAgent,
  removeAgent,
  writeAgentFileAtomically,
} from './agent-support.ts';
import { captureForDesignReview } from './design-review-capture.ts';
import { E2E_BARRIER_URL } from './e2e-constants.ts';
import { expect, test } from './fixtures.ts';

const SOURCE = 'agent-payer-states.spec.ts';
const SETUP = AGENT_EDITOR_COPY.codexSetup;
const PAYERS = [
  {
    payer: 'plan',
    host: '/codex-chat/origin',
    message:
      'This agent is set to use your ChatGPT plan, but Codex isn’t using it now. Sign in with ChatGPT to run it.',
  },
  {
    payer: 'api-key',
    host: '/codex-chat/on-plan',
    message:
      'This agent is set to use your OpenAI API key, but Codex isn’t using it now. Sign out of ChatGPT to run it.',
  },
] as const;
/** What a run stopped by a restart says, when its agent can still run. */
const STOPPED = {
  'account changed':
    'This run started on another account than the one its agent uses now, so it stopped. Send the message again to start a new run.',
  'account not recorded':
    'This run started before Interborough recorded which account pays for it, so it can’t continue after a restart. Send the message again to start a new run.',
  'record unreadable':
    'This run can’t continue after a restart, because the record of the agent it started with can’t be read. Send the message again to start a new run.',
} as const;

/** Edits the file of the agent `id`, and waits until the Bureau says of it the `problem` that makes. */
async function editAgentFile(
  api: APIRequestContext,
  id: string,
  problem: string,
  change: (text: string) => string,
): Promise<void> {
  const file = await agentFilePath(api, id);
  const text = await readFile(file, 'utf8');
  const changed = change(text);
  expect(changed).not.toBe(text);
  await writeAgentFileAtomically(file, changed);
  const problemOf = async () => {
    const agent = await readAgent(api, id);
    return agent.problem?.code;
  };
  await expect.poll(problemOf).toBe(problem);
}

/** The identifier of the last reply in the chat `contextId`, or `undefined` before there is one. */
async function lastReplyOf(api: APIRequestContext, contextId: string): Promise<string | undefined> {
  const response = await api.get(`/bureau/ag-ui/threads/${encodeURIComponent(contextId)}/messages`);
  const { messages = [] } = (await response.json()) as {
    messages?: { id: string; role: string }[];
  };
  return messages.findLast((message) => message.role === 'assistant')?.id;
}

/** The identifier of the chat `page` is on, once its address names it. */
async function openChatOf(page: Page): Promise<string> {
  await expect(page).toHaveURL(/\/chats\/(?!new)[^/?]+$/);
  return decodeURIComponent(new URL(page.url()).pathname.split('/').at(-1)!);
}

/**
 * The host at `path`, with an agent on it that a chat can start until `hold` names another payer, in
 * the file, as a person who edits it would: the Bureau refuses to save one that could not run.
 */
async function prepare(request: APIRequestContext, path: string, id: string) {
  const prepared = await request.get(`${E2E_BARRIER_URL}${path}`);
  expect(prepared.ok()).toBe(true);
  const { origin, workspace } = (await prepared.json()) as { origin: string; workspace: string };
  const api = await playwrightRequest.newContext({ baseURL: origin });
  const create = () =>
    createAgentFile(api, id, {
      name: 'Notes helper',
      description: 'Keeps the project notes current',
      model: 'codex/gpt-5',
      tools: [],
      card: [],
      codex: { workingDirectory: workspace },
    });
  await create();
  return {
    origin,
    api,
    /** Puts the agent back as it was first saved. */
    async restore() {
      await removeAgent(api, id);
      await create();
    },
    async hold(billing: string) {
      await editAgentFile(api, id, 'needs-setup', (text) =>
        // A new Codex agent is saved with the payer Codex used then.
        text.replace(/^( +billing: ).*$/m, `$1${billing}`),
      );
    },
    async close() {
      await removeAgent(api, id);
      await api.dispose();
    },
  };
}

/** Has the page read the chat's last run as one a restart stopped, with `message` as why. */
async function stopLastRun(page: Page, message: string): Promise<void> {
  await page.unrouteAll({ behavior: 'wait' });
  await page.route('**/jsonrpc', async (route) => {
    const call = route.request().postDataJSON() as { method?: string };
    if (call.method !== 'bureau.tasks.list') return route.fallback();
    const response = await route.fetch();
    const body = (await response.json()) as { result: { tasks: object[] } };
    const [last, ...earlier] = body.result.tasks;
    if (last === undefined) return route.fulfill({ response, json: body });
    const stopped = { ...last, status: 'failed', finishReason: null, statusMessage: message };
    return route.fulfill({
      response,
      json: { ...body, result: { ...body.result, tasks: [stopped, ...earlier] } },
    });
  });
}

for (const refusal of ['payer not in use', 'agent deleted'] as const) {
  // The reply ends by itself while the person types, and what they type next is for the message.
  test(`/chats/:chat opens no page for the keys typed as a reply ends, with the ${refusal}`, async ({
    page,
    request,
  }) => {
    const id = `typing-${refusal.replaceAll(' ', '-')}`;
    const { origin, api, hold, restore, close } = await prepare(request, '/codex-chat/origin', id);
    const release = () => request.post(`${E2E_BARRIER_URL}/codex-chat/release-command`);
    try {
      await resizeAndSettle(page, { width: 1280, height: 900 });
      await page.goto(`${origin}/chats/new?agent=${id}`);
      const composer = page.getByRole('textbox', { name: 'Message', exact: true });
      const stop = page.getByRole('button', { name: 'Stop generating' });
      const blocked = page.locator('[data-chat-composer-status="blocked"]');
      await composer.fill('run-command-slow');
      await composer.press('Enter');
      await expect(stop).toBeVisible();
      const chat = `${origin}/chats/${encodeURIComponent(await openChatOf(page))}`;
      if (refusal === 'agent deleted') await removeAgent(api, id);
      else await hold('plan');

      await page.goto(chat);
      await expect(stop).toBeVisible();
      await composer.pressSequentially('And the invoi');
      const released = await release();
      expect(released.ok()).toBe(true);
      await expect(blocked).toBeVisible();
      await expect(blocked.locator('p')).toBeFocused();
      // "c" alone is the shortcut of a new chat.
      for (const key of ['c', 'e', 's', '/', 'Enter', 'Space']) await page.keyboard.press(key);
      await expect(blocked).toBeVisible();
      await expect(page).toHaveURL(chat);
      await expect(page.getByRole('dialog')).toHaveCount(0);
      await page.keyboard.press('Tab');
      await expect(blocked.getByRole('link').first()).toBeFocused();

      await restore();
      await page.goto(chat);
      await expect(composer).toHaveText('And the invoi');
    } finally {
      await release();
      await close();
    }
  });
}

for (const width of [390, 1280]) {
  // What is typed after a Stop by keyboard or mouse is a message, from the first letter: "c" alone is
  // the shortcut of a new chat. A tap leaves the text box alone, because focus there opens a phone's
  // keyboard. Playwright can't tap in Firefox.
  for (const [by, draft] of [
    ['keyboard', ''],
    ['keyboard', 'Check the'],
    ['click', ''],
    ['click', 'Check the'],
    ['tap', ''],
    ['tap', 'Check the'],
  ] as const) {
    test(`Stop by ${by} with "${draft}" typed ${by === 'tap' ? 'opens no keyboard and draws no ring' : 'goes on in the text box'}, at ${width} pixels`, async ({
      browser,
      request,
    }) => {
      const id = `stop-${by}-${draft === '' ? 'empty' : 'draft'}-${width}`;
      const { origin, close } = await prepare(request, '/codex-chat/origin', id);
      const context = await browser.newContext({
        viewport: { width, height: 900 },
        hasTouch: by === 'tap',
      });
      try {
        const page = await context.newPage();
        await page.goto(`${origin}/chats/new?agent=${id}`);
        const composer = page.getByRole('textbox', { name: 'Message', exact: true });
        const stop = page.getByRole('button', { name: 'Stop generating' });
        await composer.fill('hold');
        await composer.press('Enter');
        await expect(stop).toBeVisible();
        await openChatOf(page);
        const chat = page.url();
        await composer.click();
        await page.keyboard.type(draft);
        // The caret is not where the draft goes on.
        await page.keyboard.press('Home');
        const form = page.locator('form.chat-input');
        await expect(form).toHaveAttribute('data-formatting-open');

        if (by === 'tap') {
          await stop.tap();
          await expect(form).toBeFocused();
          await expect(stop).toHaveCount(0);
          await expect(form).toBeFocused();
          await expect(form).not.toHaveAttribute('data-formatting-open');
          const drawn = () =>
            form.evaluate((element) => {
              const { boxShadow, outlineStyle } = getComputedStyle(element);
              return `${boxShadow} ${outlineStyle}`;
            });
          const held = await drawn();
          await form.evaluate((element: HTMLElement) => element.blur());
          // It looks as it does with no focus at all, and unlike a box that takes typing.
          await expect.poll(drawn).toBe(held);
          await composer.focus();
          await expect.poll(drawn).not.toBe(held);
          return;
        }
        if (by === 'keyboard') await stop.press('Enter');
        else await stop.click();
        await page.keyboard.type('can');
        await expect(stop).toHaveCount(0);
        await page.keyboard.type(' you');
        await expect(composer).toBeFocused();
        await expect(composer).toHaveText(`${draft}can you`);
        await expect(page).toHaveURL(chat);
      } finally {
        await context.close();
        await close();
      }
    });
  }

  for (const { payer, host, message } of PAYERS) {
    test(`/agents, /agents/:agent/edit and /agents/new say Codex needs setup for an agent on the ${payer} at ${width} pixels`, async ({
      page,
      request,
      checkA11y,
    }) => {
      const id = `held-${payer}-${width}`;
      const { origin, api, hold, close } = await prepare(request, host, id);
      try {
        await hold(payer);
        await resizeAndSettle(page, { width, height: 900 });
        await page.goto(`${origin}/agents`);
        const row = page.locator(`[data-state="needs-setup"]`);
        await expect(row).toContainText(SETUP.title);
        await expect(row).toContainText(message);
        await expect(page.getByText(AGENTS_COPY.needSetupLabel)).toBeVisible();
        await expect(page.getByText('Invalid file')).toHaveCount(0);
        await checkA11y(`the agents list at ${width}px`);
        await captureForDesignReview(page, {
          route: '/agents',
          state: `needs-setup-${payer}`,
          source: SOURCE,
        });

        await page.goto(`${origin}${agentEditPath(id)}`);
        const notice = page.getByTestId('agent-codex-setup');
        await expect(notice).toContainText(message);
        await expect(notice.getByRole('link', { name: SETUP.action })).toHaveAttribute(
          'href',
          '/settings/models',
        );
        await expect(page.getByTestId('agent-payer')).toContainText(`codex.billing: ${payer}`);
        await checkA11y(`the editor at ${width}px`);
        await captureForDesignReview(page, {
          route: '/agents/:agent/edit',
          state: `needs-setup-${payer}`,
          source: SOURCE,
        });

        await page.goto(`${origin}${agentDuplicatePath(id)}`);
        await expect(page.getByTestId('agent-codex-setup')).toContainText(SETUP.copy);
        await expect(page.getByTestId('agent-try-provider')).toHaveCount(0);
        const save = page.getByRole('button', { name: AGENT_EDITOR_COPY.createAction });
        await expect(save).toBeEnabled();
        await checkA11y(`the copy form at ${width}px`);
        await captureForDesignReview(page, {
          route: '/agents/new',
          state: `copy-needs-setup-${payer}`,
          source: SOURCE,
        });

        // It does save, before its payer can be used.
        await save.click();
        await expect(page).toHaveURL(/\/agents\/(?!new)[^/?]+$/);
        await removeAgent(api, decodeURIComponent(new URL(page.url()).pathname.split('/').at(-1)!));
      } finally {
        await close();
      }
    });

    test(`/agents/:agent/edit says who pays, and /chats/:chat and its stopped run say why an agent on the ${payer} can’t run, at ${width} pixels`, async ({
      page,
      request,
      checkA11y,
    }) => {
      const id = `chat-${payer}-${width}`;
      const { origin, hold, close } = await prepare(request, host, id);
      try {
        await resizeAndSettle(page, { width, height: 900 });
        await page.goto(`${origin}${agentEditPath(id)}`);
        // Until then the file names the payer it was saved with, which is the one Codex uses.
        await expect(page.getByTestId('agent-payer')).toHaveText(
          payer === 'plan'
            ? 'Codex runs this agent on your OpenAI API key.'
            : 'Codex runs this agent on your ChatGPT plan.',
        );
        await captureForDesignReview(page, {
          route: '/agents/:agent/edit',
          state: `who-pays-before-${payer}`,
          source: SOURCE,
        });

        await page.goto(`${origin}/chats/new?agent=${id}`);
        const composer = page.getByRole('textbox', { name: 'Message', exact: true });
        await composer.fill('Tidy the notes');
        await composer.press('Enter');
        const transcript = page.getByRole('log', { name: 'Messages' });
        await expect(transcript.getByText('ready', { exact: true })).toBeVisible();
        const chat = `${origin}/chats/${encodeURIComponent(await openChatOf(page))}`;

        if (payer === 'plan') {
          for (const [state, says] of Object.entries(STOPPED)) {
            await stopLastRun(page, says);
            await page.goto(chat);
            await expect(transcript.getByText(says)).toBeVisible();
            await captureForDesignReview(page, {
              route: '/chats/:chat',
              state: `stopped, ${state}`,
              source: SOURCE,
            });
          }
          await page.unrouteAll({ behavior: 'wait' });
        }

        await hold(payer);
        const blocked = page.locator('[data-chat-composer-status="blocked"]');
        await page.goto(chat);
        await expect(blocked).toContainText(message);
        await expect(blocked.getByRole('link', { name: SETUP.action })).toHaveAttribute(
          'href',
          '/settings/models',
        );
        await expect(composer).toHaveCount(0);
        await checkA11y(`a refused chat at ${width}px`);
        await captureForDesignReview(page, {
          route: '/chats/:chat',
          state: `refused, ${payer}`,
          source: SOURCE,
        });

        await stopLastRun(page, message);
        await page.goto(chat);
        await expect(transcript.getByText(message)).toBeVisible();
        await expect(blocked).toContainText(message);
        await captureForDesignReview(page, {
          route: '/chats/:chat',
          state: `stopped, ${payer}`,
          source: SOURCE,
        });
      } finally {
        await page.unrouteAll({ behavior: 'wait' });
        await close();
      }
    });

    // The reply that was going when the payer changed may finish on the one it started with.
    test(`/chats/:chat keeps Stop until the reply ends, for an agent on the ${payer} at ${width} pixels`, async ({
      page,
      request,
      checkA11y,
    }) => {
      const id = `going-${payer}-${width}`;
      const { origin, hold, close } = await prepare(request, host, id);
      try {
        await resizeAndSettle(page, { width, height: 900 });
        await page.goto(`${origin}/chats/new?agent=${id}`);
        const composer = page.getByRole('textbox', { name: 'Message', exact: true });
        const stop = page.getByRole('button', { name: 'Stop generating' });
        const blocked = page.locator('[data-chat-composer-status="blocked"]');
        await composer.fill('hold');
        await composer.press('Enter');
        await expect(stop).toBeVisible();
        const chat = `${origin}/chats/${encodeURIComponent(await openChatOf(page))}`;

        await page.goto(`${origin}/settings/models`);
        await hold(payer);
        await page.goto(chat);
        await expect(stop).toBeVisible();
        // With a draft, Stop is beside Send, and without one it is in Send's place.
        if (payer === 'plan') await composer.fill('And the invoices');
        await expect(blocked).toHaveCount(0);
        await checkA11y(`a chat whose reply goes on at ${width}px`);
        await captureForDesignReview(page, {
          route: '/chats/:chat',
          state: `reply going on, ${payer}`,
          source: SOURCE,
        });

        await stop.click();
        await expect(blocked).toContainText(message);
        await expect(composer).toHaveCount(0);
        await expect(blocked.getByText(message)).toBeFocused();
        await captureForDesignReview(page, {
          route: '/chats/:chat',
          state: `reply stopped, ${payer}`,
          source: SOURCE,
        });
      } finally {
        await close();
      }
    });
  }

  // No Codex chat can be branched, so the fork that can't run is of an agent on a model of its own.
  // One on a ChatGPT model the person may not use answers as one no provider here offers does.
  test(`/chats/:chat and its fork tell a person only that the agent isn’t available, at ${width} pixels`, async ({
    page,
    request,
    checkA11y,
  }) => {
    const id = `withheld-${width}`;
    await createAgentFile(request, id, { name: 'Notes helper', tools: [], card: [] });
    try {
      await resizeAndSettle(page, { width, height: 900 });
      await page.goto(`/chats/new?agent=${id}`);
      const composer = page.getByRole('textbox', { name: 'Message', exact: true });
      await composer.fill('Tidy the notes');
      await composer.press('Enter');
      const contextId = await openChatOf(page);
      await expect.poll(() => lastReplyOf(request, contextId)).toBeDefined();
      const forked = await bureau(request, 'bureau.contexts.fork', {
        contextId,
        throughMessageId: await lastReplyOf(request, contextId),
        commandId: `fork-${crypto.randomUUID()}`,
      });
      expect(forked.fault).toBeUndefined();
      const { contextId: fork } = forked.result as { contextId: string };
      await editAgentFile(request, id, 'unknown-model', (text) =>
        text.replace(/^model: .*$/m, 'model: chatgpt/gpt-4.1'),
      );

      for (const [state, thread] of [
        ['agent not available', contextId],
        ['fork, agent not available', fork],
      ] as const) {
        await page.goto(`/chats/${encodeURIComponent(thread)}`);
        const blocked = page.locator('[data-chat-composer-status="blocked"]');
        await expect(blocked).toContainText('This agent isn’t available to you.');
        await expect(blocked.getByRole('link', { name: SETUP.action })).toHaveCount(0);
        await expect(composer).toHaveCount(0);
        await expect(page.getByText(/ChatGPT|gpt-4/)).toHaveCount(0);
        await checkA11y(`a chat whose ${state} at ${width}px`);
        await captureForDesignReview(page, { route: '/chats/:chat', state, source: SOURCE });
      }
    } finally {
      await removeAgent(request, id);
    }
  });
}
