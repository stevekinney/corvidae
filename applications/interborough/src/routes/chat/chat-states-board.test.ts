/**
 * The Chat page states of the ChatStates board (COR-2016, design rows 19a, 19b, 19c, 19e, 19f, 19h,
 * 19k, 19p, 20f and 20h, and COR-2725's tool-only turns), read as a person reads them: the top bar,
 * the title and its status word, the conversation, the rail rows and the composer's blocked row.
 * `chat-states.spec.ts` once asserted all of this in a browser, one chat at a time against the
 * sample world; it keeps what only a browser shows (the colours a notice is drawn in, full contrast,
 * where a control sits above the composer at a phone width, the restart banner above the heading,
 * and the journeys that leave the page), and `chat-conversation-states.test.ts` holds the rows of
 * the same board that read only the conversation. This file holds the rest, over the same records
 * the capture serves (`fixtures/chat-states.ts`).
 */
import { cleanup, fireEvent, render, waitFor, within } from '@testing-library/svelte';
import { afterEach, describe, expect, setSystemTime, test } from 'bun:test';

import {
  billingThreadWithPartialReply,
  ENDED_ON_TOOL_CALL_THREAD,
  ENDED_PARTIAL_REPLY,
  endedOnToolCallMessages,
  FAILED_PARTWAY_REPLY,
  failedPartwayMessages,
  HELD_BY_PLUGIN_REASON,
  HELD_BY_PLUGIN_TITLE,
  heldByPluginMessages,
  REFUND_TITLE,
  tasksOf,
} from '~/fixtures/chat-states.ts';
import { CHAT_COPY } from '~/src/application/copy/chat.ts';
import { clockTime } from '~/src/lib/format/clock.ts';
import type { ProvidersSnapshot } from '~/src/lib/host-providers.ts';
import QueryPage from '~/src/lib/query-page.test-harness.svelte';
import {
  AGENT,
  bureau,
  composerEditor,
  CONTEXT,
  landAt,
} from '~/src/lib/route-component.test-support.ts';
import Harness from './chat-page.test-harness.svelte';
import Chats from './chats.svelte';

let restore: (() => void) | undefined;
afterEach(() => {
  setSystemTime();
  cleanup();
  restore?.();
  restore = undefined;
});

const RUNNER = {
  ...AGENT,
  name: 'tool-runner',
  displayName: 'tool-runner',
  media: { modalities: {}, mimeFamilies: [], mediaLimits: [] },
};
const SONNET = {
  provider: 'anthropic',
  model: 'claude-sonnet-5-5',
  displayName: 'Claude Sonnet 5.5',
};

const providers = (connected: boolean) =>
  Response.json({
    configurationRevision: null,
    providers: [{ name: 'anthropic', configured: true, hasKey: connected, connected }],
    catalog: [],
    models: [],
  } satisfies ProvidersSnapshot);

type Answers = Record<string, (params: Record<string, unknown>) => unknown>;

/** Serves one chat whose thread is `messages` and whose run has nothing to join, as a finished one does. */
function serve(
  messages: readonly Record<string, unknown>[],
  options: {
    connected?: boolean;
    context?: Record<string, unknown>;
    answers?: Answers;
    stream?: () => Response;
  } = {},
) {
  const served = bureau(
    {
      'bureau.agents.list': () => ({ agents: [RUNNER, AGENT] }),
      'bureau.agents.models': () => ({ selectable: true, models: [SONNET], default: SONNET }),
      'bureau.contexts.get': () => ({
        ...CONTEXT,
        agentName: 'tool-runner',
        title: REFUND_TITLE,
        configVersion: 1,
        ...options.context,
      }),
      'bureau.contexts.window': () => ({
        maxTokens: 200_000,
        usedEstimated: 76_000,
        usedReported: null,
        categories: [],
      }),
      'bureau.tasks.list': () => ({ tasks: [], nextPageToken: null }),
      'bureau.reviews.list': () => ({ reviews: [] }),
      ...options.answers,
    },
    (url) => {
      if (url.endsWith('/host/providers')) return providers(options.connected ?? true);
      if (url.endsWith('/messages')) return Response.json({ threadId: 'session-1', messages });
      if (!url.includes('/threads/')) return undefined;
      if (options.stream !== undefined) return options.stream();
      return new Response(
        `data: ${JSON.stringify({ type: 'RUN_ERROR', message: 'none', code: 'RUN_NOT_FOUND' })}\n\n`,
        { headers: { 'content-type': 'text/event-stream' } },
      );
    },
  );
  restore = served.restore;
  landAt('/chats/session-1');
  return served;
}

