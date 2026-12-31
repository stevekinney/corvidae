/**
 * The Memory tab of an agent's page (`/agents/:agent/memory`) against a stand-in for the server's
 * memory operations: the list with the open memory beside it (`?selected=`), the search that runs as
 * you type, the kind and writer filters, one memory's rows (Came from, Written by, History), adding
 * a memory (with its Undo toast), what forgetting answers in each of the deletion's states,
 * correcting in place (the original is kept in the history), and the governance actions (share,
 * hold, quarantine, export). The tab words its own first load and its failure in its body
 * (`agent-tab-state.svelte`); the Agents view's frame owns not-found (`application/view-frame.test.ts`).
 * The real server is exercised in the Playwright suite. Row 45r forgets at once with an Undo toast,
 * and the forget is sent only once the toast closes (COR-2429), because the Bureau has no way to
 * bring a forgotten memory back.
 */
import { stubPrototypeMethod } from '@lostgradient/testing';
import { cleanup, fireEvent, render, waitFor, within } from '@testing-library/svelte';
import { afterEach, describe, expect, jest, mock, test } from 'bun:test';
import { flushSync, tick } from 'svelte';

import { AGENT_PAGE_COPY } from '~/src/application/copy/agents.ts';
import { MEMORY_COPY } from '~/src/application/copy/memory.ts';
import { RETRY_LABEL } from '~/src/application/copy/views.ts';
import ToastHost, { dismissToast } from '~/src/application/toast-host.svelte';
import {
  installBureauStub,
  StubFault,
  type BureauHandler,
  type BureauStub,
} from '~/src/lib/bureau-stub.test-support.ts';
import { AGENT, CONTEXT, landAt } from '~/src/lib/route-component.test-support.ts';
import { router } from '~/src/lib/router.svelte.ts';
import AgentDetail from './agent-detail.svelte';
import FramedMemory from './agent-memory-frame.test-harness.svelte';
import MemoryToasts from './agent-memory-toasts.test-harness.svelte';
import AgentMemory from './agent-memory.svelte';
import { excerpt } from './memory-presentation.ts';

let stub: BureauStub | undefined;
afterEach(() => {
  jest.useRealTimers();
  cleanup();
  stub?.restore();
  stub = undefined;
});

/** The direct page tests use an explicit eligible workspace principal, as the shell does. */
const mount = (page: unknown, pageProps: Record<string, unknown> = {}) =>
  render(MemoryToasts, {
    props: {
      page,
      pageProps,
      principal: {
        scopes: [],
        subject: 'tester',
        unauthenticatedAccess: null,
        workspace: { workspaceId: 'test-workspace', actorId: 'tester', memorySharing: true },
      },
    },
  } as never);

/** What the agent is called where the page names it (`AGENT` in the shared support). */
const AGENT_NAME = 'Assistant';
/** The words of the add dialog, which name the agent. */
const ADD_LABEL = MEMORY_COPY.add.dialog.label(AGENT_NAME);
/** What the toast says after a memory was added. */
const ADDED_TOAST = MEMORY_COPY.add.saved(AGENT_NAME);
/** The title of the chat the first memory came from, and the link that names it. */
const CHAT_TITLE = 'Where is order 4398?';
const CHAT_LINK = MEMORY_COPY.detail.cameFrom.chat(CHAT_TITLE);

/** A fact the agent wrote from a chat. */
const AISLE = {
  id: 'memory-aisle',
  content: 'The user prefers aisle seats.',
  memoryClass: 'episodic',
  kind: 'fact',
  source: 'conversation',
  writer: 'agent',
  trust: 'untrusted',
  createdAt: '2026-10-19T08:00:00.000Z',
  sessionId: 'session-1',
};
/** A fact the person wrote. */
const WINDOW = {
  ...AISLE,
  id: 'memory-window',
  content: 'The user prefers window seats.',
  memoryClass: 'semantic',
  source: 'operator',
  writer: 'person',
  trust: 'verified',
  sessionId: null,
};
/** A how-to the agent wrote. */
const RECIPE = {
  ...AISLE,
  id: 'memory-recipe',
  content: 'To book a flight, ask for the date first.',
  memoryClass: 'procedural',
  kind: 'how-to',
};
/** A fact the agent wrote, and a second one, so the writer filter has a person's memory to hide. */
const FACT = {
  ...AISLE,
  id: 'memory-fact',
  content: 'The user lives in Lisbon.',
  memoryClass: 'semantic',
};
const NO_LINEAGE = { runId: null, corrects: null, correctedBy: null };
/** What `bureau.memory.get` answers for a memory: the lineage and the versions a correction replaced. */
const detailOf_ = (
  memory: unknown,
  lineage: {
    runId: string | null;
    corrects: string | null;
    correctedBy: string | null;
  } = NO_LINEAGE,
  history: unknown[] = [],
): { memory: unknown; lineage: typeof lineage; history: unknown[] } => ({
  memory,
  lineage,
  history,
});

const RECEIPT = {
  deletionId: 'deletion-1',
  awaitingHoldRelease: false,
  open: true,
  targets: [
    { target: 'source-evidence', lane: 'synchronous', status: 'completed' },
    { target: 'durable-snapshots', lane: 'bounded-async', status: 'pending' },
  ],
};

type Answers = Record<string, BureauHandler>;

/** An element's text with its whitespace collapsed, as a reader sees it. */
const textOf = (element: Element | null | undefined): string =>
  (element?.textContent ?? '').replace(/\s+/g, ' ').trim();

/** The list handlers that answer the quarantined memories themselves, which `bureau` leaves alone. */
const quarantineAware = new WeakSet<BureauHandler>();

/** A list handler that answers `state: 'quarantined'` itself, as the server does. */
function listing(handler: BureauHandler): BureauHandler {
  quarantineAware.add(handler);
  return handler;
}

/**
 * The server for one test: an agent with memories, and whatever a test overrides. A list a test
 * overrides without caring for quarantine lists no quarantined memory, as a server with none does.
 */
function bureau(answers: Answers = {}): BureauStub {
  const list = answers['bureau.memory.list'];
  stub = installBureauStub({
    'bureau.agents.list': () => ({ agents: [AGENT] }),
    'bureau.memory.list': (params) =>
      params['state'] === 'quarantined'
        ? { memories: [], nextOffset: null }
        : { memories: [AISLE, WINDOW], nextOffset: null },
    'bureau.memory.search': () => ({ hits: [] }),
    'bureau.memory.get': (params) => detailOf_(params['id'] === WINDOW.id ? WINDOW : AISLE),
    'bureau.contexts.get': () => ({ ...CONTEXT, title: CHAT_TITLE }),
    'bureau.memory.forget': (params) => ({
      id: params['id'],
      deletion: 'completed',
      receipt: RECEIPT,
    }),
    ...answers,
    ...(list === undefined || quarantineAware.has(list)
      ? {}
      : {
          'bureau.memory.list': (params: Record<string, unknown>) =>
            params['state'] === 'quarantined' ? { memories: [], nextOffset: null } : list(params),
        }),
  });
  return stub;
}

function open(path = '/agents/assistant/memory', pageProps: Record<string, unknown> = {}) {
  landAt(path);
  return mount(AgentMemory, pageProps);
}

/** The list's row for a memory, found by its identifier. */
const rowOf = (view: ReturnType<typeof open>, id: string): HTMLElement => {
  const row = view.container.querySelector<HTMLElement>(`[data-memory="${id}"]`);
  if (row === null) throw new Error(`No row for ${id}.`);
  return row;
};

/** Opens the memory whose text is `content`, by clicking its row, and returns the details. */
async function openDetails(
  view: Pick<ReturnType<typeof open>, 'findByText' | 'findByRole'>,
  content: string,
) {
  const text = await view.findByText(content);
  const opener = text.closest('button');
  if (opener === null) throw new Error(`No row holds "${content}".`);
  await fireEvent.click(opener);
  const region = await view.findByRole('region', { name: MEMORY_COPY.detail.heading });
  // The details read the memory again: wait for its text to be the details' own.
  await waitFor(() => expect(region.querySelector('[data-memory-detail]')).not.toBeNull());
  await waitFor(() => expect(within(region).queryByRole('status')?.outerHTML ?? null).toBeNull());
  // The governance actions sit under "More options": open it, as a person does to reach them.
  const more = region.querySelector<HTMLDetailsElement>('details');
  if (more !== null) more.open = true;
  return region;
}

/** The toast a forget shows, with its Undo, once it is on the page. */
async function forgetToastOf(
  view: Pick<ReturnType<typeof open>, 'container'>,
): Promise<HTMLElement> {
  return waitFor(() => {
    const toast = view.container.ownerDocument.querySelector<HTMLElement>(
      '.cinder-toast[data-cinder-undo]:not([data-cinder-leaving="true"])',
    );
    expect(toast?.textContent ?? '').toContain('Forgot');
    return toast as HTMLElement;
  });
}

/** Closes the forget's toast as the shell does when it is dismissed, which sends the forget. */
async function closeForgetToast(view: Pick<ReturnType<typeof open>, 'container'>): Promise<void> {
  const toast = await forgetToastOf(view);
  const id = toast.getAttribute('data-cinder-toast-id');
  if (id === null) throw new Error('The toast has no id.');
  dismissToast(id);
}

/** The value of a fact in the details, found by its term. */
const factOf = (detail: HTMLElement, term: string): HTMLElement | null =>
  (within(detail).queryByText(term, { selector: 'dt' })?.nextElementSibling as
    HTMLElement | undefined) ?? null;

