/// <reference lib="dom" />
import { afterAll, afterEach, describe, expect, jest, mock, test } from 'bun:test';

import { setupHappyDom, stubPrototypeMethod } from '@lostgradient/testing';

setupHappyDom();

class ResizeObserverStub {
  static instances: ResizeObserverStub[] = [];
  callback: ResizeObserverCallback;
  target: Element | null = null;

  constructor(callback: ResizeObserverCallback) {
    this.callback = callback;
    ResizeObserverStub.instances.push(this);
  }

  observe(target: Element): void {
    this.target = target;
  }

  disconnect(): void {}

  unobserve(): void {}

  static flush(): void {
    for (const instance of ResizeObserverStub.instances) {
      if (!instance.target) continue;
      instance.callback(
        [
          {
            target: instance.target,
            contentRect: instance.target.getBoundingClientRect(),
          } as ResizeObserverEntry,
        ],
        instance,
      );
    }
  }
}

const originalResizeObserver = globalThis.ResizeObserver;
Object.defineProperty(globalThis, 'ResizeObserver', {
  configurable: true,
  value: ResizeObserverStub,
});
afterAll(() => {
  Object.defineProperty(globalThis, 'ResizeObserver', {
    configurable: true,
    value: originalResizeObserver,
  });
});

const { cleanup, fireEvent, render } = await import('@testing-library/svelte/pure');
const { flushSync, tick } = await import('svelte');
const { default: ListDetailFixture } = await import('./list-detail.fixture.svelte');
const { default: ListDetailTableFixture } = await import('./list-detail-table.fixture.svelte');
const { declarationsFor, stripCinderComponentsLayer } =
  await import('@lostgradient/component-tooling/test/css.ts');
const { LIST_DETAIL_SHORTCUTS } = await import('./list-detail.constants.ts');

afterEach(() => {
  cleanup();
  document.body.innerHTML = '';
  ResizeObserverStub.instances = [];
});

function rectOf(width: number): DOMRect {
  return {
    width,
    height: 600,
    left: 0,
    top: 0,
    right: width,
    bottom: 600,
    x: 0,
    y: 0,
    toJSON() {
      return {};
    },
  };
}

/** Gives the root, the panel group and the divider a width, then lets the observers see it. */
async function measure(container: HTMLElement, rootWidth: number): Promise<void> {
  const root = container.querySelector<HTMLElement>('.cinder-list-detail')!;
  root.getBoundingClientRect = () => rectOf(rootWidth);
  const panels = container.querySelector<HTMLElement>('.cinder-resizable-panels');
  if (panels) panels.getBoundingClientRect = () => rectOf(rootWidth);
  const handle = container.querySelector<HTMLElement>('.cinder-resizable-panels__handle');
  if (handle) handle.getBoundingClientRect = () => rectOf(12);
  ResizeObserverStub.flush();
  await tick();
}

function memoryLocation(initial: string | null = null) {
  let current = initial;
  return {
    read: mock((_parameter: string) => current),
    write: mock((_parameter: string, next: string | null) => {
      current = next;
    }),
  };
}

function memoryStorage(initial: Record<string, string> = {}) {
  const values = new Map(Object.entries(initial));
  return {
    getItem: mock((storageKey: string) => values.get(storageKey) ?? null),
    setItem: mock((storageKey: string, value: string) => void values.set(storageKey, value)),
    values,
  };
}

const rowOf = (container: HTMLElement, key: string) =>
  container.querySelector<HTMLElement>(`li[data-cinder-list-detail-key="${key}"]`)!;
const primaryOf = (container: HTMLElement, key: string) =>
  rowOf(container, key).querySelector<HTMLElement>('.cinder-selectable-row__primary')!;
const detailText = (container: HTMLElement) =>
  container.querySelector('.cinder-list-detail__detail-body')?.textContent?.trim();