/** The chat page under the shell's top bar, as the board draws it. */
function mount(title: string, agentName = 'tool-runner') {
  return render(Harness, { props: { sessionId: 'session-1', title, agentName } } as never);
}

const text = (element: Element | null | undefined): string =>
  (element?.textContent ?? '').replace(/\s+/g, ' ').trim();

const header = (container: HTMLElement): HTMLElement =>
  container.querySelector<HTMLElement>('[data-testid="chat-header"]')!;
const transcript = (container: HTMLElement): HTMLElement =>
  container.querySelector<HTMLElement>('[aria-label="Chat conversation"]')!;
const blockedRow = (container: HTMLElement): HTMLElement | null =>
  container.querySelector<HTMLElement>('[data-chat-composer-status="blocked"]');
const railRow = (container: HTMLElement, tool: string): HTMLElement =>
  [...container.querySelectorAll<HTMLElement>('.chat-tool-call-row')]
    .filter((row) => row.textContent?.includes(tool))
    .at(-1)!;
/** The time a one-step group says once, in its header, for the row inside it. */
const groupTime = (row: HTMLElement): string | undefined =>
  row
    .closest('.chat-tool-call-timeline')
    ?.querySelector('.chat-tool-call-summary-duration')
    ?.textContent?.trim();
/**
 * Opens every closed group of tool calls, as a person does: Chat draws a turn's steps under one
 * header and opens it on a failure, a denial, a link or a call that waits, so a step in any other
 * group is drawn once its header is chosen (COR-2723).
 */
const openToolCalls = async (container: HTMLElement): Promise<void> => {
  for (const toggle of container.querySelectorAll<HTMLElement>(
    '.chat-tool-call-toggle[aria-expanded="false"]',
  )) {
    await fireEvent.click(toggle);
  }
};
const userMessage = (container: HTMLElement): HTMLElement =>
  transcript(container).querySelector<HTMLElement>('[data-role="user"], .chat-message--user')!;

/**
 * The status word beside a chat's title and the tone of the Badge it is drawn as. A Badge that
 * only reserves the heading's space (`aria-hidden`, drawn invisible) says nothing, as a person
 * reads the page.
 */
function statusOf(container: HTMLElement): { word: string; tone: string | null } {
  const badge = header(container).querySelector(
    '.cinder-page-header__status .cinder-badge:not([aria-hidden="true"])',
  );
  return {
    word: text(badge),
    tone: badge?.getAttribute('data-cinder-variant') ?? null,
  };
}

/** The shell's top bar as the board copies it over every frame (19a). */
function expectTopBar(view: ReturnType<typeof mount>): void {
  const trail = view.getByRole('navigation', { name: 'Breadcrumb' });
  expect(within(trail).getByRole('link', { name: 'Chat' })).not.toBeNull();
  expect(text(view.getByRole('button', { name: /^Search everything/ }))).toContain('⌘');
  expect(view.getByRole('button', { name: /^Notifications/ })).not.toBeNull();
  expect(view.getByRole('button', { name: 'Quick settings' })).not.toBeNull();
}

const canceledBilling = (): unknown => ({
  tasks: [
    {
      ...tasksOf('failed-partway')[0],
      id: 'run-billing',
      contextId: 'session-1',
      status: 'canceled',
      finishReason: 'aborted',
      statusMessage: null,
    },
  ],
  nextPageToken: null,
});

const finishedRun = (chat: 'failed-partway' | 'ended-on-tool-call') => (): unknown => ({
  tasks: tasksOf(chat).map((task) => ({ ...task, contextId: 'session-1' })),
  nextPageToken: null,
});