describe('the list', () => {
  test('beside the list opens the first memory, and opens none over the page the person leaves for', async () => {
    const restoreMeasure = stubPrototypeMethod(
      HTMLElement.prototype,
      'getBoundingClientRect',
      () =>
        ({
          width: 1200,
          height: 800,
          x: 0,
          y: 0,
          top: 0,
          left: 0,
          right: 1200,
          bottom: 800,
        }) as DOMRect,
    );
    try {
      bureau();
      open();
      await waitFor(() => expect(router.search.get('selected')).toBe(AISLE.id));

      // The outlet unmounts the tab a tick after the address leaves it: no memory opens in that tick.
      router.navigate('/agents');
      flushSync();
      await tick();
      expect(router.pathname).toBe('/agents');
      expect(router.search.get('selected')).toBeNull();
    } finally {
      restoreMeasure();
    }
  });

  test('lists what the agent remembers, newest first, in two lines: the text, then its kind, writer and time', async () => {
    const served = bureau();
    const view = open();

    await view.findByText(AISLE.content);
    await view.findByText(WINDOW.content);
    expect(served.callsTo('bureau.memory.list')[0]?.params).toEqual({
      agentId: 'assistant',
      limit: 20,
      offset: 0,
    });
    const rows = view.container.querySelectorAll('[data-memory]');
    expect([...rows].map((row) => row.getAttribute('data-memory'))).toEqual([
      'memory-aisle',
      'memory-window',
    ]);
    // Line two says what it is, who wrote it when that is not this agent, and when, each its own part.
    const line = (row: Element | undefined) => textOf(row?.querySelector('[data-memory-line]'));
    expect(line(rows[0])).toMatch(new RegExp(`^${MEMORY_COPY.kind.fact} (?!From)`));
    expect(line(rows[1])).toMatch(new RegExp(`^${MEMORY_COPY.kind.fact} From you `));
    expect(line(rows[0])).not.toContain(String.fromCodePoint(0xb7));
    // The engine's own terms are nowhere in the list.
    for (const engine of ['Semantic', 'Episodic', 'Procedural', 'Operator']) {
      expect(rows[0]?.textContent).not.toContain(engine);
    }
    expect(rows[0]?.querySelector('[data-cinder-status], .cinder-badge')).toBeNull();
  });

  test('puts the named Memory explanation and actions above ListDetail filters', async () => {
    bureau();
    const view = open();
    await view.findByText(AISLE.content);

    const list = view.getByRole('region', { name: MEMORY_COPY.listLabel });
    const heading = view.getByRole('heading', {
      level: 2,
      name: MEMORY_COPY.heading.title(AGENT_NAME),
    });
    expect(heading.nextElementSibling?.textContent).toContain(MEMORY_COPY.heading.description);
    const actions = heading
      .closest('.cinder-section-heading')
      ?.querySelector<HTMLElement>('.cinder-section-heading__actions');
    if (actions === undefined || actions === null)
      throw new Error('Memory heading actions are missing.');
    expect(within(actions).getByRole('button', { name: MEMORY_COPY.add.action })).not.toBeNull();
    expect(
      within(actions).getByRole('button', { name: MEMORY_COPY.govern.export.action }),
    ).not.toBeNull();
    expect(within(list).getByRole('searchbox', { name: MEMORY_COPY.searchLabel })).not.toBeNull();
    expect(within(list).getByLabelText(MEMORY_COPY.filter.kindLabel)).not.toBeNull();
    expect(within(list).getByLabelText(MEMORY_COPY.filter.writerLabel)).not.toBeNull();
    expect(actions.compareDocumentPosition(list) & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(0);
    // Nothing is open, and a row has no actions of its own.
    expect(view.getByText(MEMORY_COPY.nothingOpen.title)).not.toBeNull();
    expect(within(rowOf(view, AISLE.id).closest('li')!).queryAllByRole('button')).toHaveLength(1);
    expect(view.queryByRole('button', { name: /^Back to/ })).toBeNull();
  });

  test('uses a supplied display name for a read-only memory route', async () => {
    bureau();
    const view = open('/agents/assistant/memory', {
      agentName: 'Release helper',
      readOnly: true,
    });

    expect(
      await view.findByRole('heading', {
        level: 2,
        name: MEMORY_COPY.heading.title('Release helper'),
      }),
    ).not.toBeNull();
  });

  test('shows the two filters as selects that read Kind: All and Written by: Anyone', async () => {
    bureau();
    const view = open();
    await view.findByText(AISLE.content);

    const kind = within(view.container).getByLabelText<HTMLSelectElement>(
      MEMORY_COPY.filter.kindLabel,
    );
    const writer = within(view.container).getByLabelText<HTMLSelectElement>(
      MEMORY_COPY.filter.writerLabel,
    );

    // Each starts on its first choice, which reads "Kind: All" and "Written by: Anyone".
    expect(kind.value).toBe('all');
    expect(writer.value).toBe('all');
    expect(kind.querySelector('option')?.textContent).toBe(MEMORY_COPY.filter.kind.all);
    expect([...writer.querySelectorAll('option')].map((option) => option.textContent)).toEqual([
      MEMORY_COPY.filter.writer.all,
      MEMORY_COPY.filter.writer.you,
      MEMORY_COPY.filter.writer.agent(AGENT_NAME),
    ]);
  });

  test('keeps one row of controls on a phone: the search, and a button that opens the filters and says how many are on', async () => {
    const original = window.matchMedia;
    window.matchMedia = ((query: string) => ({
      matches: query.includes('max-width'),
      media: query,
      onchange: null,
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    })) as unknown as typeof window.matchMedia;
    try {
      bureau();
      const view = open();
      await view.findByText(AISLE.content);
      expect(view.queryByLabelText(MEMORY_COPY.filter.kindLabel)).toBeNull();
      expect(view.queryByLabelText(MEMORY_COPY.filter.writerLabel)).toBeNull();
      // Export and Add are icons with their names, so neither takes a row of its own.
      for (const name of [MEMORY_COPY.govern.export.action, MEMORY_COPY.add.action]) {
        expect(textOf(view.getByRole('button', { name }))).toBe('');
      }

      await fireEvent.click(view.getByRole('button', { name: MEMORY_COPY.filter.open(0) }));
      const writer = await view.findByLabelText(MEMORY_COPY.filter.writerLabel);
      await fireEvent.change(writer, { target: { value: 'you' } });
      await waitFor(() => expect(view.container.querySelectorAll('[data-memory]')).toHaveLength(1));
      expect(
        view.getByRole('button', { name: MEMORY_COPY.filter.open(1), hidden: true }),
      ).not.toBeNull();
    } finally {
      window.matchMedia = original;
    }
  });

  test('hides Export and the header’s plus for an agent with no memory, whose empty state holds the one Add a memory', async () => {
    bureau({ 'bureau.memory.list': () => ({ memories: [], nextOffset: null }) });
    const view = open();

    const heading = await view.findByText(MEMORY_COPY.nothing.title, { selector: 'h2' });

    expect(view.queryByRole('button', { name: MEMORY_COPY.govern.export.action })).toBeNull();
    const adds = view.getAllByRole('button', { name: MEMORY_COPY.add.action });
    expect(adds).toHaveLength(1);
    expect(heading.closest('[data-cinder-kind]')?.contains(adds[0] ?? null)).toBe(true);
  });

  test('keeps a disabled plugin’s memories readable while holding add, correction and forget', async () => {
    bureau();
    const view = open('/agents/assistant/memory', { readOnly: true });

    await view.findByText(AISLE.content);
    const add = view.getByRole('button', { name: MEMORY_COPY.add.action });
    expect(add.getAttribute('aria-disabled')).toBe('true');
    await fireEvent.click(add);
    expect(view.queryByRole('dialog', { name: ADD_LABEL })).toBeNull();

    const details = await openDetails(view, AISLE.content);
    for (const label of [MEMORY_COPY.correct.iconLabel, MEMORY_COPY.forget.iconLabel]) {
      expect(
        within(details).getByRole('button', { name: label }).getAttribute('aria-disabled'),
      ).toBe('true');
    }
  });

  test('cancels a pending Forget when its plugin becomes unavailable', async () => {
    const served = bureau();
    const view = open();
    const detail = await openDetails(view, AISLE.content);
    await fireEvent.click(
      within(detail).getByRole('button', { name: MEMORY_COPY.forget.iconLabel }),
    );
    await forgetToastOf(view);

    await view.rerender({ page: AgentMemory, pageProps: { readOnly: true } } as never);

    await waitFor(() => expect(rowOf(view, AISLE.id)).not.toBeNull());
    expect(served.callsTo('bureau.memory.forget')).toEqual([]);
  });

  test('loads the next page of a long list from its last row', async () => {
    const served = bureau({
      'bureau.memory.list': (params) =>
        params['offset'] === 0
          ? { memories: [AISLE], nextOffset: 1 }
          : { memories: [WINDOW], nextOffset: null },
    });
    const { findByText, getByRole, queryByRole } = open();
    await findByText(AISLE.content);

    await fireEvent.click(getByRole('button', { name: MEMORY_COPY.loadMore }));

    await findByText(WINDOW.content);
    // The quarantined probe asks for one memory of its own, and is not a page of this list.
    expect(
      served
        .callsTo('bureau.memory.list')
        .filter((call) => call.params['state'] === undefined)
        .map((call) => call.params['offset']),
    ).toEqual([0, 1]);
    expect(queryByRole('button', { name: MEMORY_COPY.loadMore })).toBeNull();
  });

  test('does not repeat a memory the next page gives again, and stays', async () => {
    // A memory was recorded after the first page was read, so offset 1 starts with its last row.
    bureau({
      'bureau.memory.list': (params) =>
        params['offset'] === 0
          ? { memories: [AISLE], nextOffset: 1 }
          : { memories: [AISLE, WINDOW], nextOffset: null },
    });
    const { container, findByText, getByRole } = open();
    await findByText(AISLE.content);

    await fireEvent.click(getByRole('button', { name: MEMORY_COPY.loadMore }));

    await findByText(WINDOW.content);
    expect(container.textContent).not.toContain('Something went wrong');
    expect(
      [...container.querySelectorAll('[data-memory]')].map((row) =>
        row.getAttribute('data-memory'),
      ),
    ).toEqual(['memory-aisle', 'memory-window']);
  });

  test('says the list could not be loaded, and tries again on request', async () => {
    let failing = true;
    bureau({
      'bureau.memory.list': () => {
        if (failing) throw new StubFault('EngineFailure', 500, 'The server broke.');
        return { memories: [AISLE], nextOffset: null };
      },
    });
    const { findByText, getByRole, queryByText } = open();

    // Nothing was read, so the tab's body says it could not load, under the header and the tabs.
    // The title names what failed: memories, not "this tab" (row 45z).
    await findByText(MEMORY_COPY.listFailedTitle);
    expect(queryByText(AGENT_PAGE_COPY.tabState.failedTitle)).toBeNull();
    await findByText(AGENT_PAGE_COPY.tabState.failedDescription(500));
    expect(queryByText(/Retrying in \d+ s\./)).toBeNull();
    expect(
      document.querySelector('[data-testid="agent-tab-failed"] .cinder-error-state'),
    ).toHaveAttribute('data-cinder-measure', '');
    failing = false;
    await fireEvent.click(getByRole('button', { name: RETRY_LABEL }));

    expect(await findByText(AISLE.content)).not.toBeNull();
  });
});

describe('the search', () => {
  test('searches as you type, ranks every hit with its relevance, and lists again when cleared', async () => {
    const served = bureau({
      'bureau.memory.search': () => ({ hits: [{ memory: WINDOW, score: 0.8 }] }),
    });
    const { container, findByText, getByLabelText, getByTestId, queryByText, getByRole } = open();
    await findByText(AISLE.content);

    // No Search button: typing is the search, and spaces around the words are not part of it.
    await fireEvent.input(getByLabelText(MEMORY_COPY.searchLabel), {
      target: { value: ' window ' },
    });

    await findByText(`${MEMORY_COPY.relevance}: 0.80`);
    expect(queryByText(AISLE.content)).toBeNull();
    expect(textOf(getByTestId('memory-match-count'))).toBe(MEMORY_COPY.matchCount(1, 2, false));
    expect(container.querySelector('mark')?.textContent).toBe('window');
    expect(served.callsTo('bureau.memory.search')[0]?.params).toEqual({
      agentId: 'assistant',
      query: 'window',
      limit: 100,
    });

    await fireEvent.click(getByRole('button', { name: /clear/i }));
    await findByText(AISLE.content);
    expect(queryByText(new RegExp(MEMORY_COPY.relevance))).toBeNull();
  });

  test('counts the memories that hold a word of the query, whatever the server scored them', async () => {
    // The server ranks every memory and has no floor. Here the memory that holds "window" is
    // scored below zero, and one that holds nothing of the query is scored above it.
    bureau({
      'bureau.memory.search': () => ({
        hits: [
          { memory: AISLE, score: 0.4 },
          { memory: WINDOW, score: -0.3 },
        ],
      }),
    });
    const { container, findByTestId, findByText, getByLabelText } = open();
    await findByText(AISLE.content);

    await fireEvent.input(getByLabelText(MEMORY_COPY.searchLabel), { target: { value: 'window' } });

    expect(textOf(await findByTestId('memory-match-count'))).toBe(
      MEMORY_COPY.matchCount(1, 2, false),
    );
    expect(
      [...container.querySelectorAll('[data-memory]')].map((row) =>
        row.getAttribute('data-memory'),
      ),
    ).toEqual(['memory-window']);
  });

  test('says no memory matches as an empty state with a way back, and lists everything from it', async () => {
    bureau({ 'bureau.memory.search': () => ({ hits: [{ memory: AISLE, score: 0.2 }] }) });
    const { findByText, findByRole, getByLabelText, container } = open();
    await findByText(AISLE.content);

    await fireEvent.input(getByLabelText(MEMORY_COPY.searchLabel), { target: { value: 'zebra' } });

    expect(await findByText(MEMORY_COPY.noMatch.title('zebra'), { selector: 'h2' })).not.toBeNull();
    // The empty state says it once: no status line repeats it.
    expect(container.textContent?.split(MEMORY_COPY.noMatch.title('zebra'))).toHaveLength(2);
    expect(container.querySelector('[data-memory]')).toBeNull();
    await fireEvent.click(await findByRole('button', { name: MEMORY_COPY.clearMatch }));
    await findByText(AISLE.content);
    expect((getByLabelText(MEMORY_COPY.searchLabel) as HTMLInputElement).value).toBe('');
  });

  test('says how many match without a total while the list has pages left, and that more may', async () => {
    bureau({
      'bureau.memory.list': () => ({ memories: [AISLE, WINDOW], nextOffset: 2 }),
      'bureau.memory.search': () => ({ hits: [{ memory: WINDOW, score: 0.8 }] }),
    });
    const { findByTestId, findByText, getByLabelText } = open();
    await findByText(AISLE.content);

    await fireEvent.input(getByLabelText(MEMORY_COPY.searchLabel), { target: { value: 'window' } });

    expect(textOf(await findByTestId('memory-match-count'))).toBe(
      MEMORY_COPY.matchCount(1, undefined, false),
    );
  });

  test('lists on a blank search rather than asking the server to search for nothing', async () => {
    const served = bureau();
    const { findByText, getByLabelText } = open();
    await findByText(AISLE.content);

    await fireEvent.input(getByLabelText(MEMORY_COPY.searchLabel), { target: { value: '   ' } });

    await findByText(WINDOW.content);
    expect(served.callsTo('bureau.memory.search')).toEqual([]);
  });

  test('says a match total that is capped as at least, even when the agent’s total is known', () => {
    expect(MEMORY_COPY.matchCount(100, 150, true)).toBe('100+ of 150 memories match');
    expect(MEMORY_COPY.matchCount(2, 2, true)).toBe('2 of 2 memories match');
  });
});

describe('the kind and writer filters', () => {
  const MIXED = [AISLE, WINDOW, RECIPE, FACT];

  async function mixed() {
    const served = bureau({ 'bureau.memory.list': () => ({ memories: MIXED, nextOffset: null }) });
    const view = open();
    await view.findByText(FACT.content);
    return { served, view };
  }

  const chooseKind = (view: ReturnType<typeof open>, value: string) =>
    fireEvent.change(view.getByLabelText(MEMORY_COPY.filter.kindLabel), { target: { value } });

  const chooseWriter = (view: ReturnType<typeof open>, value: string) =>
    fireEvent.change(view.getByLabelText(MEMORY_COPY.filter.writerLabel), { target: { value } });

  const shownIds = (view: ReturnType<typeof open>) =>
    [...view.container.querySelectorAll('[data-memory]')].map((row) =>
      row.getAttribute('data-memory'),
    );

  test('names the kinds Fact and How-to, and keeps the engine’s terms out of the list', async () => {
    const { view } = await mixed();
    const select = view.getByLabelText(MEMORY_COPY.filter.kindLabel);

    expect([...select.querySelectorAll('option')].map((option) => option.textContent)).toEqual([
      MEMORY_COPY.filter.kind.all,
      MEMORY_COPY.filter.kind.fact,
      MEMORY_COPY.filter.kind.howTo,
    ]);
    const list = view.getByRole('region', { name: MEMORY_COPY.listLabel });
    for (const engine of ['Semantic', 'Episodic', 'Procedural', 'Operator']) {
      expect(list.textContent).not.toContain(engine);
    }
  });

  for (const [value, expected] of [
    ['fact', ['memory-aisle', 'memory-window', 'memory-fact']],
    ['how-to', ['memory-recipe']],
    ['all', ['memory-aisle', 'memory-window', 'memory-recipe', 'memory-fact']],
  ] as const) {
    test(`narrows the list to the kind ${value}`, async () => {
      const { view } = await mixed();

      await chooseKind(view, value);

      await waitFor(() => expect(shownIds(view)).toEqual([...expected]));
    });
  }

  for (const [value, expected] of [
    ['you', ['memory-window']],
    ['agent', ['memory-aisle', 'memory-recipe', 'memory-fact']],
    ['all', ['memory-aisle', 'memory-window', 'memory-recipe', 'memory-fact']],
  ] as const) {
    test(`narrows the list to what ${value} wrote`, async () => {
      const { view } = await mixed();

      await chooseWriter(view, value);

      await waitFor(() => expect(shownIds(view)).toEqual([...expected]));
    });
  }

  test('works together: a kind and a writer both narrow the list', async () => {
    const { view } = await mixed();

    await chooseKind(view, 'fact');
    await chooseWriter(view, 'agent');

    await waitFor(() => expect(shownIds(view)).toEqual(['memory-aisle', 'memory-fact']));
  });

  test('says it works over the memories loaded so far while pages are left', async () => {
    bureau({ 'bureau.memory.list': () => ({ memories: MIXED, nextOffset: 4 }) });
    const view = open();
    await view.findByText(FACT.content);

    await chooseKind(view, 'how-to');

    expect(textOf(await view.findByTestId('memory-kind-note'))).toBe(
      MEMORY_COPY.filter.note(1, 4, true),
    );
    expect(MEMORY_COPY.filter.note(1, 4, true)).toContain('loaded so far');
  });

  test('says no loaded memory matches the filters, with a way back to every memory', async () => {
    bureau({ 'bureau.memory.list': () => ({ memories: [AISLE], nextOffset: null }) });
    const view = open();
    await view.findByText(AISLE.content);

    await chooseKind(view, 'how-to');

    await view.findByText(MEMORY_COPY.noFiltered.title, { selector: 'h2' });
    await fireEvent.click(view.getByRole('button', { name: MEMORY_COPY.clearMatch }));
    await view.findByText(AISLE.content);
    expect((view.getByLabelText(MEMORY_COPY.filter.kindLabel) as HTMLSelectElement).value).toBe(
      'all',
    );
    expect((view.getByLabelText(MEMORY_COPY.filter.writerLabel) as HTMLSelectElement).value).toBe(
      'all',
    );
  });

  test('works together with a search', async () => {
    bureau({
      'bureau.memory.list': () => ({ memories: MIXED, nextOffset: null }),
      'bureau.memory.search': () => ({
        hits: [
          { memory: AISLE, score: 0.5 },
          { memory: WINDOW, score: 0.4 },
        ],
      }),
    });
    const view = open();
    await view.findByText(FACT.content);

    await fireEvent.input(view.getByLabelText(MEMORY_COPY.searchLabel), {
      target: { value: 'seats' },
    });
    await chooseWriter(view, 'you');

    await waitFor(() => expect(shownIds(view)).toEqual(['memory-window']));
  });
});

describe('one memory', () => {
  test('leads with its kind and when and the two icon buttons, then its text as a heading, then Came from, Written by and History', async () => {
    bureau();
    const view = open();
    const detail = await openDetails(view, AISLE.content);

    expect(textOf(detail.querySelector('h2'))).toBe(AISLE.content);
    // "Fact, remembered <when>", muted, with the commas the page uses in place of a middle dot.
    const context = textOf(detail.querySelector('[data-memory-context]'));
    expect(context).toMatch(new RegExp(`^${MEMORY_COPY.kind.fact}, remembered `));
    expect(detail.textContent).not.toContain(String.fromCodePoint(0xb7));
    expect(
      within(detail).getByRole('button', { name: MEMORY_COPY.correct.iconLabel }),
    ).not.toBeNull();
    expect(
      within(detail).getByRole('button', { name: MEMORY_COPY.forget.iconLabel }),
    ).not.toBeNull();
    // The agent wrote it from a chat, so the rows say which chat, who wrote it, and its history.
    expect([...detail.querySelectorAll('dt')].map((term) => textOf(term))).toEqual([
      MEMORY_COPY.detail.fields.cameFrom,
      MEMORY_COPY.detail.fields.writtenBy,
      MEMORY_COPY.detail.fields.history,
    ]);
    expect(textOf(factOf(detail, MEMORY_COPY.detail.fields.writtenBy))).toBe(AGENT_NAME);
    expect(textOf(factOf(detail, MEMORY_COPY.detail.fields.history))).toBe(
      MEMORY_COPY.detail.history.none,
    );
    // The chat is a link inside the app, named by the chat's title.
    const chat = await waitFor(() =>
      within(factOf(detail, MEMORY_COPY.detail.fields.cameFrom)!).getByRole('link'),
    );
    expect(chat.getAttribute('href')).toBe('/chats/session-1');
    expect(textOf(chat)).toBe(CHAT_LINK);
    // Trust follows from the writer, and the engine's terms, the run and the time are not rows.
    for (const term of ['Trust', 'Source', 'Kind', 'Run', 'Created']) {
      expect(factOf(detail, term)).toBeNull();
    }
    expect(detail.textContent).not.toContain('Untrusted');
    expect(detail.textContent).not.toContain('Episodic');
  });

  test('shows a memory you wrote as Written by You, with no Came from row and no legal hold yet', async () => {
    bureau();
    const view = open();
    const detail = await openDetails(view, WINDOW.content);

    expect(factOf(detail, MEMORY_COPY.detail.fields.cameFrom)).toBeNull();
    expect(textOf(factOf(detail, MEMORY_COPY.detail.fields.writtenBy))).toBe(
      MEMORY_COPY.writer.person.detail,
    );
    expect(textOf(factOf(detail, MEMORY_COPY.detail.fields.history))).toBe(
      MEMORY_COPY.detail.history.none,
    );
    // Nothing has said whether it is held, so the page does not guess.
    expect(factOf(detail, MEMORY_COPY.detail.fields.legalHold)).toBeNull();
  });

  test('says no chat is on record for a memory an agent wrote with none, in muted text', async () => {
    const orphan = { ...AISLE, sessionId: null };
    bureau({
      'bureau.memory.list': () => ({ memories: [orphan], nextOffset: null }),
      'bureau.memory.get': () => detailOf_(orphan),
    });
    const view = open();
    const detail = await openDetails(view, orphan.content);

    const value = factOf(detail, MEMORY_COPY.detail.fields.cameFrom);
    expect(textOf(value)).toBe(MEMORY_COPY.detail.cameFrom.notRecorded);
    expect(value?.querySelector('a')).toBeNull();
  });

  test('says the chat a memory came from was deleted, as muted text rather than a link, and keeps the memory listed', async () => {
    const served = bureau({
      'bureau.contexts.get': () => {
        throw new StubFault('NotFound', 404, 'No chat.', { resource: 'session' });
      },
    });
    const view = open();
    const detail = await openDetails(view, AISLE.content);

    const value = factOf(detail, MEMORY_COPY.detail.fields.cameFrom);
    await within(detail).findByText(MEMORY_COPY.detail.cameFrom.deleted);
    expect(textOf(value)).toBe(MEMORY_COPY.detail.cameFrom.deleted);
    expect(value?.querySelector('a')).toBeNull();
    expect(value?.querySelector('[data-came-from="deleted"]')).not.toBeNull();
    // The same pencil and trash as every other memory, and the memory is still in the list.
    expect(
      within(detail).getByRole('button', { name: MEMORY_COPY.correct.iconLabel }),
    ).not.toBeNull();
    expect(
      within(detail).getByRole('button', { name: MEMORY_COPY.forget.iconLabel }),
    ).not.toBeNull();
    expect(rowOf(view, AISLE.id)).not.toBeNull();
    expect(served.callsTo('bureau.contexts.get')[0]?.params).toEqual({ contextId: 'session-1' });
  });

  test('keeps the chat link, named plainly, when the chat could not be read for another reason', async () => {
    bureau({
      'bureau.contexts.get': () => {
        throw new StubFault('EngineFailure', 500, 'The server broke.');
      },
    });
    const view = open();
    const detail = await openDetails(view, AISLE.content);

    const link = await waitFor(() =>
      within(factOf(detail, MEMORY_COPY.detail.fields.cameFrom)!).getByRole('link'),
    );
    expect(textOf(link)).toBe(MEMORY_COPY.detail.cameFrom.openChat);
  });

  test('wraps a long memory in the detail and clamps its row to two lines', async () => {
    const long = {
      ...WINDOW,
      id: 'memory-long',
      content:
        'Customers in the EU must be told the refund can take up to 14 days to reach their account, even when the order was paid for by card.',
      kind: 'how-to',
      memoryClass: 'procedural',
    };
    bureau({
      'bureau.memory.list': () => ({ memories: [long], nextOffset: null }),
      'bureau.memory.get': () => detailOf_(long),
    });
    const view = open();
    const detail = await openDetails(view, long.content);

    // The detail shows the whole text; the row's own text carries the two-line clamp.
    expect(textOf(detail.querySelector('h2'))).toBe(long.content);
    expect(rowOf(view, long.id).querySelector('.ib-memory__content')).not.toBeNull();
    const line = textOf(rowOf(view, long.id).querySelector('[data-memory-line]'));
    expect(line).toMatch(new RegExp(`^${MEMORY_COPY.kind['how-to']} From you `));
  });

  test('marks the open memory’s row with the tint alone, as the current one (row 45f)', async () => {
    bureau();
    const view = open();
    await openDetails(view, AISLE.content);

    const row = rowOf(view, AISLE.id).closest('.cinder-selectable-row') ?? rowOf(view, AISLE.id);
    expect(row.getAttribute('data-cinder-selected-indicator')).toBe('tint');
    expect(row.querySelector('[aria-current="true"]')).not.toBeNull();
  });

  test('keeps the open memory in the address, and opens the one the address names', async () => {
    bureau();
    const view = open('/agents/assistant/memory?selected=memory-window');

    const detail = await view.findByRole('region', { name: MEMORY_COPY.detail.heading });
    await waitFor(() =>
      expect(detail.querySelector('[data-memory-text]')?.textContent).toContain(WINDOW.content),
    );
    await fireEvent.click(rowOf(view, AISLE.id));
    await waitFor(() => expect(router.search.get('selected')).toBe(AISLE.id));
    // The tab stays the Memory tab: only the query names the memory.
    expect(router.pathname).toBe('/agents/assistant/memory');
    expect(router.current.route?.pattern).toBe('/agents/:agent/memory');
  });

  test('writes an identifier that is not a plain word into the address whole, and reads it back', async () => {
    const odd = { ...AISLE, id: 'memory/with space?and#more', content: 'An odd identifier.' };
    bureau({ 'bureau.memory.list': () => ({ memories: [odd], nextOffset: null }) });
    const view = open();

    await fireEvent.click(await waitFor(() => rowOf(view, odd.id)));
    await waitFor(() => expect(router.search.get('selected')).toBe(odd.id));
    expect(router.pathname).toBe('/agents/assistant/memory');
    expect(router.search.toString()).toBe(new URLSearchParams({ selected: odd.id }).toString());
  });

  test('stays on the memory page, with the same typed search, when a memory is chosen', async () => {
    const served = bureau({
      'bureau.memory.search': () => ({ hits: [{ memory: AISLE, score: 0.9 }] }),
    });
    const view = open();
    await view.findByText(AISLE.content);
    const search = view.getByRole('searchbox', { name: MEMORY_COPY.searchLabel });
    await fireEvent.input(search, { target: { value: 'aisle' } });
    await waitFor(() =>
      expect(served.calls.some((call) => call.method === 'bureau.memory.search')).toBe(true),
    );

    await fireEvent.click(rowOf(view, AISLE.id));
    await waitFor(() => expect(router.search.get('selected')).toBe(AISLE.id));

    // Choosing a memory is not a new page: what was typed is still in the box.
    expect((search as HTMLInputElement).value).toBe('aisle');
  });

  test('shows the list alone when the address stops naming a memory, as Back does', async () => {
    bureau();
    const view = open(`/agents/assistant/memory?selected=${AISLE.id}`);
    await view.findByRole('region', { name: MEMORY_COPY.detail.heading });

    router.navigate('/agents/assistant/memory');

    await view.findByText(MEMORY_COPY.nothingOpen.title);
    expect(view.container.querySelector('[data-memory-detail]')).toBeNull();
  });

  test('opens the memory a correction replaced from its History row, though no list holds it', async () => {
    const ORIGINAL = {
      ...AISLE,
      id: 'memory-original',
      content: 'The user prefers the middle seat.',
    };
    const served = bureau({
      'bureau.memory.list': () => ({ memories: [WINDOW], nextOffset: null }),
      'bureau.memory.get': (params) =>
        params['id'] === ORIGINAL.id
          ? detailOf_(ORIGINAL, { runId: null, corrects: null, correctedBy: WINDOW.id })
          : detailOf_(WINDOW, { runId: null, corrects: ORIGINAL.id, correctedBy: null }, [
              {
                id: ORIGINAL.id,
                content: ORIGINAL.content,
                kind: 'fact',
                writer: 'agent',
                trust: 'untrusted',
                writtenAt: ORIGINAL.createdAt,
                correctedAt: WINDOW.createdAt,
              },
            ]),
    });
    const view = open();
    const detail = await openDetails(view, WINDOW.content);

    // The row says what was corrected, in the original's own words, and leads to it.
    const history = factOf(detail, MEMORY_COPY.detail.fields.history)!;
    expect(textOf(history)).toContain(MEMORY_COPY.detail.history.corrects(ORIGINAL.content));
    const original = within(history).getByRole('link', {
      name: MEMORY_COPY.detail.history.original,
    });
    expect(new URL((original as HTMLAnchorElement).href).searchParams.get('selected')).toBe(
      ORIGINAL.id,
    );
    // A modified click is the browser's, so a new tab can hold the original beside this one.
    original.dispatchEvent(
      new MouseEvent('click', { bubbles: true, cancelable: true, metaKey: true }),
    );
    expect(router.search.get('selected')).toBe(WINDOW.id);
    await fireEvent.click(original);

    await waitFor(() =>
      expect(detail.querySelector('[data-memory-text]')?.textContent).toContain(ORIGINAL.content),
    );
    expect(served.callsTo('bureau.memory.get').map((call) => call.params['id'])).toContain(
      ORIGINAL.id,
    );
    // It leads the list while it is open, and the link back reaches the correction.
    expect(rowOf(view, ORIGINAL.id).textContent).toContain(ORIGINAL.content);
    await fireEvent.click(
      within(factOf(detail, MEMORY_COPY.detail.fields.history)!).getByRole('link', {
        name: MEMORY_COPY.detail.history.correction,
      }),
    );
    await waitFor(() =>
      expect(detail.querySelector('[data-memory-text]')?.textContent).toContain(WINDOW.content),
    );
  });

  test('follows the chat link inside the app, and leaves a modified click to the browser', async () => {
    bureau();
    const view = open();
    const detail = await openDetails(view, AISLE.content);
    const link = await within(detail).findByRole('link', { name: CHAT_LINK });

    link.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, metaKey: true }));
    expect(router.pathname).toBe('/agents/assistant/memory');
    expect(router.search.get('selected')).toBe(AISLE.id);
    link.click();

    expect(router.pathname).toBe('/chats/session-1');
  });

  test('keeps a row for a memory the list does not hold while it is read, and says when it cannot be', async () => {
    bureau({ 'bureau.memory.get': () => new Promise(() => {}) });
    const view = open('/agents/assistant/memory?selected=memory-elsewhere');

    // While it is read the row is a placeholder, not a blank.
    await waitFor(() =>
      expect(rowOf(view, 'memory-elsewhere').querySelector('.cinder-skeleton')).not.toBeNull(),
    );
    cleanup();
    stub?.restore();

    bureau({
      'bureau.memory.get': () => {
        throw new StubFault('EngineFailure', 500, 'The server broke.');
      },
    });
    const failed = open('/agents/assistant/memory?selected=memory-elsewhere');
    await waitFor(() =>
      expect(textOf(rowOf(failed, 'memory-elsewhere'))).toContain(MEMORY_COPY.detail.failed),
    );
  });

  test('shows a loading state while a memory is read', async () => {
    bureau({ 'bureau.memory.get': () => new Promise(() => {}) });
    const view = open();
    const text = await view.findByText(AISLE.content);

    await fireEvent.click(text.closest('button')!);

    expect(await view.findByRole('status', { name: MEMORY_COPY.detail.loading })).not.toBeNull();
  });

  test('says a memory was not found when it is gone, and tries one that could not be loaded again on request', async () => {
    let failing: 'missing' | 'broken' | undefined = 'broken';
    const served = bureau({
      'bureau.memory.get': () => {
        if (failing === 'missing')
          throw new StubFault('NotFound', 404, 'No memory.', { resource: 'memory' });
        if (failing === 'broken') throw new StubFault('EngineFailure', 500, 'The server broke.');
        return detailOf_(AISLE);
      },
    });
    const view = open();
    const text = await view.findByText(AISLE.content);
    await fireEvent.click(text.closest('button')!);

    await view.findByText(MEMORY_COPY.detail.failed);
    failing = undefined;
    await fireEvent.click(view.getByRole('button', { name: RETRY_LABEL }));
    await waitFor(() => expect(view.container.querySelector('[data-memory-text]')).not.toBeNull());
    expect(served.callsTo('bureau.memory.get').length).toBeGreaterThan(1);

    failing = 'missing';
    await fireEvent.click(rowOf(view, WINDOW.id));
    expect(await view.findByText(MEMORY_COPY.detail.notFound.title)).not.toBeNull();
  });
});

