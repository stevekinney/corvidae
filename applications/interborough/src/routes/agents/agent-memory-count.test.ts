/**
 * The Memory tab's count in an agent's tab bar (board PageMemory, row 45s): forgetting a memory
 * lowers it at once, though the Bureau is not asked until the Undo toast closes, and Undo, or a
 * forget that does not complete, restores it. Each memory is taken off once, whatever the list the
 * server answers meanwhile.
 */
import { cleanup, fireEvent, render, waitFor, within } from '@testing-library/svelte';
import { afterEach, describe, expect, test } from 'bun:test';

import { MEMORY_COPY } from '~/src/application/copy/memory.ts';
import { dismissToast } from '~/src/application/toast-host.svelte';
import {
  installBureauStub,
  readyAgent,
  StubFault,
  type BureauHandler,
  type BureauStub,
} from '~/src/lib/bureau-stub.test-support.ts';
import { createQueryClient, queryKeys } from '~/src/lib/query.ts';
import { AGENT, landAt } from '~/src/lib/route-component.test-support.ts';
import { router } from '~/src/lib/router.svelte.ts';
import AgentDetail from './agent-detail.svelte';
import MemoryToasts from './agent-memory-toasts.test-harness.svelte';

let stub: BureauStub | undefined;
afterEach(() => {
  cleanup();
  stub?.restore();
  stub = undefined;
});

const memory = (id: string, content: string) => ({
  id,
  content,
  memoryClass: 'semantic',
  kind: 'fact',
  source: 'operator',
  writer: 'person',
  trust: 'verified',
  createdAt: '2026-10-19T08:00:00.000Z',
  sessionId: null,
});
const AISLE = memory('memory-aisle', 'The user prefers aisle seats.');
const WINDOW = memory('memory-window', 'The user prefers window seats.');
const LISBON = memory('memory-lisbon', 'The user lives in Lisbon.');
const RECEIPT = { deletionId: 'deletion-1', awaitingHoldRelease: false, open: false, targets: [] };

/** The server for one test: an agent that remembers three things, unless a test says otherwise. */
function serve(answers: Record<string, BureauHandler> = {}) {
  let remembered = [AISLE, WINDOW, LISBON];
  stub = installBureauStub({
    'bureau.agents.list': () => ({ agents: [AGENT] }),
    'bureau.agents.definitions.get': () => readyAgent({ id: 'assistant' }),
    'bureau.contexts.list': () => ({ contexts: [], nextOffset: null }),
    'bureau.hooks.list': () => ({ hooks: [] }),
    'bureau.agents.versions.list': () => ({ versions: [] }),
    'bureau.memory.list': (params) => ({
      memories: params['state'] === 'quarantined' ? [] : remembered,
      nextOffset: null,
    }),
    'bureau.memory.get': (params) => ({
      memory: [AISLE, WINDOW, LISBON].find((entry) => entry.id === params['id']),
      lineage: { runId: null, corrects: null, correctedBy: null },
      history: [],
    }),
    'bureau.memory.forget': (params) => {
      remembered = remembered.filter((entry) => entry.id !== params['id']);
      return { id: params['id'], deletion: 'completed', receipt: RECEIPT };
    },
    ...answers,
  });
  return {
    served: stub,
    remember: (next: typeof remembered) => {
      remembered = next;
    },
  };
}

async function open() {
  landAt('/agents/assistant/memory');
  const client = createQueryClient();
  const view = render(MemoryToasts, {
    props: { page: AgentDetail, pageProps: {}, client },
  } as never);
  await waitFor(() => expect(count(view)).toBe('3'));
  return { view, client };
}

type View = Awaited<ReturnType<typeof open>>['view'];

/** The number the Memory tab carries. */
function count(view: Pick<View, 'queryAllByRole'>): string | undefined {
  const tab = view.queryAllByRole('tab').find((entry) => entry.textContent?.includes('Memory'));
  return tab?.querySelector('.ib-agent-tabs__count')?.textContent?.trim();
}

/** Opens a memory from its row, and forgets it from its details once they are read. */
async function forget(view: View, id: string): Promise<void> {
  const row = await waitFor(() => {
    const found = view.container.querySelector(`[data-memory="${id}"]`);
    expect(found).not.toBeNull();
    return found as Element;
  });
  await fireEvent.click(row.closest('button') ?? row);
  const region = await view.findByRole('region', { name: MEMORY_COPY.detail.heading });
  await waitFor(() => expect(region.querySelector(`[data-memory-detail="${id}"]`)).not.toBeNull());
  await fireEvent.click(within(region).getByRole('button', { name: MEMORY_COPY.forget.iconLabel }));
}

