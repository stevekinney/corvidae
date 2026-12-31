/**
 * The conversation page's composer, over a stubbed Bureau: its placeholder and hint, Stop in Send's
 * place with the steering line while the chat works, answer mode while a question waits, and the
 * blocked row that replaces the text box when no provider is connected, when the host stopped the
 * chat, and when the agent's plugin is disabled.
 */
import { quietFor } from '@lostgradient/testing/wait-until';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/svelte';
import { afterEach, describe, expect, test } from 'bun:test';

import { ConnectionMonitor } from '~/src/application/connection.svelte.ts';
import { CHAT_COPY } from '~/src/application/copy/chat.ts';
import { restartProbing } from '~/src/application/restart/host-restart-flow.svelte.ts';
import { readyAgent } from '~/src/lib/bureau-stub.test-support.ts';
import type { ProvidersSnapshot } from '~/src/lib/host-providers.ts';
import { installFakePluginHost } from '~/src/lib/plugins-host.test-support.ts';
import QueryPage from '~/src/lib/query-page.test-harness.svelte';
import { createQueryClient } from '~/src/lib/query.ts';
import {
  AGENT,
  bureau,
  composerEditor,
  composerPlaceholderOf,
  composerTextOf,
  CONTEXT,
  landAt,
  typeInComposer,
} from '~/src/lib/route-component.test-support.ts';
import { router } from '~/src/lib/router.svelte.ts';
import ChatConversation from './chat-conversation.svelte';

let restore: (() => void) | undefined;
afterEach(() => {
  cleanup();
  restore?.();
  restore = undefined;
});

const COPY = CHAT_COPY.composer;
const SONNET = { provider: 'anthropic', model: 'claude-sonnet-5', displayName: 'Claude Sonnet 5' };
const RUNNER = {
  ...AGENT,
  name: 'tool-runner',
  displayName: 'Tool runner',
  media: { modalities: {}, mimeFamilies: [], mediaLimits: [] },
};
const TURNS = [
  { id: 'u1', role: 'user', content: 'Question' },
  { id: 'a1', role: 'assistant', content: 'Answer' },
];

const provider = (hasKey: boolean, connected = hasKey) =>
  Response.json({
    configurationRevision: null,
    providers: [{ name: 'anthropic', configured: true, hasKey, connected }],
    catalog: [],
    models: [],
  } satisfies ProvidersSnapshot);