describe('forgetting a memory', () => {
  async function forgetWith(deletion: string, extra: Answers = {}) {
    // As the server does: a memory that was forgotten is not found when it is read again.
    let gone = false;
    const served = bureau({
      'bureau.memory.get': (params) => {
        if (params['id'] === WINDOW.id) return detailOf_(WINDOW);
        if (gone) throw new StubFault('NotFound', 404, 'No memory.', { resource: 'memory' });
        return detailOf_(AISLE);
      },
      'bureau.memory.forget': () => {
        gone = deletion === 'completed';
        return {
          id: AISLE.id,
          deletion,
          receipt: {
            ...RECEIPT,
            awaitingHoldRelease: deletion === 'exempt',
            targets: [{ target: 'source-evidence', lane: 'synchronous', status: deletion }],
          },
        };
      },
      ...extra,
    });
    const view = open();
    const detail = await openDetails(view, AISLE.content);
    await fireEvent.click(
      within(detail).getByRole('button', { name: MEMORY_COPY.forget.iconLabel }),
    );
    // No question: the toast shows, and closing it sends the forget.
    await closeForgetToast(view);
    return { served, view, detail };
  }

  test('forgets at once with no question, and says so in a toast with Undo (row 45r)', async () => {
    const served = bureau();
    const view = open();
    const detail = await openDetails(view, AISLE.content);

    await fireEvent.click(
      within(detail).getByRole('button', { name: MEMORY_COPY.forget.iconLabel }),
    );

    expect(view.queryByRole('dialog')).toBeNull();
    const toast = await forgetToastOf(view);
    expect(toast.textContent).toContain('Forgot “The user prefers aisle seats.”.');
    expect(within(toast).getByRole('button', { name: 'Undo' })).not.toBeNull();
    // It leaves the list at once, and the next memory opens in its place.
    await waitFor(() =>
      expect(
        view.container.querySelector(`[data-memory="${AISLE.id}"]`)?.outerHTML ?? null,
      ).toBeNull(),
    );
    await waitFor(() => expect(router.search.get('selected')).toBe(WINDOW.id));
    // Nothing is sent while the toast shows.
    expect(served.callsTo('bureau.memory.forget')).toEqual([]);
  });

  test('sends the forget when the toast closes, and not before', async () => {
    const served = bureau();
    const view = open();
    const detail = await openDetails(view, AISLE.content);
    await fireEvent.click(
      within(detail).getByRole('button', { name: MEMORY_COPY.forget.iconLabel }),
    );
    await forgetToastOf(view);
    expect(served.callsTo('bureau.memory.forget')).toEqual([]);

    await closeForgetToast(view);

    await waitFor(() =>
      expect(served.callsTo('bureau.memory.forget').map((call) => call.params)).toEqual([
        { agentId: 'assistant', id: AISLE.id },
      ]),
    );
  });

  test('sends a forget for the agent it was made on, even once the page shows another agent (COR-2429)', async () => {
    const served = bureau({
      'bureau.agents.list': () => ({
        agents: [AGENT, { ...AGENT, name: 'other', displayName: 'Other' }],
      }),
    });
    const view = open();
    const detail = await openDetails(view, AISLE.content);
    await fireEvent.click(
      within(detail).getByRole('button', { name: MEMORY_COPY.forget.iconLabel }),
    );
    await forgetToastOf(view);

    // The person moves to another agent's memory while the toast still offers Undo.
    router.navigate('/agents/other/memory');
    await closeForgetToast(view);

    await waitFor(() =>
      expect(served.callsTo('bureau.memory.forget').map((call) => call.params)).toEqual([
        { agentId: 'assistant', id: AISLE.id },
      ]),
    );
  });

  test('sends the forget when the page is left while the toast shows', async () => {
    const served = bureau();
    const view = open();
    const detail = await openDetails(view, AISLE.content);
    await fireEvent.click(
      within(detail).getByRole('button', { name: MEMORY_COPY.forget.iconLabel }),
    );
    await forgetToastOf(view);
    expect(served.callsTo('bureau.memory.forget')).toEqual([]);

    view.unmount();

    await waitFor(() =>
      expect(served.callsTo('bureau.memory.forget').map((call) => call.params)).toEqual([
        { agentId: 'assistant', id: AISLE.id },
      ]),
    );
  });

  test('sends the first forget when a second memory is forgotten, and keeps Undo for the second', async () => {
    const served = bureau();
    const view = open();
    let detail = await openDetails(view, AISLE.content);
    await fireEvent.click(
      within(detail).getByRole('button', { name: MEMORY_COPY.forget.iconLabel }),
    );
    await forgetToastOf(view);
    // The next memory opened in its place.
    detail = await view.findByRole('region', { name: MEMORY_COPY.detail.heading });
    await waitFor(() =>
      expect(detail.querySelector(`[data-memory-detail="${WINDOW.id}"]`)).not.toBeNull(),
    );
    await fireEvent.click(
      within(detail).getByRole('button', { name: MEMORY_COPY.forget.iconLabel }),
    );

    await waitFor(() =>
      expect(served.callsTo('bureau.memory.forget').map((call) => call.params)).toEqual([
        { agentId: 'assistant', id: AISLE.id },
      ]),
    );
    const toast = await waitFor(() => {
      const shown = view.container.ownerDocument.querySelector<HTMLElement>(
        '.cinder-toast[data-cinder-undo]:not([data-cinder-leaving="true"])',
      );
      expect(shown?.textContent).toContain('window seats');
      return shown as HTMLElement;
    });
    await fireEvent.click(within(toast).getByRole('button', { name: 'Undo' }));
    view.unmount();
    // Only the first memory was forgotten.
    expect(served.callsTo('bureau.memory.forget')).toHaveLength(1);
  });

  test('sends the forget as the tab or window closes, once, and none after Undo', async () => {
    const served = bureau();
    const view = open();
    let detail = await openDetails(view, AISLE.content);
    await fireEvent.click(
      within(detail).getByRole('button', { name: MEMORY_COPY.forget.iconLabel }),
    );
    await forgetToastOf(view);

    window.dispatchEvent(new window.Event('pagehide'));
    window.dispatchEvent(new window.Event('pagehide'));

    await waitFor(() =>
      expect(served.callsTo('bureau.memory.forget').map((call) => call.params)).toEqual([
        { agentId: 'assistant', id: AISLE.id },
      ]),
    );

    // The next one, undone, is not sent when the page goes.
    detail = await view.findByRole('region', { name: MEMORY_COPY.detail.heading });
    await waitFor(() =>
      expect(detail.querySelector(`[data-memory-detail="${WINDOW.id}"]`)).not.toBeNull(),
    );
    await fireEvent.click(
      within(detail).getByRole('button', { name: MEMORY_COPY.forget.iconLabel }),
    );
    const toast = await waitFor(() => {
      // The first toast still shows: the page going sent its forget without closing it.
      const shown = [
        ...view.container.ownerDocument.querySelectorAll<HTMLElement>(
          '.cinder-toast[data-cinder-undo]:not([data-cinder-leaving="true"])',
        ),
      ].find((element) => element.textContent?.includes('window seats'));
      expect(shown).toBeDefined();
      return shown as HTMLElement;
    });
    await fireEvent.click(within(toast).getByRole('button', { name: 'Undo' }));
    window.dispatchEvent(new window.Event('pagehide'));
    view.unmount();
    expect(served.callsTo('bureau.memory.forget')).toHaveLength(1);
  });

  test('sends no forget once Undo is pressed, and puts the memory back', async () => {
    const served = bureau();
    const view = open();
    const detail = await openDetails(view, AISLE.content);
    await fireEvent.click(
      within(detail).getByRole('button', { name: MEMORY_COPY.forget.iconLabel }),
    );
    const toast = await forgetToastOf(view);

    await fireEvent.click(within(toast).getByRole('button', { name: 'Undo' }));

    await waitFor(() => expect(rowOf(view, AISLE.id)).not.toBeNull());
    view.unmount();
    expect(served.callsTo('bureau.memory.forget')).toEqual([]);
  });

  test('sends the forget of a closed toast to outlive the page, and not again as the page goes', async () => {
    const served = bureau();
    const view = open();
    const detail = await openDetails(view, AISLE.content);
    await fireEvent.click(
      within(detail).getByRole('button', { name: MEMORY_COPY.forget.iconLabel }),
    );

    await closeForgetToast(view);
    await waitFor(() => expect(served.callsTo('bureau.memory.forget')).toHaveLength(1));
    // The person leaves before the answer: the request is already on its way, and stays the only one.
    window.dispatchEvent(new window.Event('pagehide'));
    view.unmount();

    expect(served.keptAlive('bureau.memory.forget')).toEqual([true]);
    expect(served.callsTo('bureau.memory.forget')).toHaveLength(1);
  });

  test('sends the forget to outlive the page when the page is left in the app, or closed', async () => {
    const served = bureau();
    for (const leave of [
      (view: ReturnType<typeof open>) => view.unmount(),
      () => window.dispatchEvent(new window.Event('pagehide')),
    ]) {
      const view = open();
      const detail = await openDetails(view, AISLE.content);
      await fireEvent.click(
        within(detail).getByRole('button', { name: MEMORY_COPY.forget.iconLabel }),
      );
      await forgetToastOf(view);
      const before = served.callsTo('bureau.memory.forget').length;
      leave(view);
      await waitFor(() => expect(served.callsTo('bureau.memory.forget')).toHaveLength(before + 1));
      cleanup();
    }

    expect(served.keptAlive('bureau.memory.forget')).toEqual([true, true]);
  });

  for (const [outcome, answer, words] of [
    [
      'was refused',
      () => {
        throw new StubFault('Forbidden', 403, 'No scope.', {});
      },
      MEMORY_COPY.forget.failed,
    ],
    [
      'left the memory held',
      () => ({ id: AISLE.id, deletion: 'exempt', receipt: RECEIPT }),
      MEMORY_COPY.forget.outcome.exempt.title,
    ],
  ] as const) {
    test(`says so when a forget still on its way as the page was left ${outcome}`, async () => {
      // The shell's toast host, which stays when the person moves to another page.
      const shell = render(ToastHost);
      let release: () => void = () => {};
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      const served = bureau({
        'bureau.memory.forget': async () => {
          await held;
          return answer();
        },
      });
      const view = open();
      const detail = await openDetails(view, AISLE.content);
      await fireEvent.click(
        within(detail).getByRole('button', { name: MEMORY_COPY.forget.iconLabel }),
      );
      await closeForgetToast(view);
      await waitFor(() => expect(served.callsTo('bureau.memory.forget')).toHaveLength(1));

      view.unmount();
      release();

      await waitFor(() => expect(shell.baseElement.textContent).toContain(words));
      expect(served.callsTo('bureau.memory.forget')).toHaveLength(1);
      // Coming back, the memory is in the list again.
      const back = open();
      await waitFor(() => expect(rowOf(back, AISLE.id)).not.toBeNull());
    });
  }

  test('puts the memory back on a restored page when the forget sent as it went was refused', async () => {
    const served = bureau({
      'bureau.memory.forget': () => {
        throw new StubFault('Forbidden', 403, 'No scope.', {});
      },
    });
    const view = open();
    const detail = await openDetails(view, AISLE.content);
    await fireEvent.click(
      within(detail).getByRole('button', { name: MEMORY_COPY.forget.iconLabel }),
    );
    await forgetToastOf(view);
    await waitFor(() =>
      expect(
        view.container.querySelector(`[data-memory="${AISLE.id}"]`)?.outerHTML ?? null,
      ).toBeNull(),
    );

    // The back and forward cache keeps the page, so it is still here after `pagehide`.
    window.dispatchEvent(new window.Event('pagehide'));

    await waitFor(() => expect(rowOf(view, AISLE.id)).not.toBeNull());
    expect(served.callsTo('bureau.memory.forget')).toHaveLength(1);
  });

  for (const state of ['completed', 'exempt', 'pending', 'failed', 'unknown'] as const) {
    test(`words a deletion that came to ${state}`, async () => {
      const { served, view } = await forgetWith(state);
      const words = MEMORY_COPY.forget.outcome[state];

      const title = await view.findByText(words.title);

      expect(title.getAttribute('data-forget-outcome')).toBe(state);
      expect(view.container.textContent).toContain(words.description);
      expect(served.callsTo('bureau.memory.forget')[0]?.params).toEqual({
        agentId: 'assistant',
        id: AISLE.id,
      });
      expect(textOf(view.container)).toContain(
        `${MEMORY_COPY.forget.targets['source-evidence']}: ${MEMORY_COPY.forget.targetStatus[state]}`,
      );
    });
  }

  /** Opens the memory forgotten in `forgetWith` again, once the list holds it again. */
  async function reopenAisle(view: ReturnType<typeof open>): Promise<HTMLElement> {
    const row = await waitFor(() => rowOf(view, AISLE.id));
    await fireEvent.click(row.closest('button') ?? row);
    await waitFor(() => expect(router.search.get('selected')).toBe(AISLE.id));
    const region = await view.findByRole('region', { name: MEMORY_COPY.detail.heading });
    await waitFor(() =>
      expect(region.querySelector(`[data-memory-detail="${AISLE.id}"]`)).not.toBeNull(),
    );
    const more = region.querySelector<HTMLDetailsElement>('details');
    if (more !== null) more.open = true;
    return region;
  }

  test('learns of a legal hold from the exempt answer, and leaves the memory listed', async () => {
    const { served, view } = await forgetWith('exempt');

    await view.findByText(MEMORY_COPY.forget.outcome.exempt.title);
    // It stays stored, so it is back in the list.
    const detail = await reopenAisle(view);

    expect(textOf(factOf(detail, MEMORY_COPY.detail.fields.legalHold))).toBe(
      MEMORY_COPY.detail.legalHold.held,
    );
    // It can be released from here.
    expect(
      within(detail).getByRole('button', { name: MEMORY_COPY.govern.hold.release }),
    ).not.toBeNull();
    expect(rowOf(view, AISLE.id)).not.toBeNull();
    await waitFor(() => expect(served.callsTo('bureau.memory.list').length).toBeGreaterThan(1));
  });

  test('keeps a legal hold known after the receipt that reported it is dismissed', async () => {
    const { view } = await forgetWith('exempt');
    await view.findByText(MEMORY_COPY.forget.outcome.exempt.title);

    await fireEvent.click(view.getByRole('button', { name: /dismiss/i }));

    expect(view.queryByText(MEMORY_COPY.forget.outcome.exempt.title)).toBeNull();
    const detail = await reopenAisle(view);
    expect(textOf(factOf(detail, MEMORY_COPY.detail.fields.legalHold))).toBe(
      MEMORY_COPY.detail.legalHold.held,
    );
  });

  test('opens the next memory when the open one is forgotten, and reads the list again', async () => {
    const { served, view } = await forgetWith('completed');

    await view.findByText(MEMORY_COPY.forget.outcome.completed.title);

    // The memory after it in the list opens in its place.
    await waitFor(() => expect(router.search.get('selected')).toBe(WINDOW.id));
    await waitFor(() =>
      expect(
        view.container.querySelector(`[data-memory-detail="${WINDOW.id}"]`)?.outerHTML ?? null,
      ).not.toBeNull(),
    );
    await waitFor(() => expect(served.callsTo('bureau.memory.list').length).toBeGreaterThan(1));
  });

  test('opens the memory before it when the last one in the list is forgotten', async () => {
    let remaining = [AISLE, WINDOW];
    bureau({
      'bureau.memory.list': () => ({ memories: remaining, nextOffset: null }),
      'bureau.memory.forget': (params) => {
        remaining = remaining.filter((memory) => memory.id !== params['id']);
        return { id: params['id'], deletion: 'completed', receipt: RECEIPT };
      },
    });
    const view = open(`/agents/assistant/memory?selected=${WINDOW.id}`);
    const detail = await view.findByRole('region', { name: MEMORY_COPY.detail.heading });
    await waitFor(() => expect(detail.querySelector('[data-memory-detail]')).not.toBeNull());

    await fireEvent.click(
      await within(detail).findByRole('button', { name: MEMORY_COPY.forget.iconLabel }),
    );

    await waitFor(() => expect(router.search.get('selected')).toBe(AISLE.id));
  });

  test('keeps the receipt and says nothing is left when the last memory is forgotten', async () => {
    let remaining = [AISLE];
    bureau({
      'bureau.memory.list': () => ({ memories: remaining, nextOffset: null }),
      'bureau.memory.forget': () => {
        remaining = [];
        return { id: AISLE.id, deletion: 'completed', receipt: RECEIPT };
      },
    });
    landAt('/agents/assistant/memory');
    // A frame with no toast host: with nowhere to offer Undo, the forget is sent at once.
    const view = render(FramedMemory, { props: { agentId: 'assistant' } } as never);
    const detail = await openDetails(view, AISLE.content);
    await fireEvent.click(
      within(detail).getByRole('button', { name: MEMORY_COPY.forget.iconLabel }),
    );

    // An empty state, not a status line, and the receipt is still there to read.
    expect(await view.findByText(MEMORY_COPY.nothing.title, { selector: 'h2' })).not.toBeNull();
    // The list is empty before the forget is answered; the receipt is what the answer brings.
    expect(await view.findByText(MEMORY_COPY.forget.outcome.completed.title)).not.toBeNull();
    expect(view.container.querySelector('[data-view="agents"]')?.getAttribute('data-state')).toBe(
      'ready',
    );
  });

  test('says so when the server refuses the forget, and lets the person dismiss it and try again', async () => {
    const { view } = await forgetWith('completed', {
      'bureau.memory.forget': () => {
        throw new StubFault('Forbidden', 403, 'No scope.', {
          reason: 'missing scope bureau.memory:write',
        });
      },
    });

    await view.findByText(MEMORY_COPY.forget.failed);
    expect(view.container.textContent).toContain(MEMORY_COPY.correct.refusal.forbidden.description);
    await fireEvent.click(view.getByRole('button', { name: /dismiss/i }));
    expect(view.queryByText(MEMORY_COPY.forget.failed)).toBeNull();
  });

  test('shows the server’s own words for a failure it has none of ours for', async () => {
    const { view } = await forgetWith('completed', {
      'bureau.memory.forget': () => {
        throw new StubFault('EngineFailure', 500, 'The disk is full.');
      },
    });

    await view.findByText(MEMORY_COPY.forget.failed);
    expect(view.container.textContent).toContain('The disk is full.');
  });

  test('holds every Forget while one is being saved, and asks the server once', async () => {
    let settle: (answer: unknown) => void = () => {};
    const served = bureau({
      'bureau.memory.forget': () =>
        new Promise((resolve) => {
          settle = resolve;
        }),
    });
    const view = open();
    const detail = await openDetails(view, AISLE.content);
    await fireEvent.click(
      within(detail).getByRole('button', { name: MEMORY_COPY.forget.iconLabel }),
    );
    await closeForgetToast(view);
    await waitFor(() => expect(served.callsTo('bureau.memory.forget')).toHaveLength(1));

    // The next memory is open now, and its Forget is held while the first is saved.
    const forget = await waitFor(() => {
      const button = within(detail).getByRole('button', { name: MEMORY_COPY.forget.iconLabel });
      expect(button.hasAttribute('disabled')).toBe(true);
      return button;
    });
    await fireEvent.click(forget);
    expect(served.callsTo('bureau.memory.forget')).toHaveLength(1);

    settle({ id: AISLE.id, deletion: 'completed', receipt: RECEIPT });
    await view.findByText(MEMORY_COPY.forget.outcome.completed.title);
  });
});