/** The toast that offers Undo for the memory whose text holds `words`. */
async function toastFor(view: View, words: string): Promise<HTMLElement> {
  return waitFor(() => {
    const toast = [
      ...view.container.ownerDocument.querySelectorAll<HTMLElement>(
        '.cinder-toast[data-cinder-undo]:not([data-cinder-leaving="true"])',
      ),
    ].find((entry) => entry.textContent?.includes(words));
    expect(toast).toBeDefined();
    return toast as HTMLElement;
  });
}

const undo = async (toast: HTMLElement) =>
  fireEvent.click(within(toast).getByRole('button', { name: 'Undo' }));
const close = (toast: HTMLElement) =>
  dismissToast(toast.getAttribute('data-cinder-toast-id') ?? '');

describe('the Memory tab’s count', () => {
  test('drops at once when a memory is forgotten, and Undo restores it', async () => {
    const { served } = serve();
    const { view } = await open();

    await forget(view, AISLE.id);

    await waitFor(() => expect(count(view)).toBe('2'));
    expect(served.callsTo('bureau.memory.forget')).toEqual([]);
    await undo(await toastFor(view, 'aisle'));
    await waitFor(() => expect(count(view)).toBe('3'));
  });

  test('comes back when the server refuses the forget', async () => {
    serve({
      'bureau.memory.forget': () => {
        throw new StubFault('Internal', 500, 'No.');
      },
    });
    const { view } = await open();

    await forget(view, AISLE.id);
    await waitFor(() => expect(count(view)).toBe('2'));
    close(await toastFor(view, 'aisle'));

    await view.findByText(MEMORY_COPY.forget.failed);
    await waitFor(() => expect(count(view)).toBe('3'));
  });

  test('takes off only the first of two forgets when the second is undone', async () => {
    const { served } = serve();
    const { view } = await open();

    await forget(view, AISLE.id);
    await forget(view, WINDOW.id);
    await waitFor(() => expect(count(view)).toBe('1'));
    await undo(await toastFor(view, 'window'));

    await waitFor(() => expect(count(view)).toBe('2'));
    await waitFor(() => expect(served.callsTo('bureau.memory.forget')).toHaveLength(1));
    await waitFor(() => expect(served.callsTo('bureau.memory.list').length).toBeGreaterThan(1));
    expect(count(view)).toBe('2');
  });

  test('counts each memory once when the list changes while Undo still shows', async () => {
    const { remember } = serve();
    const { view, client } = await open();
    await forget(view, AISLE.id);
    await waitFor(() => expect(count(view)).toBe('2'));

    // Another writer adds a memory and takes away the one forgotten here.
    remember([WINDOW, LISBON, memory('memory-new', 'The user takes tea.')]);
    await client.invalidateQueries({ queryKey: queryKeys.memory.list('assistant') });

    await view.findByText('The user takes tea.');
    await waitFor(() => expect(count(view)).toBe('3'));
  });

  test('stays lowered when the tab is left with Undo showing and the forget succeeds', async () => {
    const answered = Promise.withResolvers<void>();
    const { served } = serve({
      'bureau.memory.forget': async (params) => {
        await answered.promise;
        return { id: params['id'], deletion: 'completed', receipt: RECEIPT };
      },
    });
    const { view } = await open();
    await forget(view, AISLE.id);
    await waitFor(() => expect(count(view)).toBe('2'));

    router.navigate('/agents/assistant/hooks');

    await waitFor(() => expect(served.callsTo('bureau.memory.forget')).toHaveLength(1));
    expect(view.container.querySelector('[data-memory]')).toBeNull();
    expect(count(view)).toBe('2');
    answered.resolve();
  });

  test('comes back when the tab is left with Undo showing and the forget fails', async () => {
    const { served } = serve({
      'bureau.memory.forget': () => {
        throw new StubFault('Internal', 500, 'No.');
      },
    });
    const { view } = await open();
    await forget(view, AISLE.id);
    await waitFor(() => expect(count(view)).toBe('2'));

    router.navigate('/agents/assistant/hooks');

    await waitFor(() => expect(served.callsTo('bureau.memory.forget')).toHaveLength(1));
    await view.findByText(MEMORY_COPY.forget.failed);
    await waitFor(() => expect(count(view)).toBe('3'));
  });

  test('comes back to a page restored after its own forget failed as it went', async () => {
    serve({
      'bureau.memory.forget': () => {
        throw new StubFault('Internal', 500, 'No.');
      },
    });
    const { view } = await open();
    await forget(view, AISLE.id);
    await waitFor(() => expect(count(view)).toBe('2'));

    window.dispatchEvent(new window.Event('pagehide'));

    await waitFor(() => expect(count(view)).toBe('3'));
  });
});