describe('a chat the server ended when it restarted (19a, 19b, 19c, 19e)', () => {
  const ASKED_AT = Date.parse('2026-10-29T17:04:00.000Z');
  const billing = billingThreadWithPartialReply([
    {
      id: 'user-1',
      role: 'user',
      content: 'Rename the billing tables',
      metadata: { 'conversationalist:createdAt': new Date(ASKED_AT).toISOString() },
    },
  ]);
  const ended = { endReason: 'host-stopped', title: 'Rename the billing tables' };

  async function open() {
    serve(billing, { context: ended, answers: { 'bureau.tasks.list': canceledBilling } });
    const view = mount('Rename the billing tables');
    await view.findByText(ENDED_PARTIAL_REPLY);
    await waitFor(() =>
      expect(view.container.querySelector('.chat-note[data-notice]')).not.toBeNull(),
    );
    return view;
  }

  test('keeps the conversation readable under a heading that says Ended with a neutral dot, and a more menu (19a, 19b)', async () => {
    const view = await open();

    expectTopBar(view);
    const trail = view.getByRole('navigation', { name: 'Breadcrumb' });
    expect(within(trail).getByRole('button', { name: 'Rename the billing tables' })).not.toBeNull();
    expect(
      view.getByRole('heading', { level: 1, name: 'Rename the billing tables' }),
    ).not.toBeNull();
    // Ended is a chat-only word with a neutral dot.
    expect(statusOf(view.container)).toEqual({ word: 'Ended', tone: 'neutral' });
    expect(
      within(header(view.container)).getByRole('button', { name: 'More actions' }),
    ).not.toBeNull();
    // A notice that stops the chat is one warning tone, and nothing is drawn as a banner.
    expect(view.container.querySelectorAll('.cinder-banner')).toHaveLength(0);
  });

  test('keeps the person’s message dated, with Branch and Copy, and no time or day under a reply the Bureau recorded no time for (19c)', async () => {
    const view = await open();
    const conversation = transcript(view.container);

    const message = userMessage(view.container);
    expect(message.textContent).toContain('Rename the billing tables');
    expect(message.textContent).toContain(
      new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric' }).format(ASKED_AT),
    );
    expect(message.textContent).toContain(clockTime(ASKED_AT));
    expect(within(message).getByRole('button', { name: /Branch/ })).not.toBeNull();
    expect(within(message).getByRole('button', { name: /Copy/ })).not.toBeNull();
    // A reply the Bureau recorded no time for is not dated by the moment it was read: no time under
    // it and no band for today above the Oct 29 message.
    const reply = [...conversation.querySelectorAll('article')].find((article) =>
      article.textContent?.includes(ENDED_PARTIAL_REPLY),
    )!;
    expect(reply.querySelectorAll('time')).toHaveLength(0);
    expect(conversation.textContent).not.toMatch(/today/i);
    expect(conversation.textContent).not.toContain('November 7');
    // It follows the reply that arrived, in reading order.
    const shown = conversation.textContent ?? '';
    expect(shown.indexOf(ENDED_PARTIAL_REPLY)).toBeGreaterThanOrEqual(0);
    expect(shown.indexOf('The server restarted')).toBeGreaterThan(
      shown.indexOf(ENDED_PARTIAL_REPLY),
    );
  });

  test('says in the one blocked row that the chat has ended, with New chat, and has no text box (19c)', async () => {
    const view = await open();

    const row = blockedRow(view.container)!;
    expect(row.textContent).toContain(CHAT_COPY.composer.ended);
    expect(within(row).getByRole('link', { name: 'New chat' })).not.toBeNull();
    expect(view.queryByRole('textbox', { name: /^Message/ })).toBeNull();
  });

  test('expires no approval: a restart ends a chat’s run, not a review, and “Expired” belongs to the Reviews page (19e)', async () => {
    const view = await open();

    expect(view.container.querySelectorAll('.cinder-approval-card')).toHaveLength(0);
    expect(view.queryByText('Expired')).toBeNull();
  });
});