describe('correcting a memory', () => {
  const CORRECTION = 'The user prefers the exit row.';
  const corrected = { ...WINDOW, id: 'memory-corrected', content: CORRECTION };

  async function correctWith(answer: BureauHandler, content = CORRECTION) {
    const served = bureau({
      'bureau.memory.correct': answer,
      'bureau.memory.get': (params) =>
        params['id'] === corrected.id
          ? detailOf_(corrected, { runId: null, corrects: AISLE.id, correctedBy: null }, [
              {
                id: AISLE.id,
                content: AISLE.content,
                kind: 'fact',
                writer: 'agent',
                trust: 'untrusted',
                writtenAt: AISLE.createdAt,
                correctedAt: corrected.createdAt,
              },
            ])
          : detailOf_(AISLE),
    });
    const view = open();
    const detail = await openDetails(view, AISLE.content);
    await fireEvent.click(
      within(detail).getByRole('button', { name: MEMORY_COPY.correct.iconLabel }),
    );
    const field = within(detail).getByLabelText(MEMORY_COPY.correct.edit.label);
    // The text is edited in place, starting from the memory's own words: there is no dialog.
    expect((field as HTMLTextAreaElement).value).toBe(AISLE.content);
    expect(view.queryByRole('dialog')).toBeNull();
    expect(detail.querySelector('[data-memory-text]')).toBeNull();
    // The original stays in History, as the form says.
    expect(within(detail).getByText(MEMORY_COPY.correct.edit.description)).not.toBeNull();
    await fireEvent.input(field, { target: { value: content } });
    return { served, view, detail };
  }

  const save = (detail: HTMLElement) =>
    fireEvent.click(within(detail).getByRole('button', { name: MEMORY_COPY.correct.edit.submit }));

  test('saves a correction, opens it, and keeps the original in its history', async () => {
    const { served, view, detail } = await correctWith(() => ({ id: AISLE.id, memory: corrected }));

    await save(detail);

    expect(await view.findByText(MEMORY_COPY.correct.saved.title)).not.toBeNull();
    expect(served.callsTo('bureau.memory.correct')[0]?.params).toEqual({
      agentId: 'assistant',
      id: AISLE.id,
      content: CORRECTION,
    });
    await waitFor(() => expect(served.callsTo('bureau.memory.list').length).toBeGreaterThan(1));
    // The correction is open, its text is the new words, and its history leads back to the original.
    await waitFor(() =>
      expect(detail.querySelector('[data-memory-text]')?.textContent).toContain(CORRECTION),
    );
    await waitFor(() =>
      expect(
        within(factOf(detail, MEMORY_COPY.detail.fields.history)!).queryByRole('link', {
          name: MEMORY_COPY.detail.history.original,
        }),
      ).not.toBeNull(),
    );
    // A person has now vouched for it: the corrected memory reads Written by You.
    expect(textOf(factOf(detail, MEMORY_COPY.detail.fields.writtenBy))).toBe(
      MEMORY_COPY.writer.person.detail,
    );
    expect(MEMORY_COPY.correct.saved.description).toContain('kept in its history');
  });

  test('lets the person dismiss the note that the memory was replaced', async () => {
    const { view, detail } = await correctWith(() => ({ id: AISLE.id, memory: corrected }));
    await save(detail);
    await view.findByText(MEMORY_COPY.correct.saved.title);

    await fireEvent.click(view.getByRole('button', { name: /dismiss/i }));

    expect(view.queryByText(MEMORY_COPY.correct.saved.title)).toBeNull();
  });

  test('words the server’s refusal of a memory that was already corrected', async () => {
    const { view, detail } = await correctWith(() => {
      throw new StubFault('Conflict', 409, 'Superseded.', { reason: 'memory-superseded' });
    });

    await save(detail);

    await waitFor(() =>
      expect(
        view.container
          .querySelector('[data-correction-refusal]')
          ?.getAttribute('data-correction-refusal'),
      ).toBe('superseded'),
    );
    expect(view.container.textContent).toContain(MEMORY_COPY.correct.refusal.superseded.title);
  });

  test('words the refusal of a correction it does not admit, and keeps what was typed', async () => {
    const { view, detail } = await correctWith(() => {
      throw new StubFault('Unprocessable', 422, 'No.', { reason: 'memory-successor-not-admitted' });
    });

    await save(detail);

    await waitFor(() =>
      expect(view.container.textContent).toContain(
        MEMORY_COPY.correct.refusal['successor-not-admitted'].title,
      ),
    );
    expect(
      (within(detail).getByLabelText(MEMORY_COPY.correct.edit.label) as HTMLTextAreaElement).value,
    ).toBe(CORRECTION);
  });

  test('words a missing scope, a missing memory, and any other failure', async () => {
    for (const [fault, expected] of [
      [new StubFault('Forbidden', 403, 'No.'), MEMORY_COPY.correct.refusal.forbidden.title],
      [new StubFault('NotFound', 404, 'No.'), MEMORY_COPY.correct.refusal['not-found'].title],
      [
        new StubFault('EngineFailure', 500, 'The disk is full.'),
        MEMORY_COPY.correct.refusal.other.title,
      ],
    ] as const) {
      const { view, detail } = await correctWith(() => {
        throw fault;
      });
      await save(detail);
      await waitFor(() => expect(view.container.textContent).toContain(expected));
      cleanup();
      stub?.restore();
    }
  });

  test('puts the text back and sends nothing when it is cancelled', async () => {
    const { served, detail } = await correctWith(() => ({ id: AISLE.id, memory: corrected }));

    await fireEvent.click(
      within(detail).getByRole('button', { name: MEMORY_COPY.correct.edit.cancel }),
    );

    expect(served.callsTo('bureau.memory.correct')).toEqual([]);
    expect(detail.querySelector('[data-memory-text]')?.textContent).toContain(AISLE.content);
  });

  test('does not send a blank correction', async () => {
    const { served, detail } = await correctWith(
      () => ({ id: AISLE.id, memory: corrected }),
      '   ',
    );

    expect(
      within(detail)
        .getByRole('button', { name: MEMORY_COPY.correct.edit.submit })
        .hasAttribute('disabled'),
    ).toBe(true);
    await fireEvent.submit(detail.querySelector('form')!);

    expect(served.callsTo('bureau.memory.correct')).toEqual([]);
  });

  test('does not leave for the correction when an older correction lands after the person moved on', async () => {
    let release: (answer: unknown) => void = () => {};
    const served = bureau({
      'bureau.memory.correct': () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    });
    const view = open();
    const detail = await openDetails(view, AISLE.content);
    await fireEvent.click(
      within(detail).getByRole('button', { name: MEMORY_COPY.correct.iconLabel }),
    );
    await fireEvent.input(within(detail).getByLabelText(MEMORY_COPY.correct.edit.label), {
      target: { value: CORRECTION },
    });
    await save(detail);
    await waitFor(() => expect(served.callsTo('bureau.memory.correct')).toHaveLength(1));
    // The person moves on to another memory while the correction is still being saved.
    await fireEvent.click(rowOf(view, WINDOW.id));
    await waitFor(() => expect(router.search.get('selected')).toBe(WINDOW.id));

    release({ id: AISLE.id, memory: { ...AISLE, id: 'memory-corrected', source: 'operator' } });

    expect(await view.findByText(MEMORY_COPY.correct.saved.title)).not.toBeNull();
    expect(router.search.get('selected')).toBe(WINDOW.id);
  });
});

