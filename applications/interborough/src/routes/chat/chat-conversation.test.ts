/**
 * The conversation page over stubbed Bureau requests: a new chat chooses its agent above the
 * composer and becomes its session when the run starts, and an existing session shows its header,
 * its transcript, and the approvals it waits on.
 */
import { QueryClient } from '@tanstack/svelte-query';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/svelte';
import { afterEach, beforeEach, describe, expect, jest, spyOn, test } from 'bun:test';
import { Window } from 'happy-dom';

import { replaceTextIn } from '@lostgradient/testing/content-editable';
import { quietFor } from '@lostgradient/testing/wait-until';
import { CHAT_COPY } from '~/src/application/copy/chat.ts';
import { toolApprovalFixture } from '~/src/lib/bureau-fixtures.test-support.ts';
import { readyAgent, StubFault } from '~/src/lib/bureau-stub.test-support.ts';
import { settle, until } from '~/src/lib/fake-timers.test-support.ts';
import { chooseOption, optionLabels } from '~/src/lib/listbox.test-support.ts';
import { BureauEventSource } from '~/src/lib/live-source/bureau-event-source.svelte.ts';
import {
  envelopeChunk,
  EventStreamHub,
  REPLAY_COMPLETE_CHUNK,
} from '~/src/lib/live-source/event-stream-hub.test-support.ts';
import QueryPage from '~/src/lib/query-page.test-harness.svelte';
import {
  AGENT,
  bureau as bureauOf,
  composerEditorOf,
  composerTextOf,
  CONTEXT,
  landAt,
  loadedComposer,
  typeInComposer,
} from '~/src/lib/route-component.test-support.ts';
import { router } from '~/src/lib/router.svelte.ts';
import ChatConversation from './chat-conversation.svelte';
import { handOffFirstMessage, takeFirstMessage } from './new-chat-handoff.ts';

/**
 * The most times any test here lets the page read a session's title. The page reads it when it
 * opens and once more when a run ends, so a test reaches the cap only when the page reads it in a
 * loop: it asks again each time an answer lands, so no timer ever runs, and a test that waits on
 * one waits for ever instead of failing. The read past the cap never answers, which stops the loop
 * where it is, and the afterEach below fails the test that made it.
 */
const CONTEXT_READ_CAP = 6;
let contextReads = 0;

/** `bureau` from the shared support, with every test's reads of the session counted and capped. */
function bureau(
  answers: Parameters<typeof bureauOf>[0],
  other: Parameters<typeof bureauOf>[1] = () => undefined,
): ReturnType<typeof bureauOf> {
  return bureauOf(answers, (url, init) => {
    if (typeof init?.body === 'string' && init.body.includes('"bureau.contexts.get"')) {
      contextReads += 1;
      if (contextReads > CONTEXT_READ_CAP) return new Response(new ReadableStream({ start() {} }));
    }
    return other(url, init);
  });
}

let restore: (() => void) | undefined;
beforeEach(() => {
  contextReads = 0;
});
afterEach(() => {
  cleanup();
  jest.useRealTimers();
  restore?.();
  restore = undefined;
  expect(contextReads).toBeLessThanOrEqual(CONTEXT_READ_CAP);
});

const RESEARCHER = { ...AGENT, name: 'researcher', displayName: 'Researcher', kind: 'file' };
const INTERNAL = {
  ...AGENT,
  name: 'internal',
  displayName: 'Internal',
  a2a: true,
};

const mount = (props: Record<string, unknown>) =>
  render(QueryPage, { props: { page: ChatConversation, pageProps: props } } as never);

const sse = (events: readonly unknown[]) =>
  new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(''), {
    headers: { 'content-type': 'text/event-stream' },
  });

async function sendMessage(container: HTMLElement, text: string): Promise<void> {
  const box = await loadedComposer(container);
  await replaceTextIn(box, text);
  await fireEvent.keyDown(box, { key: 'Enter' });
}

/** The native conversation specimen at each phone width the review capture needs. */
function phoneCapture(width: number): void {
  if (!(window instanceof Window)) throw new Error('expected a happy-dom test window');
  window.happyDOM.setViewport({ width, height: 640 });
}

describe('a new chat', () => {
  const served = (runs: string[] = []) =>
    bureau(
      {
        'bureau.agents.list': () => ({ agents: [AGENT, RESEARCHER, INTERNAL] }),
        'bureau.contexts.get': () => ({ ...CONTEXT, id: 'thread-1', title: 'Hello there' }),
      },
      (url, init) => {
        if (!url.includes('/ag-ui/agents/')) return undefined;
        runs.push(url);
        const body = typeof init?.body === 'string' ? init.body : '{}';
        const input: { threadId: string; runId: string } = JSON.parse(body);
        return sse([
          { type: 'RUN_STARTED', threadId: input.threadId, runId: input.runId },
          { type: 'TEXT_MESSAGE_START', messageId: 'reply', role: 'assistant' },
          { type: 'TEXT_MESSAGE_CONTENT', messageId: 'reply', delta: 'Hi.' },
          { type: 'TEXT_MESSAGE_END', messageId: 'reply' },
          {
            type: 'RUN_FINISHED',
            threadId: input.threadId,
            runId: input.runId,
            outcome: { type: 'success' },
          },
        ]);
      },
    );

  test('offers every listed agent in a list inside the composer, starting from the agent it was given', async () => {
    restore = served().restore;
    landAt('/chats/new');

    const { container, findByRole } = mount({
      sessionId: 'thread-1',
      title: null,
      agentName: 'assistant',
      isNew: true,
    });

    const agent = await findByRole('combobox', { name: 'Agent' });
    // The list fills once the Bureau has said which agents there are.
    await waitFor(() => expect(agent.textContent).toMatch(/assistant/i));
    const names = await optionLabels(container, 'weft-chat-agent');
    expect(names).toContain('Researcher');
    // An agent that opts into A2A takes a chat as any other does.
    expect(names).toContain('Internal');
  });

  test('puts the agent select at the top of the composer, with no header over the page', async () => {
    restore = served().restore;
    landAt('/chats/new');

    const { container, findByRole } = mount({
      sessionId: 'thread-1',
      title: null,
      agentName: 'assistant',
      isNew: true,
    });

    const select = await findByRole('combobox', { name: 'Agent' });
    expect(select.closest('.chat-input-header')).not.toBeNull();
    expect(select.closest('.ib-agent-select')).not.toBeNull();
    expect(select.classList.contains('select-variant-ghost')).toBe(true);
    // The greeting is the page's title: there is no header, and so no agent control in one.
    expect(container.querySelector('[data-testid="chat-header"]')).toBeNull();
    // The agent first, then the one setting a scripted agent has, and the Send beside it.
    const row = container.querySelector('.chat-input-footer-left')!;
    expect(row.querySelector('#weft-chat-permission')).not.toBeNull();
    expect(row.querySelector('#weft-chat-agent')).toBeNull();
  });

  test('greets with the agent, offers its prompts under the composer, and shows the other agents as one row', async () => {
    restore = bureau({
      'bureau.agents.list': () => ({
        agents: [
          { ...AGENT, examples: ['Say hello', 'Plan the week', 'Summarise it', 'A fourth one'] },
          { ...RESEARCHER, description: 'Finds things.', examples: ['Find the latest filing'] },
          INTERNAL,
        ],
      }),
    }).restore;
    landAt('/chats/new');

    const { findByTestId, findByRole, queryByRole } = mount({
      sessionId: 'thread-1',
      title: null,
      agentName: 'assistant',
      isNew: true,
    });

    const welcome = await findByTestId('new-chat-welcome');
    await waitFor(() => expect(welcome.textContent).toContain(AGENT.description));
    // The greeting is the page's one title, under the avatar of the agent the chat is with.
    expect(welcome.querySelectorAll('h1')).toHaveLength(1);
    expect(welcome.querySelector('h1')?.textContent?.trim()).toBe(
      `What should ${AGENT.displayName} do?`,
    );
    expect(welcome.querySelector('.ib-chat-avatar')).not.toBeNull();
    // The prompts are under the composer, up to three, as buttons after a "Try" lead, and an agent
    // that suggests none shows none.
    const group = await findByRole('group', { name: 'Example prompts' });
    expect(
      [...group.querySelectorAll('button')].map((button) => button.textContent?.trim()),
    ).toEqual(['Say hello', 'Plan the week', 'Summarise it']);
    expect(group.textContent).toMatch(/^Try/);
    // The other agents are one row of buttons to choose from, each with its avatar, and the
    // selected agent is not repeated.
    const others = await findByRole('group', { name: 'Or chat with' });
    expect(
      [...others.querySelectorAll('button')].map((button) =>
        button.textContent?.replaceAll(/\s+/g, ' ').trim(),
      ),
    ).toEqual(['R Researcher', 'I Internal']);
    expect(others.querySelectorAll('button .ib-chat-avatar')).toHaveLength(2);
    expect(queryByRole('group', { name: 'Example prompts' })).not.toBeNull();
    // The page has no header of its own to say "New chat" a second time.
    expect(queryByRole('heading', { level: 1, name: 'New chat' })).toBeNull();
  });

  test('greets the agent the address names, with its prompts, and still offers the other agents', async () => {
    restore = bureau({
      'bureau.agents.list': () => ({
        agents: [AGENT, { ...RESEARCHER, examples: ['Find the latest filing'] }],
      }),
    }).restore;
    landAt('/chats/new?agent=researcher');

    const { findByTestId, findByRole, queryByRole } = mount({
      sessionId: 'thread-1',
      title: null,
      agentName: 'researcher',
      isNew: true,
    });

    const welcome = await findByTestId('new-chat-welcome');
    await waitFor(() => expect(welcome.textContent).toContain('Researcher'));
    expect(await findByRole('group', { name: 'Example prompts' })).toHaveProperty(
      'textContent',
      expect.stringContaining('Find the latest filing'),
    );
    const others = await findByRole('group', { name: 'Or chat with' });
    expect(
      [...others.querySelectorAll('button')].map((button) =>
        button.textContent?.replaceAll(/\s+/g, ' ').trim(),
      ),
    ).toEqual(['A Assistant']);
    expect(queryByRole('group', { name: 'Or start with another agent' })).toBeNull();
  });

  test('puts a prompt in the composer without sending it, and choosing another agent in the row selects that agent', async () => {
    const runs: string[] = [];
    restore = bureau(
      {
        'bureau.agents.list': () => ({
          agents: [
            { ...AGENT, examples: ['Say hello'] },
            { ...RESEARCHER, description: 'Finds things.' },
          ],
        }),
      },
      (url) => {
        if (url.includes('/ag-ui/agents/')) runs.push(url);
        return undefined;
      },
    ).restore;
    landAt('/chats/new');
    const { container, findByRole } = mount({
      sessionId: 'thread-1',
      title: null,
      agentName: 'assistant',
      isNew: true,
    });

    await fireEvent.click(await findByRole('button', { name: 'Say hello' }));

    await waitFor(() => expect(composerTextOf(container)).toBe('Say hello'));
    expect(runs).toEqual([]);

    await fireEvent.click(await findByRole('button', { name: /Researcher/ }));

    expect(router.current.search.get('agent')).toBe('researcher');
  });

  test('opens with the topic of "New chat about" in the composer, and sends nothing', async () => {
    const runs: string[] = [];
    restore = bureau({}, (url) => {
      if (url.includes('/ag-ui/agents/')) runs.push(url);
      return undefined;
    }).restore;
    landAt('/chats/new?about=refund');
    const { container } = mount({
      sessionId: 'thread-1',
      title: null,
      agentName: 'assistant',
      isNew: true,
    });

    await waitFor(() => expect(composerTextOf(container)).toBe('refund'));
    expect(runs).toEqual([]);
  });

  test('sends the message Home’s Start a chat handed over as the first message, once, and no address can send one', async () => {
    const bodies: Array<{ messages: Array<{ role: string; content: unknown }> }> = [];
    restore = bureau(
      {
        'bureau.agents.list': () => ({ agents: [AGENT] }),
        'bureau.contexts.get': () => ({ ...CONTEXT, id: 'thread-1', title: 'From Home' }),
        'bureau.tasks.list': () => ({ tasks: [], nextPageToken: null }),
      },
      (url, init) => {
        if (!url.includes('/ag-ui/agents/')) return undefined;
        const input = JSON.parse(typeof init?.body === 'string' ? init.body : '{}') as {
          threadId: string;
          runId: string;
          messages: Array<{ role: string; content: unknown }>;
        };
        bodies.push(input);
        return sse([
          { type: 'RUN_STARTED', threadId: input.threadId, runId: input.runId },
          { type: 'TEXT_MESSAGE_START', messageId: 'reply-1', role: 'assistant' },
          { type: 'TEXT_MESSAGE_CONTENT', messageId: 'reply-1', delta: 'Hello from the agent.' },
          { type: 'TEXT_MESSAGE_END', messageId: 'reply-1' },
          {
            type: 'RUN_FINISHED',
            threadId: input.threadId,
            runId: input.runId,
            outcome: { type: 'success' },
          },
        ]);
      },
    ).restore;
    handOffFirstMessage('assistant', 'What did I approve yesterday?');
    landAt('/chats/new?agent=assistant');
    const { container, findByText } = mount({
      sessionId: 'thread-1',
      title: null,
      agentName: 'assistant',
      isNew: true,
    });

    await findByText('Hello from the agent.');
    // The text went through the composer, and the started chat cleared it as it clears a typed one.
    await waitFor(() => expect(composerTextOf(container)).toBe(''));
    expect(bodies).toHaveLength(1);
    expect(bodies[0]?.messages.findLast((message) => message.role === 'user')?.content).toBe(
      'What did I approve yesterday?',
    );
    // It was taken as it was sent, so a chat opened again sends nothing.
    expect(takeFirstMessage('assistant')).toBeUndefined();
  });

  test('keeps the message Home handed over when the first start fails, and Retry sends it again', async () => {
    const bodies: Array<{ messages: Array<{ role: string; content: unknown }> }> = [];
    restore = bureau(
      {
        'bureau.agents.list': () => ({ agents: [AGENT] }),
        'bureau.contexts.get': () => ({ ...CONTEXT, id: 'thread-1', title: 'From Home' }),
        'bureau.tasks.list': () => ({ tasks: [], nextPageToken: null }),
      },
      (url, init) => {
        if (!url.includes('/ag-ui/agents/')) return undefined;
        const input = JSON.parse(typeof init?.body === 'string' ? init.body : '{}') as {
          threadId: string;
          runId: string;
          messages: Array<{ role: string; content: unknown }>;
        };
        bodies.push(input);
        // The first start is refused; the second one runs.
        if (bodies.length === 1) return new Response('{}', { status: 502 });
        return sse([
          { type: 'RUN_STARTED', threadId: input.threadId, runId: input.runId },
          { type: 'TEXT_MESSAGE_START', messageId: 'reply-1', role: 'assistant' },
          { type: 'TEXT_MESSAGE_CONTENT', messageId: 'reply-1', delta: 'Hello from the agent.' },
          { type: 'TEXT_MESSAGE_END', messageId: 'reply-1' },
          {
            type: 'RUN_FINISHED',
            threadId: input.threadId,
            runId: input.runId,
            outcome: { type: 'success' },
          },
        ]);
      },
    ).restore;
    handOffFirstMessage('assistant', 'What did I approve yesterday?');
    landAt('/chats/new?agent=assistant');
    const { container, findByRole, findByText } = mount({
      sessionId: 'thread-1',
      title: null,
      agentName: 'assistant',
      isNew: true,
    });

    const retry = await findByRole('button', { name: 'Retry' });
    expect(bodies).toHaveLength(1);
    await waitFor(() => expect(composerTextOf(container)).toBe('What did I approve yesterday?'));

    await fireEvent.click(retry);

    await findByText('Hello from the agent.');
    expect(bodies).toHaveLength(2);
    expect(bodies[1]?.messages.findLast((message) => message.role === 'user')?.content).toBe(
      'What did I approve yesterday?',
    );
  });

  test('opens with an empty composer when no topic is named', async () => {
    restore = bureau({}).restore;
    landAt('/chats/new');
    const { container } = mount({
      sessionId: 'thread-1',
      title: null,
      agentName: 'assistant',
      isNew: true,
    });

    await waitFor(() => expect(composerEditorOf(container)).not.toBeNull());
    expect(composerTextOf(container)).toBe('');
  });

  test('names an agent whose display name is its identifier in words, in the greeting and in the row', async () => {
    const echo = { ...AGENT, name: 'echo', displayName: 'echo', description: null };
    const runner = {
      ...AGENT,
      name: 'tool-runner',
      displayName: 'tool-runner',
      description: null,
    };
    restore = bureau({ 'bureau.agents.list': () => ({ agents: [echo, runner] }) }).restore;
    landAt('/chats/new');
    const { findByTestId, container } = mount({
      sessionId: 'thread-1',
      title: null,
      agentName: 'echo',
      isNew: true,
    });

    const welcome = await findByTestId('new-chat-welcome');

    await waitFor(() =>
      expect(
        welcome
          .querySelector('.ib-new-chat__greeting')
          ?.textContent?.replaceAll(/\s+/g, ' ')
          .trim(),
      ).toBe('What should Echo do?'),
    );
    // The identifier is not the title: the greeting holds no code, and the row says "Tool runner".
    expect(welcome.querySelectorAll('code')).toHaveLength(0);
    await waitFor(() =>
      expect(
        container
          .querySelector('[data-testid="other-agents"] [data-agent="tool-runner"]')
          ?.textContent?.replaceAll(/\s+/g, ' ')
          .trim(),
      ).toBe('TR Tool runner'),
    );
  });

  test('replaces a draft in the composer with the prompt, however many times it is clicked', async () => {
    restore = bureau({
      'bureau.agents.list': () => ({ agents: [{ ...AGENT, examples: ['Say hello'] }] }),
    }).restore;
    landAt('/chats/new');
    const { container, findByRole } = mount({
      sessionId: 'thread-1',
      title: null,
      agentName: 'assistant',
      isNew: true,
    });
    await typeInComposer(container, 'half a thought');
    const prompt = await findByRole('button', { name: 'Say hello' });

    await fireEvent.click(prompt);
    await waitFor(() => expect(composerTextOf(container)).toBe('Say hello'));
    await fireEvent.click(prompt);

    expect(composerTextOf(container)).toBe('Say hello');
  });

  test('replaces ?agent= when the agent is changed, without adding a history entry', async () => {
    restore = served().restore;
    landAt('/chats/new');
    const length = window.history.length;
    const { container, findByRole } = mount({
      sessionId: 'thread-1',
      title: null,
      agentName: 'assistant',
      isNew: true,
    });
    const agent = await findByRole('combobox', { name: 'Agent' });
    await waitFor(() => expect(agent.textContent).toMatch(/assistant/i));

    await chooseOption(container, 'Researcher', 'weft-chat-agent');

    expect(router.current.search.get('agent')).toBe('researcher');
    expect(window.history.length).toBe(length);
  });

  test('starts the first run with the chosen agent, becomes the session by replacing its address, and fixes the agent', async () => {
    const runs: string[] = [];
    restore = served(runs).restore;
    landAt('/chats/new?agent=researcher');
    const { container, findByText, queryByRole } = mount({
      sessionId: 'thread-1',
      title: null,
      agentName: 'researcher',
      isNew: true,
    });
    const length = window.history.length;

    await sendMessage(container, 'Hello there');

    await waitFor(() => expect(router.pathname).toBe('/chats/thread-1'));
    expect(runs).toEqual(['/bureau/ag-ui/agents/researcher/run']);
    expect(window.history.length).toBe(length);
    await findByText('Hi.');
    expect(queryByRole('combobox', { name: 'Agent' })).toBeNull();
    // The title is the Bureau's once the session exists.
    await findByText('Hello there', { selector: 'h1' });
  });
});