describe('a chat waiting on its person, with no provider connected (19e, 19f, 19h, COR-2451)', () => {
  const ASKED_AT = Date.parse('2026-11-02T16:42:00.000Z');
  const LOOKED_UP = ASKED_AT + 1000;
  const iso = (milliseconds: number): string => new Date(milliseconds).toISOString();
  const stamp = (milliseconds: number) => ({ 'conversationalist:createdAt': iso(milliseconds) });
  const reply = { provider: 'anthropic', model: 'claude-sonnet-5-5' };
  const requirement = 'Tool "issue-refund" (changes tier) requires approval (mode: on-changes).';
  /** The 4471 refund the sample world holds: a looked-up order, a reply, and Issue refund waiting. */
  const refund: Record<string, unknown>[] = [
    { id: 'user-refund', role: 'user', content: REFUND_TITLE, metadata: stamp(ASKED_AT) },
    {
      id: 'run-refund:step:0',
      role: 'assistant',
      metadata: { ...stamp(LOOKED_UP), 'bureau:replyModel': reply },
      toolCalls: [
        {
          id: 'refund-lookup',
          type: 'function',
          function: { name: 'lookup-order', arguments: '{"orderId":"4471"}' },
          metadata: stamp(LOOKED_UP),
        },
      ],
    },
    {
      id: 'run-refund:step:0:result:refund-lookup',
      role: 'tool',
      toolCallId: 'refund-lookup',
      content: '$42.00, delivered Monday, flagged damaged',
      metadata: {
        toolTiming: { startedAt: iso(LOOKED_UP), endedAt: iso(LOOKED_UP + 400) },
        ...stamp(LOOKED_UP + 400),
        'conversationalist:toolResult': {
          outcome: 'success',
          content: '$42.00, delivered Monday, flagged damaged',
        },
      },
    },
    {
      id: 'run-refund:step:1',
      role: 'assistant',
      content: 'Order 4471 is flagged damaged. I need your approval to refund it.',
      metadata: { ...stamp(LOOKED_UP + 600), 'bureau:replyModel': reply },
      toolCalls: [
        {
          id: 'refund-issue',
          type: 'function',
          function: { name: 'issue-refund', arguments: '{"orderId":"4471","amount":42}' },
          metadata: stamp(LOOKED_UP + 600),
        },
      ],
    },
    {
      id: 'run-refund:step:1:result:refund-issue',
      role: 'tool',
      toolCallId: 'refund-issue',
      content: requirement,
      metadata: {
        ...stamp(LOOKED_UP + 620),
        'conversationalist:toolResult': {
          outcome: 'action_required',
          action: {
            type: 'approval',
            message: 'Refund order 4471?',
            risk: 'medium',
            operation: { argsPreview: { orderId: '4471', amount: 42 }, kind: 'other' },
            policyVersion: 'policy:1',
            idempotencyKey: 'approval:refund-4471',
          },
          content: requirement,
        },
      },
    },
  ];

  async function open(connected = false) {
    serve(refund, { connected, context: { activity: 'awaiting-input' } });
    const view = mount(REFUND_TITLE);
    await view.findByRole('button', { name: 'Refund $42.00' });
    return view;
  }

  test('shows the chat waiting on you once, in the conversation, with its message, its Lookup order row and its reply (19f)', async () => {
    const view = await open();

    expectTopBar(view);
    const trail = view.getByRole('navigation', { name: 'Breadcrumb' });
    expect(within(trail).getByRole('button', { name: /^Please refund order 4471/ })).not.toBeNull();
    // One waiting status, in the conversation, not also under the title (19e, COR-2451).
    expect(text(header(view.container))).not.toContain('Waiting on you');
    const waiting = [
      ...transcript(view.container).querySelectorAll('.chat-tool-call-status'),
    ].filter((element) => text(element) === 'Waiting for approval');
    expect(waiting).toHaveLength(1);
    await openToolCalls(view.container);
    expect(transcript(view.container).textContent).toContain(REFUND_TITLE);
    expect(
      within(userMessage(view.container)).getByRole('button', { name: /Copy/ }),
    ).not.toBeNull();
    const lookup = railRow(view.container, 'Lookup order');
    expect(lookup.textContent).toContain('4471');
    // Lookup order says what it found in words, as the board draws it, and took 0.4s.
    expect(lookup.textContent).toContain('$42.00, delivered Monday, flagged damaged');
    expect(groupTime(lookup)).toBe('0.4s');
    // The reply is stamped with when it was written and, after Copy, the model, then Reply details
    // and the Quote message and Regenerate actions (row 16k).
    const details = [
      ...view.container.querySelectorAll('[role="group"][aria-label="Message details"]'),
    ]
      .map((group) => text(group))
      .find((words) => words.includes('Claude Sonnet 5.5'));
    // `text` collapses whitespace, the no-break space before PM included.
    expect(details).toMatch(
      new RegExp(
        `${clockTime(LOOKED_UP + 600).replace('\u00a0', ' ')} Copy Claude Sonnet 5\\.5 Reply details Quote message Regenerate`,
      ),
    );
  });

  test('replaces only the composer with the Connect a model provider row, and draws no banner (19f, COR-2285 V4)', async () => {
    const view = await open();

    const row = blockedRow(view.container)!;
    expect(row.textContent).toContain('Connect a model provider');
    expect(
      within(row)
        .getByRole('button', { name: 'Connect provider' })
        .classList.contains('button-variant-primary'),
    ).toBe(true);
    expect(view.container.querySelectorAll('[data-chat-availability]')).toHaveLength(0);
    expect(view.container.querySelectorAll('.cinder-banner')).toHaveLength(0);
  });

  test('keeps Approve and Deny enabled, queues nothing, and says nothing of a provider under the approval (19h, COR-2327 N4)', async () => {
    const view = await open();

    for (const name of ['Refund $42.00', 'Deny']) {
      const button = view.getByRole('button', { name }) as HTMLButtonElement;
      expect(button.disabled).toBe(false);
      expect(button.getAttribute('aria-disabled')).not.toBe('true');
    }
    expect(view.container.querySelectorAll('.weft-chat-approval__provider-note')).toHaveLength(0);
    // Nothing pretends to be pending: no queued message, no "Sending" line.
    expect(view.container.textContent).not.toMatch(/(^|\s)Queued/);
    expect(view.container.textContent).not.toMatch(/Sending…|Sending resumes/);
  });

  test('leaves the approval answerable when a provider is connected too (19e)', async () => {
    const view = await open(true);

    expect(
      (view.getByRole('button', { name: 'Refund $42.00' }) as HTMLButtonElement).disabled,
    ).toBe(false);
    expect(text(header(view.container))).not.toContain('Waiting on you');
  });
});