describe('ListDetail', () => {
  test('lists the rows, names the regions, and starts with the empty detail', () => {
    const { container, getByRole, getByText } = render(ListDetailFixture, {
      props: { selectionLocation: memoryLocation() },
    });

    expect(getByRole('region', { name: 'Chats' })).toBeTruthy();
    expect(getByRole('region', { name: 'Details' })).toBeTruthy();
    expect(container.querySelectorAll('li[data-cinder-list-detail-key]')).toHaveLength(3);
    expect(getByText('Nothing selected')).toBeTruthy();
    expect(getByRole('heading', { name: 'Chats' })).toBeTruthy();
  });

  test('flushDetail marks the root so the detail pane drops its inner padding', () => {
    const flush = render(ListDetailFixture, {
      props: { selectionLocation: memoryLocation(), flushDetail: true },
    });
    expect(
      flush.container
        .querySelector('.cinder-list-detail')
        ?.hasAttribute('data-cinder-flush-detail'),
    ).toBe(true);
    flush.unmount();

    const padded = render(ListDetailFixture, { props: { selectionLocation: memoryLocation() } });
    expect(
      padded.container
        .querySelector('.cinder-list-detail')
        ?.hasAttribute('data-cinder-flush-detail'),
    ).toBe(false);
  });

  test('squareFrame marks the root without changing the default or the flush list', () => {
    const square = render(ListDetailFixture, {
      props: { selectionLocation: memoryLocation(), squareFrame: true },
    });
    const root = square.container.querySelector('.cinder-list-detail');
    expect(root?.hasAttribute('data-cinder-square-frame')).toBe(true);
    expect(root?.hasAttribute('data-cinder-flush-list')).toBe(false);
    square.unmount();

    const plain = render(ListDetailFixture, { props: { selectionLocation: memoryLocation() } });
    expect(
      plain.container
        .querySelector('.cinder-list-detail')
        ?.hasAttribute('data-cinder-square-frame'),
    ).toBe(false);
  });

  test('flushList marks the root without changing the default', () => {
    const flush = render(ListDetailFixture, {
      props: { selectionLocation: memoryLocation(), flushList: true },
    });
    expect(
      flush.container.querySelector('.cinder-list-detail')?.hasAttribute('data-cinder-flush-list'),
    ).toBe(true);
    flush.unmount();

    const padded = render(ListDetailFixture, { props: { selectionLocation: memoryLocation() } });
    expect(
      padded.container.querySelector('.cinder-list-detail')?.hasAttribute('data-cinder-flush-list'),
    ).toBe(false);
  });

  test('with nothing listed, draws the list empty state and leaves the detail blank', () => {
    const { container, getByText, queryByText } = render(ListDetailFixture, {
      props: { items: [], selectionLocation: memoryLocation(), emptyTitle: 'Pick a chat' },
    });

    expect(getByText('No chats yet')).toBeTruthy();
    // Nothing to choose, so the detail asks for no choice.
    expect(queryByText('Pick a chat')).toBeNull();
    expect(detailText(container)).toBe('');
  });

  test('with nothing listed, still draws a caller’s own empty detail', () => {
    const { getByText } = render(ListDetailFixture, {
      props: { items: [], selectionLocation: memoryLocation(), customEmpty: true },
    });

    expect(getByText('No chats yet')).toBeTruthy();
    expect(getByText('Custom empty detail')).toBeTruthy();
  });

  test('with rows listed and none open, draws the custom empty detail title', () => {
    const { getByText } = render(ListDetailFixture, {
      props: { selectionLocation: memoryLocation(), emptyTitle: 'Pick a chat' },
    });

    expect(getByText('Pick a chat')).toBeTruthy();
  });

  describe('listFooter', () => {
    test('is drawn after the rows, outside them, and is not a row', () => {
      const { container, getByRole } = render(ListDetailFixture, {
        props: { selectionLocation: memoryLocation(), withFooter: true },
      });

      const link = getByRole('link', { name: 'Archived chats' });
      const footer = link.closest('.cinder-list-detail__footer');
      expect(footer).not.toBeNull();
      expect(footer?.closest('li')).toBeNull();
      expect(container.querySelectorAll('li[data-cinder-list-detail-key]')).toHaveLength(3);
      expect(footer?.hasAttribute('data-cinder-list-detail-key')).toBe(false);
      // After the last row in the document, inside the rows region.
      const lastRow = rowOf(container, 'gamma');
      expect(lastRow.compareDocumentPosition(link) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(footer?.parentElement?.classList.contains('cinder-list-detail__rows')).toBe(true);
    });

    test('is drawn after the list empty state, which it does not replace', () => {
      const { getByRole, getByText } = render(ListDetailFixture, {
        props: { items: [], selectionLocation: memoryLocation(), withFooter: true },
      });

      const empty = getByText('No chats yet');
      const link = getByRole('link', { name: 'Archived chats' });
      expect(empty.compareDocumentPosition(link) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    });

    test('is not drawn without one, or while the list is loading', () => {
      const without = render(ListDetailFixture, { props: { selectionLocation: memoryLocation() } });
      expect(without.container.querySelector('.cinder-list-detail__footer')).toBeNull();
      without.unmount();

      const loading = render(ListDetailFixture, {
        props: { selectionLocation: memoryLocation(), withFooter: true, loading: true },
      });
      expect(loading.container.querySelector('.cinder-list-detail__footer')).toBeNull();
    });

    test('J and K never land on it, and Enter on it opens no row', async () => {
      const onSelectedKeyChange = mock();
      const { container, getByRole } = render(ListDetailFixture, {
        props: { selectionLocation: memoryLocation(), withFooter: true, onSelectedKeyChange },
      });

      await fireEvent.keyDown(primaryOf(container, 'alpha'), { key: 'j' });
      await fireEvent.keyDown(document.activeElement!, { key: 'j' });
      await fireEvent.keyDown(document.activeElement!, { key: 'j' });
      await fireEvent.keyDown(document.activeElement!, { key: 'j' });
      await fireEvent.keyDown(document.activeElement!, { key: 'j' });
      await tick();
      expect(document.activeElement).toBe(primaryOf(container, 'gamma'));

      await fireEvent.keyDown(getByRole('link', { name: 'Archived chats' }), { key: 'Enter' });
      expect(onSelectedKeyChange).not.toHaveBeenCalled();
    });
  });

  test('the list region declares the keys LIST_DETAIL_SHORTCUTS describes', () => {
    const { getByRole } = render(ListDetailFixture, {
      props: { selectionLocation: memoryLocation() },
    });

    expect(LIST_DETAIL_SHORTCUTS.map((shortcut) => shortcut.keys.join('+'))).toEqual([
      'J',
      'K',
      'Enter',
    ]);
    expect(getByRole('region', { name: 'Chats' }).getAttribute('aria-keyshortcuts')).toBe(
      'J K Enter',
    );
  });

  test('J and K move the cursor and focus, Enter opens, and the URL follows', async () => {
    const location = memoryLocation();
    const onSelectedKeyChange = mock();
    const { container } = render(ListDetailFixture, {
      props: { selectionLocation: location, onSelectedKeyChange },
    });

    await fireEvent.keyDown(primaryOf(container, 'alpha'), { key: 'j' });
    await tick();
    expect(document.activeElement).toBe(primaryOf(container, 'alpha'));
    expect(rowOf(container, 'alpha').hasAttribute('data-cinder-active')).toBe(true);

    await fireEvent.keyDown(document.activeElement!, { key: 'J' });
    await tick();
    expect(document.activeElement).toBe(primaryOf(container, 'beta'));

    await fireEvent.keyDown(document.activeElement!, { key: 'j' });
    await fireEvent.keyDown(document.activeElement!, { key: 'j' });
    await tick();
    expect(document.activeElement).toBe(primaryOf(container, 'gamma'));

    await fireEvent.keyDown(document.activeElement!, { key: 'k' });
    await tick();
    expect(document.activeElement).toBe(primaryOf(container, 'beta'));

    expect(detailText(container)).toContain('Nothing selected');
    const activate = mock();
    document.activeElement!.addEventListener('click', activate);
    const uncancelled = await fireEvent.keyDown(document.activeElement!, { key: 'Enter' });
    expect(uncancelled).toBe(false);
    expect(activate).toHaveBeenCalledTimes(1);
    await tick();

    expect(detailText(container)).toBe('Beta chat detail');
    expect(onSelectedKeyChange).toHaveBeenCalledWith('beta', { automatic: false });
    expect(location.write).toHaveBeenCalledWith('selected', 'beta');
    expect(primaryOf(container, 'beta').getAttribute('aria-current')).toBe('true');
  });

  test('ignores J, K and modified keys while a person is typing or holding a modifier', async () => {
    const { container, getByLabelText } = render(ListDetailFixture, {
      props: { selectionLocation: memoryLocation() },
    });
    const search = getByLabelText('Search chats');

    await fireEvent.keyDown(search, { key: 'j' });
    await fireEvent.keyDown(primaryOf(container, 'alpha'), { key: 'j', ctrlKey: true });
    await tick();

    expect(container.querySelector('[data-cinder-active]')).toBeNull();
  });

  test('J and K are not taken from a menu inside a row', async () => {
    const { container } = render(ListDetailFixture, {
      props: { selectionLocation: memoryLocation() },
    });
    const menu = document.createElement('div');
    menu.setAttribute('role', 'menu');
    const item = document.createElement('button');
    menu.append(item);
    rowOf(container, 'alpha').append(menu);

    await fireEvent.keyDown(item, { key: 'j' });

    expect(container.querySelector('[data-cinder-active]')).toBeNull();
  });

  test('Enter on a row action does not open the row', async () => {
    const location = memoryLocation();
    const { container, getByRole } = render(ListDetailFixture, {
      props: { selectionLocation: location },
    });

    await fireEvent.keyDown(getByRole('button', { name: 'More actions for Alpha chat' }), {
      key: 'Enter',
    });
    await tick();

    expect(detailText(container)).toContain('Nothing selected');
    expect(location.write).not.toHaveBeenCalled();
  });

  test('clicking a row opens it', async () => {
    const { container } = render(ListDetailFixture, {
      props: { selectionLocation: memoryLocation() },
    });

    await fireEvent.click(primaryOf(container, 'gamma'));
    await tick();

    expect(detailText(container)).toBe('Gamma chat detail');
  });

  test('restores the selection from the URL on mount, without writing it back', async () => {
    const location = memoryLocation('beta');
    const onSelectedKeyChange = mock();
    const { container } = render(ListDetailFixture, {
      props: { selectionLocation: location, onSelectedKeyChange },
    });
    await tick();

    expect(location.read).toHaveBeenCalledWith('selected');
    expect(detailText(container)).toBe('Beta chat detail');
    expect(onSelectedKeyChange).toHaveBeenCalledWith('beta', { automatic: false });
    expect(location.write).not.toHaveBeenCalled();
    expect(primaryOf(container, 'beta').getAttribute('aria-current')).toBe('true');
  });

  test('an explicit selectedKey wins over the URL, and is written to it', async () => {
    const location = memoryLocation('beta');
    const onSelectedKeyChange = mock();
    const { container } = render(ListDetailFixture, {
      props: { selectionLocation: location, selectedKey: 'gamma', onSelectedKeyChange },
    });
    await tick();

    expect(detailText(container)).toBe('Gamma chat detail');
    expect(location.write).toHaveBeenCalledWith('selected', 'gamma');
    expect(location.read('selected')).toBe('gamma');
    expect(onSelectedKeyChange).not.toHaveBeenCalled();
  });

  test('an explicit selectedKey is written to a URL that holds no selection', async () => {
    const location = memoryLocation();
    render(ListDetailFixture, {
      props: { selectionLocation: location, selectedKey: 'alpha' },
    });
    await tick();

    expect(location.write).toHaveBeenCalledTimes(1);
    expect(location.write).toHaveBeenCalledWith('selected', 'alpha');
  });

  test('a URL key that names no row shows the empty detail', async () => {
    const { container } = render(ListDetailFixture, {
      props: { selectionLocation: memoryLocation('deleted') },
    });
    await tick();

    expect(detailText(container)).toContain('Nothing selected');
  });

  test('uses the configured search parameter, and none when it is null', async () => {
    const location = memoryLocation('beta');
    const { container } = render(ListDetailFixture, {
      props: { selectionLocation: location, selectionParameter: 'chat' },
    });
    await tick();
    expect(location.read).toHaveBeenCalledWith('chat');
    await fireEvent.click(primaryOf(container, 'gamma'));
    await tick();
    expect(location.write).toHaveBeenCalledWith('chat', 'gamma');
    cleanup();

    const unsynced = memoryLocation('beta');
    const second = render(ListDetailFixture, {
      props: { selectionLocation: unsynced, selectionParameter: null },
    });
    await fireEvent.click(primaryOf(second.container, 'gamma'));
    await tick();
    expect(unsynced.read).not.toHaveBeenCalled();
    expect(unsynced.write).not.toHaveBeenCalled();
    expect(detailText(second.container)).toBe('Gamma chat detail');
  });

  test('reads and writes the address bar by default, keeping other parameters', async () => {
    window.history.replaceState(null, '', '/chats?filter=open&selected=gamma');
    const { container } = render(ListDetailFixture, {});
    await tick();
    expect(detailText(container)).toBe('Gamma chat detail');

    await fireEvent.click(primaryOf(container, 'alpha'));
    await tick();
    expect(new URL(window.location.href).searchParams.get('selected')).toBe('alpha');
    expect(new URL(window.location.href).searchParams.get('filter')).toBe('open');
    window.history.replaceState(null, '', '/');
  });

  test('shows both panes when wide, and treats an unmeasured width as wide', async () => {
    const { container } = render(ListDetailFixture, {
      props: { selectionLocation: memoryLocation() },
    });

    expect(container.querySelector('.cinder-list-detail')?.getAttribute('data-cinder-layout')).toBe(
      'split',
    );
    await measure(container, 1000);
    expect(container.querySelector('.cinder-list-detail')?.getAttribute('data-cinder-layout')).toBe(
      'split',
    );
    expect(container.querySelector('[role="separator"]')).not.toBeNull();
    expect(container.querySelector('.cinder-list-detail__back')).toBeNull();
  });

  test('below pushBelow it shows the list, then the detail with Back', async () => {
    const location = memoryLocation();
    const { container, getByRole, queryByRole } = render(ListDetailFixture, {
      props: { selectionLocation: location },
    });
    await measure(container, 599);

    const root = container.querySelector('.cinder-list-detail')!;
    expect(root.getAttribute('data-cinder-layout')).toBe('stacked');
    expect(container.querySelector('[role="separator"]')).toBeNull();
    expect(queryByRole('region', { name: 'Details' })).toBeNull();
    expect(getByRole('region', { name: 'Chats' })).toBeTruthy();

    await fireEvent.click(primaryOf(container, 'beta'));
    await tick();
    await tick();

    expect(queryByRole('region', { name: 'Chats' })).toBeNull();
    expect(detailText(container)).toBe('Beta chat detail');
    const back = getByRole('button', { name: 'Back' });
    expect(document.activeElement).toBe(back);
    expect(location.write).toHaveBeenLastCalledWith('selected', 'beta');

    await fireEvent.click(back);
    await tick();
    await tick();

    expect(getByRole('region', { name: 'Chats' })).toBeTruthy();
    expect(queryByRole('region', { name: 'Details' })).toBeNull();
    expect(location.write).toHaveBeenLastCalledWith('selected', null);
    expect(document.activeElement).toBe(primaryOf(container, 'beta'));
  });

  test('Back returns focus to the summary of a row that is a native disclosure', async () => {
    const { container, getByRole } = render(ListDetailFixture, {
      props: { selectionLocation: memoryLocation('beta'), disclosureRows: true },
    });
    await measure(container, 400);

    await fireEvent.click(getByRole('button', { name: 'Back' }));
    await tick();
    await tick();

    expect(document.activeElement?.localName).toBe('summary');
    expect(document.activeElement?.textContent).toBe('Beta chat');
  });

  test('a selection restored from the URL opens straight to the detail when narrow', async () => {
    const { container, getByRole } = render(ListDetailFixture, {
      props: { selectionLocation: memoryLocation('alpha') },
    });
    await measure(container, 400);

    expect(detailText(container)).toBe('Alpha chat detail');
    expect(getByRole('button', { name: 'Back' })).toBeTruthy();
  });

  test('openFirst opens the first item beside the list once the width is known to be wide', async () => {
    const location = memoryLocation();
    const { container } = render(ListDetailFixture, {
      props: { selectionLocation: location, openFirst: true },
    });
    await measure(container, 1000);
    await tick();

    expect(detailText(container)).toBe('Alpha chat detail');
    expect(location.write).toHaveBeenLastCalledWith('selected', 'alpha');
  });

  test('openFirst leaves an item the address names open, and opens nothing when stacked', async () => {
    const named = render(ListDetailFixture, {
      props: { selectionLocation: memoryLocation('beta'), openFirst: true },
    });
    await measure(named.container, 1000);
    await tick();
    expect(detailText(named.container)).toBe('Beta chat detail');
    named.unmount();

    const stacked = render(ListDetailFixture, {
      props: { selectionLocation: memoryLocation(), openFirst: true },
    });
    await measure(stacked.container, 400);
    await tick();
    expect(stacked.queryByRole('region', { name: 'Details' })).toBeNull();
    expect(stacked.getByRole('region', { name: 'Chats' })).toBeTruthy();
  });

  test('openFirst reports its choice as automatic and leaves focus where it was', async () => {
    const changes: Array<[string | null, boolean]> = [];
    const outside = document.createElement('button');
    document.body.append(outside);
    outside.focus();
    const { container } = render(ListDetailFixture, {
      props: {
        selectionLocation: memoryLocation(),
        openFirst: true,
        onSelectedKeyChange: (key, change) => changes.push([key, change.automatic]),
      },
    });
    await measure(container, 1000);
    await tick();

    expect(changes).toEqual([['alpha', true]]);
    expect(document.activeElement).toBe(outside);
    expect(primaryOf(container, 'alpha').getAttribute('aria-current')).toBe('true');

    await fireEvent.click(primaryOf(container, 'beta'));
    await tick();
    expect(changes.at(-1)).toEqual(['beta', false]);
  });

  test('openFirst opens nothing while the panes sit one above the other', async () => {
    const { container } = render(ListDetailFixture, {
      props: { selectionLocation: memoryLocation(), openFirst: true, stackBelow: 1200 },
    });
    await measure(container, 1000);
    await tick();

    expect(container.querySelector('.cinder-list-detail')?.getAttribute('data-cinder-layout')).toBe(
      'below',
    );
    expect(detailText(container)).toBe(
      'Nothing selected Choose an item from the list to see it here.',
    );
  });

  test('openFirst opens the new first item when a filter hides the open one, and clears an emptied list', async () => {
    const location = memoryLocation('beta');
    const items = [
      { id: 'alpha', title: 'Alpha chat' },
      { id: 'beta', title: 'Beta chat' },
      { id: 'gamma', title: 'Gamma chat' },
    ];
    const { container, rerender } = render(ListDetailFixture, {
      props: { items, selectionLocation: location, openFirst: true },
    });
    await measure(container, 1000);
    await tick();
    expect(detailText(container)).toBe('Beta chat detail');

    await rerender({ items: items.filter((item) => item.id !== 'beta' && item.id !== 'alpha') });
    await tick();
    expect(detailText(container)).toBe('Gamma chat detail');
    expect(location.write).toHaveBeenLastCalledWith('selected', 'gamma');

    await rerender({ items: [] });
    await tick();
    expect(location.write).toHaveBeenLastCalledWith('selected', null);

    await rerender({ items });
    await tick();
    expect(detailText(container)).toBe('Alpha chat detail');
  });

  test.each([599, 1000])('openFirst shows a missing linked item at %d pixels', async (width) => {
    const location = memoryLocation('missing');
    const { container } = render(ListDetailFixture, {
      props: { selectionLocation: location, openFirst: true },
    });
    await measure(container, width);
    await tick();

    expect(detailText(container)).toBe(
      'Not found This item is not in the list. It may have been removed.',
    );
    expect(location.write).not.toHaveBeenCalledWith('selected', 'alpha');
  });

  test('reopenFirst={false} keeps the open item that left the list, in its notFound place', async () => {
    const items = [
      { id: 'alpha', title: 'Alpha chat' },
      { id: 'beta', title: 'Beta chat' },
    ];
    const { container, rerender } = render(ListDetailFixture, {
      props: {
        items,
        selectionLocation: memoryLocation('beta'),
        openFirst: true,
        reopenFirst: false,
        notFoundTitle: 'No longer waiting',
      },
    });
    await measure(container, 1000);
    await tick();
    await rerender({ items: items.slice(0, 1) });
    await tick();

    expect(detailText(container)).toContain('No longer waiting');
  });

  test('openFirst waits for the list to load before it opens anything', async () => {
    const location = memoryLocation();
    const { container, rerender } = render(ListDetailFixture, {
      props: { items: [], loading: true, selectionLocation: location, openFirst: true },
    });
    await measure(container, 1000);
    await tick();
    expect(location.write).not.toHaveBeenCalled();

    await rerender({ items: [{ id: 'alpha', title: 'Alpha chat' }], loading: false });
    await tick();
    expect(detailText(container)).toBe('Alpha chat detail');
  });

  test('pushBelow and backLabel are configurable', async () => {
    const { container, getByRole } = render(ListDetailFixture, {
      props: {
        selectionLocation: memoryLocation('alpha'),
        pushBelow: 1200,
        backLabel: 'All chats',
      },
    });
    await measure(container, 1000);

    expect(container.querySelector('.cinder-list-detail')?.getAttribute('data-cinder-layout')).toBe(
      'stacked',
    );
    expect(getByRole('button', { name: 'All chats' })).toBeTruthy();
  });

  test('backVisible={false} leaves the way back to the host and focuses the detail when an item opens', async () => {
    const { container, queryByRole } = render(ListDetailFixture, {
      props: { selectionLocation: memoryLocation(), backVisible: false },
    });
    await measure(container, 400);
    await fireEvent.click(primaryOf(container, 'beta'));
    await tick();
    await tick();

    expect(detailText(container)).toBe('Beta chat detail');
    expect(queryByRole('button', { name: 'Back' })).toBeNull();
    expect(container.querySelector('.cinder-list-detail__back')).toBeNull();
    const detail = container.querySelector('.cinder-list-detail__detail');
    expect(detail?.getAttribute('tabindex')).toBe('-1');
    expect(document.activeElement).toBe(detail);
  });

  test('starts the divider at the remembered width', async () => {
    const storage = memoryStorage({ chats: '410' });
    const { container } = render(ListDetailFixture, {
      props: { selectionLocation: memoryLocation(), storage, storageKey: 'chats' },
    });
    await measure(container, 1000);

    const listPane = container.querySelector<HTMLElement>('.cinder-resizable-panels__pane')!;
    expect(listPane.getAttribute('style')).toContain('--_cinder-resizable-panel-size: 410px');
    expect(storage.getItem).toHaveBeenCalledWith('chats');
  });

  test('starts at defaultListWidth when nothing is remembered', async () => {
    const { container } = render(ListDetailFixture, {
      props: {
        selectionLocation: memoryLocation(),
        storage: memoryStorage(),
        storageKey: 'chats',
        defaultListWidth: 280,
      },
    });
    await measure(container, 1000);

    const listPane = container.querySelector<HTMLElement>('.cinder-resizable-panels__pane')!;
    expect(listPane.getAttribute('style')).toContain('--_cinder-resizable-panel-size: 280px');
  });

  test('remembers the width the divider is moved to, across a remount', async () => {
    const storage = memoryStorage();
    const first = render(ListDetailFixture, {
      props: { selectionLocation: memoryLocation(), storage, storageKey: 'chats' },
    });
    await measure(first.container, 1000);
    const writesBeforeDrag = storage.setItem.mock.calls.length;

    const handle = first.container.querySelector<HTMLElement>('[role="separator"]')!;
    await fireEvent.keyDown(handle, { key: 'ArrowRight' });
    await tick();

    expect(storage.setItem.mock.calls.length).toBeGreaterThan(writesBeforeDrag);
    const remembered = Number(storage.values.get('chats'));
    expect(remembered).toBeGreaterThan(280);
    cleanup();
    ResizeObserverStub.instances = [];

    const second = render(ListDetailFixture, {
      props: { selectionLocation: memoryLocation(), storage, storageKey: 'chats' },
    });
    await measure(second.container, 1000);
    const listPane = second.container.querySelector<HTMLElement>('.cinder-resizable-panels__pane')!;
    expect(listPane.getAttribute('style')).toContain(
      `--_cinder-resizable-panel-size: ${remembered}px`,
    );
  });

  test('restores a remembered width wider than half the container', async () => {
    const storage = memoryStorage({ chats: '550' });
    const { container } = render(ListDetailFixture, {
      props: { selectionLocation: memoryLocation(), storage, storageKey: 'chats' },
    });
    await measure(container, 1000);

    const listPane = container.querySelector<HTMLElement>('.cinder-resizable-panels__pane')!;
    expect(listPane.getAttribute('style')).toContain('--_cinder-resizable-panel-size: 550px');
  });

  test('keeps the dragged width after narrowing below pushBelow and widening again', async () => {
    const storage = memoryStorage();
    const { container } = render(ListDetailFixture, {
      props: { selectionLocation: memoryLocation(), storage, storageKey: 'chats' },
    });
    await measure(container, 1000);
    const handle = container.querySelector<HTMLElement>('[role="separator"]')!;
    await fireEvent.keyDown(handle, { key: 'ArrowRight' });
    await tick();
    const remembered = Number(storage.values.get('chats'));
    expect(remembered).toBeGreaterThan(280);

    await measure(container, 500);
    expect(container.querySelector('.cinder-list-detail')!.getAttribute('data-cinder-layout')).toBe(
      'stacked',
    );
    await measure(container, 1000);
    await measure(container, 1000);

    const listPane = container.querySelector<HTMLElement>('.cinder-resizable-panels__pane')!;
    expect(listPane.getAttribute('style')).toContain(
      `--_cinder-resizable-panel-size: ${remembered}px`,
    );
  });

  test('does not remember the width of a container resize, or without a storage key', async () => {
    const storage = memoryStorage();
    const { container } = render(ListDetailFixture, {
      props: { selectionLocation: memoryLocation(), storage, storageKey: 'chats' },
    });
    await measure(container, 1000);
    await measure(container, 1100);
    expect(storage.setItem).not.toHaveBeenCalled();
    cleanup();
    ResizeObserverStub.instances = [];

    const unkeyed = memoryStorage();
    const second = render(ListDetailFixture, {
      props: { selectionLocation: memoryLocation(), storage: unkeyed },
    });
    await measure(second.container, 1000);
    const handle = second.container.querySelector<HTMLElement>('[role="separator"]')!;
    await fireEvent.keyDown(handle, { key: 'ArrowRight' });
    await tick();
    expect(unkeyed.setItem).not.toHaveBeenCalled();
  });

  describe('a collapsible list', () => {
    test('draws no toggle unless listCollapsible is set', async () => {
      const { container, queryByRole } = render(ListDetailFixture, {
        props: { selectionLocation: memoryLocation() },
      });
      await measure(container, 1000);

      expect(queryByRole('button', { name: 'Hide list' })).toBeNull();
      expect(container.querySelector('.cinder-list-detail__list-toggle')).toBeNull();
    });

    test('keeps the open item mounted while the list hides and shows, so the detail keeps its state and focus is not taken back', async () => {
      const { container, getByRole } = render(ListDetailFixture, {
        props: { selectionLocation: memoryLocation(), selectedKey: 'beta', listCollapsible: true },
      });
      await measure(container, 1000);
      const heading = container.querySelector('.cinder-list-detail__detail-body h3')!;
      expect(heading.textContent).toBe('Beta chat detail');

      await fireEvent.click(getByRole('button', { name: 'Hide list' }));
      await tick();
      await tick();

      // The same element, not a new one: a detail that mounts again (an open chat) would read its
      // data again and take focus for itself, away from the toggle.
      expect(heading.isConnected).toBe(true);
      expect(container.querySelector('.cinder-list-detail__detail-body h3')).toBe(heading);
      expect(document.activeElement).toBe(getByRole('button', { name: 'Show list' }));

      await fireEvent.click(getByRole('button', { name: 'Show list' }));
      await tick();
      await tick();
      expect(container.querySelector('.cinder-list-detail__detail-body h3')).toBe(heading);
    });

    test('hides the list, keeps the toggle on a rail, moves focus to it, and shows the list again', async () => {
      const { container, getByRole, queryByRole } = render(ListDetailFixture, {
        props: {
          selectionLocation: memoryLocation(),
          selectedKey: 'beta',
          listCollapsible: true,
        },
      });
      await measure(container, 1000);
      const root = container.querySelector('.cinder-list-detail')!;

      // One control in one place: its own anchor, never the header's title row, so the header's own
      // actions stand alone at the end of it, and no rail is drawn while the list shows.
      const hide = getByRole('button', { name: 'Hide list' });
      expect(hide.closest('.cinder-list-detail__toggle')).not.toBeNull();
      expect(hide.closest('.cinder-list-detail__header')).toBeNull();
      expect(hide.closest('.list-detail-fixture-title-row')).toBeNull();
      expect(container.querySelector('.cinder-list-detail__rail')).toBeNull();
      await fireEvent.click(hide);
      await tick();
      await tick();

      // The list is not drawn at all, so nothing in it can take focus; its pane and the divider
      // leave the layout (the styles below), and the detail fills the width.
      expect(root.hasAttribute('data-cinder-list-collapsed')).toBe(true);
      expect(queryByRole('region', { name: 'Chats' })).toBeNull();
      const css = stripCinderComponentsLayer(
        await Bun.file(new URL('./list-detail.css', import.meta.url)).text(),
      );
      expect(css).toMatch(
        /\[data-cinder-list-collapsed\]\s*\.cinder-list-detail__panels\s*>\s*:is\(\.cinder-resizable-panels__pane:first-child, \.cinder-resizable-panels__handle\)\s*\{\s*display: none;/,
      );
      expect(detailText(container)).toBe('Beta chat detail');
      const show = getByRole('button', { name: 'Show list' });
      // The rail holds the toggle's place; the toggle is the same anchor as before.
      expect(container.querySelector('.cinder-list-detail__rail')).not.toBeNull();
      expect(show.closest('.cinder-list-detail__toggle')).not.toBeNull();
      // The same button in the same place, not a second control drawn where the first was.
      expect(show).toBe(hide);
      expect(document.activeElement).toBe(show);

      await fireEvent.click(show);
      await tick();
      await tick();

      expect(root.hasAttribute('data-cinder-list-collapsed')).toBe(false);
      expect(getByRole('region', { name: 'Chats' })).toBeTruthy();
      expect(document.activeElement).toBe(getByRole('button', { name: 'Hide list' }));
    });

    test('remembers the choice beside the divider width, and a remembered choice wins on mount', async () => {
      const storage = memoryStorage({ chats: '410' });
      const first = render(ListDetailFixture, {
        props: {
          selectionLocation: memoryLocation(),
          selectedKey: 'beta',
          storage,
          storageKey: 'chats',
          listCollapsible: true,
        },
      });
      await measure(first.container, 1000);
      await fireEvent.click(first.getByRole('button', { name: 'Hide list' }));
      await tick();
      expect(storage.values.get('chats:list-collapsed')).toBe('true');
      // The width is the divider's own entry, untouched.
      expect(storage.values.get('chats')).toBe('410');
      cleanup();
      ResizeObserverStub.instances = [];

      const second = render(ListDetailFixture, {
        props: {
          selectionLocation: memoryLocation(),
          selectedKey: 'beta',
          storage,
          storageKey: 'chats',
          listCollapsible: true,
          listCollapsed: false,
        },
      });
      await measure(second.container, 1000);
      expect(second.queryByRole('region', { name: 'Chats' })).toBeNull();

      // Shown again, the panels start from the remembered width.
      await fireEvent.click(second.getByRole('button', { name: 'Show list' }));
      await tick();
      await measure(second.container, 1000);
      expect(storage.values.get('chats:list-collapsed')).toBe('false');
      const listPane = second.container.querySelector<HTMLElement>(
        '.cinder-resizable-panels__pane',
      )!;
      expect(listPane.getAttribute('style')).toContain('--_cinder-resizable-panel-size: 410px');
    });

    test('draws the toggle with no item open, so its corner is never empty, and keeps focus on it as the list hides and shows', async () => {
      const { container, getByRole, queryByRole } = render(ListDetailFixture, {
        props: { selectionLocation: memoryLocation(), listCollapsible: true },
      });
      await measure(container, 1000);

      expect(getByRole('region', { name: 'Chats' })).toBeTruthy();
      const hide = getByRole('button', { name: 'Hide list' });
      expect(hide.closest('.cinder-list-detail__toggle')).not.toBeNull();
      expect(container.querySelector('.cinder-list-detail__rail')).toBeNull();

      // Hiding it with nothing open leaves the detail's empty state, the rail, and focus on the
      // same button.
      await fireEvent.click(hide);
      await tick();
      await tick();
      expect(queryByRole('region', { name: 'Chats' })).toBeNull();
      expect(container.querySelector('.cinder-list-detail__rail')).not.toBeNull();
      const show = getByRole('button', { name: 'Show list' });
      expect(show).toBe(hide);
      expect(document.activeElement).toBe(show);

      await fireEvent.click(show);
      await tick();
      await tick();
      expect(getByRole('region', { name: 'Chats' })).toBeTruthy();
      expect(document.activeElement).toBe(getByRole('button', { name: 'Hide list' }));
    });

    test('a remembered hidden list is hidden with nothing open too, and the toggle brings it back', async () => {
      const { container, getByRole, queryByRole } = render(ListDetailFixture, {
        props: { selectionLocation: memoryLocation(), listCollapsible: true, listCollapsed: true },
      });
      await measure(container, 1000);
      expect(queryByRole('region', { name: 'Chats' })).toBeNull();
      expect(getByRole('button', { name: 'Show list' })).toBeTruthy();
    });

    test('the toggle sits at the top of the rail once the list is hidden, and on the divider inside the list pane while it shows (COR-2438)', async () => {
      const css = stripCinderComponentsLayer(
        await Bun.file(new URL('./list-detail.css', import.meta.url)).text(),
      );
      const rule = declarationsFor(css, '.cinder-list-detail__toggle');
      expect(rule.get('position')).toBe('absolute');
      expect(rule.get('inset-block-start')).toBe('var(--cinder-space-3-5)');
      expect(css).toMatch(
        /\.cinder-list-detail__toggle:where[^{}]*\{\s*left: var\(--cinder-space-2\);/,
      );
      // While the list shows: against the divider, inside the list pane, centred on its length.
      const handle = declarationsFor(
        css,
        '.cinder-list-detail:not([data-cinder-list-collapsed]) .cinder-list-detail__toggle',
      );
      expect(handle.get('inset-block-start')).toBe(
        'calc(50% - var(--cinder-button-height-sm) / 2)',
      );
      expect(css).toMatch(
        /\.cinder-list-detail:not\(\[data-cinder-list-collapsed\]\)\s+\.cinder-list-detail__toggle:where[^{}]*\{\s*left: calc\(\s*var\(--_cinder-list-detail-list-width, 0px\) - var\(--cinder-button-height-sm\) -\s*var\(--_cinder-list-detail-handle-gap, var\(--cinder-space-1\)\)\s*\);/,
      );
      // The handle floats over the list's rows at the divider, with a mouse or a finger alike. The
      // pane itself is never padded (its search, segments and heading bands keep their width); the
      // list names how far a row's text keeps from its end, and only a row reads it. The name is set
      // only where the handle is drawn beside the list: the side-by-side layout with a toggle.
      // It is set only while the handle is drawn, at every list width: always with a finger, and
      // with a pointer that hovers only under the condition that shows the handle.
      const svelte = await Bun.file(new URL('./list-detail.svelte', import.meta.url)).text();
      expect(svelte).toContain("data-cinder-handle-inset={handleInset ? '' : undefined}");
      expect(svelte).toMatch(
        /const handleInset = \$derived\(toggleShown && !below && !collapsed\);/,
      );
      expect(svelte).not.toContain('HANDLE_INSET_MINIMUM_LIST_WIDTH');
      const touchInset = css.match(
        /@media not \(hover: hover\) \{\s*\.cinder-list-detail\[data-cinder-handle-inset\] \.cinder-list-detail__rows \{([^}]*)\}/,
      );
      expect(touchInset?.[1]?.replace(/\s+/g, ' ')).toContain(
        '--_cinder-list-detail-handle-inset: calc( var(--cinder-button-height-sm) + var(--_cinder-list-detail-handle-gap, var(--cinder-space-1)) + var(--cinder-space-1) - var(--cinder-space-3) );',
      );
      expect(touchInset?.[1]).not.toContain('padding');
      // With a hovering pointer the room is reserved only under the hover and focus condition that
      // draws the handle: nothing outside that media block sets the name.
      const hoverBlock = css.slice(css.indexOf('@media (hover: hover) {'));
      expect(hoverBlock.replace(/\s+/g, ' ')).toMatch(
        /\.cinder-list-detail\[data-cinder-handle-inset\] \.cinder-list-detail__split:has\( \.cinder-list-detail__list:hover, \.cinder-resizable-panels__handle:hover, \.cinder-list-detail__toggle:hover, \.cinder-list-detail__toggle:focus-within \) \.cinder-list-detail__rows \{ --_cinder-list-detail-handle-inset:/,
      );
      expect(css.match(/--_cinder-list-detail-handle-inset:/g)?.length).toBe(2);
      // Shown on hover and focus where the pointer hovers; a touch screen always shows it.
      expect(css).toMatch(
        /@media \(hover: hover\)[\s\S]*\.cinder-list-detail__toggle:focus-within/,
      );
      // The header holds no slot for it, so its title starts on the search field's edge.
      expect(css).not.toContain('data-cinder-toggle-slot');
      expect(css).not.toContain('data-cinder-toggle-space');
      // The rail only reserves the width: no padding that would place a button in it.
      const rail = declarationsFor(css, '.cinder-list-detail__rail');
      expect(rail.has('padding')).toBe(false);
    });

    test('a list with no header of its own gets no empty one: the toggle is not in a header', async () => {
      const { container, getByRole } = render(ListDetailTableFixture, {
        props: { selectionLocation: memoryLocation(), selectedKey: 'beta', listCollapsible: true },
      });
      await measure(container, 1000);

      const toggle = getByRole('button', { name: 'Hide list' });
      expect(toggle.closest('.cinder-list-detail__toggle')).not.toBeNull();
      expect(toggle.closest('.cinder-list-detail__header')).toBeNull();
      expect(container.querySelector('.cinder-list-detail__header')).toBeNull();
    });

    test('takes its labels from the host, and has nothing to hide below pushBelow', async () => {
      const { container, getByRole, queryByRole } = render(ListDetailFixture, {
        props: {
          selectionLocation: memoryLocation(),
          selectedKey: 'beta',
          listCollapsible: true,
          listCollapsed: true,
          collapseListLabel: 'Hide chats',
          expandListLabel: 'Show chats',
        },
      });
      await measure(container, 1000);
      expect(getByRole('button', { name: 'Show chats' })).toBeTruthy();

      await measure(container, 599);
      // One pane at a time: the open item shows with Back, and there is no toggle.
      expect(detailText(container)).toBe('Beta chat detail');
      expect(getByRole('button', { name: 'Back' })).toBeTruthy();
      expect(queryByRole('button', { name: 'Show chats' })).toBeNull();
      expect(queryByRole('button', { name: 'Hide chats' })).toBeNull();
    });
  });

  test('forwards the class and attributes to the root', () => {
    const { container } = render(ListDetailFixture, {
      props: { selectionLocation: memoryLocation(), class: 'custom', 'data-testid': 'chats' },
    });
    const root = container.querySelector('.cinder-list-detail')!;

    expect(root.classList.contains('custom')).toBe(true);
    expect(root.getAttribute('data-testid')).toBe('chats');
  });

  test('shows both panes at tablet width and one pane at phone width', async () => {
    const tablet = render(ListDetailFixture, { props: { selectionLocation: memoryLocation() } });
    await measure(tablet.container, 768);
    expect(
      tablet.container.querySelector('.cinder-list-detail')?.getAttribute('data-cinder-layout'),
    ).toBe('split');
    cleanup();
    ResizeObserverStub.instances = [];

    const phone = render(ListDetailFixture, { props: { selectionLocation: memoryLocation() } });
    await measure(phone.container, 375);
    expect(
      phone.container.querySelector('.cinder-list-detail')?.getAttribute('data-cinder-layout'),
    ).toBe('stacked');
  });

  test('starts the list pane at 280 pixels', async () => {
    const { container } = render(ListDetailFixture, {
      props: { selectionLocation: memoryLocation() },
    });
    await measure(container, 1000);
    const listPane = container.querySelector<HTMLElement>('.cinder-resizable-panels__pane')!;
    expect(listPane.getAttribute('style')).toContain('--_cinder-resizable-panel-size: 280px');
  });

  test('the detail pane keeps its own padding, which a variable can remove', async () => {
    const css = stripCinderComponentsLayer(
      await Bun.file(new URL('./list-detail.css', import.meta.url)).text(),
    );
    expect(css).toMatch(
      /\.cinder-list-detail__detail-body \{[^}]*padding: var\(--cinder-list-detail-detail-padding, var\(--cinder-space-4\)\);/,
    );
  });

  test('draws a full-height 1px rule between the panes and shows the grip on hover or focus', async () => {
    const css = stripCinderComponentsLayer(
      await Bun.file(new URL('./list-detail.css', import.meta.url)).text(),
    );
    expect(css).toMatch(
      /\.cinder-resizable-panels__handle::before \{[^}]*inset-block: 0;[^}]*inline-size: 0;[^}]*border-inline-start: var\(--cinder-border-width\) solid var\(--cinder-border-muted\);/,
    );
    expect(css).toMatch(
      /\.cinder-resizable-panels__handle\s+\.cinder-resizable-panels__handle-line \{\s*opacity: 0;/,
    );
    expect(css).toMatch(
      /:is\(:hover, :focus-visible\)\s+\.cinder-resizable-panels__handle-line \{\s*opacity: 1;/,
    );
  });

  // The geometry is read in a browser by `list-detail-row-shape.playwright.ts`; this pins the rules.
  test('insets every row from the pane edges and a heading, with padding instead of the li margin', async () => {
    const css = stripCinderComponentsLayer(
      await Bun.file(new URL('./list-detail.css', import.meta.url)).text(),
    );
    const header = css.match(/\.cinder-list-detail__header \{[^}]*\}/)?.[0];
    const row = css.match(/\.cinder-list-detail__row \{[^}]*\}/)?.[0];
    expect(header).toContain('padding: var(--cinder-space-4);');
    // No rule under the header or the Back row: rows fade out under the header instead.
    expect(header).not.toContain('border');
    expect(css.match(/\.cinder-list-detail__back \{[^}]*\}/)?.[0]).not.toContain('border');
    expect(row).toContain('margin: 0;');
    expect(row).toContain('padding: var(--cinder-space-0-5) var(--cinder-space-2);');
    expect(css).toMatch(
      /\.cinder-list-detail__row:not\(\.cinder-list-detail__row \+ \.cinder-list-detail__row\) \{\s*padding-block-start: var\(--cinder-space-2\);/,
    );
    expect(css).toMatch(
      /\.cinder-list-detail__row:not\(:has\(\+ \.cinder-list-detail__row\)\) \{\s*padding-block-end: var\(--cinder-space-2\);/,
    );
  });

  test('a stacked layout flows with the page instead of scrolling inside itself', async () => {
    const css = stripCinderComponentsLayer(
      await Bun.file(new URL('./list-detail.css', import.meta.url)).text(),
    );
    expect(css).toMatch(
      /\.cinder-list-detail:is\(\[data-cinder-layout='stacked'\], \[data-cinder-layout='below'\]\) \{\s*block-size: auto;/,
    );
  });

  test('between pushBelow and stackBelow both panes show, the detail under the list', async () => {
    const { container } = render(ListDetailFixture, {
      props: { selectionLocation: memoryLocation('alpha'), stackBelow: 900 },
    });
    await measure(container, 768);

    const root = container.querySelector('.cinder-list-detail');
    expect(root?.getAttribute('data-cinder-layout')).toBe('below');
    const list = container.querySelector('.cinder-list-detail__list');
    const detail = container.querySelector('.cinder-list-detail__detail');
    expect(list).not.toBeNull();
    expect(detail).not.toBeNull();
    // The list comes first, and neither pane is a resizable panel or has a Back button.
    expect(list!.compareDocumentPosition(detail!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(container.querySelector('.cinder-resizable-panels')).toBeNull();
    expect(container.querySelector('.cinder-list-detail__back')).toBeNull();
    expect(detailText(container)).toBe('Alpha chat detail');
  });

  test('opening an item with the detail under the list scrolls the detail into view and focuses it', async () => {
    const scrolled: { element: Element; options: unknown }[] = [];
    const restore = stubPrototypeMethod(
      Element.prototype,
      'scrollIntoView',
      function (this: Element, options?: boolean | ScrollIntoViewOptions) {
        scrolled.push({ element: this, options });
      },
    );
    try {
      const { container } = render(ListDetailFixture, {
        props: { selectionLocation: memoryLocation(), stackBelow: 900 },
      });
      await measure(container, 768);
      expect(
        container.querySelector('.cinder-list-detail')?.getAttribute('data-cinder-layout'),
      ).toBe('below');

      await fireEvent.click(primaryOf(container, 'beta'));
      await tick();
      await tick();

      const detail = container.querySelector<HTMLElement>('.cinder-list-detail__detail')!;
      expect(detailText(container)).toBe('Beta chat detail');
      expect(document.activeElement).toBe(detail);
      // A row's own click and the list's delegated click both open it, so more than one call.
      expect(scrolled.length).toBeGreaterThan(0);
      for (const call of scrolled) {
        expect(call.element).toBe(detail);
        expect(call.options).toMatchObject({ block: 'start' });
      }
    } finally {
      restore();
    }
  });

  test('stackBelow leaves a wide component split and a phone one pane at a time', async () => {
    const wide = render(ListDetailFixture, {
      props: { selectionLocation: memoryLocation(), stackBelow: 900 },
    });
    await measure(wide.container, 1000);
    expect(
      wide.container.querySelector('.cinder-list-detail')?.getAttribute('data-cinder-layout'),
    ).toBe('split');
    cleanup();
    ResizeObserverStub.instances = [];

    const phone = render(ListDetailFixture, {
      props: { selectionLocation: memoryLocation(), stackBelow: 900 },
    });
    await measure(phone.container, 375);
    expect(
      phone.container.querySelector('.cinder-list-detail')?.getAttribute('data-cinder-layout'),
    ).toBe('stacked');
  });

  test('a flush detail shown alone fills the height it is given, and the list does not', async () => {
    const { container } = render(ListDetailFixture, {
      props: { selectionLocation: memoryLocation(), flushDetail: true },
    });
    await measure(container, 599);
    const root = () => container.querySelector('.cinder-list-detail')!;
    expect(root().getAttribute('data-cinder-showing')).toBe('list');

    await fireEvent.click(primaryOf(container, 'beta'));
    await tick();
    await tick();
    expect(root().getAttribute('data-cinder-showing')).toBe('detail');

    const css = stripCinderComponentsLayer(
      await Bun.file(new URL('./list-detail.css', import.meta.url)).text(),
    );
    const fill = css.slice(css.indexOf("[data-cinder-showing='detail']"));
    expect(fill).toMatch(/\{\s*block-size: 100%;/);
    expect(css).not.toMatch(
      /\.cinder-list-detail\[data-cinder-layout='stacked'\]\[data-cinder-flush-detail\]\s*\{/,
    );
  });

  test('is not marked as showing a pane in the split layout', async () => {
    const { container } = render(ListDetailFixture, {
      props: { selectionLocation: memoryLocation() },
    });
    await measure(container, 1000);
    expect(
      container.querySelector('.cinder-list-detail')?.hasAttribute('data-cinder-showing'),
    ).toBe(false);
  });

  test('groups the rows under header bands', async () => {
    const { container } = render(ListDetailFixture, {
      props: {
        selectionLocation: memoryLocation(),
        groupBy: (chat: { id: string }) =>
          chat.id === 'gamma'
            ? { key: 'later', label: 'Later' }
            : { key: 'first', label: 'First', detail: 'two chats' },
      },
    });
    await measure(container, 1000);

    const labels = Array.from(container.querySelectorAll('.cinder-data-list-group__label')).map(
      (label) => label.textContent,
    );
    expect(labels).toEqual(['First', 'Later']);
    expect(container.querySelectorAll('li[data-cinder-list-detail-key]')).toHaveLength(3);
  });

  describe('loading', () => {
    test('caps a detail placeholder at a readable measure', async () => {
      const css = await Bun.file(new URL('./list-detail.css', import.meta.url)).text();
      expect(
        declarationsFor(css, '.cinder-list-detail__loading-detail').get('max-inline-size'),
      ).toBe('40rem');
    });

    test('shows nothing for 300 ms, then five placeholder rows and a detail block, announced', () => {
      jest.useFakeTimers();
      try {
        const { container } = render(ListDetailFixture, {
          props: {
            selectionLocation: memoryLocation(),
            loading: true,
            loadingLabel: 'Loading memories',
          },
        });
        expect(container.querySelector('.cinder-skeleton-row')).toBeNull();
        expect(container.querySelector('li[data-cinder-list-detail-key]')).toBeNull();

        jest.advanceTimersByTime(300);
        flushSync();

        expect(
          container.querySelectorAll('.cinder-list-detail__list .cinder-skeleton-row'),
        ).toHaveLength(5);
        expect(
          container.querySelector(
            '.cinder-list-detail__loading-detail .cinder-skeleton-card, .cinder-list-detail__loading-detail .cinder-skeleton-group',
          ),
        ).not.toBeNull();
        expect(container.querySelector('[role="status"]')?.textContent).toBe('Loading memories');
        expect(
          container.querySelector('.cinder-list-detail__rows')?.getAttribute('aria-busy'),
        ).toBe('true');
        // The header stays live while the rows load.
        expect(container.querySelector('input[aria-label="Search chats"]')).not.toBeNull();
      } finally {
        jest.useRealTimers();
      }
    });

    test('draws as many placeholder rows as loadingRows asks for (COR-2426)', () => {
      jest.useFakeTimers();
      try {
        const { container } = render(ListDetailFixture, {
          props: { selectionLocation: memoryLocation(), loading: true, loadingRows: 3 },
        });
        jest.advanceTimersByTime(300);
        flushSync();
        expect(
          container.querySelectorAll('.cinder-list-detail__list .cinder-skeleton-row'),
        ).toHaveLength(3);
      } finally {
        jest.useRealTimers();
      }
    });

    test('puts a Cancel on the still-loading line only when onLoadingCancel is given, and calls it', () => {
      jest.useFakeTimers();
      try {
        const canceled: string[] = [];
        const without = render(ListDetailFixture, {
          props: { selectionLocation: memoryLocation(), loading: true },
        });
        jest.advanceTimersByTime(10_300);
        flushSync();
        expect(without.container.textContent).toContain('Still loading');
        expect(without.queryByRole('button', { name: 'Cancel' })).toBeNull();
        cleanup();

        const withCancel = render(ListDetailFixture, {
          props: {
            selectionLocation: memoryLocation(),
            loading: true,
            onLoadingCancel: () => canceled.push('canceled'),
          },
        });
        jest.advanceTimersByTime(10_300);
        flushSync();
        withCancel.getByRole('button', { name: 'Cancel' }).click();
        expect(canceled).toEqual(['canceled']);
      } finally {
        jest.useRealTimers();
      }
    });

    test('shows the rows again when loading ends', async () => {
      const { container, rerender } = render(ListDetailFixture, {
        props: { selectionLocation: memoryLocation(), loading: true },
      });
      await rerender({ selectionLocation: memoryLocation(), loading: false });
      await tick();
      expect(container.querySelectorAll('li[data-cinder-list-detail-key]')).toHaveLength(3);
    });
  });

  describe('a table in the list slot', () => {
    function rowOf(container: HTMLElement, id: string): HTMLElement {
      return container.querySelector<HTMLElement>(`tr[data-cinder-row-id="${id}"]`)!;
    }

    test('opens a row on click and shows its detail, with the row marked open', async () => {
      const { container } = render(ListDetailTableFixture, {
        props: { selectionLocation: memoryLocation() },
      });
      await measure(container, 1000);
      expect(container.querySelector('.cinder-list-detail__rows table')).not.toBeNull();

      await fireEvent.click(rowOf(container, 'beta').querySelector('td')!);
      await tick();

      expect(detailText(container)).toBe('app:beta value');
      expect(rowOf(container, 'beta').getAttribute('aria-current')).toBe('true');
      expect(rowOf(container, 'alpha').hasAttribute('aria-current')).toBe(false);
    });

    test('J and K move the cursor between table rows, and Enter opens the row', async () => {
      const { container } = render(ListDetailTableFixture, {
        props: { selectionLocation: memoryLocation() },
      });
      await measure(container, 1000);

      rowOf(container, 'alpha').focus();
      // With no cursor yet, the first press lands on the first row.
      await fireEvent.keyDown(rowOf(container, 'alpha'), { key: 'j' });
      await tick();
      await tick();
      expect(document.activeElement).toBe(rowOf(container, 'alpha'));
      await fireEvent.keyDown(rowOf(container, 'alpha'), { key: 'j' });
      await tick();
      await tick();
      expect(document.activeElement).toBe(rowOf(container, 'beta'));

      await fireEvent.keyDown(rowOf(container, 'beta'), { key: 'Enter' });
      await tick();
      expect(detailText(container)).toBe('app:beta value');
    });

    test('below pushBelow the table is the one pane, and a row pushes the detail with Back', async () => {
      const { container, getByRole } = render(ListDetailTableFixture, {
        props: { selectionLocation: memoryLocation() },
      });
      await measure(container, 400);
      expect(container.querySelector('.cinder-list-detail__rows table')).not.toBeNull();

      await fireEvent.click(rowOf(container, 'gamma').querySelector('td')!);
      await tick();
      await tick();

      expect(detailText(container)).toBe('chat:gamma value');
      expect(getByRole('button', { name: 'Back' })).toBeTruthy();
    });
  });
});