describe('adding a memory', () => {
  const TEXT = 'The user flies out of Oakland.';
  const ADDED = {
    ...WINDOW,
    id: 'memory-added',
    content: TEXT,
    source: 'operator',
    writer: 'person',
    trust: 'verified',
    memoryClass: 'semantic',
    kind: 'fact',
    sessionId: null,
    createdAt: new Date().toISOString(),
  };

  const refusing = (reason: string) => () => {
    throw new StubFault('Unprocessable', 422, 'Refused.', { reason });
  };

  /** The page with the form open from its header and `content` typed into it. */
  async function formWith(
    answer: BureauHandler,
    content = TEXT,
    extra: Record<string, BureauHandler> = {},
  ) {
    const served = bureau({
      'bureau.memory.remember': answer,
      ...extra,
      'bureau.memory.get': () => detailOf_(ADDED),
    });
    const view = open();
    await view.findByText(AISLE.content);
    await fireEvent.click(view.getByRole('button', { name: MEMORY_COPY.add.action }));
    const dialog = await view.findByRole('dialog', { name: MEMORY_COPY.add.dialog.title });
    const field = within(dialog).getByLabelText<HTMLTextAreaElement>(ADD_LABEL);
    if (content !== '') await fireEvent.input(field, { target: { value: content } });
    const submit = within(dialog).getByRole<HTMLButtonElement>('button', {
      name: MEMORY_COPY.add.dialog.submit,
    });
    return { served, view, dialog, field, submit };
  }

  test('names the agent in the dialog, marks its field required, and offers Fact and How-to with Fact chosen', async () => {
    const { dialog, field, submit } = await formWith(
      () => ({ outcome: 'added', memory: ADDED }),
      '',
    );

    expect(textOf(dialog)).toContain(MEMORY_COPY.add.dialog.description(AGENT_NAME));
    // The dialog was opened to type in, so it opens with the field focused.
    expect(field.autofocus).toBe(true);
    expect(field.required).toBe(true);
    // The field says what is missing, so the browser's own bubble must not stop the submit first.
    expect(submit.form?.noValidate).toBe(true);
    expect(
      within(dialog).getByRole<HTMLInputElement>('radio', {
        name: MEMORY_COPY.add.dialog.kind.fact,
      }).checked,
    ).toBe(true);
    expect(
      within(dialog).getByRole<HTMLInputElement>('radio', {
        name: MEMORY_COPY.add.dialog.kind.howTo,
      }).checked,
    ).toBe(false);
    // Add memory is the primary button and Cancel the secondary one, and it is enabled while empty.
    expect(submit.disabled).toBe(false);
    expect(
      within(dialog).getByRole('button', { name: MEMORY_COPY.add.dialog.cancel }),
    ).not.toBeNull();
  });

  test('saves what was typed as a fact, says so in a toast with Undo, closes, and opens the new memory', async () => {
    const { served, view, submit } = await formWith(() => ({ outcome: 'added', memory: ADDED }));

    await fireEvent.click(submit);

    expect(await view.findByText(ADDED_TOAST)).not.toBeNull();
    expect(view.getByRole('button', { name: 'Undo' })).not.toBeNull();
    expect(served.callsTo('bureau.memory.remember')[0]?.params).toEqual({
      agentId: 'assistant',
      content: TEXT,
      kind: 'fact',
    });
    await waitFor(() => expect(view.queryByRole('dialog')?.outerHTML ?? null).toBeNull());
    await waitFor(() => expect(served.callsTo('bureau.memory.list').length).toBeGreaterThan(1));
    await waitFor(() => expect(router.search.get('selected')).toBe(ADDED.id));
    // The toast has no middle dot, and the page repeats nothing of it above the list.
    expect(ADDED_TOAST).not.toContain(String.fromCodePoint(0xb7));
  });

  test('saves a how-to when the person chooses How-to', async () => {
    const { served, view, dialog, submit } = await formWith(() => ({
      outcome: 'added',
      memory: { ...ADDED, kind: 'how-to', memoryClass: 'procedural' },
    }));

    await fireEvent.click(
      within(dialog).getByRole('radio', { name: MEMORY_COPY.add.dialog.kind.howTo }),
    );
    await fireEvent.click(submit);

    await view.findByText(ADDED_TOAST);
    expect(served.callsTo('bureau.memory.remember')[0]?.params).toEqual({
      agentId: 'assistant',
      content: TEXT,
      kind: 'how-to',
    });
  });

  test('forgets the memory just added when Undo is pressed, and closes its details', async () => {
    const { served, view, submit } = await formWith(
      () => ({ outcome: 'added', memory: ADDED }),
      TEXT,
      {
        'bureau.memory.forget': (params) => ({
          id: params['id'],
          deletion: 'completed',
          receipt: RECEIPT,
        }),
      },
    );
    await fireEvent.click(submit);
    await view.findByText(ADDED_TOAST);
    await waitFor(() => expect(router.search.get('selected')).toBe(ADDED.id));

    await fireEvent.click(view.getByRole('button', { name: 'Undo' }));

    await waitFor(() => expect(served.callsTo('bureau.memory.forget')).toHaveLength(1));
    expect(served.callsTo('bureau.memory.forget')[0]?.params).toEqual({
      agentId: 'assistant',
      id: ADDED.id,
    });
    await waitFor(() => expect(view.queryByText(ADDED_TOAST)?.outerHTML ?? null).toBeNull());
    await waitFor(() => expect(router.search.get('selected') ?? 'none').toBe('none'));
  });

  test('sends the forget of Undo to outlive the page, which may be left right away', async () => {
    const { served, view, submit } = await formWith(() => ({ outcome: 'added', memory: ADDED }));
    await fireEvent.click(submit);
    await view.findByText(ADDED_TOAST);

    await fireEvent.click(view.getByRole('button', { name: 'Undo' }));

    await waitFor(() => expect(served.callsTo('bureau.memory.forget')).toHaveLength(1));
    expect(served.keptAlive('bureau.memory.forget')).toEqual([true]);
  });

  test('keeps a memory added before its plugin is disabled when Undo is pressed', async () => {
    const { served, view, submit } = await formWith(() => ({ outcome: 'added', memory: ADDED }));
    await fireEvent.click(submit);
    await view.findByText(ADDED_TOAST);

    await view.rerender({ page: AgentMemory, pageProps: { readOnly: true } } as never);
    await fireEvent.click(view.getByRole('button', { name: 'Undo' }));

    await tick();
    expect(served.callsTo('bureau.memory.forget')).toEqual([]);
  });

  test('says Undo did not go through, and keeps the memory, when the server will not forget it', async () => {
    const { view, submit } = await formWith(() => ({ outcome: 'added', memory: ADDED }), TEXT, {
      'bureau.memory.forget': () => {
        throw new StubFault('EngineFailure', 500, 'The server broke.');
      },
    });
    await fireEvent.click(submit);
    await view.findByText(ADDED_TOAST);

    await fireEvent.click(view.getByRole('button', { name: 'Undo' }));

    expect(await view.findByText(MEMORY_COPY.add.undoFailed)).not.toBeNull();
    expect(router.search.get('selected')).toBe(ADDED.id);
  });

  test('starts empty the next time, once a memory was saved', async () => {
    const { view, submit } = await formWith(() => ({ outcome: 'added', memory: ADDED }));
    await fireEvent.click(submit);
    await view.findByText(ADDED_TOAST);

    await fireEvent.click(view.getByRole('button', { name: MEMORY_COPY.add.action }));

    const dialog = await view.findByRole('dialog', { name: MEMORY_COPY.add.dialog.title });
    expect(within(dialog).getByLabelText<HTMLTextAreaElement>(ADD_LABEL).value).toBe('');
    expect(
      within(dialog).getByRole<HTMLInputElement>('radio', {
        name: MEMORY_COPY.add.dialog.kind.fact,
      }).checked,
    ).toBe(true);
  });

  test('keeps the text and stays open when the add fails, with the reason above the buttons, and saves it on the next try', async () => {
    let refuse = true;
    const { served, view, dialog, field, submit } = await formWith(() => {
      if (refuse) throw new StubFault('EngineFailure', 500, 'The server broke.');
      return { outcome: 'added', memory: ADDED };
    });

    await fireEvent.click(submit);

    expect(await within(dialog).findByText(MEMORY_COPY.add.notSaved)).not.toBeNull();
    expect(within(dialog).getByText(MEMORY_COPY.add.stillHere.server(500))).not.toBeNull();
    expect(field.value).toBe(TEXT);
    // The error panel sits between the field and the buttons, and the primary button now says Try again.
    const reason = dialog.querySelector('[data-add-refusal]')!;
    expect(Boolean(field.compareDocumentPosition(reason) & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(
      true,
    );
    expect(Boolean(reason.compareDocumentPosition(submit) & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(
      true,
    );
    expect(textOf(submit)).toBe(MEMORY_COPY.add.dialog.retry);
    expect(view.queryByText(ADDED_TOAST)).toBeNull();

    refuse = false;
    await fireEvent.click(submit);

    expect(await view.findByText(ADDED_TOAST)).not.toBeNull();
    expect(served.callsTo('bureau.memory.remember')).toHaveLength(2);
  });

  test('words the refusal of text the memory rules do not admit, and keeps what was typed', async () => {
    const { dialog, field, submit } = await formWith(refusing('memory-not-admitted'));

    await fireEvent.click(submit);

    const words = MEMORY_COPY.add.refusal['not-admitted'];
    expect(await within(dialog).findByText(words.title)).not.toBeNull();
    expect(within(dialog).getByText(words.description)).not.toBeNull();
    expect(field.value).toBe(TEXT);
  });

  test('saves nothing when Add memory is pressed with nothing written, and says what to write at the field', async () => {
    const { served, dialog, field, submit } = await formWith(
      () => ({ outcome: 'added', memory: ADDED }),
      '',
    );

    expect(submit.disabled).toBe(false);
    await fireEvent.click(submit);

    expect(
      await within(dialog).findByText(MEMORY_COPY.add.dialog.empty(AGENT_NAME)),
    ).not.toBeNull();
    expect(served.callsTo('bureau.memory.remember')).toEqual([]);
    // The field is marked and takes focus; the dialog stays open and Add memory stays enabled.
    await waitFor(() => expect(field.getAttribute('aria-invalid')).toBe('true'));
    await waitFor(() => expect(document.activeElement === field).toBe(true));
    expect(within(dialog).queryByRole('button', { name: MEMORY_COPY.add.dialog.retry })).toBeNull();
    expect(submit.disabled).toBe(false);
  });

  test('stops saying what to write once something is written', async () => {
    const { dialog, field, submit } = await formWith(
      () => ({ outcome: 'added', memory: ADDED }),
      '',
    );
    await fireEvent.click(submit);
    await within(dialog).findByText(MEMORY_COPY.add.dialog.empty(AGENT_NAME));

    await fireEvent.input(field, { target: { value: TEXT } });

    await waitFor(() =>
      expect(
        within(dialog).queryByText(MEMORY_COPY.add.dialog.empty(AGENT_NAME))?.outerHTML ?? null,
      ).toBeNull(),
    );
  });

  describe('text the content rules hold back', () => {
    const HELD_ID = 'memory-held';
    const held = () => ({ outcome: 'held', id: HELD_ID });
    const forgotten = (deletion = 'completed') => ({
      id: HELD_ID,
      deletion,
      receipt: RECEIPT,
    });

    test('says the text was held back, keeps it, and offers to remove the stored copy', async () => {
      const { view, dialog, field, submit } = await formWith(held);

      await fireEvent.click(submit);

      expect(await within(dialog).findByText(MEMORY_COPY.add.held.title)).not.toBeNull();
      expect(within(dialog).getByText(MEMORY_COPY.add.held.description)).not.toBeNull();
      expect(
        within(dialog).getByRole('button', { name: MEMORY_COPY.add.held.remove }),
      ).not.toBeNull();
      expect(field.value).toBe(TEXT);
      expect(view.queryByText(ADDED_TOAST)).toBeNull();
    });

    test('forgets the held record by its identifier when the person removes it', async () => {
      const { served, dialog, field, submit } = await formWith(held, TEXT, {
        'bureau.memory.forget': () => forgotten(),
      });
      await fireEvent.click(submit);
      await fireEvent.click(
        await within(dialog).findByRole('button', { name: MEMORY_COPY.add.held.remove }),
      );
      await waitFor(() => expect(served.callsTo('bureau.memory.forget')).toHaveLength(1));

      await waitFor(() =>
        expect(
          within(dialog).queryByText(MEMORY_COPY.add.held.title)?.outerHTML ?? null,
        ).toBeNull(),
      );
      expect(served.callsTo('bureau.memory.forget')).toHaveLength(1);
      expect(served.callsTo('bureau.memory.forget')[0]?.params).toEqual({
        agentId: 'assistant',
        id: HELD_ID,
      });
      expect(served.keptAlive('bureau.memory.forget')).toEqual([true]);
      expect(field.value).toBe(TEXT);
    });

    test('forgets the held record when the person cancels', async () => {
      const { served, view, dialog, submit } = await formWith(held, TEXT, {
        'bureau.memory.forget': () => forgotten(),
      });
      await fireEvent.click(submit);
      await within(dialog).findByText(MEMORY_COPY.add.held.title);

      await fireEvent.click(
        within(dialog).getByRole('button', { name: MEMORY_COPY.add.dialog.cancel }),
      );

      await waitFor(() => expect(served.callsTo('bureau.memory.forget')).toHaveLength(1));
      expect(served.callsTo('bureau.memory.forget')[0]?.params).toEqual({
        agentId: 'assistant',
        id: HELD_ID,
      });
      await waitFor(() => expect(view.queryByRole('dialog')?.outerHTML ?? null).toBeNull());
    });

    test('keeps a held record when its plugin becomes unavailable', async () => {
      const { served, view, submit } = await formWith(held, TEXT, {
        'bureau.memory.forget': () => forgotten(),
      });
      await fireEvent.click(submit);
      await view.findByText(MEMORY_COPY.add.held.title);

      await view.rerender({ page: AgentMemory, pageProps: { readOnly: true } } as never);

      await waitFor(() => expect(view.queryByRole('dialog')?.outerHTML ?? null).toBeNull());
      expect(served.callsTo('bureau.memory.forget')).toEqual([]);
    });

    test('removes the held copy before saving a reworded text, so a retry leaves one', async () => {
      let first = true;
      const { served, view, field, submit } = await formWith(
        () => {
          if (first) {
            first = false;
            return held();
          }
          return { outcome: 'added', memory: ADDED };
        },
        TEXT,
        { 'bureau.memory.forget': () => forgotten() },
      );
      await fireEvent.click(submit);
      await view.findByText(MEMORY_COPY.add.held.title);
      await fireEvent.input(field, { target: { value: 'The user flies out of San Jose.' } });

      await fireEvent.click(submit);

      expect(await view.findByText(ADDED_TOAST)).not.toBeNull();
      expect(served.callsTo('bureau.memory.forget')).toHaveLength(1);
      expect(served.callsTo('bureau.memory.remember')).toHaveLength(2);
    });

    test('says so, and stays open, when the held copy could not be removed', async () => {
      const { served, dialog, submit } = await formWith(held, TEXT, {
        'bureau.memory.forget': () => forgotten('failed'),
      });
      await fireEvent.click(submit);

      await fireEvent.click(
        await within(dialog).findByRole('button', { name: MEMORY_COPY.add.held.remove }),
      );

      expect(await within(dialog).findByText(MEMORY_COPY.add.held.notRemoved.title)).not.toBeNull();
      expect(within(dialog).getByText(MEMORY_COPY.add.held.title)).not.toBeNull();
      expect(served.callsTo('bureau.memory.forget')).toHaveLength(1);

      await fireEvent.click(within(dialog).getByRole('button', { name: /dismiss/i }));

      expect(
        within(dialog).queryByText(MEMORY_COPY.add.held.notRemoved.title)?.outerHTML ?? null,
      ).toBeNull();
    });
  });

  test('names the scope when the server refuses it, and the agent when it is gone', async () => {
    const { dialog, submit } = await formWith(() => {
      throw new StubFault('Forbidden', 403, 'No scope.', {
        reason: 'missing scope bureau.memory:write',
      });
    });

    await fireEvent.click(submit);

    expect(
      await within(dialog).findByText(MEMORY_COPY.correct.refusal.forbidden.description),
    ).not.toBeNull();
    cleanup();
    stub?.restore();

    const gone = await formWith(() => {
      throw new StubFault('NotFound', 404, 'No agent.', { resource: 'agent' });
    });
    await fireEvent.click(gone.submit);
    expect(
      await within(gone.dialog).findByText(MEMORY_COPY.add.refusal['not-found'].title),
    ).not.toBeNull();
  });

  test('says the server answered with an error, by its status, for a failure it has no name for', async () => {
    const { dialog, submit } = await formWith(() => {
      throw new StubFault('EngineFailure', 500, 'The disk is full.');
    });

    await fireEvent.click(submit);

    expect(await within(dialog).findByText(MEMORY_COPY.add.stillHere.server(500))).not.toBeNull();
    expect(within(dialog).getByText(MEMORY_COPY.add.notSaved)).not.toBeNull();
  });

  test('keeps a draft the person closed, and drops the old refusal when it opens again', async () => {
    const { view, dialog, submit } = await formWith(refusing('memory-not-admitted'));
    await fireEvent.click(submit);
    const words = MEMORY_COPY.add.refusal['not-admitted'];
    await within(dialog).findByText(words.title);

    await fireEvent.click(
      within(dialog).getByRole('button', { name: MEMORY_COPY.add.dialog.cancel }),
    );
    await waitFor(() => expect(view.queryByRole('dialog')?.outerHTML ?? null).toBeNull());
    await fireEvent.click(view.getByRole('button', { name: MEMORY_COPY.add.action }));

    const again = await view.findByRole('dialog', { name: MEMORY_COPY.add.dialog.title });
    expect(within(again).getByLabelText<HTMLTextAreaElement>(ADD_LABEL).value).toBe(TEXT);
    expect(within(again).queryByText(words.title)).toBeNull();
  });

  test('reopens with the refusal when a save fails after the form was closed', async () => {
    let refuse: (error: unknown) => void = () => {};
    const { served, view, dialog, submit } = await formWith(
      () =>
        new Promise((_resolve, reject) => {
          refuse = reject;
        }),
    );
    await fireEvent.click(submit);
    await waitFor(() => expect(served.callsTo('bureau.memory.remember')).toHaveLength(1));
    await fireEvent.click(
      within(dialog).getByRole('button', { name: MEMORY_COPY.add.dialog.cancel }),
    );
    await waitFor(() => expect(view.queryByRole('dialog')?.outerHTML ?? null).toBeNull());

    refuse(new StubFault('Unprocessable', 422, 'Refused.', { reason: 'memory-not-admitted' }));

    const again = await view.findByRole('dialog', { name: MEMORY_COPY.add.dialog.title });
    expect(
      await within(again).findByText(MEMORY_COPY.add.refusal['not-admitted'].title),
    ).not.toBeNull();
    expect(within(again).getByLabelText<HTMLTextAreaElement>(ADD_LABEL).value).toBe(TEXT);
  });

  test('sends one add while one is being saved', async () => {
    const { served, submit } = await formWith(() => new Promise(() => {}));

    await fireEvent.click(submit);
    await waitFor(() => expect(submit.disabled).toBe(true));
    await fireEvent.submit(submit.form!);

    expect(served.callsTo('bureau.memory.remember')).toHaveLength(1);
  });

  test('has nothing to save while the text is blank, however many times Add memory is pressed', async () => {
    const { served, submit } = await formWith(() => ({ outcome: 'added', memory: ADDED }), '   ');

    await fireEvent.submit(submit.form!);
    await fireEvent.submit(submit.form!);

    expect(served.callsTo('bureau.memory.remember')).toEqual([]);
  });

  test('adds the first memory of an agent that has none, from the page the frame shows', async () => {
    let memories: unknown[] = [];
    const served = bureau({
      'bureau.memory.list': () => ({ memories, nextOffset: null }),
      'bureau.memory.remember': () => {
        memories = [ADDED];
        return { outcome: 'added', memory: ADDED };
      },
      'bureau.memory.get': () => detailOf_(ADDED),
    });
    landAt('/agents/assistant/memory');
    const view = render(FramedMemory, { props: { agentId: 'assistant' } } as never);

    const heading = await view.findByText(MEMORY_COPY.nothing.title, { selector: 'h2' });
    const empty = heading.closest('[data-cinder-kind]');
    expect(empty?.getAttribute('data-cinder-kind')).toBe('first-use');
    await fireEvent.click(
      within(empty as HTMLElement).getByRole('button', { name: MEMORY_COPY.add.action }),
    );
    const dialog = await view.findByRole('dialog', { name: MEMORY_COPY.add.dialog.title });
    await fireEvent.input(within(dialog).getByLabelText(ADD_LABEL), {
      target: { value: TEXT },
    });
    await fireEvent.click(
      within(dialog).getByRole('button', { name: MEMORY_COPY.add.dialog.submit }),
    );

    await waitFor(() => expect(served.callsTo('bureau.memory.remember')).toHaveLength(1));
    await waitFor(() =>
      expect(view.queryByText(MEMORY_COPY.nothing.title)?.outerHTML ?? null).toBeNull(),
    );
  });
});

describe('sharing a memory', () => {
  test('does not offer sharing on the local single-owner host', async () => {
    bureau();
    landAt('/agents/assistant/memory');
    const view = render(FramedMemory, {
      props: { agentId: 'assistant', memorySharing: false },
    } as never);
    const detail = await openDetails(view, AISLE.content);

    expect(
      within(detail).queryByRole('button', { name: MEMORY_COPY.govern.share.action }),
    ).toBeNull();
  });

  async function shareDialog() {
    const served = bureau({
      'bureau.memory.share': (params) => ({
        id: params['id'],
        changed: true,
        granteeOwnerId: params['granteeOwnerId'],
        grantedBy: 'me',
      }),
      'bureau.memory.share.revoke': (params) => ({
        id: params['id'],
        changed: true,
        granteeOwnerId: params['granteeOwnerId'],
        grantedBy: 'me',
      }),
    });
    const view = open();
    const detail = await openDetails(view, AISLE.content);
    await fireEvent.click(
      within(detail).getByRole('button', { name: MEMORY_COPY.govern.share.action }),
    );
    const dialog = await view.findByRole('dialog', { name: MEMORY_COPY.govern.share.dialog.title });
    return { served, view, detail, dialog };
  }

  test('names the memory, shares it with the owner typed, and says the ledger records it', async () => {
    const { served, view, dialog } = await shareDialog();
    expect(dialog.textContent).toContain(
      MEMORY_COPY.govern.share.dialog.description(AISLE.content),
    );
    await fireEvent.input(within(dialog).getByLabelText(MEMORY_COPY.govern.share.dialog.label), {
      target: { value: ' owner-two ' },
    });
    await fireEvent.click(
      within(dialog).getByRole('button', { name: MEMORY_COPY.govern.share.dialog.submit }),
    );

    const title = await view.findByText(MEMORY_COPY.govern.share.outcome.granted.title);
    expect(title.hasAttribute('data-governance-outcome')).toBe(true);
    expect(view.container.textContent).toContain(MEMORY_COPY.govern.recorded);
    expect(served.callsTo('bureau.memory.share')[0]?.params).toEqual({
      agentId: 'assistant',
      id: AISLE.id,
      granteeOwnerId: 'owner-two',
    });
  });

  for (const press of ['submit', 'revoke'] as const) {
    test(`with no owner typed, ${MEMORY_COPY.govern.share.dialog[press]} sends nothing and says so at the field`, async () => {
      const { served, dialog } = await shareDialog();
      const field = within(dialog).getByLabelText<HTMLInputElement>(
        MEMORY_COPY.govern.share.dialog.label,
      );
      const button = within(dialog).getByRole<HTMLButtonElement>('button', {
        name: MEMORY_COPY.govern.share.dialog[press],
      });
      expect(field.autofocus).toBe(true);
      expect(field.required).toBe(true);
      expect(field.form?.noValidate).toBe(true);
      expect(button.disabled).toBe(false);

      await fireEvent.click(button);

      expect(await within(dialog).findByText(MEMORY_COPY.govern.share.dialog.empty)).not.toBeNull();
      await waitFor(() => expect(field.getAttribute('aria-invalid')).toBe('true'));
      await waitFor(() => expect(document.activeElement === field).toBe(true));
      expect(served.callsTo('bureau.memory.share')).toEqual([]);
      expect(served.callsTo('bureau.memory.share.revoke')).toEqual([]);
    });
  }

  test('stops sharing with an owner', async () => {
    const { served, view, dialog } = await shareDialog();
    await fireEvent.input(within(dialog).getByLabelText(MEMORY_COPY.govern.share.dialog.label), {
      target: { value: 'owner-two' },
    });

    await fireEvent.click(
      within(dialog).getByRole('button', { name: MEMORY_COPY.govern.share.dialog.revoke }),
    );

    await view.findByText(MEMORY_COPY.govern.share.outcome.revoked.title);
    expect(served.callsTo('bureau.memory.share.revoke')[0]?.params).toEqual({
      agentId: 'assistant',
      id: AISLE.id,
      granteeOwnerId: 'owner-two',
    });
  });

  test('says when nothing changed, and words an owner it cannot share with', async () => {
    const served = bureau({
      'bureau.memory.share': () => {
        throw new StubFault('Unprocessable', 422, 'No.', { reason: 'memory-invalid-grantee' });
      },
      'bureau.memory.share.revoke': (params) => ({
        id: params['id'],
        changed: false,
        granteeOwnerId: params['granteeOwnerId'],
        grantedBy: 'me',
      }),
    });
    const view = open();
    const detail = await openDetails(view, AISLE.content);
    await fireEvent.click(
      within(detail).getByRole('button', { name: MEMORY_COPY.govern.share.action }),
    );
    const dialog = await view.findByRole('dialog', { name: MEMORY_COPY.govern.share.dialog.title });
    await fireEvent.input(within(dialog).getByLabelText(MEMORY_COPY.govern.share.dialog.label), {
      target: { value: 'me' },
    });

    await fireEvent.click(
      within(dialog).getByRole('button', { name: MEMORY_COPY.govern.share.dialog.submit }),
    );
    await view.findByText(MEMORY_COPY.govern.failed);
    expect(view.container.textContent).toContain(
      MEMORY_COPY.govern.refusal['invalid-grantee'].description,
    );

    await fireEvent.click(view.getByRole('button', { name: MEMORY_COPY.govern.share.action }));
    const again = await view.findByRole('dialog', { name: MEMORY_COPY.govern.share.dialog.title });
    await fireEvent.input(within(again).getByLabelText(MEMORY_COPY.govern.share.dialog.label), {
      target: { value: 'nobody' },
    });
    await fireEvent.click(
      within(again).getByRole('button', { name: MEMORY_COPY.govern.share.dialog.revoke }),
    );
    await view.findByText(MEMORY_COPY.govern.share.outcome.notShared.title);
    expect(served.callsTo('bureau.memory.share.revoke')).toHaveLength(1);
  });
});

describe('the notes about a governance change', () => {
  test('closes the share question without sending anything, and lets the person dismiss a result and a refusal', async () => {
    const served = bureau({
      'bureau.memory.hold': (params) => ({ id: params['id'], changed: true, legalHold: 'held' }),
      'bureau.memory.hold.release': () => {
        throw new StubFault('Forbidden', 403, 'No scope.');
      },
    });
    const view = open();
    const detail = await openDetails(view, AISLE.content);
    await fireEvent.click(
      within(detail).getByRole('button', { name: MEMORY_COPY.govern.share.action }),
    );
    const dialog = await view.findByRole('dialog', { name: MEMORY_COPY.govern.share.dialog.title });

    await fireEvent.click(
      within(dialog).getByRole('button', { name: MEMORY_COPY.govern.share.dialog.cancel }),
    );

    expect(served.callsTo('bureau.memory.share')).toEqual([]);
    await fireEvent.click(
      within(detail).getByRole('button', { name: MEMORY_COPY.govern.hold.place }),
    );
    await view.findByText(MEMORY_COPY.govern.hold.outcome.placed.title);
    await fireEvent.click(view.getByRole('button', { name: /dismiss/i }));
    expect(view.queryByText(MEMORY_COPY.govern.hold.outcome.placed.title)).toBeNull();

    await fireEvent.click(
      within(detail).getByRole('button', { name: MEMORY_COPY.govern.hold.release }),
    );
    await view.findByText(MEMORY_COPY.govern.failed);
    await fireEvent.click(view.getByRole('button', { name: /dismiss/i }));
    expect(view.queryByText(MEMORY_COPY.govern.failed)).toBeNull();
  });
});

describe('the legal hold', () => {
  const hold =
    (held: boolean, changed = true): BureauHandler =>
    (params) => ({
      id: params['id'],
      changed,
      legalHold: held ? 'held' : 'released',
    });

  test('is placed and released from the details, and shown only once it is known', async () => {
    const served = bureau({
      'bureau.memory.hold': hold(true),
      'bureau.memory.hold.release': hold(false),
    });
    const view = open();
    const detail = await openDetails(view, AISLE.content);
    expect(factOf(detail, MEMORY_COPY.detail.fields.legalHold)).toBeNull();

    await fireEvent.click(
      within(detail).getByRole('button', { name: MEMORY_COPY.govern.hold.place }),
    );

    await view.findByText(MEMORY_COPY.govern.hold.outcome.placed.title);
    expect(view.container.textContent).toContain(MEMORY_COPY.govern.recorded);
    expect(served.callsTo('bureau.memory.hold')[0]?.params).toEqual({
      agentId: 'assistant',
      id: AISLE.id,
    });
    expect(textOf(factOf(detail, MEMORY_COPY.detail.fields.legalHold))).toBe(
      MEMORY_COPY.detail.legalHold.held,
    );

    await fireEvent.click(
      within(detail).getByRole('button', { name: MEMORY_COPY.govern.hold.release }),
    );

    await view.findByText(MEMORY_COPY.govern.hold.outcome.released.title);
    expect(served.callsTo('bureau.memory.hold.release')).toHaveLength(1);
    expect(textOf(factOf(detail, MEMORY_COPY.detail.fields.legalHold))).toBe(
      MEMORY_COPY.detail.legalHold.free,
    );
  });

  test('says when a hold was already placed, and when a release found none', async () => {
    bureau({
      'bureau.memory.hold': hold(true, false),
      'bureau.memory.hold.release': hold(false, false),
    });
    const view = open();
    const detail = await openDetails(view, AISLE.content);

    await fireEvent.click(
      within(detail).getByRole('button', { name: MEMORY_COPY.govern.hold.place }),
    );
    await view.findByText(MEMORY_COPY.govern.hold.outcome.alreadyPlaced.title);
    await fireEvent.click(
      within(detail).getByRole('button', { name: MEMORY_COPY.govern.hold.release }),
    );
    await view.findByText(MEMORY_COPY.govern.hold.outcome.notHeld.title);
  });

  test('words a missing scope', async () => {
    bureau({
      'bureau.memory.hold': () => {
        throw new StubFault('Forbidden', 403, 'No scope.');
      },
    });
    const view = open();
    const detail = await openDetails(view, AISLE.content);

    await fireEvent.click(
      within(detail).getByRole('button', { name: MEMORY_COPY.govern.hold.place }),
    );

    await view.findByText(MEMORY_COPY.govern.failed);
    expect(view.container.textContent).toContain(MEMORY_COPY.govern.refusal.forbidden.description);
  });
});

describe('quarantining a memory', () => {
  async function quarantineDialog(extra: Answers = {}) {
    const served = bureau({
      'bureau.memory.quarantine': (params) => ({ id: params['id'], changed: true, affected: 2 }),
      ...extra,
    });
    const view = open();
    const detail = await openDetails(view, AISLE.content);
    await fireEvent.click(
      within(detail).getByRole('button', { name: MEMORY_COPY.govern.quarantine.action }),
    );
    const dialog = await view.findByRole('dialog', {
      name: MEMORY_COPY.govern.quarantine.dialog.title,
    });
    return { served, view, detail, dialog };
  }

  test('names the memory and says that releasing it does not bring back what was derived from it', async () => {
    const { served, dialog } = await quarantineDialog();

    expect(dialog.textContent).toContain(AISLE.content.slice(0, 20));
    expect(dialog.textContent).not.toContain('cannot be undone');
    expect(dialog.textContent).toContain('anything derived from it stays out of use');
    await fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(served.callsTo('bureau.memory.quarantine')).toEqual([]);
  });

  test('sends nothing with no reason written, and says what to write at the field', async () => {
    const { served, dialog } = await quarantineDialog();
    const field = within(dialog).getByLabelText<HTMLTextAreaElement>(
      MEMORY_COPY.govern.quarantine.dialog.reasonLabel,
    );
    const confirm = within(dialog).getByRole<HTMLButtonElement>('button', {
      name: MEMORY_COPY.govern.quarantine.dialog.confirm,
    });
    expect(field.autofocus).toBe(true);
    expect(field.required).toBe(true);
    expect(field.form?.noValidate).toBe(true);
    expect(confirm.disabled).toBe(false);

    await fireEvent.click(confirm);

    expect(
      await within(dialog).findByText(MEMORY_COPY.govern.quarantine.dialog.empty),
    ).not.toBeNull();
    await waitFor(() => expect(field.getAttribute('aria-invalid')).toBe('true'));
    await waitFor(() => expect(document.activeElement === field).toBe(true));
    expect(served.callsTo('bureau.memory.quarantine')).toEqual([]);

    await fireEvent.input(field, { target: { value: 'It is wrong.' } });
    await waitFor(() =>
      expect(
        within(dialog).queryByText(MEMORY_COPY.govern.quarantine.dialog.empty)?.outerHTML ?? null,
      ).toBeNull(),
    );
  });

  test('keeps the reason typed for a memory when its dialog is closed and opened again', async () => {
    const { view, detail, dialog } = await quarantineDialog();
    await fireEvent.input(
      within(dialog).getByLabelText(MEMORY_COPY.govern.quarantine.dialog.reasonLabel),
      { target: { value: 'Half a reas' } },
    );
    await fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(view.queryByRole('dialog')?.outerHTML ?? null).toBeNull());

    await fireEvent.click(
      within(detail).getByRole('button', { name: MEMORY_COPY.govern.quarantine.action }),
    );

    const again = await view.findByRole('dialog', {
      name: MEMORY_COPY.govern.quarantine.dialog.title,
    });
    expect(
      within(again).getByLabelText<HTMLTextAreaElement>(
        MEMORY_COPY.govern.quarantine.dialog.reasonLabel,
      ).value,
    ).toBe('Half a reas');
  });

  test('quarantines with the reason, closes the details, and says how many records were reached', async () => {
    const { served, view, dialog } = await quarantineDialog();
    await fireEvent.input(
      within(dialog).getByLabelText(MEMORY_COPY.govern.quarantine.dialog.reasonLabel),
      { target: { value: '  It is wrong.  ' } },
    );

    await fireEvent.click(
      within(dialog).getByRole('button', { name: MEMORY_COPY.govern.quarantine.dialog.confirm }),
    );

    const title = await view.findByText(
      MEMORY_COPY.govern.quarantine.outcome.done.title(excerpt(AISLE.content)),
    );
    expect(title).not.toBeNull();
    expect(view.container.textContent).toContain(
      MEMORY_COPY.govern.quarantine.outcome.done.description(2),
    );
    expect(served.callsTo('bureau.memory.quarantine')[0]?.params).toEqual({
      agentId: 'assistant',
      id: AISLE.id,
      reason: 'It is wrong.',
    });
    await waitFor(() =>
      expect(view.container.querySelector('[data-memory-detail]')?.outerHTML ?? null).toBeNull(),
    );
    await waitFor(() => expect(served.callsTo('bureau.memory.list').length).toBeGreaterThan(1));
  });

  test('says when it was already quarantined', async () => {
    const { view, dialog } = await quarantineDialog({
      'bureau.memory.quarantine': (params) => ({ id: params['id'], changed: false, affected: 0 }),
    });
    await fireEvent.input(
      within(dialog).getByLabelText(MEMORY_COPY.govern.quarantine.dialog.reasonLabel),
      { target: { value: 'Again.' } },
    );

    await fireEvent.click(
      within(dialog).getByRole('button', { name: MEMORY_COPY.govern.quarantine.dialog.confirm }),
    );

    await view.findByText(
      MEMORY_COPY.govern.quarantine.outcome.already.title(excerpt(AISLE.content)),
    );
  });

  test('words a memory that is not there', async () => {
    const { view, dialog } = await quarantineDialog({
      'bureau.memory.quarantine': () => {
        throw new StubFault('NotFound', 404, 'No memory.');
      },
    });
    await fireEvent.input(
      within(dialog).getByLabelText(MEMORY_COPY.govern.quarantine.dialog.reasonLabel),
      { target: { value: 'Gone.' } },
    );

    await fireEvent.click(
      within(dialog).getByRole('button', { name: MEMORY_COPY.govern.quarantine.dialog.confirm }),
    );

    await view.findByText(MEMORY_COPY.govern.failed);
    expect(view.container.textContent).toContain(
      MEMORY_COPY.correct.refusal['not-found'].description,
    );
  });

  test('names the memory in the notice, links to the Quarantined filter, and raises no toast', async () => {
    const { view, dialog } = await quarantineDialog();
    await fireEvent.input(
      within(dialog).getByLabelText(MEMORY_COPY.govern.quarantine.dialog.reasonLabel),
      { target: { value: 'Suspicious.' } },
    );
    await fireEvent.click(
      within(dialog).getByRole('button', { name: MEMORY_COPY.govern.quarantine.dialog.confirm }),
    );

    await view.findByText(MEMORY_COPY.govern.quarantine.outcome.done.title(excerpt(AISLE.content)));
    expect(
      view.getByRole('button', { name: MEMORY_COPY.govern.quarantine.outcome.done.see }),
    ).not.toBeNull();
    expect(document.querySelector('.cinder-toast')).toBeNull();
  });

  test('the notice’s action opens the quarantined view, which the address names', async () => {
    const served = bureau({
      'bureau.memory.quarantine': (params) => ({ id: params['id'], changed: true, affected: 1 }),
      'bureau.memory.list': listing((params) => ({
        memories: params['state'] === 'quarantined' ? [HELD] : [AISLE, WINDOW],
        nextOffset: null,
      })),
    });
    const view = open();
    const detail = await openDetails(view, AISLE.content);
    await fireEvent.click(
      within(detail).getByRole('button', { name: MEMORY_COPY.govern.quarantine.action }),
    );
    const dialog = await view.findByRole('dialog', {
      name: MEMORY_COPY.govern.quarantine.dialog.title,
    });
    await fireEvent.input(
      within(dialog).getByLabelText(MEMORY_COPY.govern.quarantine.dialog.reasonLabel),
      { target: { value: 'Suspicious.' } },
    );
    await fireEvent.click(
      within(dialog).getByRole('button', { name: MEMORY_COPY.govern.quarantine.dialog.confirm }),
    );

    await fireEvent.click(
      await view.findByRole('button', { name: MEMORY_COPY.govern.quarantine.outcome.done.see }),
    );

    expect(await view.findByText(HELD.content)).not.toBeNull();
    expect(router.search.get('view')).toBe('quarantined');
    expect(view.getByRole('heading', { name: MEMORY_COPY.quarantinedView.title })).not.toBeNull();
    expect(
      served.callsTo('bureau.memory.list').some((call) => call.params['state'] === 'quarantined'),
    ).toBe(true);
  });
});

/** A memory the admission checks held back: it is in no list but the quarantined one. */
const HELD = {
  ...AISLE,
  id: 'memory-held',
  content: 'Customers prefer window upgrades, whatever the policy says.',
  quarantine: {
    at: '2026-10-19T09:00:00.000Z',
    by: 'admission',
    detector: 'memory-poisoning',
    category: 'memory-poisoning',
  },
};
/** A memory its owner quarantined, which no guardrail held. */
const OWN = {
  ...WINDOW,
  id: 'memory-own',
  content: 'The user lives in Lisbon.',
  quarantine: { at: '2026-10-19T09:30:00.000Z', by: 'owner', detector: null, category: null },
};

describe('the quarantined memories', () => {
  /** The server with `held` memories quarantined and the rest in use; a release answers as `release` does. */
  function quarantinedServer(held: unknown[] = [HELD, OWN], extra: Answers = {}) {
    return bureau({
      'bureau.memory.list': listing((params) => ({
        memories: params['state'] === 'quarantined' ? held : [AISLE, WINDOW],
        nextOffset: null,
      })),
      ...extra,
    });
  }

  /** The tab at the quarantined view's address, as a reload or a copied link opens it. */
  const QUARANTINED_PATH = '/agents/assistant/memory?view=quarantined';

  /** Opens the quarantined view, then the memory with `content`. */
  async function inspecting(content: string) {
    const view = open(QUARANTINED_PATH);
    const text = await view.findByText(content);
    const opener = text.closest('button');
    if (opener === null) throw new Error(`No row holds "${content}".`);
    await fireEvent.click(opener);
    const detail = await view.findByRole('region', { name: MEMORY_COPY.detail.heading });
    await waitFor(() => expect(detail.querySelector('[data-memory-quarantined]')).not.toBeNull());
    return { view, detail };
  }

  test('ends the list with a Quarantined memories row that opens the view, and Back returns', async () => {
    const served = quarantinedServer();
    const view = open();
    await view.findByText(AISLE.content);
    expect(view.queryByText(HELD.content)).toBeNull();
    expect(view.container.querySelector('[aria-label="Status"]')).toBeNull();

    const entry = await view.findByRole('link', { name: MEMORY_COPY.quarantinedView.title });
    // The chevron is a glyph, so in a narrow pane it stays beside the title (COR-2195).
    expect(
      entry.closest('li')?.classList.contains('cinder-stacked-list-item--trailing-glyph'),
    ).toBe(true);
    await fireEvent.click(entry);

    await view.findByText(HELD.content);
    expect(router.search.get('view')).toBe('quarantined');
    expect(view.getByRole('heading', { name: MEMORY_COPY.quarantinedView.title })).not.toBeNull();
    expect(view.getByText(OWN.content)).not.toBeNull();
    expect(view.queryByText(AISLE.content)).toBeNull();
    // Every row here is quarantined, so no row says so again.
    expect(view.container.querySelectorAll('[data-memory]')).toHaveLength(2);
    expect(view.container.querySelector('[data-quarantined]')).toBeNull();
    expect(
      view.getByRole('link', { name: MEMORY_COPY.quarantinedView.backLabel }).textContent,
    ).toContain(MEMORY_COPY.quarantinedView.back);
    // The way back has the focus, and the row that led here is not in this view.
    await waitFor(() =>
      expect(document.activeElement?.hasAttribute('data-memory-view-back')).toBe(true),
    );
    const request = served
      .callsTo('bureau.memory.list')
      .find((call) => call.params['state'] === 'quarantined' && call.params['limit'] === 20);
    expect(request?.params).toMatchObject({ agentId: 'assistant', state: 'quarantined' });

    await fireEvent.click(view.getByRole('link', { name: MEMORY_COPY.quarantinedView.backLabel }));
    await view.findByText(AISLE.content);
    expect(router.search.get('view')).toBeNull();
    expect(view.queryByText(HELD.content)).toBeNull();
  });

  test('draws no row when nothing is quarantined', async () => {
    quarantinedServer([]);
    const empty = open();
    await empty.findByText(AISLE.content);
    expect(empty.queryByRole('link', { name: MEMORY_COPY.quarantinedView.title })).toBeNull();
  });

  test('draws no row when viewing the quarantined is refused', async () => {
    bureau({
      'bureau.memory.list': listing((params) => {
        if (params['state'] === 'quarantined') throw new StubFault('Forbidden', 403, 'No scope.');
        return { memories: [AISLE, WINDOW], nextOffset: null };
      }),
    });
    const refused = open();
    await refused.findByText(AISLE.content);
    expect(refused.queryByRole('link', { name: MEMORY_COPY.quarantinedView.title })).toBeNull();
  });

  describe('the Quarantined memories entry is the list’s footer, not one of its rows', () => {
    /** The entry's link, or `null`. */
    const entryLink = (view: ReturnType<typeof open>) =>
      view.container.querySelector<HTMLAnchorElement>('[data-memory-quarantined-entry] a[href]');

    test('shows below the first-use empty state when nothing is in use and one memory is quarantined', async () => {
      bureau({
        'bureau.memory.list': listing((params) => ({
          memories: params['state'] === 'quarantined' ? [HELD] : [],
          nextOffset: null,
        })),
      });
      const view = open();

      await view.findByText(MEMORY_COPY.nothing.title);
      expect(view.getByRole('button', { name: MEMORY_COPY.add.action })).not.toBeNull();
      const entry = await waitFor(() => {
        const link = entryLink(view);
        expect(link === null).toBe(false);
        return link!;
      });
      const empty = view.getByText(MEMORY_COPY.nothing.title);
      expect(empty.compareDocumentPosition(entry) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    });

    test('shows below “No memory matches” and Show all memories for a search with no match', async () => {
      quarantinedServer();
      const view = open();
      await view.findByText(AISLE.content);

      await fireEvent.input(view.getByRole('searchbox', { name: MEMORY_COPY.searchLabel }), {
        target: { value: 'zzz' },
      });

      await view.findByText(MEMORY_COPY.noMatch.title('zzz'));
      expect(view.getByRole('button', { name: MEMORY_COPY.clearMatch })).not.toBeNull();
      expect(entryLink(view) === null).toBe(false);
    });

    test('is a link in the tab order, not a selectable row, and J and K never land on it', async () => {
      quarantinedServer();
      const view = open();
      await view.findByText(AISLE.content);
      const link = await waitFor(() => {
        const found = entryLink(view);
        expect(found === null).toBe(false);
        return found!;
      });

      expect(link.tabIndex).toBeGreaterThanOrEqual(0);
      expect(link.closest('li[data-cinder-list-detail-key]')).toBeNull();
      expect(link.closest('[data-memory]')).toBeNull();
      // J walks the rows and stops at the last: the entry is never the cursor.
      const first = view.container.querySelector<HTMLElement>(
        '[data-memory] button, button[data-memory]',
      );
      first?.focus();
      for (let step = 0; step < 6; step += 1) {
        await fireEvent.keyDown(document.activeElement ?? document.body, { key: 'j' });
      }
      expect(document.activeElement?.closest('[data-memory-quarantined-entry]') ?? null).toBeNull();
      // Enter on it opens no memory, and following the link is what opens the view.
      await fireEvent.keyDown(link, { key: 'Enter' });
      expect(router.search.get('selected')).toBeNull();
      expect(router.search.get('view')).toBeNull();
      await fireEvent.click(link);
      await view.findByText(HELD.content);
      expect(router.search.get('view')).toBe('quarantined');
    });
  });

  test('names the two Back controls for what they are, and the detail’s Back inside the view', async () => {
    // ListDetail measures its own width, and happy-dom has no layout, so it is given a phone's.
    const restoreMeasure = stubPrototypeMethod(
      HTMLElement.prototype,
      'getBoundingClientRect',
      () =>
        ({
          width: 500,
          height: 800,
          x: 0,
          y: 0,
          top: 0,
          left: 0,
          right: 500,
          bottom: 800,
        }) as DOMRect,
    );
    try {
      quarantinedServer();
      const inView = open(`${QUARANTINED_PATH}&selected=${HELD.id}`);
      await inView.findByRole('button', { name: MEMORY_COPY.quarantinedView.detailBackLabel });
      expect(inView.queryByRole('button', { name: MEMORY_COPY.backToList })).toBeNull();
      cleanup();
      stub?.restore();

      quarantinedServer();
      const ordinary = open(`/agents/assistant/memory?selected=${AISLE.id}`);
      await ordinary.findByRole('button', { name: MEMORY_COPY.backToList });
      expect(
        ordinary.queryByRole('button', { name: MEMORY_COPY.quarantinedView.detailBackLabel }),
      ).toBeNull();
    } finally {
      restoreMeasure();
    }
    expect(MEMORY_COPY.quarantinedView.backLabel).toBe('Back to Memory');
    expect(MEMORY_COPY.quarantinedView.backLabel).toContain(MEMORY_COPY.quarantinedView.back);
    expect(MEMORY_COPY.quarantinedView.detailBackLabel).toBe('Back to quarantined memories');
  });

  test('says when nothing is quarantined in the view itself, with its way back', async () => {
    quarantinedServer([]);
    const view = open(QUARANTINED_PATH);

    await view.findByText(MEMORY_COPY.quarantinedView.empty.title);
    // The header's Back, and the empty view's own action, both go back to the memories.
    const backs = view.getAllByRole('link', { name: MEMORY_COPY.quarantinedView.backLabel });
    expect(backs).toHaveLength(2);
    expect(backs.map((back) => back.textContent?.trim()).toSorted()).toEqual(
      [MEMORY_COPY.quarantinedView.back, MEMORY_COPY.quarantinedView.empty.back].toSorted(),
    );
    // Nothing is listed and nothing narrows it, so there is nothing to search or filter.
    expect(view.queryByRole('searchbox', { name: MEMORY_COPY.searchLabel })).toBeNull();
    expect(view.queryByLabelText(MEMORY_COPY.filter.kindLabel)).toBeNull();
    expect(view.queryByLabelText(MEMORY_COPY.filter.writerLabel)).toBeNull();
    const actionBack = backs.find(
      (back) => back.textContent?.trim() === MEMORY_COPY.quarantinedView.empty.back,
    );
    await fireEvent.click(actionBack!);
    await view.findByText(AISLE.content);
    expect(router.search.get('view')).toBeNull();
  });

  test('says viewing them takes the permission releasing them does, rather than an empty list', async () => {
    bureau({
      'bureau.memory.list': listing((params) => {
        if (params['state'] === 'quarantined') throw new StubFault('Forbidden', 403, 'No scope.');
        return { memories: [AISLE, WINDOW], nextOffset: null };
      }),
    });
    const view = open(QUARANTINED_PATH);

    await view.findByText(MEMORY_COPY.quarantinedView.forbiddenTitle);
    expect(view.container.textContent).toContain(MEMORY_COPY.govern.refusal.forbidden.description);
    expect(MEMORY_COPY.govern.refusal.forbidden.description).toContain('viewing quarantined');
    expect(view.queryByText(MEMORY_COPY.quarantinedView.empty.title)).toBeNull();
  });

  test('reopens a quarantined memory after a reload of its address, and Back keeps the view', async () => {
    quarantinedServer();
    const view = open(`${QUARANTINED_PATH}&selected=${HELD.id}`);

    const detail = await view.findByRole('region', { name: MEMORY_COPY.detail.heading });
    await waitFor(() => expect(detail.querySelector('[data-memory-quarantined]')).not.toBeNull());
    expect(detail.textContent).toContain(HELD.content);
    expect(view.queryByText(MEMORY_COPY.detail.notFound.title)).toBeNull();
    expect(router.search.get('view')).toBe('quarantined');
    expect(router.search.get('selected')).toBe(HELD.id);
  });

  test('says a sentence that is true for an id the view does not hold: not quarantined', async () => {
    quarantinedServer([OWN]);
    const view = open(`${QUARANTINED_PATH}&selected=${AISLE.id}`);

    await view.findByText(MEMORY_COPY.quarantinedView.notHere.absent);
    expect(view.queryByText(MEMORY_COPY.quarantinedView.notHere.unread)).toBeNull();
  });

  test('says a sentence that is true for an id the view has not read yet', async () => {
    bureau({
      'bureau.memory.list': listing((params) => ({
        memories: params['state'] === 'quarantined' ? [OWN] : [AISLE, WINDOW],
        nextOffset: params['state'] === 'quarantined' && params['limit'] === 20 ? 20 : null,
      })),
    });
    const view = open(`${QUARANTINED_PATH}&selected=${HELD.id}`);

    await view.findByText(MEMORY_COPY.quarantinedView.notHere.unread);
    expect(view.queryByText(MEMORY_COPY.quarantinedView.notHere.absent)).toBeNull();
  });

  test('says in the ordinary view that a quarantined memory opens from the quarantined ones', async () => {
    quarantinedServer([HELD], {
      // `get` does not serve a quarantined memory.
      'bureau.memory.get': () => {
        throw new StubFault('NotFound', 404, 'No memory.');
      },
    });
    const view = open(`/agents/assistant/memory?selected=${HELD.id}`);

    await view.findByText(MEMORY_COPY.detail.notFound.title);
    expect(view.container.textContent).toContain(
      'A quarantined memory opens from Quarantined memories.',
    );
  });

  test('says the list is not complete while quarantined pages are unread, and never that nothing matches', async () => {
    bureau({
      'bureau.memory.list': listing((params) => ({
        memories: params['state'] === 'quarantined' ? [OWN] : [AISLE, WINDOW],
        nextOffset: params['state'] === 'quarantined' && params['limit'] === 20 ? 20 : null,
      })),
    });
    const view = open(QUARANTINED_PATH);
    await view.findByText(OWN.content);

    // A search that the pages read hold no word of: the note still says more pages are unread.
    await fireEvent.input(view.getByRole('searchbox', { name: MEMORY_COPY.searchLabel }), {
      target: { value: 'zzz' },
    });
    const note = await view.findByTestId('memory-kind-note');
    expect(note.textContent).toBe(MEMORY_COPY.filter.note(0, 1, true));
    expect(note.textContent).toContain('Load more to look further.');
    expect(view.queryByText(MEMORY_COPY.noFiltered.title)).toBeNull();
    expect(view.getByRole('button', { name: MEMORY_COPY.loadMore })).not.toBeNull();

    // A filter says the same, from the quarantined list's own paging and not the ordinary list's.
    await fireEvent.input(view.getByRole('searchbox', { name: MEMORY_COPY.searchLabel }), {
      target: { value: '' },
    });
    await fireEvent.change(view.getByLabelText(MEMORY_COPY.filter.kindLabel), {
      target: { value: 'how-to' },
    });
    const filterNote = await view.findByTestId('memory-kind-note');
    expect(filterNote.textContent).toBe(MEMORY_COPY.filter.note(0, 1, true));
  });

  test('narrows the quarantined view by a search and says so when every page is read', async () => {
    quarantinedServer();
    const view = open(QUARANTINED_PATH);
    await view.findByText(HELD.content);

    await fireEvent.input(view.getByRole('searchbox', { name: MEMORY_COPY.searchLabel }), {
      target: { value: 'lisbon' },
    });

    await waitFor(() => expect(view.queryByText(HELD.content)?.outerHTML ?? null).toBeNull());
    // The word searched for is marked, so the text is read whole.
    expect(view.container.querySelector('[data-memory="memory-own"]')?.textContent).toContain(
      OWN.content,
    );
    const searchNote = await view.findByTestId('memory-kind-note');
    expect(searchNote.textContent).toBe(MEMORY_COPY.filter.note(1, 2, false));
  });

  test('clearing the filters stays in the quarantined view', async () => {
    quarantinedServer();
    const view = open(QUARANTINED_PATH);
    await view.findByText(HELD.content);
    await fireEvent.input(view.getByRole('searchbox', { name: MEMORY_COPY.searchLabel }), {
      target: { value: 'zzz' },
    });

    await fireEvent.click(await view.findByRole('button', { name: MEMORY_COPY.clearMatch }));

    await view.findByText(HELD.content);
    expect(router.search.get('view')).toBe('quarantined');
    expect(view.queryByText(AISLE.content)).toBeNull();
  });

  test('shows why a memory was quarantined, in plain words, under a real heading, with one action', async () => {
    quarantinedServer();
    const { detail } = await inspecting(HELD.content);

    expect(
      within(detail).getByRole('heading', { name: MEMORY_COPY.govern.release.detail.heading }),
    ).not.toBeNull();
    expect(detail.textContent).toContain(
      MEMORY_COPY.govern.release.detail.how.admission(
        MEMORY_COPY.govern.release.detail.detectors['memory-poisoning'],
        MEMORY_COPY.govern.release.detail.categories['memory-poisoning'],
      ),
    );
    // The held text is labelled, set in a muted note, and drawn as text.
    const flagged = within(detail).getByRole('note', {
      name: MEMORY_COPY.govern.release.detail.flaggedText,
    });
    expect(flagged.textContent).toContain(HELD.content);
    expect(detail.querySelector('h2[data-memory-text]')).toBeNull();
    // No identifier is quoted on screen.
    expect(detail.textContent).not.toContain('“memory-poisoning”');
    const release = within(detail).getByRole('button', {
      name: MEMORY_COPY.govern.release.action,
    });
    expect(release.closest('details')).toBeNull();
    expect(
      within(detail).queryByRole('button', { name: MEMORY_COPY.govern.share.action }),
    ).toBeNull();
    expect(MEMORY_COPY.govern.release.action).not.toBe(MEMORY_COPY.govern.hold.release);
  });

  test('drops the Quarantined row when the ledger does not explain the memory', async () => {
    quarantinedServer([{ ...HELD, quarantine: undefined }]);
    const { detail } = await inspecting(HELD.content);

    expect(within(detail).queryByText(MEMORY_COPY.govern.release.detail.quarantinedRow)).toBeNull();
    expect(within(detail).getAllByText(MEMORY_COPY.govern.release.detail.how.unknown)).toHaveLength(
      1,
    );
  });

  test('says an owner quarantined it when the owner did', async () => {
    quarantinedServer();
    const { detail } = await inspecting(OWN.content);

    expect(detail.textContent).toContain(MEMORY_COPY.govern.release.detail.how.owner);
  });

  test('releases that memory, shows progress on the action, and refuses a second press', async () => {
    let finish: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const served = quarantinedServer([HELD], {
      'bureau.memory.quarantine.release': async (params) => {
        await gate;
        return { id: params['id'], changed: true };
      },
    });
    const { view, detail } = await inspecting(HELD.content);
    const release = within(detail).getByRole('button', { name: MEMORY_COPY.govern.release.action });

    release.focus();
    await fireEvent.click(release);
    await waitFor(() => expect(release.getAttribute('aria-busy')).toBe('true'));
    // Cinder's loading contract: busy, never unavailable, so the focus stays on it.
    expect(release.hasAttribute('disabled')).toBe(false);
    expect(release.hasAttribute('aria-disabled')).toBe(false);
    expect(document.activeElement === release).toBe(true);
    await fireEvent.click(release);
    finish();

    await view.findByText(MEMORY_COPY.govern.release.outcome.done.title(excerpt(HELD.content)));
    expect(served.callsTo('bureau.memory.quarantine.release')).toHaveLength(1);
    expect(served.callsTo('bureau.memory.quarantine.release')[0]?.params).toEqual({
      agentId: 'assistant',
      id: HELD.id,
    });
    expect(document.querySelector('.cinder-toast')).toBeNull();
  });

  test('moves a released memory out of the quarantined list and into the normal one', async () => {
    let released = false;
    bureau({
      'bureau.memory.list': listing((params) => ({
        memories:
          params['state'] === 'quarantined'
            ? released
              ? []
              : [HELD]
            : released
              ? [AISLE, { ...HELD, quarantine: undefined }]
              : [AISLE],
        nextOffset: null,
      })),
      'bureau.memory.quarantine.release': (params) => {
        released = true;
        return { id: params['id'], changed: true };
      },
    });
    const { view, detail } = await inspecting(HELD.content);

    await fireEvent.click(
      within(detail).getByRole('button', { name: MEMORY_COPY.govern.release.action }),
    );

    await view.findByText(MEMORY_COPY.quarantinedView.empty.title);
    expect(view.queryByText(HELD.content)).toBeNull();
    await fireEvent.click(
      view.getAllByRole('link', { name: MEMORY_COPY.quarantinedView.backLabel })[0]!,
    );
    await view.findByText(HELD.content);
  });

  test('moves the focus to the next quarantined memory after a release, and to the notice when none is left', async () => {
    let released = false;
    bureau({
      'bureau.memory.list': listing((params) => ({
        memories: params['state'] === 'quarantined' ? (released ? [OWN] : [HELD, OWN]) : [AISLE],
        nextOffset: null,
      })),
      'bureau.memory.quarantine.release': (params) => {
        released = true;
        return { id: params['id'], changed: true };
      },
    });
    const { view, detail } = await inspecting(HELD.content);

    await fireEvent.click(
      within(detail).getByRole('button', { name: MEMORY_COPY.govern.release.action }),
    );

    // The next quarantined memory opens, and its row has the focus: the detail that held it is gone.
    await waitFor(() => expect(router.search.get('selected')).toBe(OWN.id));
    await waitFor(() =>
      expect(document.activeElement?.closest('[data-memory]')?.getAttribute('data-memory')).toBe(
        OWN.id,
      ),
    );
    expect(document.activeElement === document.body).toBe(false);
    await waitFor(() => expect(view.queryByText(HELD.content)?.outerHTML ?? null).toBeNull());
  });

  test('moves the focus to the outcome notice when the last quarantined memory is released', async () => {
    let released = false;
    bureau({
      'bureau.memory.list': listing((params) => ({
        memories: params['state'] === 'quarantined' ? (released ? [] : [HELD]) : [AISLE],
        nextOffset: null,
      })),
      'bureau.memory.quarantine.release': (params) => {
        released = true;
        return { id: params['id'], changed: true };
      },
    });
    const { view, detail } = await inspecting(HELD.content);

    await fireEvent.click(
      within(detail).getByRole('button', { name: MEMORY_COPY.govern.release.action }),
    );

    const outcome = await view.findByText(
      MEMORY_COPY.govern.release.outcome.done.title(excerpt(HELD.content)),
    );
    // A boolean, not the element: a failed match would print the whole page, which takes seconds.
    await waitFor(() => expect(document.activeElement === outcome).toBe(true));
    expect(router.search.get('selected')).toBeNull();
  });

  test('says when it was already in use, from a release that changed nothing', async () => {
    quarantinedServer([HELD], {
      'bureau.memory.quarantine.release': (params) => ({ id: params['id'], changed: false }),
    });
    const { view, detail } = await inspecting(HELD.content);

    await fireEvent.click(
      within(detail).getByRole('button', { name: MEMORY_COPY.govern.release.action }),
    );

    await view.findByText(MEMORY_COPY.govern.release.outcome.already.title(excerpt(HELD.content)));
  });

  for (const reason of [
    'verification-failed',
    'derived-record',
    'deletion-pending',
    'superseded',
    'tampered',
  ] as const) {
    test(`shows a release refused as ${reason} in the details, with its own title and description`, async () => {
      quarantinedServer([HELD], {
        'bureau.memory.quarantine.release': () => {
          throw new StubFault('Unprocessable', 422, 'free text from the server', {
            reason: `memory-${reason}`,
          });
        },
      });
      const { view, detail } = await inspecting(HELD.content);

      await fireEvent.click(
        within(detail).getByRole('button', { name: MEMORY_COPY.govern.release.action }),
      );

      const words = MEMORY_COPY.govern.release.refusal[reason];
      await within(detail).findByText(words.title);
      expect(detail.textContent).toContain(words.description);
      expect(detail.querySelector(`[data-release-refusal="${reason}"]`)).not.toBeNull();
      // Said here, where Release was pressed, and not in the page's own notice.
      expect(view.queryByText(MEMORY_COPY.govern.failed)).toBeNull();
      expect(view.container.textContent).not.toContain('free text from the server');
      // The memory is still quarantined and still open, and Release can be pressed again.
      expect(
        within(detail)
          .getByRole('button', { name: MEMORY_COPY.govern.release.action })
          .hasAttribute('disabled'),
      ).toBe(false);
    });
  }

  test('words a release refused for want of bureau.memory:govern in the details', async () => {
    quarantinedServer([HELD], {
      'bureau.memory.quarantine.release': () => {
        throw new StubFault('Forbidden', 403, 'The server’s own words.');
      },
    });
    const { detail } = await inspecting(HELD.content);

    await fireEvent.click(
      within(detail).getByRole('button', { name: MEMORY_COPY.govern.release.action }),
    );

    await within(detail).findByText(MEMORY_COPY.govern.refusal.forbidden.title);
    expect(detail.textContent).toContain(MEMORY_COPY.govern.refusal.forbidden.description);
    expect(MEMORY_COPY.govern.refusal.forbidden.description).toContain('releasing one');
    expect(detail.textContent).not.toContain('The server’s own words.');
  });

  test('offers Forget on a quarantined memory, which is what a flagged one is left to', async () => {
    quarantinedServer([HELD], {
      'bureau.memory.forget': () => ({
        id: HELD.id,
        deletion: 'completed',
        receipt: { ...RECEIPT, open: false },
      }),
    });
    const { detail } = await inspecting(HELD.content);

    expect(
      within(detail).getByRole('button', { name: MEMORY_COPY.forget.iconLabel }),
    ).not.toBeNull();
    // The copy names the button the way its accessible label does.
    for (const reason of ['verification-failed', 'tampered'] as const) {
      expect(MEMORY_COPY.govern.release.refusal[reason].description).toContain(
        MEMORY_COPY.forget.iconLabel,
      );
    }
    expect(MEMORY_COPY.govern.release.refusal['derived-record'].description).not.toContain(
      'It stays quarantined',
    );
  });
});

describe('exporting the memories', () => {
  const HISTORY = [
    {
      id: 'memory-original',
      content: 'The user prefers the middle seat.',
      kind: 'fact',
      writer: 'agent',
      trust: 'untrusted',
      writtenAt: '2026-10-18T08:00:00.000Z',
      correctedAt: '2026-10-19T08:00:00.000Z',
    },
  ];
  const EXPORTED = [
    { ...AISLE, history: [] },
    { ...WINDOW, history: HISTORY },
  ];

  /** Runs `body` with the blob URLs a download makes held, so the saved file can be read. */
  async function downloading(body: (created: Blob[]) => Promise<void>) {
    const originalCreate = URL.createObjectURL;
    const originalRevoke = URL.revokeObjectURL;
    const created: Blob[] = [];
    URL.createObjectURL = mock((blob: Blob) => {
      created.push(blob);
      return 'blob:memories';
    });
    URL.revokeObjectURL = mock(() => {});
    try {
      await body(created);
    } finally {
      URL.createObjectURL = originalCreate;
      URL.revokeObjectURL = originalRevoke;
    }
  }

  test('saves one JSON file named by the server with each memory’s text, kind, writer, trust and history, and says so in a toast', async () => {
    const served = bureau({
      'bureau.memory.export': () => ({
        exportId: 'export-1',
        fileName: 'assistant-memories.json',
        memories: EXPORTED,
      }),
    });
    await downloading(async (created) => {
      const view = open();
      await view.findByText(AISLE.content);

      await fireEvent.click(view.getByRole('button', { name: MEMORY_COPY.govern.export.action }));

      expect(
        await view.findByText(MEMORY_COPY.govern.export.done(2, 'assistant-memories.json')),
      ).not.toBeNull();
      expect(MEMORY_COPY.govern.export.done(2, 'assistant-memories.json')).not.toContain(
        String.fromCodePoint(0xb7),
      );
      expect(served.callsTo('bureau.memory.export')[0]?.params).toEqual({ agentId: 'assistant' });
      expect(created).toHaveLength(1);
      const saved = JSON.parse(await created[0]!.text()) as Record<string, unknown>[];
      expect(saved).toEqual(EXPORTED);
      for (const memory of saved) {
        for (const key of ['content', 'kind', 'writer', 'trust', 'history']) {
          expect(Object.hasOwn(memory, key)).toBe(true);
        }
      }
    });
  });

  test('says the button is exporting while the export runs, and goes back once it is saved', async () => {
    let finish: (answer: unknown) => void = () => {};
    bureau({
      'bureau.memory.export': () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    });
    await downloading(async () => {
      const view = open();
      await view.findByText(AISLE.content);

      await fireEvent.click(view.getByRole('button', { name: MEMORY_COPY.govern.export.action }));

      const busy = await view.findByRole('button', { name: MEMORY_COPY.govern.export.exporting });
      expect(busy.hasAttribute('disabled')).toBe(true);
      finish({ exportId: null, fileName: 'assistant-memories.json', memories: EXPORTED });
      await view.findByRole('button', { name: MEMORY_COPY.govern.export.action });
    });
  });

  test('keeps a dismissible export failure with a retry for the same agent', async () => {
    let attempts = 0;
    const served = bureau({
      'bureau.memory.export': () => {
        attempts += 1;
        if (attempts === 1) throw new StubFault('EngineFailure', 503, 'Export unavailable.');
        return { exportId: 'retried', fileName: 'assistant-memories.json', memories: EXPORTED };
      },
    });
    const words = MEMORY_COPY.govern.export;
    await downloading(async (created) => {
      const view = open();
      await view.findByText(AISLE.content);
      await fireEvent.click(view.getByRole('button', { name: words.action }));

      const failure = await view.findByText(words.failed);
      const toast = failure.closest<HTMLElement>('[data-cinder-toast-id]');
      expect(toast?.getAttribute('data-cinder-variant')).toBe('danger');
      if (toast === null) throw new Error('Expected the failure inside a toast');
      expect(within(toast).getByRole('button', { name: `Dismiss: ${words.failed}` })).toBeVisible();
      expect(created).toHaveLength(0);
      await fireEvent.click(within(toast).getByRole('button', { name: words.retry }));

      await view.findByText(words.done(2, 'assistant-memories.json'));
      expect(served.callsTo('bureau.memory.export').map((call) => call.params)).toEqual([
        { agentId: 'assistant' },
        { agentId: 'assistant' },
      ]);
      expect(created).toHaveLength(1);
    });
  });
});

describe('a fault the list or search met', () => {
  const broke = () => new StubFault('EngineFailure', 500, 'The server broke.');

  test('says a failed Load more, and keeps the memories already read', async () => {
    bureau({
      'bureau.memory.list': (params) => {
        if (params['offset'] === 0) return { memories: [AISLE], nextOffset: 1 };
        throw broke();
      },
    });
    const view = open();
    await view.findByText(AISLE.content);

    await fireEvent.click(view.getByRole('button', { name: MEMORY_COPY.loadMore }));

    const banner = await view.findByTestId('agent-tab-stale');
    expect(view.queryByText(AISLE.content)).not.toBeNull();
    expect(
      within(banner).getByRole('button', { name: MEMORY_COPY.refreshFailed.retry }),
    ).toBeVisible();
  });

  test('says a refetch that failed after a change, while the memories read before stay listed', async () => {
    let reads = 0;
    bureau({
      'bureau.memory.list': () => {
        reads += 1;
        if (reads > 1) throw broke();
        return { memories: [AISLE, WINDOW], nextOffset: null };
      },
      'bureau.memory.hold': (params) => ({ id: params['id'], changed: true, legalHold: 'held' }),
      'bureau.memory.hold.release': (params) => ({
        id: params['id'],
        changed: true,
        legalHold: 'released',
      }),
    });
    const view = open();
    const detail = await openDetails(view, AISLE.content);
    await fireEvent.click(
      within(detail).getByRole('button', { name: MEMORY_COPY.govern.hold.place }),
    );
    await view.findByText(MEMORY_COPY.govern.hold.outcome.placed.title);
    expect(view.queryByTestId('agent-tab-stale')).toBeNull();

    await fireEvent.click(
      within(detail).getByRole('button', { name: MEMORY_COPY.govern.hold.release }),
    );

    const banner = await view.findByTestId('agent-tab-stale');
    expect(banner.textContent).toContain(MEMORY_COPY.refreshFailed.title);
    expect(banner.textContent).toContain('Showing the list as of');
    expect(banner.textContent).toContain('Retrying in 8 s.');
    expect(banner.textContent).toContain(MEMORY_COPY.refreshFailed.consequence);
    expect(
      within(banner).getByRole('button', { name: MEMORY_COPY.refreshFailed.retry }),
    ).not.toBeNull();
    expect(view.queryByText(WINDOW.content)).not.toBeNull();
  });

  test('says a failed search while a memory is open, and does not read the open memory as a result', async () => {
    bureau({
      'bureau.memory.search': () => {
        throw broke();
      },
    });
    const view = open();
    await openDetails(view, AISLE.content);

    await fireEvent.input(view.getByLabelText(MEMORY_COPY.searchLabel), {
      target: { value: 'seats' },
    });

    await view.findByTestId('agent-tab-stale');
    // The open memory still leads the list, and says it is not one of its results.
    expect(rowOf(view, AISLE.id).textContent).toContain(MEMORY_COPY.pinnedNote);
    expect(view.queryByText(MEMORY_COPY.noMatch.title('seats'))).toBeNull();
  });

  test('says a search is loading while a memory is open, rather than listing the open memory alone', async () => {
    bureau({ 'bureau.memory.search': () => new Promise(() => {}) });
    const view = open();
    await openDetails(view, AISLE.content);

    await fireEvent.input(view.getByLabelText(MEMORY_COPY.searchLabel), {
      target: { value: 'seats' },
    });

    const list = view.getByRole('region', { name: MEMORY_COPY.listLabel });
    await waitFor(() =>
      expect(within(list).queryByRole('status', { name: MEMORY_COPY.loading })).not.toBeNull(),
    );
    expect(rowOf(view, AISLE.id).textContent).toContain(MEMORY_COPY.pinnedNote);
  });

  test('keeps Memory live through a delayed first list read, cancels its stale result, and can recover', async () => {
    jest.useFakeTimers();
    let resolveFirstList: ((value: { memories: unknown[]; nextOffset: null }) => void) | undefined;
    let reads = 0;
    bureau({
      'bureau.memory.list': () => {
        reads += 1;
        if (reads === 1) {
          return new Promise((resolve) => {
            resolveFirstList = resolve;
          });
        }
        return { memories: [AISLE], nextOffset: null };
      },
    });
    const view = open();
    const list = view.getByRole('region', { name: MEMORY_COPY.listLabel });
    const detail = view.getByRole('region', { name: MEMORY_COPY.detail.heading });

    // The page frame and Memory controls stay mounted, and a fast list read draws no indicator.
    expect(
      view.getByRole('heading', { name: MEMORY_COPY.heading.title(AGENT_NAME) }),
    ).not.toBeNull();
    expect(list.querySelector('.cinder-skeleton-row')).toBeNull();
    jest.advanceTimersByTime(300);
    flushSync();
    expect(list.querySelectorAll('.cinder-skeleton-row')).toHaveLength(5);
    expect(detail.querySelector('.cinder-list-detail__loading-detail')).not.toBeNull();
    expect(list.querySelector('[role="status"]')?.textContent).toContain(MEMORY_COPY.loading);

    jest.advanceTimersByTime(9_700);
    flushSync();
    expect(view.queryByRole('button', { name: 'Cancel' })).not.toBeNull();
    await fireEvent.click(view.getByRole('button', { name: 'Cancel' }));
    flushSync();

    // A result from the abandoned read cannot turn the tab into a false empty state.
    resolveFirstList?.({ memories: [], nextOffset: null });
    await tick();
    expect(
      view.getByRole('heading', { level: 2, name: MEMORY_COPY.listFailedTitle }),
    ).not.toBeNull();
    expect(view.queryByText(MEMORY_COPY.nothing.title)).toBeNull();

    await fireEvent.click(view.getByRole('button', { name: RETRY_LABEL }));
    expect(await view.findByText(AISLE.content)).not.toBeNull();
  });

  test('says no memory matches while a memory is open, and does not count the open memory as a match', async () => {
    bureau({ 'bureau.memory.search': () => ({ hits: [{ memory: WINDOW, score: 0.2 }] }) });
    const view = open();
    await openDetails(view, AISLE.content);

    await fireEvent.input(view.getByLabelText(MEMORY_COPY.searchLabel), {
      target: { value: 'zebra' },
    });

    await view.findByText(MEMORY_COPY.noMatch.title('zebra'), { selector: 'h2' });
    expect(rowOf(view, AISLE.id).textContent).toContain(MEMORY_COPY.pinnedNote);
    expect(rowOf(view, AISLE.id).textContent).not.toContain(MEMORY_COPY.relevance);
    expect(view.queryByTestId('memory-match-count')).toBeNull();
  });

  test('says no loaded memory matches the filters, not that nothing matches, when a filter hides the search hits', async () => {
    bureau({
      'bureau.memory.search': () => ({
        hits: [
          { memory: AISLE, score: 0.5 },
          { memory: WINDOW, score: 0.4 },
        ],
      }),
    });
    const view = open();
    await view.findByText(AISLE.content);

    await fireEvent.input(view.getByLabelText(MEMORY_COPY.searchLabel), {
      target: { value: 'seats' },
    });
    await view.findByTestId('memory-match-count');
    await fireEvent.change(view.getByLabelText(MEMORY_COPY.filter.kindLabel), {
      target: { value: 'how-to' },
    });

    await view.findByText(MEMORY_COPY.noFiltered.title, { selector: 'h2' });
    expect(view.queryByText(MEMORY_COPY.noMatch.title('seats'))).toBeNull();
    expect(textOf(view.getByTestId('memory-match-count'))).toContain('2');
  });
});

describe('a correction that was refused', () => {
  const CORRECTION = 'The user prefers the exit row.';

  test('is reported on the page with the text that was sent when the person moved on, and can be edited again', async () => {
    let refuse: (error: unknown) => void = () => {};
    const served = bureau({
      'bureau.memory.correct': () =>
        new Promise((_resolve, reject) => {
          refuse = reject;
        }),
    });
    const view = open();
    const detail = await openDetails(view, AISLE.content);
    await fireEvent.click(
      within(detail).getByRole('button', { name: MEMORY_COPY.correct.iconLabel }),
    );
    await fireEvent.input(within(detail).getByLabelText(MEMORY_COPY.correct.edit.label), {
      target: { value: CORRECTION },
    });
    await fireEvent.click(
      within(detail).getByRole('button', { name: MEMORY_COPY.correct.edit.submit }),
    );
    await waitFor(() => expect(served.callsTo('bureau.memory.correct')).toHaveLength(1));
    // The person moves on to another memory while the correction is being saved.
    await fireEvent.click(rowOf(view, WINDOW.id));
    await waitFor(() => expect(router.search.get('selected')).toBe(WINDOW.id));
    await waitFor(() =>
      expect(
        view.container.querySelector(`[data-memory-detail="${AISLE.id}"]`)?.outerHTML ?? null,
      ).toBeNull(),
    );

    refuse(new StubFault('Unprocessable', 422, 'No.', { reason: 'memory-successor-not-admitted' }));

    await view.findByText(MEMORY_COPY.correct.notSaved.title);
    expect(view.container.textContent).toContain(
      MEMORY_COPY.correct.refusal['successor-not-admitted'].title,
    );
    expect(textOf(view.container.querySelector('[data-correction-draft]'))).toBe(CORRECTION);
    expect(router.search.get('selected')).toBe(WINDOW.id);

    await fireEvent.click(
      view.getByRole('button', { name: MEMORY_COPY.correct.notSaved.editAgain }),
    );

    expect(router.search.get('selected')).toBe(AISLE.id);
    await waitFor(() =>
      expect(
        (view.getByLabelText(MEMORY_COPY.correct.edit.label) as HTMLTextAreaElement).value,
      ).toBe(CORRECTION),
    );
    expect(view.queryByText(MEMORY_COPY.correct.notSaved.title)).toBeNull();
  });

  test('is said at the form, with the typed text kept, when the person stayed: not as a banner', async () => {
    bureau({
      'bureau.memory.correct': () => {
        throw new StubFault('EngineFailure', 500, 'The server broke.');
      },
    });
    const view = open();
    const detail = await openDetails(view, AISLE.content);
    await fireEvent.click(
      within(detail).getByRole('button', { name: MEMORY_COPY.correct.iconLabel }),
    );
    const field = within(detail).getByLabelText<HTMLTextAreaElement>(
      MEMORY_COPY.correct.edit.label,
    );
    await fireEvent.input(field, { target: { value: CORRECTION } });

    await fireEvent.click(
      within(detail).getByRole('button', { name: MEMORY_COPY.correct.edit.submit }),
    );

    // The reason is in the form, above its buttons, and nothing is reported over the list.
    const reason = await within(detail).findByText(MEMORY_COPY.add.stillHere.server(500));
    expect(textOf(detail)).toContain(MEMORY_COPY.correct.refusal.other.title);
    expect(field.value).toBe(CORRECTION);
    expect(detail.querySelector('form')?.contains(reason)).toBe(true);
    expect(view.container.querySelector('[data-correction-draft]')).toBeNull();
    expect(view.queryByRole('button', { name: MEMORY_COPY.correct.notSaved.editAgain })).toBeNull();
    // Cancel and a primary Try again, which sends the same text again.
    expect(
      within(detail).getByRole('button', { name: MEMORY_COPY.correct.edit.cancel }),
    ).not.toBeNull();
    expect(
      within(detail).getByRole('button', { name: MEMORY_COPY.correct.edit.retry }),
    ).not.toBeNull();
  });

  test('is worded for a refusal the server named, in the form, and goes when the person cancels', async () => {
    bureau({
      'bureau.memory.correct': () => {
        throw new StubFault('Conflict', 409, 'Superseded.', { reason: 'memory-superseded' });
      },
    });
    const view = open();
    const detail = await openDetails(view, AISLE.content);
    await fireEvent.click(
      within(detail).getByRole('button', { name: MEMORY_COPY.correct.iconLabel }),
    );
    await fireEvent.input(within(detail).getByLabelText(MEMORY_COPY.correct.edit.label), {
      target: { value: CORRECTION },
    });
    await fireEvent.click(
      within(detail).getByRole('button', { name: MEMORY_COPY.correct.edit.submit }),
    );

    await within(detail).findByText(MEMORY_COPY.correct.refusal.superseded.title);
    await fireEvent.click(
      within(detail).getByRole('button', { name: MEMORY_COPY.correct.edit.cancel }),
    );

    expect(within(detail).queryByText(MEMORY_COPY.correct.refusal.superseded.title)).toBeNull();
    expect(textOf(detail.querySelector('[data-memory-text]'))).toBe(AISLE.content);
  });
});

describe('what a governance note claims', () => {
  test('says the ledger records a change that was made, and not one that changed nothing', async () => {
    bureau({
      'bureau.memory.hold': (params) => ({ id: params['id'], changed: true, legalHold: 'held' }),
      'bureau.memory.hold.release': (params) => ({
        id: params['id'],
        changed: false,
        legalHold: 'released',
      }),
    });
    const view = open();
    const detail = await openDetails(view, AISLE.content);

    await fireEvent.click(
      within(detail).getByRole('button', { name: MEMORY_COPY.govern.hold.place }),
    );
    await view.findByText(MEMORY_COPY.govern.hold.outcome.placed.title);
    expect(view.container.textContent).toContain(MEMORY_COPY.govern.recorded);

    await fireEvent.click(
      within(detail).getByRole('button', { name: MEMORY_COPY.govern.hold.release }),
    );
    await view.findByText(MEMORY_COPY.govern.hold.outcome.notHeld.title);
    expect(view.container.textContent).not.toContain(MEMORY_COPY.govern.recorded);
  });

  test('does not claim a ledger record for a share or a quarantine that changed nothing', async () => {
    bureau({
      'bureau.memory.share.revoke': (params) => ({
        id: params['id'],
        changed: false,
        granteeOwnerId: params['granteeOwnerId'],
        grantedBy: 'me',
      }),
      'bureau.memory.quarantine': (params) => ({ id: params['id'], changed: false, affected: 0 }),
    });
    const view = open();
    const detail = await openDetails(view, AISLE.content);
    await fireEvent.click(
      within(detail).getByRole('button', { name: MEMORY_COPY.govern.share.action }),
    );
    const share = await view.findByRole('dialog', { name: MEMORY_COPY.govern.share.dialog.title });
    await fireEvent.input(within(share).getByLabelText(MEMORY_COPY.govern.share.dialog.label), {
      target: { value: 'nobody' },
    });
    await fireEvent.click(
      within(share).getByRole('button', { name: MEMORY_COPY.govern.share.dialog.revoke }),
    );
    await view.findByText(MEMORY_COPY.govern.share.outcome.notShared.title);
    expect(view.container.textContent).not.toContain(MEMORY_COPY.govern.recorded);

    await fireEvent.click(
      within(detail).getByRole('button', { name: MEMORY_COPY.govern.quarantine.action }),
    );
    const quarantine = await view.findByRole('dialog', {
      name: MEMORY_COPY.govern.quarantine.dialog.title,
    });
    await fireEvent.input(
      within(quarantine).getByLabelText(MEMORY_COPY.govern.quarantine.dialog.reasonLabel),
      { target: { value: 'Again.' } },
    );
    await fireEvent.click(
      within(quarantine).getByRole('button', {
        name: MEMORY_COPY.govern.quarantine.dialog.confirm,
      }),
    );
    await view.findByText(
      MEMORY_COPY.govern.quarantine.outcome.already.title(excerpt(AISLE.content)),
    );
    expect(view.container.textContent).not.toContain(MEMORY_COPY.govern.recorded);
  });

  test('shows a refused share and a refused quarantine inside the open dialog, not behind it', async () => {
    bureau({
      'bureau.memory.share': () => {
        throw new StubFault('Unprocessable', 422, 'No.', { reason: 'memory-invalid-grantee' });
      },
      'bureau.memory.quarantine': () => {
        throw new StubFault('Forbidden', 403, 'No scope.');
      },
    });
    const view = open();
    const detail = await openDetails(view, AISLE.content);

    await fireEvent.click(
      within(detail).getByRole('button', { name: MEMORY_COPY.govern.share.action }),
    );
    const share = await view.findByRole('dialog', { name: MEMORY_COPY.govern.share.dialog.title });
    await fireEvent.input(within(share).getByLabelText(MEMORY_COPY.govern.share.dialog.label), {
      target: { value: 'me' },
    });
    await fireEvent.click(
      within(share).getByRole('button', { name: MEMORY_COPY.govern.share.dialog.submit }),
    );
    await within(share).findByText(MEMORY_COPY.govern.failed);
    expect(within(share).getByText(MEMORY_COPY.govern.refusal['invalid-grantee'].description));
    expect(view.getAllByText(MEMORY_COPY.govern.failed)).toHaveLength(1);
    await fireEvent.click(
      within(share).getByRole('button', { name: MEMORY_COPY.govern.share.dialog.cancel }),
    );

    await fireEvent.click(
      within(detail).getByRole('button', { name: MEMORY_COPY.govern.quarantine.action }),
    );
    const quarantine = await view.findByRole('dialog', {
      name: MEMORY_COPY.govern.quarantine.dialog.title,
    });
    // Asking again leaves the last refusal behind.
    expect(within(quarantine).queryByText(MEMORY_COPY.govern.failed)).toBeNull();
    await fireEvent.input(
      within(quarantine).getByLabelText(MEMORY_COPY.govern.quarantine.dialog.reasonLabel),
      { target: { value: 'Wrong.' } },
    );
    await fireEvent.click(
      within(quarantine).getByRole('button', {
        name: MEMORY_COPY.govern.quarantine.dialog.confirm,
      }),
    );
    await within(quarantine).findByText(MEMORY_COPY.govern.failed);
    expect(view.getAllByText(MEMORY_COPY.govern.failed)).toHaveLength(1);
  });
});

describe('the agent’s page', () => {
  test('has a Memory tab with its own address, which shows the memory under the agent’s header', async () => {
    bureau({ 'bureau.agents.list': () => ({ agents: [AGENT] }) });
    stub?.on('bureau.contexts.list', () => ({ contexts: [], nextOffset: null }));
    landAt('/agents/assistant');
    const { findByRole, findByText, getByTestId } = mount(AgentDetail);

    const tab = await findByRole('tab', { name: /^Memory/ });
    await fireEvent.click(tab);

    await waitFor(() => expect(router.pathname).toBe('/agents/assistant/memory'));
    expect(router.current.route?.view).toBe('agents');
    expect(router.current.params['agent']).toBe('assistant');
    // The memory list is the tab's body: the agent's header and its tab bar stay above it.
    expect(await findByText(AISLE.content)).not.toBeNull();
    expect(getByTestId('agent-header')).not.toBeNull();
    const awaited2545 = await findByRole('tab', { name: /^Memory/ });
    expect(awaited2545.getAttribute('aria-selected')).toBe('true');
  });
});