describe('an approval of an agent a disabled plugin holds back (19k)', () => {
  const HELD_NOW = Date.parse('2026-11-02T16:46:10.000Z');
  const unavailable = {
    'bureau.agents.definitions.get': () => ({
      id: 'demo:release-helper',
      source: 'code',
      state: 'unavailable',
      unavailable: { code: 'plugin-disabled', message: 'Plugin Demo is disabled' },
      name: 'release-helper',
      description: null,
      a2a: false,
      hash: null,
      problem: null,
      definition: null,
      codeDefinition: null,
    }),
  };

  async function open() {
    setSystemTime(new Date(HELD_NOW));
    serve(heldByPluginMessages(), {
      context: {
        agentName: 'demo:release-helper',
        title: HELD_BY_PLUGIN_TITLE,
        activity: 'awaiting-input',
      },
      answers: {
        ...unavailable,
        'bureau.tasks.list': () => ({
          tasks: tasksOf('held-by-plugin').map((task) => ({ ...task, contextId: 'session-1' })),
          nextPageToken: null,
        }),
      },
    });
    const view = mount(HELD_BY_PLUGIN_TITLE, 'demo:release-helper');
    await view.findByText(HELD_BY_PLUGIN_REASON);
    return view;
  }

  test('reads its title with no status word, an Unavailable approval, and the message and List changes row it held (19k)', async () => {
    const view = await open();

    expectTopBar(view);
    const trail = view.getByRole('navigation', { name: 'Breadcrumb' });
    expect(within(trail).getByRole('button', { name: HELD_BY_PLUGIN_TITLE })).not.toBeNull();
    expect(view.getByRole('heading', { level: 1, name: HELD_BY_PLUGIN_TITLE })).not.toBeNull();
    await waitFor(() => expect(statusOf(view.container)).toEqual({ word: '', tone: null }));
    expect(
      text(transcript(view.container).querySelector('.cinder-approval-card__state-word')),
    ).toBe('Unavailable');

    const user = userMessage(view.container);
    expect(user.textContent).toContain(HELD_BY_PLUGIN_TITLE);
    expect(user.textContent).toContain(clockTime(Date.parse('2026-11-02T16:34:00.000Z')));
    expect(within(user).getByRole('button', { name: /Branch/ })).not.toBeNull();
    expect(within(user).getByRole('button', { name: /Copy/ })).not.toBeNull();
    await openToolCalls(view.container);
    const row = railRow(view.container, 'List changes');
    expect(row.textContent).toContain('2.4');
    expect(row.textContent).toContain('→ 12 changes since 2.3');
    expect(groupTime(row)).toBe('0.8s');
  });

  test('draws no banner: the blocked row names the agent and the plugin once, with Enable and restart (19k)', async () => {
    const view = await open();

    expect(view.container.querySelectorAll('.cinder-banner')).toHaveLength(0);
    await waitFor(() =>
      expect(blockedRow(view.container)?.textContent).toContain(
        'Release helper isn’t available. Enable the Demo plugin to continue.',
      ),
    );
    expect(
      within(blockedRow(view.container)!).getByRole('button', { name: 'Enable and restart' }),
    ).not.toBeNull();
    expect(view.container.textContent?.split('Release helper isn’t available')).toHaveLength(2);
  });

  test('keeps an unavailable approval’s input readable without exposing decision actions (20f)', async () => {
    const view = await open();

    const card = transcript(view.container).querySelector<HTMLElement>('.cinder-approval-card')!;
    expect(card.getAttribute('data-cinder-layout')).toBe('decision');
    expect(card.getAttribute('data-cinder-risk')).toBe('medium');
    expect(card.textContent).toContain('Publish notes for 2.4?');
    expect(text(card.querySelector('.cinder-approval-card__state-word'))).toBe('Unavailable');
    expect(text(card.querySelector('.cinder-approval-card__asker-source'))).toBe(
      'Approval from Release helper',
    );
    expect(text(card.querySelector('.cinder-approval-card__asker-time'))).toBe('12 min ago');
    expect(card.textContent).toContain(HELD_BY_PLUGIN_REASON);
    const controls = within(card);
    expect(controls.queryByRole('group', { name: 'Approval actions' })).toBeNull();
    expect(controls.queryByRole('button', { name: /^(Approve|Deny)$/ })).toBeNull();

    const inputDisclosure = [...card.querySelectorAll('summary')].find(
      (summary) => summary.textContent?.trim() === 'Input',
    )!;
    expect(inputDisclosure.closest('details')?.open).toBe(false);
    await fireEvent.click(inputDisclosure);
    expect(inputDisclosure.closest('details')?.open).toBe(true);
    const input = controls.getByRole('group', { name: 'Input' });
    // Inside the `<details>`, so the closed state above is what kept it from view.
    expect(inputDisclosure.closest('details')?.contains(input)).toBe(true);
    expect(input.textContent).toContain('Version 2.4');
    expect(input.textContent).toContain('Changes 12');
    await openToolCalls(view.container);
    expect(groupTime(railRow(view.container, 'List changes'))).toBe('0.8s');
  });
});