/** The stream the page joins: closed at once for an idle chat, held open for a run that is going. */
function thread(running: boolean) {
  return (url: string): Response | undefined => {
    if (url.endsWith('/messages')) return Response.json({ threadId: 'session-1', messages: TURNS });
    if (url.endsWith('/host/providers')) return undefined;
    if (!url.includes('/threads/')) return undefined;
    const frames = running
      ? [
          { type: 'RUN_STARTED', threadId: 'session-1', runId: 'run-1' },
          { type: 'MESSAGES_SNAPSHOT', messages: TURNS },
        ]
      : [{ type: 'RUN_ERROR', message: 'none', code: 'RUN_NOT_FOUND' }];
    return new Response(
      new ReadableStream({
        start(controller) {
          for (const frame of frames) {
            controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(frame)}\n\n`));
          }
          if (!running) controller.close();
        },
      }),
      { headers: { 'content-type': 'text/event-stream' } },
    );
  };
}

type Answers = Record<string, (params: Record<string, unknown>) => unknown>;

function serve(
  answers: Answers = {},
  options: {
    running?: boolean;
    hasKey?: boolean;
    /** Whether the provider can be called; its key when left out. A keyless provider is `true` with no key. */
    connected?: boolean;
    agent?: typeof RUNNER;
  } = {},
) {
  const running = options.running ?? false;
  const handler = thread(running);
  const served = bureau(
    {
      'bureau.agents.list': () => ({ agents: [options.agent ?? RUNNER, AGENT] }),
      'bureau.agents.models': () => ({ selectable: true, models: [SONNET], default: SONNET }),
      'bureau.contexts.get': () => ({ ...CONTEXT, agentName: 'tool-runner', configVersion: 1 }),
      'bureau.contexts.window': () => ({
        maxTokens: 200_000,
        usedEstimated: 76_000,
        usedReported: null,
        categories: [],
      }),
      'bureau.tasks.list': () => ({ tasks: [], nextOffset: null }),
      ...answers,
    },
    (url) =>
      url.endsWith('/host/providers')
        ? provider(options.hasKey ?? true, options.connected)
        : handler(url),
  );
  restore = served.restore;
  landAt('/chats/session-1');
  return served;
}

function mount(agentName = 'tool-runner', isNew = false) {
  return render(QueryPage, {
    props: {
      page: ChatConversation,
      pageProps: { sessionId: 'session-1', title: 'Plan the week', agentName, isNew },
      client: createQueryClient(),
    },
  } as never);
}

const row = (container: HTMLElement) =>
  container.querySelector<HTMLElement>('[data-chat-composer-status="blocked"]');
const status = (container: HTMLElement) =>
  container.querySelector('.chat-input-status')?.textContent?.trim();
/** The composer's editor host, there from the composer's first frame while its editor loads. */
const composer = (container: HTMLElement) =>
  container.querySelector<HTMLElement>('.chat-input-editor');

describe('the live composer', () => {
  test('is addressed to the agent by its name, with nothing under it and a quiet disabled Send', async () => {
    serve();
    const { container } = mount();

    await waitFor(() => expect(composerPlaceholderOf(container)).toBe('Message Tool runner…'));
    // COR-2438: no line of help under the composer; Send's tooltip names the key.
    expect(container.querySelector('.chat-input-hint')).toBeNull();
    const send = container.querySelector<HTMLButtonElement>('[data-chat-send]')!;
    expect(send.classList.contains('button-variant-secondary')).toBe(true);
    expect(send.disabled).toBe(true);
    expect(row(container)).toBeNull();
  });

  test('keeps Stop in Send’s place while the chat works, and says a message sent now waits for the run', async () => {
    serve({}, { running: true });
    const { container } = mount();

    await waitFor(() =>
      expect(container.querySelector('button[aria-label="Stop generating"]')).not.toBeNull(),
    );
    expect(container.querySelector('button[aria-label="Send message"]')).toBeNull();
    await waitFor(() => expect(status(container)).toBe(COPY.working));
    expect(container.querySelector('.chat-input-hint')).toBeNull();
  });
});

describe('the draft store (COR-2284 C7)', () => {
  const WORKSPACE = { workspaceId: 'workspace-1', actorId: 'actor-1' };
  const KEY = `interborough:identity:${JSON.stringify(['workspace-1', 'actor-1'])}:chat-draft:session-1`;
  afterEach(() => window.localStorage.removeItem(KEY));

  function mountAs() {
    return render(QueryPage, {
      props: {
        page: ChatConversation,
        pageProps: { sessionId: 'session-1', title: 'Plan the week', agentName: 'tool-runner' },
        client: createQueryClient(),
        principal: { workspace: WORKSPACE, scopes: [] },
      },
    } as never);
  }

  test('keeps what is typed, puts it back with the draft-restored drawer, and Discard draft forgets it', async () => {
    serve();
    const first = mountAs();
    await typeInComposer(first.container, 'Refund order 4471 in full');
    expect(JSON.parse(window.localStorage.getItem(KEY) ?? '{}')).toMatchObject({
      text: 'Refund order 4471 in full',
    });
    first.unmount();

    const again = mountAs();
    const drawer = () =>
      again.container.querySelector<HTMLElement>('[data-chat-composer-drawer="draft-restored"]');
    await waitFor(() => expect(drawer()).not.toBeNull());
    expect(drawer()?.textContent).toContain('Restored your unsent draft from');
    await waitFor(() => expect(composerTextOf(again.container)).toBe('Refund order 4471 in full'));

    const discard = [...drawer()!.querySelectorAll('button')].find(
      (button) => button.textContent?.trim() === 'Discard draft',
    )!;
    await fireEvent.click(discard);

    await waitFor(() => expect(drawer()).toBeNull());
    expect(window.localStorage.getItem(KEY)).toBe('');
  });

  test('is kept per person: another actor on the same chat finds no draft and no drawer (COR-2724 actor change)', async () => {
    serve();
    const first = mountAs();
    await typeInComposer(first.container, 'Actor one’s draft');
    first.unmount();

    const other = render(QueryPage, {
      props: {
        page: ChatConversation,
        pageProps: { sessionId: 'session-1', title: 'Plan the week', agentName: 'tool-runner' },
        client: createQueryClient(),
        principal: { workspace: { workspaceId: 'workspace-1', actorId: 'actor-2' }, scopes: [] },
      },
    } as never);
    await composerEditor(other.container);
    await quietFor(100);

    expect(composerTextOf(other.container)).toBe('');
    expect(
      other.container.querySelector('[data-chat-composer-drawer="draft-restored"]'),
    ).toBeNull();
    // What actor two types is theirs, and leaves actor one's draft where it was.
    await typeInComposer(other.container, 'Actor two’s draft');
    expect(JSON.parse(window.localStorage.getItem(KEY) ?? '{}')).toMatchObject({
      text: 'Actor one’s draft',
    });
    window.localStorage.removeItem(
      `interborough:identity:${JSON.stringify(['workspace-1', 'actor-2'])}:chat-draft:session-1`,
    );
  });

  test('is kept per chat: another chat of the same person starts with an empty box (COR-2724 draft isolation)', async () => {
    serve();
    window.localStorage.setItem(KEY, JSON.stringify({ text: 'For session one', savedAt: 1 }));
    landAt('/chats/session-2');
    const view = render(QueryPage, {
      props: {
        page: ChatConversation,
        pageProps: { sessionId: 'session-2', title: 'Other chat', agentName: 'tool-runner' },
        client: createQueryClient(),
        principal: { workspace: WORKSPACE, scopes: [] },
      },
    } as never);
    await composerEditor(view.container);
    await quietFor(100);

    expect(composerTextOf(view.container)).toBe('');
    expect(view.container.querySelector('[data-chat-composer-drawer="draft-restored"]')).toBeNull();
  });

  test('persists an edit after restoring a draft, including when it returns to the restored text', async () => {
    serve();
    const first = mountAs();
    await typeInComposer(first.container, 'Draft A');
    first.unmount();

    const restored = mountAs();
    await waitFor(() => expect(composerTextOf(restored.container)).toBe('Draft A'));
    await typeInComposer(restored.container, 'Draft B');
    await typeInComposer(restored.container, 'Draft A');
    expect(JSON.parse(window.localStorage.getItem(KEY) ?? '{}')).toMatchObject({ text: 'Draft A' });
    restored.unmount();

    const reopened = mountAs();
    await waitFor(() => expect(composerTextOf(reopened.container)).toBe('Draft A'));
  });
});

describe('a blocked composer', () => {
  test('keeps a chat with messages readable with no provider, and Chat replaces only the text box with the Connect provider row (COR-2285 V4)', async () => {
    serve({}, { hasKey: false, connected: false });
    const { container } = mount();

    await waitFor(() => expect(row(container)).not.toBeNull());
    expect(row(container)?.textContent).toContain('Connect a model provider');
    const buttons = [...row(container)!.querySelectorAll('a, button')];
    expect(buttons.map((button) => button.textContent?.trim())).toEqual(['Connect provider']);
    expect(buttons[0]?.classList.contains('button-variant-primary')).toBe(true);
    expect(composer(container)).toBeNull();
    // The transcript is still there, and nothing stands in its place.
    expect(container.querySelector('[data-chat-availability]')).toBeNull();
    expect(container.querySelector<HTMLElement>('.chat-timeline')?.style.display).not.toBe('none');
    await fireEvent.click(buttons[0] as HTMLElement);
    expect(router.pathname).toBe('/settings/models');
  });

  test('keeps the text box under the offline drawer while the server does not answer, with no second retry (COR-2284 C5)', async () => {
    serve();
    const monitor = new ConnectionMonitor({ probe: () => new Promise<never>(() => undefined) });
    monitor.reportUnreachable();
    try {
      const { container } = render(QueryPage, {
        props: {
          page: ChatConversation,
          pageProps: { sessionId: 'session-1', title: 'Plan the week', agentName: 'tool-runner' },
          client: createQueryClient(),
          connection: monitor,
        },
      } as never);

      const drawer = () =>
        container.querySelector<HTMLElement>('[data-chat-composer-drawer="offline"]');
      await waitFor(() => expect(drawer()).not.toBeNull());
      expect(row(container)).toBeNull();
      expect(composer(container)).not.toBeNull();
      expect([...drawer()!.querySelectorAll('a, button')]).toEqual([]);
    } finally {
      monitor.dispose();
    }
  });

  test('on a new chat with no provider is Chat’s Connect a model provider state, in place of the welcome and the composer (COR-2285 V4)', async () => {
    serve({}, { hasKey: false, connected: false });
    const { container } = mount('tool-runner', true);

    await waitFor(() =>
      expect(container.querySelector('[data-chat-availability="unconfigured"]')).not.toBeNull(),
    );
    const state = container.querySelector<HTMLElement>('[data-chat-availability="unconfigured"]')!;
    expect(state.textContent).toContain('Connect a model provider');
    const connect = [...state.querySelectorAll('button')].find(
      (button) => button.textContent?.trim() === 'Connect provider',
    );
    expect(connect?.classList.contains('button-variant-primary')).toBe(true);
    expect(container.querySelector<HTMLElement>('.chat-input-wrapper')?.style.display).toBe('none');
    expect(row(container)).toBeNull();
  });

  test('leaves a scripted agent’s composer alone, since it needs no provider', async () => {
    serve(
      {
        'bureau.agents.models': () => ({ selectable: false, models: [], default: null }),
        'bureau.agents.list': () => ({ agents: [{ ...AGENT, media: null }] }),
        'bureau.contexts.get': () => ({ ...CONTEXT, configVersion: 1 }),
      },
      { hasKey: false, connected: false },
    );
    const { container } = mount('assistant');

    await waitFor(() => expect(composerPlaceholderOf(container)).toBe('Message Assistant…'));
    // Give the provider answer time to arrive: the row never appears.
    await waitFor(() => expect(container.querySelector('#weft-chat-permission')).not.toBeNull());
    expect(row(container)).toBeNull();
  });

  test.each([
    ['an open chat', false],
    ['a new chat', true],
  ])(
    'leaves %s alone whose agent runs on a paired Worker, which needs no provider here',
    async (_what, isNew) => {
      const agent = { ...RUNNER, worker: true };
      serve({}, { hasKey: false, connected: false, agent });
      const { container } = mount('tool-runner', isNew);

      await waitFor(() => expect(composer(container)).not.toBeNull());
      // The provider answer is read in a later turn, and would have replaced the composer by now.
      await quietFor(100);
      expect(composer(container)).not.toBeNull();
      expect(row(container)).toBeNull();
      expect(container.querySelector('[data-chat-availability="unconfigured"]')).toBeNull();
    },
  );

  test('says the agent can’t run, and asks for no provider, once its Worker isn’t paired', async () => {
    const message = "This Worker isn't paired.";
    const waiting = {
      ...readyAgent({ id: 'tool-runner' }),
      state: 'invalid',
      problem: {
        code: 'needs-setup',
        message,
        issues: [{ path: 'worker.installation', message }],
      },
    };
    serve(
      {
        'bureau.agents.list': () => ({ agents: [AGENT] }),
        'bureau.agents.definitions.get': () => waiting,
      },
      { hasKey: false, connected: false },
    );
    const { container } = mount();
    await waitFor(() => expect(row(container)?.textContent).toContain(COPY.agentNotAvailable));
    expect(container.textContent).not.toContain('Connect');
  });

  test('is not drawn once a provider holds a key', async () => {
    serve({}, { hasKey: true, connected: true });
    const { container } = mount();

    await waitFor(() => expect(composer(container)).not.toBeNull());
    expect(row(container)).toBeNull();
  });

  test('is not drawn when the only provider is keyless, which is connected with no key saved (COR-2414)', async () => {
    serve({}, { hasKey: false, connected: true });
    const { container } = mount();

    await waitFor(() => expect(composer(container)).not.toBeNull());
    // The provider answer is read in a later turn: a reader that took the keyless provider for
    // none would have replaced the composer with the blocked row by now.
    await quietFor(100);
    expect(composer(container)).not.toBeNull();
    expect(row(container)).toBeNull();
    expect(container.textContent).not.toContain(COPY.noProvider);
  });

  test('says the host stopped a chat when it restarted, with a New chat link', async () => {
    serve({
      'bureau.contexts.get': () => ({
        ...CONTEXT,
        agentName: 'tool-runner',
        configVersion: 1,
        endReason: 'host-stopped',
      }),
    });
    const { container } = mount();

    await waitFor(() => expect(row(container)?.textContent).toContain(COPY.ended));
    const link = row(container)!.querySelector('a')!;
    expect(link.textContent?.trim()).toBe(COPY.newChat);
    expect(link.getAttribute('href')).toBe('/chats/new');
    expect(composer(container)).toBeNull();
  });

  test('names the agent and its disabled plugin once, and Enable and restart opens a confirmation that names the effect on running work', async () => {
    serve({
      'bureau.agents.definitions.get': () => ({
        id: 'demo:release-helper',
        source: 'code',
        state: 'unavailable',
        unavailable: { code: 'plugin-disabled', message: 'Plugin Demo is disabled' },
        name: 'Release helper',
        description: null,
        a2a: false,
        hash: null,
        problem: null,
        definition: null,
        codeDefinition: null,
      }),
      'bureau.contexts.get': () => ({
        ...CONTEXT,
        agentName: 'demo:release-helper',
        configVersion: 1,
      }),
    });
    const { container, findByRole } = mount('demo:release-helper');

    await waitFor(() =>
      expect(row(container)?.textContent).toContain(
        'Release helper isn’t available. Enable the Demo plugin to continue.',
      ),
    );
    expect(composer(container)).toBeNull();

    await fireEvent.click(await findByRole('button', { name: COPY.enableAndRestart }));

    const dialog = await findByRole('dialog');
    expect(dialog.textContent).toContain('Enable the Demo plugin and restart?');
    expect(dialog.textContent).toContain(
      'Running work picks up where it stopped; reviews stay waiting.',
    );
    // The composer stays read-only until the person confirms.
    expect(composer(container)).toBeNull();
  });

  test('offers no Enable and restart to a caller who may not change plugin settings', async () => {
    serve({
      'bureau.agents.definitions.get': () => ({
        id: 'demo:release-helper',
        source: 'code',
        state: 'unavailable',
        unavailable: { code: 'plugin-disabled', message: 'Plugin Demo is disabled' },
        name: 'Release helper',
        description: null,
        a2a: false,
        hash: null,
        problem: null,
        definition: null,
        codeDefinition: null,
      }),
      'bureau.contexts.get': () => ({
        ...CONTEXT,
        agentName: 'demo:release-helper',
        configVersion: 1,
      }),
    });
    const host = installFakePluginHost([{ name: 'demo', enabled: false, contributions: [] }], {
      configurationLockReason: 'operator',
    });
    try {
      const { container, queryByRole } = mount('demo:release-helper');

      await waitFor(() => expect(row(container)?.textContent).toContain('isn’t available'));
      await waitFor(() =>
        expect(
          queryByRole('button', { name: COPY.enableAndRestart })?.outerHTML ?? null,
        ).toBeNull(),
      );
      expect(host.requests.length).toBeGreaterThan(0);
    } finally {
      host.restore();
    }
  });

  test('Enable and restart keeps the conversation on screen under the shared restart banner, which offers Try again once the host stopped answering', async () => {
    const probing = { ...restartProbing };
    restartProbing.delayMs = 0;
    restartProbing.retryDelayMs = () => 60_000;
    serve({
      'bureau.agents.definitions.get': () => ({
        id: 'demo:release-helper',
        source: 'code',
        state: 'unavailable',
        unavailable: { code: 'plugin-disabled', message: 'Plugin Demo is disabled' },
        name: 'Release helper',
        description: null,
        a2a: false,
        hash: null,
        problem: null,
        definition: null,
        codeDefinition: null,
      }),
      'bureau.contexts.get': () => ({
        ...CONTEXT,
        agentName: 'demo:release-helper',
        configVersion: 1,
      }),
    });
    const host = installFakePluginHost([{ name: 'demo', enabled: false, contributions: [] }], {
      downFor: 1,
    });
    try {
      const { container, findByRole, findByTestId } = mount('demo:release-helper');
      await fireEvent.click(await findByRole('button', { name: COPY.enableAndRestart }));
      const dialog = await findByRole('dialog');
      await fireEvent.click(
        [...dialog.querySelectorAll('button')].find(
          (button) => button.textContent?.trim() === CHAT_COPY.composer.enableDialog.confirm,
        )!,
      );

      const banner = await findByTestId('chat-restart-banner');
      await waitFor(() => expect(banner.textContent).toContain('Try again'));
      expect(container.querySelector('.weft-chat-surface')).not.toBeNull();
    } finally {
      host.restore();
      Object.assign(restartProbing, probing);
    }
  });
});