describe('quoting an agent’s reply', () => {
  /**
   * Waits until the run is over, which is when Chat stops offering Stop. A message sent before that
   * is a follow-up to the run in flight, and these tests are about the message that starts one. The
   * wait asserts a boolean, not the element's absence: a failed `expect` on an element makes Bun
   * print the whole DOM, which crashes Bun 1.4.2 (`scripts/check-wait-for-element-assertions.ts`).
   */
  async function settled(container: HTMLElement): Promise<void> {
    await waitFor(() =>
      expect(container.querySelector('[aria-label="Stop generating"]') === null).toBe(true),
    );
  }

  /** A Bureau whose agent answers `reply`, recording the body of every run it is asked to start. */
  function replying(
    reply: string,
    bodies: Array<{ messages: Array<{ role: string; content: unknown }> }>,
  ) {
    return bureau(
      {
        'bureau.agents.list': () => ({ agents: [AGENT] }),
        'bureau.contexts.get': () => ({ ...CONTEXT, id: 'thread-1', title: 'Quoting' }),
        'bureau.tasks.list': () => ({ tasks: [], nextPageToken: null }),
      },
      (url, init) => {
        if (!url.includes('/ag-ui/agents/')) return undefined;
        const input = JSON.parse(typeof init?.body === 'string' ? init.body : '{}') as {
          threadId: string;
          runId: string;
          messages: Array<{ role: string; content: unknown }>;
        };
        bodies.push(input);
        return sse([
          { type: 'RUN_STARTED', threadId: input.threadId, runId: input.runId },
          { type: 'TEXT_MESSAGE_START', messageId: `reply-${bodies.length}`, role: 'assistant' },
          {
            type: 'TEXT_MESSAGE_CONTENT',
            messageId: `reply-${bodies.length}`,
            delta: reply,
          },
          { type: 'TEXT_MESSAGE_END', messageId: `reply-${bodies.length}` },
          {
            type: 'RUN_FINISHED',
            threadId: input.threadId,
            runId: input.runId,
            outcome: { type: 'success' },
          },
        ]);
      },
    );
  }

  test('offers Quote on an agent’s reply, gathers the quote above the composer, and sends it as a block quote ahead of the typed text', async () => {
    const bodies: Array<{ messages: Array<{ role: string; content: unknown }> }> = [];
    restore = replying('The first item is alpha.', bodies).restore;
    landAt('/chats/new?agent=assistant');
    const { container, findByRole, findByText } = mount({
      sessionId: 'thread-1',
      title: null,
      agentName: 'assistant',
      isNew: true,
    });
    await sendMessage(container, 'List the items');
    await findByText('The first item is alpha.');
    // The first run is over, so the next message starts a run of its own and is not a follow-up.
    await settled(container);

    await fireEvent.click(await findByRole('button', { name: 'Quote message' }));
    const chips = await findByRole('list', { name: 'Quoted excerpts' });
    expect(chips.textContent).toContain('The first item is alpha.');

    await sendMessage(container, 'Why first?');

    await waitFor(() => expect(bodies).toHaveLength(2));
    const sent = bodies[1]?.messages.findLast((message) => message.role === 'user');
    expect(sent?.content).toBe('> The first item is alpha.\n\nWhy first?');
  });
});