describe('a reply that failed partway (19p)', () => {
  async function open() {
    serve(failedPartwayMessages(), {
      answers: { 'bureau.tasks.list': finishedRun('failed-partway') },
    });
    const view = mount(REFUND_TITLE);
    await view.findByText('This answer is incomplete.');
    await waitFor(() => expect(statusOf(view.container).word).toBe('Failed'));
    return view;
  }

  test('is Failed with a danger dot, keeps the message, the Lookup order row and the partial text (19p)', async () => {
    const view = await open();

    expectTopBar(view);
    expect(statusOf(view.container)).toEqual({ word: 'Failed', tone: 'danger' });
    expect(transcript(view.container).textContent).toContain(FAILED_PARTWAY_REPLY);
    const user = userMessage(view.container);
    expect(user.textContent).toContain(REFUND_TITLE);
    expect(user.textContent).toContain(clockTime(Date.parse('2026-11-02T16:41:00.000Z')));
    await openToolCalls(view.container);
    const lookup = railRow(view.container, 'Lookup order');
    expect(lookup.textContent).toContain('4471');
    expect(groupTime(lookup)).toBe('0.4s');
  });

  test('says why under the partial text, with Retry and the link to the run’s explanation, and keeps the composer live (19p, COR-2533)', async () => {
    const view = await open();

    const line = transcript(view.container).querySelector(
      '.chat-turn-outcome[data-kind="failed"]',
    )!;
    expect(line.textContent).toContain('This answer is incomplete.');
    expect(line.textContent).toContain(
      'The reply stopped partway: the model provider dropped the connection.',
    );
    expect(line.textContent).toContain('Retry keeps what was written so far.');
    expect(within(line as HTMLElement).getByRole('button', { name: 'Retry' })).not.toBeNull();
    expect(
      within(line as HTMLElement)
        .getByRole('link', { name: 'Why it failed' })
        .getAttribute('href'),
    ).toMatch(/^\/runs\/.+#failure-explanation$/);
    expect(view.container.querySelectorAll('.weft-chat-strip')).toHaveLength(0);
    expect(view.queryByText('The agent did not answer')).toBeNull();
    // A provider is connected, so the composer takes a message.
    const editor = await composerEditor(view.container);
    expect(editor.getAttribute('aria-label')).toMatch(/^Message/);
    expect(blockedRow(view.container)).toBeNull();
  });
});

describe('a turn that ends on a tool call (20h, now R6)', () => {
  async function open() {
    serve(endedOnToolCallMessages(), {
      answers: { 'bureau.tasks.list': finishedRun('ended-on-tool-call') },
    });
    const view = mount(REFUND_TITLE);
    await view.findByRole('button', { name: 'Try again' });
    await waitFor(() => expect(statusOf(view.container).word).toBe('Done'));
    return view;
  }

  test('is Done with a success dot, shows the message and the Lookup order row, and has no agent reply (20h)', async () => {
    const view = await open();

    expectTopBar(view);
    expect(statusOf(view.container)).toEqual({ word: 'Done', tone: 'success' });
    const user = userMessage(view.container);
    expect(user.textContent).toContain(REFUND_TITLE);
    expect(user.textContent).toContain(clockTime(Date.parse('2026-11-02T16:41:00.000Z')));
    expect(within(user).getByRole('button', { name: /Branch/ })).not.toBeNull();
    expect(within(user).getByRole('button', { name: /Copy/ })).not.toBeNull();
    await openToolCalls(view.container);
    const lookup = railRow(view.container, 'Lookup order');
    expect(lookup.textContent).toContain('4471');
    expect(lookup.textContent).toContain('→ $42.00, delivered Monday, flagged damaged');
    expect(groupTime(lookup)).toBe('0.4s');
    expect(transcript(view.container).querySelectorAll('[data-role="assistant"]')).toHaveLength(0);
    expect(transcript(view.container).querySelectorAll('.chat-note')).toHaveLength(0);
  });
});

describe('a chat turn of only tool calls and how it ended (COR-2725)', () => {
  const stoppedRun = (status: 'canceled' | 'failed') => (): unknown => ({
    tasks: tasksOf('ended-on-tool-call').map((task) => ({
      ...task,
      contextId: 'session-1',
      status,
      finishReason: status === 'canceled' ? 'aborted' : 'error',
      statusMessage: status === 'failed' ? 'The model provider dropped the connection.' : null,
    })),
    nextPageToken: null,
  });

  test('reads Running in the title and in the chat’s row while the run’s stream is lost, beside the one notice that says so', async () => {
    const messages = endedOnToolCallMessages();
    // The stream reads the run's rows, then ends with no terminal event: it dropped.
    const dropped = (): Response =>
      new Response(
        [
          { type: 'RUN_STARTED', threadId: 'session-1', runId: 'run-states-dropped' },
          { type: 'MESSAGES_SNAPSHOT', messages },
        ]
          .map((event) => `data: ${JSON.stringify(event)}\n\n`)
          .join(''),
        { headers: { 'content-type': 'text/event-stream' } },
      );
    const listed = {
      'bureau.contexts.list': () => ({
        contexts: [
          {
            ...CONTEXT,
            id: 'session-1',
            title: REFUND_TITLE,
            agentName: 'tool-runner',
            lastMessagePreview: REFUND_TITLE,
            activity: 'running',
          },
        ],
        nextOffset: null,
      }),
    };
    serve(messages, { stream: dropped, context: { activity: 'running' }, answers: listed });
    const view = mount(REFUND_TITLE);

    const retryNow = await view.findByRole('button', { name: 'Retry now' });
    const notice = retryNow.closest('.chat-connection-notice')!;
    expect(text(notice)).toMatch(/Connection lost\. Reconnecting/u);
    expect(view.container.querySelectorAll('.chat-connection-notice')).toHaveLength(1);
    expect(view.container.querySelectorAll('.chat-turn-outcome')).toHaveLength(0);
    await waitFor(() => expect(text(header(view.container))).toContain('Running'));
    expect(text(header(view.container))).not.toContain('Done');
    cleanup();

    const list = render(QueryPage, { props: { page: Chats } } as never);
    const row = await waitFor(() => {
      const found = list.container.querySelector(`[data-chat="session-1"]`);
      if (found === null) throw new Error('No row yet.');
      return found;
    });
    await waitFor(() => expect(text(row)).toContain('Running'));
  });

  test('puts the outcome of a stopped turn before the message the person typed after its steps', async () => {
    const [user, call, result] = endedOnToolCallMessages();
    const typed = {
      id: 'user-states-follow-up',
      role: 'user',
      content: 'And check order 4472 too.',
      metadata: { _followUp: true },
    };
    serve([user!, call!, result!, typed], {
      answers: { 'bureau.tasks.list': stoppedRun('canceled') },
    });
    const view = mount(REFUND_TITLE);

    const resume = await view.findByRole('button', { name: 'Continue' });
    const stopped = resume.closest('.chat-turn-outcome')!;
    expect(stopped.getAttribute('data-kind')).toBe('stopped');
    const after = transcript(view.container).querySelector(`[data-message-id="${typed.id}"]`)!;
    expect(after).not.toBeNull();
    expect(Boolean(stopped.compareDocumentPosition(after) & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(
      true,
    );
  });

  test('says after Discard that the run was stopped, in the person’s message alone, and the title keeps saying Stopped', async () => {
    const thread = endedOnToolCallMessages();
    const served = serve(thread, {
      answers: {
        'bureau.tasks.list': stoppedRun('canceled'),
        'bureau.contexts.discardturn': (params) => {
          // The Bureau removed the run's rows: the thread read again holds the person's message alone.
          thread.splice(1);
          return { contextId: 'session-1', runId: params['runId'], removed: 2, revision: 4 };
        },
      },
    });
    const view = mount(REFUND_TITLE);

    await fireEvent.click(await view.findByRole('button', { name: 'Discard' }));

    await view.findByText('The run was stopped.');
    expect(view.container.querySelectorAll('.chat-turn-outcome')).toHaveLength(0);
    expect(text(header(view.container))).toContain('Stopped');
    expect(view.container.querySelectorAll('.weft-chat-strip')).toHaveLength(0);
    expect(
      served.calls.filter((call) => call.method === 'bureau.contexts.discardturn'),
    ).toHaveLength(1);
    expect(served.calls.some((call) => call.method === 'bureau.contexts.resumeturn')).toBe(false);
    expect(ENDED_ON_TOOL_CALL_THREAD).toContain('ended-on-tool-call');
  });

  test('says a refused Discard once, on the turn, in words that name no reply, and brings both controls back', async () => {
    const { StubFault } = await import('~/src/lib/bureau-stub.test-support.ts');
    serve(endedOnToolCallMessages(), {
      answers: {
        'bureau.tasks.list': stoppedRun('canceled'),
        'bureau.contexts.discardturn': () => {
          throw new StubFault('Conflict', 409, 'refused', { reason: 'history-changed' });
        },
      },
    });
    const view = mount(REFUND_TITLE);
    const discard = await view.findByRole('button', { name: 'Discard' });
    const stopped = discard.closest('.chat-turn-outcome') as HTMLElement;

    await fireEvent.click(within(stopped).getByRole('button', { name: 'Discard' }));

    await waitFor(() =>
      expect(view.container.querySelectorAll('.chat-turn-command-failure')).toHaveLength(1),
    );
    expect(text(view.container.querySelector('.chat-turn-command-failure'))).toContain(
      'The stopped turn wasn’t discarded. Try again.',
    );
    await waitFor(() => {
      expect(
        (within(stopped).getByRole('button', { name: 'Discard' }) as HTMLButtonElement).disabled,
      ).toBe(false);
      expect(
        (within(stopped).getByRole('button', { name: 'Continue' }) as HTMLButtonElement).disabled,
      ).toBe(false);
    });
  });
});