describe('an existing session', () => {
  test('says a session with no message has none with Chat’s first-use empty state', async () => {
    restore = bureau({ 'bureau.contexts.get': () => CONTEXT }, (url) => {
      if (url.endsWith('/messages')) return Response.json({ threadId: 'session-1', messages: [] });
      if (url.includes('/threads/')) {
        return sse([{ type: 'RUN_ERROR', message: 'none', code: 'RUN_NOT_FOUND' }]);
      }
      return undefined;
    }).restore;
    landAt('/chats/session-1');

    const { container, findByRole } = mount({
      sessionId: 'session-1',
      title: 'Plan the week',
      agentName: 'assistant',
    });

    await findByRole('heading', { level: 2, name: 'No messages yet' });
    // Chat's own first-use state (COR-2285 V1), with no prompt while the agents are not listed.
    expect(container.querySelector('.chat-empty .cinder-empty-state')).not.toBeNull();
    expect(container.querySelector('[aria-label="Suggested prompts"]')).toBeNull();
    // With no status the header draws no status line, so on a phone its ring and More menu sit
    // beside the title rather than alone on a second row (COR-2327).
    const header = container.querySelector('[data-testid="chat-header"]');
    expect(header?.querySelector('.cinder-page-header__actions')).not.toBeNull();
    expect(header?.querySelector('.cinder-page-header__status')).toBeNull();
  });

  test('shows its title once, with no agent line under it and no agent chooser', async () => {
    const served = bureau({ 'bureau.contexts.get': () => CONTEXT }, (url) => {
      if (url.endsWith('/messages')) return Response.json({ threadId: 'session-1', messages: [] });
      if (url.includes('/threads/')) {
        return sse([{ type: 'RUN_ERROR', message: 'none', code: 'RUN_NOT_FOUND' }]);
      }
      return undefined;
    });
    restore = served.restore;
    landAt('/chats/session-1');

    const { container, findByRole, queryByRole } = mount({
      sessionId: 'session-1',
      title: 'Plan the week',
      agentName: 'assistant',
    });

    const heading = await findByRole('heading', { level: 1 });
    expect(heading.textContent).toBe('Plan the week');
    expect(container.querySelector('[data-testid="chat-header"] a[href^="/agents/"]')).toBeNull();
    expect(queryByRole('combobox', { name: 'Agent' })).toBeNull();
  });

  test('reads its title once when it opens and once more when its run is over, and never in a loop', async () => {
    // A loop never lets a timer run, so a test that waits on a clock waits for ever. This one counts
    // the reads instead, and the read past the cap never answers, which stops a loop where it is.
    const READ_CAP = 6;
    let reads = 0;
    let transcriptReads = 0;
    const served = bureau({ 'bureau.contexts.get': () => CONTEXT }, (url, init) => {
      if (url.endsWith('/messages')) {
        transcriptReads += 1;
        return Response.json({ threadId: 'session-1', messages: [] });
      }
      if (url.includes('/threads/')) {
        return sse([{ type: 'RUN_ERROR', message: 'none', code: 'RUN_NOT_FOUND' }]);
      }
      if (typeof init?.body !== 'string' || !init.body.includes('bureau.contexts.get')) {
        return undefined;
      }
      reads += 1;
      return reads > READ_CAP ? new Response(new ReadableStream({ start() {} })) : undefined;
    });
    restore = served.restore;
    landAt('/chats/session-1');

    mount({ sessionId: 'session-1', title: 'Plan the week', agentName: 'assistant' });

    // The page has read its title and its transcript. Its own reads are the one it opens with and,
    // at most, the one its idle session asks again; any more is a loop.
    await waitFor(() => expect(reads).toBeGreaterThanOrEqual(1));
    await waitFor(() => expect(transcriptReads).toBeGreaterThanOrEqual(1));
    expect(reads).toBeLessThanOrEqual(2);
  });

  test('says what became of the session’s runs, linking to the run, and asks for those of this session alone', async () => {
    const stub = bureau({
      'bureau.contexts.get': () => CONTEXT,
      'bureau.tasks.list': () => ({
        tasks: [
          {
            id: 'run-7',
            contextId: 'session-1',
            agentName: 'assistant',
            owner: 'anonymous:local',
            actor: null,
            kind: 'chat',
            status: 'failed',
            finishReason: null,
            statusMessage: null,
            createdAt: '2026-10-19T08:00:00.000Z',
            updatedAt: '2026-10-19T08:00:01.000Z',
            cleanup: null,
            openWaits: [],
          },
        ],
        nextPageToken: null,
      }),
    });
    restore = stub.restore;
    landAt('/chats/session-1');
    const { container } = mount({
      sessionId: 'session-1',
      title: 'Plan the week',
      agentName: 'assistant',
    });
    await waitFor(() => expect(container.querySelector('a[href="/runs/run-7"]')).not.toBeNull());
    expect(container.querySelector('a[href="/runs/run-7"]')?.textContent).toBe('Run failed');
    expect(stub.calls.find((call) => call.method === 'bureau.tasks.list')?.params).toEqual({
      contextId: 'session-1',
      limit: 50,
    });
  });

  test('restores a finished session’s transcript when it opens', async () => {
    restore = bureau({ 'bureau.contexts.get': () => CONTEXT }, (url) => {
      if (url.endsWith('/messages')) {
        return Response.json({
          threadId: 'session-1',
          messages: [
            { id: 'u1', role: 'user', content: 'Plan the week' },
            { id: 'a1', role: 'assistant', content: 'Start with Monday.' },
          ],
        });
      }
      if (url.includes('/threads/')) {
        return sse([{ type: 'RUN_ERROR', message: 'none', code: 'RUN_NOT_FOUND' }]);
      }
      return undefined;
    }).restore;
    landAt('/chats/session-1');

    const { findByText } = mount({
      sessionId: 'session-1',
      title: 'Plan the week',
      agentName: 'assistant',
    });

    expect(await findByText('Start with Monday.')).not.toBeNull();
  });

  test('offers no Regenerate on a chat whose agent a person disabled (COR-2429, design review 2)', async () => {
    const served = bureau(
      {
        'bureau.contexts.get': () => CONTEXT,
        'bureau.tasks.list': () => ({ tasks: [], nextPageToken: null }),
        // The list leaves a disabled agent out; its definition says it is disabled.
        'bureau.agents.list': () => ({ agents: [] }),
        'bureau.agents.definitions.get': () => ({
          ...readyAgent({ id: 'assistant' }),
          state: 'disabled',
        }),
      },
      (url) => {
        if (url.endsWith('/messages')) {
          return Response.json({
            threadId: 'session-1',
            messages: [
              { id: 'u1', role: 'user', content: 'First question' },
              { id: 'a1', role: 'assistant', content: 'First answer' },
            ],
          });
        }
        if (url.includes('/threads/')) {
          return sse([{ type: 'RUN_ERROR', message: 'none', code: 'RUN_NOT_FOUND' }]);
        }
        return undefined;
      },
    );
    restore = served.restore;
    landAt('/chats/session-1');

    const { container, findByText } = mount({
      sessionId: 'session-1',
      title: 'Plan the week',
      agentName: 'assistant',
    });
    await findByText('First answer');
    await findByText(/is disabled, so this chat is read-only/);

    expect(container.querySelector('.chat-message-regenerate-button')).toBeNull();
  });

  test.each([
    { agentUses: 'Codex', issues: null, says: 'Never on this host.' },
    {
      agentUses: 'its tool',
      issues: [{ path: 'tools', message: 'Remove the tool.' }],
      says: 'Never on this host. Remove the tool.',
    },
  ])(
    'a chat whose agent this host never runs says why and offers nothing that starts it (COR-3660): $agentUses',
    async ({ issues, says }) => {
      const served = bureau(
        {
          'bureau.contexts.get': () => ({ ...CONTEXT, endReason: 'host-stopped' }),
          'bureau.tasks.list': () => ({ tasks: [], nextPageToken: null }),
          'bureau.agents.list': () => ({ agents: [] }),
          'bureau.agents.definitions.get': () => ({
            ...readyAgent({ id: 'assistant' }),
            state: 'invalid',
            problem: { code: 'unavailable-on-host', message: 'Never on this host.', issues },
          }),
        },
        (url) => {
          if (url.endsWith('/messages')) {
            return Response.json({
              threadId: 'session-1',
              messages: [
                { id: 'u1', role: 'user', content: 'First question' },
                { id: 'a1', role: 'assistant', content: 'First answer' },
              ],
            });
          }
          if (url.includes('/threads/')) {
            return sse([{ type: 'RUN_ERROR', message: 'none', code: 'RUN_NOT_FOUND' }]);
          }
          return undefined;
        },
      );
      restore = served.restore;
      landAt('/chats/session-1');

      const { container, findByText, getByRole, queryByRole } = mount({
        sessionId: 'session-1',
        title: 'Plan the week',
        agentName: 'assistant',
      });
      await findByText('First answer');
      await findByText(says);
      expect(container.querySelector('.chat-input-blocked svg.lucide-info')).not.toBeNull();

      expect(getByRole('link', { name: CHAT_COPY.composer.newChat })).not.toBeNull();
      expect(container.querySelector('.chat-message-regenerate-button')).toBeNull();
      expect(queryByRole('button', { name: /Continue|Retry|Enable/ })).toBeNull();
      expect(container.textContent).not.toMatch(/Connect|Settings|API key|plugin/);
    },
  );

  /** An agent file the Bureau answers as one it cannot run now, with why. */
  const refusedAgent = (problem: {
    code: string;
    message: string;
    issues: readonly { path: string; message: string }[] | null;
  }) => ({ ...readyAgent({ id: 'assistant' }), state: 'invalid', problem });
  const PLAN_NOT_USED = 'This agent is set to use your ChatGPT plan, but Codex isn’t using it now.';
  const payerNotUsed = refusedAgent({
    code: 'needs-setup',
    message: PLAN_NOT_USED,
    issues: [{ path: 'codex.billing', message: PLAN_NOT_USED }],
  });
  const hiddenModel = refusedAgent({
    code: 'unknown-model',
    message: 'The model "chatgpt/gpt-4.1" is not in the deployment\'s model catalog.',
    issues: null,
  });

  test.each([
    {
      why: 'its payer is not in use',
      definition: () => payerNotUsed,
      says: PLAN_NOT_USED,
      links: { 'Open model settings': '/settings/models', 'New chat': '/chats/new' },
      glyph: 'svg.lucide-triangle-alert',
    },
    {
      why: 'its model is hidden from the person',
      definition: () => hiddenModel,
      says: 'This agent isn’t available to you.',
      links: { 'New chat': '/chats/new' },
      glyph: 'svg.lucide-info',
    },
    {
      why: 'the person cannot read it',
      definition: () => {
        throw new StubFault('NotFound', 404, 'No agent with id "assistant"');
      },
      says: 'This agent isn’t available to you.',
      links: { 'New chat': '/chats/new' },
      glyph: 'svg.lucide-info',
    },
  ])(
    'a chat whose agent cannot run says why in place of the composer (COR-3265): $why',
    async ({ definition, says, links, glyph }) => {
      restore = bureau(
        {
          'bureau.contexts.get': () => CONTEXT,
          'bureau.tasks.list': () => ({ tasks: [], nextPageToken: null }),
          'bureau.agents.list': () => ({ agents: [] }),
          'bureau.agents.definitions.get': definition,
        },
        (url) => {
          if (url.endsWith('/messages')) {
            return Response.json({
              threadId: 'session-1',
              messages: [
                { id: 'u1', role: 'user', content: 'First question' },
                { id: 'a1', role: 'assistant', content: 'First answer' },
              ],
            });
          }
          return url.includes('/threads/')
            ? sse([{ type: 'RUN_ERROR', message: 'none', code: 'RUN_NOT_FOUND' }])
            : undefined;
        },
      ).restore;
      landAt('/chats/session-1');

      const { container, findByText } = mount({
        sessionId: 'session-1',
        title: 'Plan the week',
        agentName: 'assistant',
      });
      await findByText('First answer');
      await findByText(says);

      const row = container.querySelector('.chat-input-blocked');
      expect(row?.querySelector(glyph)).not.toBeNull();
      expect(
        Object.fromEntries(
          [...(row?.querySelectorAll('a') ?? [])].map((link) => [
            link.textContent?.trim(),
            link.getAttribute('href'),
          ]),
        ),
      ).toEqual(links);
      expect(container.querySelector('.chat-message-regenerate-button')).toBeNull();
      if (says !== PLAN_NOT_USED)
        expect(document.body.innerHTML).not.toMatch(/chatgpt|gpt-4|plan(?! the week)|sign in/i);
    },
  );

  const notFound = (): never => {
    throw new StubFault('NotFound', 404, 'No agent with id "assistant"');
  };
  const offline = (): never => {
    throw new StubFault('Unavailable', 503, 'The Bureau is starting.');
  };
  const never = (): Promise<never> => new Promise(() => undefined);
  const brokenFile = refusedAgent({
    code: 'invalid-frontmatter',
    message: 'The frontmatter is not valid YAML.',
    issues: null,
  });

  // The composer goes only where the Bureau would refuse the message. It asks whether the agent can
  // be started for a new run alone, so a message for a run that is there already still gets to it.
  test.each([
    { chat: 'agent’s file is broken', definition: () => brokenFile, blocked: true },
    { chat: 'agent was deleted', definition: notFound, blocked: true },
    { chat: 'run waits on the person', activity: 'awaiting-input', definition: notFound },
    { chat: 'run is going elsewhere', activity: 'running', definition: () => hiddenModel },
    { chat: 'payer changed mid-run', activity: 'running', definition: () => payerNotUsed },
    { chat: 'payer changed in a wait', activity: 'awaiting-input', definition: () => payerNotUsed },
    { chat: 'agent is being tried', agentName: 'try:4d1f', definition: notFound },
    { chat: 'agent is not read yet', definition: never },
    { chat: 'agent could not be read', definition: offline },
    { chat: 'agent list is not read yet', agents: never, definition: notFound },
    { chat: 'agent list could not be read', agents: offline, definition: notFound },
  ])(
    'a chat whose $chat keeps its composer unless the Bureau would refuse the message (COR-3265)',
    async ({
      activity = 'idle',
      agentName = 'assistant',
      agents = () => ({ agents: [] }),
      definition,
      blocked = false,
    }) => {
      const served = bureau(
        {
          'bureau.contexts.get': () => ({ ...CONTEXT, agentName, activity }),
          'bureau.tasks.list': () => ({ tasks: [], nextPageToken: null }),
          'bureau.agents.list': agents,
          'bureau.agents.definitions.get': definition,
        },
        (url) => {
          if (url.endsWith('/messages')) {
            return Response.json({
              threadId: 'session-1',
              messages: [
                { id: 'u1', role: 'user', content: 'First question' },
                { id: 'a1', role: 'assistant', content: 'First answer' },
              ],
            });
          }
          return url.includes('/threads/')
            ? sse([{ type: 'RUN_ERROR', message: 'none', code: 'RUN_NOT_FOUND' }])
            : undefined;
        },
      );
      restore = served.restore;
      landAt('/chats/session-1');

      const { container, findByText } = mount({
        sessionId: 'session-1',
        title: 'Plan the week',
        agentName,
      });
      await findByText('First answer');
      if (blocked) {
        await findByText('This agent isn’t available to you.');
        expect(container.querySelector('form.chat-input')).toBeNull();
        return;
      }
      const asked = () => served.calls.map(({ method }) => method);
      const listed = agents !== never && agents !== offline;
      await waitFor(() =>
        expect(asked()).toContain(listed ? 'bureau.agents.definitions.get' : 'bureau.agents.list'),
      );
      await quietFor(50);
      expect(container.querySelector('.chat-input-blocked')).toBeNull();
      expect(container.querySelector('form.chat-input')).not.toBeNull();
      // Nothing here offers to start a run that the Bureau would refuse.
      if (activity !== 'idle')
        expect(container.querySelector('.chat-message-regenerate-button')).toBeNull();
    },
  );

  // The person signs in to ChatGPT while the agent answers on the key, and comes back to the chat.
  test.each([
    { ends: 'by itself', refusal: 'the payer', says: PLAN_NOT_USED },
    { ends: 'by Stop', refusal: 'the payer', says: PLAN_NOT_USED },
    { ends: 'by itself', refusal: 'a deletion', says: 'This agent isn’t available to you.' },
    { ends: 'by Stop', refusal: 'a deletion', says: 'This agent isn’t available to you.' },
  ])(
    'a reply whose agent $refusal lets start no other keeps Stop and the draft until it ends, $ends, and then the bar takes the focus and the typing, without showing before that (COR-3265)',
    async ({ ends, refusal, says }) => {
      const cancels: string[] = [];
      let push!: (frame: unknown) => void;
      let close!: () => void;
      let over = false;
      const joined = Promise.withResolvers<void>();
      const afterwards = Promise.withResolvers<void>();
      const codex = { ...payerNotUsed.definition!, codex: { workingDirectory: '/work' } };
      restore = bureau(
        {
          // The first reading is from before the run was recorded, and the one after it is slow.
          'bureau.contexts.get': async () => {
            if (over) await afterwards.promise;
            return CONTEXT;
          },
          'bureau.tasks.list': () => ({ tasks: [], nextPageToken: null }),
          'bureau.agents.list': () => ({ agents: [] }),
          'bureau.agents.definitions.get': () =>
            refusal === 'the payer' ? { ...payerNotUsed, definition: codex } : notFound(),
        },
        (url, init) => {
          if (url.endsWith('/messages'))
            return Response.json({
              threadId: 'session-1',
              messages: [{ id: 'u1', role: 'user', content: 'First question' }],
            });
          if (url.endsWith('/cancel')) {
            cancels.push(url);
            return Response.json({ runId: 'native-1', status: 'aborting' });
          }
          if (!url.includes('/threads/')) return undefined;
          if (over) return sse([{ type: 'RUN_ERROR', message: 'none', code: 'RUN_NOT_FOUND' }]);
          const body = new ReadableStream<Uint8Array>({
            start(controller) {
              push = (frame) =>
                controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(frame)}\n\n`));
              close = () => controller.close();
              // As a real request does: Stop lets go of the stream, then cancels the run.
              init?.signal?.addEventListener('abort', () => {
                over = true;
                controller.error(init.signal?.reason);
              });
              push({
                type: 'RUN_STARTED',
                threadId: 'session-1',
                runId: 'run-1',
                metadata: { '@lostgradient/bureau': { runId: 'native-1' } },
              });
              push({
                type: 'MESSAGES_SNAPSHOT',
                messages: [{ id: 'u1', role: 'user', content: 'First question' }],
              });
            },
          });
          return joined.promise.then(
            () => new Response(body, { headers: { 'content-type': 'text/event-stream' } }),
          );
        },
      ).restore;
      landAt('/chats/session-1');
      // The bar is seen however briefly it shows.
      let shown = false;
      const watch = new MutationObserver(() => {
        shown ||= document.querySelector('.chat-input-blocked') !== null;
      });
      watch.observe(document.body, { childList: true, subtree: true });

      // A draft is kept for a person in a workspace.
      const open = () =>
        render(QueryPage, {
          props: {
            page: ChatConversation,
            pageProps: { sessionId: 'session-1', title: 'Plan the week', agentName: 'assistant' },
            principal: {
              workspace: { workspaceId: 'workspace-1', actorId: 'actor-1' },
              scopes: [],
            },
          },
        } as never);
      const { container, findByText, unmount } = open();
      const stop = () =>
        container.querySelector<HTMLButtonElement>('button[aria-label="Stop generating"]');
      // The chat's record and its agent are read before the page has joined the run.
      await quietFor(50);
      joined.resolve();
      await waitFor(() => expect(stop()).not.toBeNull());
      const editor = await typeInComposer(container, 'And the invoices');
      editor.focus();
      if (ends === 'by Stop') {
        await fireEvent.click(stop()!);
        await waitFor(() => expect(cancels).toHaveLength(1));
        expect(cancels[0]).toContain('/runs/native-1/cancel');
      } else {
        over = true;
        push({ type: 'RUN_FINISHED', threadId: 'session-1', runId: 'run-1' });
        close();
      }
      await waitFor(() => expect(stop()).toBeNull());
      await quietFor(50);
      expect(shown).toBe(false);
      expect(composerTextOf(container)).toBe('And the invoices');

      afterwards.resolve();
      const reason = await findByText(says);
      watch.disconnect();
      expect(container.querySelector('form.chat-input')).toBeNull();
      await waitFor(() => expect(document.activeElement === reason).toBe(true));
      for (const key of ['c', 'Enter', ' ']) await fireEvent.keyDown(reason, { key });
      expect(window.location.pathname).toBe('/chats/session-1');

      // The draft is there when the agent can be started again.
      unmount();
      restore?.();
      restore = bureau(
        {
          'bureau.contexts.get': () => CONTEXT,
          'bureau.tasks.list': () => ({ tasks: [], nextPageToken: null }),
          'bureau.agents.list': () => ({ agents: [AGENT] }),
        },
        (url) =>
          url.endsWith('/messages')
            ? Response.json({ threadId: 'session-1', messages: [] })
            : url.includes('/threads/')
              ? sse([{ type: 'RUN_ERROR', message: 'none', code: 'RUN_NOT_FOUND' }])
              : undefined,
      ).restore;
      const again = open();
      await waitFor(() => expect(composerTextOf(again.container)).toBe('And the invoices'));
      window.localStorage.clear();
    },
  );

  test('a message the Bureau refuses because the agent went away reads as that, and never names the thread (COR-3265)', async () => {
    let refused = false;
    restore = bureau(
      {
        'bureau.contexts.get': () => CONTEXT,
        'bureau.tasks.list': () => ({ tasks: [], nextPageToken: null }),
        'bureau.agents.list': () => ({ agents: refused ? [] : [AGENT] }),
        'bureau.agents.definitions.get': () => hiddenModel,
      },
      (url) => {
        if (url.endsWith('/messages'))
          return Response.json({ threadId: 'session-1', messages: [] });
        if (url.includes('/agents/')) {
          refused = true;
          const message = 'Thread "session-1" was not found';
          return sse([{ type: 'RUN_ERROR', message, code: 'THREAD_NOT_FOUND' }]);
        }
        return url.includes('/threads/')
          ? sse([{ type: 'RUN_ERROR', message: 'none', code: 'RUN_NOT_FOUND' }])
          : undefined;
      },
    ).restore;
    landAt('/chats/session-1');

    const { container, findByText } = mount({
      sessionId: 'session-1',
      title: 'Plan the week',
      agentName: AGENT.name,
    });
    await sendMessage(container, 'Hello there');
    await findByText('This agent isn’t available to you.');

    expect(container.textContent).toContain('Hello there');
    expect(container.textContent).not.toMatch(/was not found|session-1|gpt-4/);
  });

  test('keeps regeneration failure status on its affected answer only', async () => {
    restore = bureau(
      {
        'bureau.contexts.get': () => CONTEXT,
        // The Bureau refuses the regeneration, so the answer's status says it failed.
        'bureau.contexts.regenerate': () => {
          throw new StubFault('Unavailable', 503, 'The Bureau could not regenerate.');
        },
        'bureau.tasks.list': () => ({ tasks: [], nextPageToken: null }),
        'bureau.agents.list': () => ({ agents: [AGENT] }),
      },
      (url) => {
        if (url.endsWith('/messages')) {
          return Response.json({
            threadId: 'session-1',
            messages: [
              { id: 'u1', role: 'user', content: 'First question' },
              { id: 'a1', role: 'assistant', content: 'First answer' },
              { id: 'u2', role: 'user', content: 'Second question' },
              { id: 'a2', role: 'assistant', content: 'Second answer' },
            ],
          });
        }
        if (url.includes('/threads/')) {
          return sse([{ type: 'RUN_ERROR', message: 'none', code: 'RUN_NOT_FOUND' }]);
        }
        return undefined;
      },
    ).restore;
    landAt('/chats/session-1');

    const { container, findByText } = mount({
      sessionId: 'session-1',
      title: 'Plan the week',
      agentName: 'assistant',
    });
    await findByText('Second answer');
    const regenerate = container.querySelector<HTMLButtonElement>(
      '.chat-message-regenerate-button',
    );
    expect(regenerate).not.toBeNull();
    await fireEvent.click(regenerate!);
    await findByText(CHAT_COPY.regeneration.failed);

    const regenerationStatuses = [...container.querySelectorAll('.chat-message-status')].filter(
      (status) => status.textContent?.includes(CHAT_COPY.regeneration.failed),
    );
    expect(regenerationStatuses).toHaveLength(1);
    expect(
      regenerationStatuses[0]?.closest('[data-message-id]')?.getAttribute('data-message-id'),
    ).toBe('a2');
  });

  test('says that a new answer is saved but not loaded, and loads it without another (COR-3742)', async () => {
    const pages = { held: false, broken: false };
    let written = 0;
    restore = bureau(
      {
        'bureau.contexts.get': () => CONTEXT,
        'bureau.contexts.regenerate': () => {
          written += 1;
          pages.held = true;
          return { contextId: 'session-1', messageId: 'a1' };
        },
        'bureau.tasks.list': () => ({ tasks: [], nextPageToken: null }),
        'bureau.agents.list': () => ({ agents: [AGENT] }),
      },
      (url) => {
        if (url.endsWith('/messages')) {
          if (pages.held) return new Promise<Response>(() => {});
          if (pages.broken) return new Response(null, { status: 500 });
          const content = written === 0 ? 'First answer' : 'Another answer';
          return Response.json({
            threadId: 'session-1',
            messages: [
              { id: 'u1', role: 'user', content: 'First question' },
              { id: 'a1', role: 'assistant', content },
            ],
          });
        }
        if (url.includes('/threads/')) {
          return sse([{ type: 'RUN_ERROR', message: 'none', code: 'RUN_NOT_FOUND' }]);
        }
        return undefined;
      },
    ).restore;
    landAt('/chats/session-1');
    const { container, findByText, getByRole, queryByText } = mount({
      sessionId: 'session-1',
      title: 'Plan the week',
      agentName: 'assistant',
    });
    await findByText('First answer');
    const regenerate = container.querySelector<HTMLButtonElement>(
      '.chat-message-regenerate-button',
    );

    // The read of the new answer is never answered: the same button reads it again.
    await fireEvent.click(regenerate!);
    await findByText(CHAT_COPY.regeneration.reading);
    expect(queryByText(CHAT_COPY.regeneration.running)).toBeNull();
    pages.held = false;
    pages.broken = true;
    await fireEvent.click(regenerate!);
    await findByText(CHAT_COPY.regeneration.unread);
    expect(queryByText('First answer')).not.toBeNull();
    pages.broken = false;
    await fireEvent.click(getByRole('button', { name: CHAT_COPY.regeneration.readAgain }));

    await findByText('Another answer');
    expect(queryByText(CHAT_COPY.regeneration.unread)).toBeNull();
    expect(written).toBe(1);
  });
});

describe('a run that waits on a person’s answer', () => {
  const WAIT = {
    id: 'human-wait:native-1:environment:0',
    reason: 'human-wait',
    message: 'Which environment should the release go to?',
  };

  test('shows the question above the transcript, and the next message answers it', async () => {
    const bodies: Array<{ messages: unknown[]; resume?: unknown }> = [];
    restore = bureau({ 'bureau.contexts.get': () => CONTEXT }, (url, init) => {
      if (url.endsWith('/messages')) return Response.json({ threadId: 'session-1', messages: [] });
      if (url.includes('/threads/')) {
        return sse([{ type: 'RUN_ERROR', message: 'none', code: 'RUN_NOT_FOUND' }]);
      }
      if (!url.includes('/agents/')) return undefined;
      bodies.push(JSON.parse(typeof init?.body === 'string' ? init.body : '{}'));
      const first = bodies.length === 1;
      return sse([
        { type: 'RUN_STARTED', threadId: 'session-1', runId: `run-${bodies.length}` },
        {
          type: 'RUN_FINISHED',
          threadId: 'session-1',
          runId: `run-${bodies.length}`,
          outcome: first ? { type: 'interrupt', interrupts: [WAIT] } : { type: 'success' },
        },
      ]);
    }).restore;
    landAt('/chats/session-1');
    const { container, findByText, queryByText } = mount({
      sessionId: 'session-1',
      title: 'Plan the week',
      agentName: 'assistant',
    });
    await findByText('Plan the week');

    await sendMessage(container, 'Ship it');

    expect(await findByText(WAIT.message)).not.toBeNull();
    await sendMessage(container, 'staging');
    await waitFor(() => expect(queryByText(WAIT.message)?.textContent ?? null).toBeNull());
    expect(bodies[1]?.resume).toEqual([
      {
        interruptId: WAIT.id,
        status: 'resolved',
        payload: { decision: 'approve', answer: 'staging' },
      },
    ]);
  });
});

describe('a run that waits on several questions', () => {
  const FIRST = {
    id: 'human-wait:native-1:environment:0',
    reason: 'human-wait',
    message: 'Which environment should the release go to?',
  };
  const SECOND = {
    id: 'human-wait:native-1:region:0',
    reason: 'human-wait',
    message: 'Which region should the release go to?',
  };

  test('shows each question in turn, holds the answers as rows, and sends one resume for them all', async () => {
    const bodies: Array<{ messages: unknown[]; resume?: Array<{ interruptId: string }> }> = [];
    restore = bureau({ 'bureau.contexts.get': () => CONTEXT }, (url, init) => {
      if (url.endsWith('/messages')) return Response.json({ threadId: 'session-1', messages: [] });
      if (url.includes('/threads/')) {
        return sse([{ type: 'RUN_ERROR', message: 'none', code: 'RUN_NOT_FOUND' }]);
      }
      if (!url.includes('/agents/')) return undefined;
      bodies.push(JSON.parse(typeof init?.body === 'string' ? init.body : '{}'));
      const first = bodies.length === 1;
      return sse([
        { type: 'RUN_STARTED', threadId: 'session-1', runId: `run-${bodies.length}` },
        {
          type: 'RUN_FINISHED',
          threadId: 'session-1',
          runId: `run-${bodies.length}`,
          outcome: first ? { type: 'interrupt', interrupts: [FIRST, SECOND] } : { type: 'success' },
        },
      ]);
    }).restore;
    landAt('/chats/session-1');
    const { container, findByText, queryByText } = mount({
      sessionId: 'session-1',
      title: 'Plan the week',
      agentName: 'assistant',
    });
    await findByText('Plan the week');

    await sendMessage(container, 'Ship it');

    // One question is shown at a time, the first one the run asked.
    expect(await findByText(FIRST.message)).not.toBeNull();
    expect(queryByText(SECOND.message)).toBeNull();
    await sendMessage(container, 'staging');

    // The answer is a row in the transcript, once, and the alert moves on. Nothing was sent.
    expect(await findByText(SECOND.message)).not.toBeNull();
    await waitFor(() => expect(queryByText(FIRST.message)?.textContent ?? null).toBeNull());
    expect(container.textContent?.split('staging').length).toBe(2);
    expect(bodies).toHaveLength(1);

    await sendMessage(container, 'eu');

    await waitFor(() => expect(queryByText(SECOND.message)?.textContent ?? null).toBeNull());
    expect(bodies).toHaveLength(2);
    expect(bodies[1]?.messages).toEqual([]);
    expect(bodies[1]?.resume?.map((entry) => entry.interruptId)).toEqual([FIRST.id, SECOND.id]);
  });
});

describe('a run that waits on a tool approval', () => {
  const APPROVAL = {
    id: 'approval:native-1:call-refund',
    reason: 'tool-approval',
    toolCallId: 'call-refund',
    message: 'Refund order-1001?',
  };
  const toolCall = [
    { type: 'TOOL_CALL_START', toolCallId: 'call-refund', toolCallName: 'issue-refund' },
    { type: 'TOOL_CALL_ARGS', toolCallId: 'call-refund', delta: '{"cents":4200}' },
    { type: 'TOOL_CALL_END', toolCallId: 'call-refund' },
    {
      type: 'TOOL_CALL_RESULT',
      messageId: 'result-1',
      toolCallId: 'call-refund',
      content: 'requires approval',
      role: 'tool',
    },
  ];

  test('is decided in its row under the call, and the decision makes the inbox read again at once', async () => {
    const bodies: Array<{ resume?: unknown }> = [];
    restore = bureau({ 'bureau.contexts.get': () => CONTEXT }, (url, init) => {
      if (url.endsWith('/messages')) return Response.json({ threadId: 'session-1', messages: [] });
      if (url.includes('/threads/')) {
        return sse([{ type: 'RUN_ERROR', message: 'none', code: 'RUN_NOT_FOUND' }]);
      }
      if (!url.includes('/agents/')) return undefined;
      bodies.push(JSON.parse(typeof init?.body === 'string' ? init.body : '{}'));
      const first = bodies.length === 1;
      return sse([
        { type: 'RUN_STARTED', threadId: 'session-1', runId: `run-${bodies.length}` },
        ...(first ? toolCall : []),
        {
          type: 'RUN_FINISHED',
          threadId: 'session-1',
          runId: `run-${bodies.length}`,
          outcome: first ? { type: 'interrupt', interrupts: [APPROVAL] } : { type: 'success' },
        },
      ]);
    }).restore;
    landAt('/chats/session-1');
    const { container, findByRole } = mount({
      sessionId: 'session-1',
      title: 'Plan the week',
      agentName: 'assistant',
    });
    await sendMessage(container, 'Refund it');
    // The approval is one flat row with the question it asks, which is the approval's own message
    // here. No run identifier and no policy string reaches the page.
    await waitFor(() =>
      expect(container.querySelector('[data-chat-approval-open] h4')?.textContent).toBe(
        'Refund order-1001?',
      ),
    );
    expect(container.textContent).not.toContain('requires approval');
    expect(container.textContent).not.toMatch(/run-\d/);

    // The approval carries the one waiting state at both review widths; the surrounding chrome
    // must not repeat it as those widths bring the controls closer together.
    try {
      for (const width of [320, 375]) {
        phoneCapture(width);
        const approval = container.querySelector('[data-chat-approval-open]')?.textContent ?? '';
        const chrome = container.querySelector('[data-testid="chat-header"]')?.textContent ?? '';
        const tool = container.querySelector('.chat-tool-call-row')?.textContent ?? '';
        expect(approval).toContain('Refund order-1001?');
        expect(chrome).not.toContain('Waiting on you');
        expect(tool).toContain('Waiting for approval');
        expect(
          `${approval}\n${chrome}\n${tool}`.match(/Waiting (?:on you|for approval)/g),
        ).toHaveLength(1);
      }
    } finally {
      phoneCapture(1024);
    }

    const invalidated = spyOn(QueryClient.prototype, 'invalidateQueries');
    try {
      await fireEvent.click(await findByRole('button', { name: 'Refund $42.00' }));

      await waitFor(() => expect(bodies[1]?.resume).toBeDefined());
      // The Bureau's reviews, the engine's, and the tasks that hold them are all asked again: the
      // approval is not what `/reviews` last listed, and the inbox does not wait for its poll.
      await waitFor(() =>
        expect(invalidated.mock.calls.map(([filters]) => filters?.queryKey?.[0])).toEqual(
          expect.arrayContaining(['bureau-reviews', 'reviews', 'bureau-tasks']),
        ),
      );
    } finally {
      invalidated.mockRestore();
    }
  });

  test('drops Waiting on you when the open approval expires while the chat stays mounted', async () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-11-11T00:00:00.000Z'));
    const expiringApproval = {
      ...APPROVAL,
      expiresAt: '2026-11-11T00:00:01.000Z',
    };
    const expiringToolCall = toolCall.map((event) =>
      event.type === 'TOOL_CALL_RESULT'
        ? {
            ...event,
            metadata: {
              'conversationalist:toolResult': {
                outcome: 'action_required',
                action: {
                  type: 'approval',
                  message: APPROVAL.message,
                  expiresAt: expiringApproval.expiresAt,
                  operation: { kind: 'refund' },
                },
                content: 'requires approval',
              },
            },
          }
        : event,
    );
    restore = bureau({ 'bureau.contexts.get': () => CONTEXT }, (url, init) => {
      if (url.endsWith('/messages')) return Response.json({ threadId: 'session-1', messages: [] });
      if (url.includes('/threads/')) {
        return sse([{ type: 'RUN_ERROR', message: 'none', code: 'RUN_NOT_FOUND' }]);
      }
      if (!url.includes('/agents/')) return undefined;
      const input: { runId: string } = JSON.parse(
        typeof init?.body === 'string' ? init.body : '{}',
      );
      return sse([
        { type: 'RUN_STARTED', threadId: 'session-1', runId: input.runId },
        ...expiringToolCall,
        {
          type: 'RUN_FINISHED',
          threadId: 'session-1',
          runId: input.runId,
          outcome: { type: 'interrupt', interrupts: [expiringApproval] },
        },
      ]);
    }).restore;
    landAt('/chats/session-1');
    const { container } = mount({
      sessionId: 'session-1',
      title: 'Plan the week',
      agentName: 'assistant',
    });
    await sendMessage(container, 'Refund it');
    await until(() => {
      expect(container.querySelector('[data-chat-approval-open]')).not.toBeNull();
      expect(
        container.querySelector('.chat-tool-call-row')?.textContent?.match(/Waiting for approval/g),
      ).toHaveLength(1);
      expect(container.querySelector('[data-testid="chat-header"]')?.textContent).not.toContain(
        'Waiting on you',
      );
    });

    jest.advanceTimersByTime(1_500);
    await settle();
    await until(() =>
      expect(
        container.querySelector('[data-chat-approval-open]')?.getAttribute('data-cinder-state'),
      ).toBe('expired'),
    );
    expect(container.querySelectorAll('.weft-chat-question')).toHaveLength(0);
    await until(() =>
      expect(container.querySelector('[data-testid="chat-header"]')?.textContent).not.toContain(
        'Waiting on you',
      ),
    );
  });

  test('keeps Waiting on you for a human question shown in the same header', async () => {
    jest.useFakeTimers();
    restore = bureau({ 'bureau.contexts.get': () => CONTEXT }, (url, init) => {
      if (url.endsWith('/messages')) return Response.json({ threadId: 'session-1', messages: [] });
      if (url.includes('/threads/')) {
        return sse([{ type: 'RUN_ERROR', message: 'none', code: 'RUN_NOT_FOUND' }]);
      }
      if (!url.includes('/agents/')) return undefined;
      const input: { runId: string } = JSON.parse(
        typeof init?.body === 'string' ? init.body : '{}',
      );
      return sse([
        { type: 'RUN_STARTED', threadId: 'session-1', runId: input.runId },
        {
          type: 'RUN_FINISHED',
          threadId: 'session-1',
          runId: input.runId,
          outcome: {
            type: 'interrupt',
            interrupts: [
              {
                id: 'human-wait:native-1:environment:0',
                reason: 'human-wait',
                message: 'Which environment should I use?',
              },
            ],
          },
        },
      ]);
    }).restore;
    landAt('/chats/session-1');
    const { container } = mount({
      sessionId: 'session-1',
      title: 'Plan the week',
      agentName: 'assistant',
    });
    await sendMessage(container, 'Deploy it');
    await until(() => {
      expect(container.querySelector('.weft-chat-question')).not.toBeNull();
      expect(container.querySelector('[data-testid="chat-header"]')?.textContent).toContain(
        'Waiting on you',
      );
    });
  });
});

describe('a decision made somewhere else', () => {
  test('is read again at the next poll when the first read of the thread failed', async () => {
    let messageReads = 0;
    let listReads = 0;
    restore = bureau(
      {
        'bureau.contexts.get': () => CONTEXT,
        // The review is pending at first, so the page has seen it, and gone after.
        'bureau.reviews.list': () => {
          listReads += 1;
          return {
            reviews:
              listReads === 1
                ? [
                    toolApprovalFixture({
                      sessionId: 'session-1',
                      approval: { ...toolApprovalFixture().approval, callId: 'call-refund' },
                    }),
                  ]
                : [],
          };
        },
      },
      (url, init) => {
        if (url.endsWith('/messages')) {
          messageReads += 1;
          // The open read, then the read after the decision, which fails once.
          if (messageReads === 2) throw new TypeError('Failed to fetch');
          return Response.json({ threadId: 'session-1', messages: [] });
        }
        if (url.includes('/threads/')) {
          return sse([{ type: 'RUN_ERROR', message: 'none', code: 'RUN_NOT_FOUND' }]);
        }
        if (!url.includes('/agents/')) return undefined;
        const input: { runId: string } = JSON.parse(
          typeof init?.body === 'string' ? init.body : '{}',
        );
        return sse([
          { type: 'RUN_STARTED', threadId: 'session-1', runId: input.runId },
          { type: 'TOOL_CALL_START', toolCallId: 'call-refund', toolCallName: 'issue-refund' },
          { type: 'TOOL_CALL_ARGS', toolCallId: 'call-refund', delta: '{"cents":4200}' },
          { type: 'TOOL_CALL_END', toolCallId: 'call-refund' },
          {
            type: 'TOOL_CALL_RESULT',
            messageId: 'result-1',
            toolCallId: 'call-refund',
            content: 'requires approval',
            role: 'tool',
          },
          {
            type: 'RUN_FINISHED',
            threadId: 'session-1',
            runId: input.runId,
            outcome: {
              type: 'interrupt',
              interrupts: [
                {
                  id: 'approval:native-1:call-refund',
                  reason: 'tool-approval',
                  toolCallId: 'call-refund',
                  message: 'Refund order-1001?',
                },
              ],
            },
          },
        ]);
      },
    ).restore;
    landAt('/chats/session-1');
    // The poll is TanStack Query's refetch interval, so the clock is faked from here and the test
    // moves it; the afterEach above puts the real one back.
    jest.useFakeTimers();
    const { container } = mount({
      sessionId: 'session-1',
      title: 'Plan the week',
      agentName: 'assistant',
    });
    await sendMessage(container, 'Refund it');
    await until(() => expect(container.querySelector('[data-chat-approval-open]')).not.toBeNull());
    expect(messageReads).toBe(1);

    // The poll finds the review gone and the read fails; the next poll reads the thread again.
    jest.advanceTimersByTime(3_000);
    await until(() => expect(messageReads).toBe(2));
    await settle();
    jest.advanceTimersByTime(3_000);
    await until(() => expect(messageReads).toBeGreaterThanOrEqual(3));
  });
});

describe('a decision made somewhere else, while the Bureau’s feed is live', () => {
  const pendingApproval = () =>
    toolApprovalFixture({
      sessionId: 'session-1',
      approval: { ...toolApprovalFixture().approval, callId: 'call-refund' },
    });

  /** A run that stops on an approval for `call-refund`. */
  function approvalRun(url: string, _init?: RequestInit): Response | undefined {
    if (url.includes('/threads/')) {
      return sse([{ type: 'RUN_ERROR', message: 'none', code: 'RUN_NOT_FOUND' }]);
    }
    if (!url.includes('/agents/')) return undefined;
    return sse([
      { type: 'RUN_STARTED', threadId: 'session-1', runId: 'run-1' },
      { type: 'TOOL_CALL_START', toolCallId: 'call-refund', toolCallName: 'issue-refund' },
      { type: 'TOOL_CALL_ARGS', toolCallId: 'call-refund', delta: '{"cents":4200}' },
      { type: 'TOOL_CALL_END', toolCallId: 'call-refund' },
      {
        type: 'TOOL_CALL_RESULT',
        messageId: 'run-1:step:0:result:call-refund',
        toolCallId: 'call-refund',
        content: 'requires approval',
        role: 'tool',
        metadata: {
          'conversationalist:toolResult': {
            outcome: 'action_required',
            action: {
              type: 'approval',
              message: 'Refund order-1001?',
              risk: 'high',
              expiresAt: '2999-01-01T00:00:00.000Z',
              operation: { kind: 'other' },
            },
            content: 'requires approval',
          },
          '@lostgradient/bureau': { round: 2 },
        },
      },
      {
        type: 'RUN_FINISHED',
        threadId: 'session-1',
        runId: 'run-1',
        outcome: {
          type: 'interrupt',
          interrupts: [
            {
              id: 'approval:native-1:call-refund',
              reason: 'tool-approval',
              toolCallId: 'call-refund',
              message: 'Refund order-1001?',
            },
          ],
        },
      },
    ]);
  }

  test('keeps the canonical rail and header in sync when a terminal review arrives between ticks', async () => {
    const hub = new EventStreamHub();
    let status: 'pending' | 'expired' = 'pending';
    let reviewReads = 0;
    let listReads = 0;
    let messageReads = 0;
    let terminalRead = false;
    const review = (reviewStatus: 'pending' | 'expired' = status) =>
      toolApprovalFixture({
        id: 'approval:run-1:call-refund',
        status: reviewStatus,
        approval: {
          ...toolApprovalFixture().approval,
          callId: 'call-refund',
          action: {
            type: 'approval',
            message: 'Refund order-1001?',
            risk: 'high',
            operation: { kind: 'other' },
            expiresAt: '2999-01-01T00:00:00.000Z',
          },
        },
        ...(status === 'expired'
          ? {
              resolution: {
                decidedBy: 'system',
                decidedAt: Date.parse('2026-11-11T00:00:05.000Z'),
              },
            }
          : {}),
      });
    restore = bureau(
      {
        'bureau.contexts.get': () => CONTEXT,
        'bureau.deployment.get': () => ({ id: 'bureau-1' }),
        'bureau.reviews.list': () => {
          listReads += 1;
          return { reviews: status === 'pending' ? [review()] : [] };
        },
        'bureau.reviews.get': () => {
          reviewReads += 1;
          if (status === 'expired' && terminalRead) return review('pending');
          if (status === 'expired') terminalRead = true;
          return review();
        },
      },
      (url, init) => {
        const feed = hub.handle(url, init);
        if (feed !== undefined) return feed;
        if (url.endsWith('/messages')) {
          messageReads += 1;
          if (messageReads === 1) return Response.json({ threadId: 'session-1', messages: [] });
          return Response.json({
            threadId: 'session-1',
            messages: [
              { id: 'input-1', role: 'user', content: 'Refund it' },
              {
                id: 'run-1:step:0',
                role: 'assistant',
                toolCalls: [
                  {
                    id: 'call-refund',
                    type: 'function',
                    function: { name: 'issue-refund', arguments: '{"cents":4200}' },
                  },
                ],
              },
              {
                id: 'run-1:step:0:result:call-refund',
                role: 'tool',
                toolCallId: 'call-refund',
                content: 'requires approval',
                metadata: {
                  'conversationalist:toolResult': {
                    outcome: 'action_required',
                    action: {
                      type: 'approval',
                      message: 'Refund order-1001?',
                      risk: 'high',
                      expiresAt: '2999-01-01T00:00:00.000Z',
                      operation: { argsPreview: { cents: 4200 }, kind: 'other' },
                      policyVersion: 'policy:1',
                      idempotencyKey: 'approval:refund-1001',
                    },
                    content: 'requires approval',
                  },
                  '@lostgradient/bureau': { round: 2 },
                },
              },
            ],
          });
        }
        return approvalRun(url, init);
      },
    ).restore;
    landAt('/chats/session-1');
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-11-11T00:00:00.000Z'));
    const bureauEvents = new BureauEventSource({ computeReconnectDelayMs: () => 1_000_000 });
    try {
      render(QueryPage, {
        props: {
          page: ChatConversation,
          pageProps: { sessionId: 'session-1', title: 'Plan the week', agentName: 'assistant' },
          bureauEvents,
        },
      } as never);
      await until(() => expect(hub.opened('bureau')).toBe(1));
      hub.write('bureau', REPLAY_COMPLETE_CHUNK);
      await until(() => expect(bureauEvents.status).toBe('live'));
      const container = document.body;
      const box = await loadedComposer(container);
      await replaceTextIn(box, 'Refund it');
      await fireEvent.keyDown(box, { key: 'Enter' });
      await until(() =>
        expect(container.querySelector('[data-chat-approval-open]')).not.toBeNull(),
      );
      await until(() =>
        expect(
          container.querySelector('[data-chat-approval-open]')?.getAttribute('data-cinder-state'),
        ).toBe('pending'),
      );
      await until(() =>
        expect(container.querySelector('.chat-tool-call-row')).toHaveTextContent(
          'Waiting for approval',
        ),
      );
      expect(
        container.querySelector('.chat-tool-call-row')?.textContent?.match(/Waiting for approval/g),
      ).toHaveLength(1);
      expect(container.querySelector('[data-testid="chat-header"]')?.textContent).not.toContain(
        'Waiting on you',
      );
      jest.setSystemTime(new Date('2026-11-11T00:00:03.000Z'));
      status = 'expired';
      hub.write(
        'bureau',
        envelopeChunk({
          kind: 'review.approved',
          cursor: 'e:1',
          payload: { reviewId: 'approval:run-1:call-refund' },
        }),
      );
      await until(() => expect(listReads).toBeGreaterThanOrEqual(2));
      await until(() => expect(messageReads).toBeGreaterThanOrEqual(2));
      await until(() =>
        expect(
          container.querySelector('[data-chat-approval-open]')?.getAttribute('data-cinder-state'),
        ).toBe('expired'),
      );
      await until(() =>
        expect(container.querySelector('.chat-tool-call-row')).toHaveTextContent('Expired'),
      );
      expect(container.querySelector('[data-testid="chat-header"]')?.textContent).not.toContain(
        'Waiting on you',
      );
    } finally {
      bureauEvents.close();
      hub.endAll();
    }
  });

  test('reads the reviews on no timer, and reads them and the thread once per review event', async () => {
    const hub = new EventStreamHub();
    let messageReads = 0;
    let listReads = 0;
    let decided = false;
    restore = bureau(
      {
        'bureau.contexts.get': () => CONTEXT,
        'bureau.deployment.get': () => ({ id: 'bureau-1' }),
        'bureau.reviews.list': () => {
          listReads += 1;
          return { reviews: decided ? [] : [pendingApproval()] };
        },
      },
      (url, init) => {
        const feed = hub.handle(url, init);
        if (feed !== undefined) return feed;
        if (url.endsWith('/messages')) {
          messageReads += 1;
          return Response.json({ threadId: 'session-1', messages: [] });
        }
        return approvalRun(url, init);
      },
    ).restore;
    landAt('/chats/session-1');
    jest.useFakeTimers();
    const bureauEvents = new BureauEventSource({ computeReconnectDelayMs: () => 1_000_000 });
    try {
      render(QueryPage, {
        props: {
          page: ChatConversation,
          pageProps: { sessionId: 'session-1', title: 'Plan the week', agentName: 'assistant' },
          bureauEvents,
        },
      } as never);
      await until(() => expect(hub.opened('bureau')).toBe(1));
      hub.write('bureau', REPLAY_COMPLETE_CHUNK);
      await until(() => expect(bureauEvents.status).toBe('live'));
      const container = document.body;
      const box = await loadedComposer(container);
      await replaceTextIn(box, 'Refund it');
      await fireEvent.keyDown(box, { key: 'Enter' });
      await until(() =>
        expect(container.querySelector('[data-chat-approval-open]')).not.toBeNull(),
      );
      await until(() => expect(listReads).toBe(1));
      expect(messageReads).toBe(1);

      // No timer reads the reviews while the feed is live.
      for (let poll = 0; poll < 5; poll += 1) {
        jest.advanceTimersByTime(3_000);
        await settle();
      }
      expect(listReads).toBe(1);
      expect(messageReads).toBe(1);

      // Another page decides the review; the feed says so, and the page reads once and re-reads the thread.
      decided = true;
      hub.write('bureau', envelopeChunk({ kind: 'review.approved', cursor: 'a:1' }));
      await until(() => expect(listReads).toBe(2));
      await until(() => expect(messageReads).toBeGreaterThanOrEqual(2));
      await settle();
      // Nothing more is read after that, with no timer to ask.
      const threadReads = messageReads;
      for (let poll = 0; poll < 3; poll += 1) {
        jest.advanceTimersByTime(3_000);
        await settle();
      }
      expect(listReads).toBe(2);
      expect(messageReads).toBe(threadReads);
    } finally {
      bureauEvents.close();
      hub.endAll();
    }
  });
});

describe('what went wrong', () => {
  test('offers a Cinder reconnect action that starts a fresh attach after failure', async () => {
    let attempts = 0;
    restore = bureau({ 'bureau.contexts.get': () => CONTEXT }, (url) => {
      if (url.includes('/threads/')) {
        attempts += 1;
        return new Response('', { status: 403 });
      }
      return undefined;
    }).restore;
    landAt('/chats/session-1');
    const { findByRole, findByText } = mount({
      sessionId: 'session-1',
      title: 'Reconnect',
      agentName: 'assistant',
    });
    expect(await findByText('The AG-UI request failed with HTTP 403.')).not.toBeNull();
    const before = attempts;
    await fireEvent.click(await findByRole('button', { name: 'Reconnect' }));
    await waitFor(() => expect(attempts).toBe(before + 1));
  });
});

describe('attachments', () => {
  const MIB = 1024 * 1024;
  const MODEL_MEDIA = {
    modalities: {
      text: { input: true, output: true },
      image: { input: true, output: false },
      document: { input: true, output: false },
    },
    mimeFamilies: ['text', 'image', 'document'],
    mediaLimits: [{ modality: 'image', maxBytes: 10 * MIB }],
  };
  const SEER = { ...AGENT, name: 'seer', displayName: 'Seer', media: MODEL_MEDIA };

  const jsonRpcFault = (httpStatus: number, weftCode: string, data: object = {}) =>
    Response.json({
      jsonrpc: '2.0',
      id: 1,
      error: { code: -32000, message: 'No.', data: { weftCode, httpStatus, ...data } },
    });
  const session = {
    uploadId: 'upload-1',
    declaredMediaType: null,
    declaredByteLength: 4,
    receivedBytes: 0,
    state: 'open',
    createdAt: '2026-10-19T00:00:00.000Z',
    expiresAt: '2026-10-19T01:00:00.000Z',
  };

  type Served = {
    runs: Array<{ messages: Array<{ content: unknown }> }>;
    methods: string[];
    uploadFault: { current: ((method: string) => Response | undefined) | undefined };
  };

  /** A session of `seer`, over a Bureau whose run answers with `reply`. */
  function served(
    agents: unknown[],
    reply: () => Response = () =>
      sse([
        { type: 'RUN_STARTED', threadId: 'session-1', runId: 'run-1' },
        {
          type: 'RUN_FINISHED',
          threadId: 'session-1',
          runId: 'run-1',
          outcome: { type: 'success' },
        },
      ]),
    history: unknown[] = [],
  ): Served {
    const state: Served = { runs: [], methods: [], uploadFault: { current: undefined } };
    const answered = bureau(
      {
        'bureau.contexts.get': () => ({ ...CONTEXT, agentName: 'seer' }),
        'bureau.agents.list': () => ({ agents }),
        'bureau.assets.uploads.create': () => session,
        'bureau.assets.uploads.append': () => session,
        'bureau.assets.uploads.complete': () => ({
          assetId: 'asset-1',
          state: 'available',
          mediaType: 'image/png',
        }),
      },
      (url, init) => {
        if (url.endsWith('/messages')) {
          return Response.json({ threadId: 'session-1', messages: history });
        }
        if (url.includes('/threads/')) {
          return sse([{ type: 'RUN_ERROR', message: 'none', code: 'RUN_NOT_FOUND' }]);
        }
        if (url.includes('/agents/')) {
          state.runs.push(JSON.parse(typeof init?.body === 'string' ? init.body : '{}'));
          return reply();
        }
        const method = (
          JSON.parse(typeof init?.body === 'string' ? init.body : '{}') as { method?: string }
        ).method;
        if (method?.startsWith('bureau.assets.')) {
          state.methods.push(method);
          return state.uploadFault.current?.(method);
        }
        return undefined;
      },
    );
    restore = answered.restore;
    return state;
  }

  const open = () => {
    landAt('/chats/session-1');
    return mount({ sessionId: 'session-1', title: 'Plan the week', agentName: 'seer' });
  };

  const picker = (container: HTMLElement) =>
    container.querySelector<HTMLInputElement>('input[type="file"]');

  async function attach(container: HTMLElement, ...files: File[]): Promise<void> {
    const input = await waitFor(() => {
      const found = picker(container);
      if (found === null) throw new Error('The file picker did not render.');
      return found;
    });
    await fireEvent.change(input, { target: { files } });
  }

  const states = (container: HTMLElement) =>
    [...container.querySelectorAll('.chat-attachment-preview')].map((node) =>
      node.getAttribute('data-state'),
    );
  /**
   * The page's words for each attachment's failure. The composer draws a failure as one line under
   * the strip with Chat's own copy, and keeps the page's words as the chip's tooltip.
   */
  const reasonsOf = (container: HTMLElement) =>
    [...container.querySelectorAll('.chat-attachment-preview')].map(
      (node) => node.getAttribute('title') ?? '',
    );
  const png = (size = 4) => new File([new Uint8Array(size)], 'photo.png', { type: 'image/png' });

  test('turns the composer’s file picker on for an agent whose model takes media, accepting what it takes', async () => {
    const state = served([SEER]);
    const { container } = open();

    await waitFor(() => expect(picker(container)).not.toBeNull());

    expect(picker(container)?.getAttribute('accept')).toBe('text/*,image/*,application/pdf');
    expect(state.runs).toEqual([]);
  });

  test('offers no file picker for an agent that names no model, or while the agents are not known', async () => {
    served([{ ...SEER, media: null }]);
    const { container, findByText } = open();
    await findByText('Plan the week');

    await waitFor(() => expect(composerEditorOf(container)).not.toBeNull());
    expect(picker(container)).toBeNull();
  });

  test('uploads an attached file through the three upload operations and shows it ready', async () => {
    const state = served([SEER]);
    const { container } = open();

    await attach(container, png());

    await waitFor(() => expect(states(container)).toEqual(['ready']));
    expect(state.methods).toEqual([
      'bureau.assets.uploads.create',
      'bureau.assets.uploads.append',
      'bureau.assets.uploads.complete',
    ]);
  });

  test('sends the message with the uploaded asset as a file part, and clears the composer', async () => {
    const state = served([SEER]);
    const { container } = open();
    await attach(container, png());
    await waitFor(() => expect(states(container)).toEqual(['ready']));

    await sendMessage(container, 'What is this?');

    await waitFor(() => expect(state.runs).toHaveLength(1));
    expect(state.runs[0]?.messages[0]?.content).toEqual([
      { type: 'text', text: 'What is this?' },
      {
        type: 'image',
        source: { type: 'file', provider: 'bureau', value: 'asset-1', mimeType: 'image/png' },
      },
    ]);
    await waitFor(() => expect(states(container)).toEqual([]));
  });

  test('refuses a file over the limit for its type without uploading it, in the page’s words', async () => {
    const state = served([SEER]);
    const { container } = open();
    const big = png();
    Object.defineProperty(big, 'size', { value: 10 * MIB + 1 });

    await attach(container, big);

    await waitFor(() => expect(states(container)).toEqual(['error']));
    expect(reasonsOf(container)).toEqual([
      'photo.png. Can’t attach: 10\u00a0MB is over the 10\u00a0MB limit.',
    ]);
    // The composer's own line names the file and the limit, and offers Remove.
    expect(container.querySelector('.chat-input-attachment-reason-text')?.textContent).toBe(
      'photo.png is over the 10\u00a0MB limit.',
    );
    expect(state.methods).toEqual([]);
  });

  test('refuses a file larger than any limit of the model, and one of a type it does not take, without uploading', async () => {
    const state = served([
      {
        ...SEER,
        media: {
          ...MODEL_MEDIA,
          mimeFamilies: ['image'],
          mediaLimits: [{ modality: 'image', maxBytes: 3 * MIB }],
        },
      },
    ]);
    const { container } = open();
    const big = png();
    Object.defineProperty(big, 'size', { value: 4 * MIB });

    await attach(container, big, new File(['zip'], 'a.zip', { type: 'application/zip' }));

    await waitFor(() => expect(states(container)).toEqual(['error', 'error']));
    expect(reasonsOf(container)).toEqual([
      'photo.png. Can’t attach: 4.0\u00a0MB is over the 3.0\u00a0MB limit.',
      'a.zip. Can’t attach: ZIP files aren’t supported. Use PNG, JPG.',
    ]);
    expect(container.querySelector('.chat-input-attachment-reason-text')?.textContent).toBe(
      '1\u00a0file is over the 3\u00a0MB limit. 1\u00a0file can’t be attached.',
    );
    expect(state.methods).toEqual([]);
  });

  test.each([
    ['bureau.assets.uploads.append', () => jsonRpcFault(404, 'NotFound'), /upload expired/],
    [
      'bureau.assets.uploads.complete',
      () => jsonRpcFault(422, 'Unprocessable', { reason: 'safety-gate-flagged' }),
      /would not accept this file/,
    ],
    [
      'bureau.assets.uploads.complete',
      () => jsonRpcFault(422, 'Unprocessable', { reason: 'upload-incomplete' }),
      /Upload failed/,
    ],
    [
      'bureau.assets.uploads.append',
      () => new Response('Too large', { status: 413 }),
      /Upload failed/,
    ],
  ] as const)(
    'shows an upload fault from %s on the attachment as an error',
    async (failing, answer, words) => {
      const state = served([SEER]);
      state.uploadFault.current = (method) => (method === failing ? answer() : undefined);
      const { container } = open();

      await attach(container, png());

      await waitFor(() => expect(states(container)).toEqual(['error']));
      expect(reasonsOf(container).join(' ')).toMatch(words);
    },
  );

  test('refuses, without sending, a file already attached when the agent is switched to one that takes none', async () => {
    const plain = { ...AGENT, name: 'plain', displayName: 'Plain', media: null };
    const state = served([SEER, plain]);
    landAt('/chats/new?agent=seer');
    const { container, findByRole } = mount({
      sessionId: 'thread-1',
      title: null,
      agentName: 'seer',
      isNew: true,
    });
    await attach(container, png());
    await waitFor(() => expect(states(container)).toEqual(['ready']));

    await findByRole('combobox', { name: 'Agent' });
    await chooseOption(container, 'Plain', 'weft-chat-agent');

    await waitFor(() => expect(states(container)).toEqual(['error']));
    expect(reasonsOf(container)).toEqual([
      'photo.png. Can’t attach: this agent does not take files.',
    ]);
    // A file that needs attention holds Send until it is retried or removed (COR-2277).
    // The chip's cross and the line's glyph action carry the same name; the line's is the one asked.
    await fireEvent.click(
      container.querySelector<HTMLButtonElement>(
        '.chat-input-attachment-reason button[aria-label="Remove photo.png"]',
      )!,
    );
    await sendMessage(container, 'Hello');
    await waitFor(() => expect(state.runs).toHaveLength(1));
    expect(state.runs[0]?.messages[0]?.content).toBe('Hello');
  });

  test('offers no file picker while the page is still joining the session’s run', async () => {
    // The attach never answers, so the page is still joining when the picker would otherwise show.
    restore = bureau(
      {
        'bureau.contexts.get': () => ({ ...CONTEXT, agentName: 'seer' }),
        'bureau.agents.list': () => ({ agents: [SEER] }),
      },
      (url) => {
        if (url.endsWith('/messages'))
          return Response.json({ threadId: 'session-1', messages: [] });
        if (url.includes('/threads/') && url.endsWith('/run')) {
          return new Response(new ReadableStream({ start() {} }), {
            headers: { 'content-type': 'text/event-stream' },
          });
        }
        return undefined;
      },
    ).restore;
    landAt('/chats/session-1');
    const { container, findByText } = mount({
      sessionId: 'session-1',
      title: 'Plan the week',
      agentName: 'seer',
    });
    await findByText('Plan the week');
    // The agents are known by now, which is what would turn the picker on.
    await waitFor(() => expect(composerEditorOf(container)).not.toBeNull());
    await quietFor(100);

    expect(picker(container)).toBeNull();
  });

  test('turns the picker off while a run is going', async () => {
    served(
      [SEER],
      () =>
        new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(
                new TextEncoder().encode(
                  `data: ${JSON.stringify({ type: 'RUN_STARTED', threadId: 'session-1', runId: 'run-1' })}\n\n`,
                ),
              );
            },
          }),
          { headers: { 'content-type': 'text/event-stream' } },
        ),
    );
    const { container } = open();
    await waitFor(() => expect(picker(container)).not.toBeNull());

    await sendMessage(container, 'Hello');

    await waitFor(() => expect(picker(container)).toBeNull());
  });

  test('turns the picker off while the run waits on a person’s answer', async () => {
    served([SEER], () =>
      sse([
        { type: 'RUN_STARTED', threadId: 'session-1', runId: 'run-1' },
        {
          type: 'RUN_FINISHED',
          threadId: 'session-1',
          runId: 'run-1',
          outcome: {
            type: 'interrupt',
            interrupts: [
              { id: 'human-wait:native-1:q:0', reason: 'human-wait', message: 'Which one?' },
            ],
          },
        },
      ]),
    );
    const { container, findByText } = open();
    await waitFor(() => expect(picker(container)).not.toBeNull());

    await sendMessage(container, 'Ship it');

    expect(await findByText('Which one?')).not.toBeNull();
    expect(picker(container)).toBeNull();
  });

  test.each(['UNSUPPORTED_MEDIA_TYPE', 'MEDIA_NOT_ADMITTED', 'INVALID_INPUT'])(
    'tells a run refused with %s over an attachment in the page’s words, never the raw message',
    async (code) => {
      served([SEER], () =>
        sse([{ type: 'RUN_ERROR', message: 'Asset "asset-1" is deleted', code }]),
      );
      const { container, findByText, queryByText } = open();
      await attach(container, png());
      await waitFor(() => expect(states(container)).toEqual(['ready']));

      await sendMessage(container, 'Look');

      expect(await findByText(/model could not take an attached file/)).not.toBeNull();
      expect(queryByText(/asset-1/)).toBeNull();
    },
  );

  test('keeps the raw message for an INVALID_INPUT on a turn with no attachment', async () => {
    served([SEER], () =>
      sse([{ type: 'RUN_ERROR', message: 'The input is not valid.', code: 'INVALID_INPUT' }]),
    );
    const { container, findByText } = open();
    await findByText('Plan the week');

    await sendMessage(container, 'Hello');

    expect(await findByText('The input is not valid.')).not.toBeNull();
  });
});

describe('the files on a row', () => {
  const SEER = { ...AGENT, name: 'seer', displayName: 'Seer', media: null };
  const WORKFLOW_REVISION_PANEL = {
    plugin: 'inspectors',
    app: 'workflow-revision-review',
    title: 'Review workflow revision',
    uri: 'ui://inspectors/workflow-revision-review/v1',
    opensFromTool: 'bureau.workflows.update',
    placements: [{ kind: 'chat-tool', agentTool: 'bureau:workflows-propose-update' }],
  };
  const reload = (history: unknown[]) => {
    restore = bureau(
      { 'bureau.contexts.get': () => CONTEXT, 'bureau.agents.list': () => ({ agents: [SEER] }) },
      (url) => {
        if (url.endsWith('/messages')) {
          return Response.json({ threadId: 'session-1', messages: history });
        }
        if (url.includes('/threads/')) {
          return sse([{ type: 'RUN_ERROR', message: 'none', code: 'RUN_NOT_FOUND' }]);
        }
        return undefined;
      },
    ).restore;
    landAt('/chats/session-1');
    return mount({ sessionId: 'session-1', title: 'Plan the week', agentName: 'seer' });
  };

  const REPORT_SUMMARY_PANEL = {
    plugin: 'reports',
    app: 'summary',
    title: 'Report summary',
    uri: 'ui://reports/summary/v1',
    opensFromTool: 'bureau.reports.summarize',
    placements: [{ kind: 'chat-tool', agentTool: 'reports:summarize' }],
  };
  const reloadWithWorkflowRevisionPanel = (
    results: string | readonly string[],
    { tool = 'bureau__workflows-propose-update', panels = [WORKFLOW_REVISION_PANEL] } = {},
  ) => {
    const proposalResults = typeof results === 'string' ? [results] : results;
    let appReads = 0;
    restore = bureau(
      { 'bureau.contexts.get': () => CONTEXT, 'bureau.agents.list': () => ({ agents: [SEER] }) },
      (url) => {
        if (url.endsWith('/messages')) {
          return Response.json({
            threadId: 'session-1',
            messages: proposalResults.flatMap((result, index) => {
              const callId = index === 0 ? 'proposal-call' : 'malformed-proposal';
              return [
                {
                  id: callId,
                  role: 'assistant',
                  toolCalls: [
                    {
                      id: callId,
                      type: 'function',
                      function: {
                        name: tool,
                        arguments: '{"id":"daily","expectedHash":"hash-1"}',
                      },
                    },
                  ],
                },
                {
                  id: `${callId}-result`,
                  role: 'tool',
                  toolCallId: callId,
                  content: result,
                },
              ];
            }),
          });
        }
        if (url === '/host/panels') {
          appReads += 1;
          return Response.json({ apps: panels });
        }
        if (url.endsWith('/apps/workflow-revision-review')) {
          return Response.json({ html: '<div id="root">workflow review</div>' });
        }
        if (url.endsWith('/apps/summary')) {
          return Response.json({ html: '<div id="root">report summary</div>' });
        }
        if (url.includes('/threads/')) {
          return sse([{ type: 'RUN_ERROR', message: 'none', code: 'RUN_NOT_FOUND' }]);
        }
        return undefined;
      },
    ).restore;
    landAt('/chats/session-1');
    return {
      ...mount({ sessionId: 'session-1', title: 'Plan the week', agentName: 'seer' }),
      appReads: () => appReads,
    };
  };

  test('mounts the workflow revision panel for a completed proposal tool result', async () => {
    const { container, appReads } = reloadWithWorkflowRevisionPanel(
      JSON.stringify({
        status: 'ok',
        id: 'daily',
        baseHash: 'hash-1',
        proposedText: 'id: daily\ntrigger: 1h\nsteps: []',
      }),
    );

    await waitFor(() => expect(appReads()).toBe(1));
    await waitFor(() => {
      const frame = container.querySelector('iframe[title="Review workflow revision"]');
      expect(frame?.getAttribute('srcdoc')).toContain('workflow review');
    });
    // The panel is drawn, not folded away with its steps in a closed group.
    expect(
      container.querySelector('iframe[title="Review workflow revision"]')?.closest('[hidden]') ??
        null,
    ).toBeNull();
  });

  test('mounts the panel a second fixture agent tool names, not only the workflow proposal (COR-2214)', async () => {
    const { container, appReads } = reloadWithWorkflowRevisionPanel(
      JSON.stringify({ rows: 3, label: 'Weekly' }),
      { tool: 'reports__summarize', panels: [WORKFLOW_REVISION_PANEL, REPORT_SUMMARY_PANEL] },
    );

    await waitFor(() => expect(appReads()).toBe(1));
    await waitFor(() => {
      const frame = container.querySelector('iframe[title="Report summary"]');
      expect(frame?.getAttribute('srcdoc')).toContain('report summary');
    });
    expect(container.querySelector('iframe[title="Review workflow revision"]')).toBeNull();
  });

  test('mounts no panel for a tool no panel places itself on', async () => {
    const { container, appReads } = reloadWithWorkflowRevisionPanel(JSON.stringify({ rows: 3 }), {
      tool: 'reports__other',
      panels: [REPORT_SUMMARY_PANEL],
    });
    await waitFor(() => expect(appReads()).toBe(1));
    await quietFor(50);
    expect(container.querySelector('iframe')).toBeNull();
  });

  test('mounts no panel for a result that is a list, not a JSON object', async () => {
    const { container, appReads } = reloadWithWorkflowRevisionPanel(JSON.stringify([1, 2]), {
      tool: 'reports__summarize',
      panels: [REPORT_SUMMARY_PANEL],
    });
    await waitFor(() => expect(appReads()).toBe(1));
    await quietFor(50);
    expect(container.querySelector('iframe')).toBeNull();
  });

  test.each([
    {
      name: 'an invalid proposal',
      result: {
        status: 'invalid',
        code: 'schema',
        issues: [{ message: 'The trigger is unknown.' }],
      },
    },
    {
      name: 'a stale proposal, whose file changed since it was made',
      result: {
        status: 'conflict',
        id: 'daily',
        reason: 'workflow-file-changed',
        currentHash: 'hash-2',
      },
    },
  ])('mounts no panel for $name (the call did not do its work)', async ({ result }) => {
    const { container, appReads } = reloadWithWorkflowRevisionPanel(JSON.stringify(result));
    await waitFor(() => expect(appReads()).toBe(1));
    await quietFor(50);
    expect(container.querySelector('iframe')).toBeNull();
  });

  test('does not mount the workflow revision panel for a malformed proposal result', async () => {
    const { container, appReads } = reloadWithWorkflowRevisionPanel([
      JSON.stringify({
        status: 'ok',
        id: 'daily',
        baseHash: 'hash-1',
        proposedText: 'id: daily\ntrigger: 1h\nsteps: []',
      }),
      'not-json',
    ]);

    await waitFor(() => expect(appReads()).toBe(1));
    await waitFor(() =>
      expect(container.querySelectorAll('iframe[title="Review workflow revision"]')).toHaveLength(
        1,
      ),
    );
    expect(container.querySelector('[data-tool-call-row="malformed-proposal"] iframe')).toBeNull();
  });

  test('shows an image a run announces on the assistant row it ends with', async () => {
    restore = bureau(
      { 'bureau.contexts.get': () => CONTEXT, 'bureau.agents.list': () => ({ agents: [SEER] }) },
      (url) => {
        if (url.endsWith('/messages'))
          return Response.json({ threadId: 'session-1', messages: [] });
        if (url.includes('/threads/')) {
          return sse([{ type: 'RUN_ERROR', message: 'none', code: 'RUN_NOT_FOUND' }]);
        }
        if (!url.includes('/agents/')) return undefined;
        return sse([
          { type: 'RUN_STARTED', threadId: 'session-1', runId: 'run-1' },
          { type: 'TEXT_MESSAGE_START', messageId: 'reply', role: 'assistant' },
          { type: 'TEXT_MESSAGE_CONTENT', messageId: 'reply', delta: 'Here it is.' },
          {
            type: 'CUSTOM',
            name: 'bureau.asset-part',
            value: { messageId: 'reply', index: 1, assetId: 'returned-1', mediaType: 'image/png' },
          },
          { type: 'TEXT_MESSAGE_END', messageId: 'reply' },
          {
            type: 'RUN_FINISHED',
            threadId: 'session-1',
            runId: 'run-1',
            outcome: { type: 'success' },
          },
        ]);
      },
    ).restore;
    landAt('/chats/session-1');
    const { container, findByText } = mount({
      sessionId: 'session-1',
      title: 'Plan the week',
      agentName: 'seer',
    });
    await findByText('Plan the week');

    await sendMessage(container, 'Draw it');

    await findByText('Here it is.');
    await waitFor(() =>
      expect(
        container.querySelector('img[src="/bureau/assets/returned-1/content"]'),
      ).not.toBeNull(),
    );
  });

  test('shows the same assistant row after a reload, from the snapshot', async () => {
    const { container, findByText } = reload([
      { id: 'u1', role: 'user', content: 'Draw it' },
      {
        id: 'a1',
        role: 'assistant',
        content: 'Here it is.',
        metadata: {
          'bureau:assetParts': [{ index: 1, assetId: 'returned-1', mediaType: 'image/png' }],
        },
      },
    ]);

    await findByText('Here it is.');

    await waitFor(() =>
      expect(
        container.querySelector('img[src="/bureau/assets/returned-1/content"]'),
      ).not.toBeNull(),
    );
  });

  test('still shows a row that has no text of its own and no file, such as a tool call', async () => {
    const { container, findByText } = reload([
      { id: 'u1', role: 'user', content: 'Look it up' },
      {
        id: 'a1',
        role: 'assistant',
        toolCalls: [
          {
            id: 'call-1',
            type: 'function',
            function: { name: 'lookup-order', arguments: '{"id":"order-1"}' },
          },
        ],
      },
      { id: 't1', role: 'tool', toolCallId: 'call-1', content: 'found' },
      { id: 'a2', role: 'assistant', content: 'Done.' },
    ]);

    await findByText('Done.');
    expect(container.querySelector('.chat-tool-call-row')?.textContent).toContain('Lookup order');
  });

  test('shows only the files of a message that is only files, with no empty bubble', async () => {
    const { container, findByText } = reload([
      {
        id: 'u1',
        role: 'user',
        content: [
          {
            type: 'image',
            source: { type: 'file', provider: 'bureau', value: 'mine-1', mimeType: 'image/png' },
          },
        ],
      },
      { id: 'a1', role: 'assistant', content: 'Seen.' },
    ]);

    await findByText('Seen.');

    await waitFor(() =>
      expect(container.querySelector('img[src="/bureau/assets/mine-1/content"]')).not.toBeNull(),
    );
    expect(container.querySelectorAll('.chat-message-wrapper[data-role="user"]')).toHaveLength(0);
  });

  const TOOL_STEP_ASSET = { index: 0, assetId: 'step-image', mediaType: 'image/png' };

  test('shows an asset a step with tool calls and no text returned, after a reload, and keeps the tool call', async () => {
    const { container } = reload([
      { id: 'u1', role: 'user', content: 'Draw it' },
      {
        id: 'step-0',
        role: 'assistant',
        toolCalls: [
          { id: 'call-1', type: 'function', function: { name: 'lookup-order', arguments: '{}' } },
        ],
        metadata: { 'bureau:assetParts': [TOOL_STEP_ASSET] },
      },
      { id: 't1', role: 'tool', toolCallId: 'call-1', content: 'found' },
      { id: 'a2', role: 'assistant', content: 'Done.' },
    ]);

    await waitFor(() =>
      expect(
        container.querySelector('img[src="/bureau/assets/step-image/content"]'),
      ).not.toBeNull(),
    );
    expect(container.querySelector('.chat-tool-call-row')?.textContent).toContain('Lookup order');
  });

  test('shows an asset a step with tool calls and no text returned, live, and keeps the tool call', async () => {
    restore = bureau(
      { 'bureau.contexts.get': () => CONTEXT, 'bureau.agents.list': () => ({ agents: [SEER] }) },
      (url) => {
        if (url.endsWith('/messages'))
          return Response.json({ threadId: 'session-1', messages: [] });
        if (url.includes('/threads/')) {
          return sse([{ type: 'RUN_ERROR', message: 'none', code: 'RUN_NOT_FOUND' }]);
        }
        if (!url.includes('/agents/')) return undefined;
        return sse([
          { type: 'RUN_STARTED', threadId: 'session-1', runId: 'run-1' },
          {
            type: 'TOOL_CALL_START',
            toolCallId: 'call-1',
            toolCallName: 'lookup-order',
            parentMessageId: 'step-0',
          },
          { type: 'TOOL_CALL_ARGS', toolCallId: 'call-1', delta: '{}' },
          { type: 'TOOL_CALL_END', toolCallId: 'call-1' },
          {
            type: 'CUSTOM',
            name: 'bureau.asset-part',
            value: { messageId: 'step-0', ...TOOL_STEP_ASSET },
          },
          {
            type: 'TOOL_CALL_RESULT',
            messageId: 'r1',
            toolCallId: 'call-1',
            content: 'found',
            role: 'tool',
          },
          { type: 'TEXT_MESSAGE_START', messageId: 'reply', role: 'assistant' },
          { type: 'TEXT_MESSAGE_CONTENT', messageId: 'reply', delta: 'Done.' },
          { type: 'TEXT_MESSAGE_END', messageId: 'reply' },
          {
            type: 'RUN_FINISHED',
            threadId: 'session-1',
            runId: 'run-1',
            outcome: { type: 'success' },
          },
        ]);
      },
    ).restore;
    landAt('/chats/session-1');
    const { container, findByText } = mount({
      sessionId: 'session-1',
      title: 'Plan the week',
      agentName: 'seer',
    });
    await findByText('Plan the week');

    await sendMessage(container, 'Draw it');

    await waitFor(() =>
      expect(
        container.querySelector('img[src="/bureau/assets/step-image/content"]'),
      ).not.toBeNull(),
    );
    expect(container.querySelector('.chat-tool-call-row')?.textContent).toContain('Lookup order');
  });

  /** A session of `seer` whose run announces an image in a reply, then ends as `ending`. */
  const endingRun = (ending: unknown) => {
    restore = bureau(
      { 'bureau.contexts.get': () => CONTEXT, 'bureau.agents.list': () => ({ agents: [SEER] }) },
      (url) => {
        if (url.endsWith('/messages'))
          return Response.json({ threadId: 'session-1', messages: [] });
        if (url.includes('/threads/')) {
          return sse([{ type: 'RUN_ERROR', message: 'none', code: 'RUN_NOT_FOUND' }]);
        }
        if (!url.includes('/agents/')) return undefined;
        return sse([
          { type: 'RUN_STARTED', threadId: 'session-1', runId: 'run-1' },
          { type: 'TEXT_MESSAGE_START', messageId: 'reply', role: 'assistant' },
          { type: 'TEXT_MESSAGE_CONTENT', messageId: 'reply', delta: 'Here it is.' },
          {
            type: 'CUSTOM',
            name: 'bureau.asset-part',
            value: { messageId: 'reply', index: 1, assetId: 'returned-1', mediaType: 'image/png' },
          },
          { type: 'TEXT_MESSAGE_END', messageId: 'reply' },
          ending,
        ]);
      },
    ).restore;
    landAt('/chats/session-1');
    return mount({ sessionId: 'session-1', title: 'Plan the week', agentName: 'seer' });
  };

  test('shows the assets a run announced when it is stopped, on the row the stop leaves', async () => {
    const { container, findByText } = endingRun({
      type: 'RUN_FINISHED',
      threadId: 'session-1',
      runId: 'run-1',
      outcome: { type: 'cancelled' },
    });
    await findByText('Plan the week');

    await sendMessage(container, 'Draw it');

    await findByText('Here it is.');
    await waitFor(() =>
      expect(
        container.querySelector('img[src="/bureau/assets/returned-1/content"]'),
      ).not.toBeNull(),
    );
  });

  test('shows no asset for a run that ends in an error, whose rows the chat rolls back, and says it failed', async () => {
    const { container, findByText, queryByText } = endingRun({
      type: 'RUN_ERROR',
      message: 'The model failed.',
      code: 'UNKNOWN',
    });
    await findByText('Plan the week');

    await sendMessage(container, 'Draw it');

    expect(await findByText('The model failed.')).not.toBeNull();
    expect(queryByText('Here it is.')).toBeNull();
    expect(container.querySelector('img[src="/bureau/assets/returned-1/content"]')).toBeNull();
  });

  test('shows the person’s own attachments on their row after a reload, by kind', async () => {
    const { container, findByText } = reload([
      {
        id: 'u1',
        role: 'user',
        content: [
          { type: 'text', text: 'Look at these' },
          {
            type: 'image',
            source: { type: 'file', provider: 'bureau', value: 'mine-1', mimeType: 'image/png' },
          },
          {
            type: 'document',
            source: {
              type: 'file',
              provider: 'bureau',
              value: 'mine-2',
              mimeType: 'application/pdf',
            },
          },
        ],
      },
      { id: 'a1', role: 'assistant', content: 'Seen.' },
    ]);

    await findByText('Seen.');

    await waitFor(() => {
      expect(container.querySelector('img[src="/bureau/assets/mine-1/content"]')).not.toBeNull();
      expect(
        container.querySelector('a[href="/bureau/assets/mine-2/content"][download]'),
      ).not.toBeNull();
    });
    expect(container.textContent).toContain('Look at these');
  });
});

describe('a stop before the run’s first event', () => {
  test('shows the turn as stopped and takes no message until the run has been cancelled', async () => {
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const starts: string[] = [];
    const cancels: string[] = [];
    const stub = bureau({ 'bureau.contexts.get': () => CONTEXT }, (url, init) => {
      if (url.endsWith('/messages')) return Response.json({ threadId: 'session-1', messages: [] });
      if (url.includes('/threads/')) {
        return sse([{ type: 'RUN_ERROR', message: 'none', code: 'RUN_NOT_FOUND' }]);
      }
      if (url.includes('/cancel')) {
        cancels.push(url);
        return Response.json({ runId: 'native-1', status: 'aborted' });
      }
      if (url.includes('/runs/')) {
        return sse([{ type: 'RUN_ERROR', message: 'over', code: 'RUN_NOT_FOUND' }]);
      }
      if (!url.includes('/agents/')) return undefined;
      starts.push(typeof init?.body === 'string' ? init.body : '');
      const body = new ReadableStream<Uint8Array>({
        async start(controller) {
          await held;
          const started = {
            type: 'RUN_STARTED',
            threadId: 'session-1',
            runId: 'run-1',
            metadata: { '@lostgradient/bureau': { runId: 'native-1', sessionId: 'session-1' } },
          };
          controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(started)}\n\n`));
          controller.close();
        },
      });
      return new Response(body, { headers: { 'content-type': 'text/event-stream' } });
    });
    restore = stub.restore;
    landAt('/chats/session-1');
    const { container, findByText, findByRole, queryByText } = mount({
      sessionId: 'session-1',
      title: 'Plan the week',
      agentName: 'assistant',
    });
    await findByText('Plan the week');
    await sendMessage(container, 'Start');
    await waitFor(() => expect(starts).toHaveLength(1));

    const stop = await findByRole('button', { name: /stop/i });
    stop.focus();
    await fireEvent.pointerDown(stop, { pointerType: 'mouse' });
    await fireEvent.click(stop);

    // The page says the turn is stopped, and its composer takes a draft: Enter sends no follow-up.
    await waitFor(() => expect(queryByText('Stopping…')).not.toBeNull());
    expect(document.activeElement).toBe(composerEditorOf(container));
    const composer = await typeInComposer(container, 'And the invoices');
    await fireEvent.keyDown(composer, { key: 'Enter' });
    expect(composerTextOf(container)).toBe('And the invoices');
    expect(stub.calls.map((call) => call.method)).not.toContain('bureau.contexts.input');
    expect(starts).toHaveLength(1);
    expect(cancels).toEqual([]);

    release();

    await waitFor(() => expect(cancels).toHaveLength(1));
    await waitFor(() => expect(queryByText('Stopping…')?.textContent ?? null).toBeNull());
    // The draft waits for the person to send it.
    expect(composerTextOf(container)).toBe('And the invoices');
    expect(starts).toHaveLength(1);
  });
});
