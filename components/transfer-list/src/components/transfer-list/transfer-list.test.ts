/// <reference lib="dom" />
import { afterEach, describe, expect, mock, test } from 'bun:test';

import { setupHappyDom } from '@lostgradient/testing';
import type { TransferListItem } from './transfer-list.types.ts';

setupHappyDom();

const { cleanup, fireEvent, render, screen, waitFor, within } =
  await import('@testing-library/svelte');
const { default: TransferList } = await import('./transfer-list.svelte');
const { default: TransferListFixture } = await import('./transfer-list.fixture.svelte');

test('uses the shared option-row cursor with its forced-colors fallback', async () => {
  const [source, rowRecipe] = await Promise.all([
    Bun.file(new URL('./transfer-list.svelte', import.meta.url)).text(),
    Bun.file(
      new URL(import.meta.resolve('@lostgradient/foundation/components/_row-item.css')),
    ).text(),
  ]);

  expect(source).toContain('cinder-_option-row cinder-transfer-list__option');
  expect(rowRecipe).toMatch(
    /@media \(forced-colors: active\)[\s\S]*?\.cinder-_option-row\[data-cinder-active\][\s\S]*?outline: 1px solid Highlight;/,
  );
});

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
});

const items: TransferListItem[] = [
  { id: 'read', label: 'Read' },
  { id: 'write', label: 'Write' },
  { id: 'billing', label: 'Billing', disabled: true },
  { id: 'admin', label: 'Admin' },
];

describe('TransferList', () => {
  test('renders one labelled multiselect listbox with a selection count', () => {
    render(TransferList, {
      props: { items, value: ['read'], label: 'Permissions' },
    });

    const list = screen.getByRole('listbox', { name: 'Permissions' });
    expect(list.getAttribute('aria-multiselectable')).toBe('true');
    expect(within(list).getAllByRole('option')).toHaveLength(4);
    expect(screen.getByText('1 item selected')).toBeTruthy();
    expect(within(list).getByRole('option', { name: /Read/ }).getAttribute('aria-selected')).toBe(
      'true',
    );
  });

  test('reuses the ratified label/value ramp for the header', () => {
    render(TransferList, {
      props: { items, value: ['read'], label: 'Permissions' },
    });

    expect(screen.getByText('Permissions').className).toContain('cinder-_label-text');
    expect(screen.getByText('1 item selected').className).toContain('cinder-_value-text');
  });

  test('draws the one label it is given and no second pane heading', () => {
    render(TransferList, { props: { items, value: ['read'], label: 'Granted Permissions' } });

    // The count describes the one list on screen; the component takes no label for a second pane.
    expect(screen.getByText('1 item selected')).toBeTruthy();
    expect(screen.getAllByText(/Granted Permissions/)).toHaveLength(1);
  });

  test('shows the reason a disabled item cannot be chosen, in the muted text colour', async () => {
    render(TransferList, {
      props: {
        items: [{ id: 'billing', label: 'Billing', description: 'Only owners', disabled: true }],
      },
    });
    const option = screen.getByRole('option', { name: /Billing/ });
    expect(option.getAttribute('aria-disabled')).toBe('true');
    expect(within(option).getByText('Only owners')).toBeTruthy();
    const css = await Bun.file(new URL('./transfer-list.css', import.meta.url)).text();
    expect(css).toMatch(
      /\.cinder-transfer-list__description\s*\{[^}]*color:\s*var\(--cinder-text-muted\);/,
    );
  });

  test('selecting an option updates value and count', async () => {
    const onValueChange = mock(() => {});
    render(TransferList, { props: { items, value: [], onValueChange } });

    await fireEvent.click(screen.getByRole('option', { name: 'Read' }));

    expect(onValueChange).toHaveBeenCalledWith(['read']);
    expect(screen.getByText('1 item selected')).toBeTruthy();
    expect(screen.getByRole('option', { name: /Read/ }).getAttribute('aria-selected')).toBe('true');
    expect(screen.getByRole('alert')).toBeTruthy();
    expect(screen.getByText('1 item selected').getAttribute('aria-live')).toBeNull();
  });

  test('clicking a selected option removes it', async () => {
    const onValueChange = mock(() => {});
    render(TransferList, { props: { items, value: ['read'], onValueChange } });

    await fireEvent.click(screen.getByRole('option', { name: /Read/ }));

    expect(onValueChange).toHaveBeenCalledWith([]);
    expect(screen.getByText('0 items selected')).toBeTruthy();
  });

  test('disabled unselected options cannot be selected', async () => {
    const onValueChange = mock(() => {});
    render(TransferList, { props: { items, value: [], onValueChange } });

    const billing = screen.getByRole('option', { name: 'Billing' });
    expect(billing.getAttribute('aria-disabled')).toBe('true');
    await fireEvent.click(billing);
    expect(onValueChange).not.toHaveBeenCalled();
  });

  test('selected disabled options remain removable', async () => {
    const onValueChange = mock(() => {});
    render(TransferList, { props: { items, value: ['billing'], onValueChange } });

    const billing = screen.getByRole('option', { name: /Billing/ });
    expect(billing.getAttribute('aria-disabled')).toBeNull();
    await fireEvent.click(billing);
    expect(onValueChange).toHaveBeenCalledWith([]);
  });

  test('moves the active descendant after keyboard-removing a disabled selection', async () => {
    render(TransferList, { props: { items, value: ['billing'] } });
    const list = screen.getByRole('listbox');

    await fireEvent.focus(list);
    await fireEvent.keyDown(list, { key: 'ArrowDown' });
    await fireEvent.keyDown(list, { key: 'ArrowDown' });
    expect(
      document.getElementById(list.getAttribute('aria-activedescendant')!)?.textContent,
    ).toContain('Billing');

    await fireEvent.keyDown(list, { key: ' ' });

    expect(
      document.getElementById(list.getAttribute('aria-activedescendant')!)?.textContent,
    ).toContain('Admin');
    expect(screen.getByRole('option', { name: 'Billing' }).getAttribute('aria-disabled')).toBe(
      'true',
    );
  });

  test('supports keyboard navigation and toggling', async () => {
    render(TransferList, { props: { items, value: [] } });
    const list = screen.getByRole('listbox');

    await fireEvent.focus(list);
    expect(list.getAttribute('aria-activedescendant')).toBeTruthy();
    await fireEvent.keyDown(list, { key: 'ArrowDown' });
    await fireEvent.keyDown(list, { key: ' ' });

    expect(screen.getByRole('option', { name: /Write/ }).getAttribute('aria-selected')).toBe(
      'true',
    );
  });

  test('extends and shrinks a range without disturbing other selections', async () => {
    const onValueChange = mock(() => {});
    render(TransferList, { props: { items, value: ['admin'], onValueChange } });
    const list = screen.getByRole('listbox');
    await fireEvent.click(screen.getByRole('option', { name: 'Read' }));
    await fireEvent.keyDown(list, { key: 'ArrowDown', shiftKey: true });
    expect(onValueChange).toHaveBeenLastCalledWith(['admin', 'read', 'write']);
    await fireEvent.keyDown(list, { key: 'ArrowUp', shiftKey: true });
    expect(onValueChange).toHaveBeenLastCalledWith(['admin', 'read']);
    await waitFor(() =>
      expect(screen.getByRole('alert').textContent).toContain('2 items selected'),
    );
    expect(onValueChange).toHaveBeenCalledTimes(3);
  });

  test('shift click and modifier shortcuts respect unavailable items', async () => {
    const onValueChange = mock(() => {});
    render(TransferList, { props: { items, value: [], onValueChange } });
    const list = screen.getByRole('listbox');
    await fireEvent.click(screen.getByRole('option', { name: 'Read' }));
    await fireEvent.click(screen.getByRole('option', { name: 'Admin' }), { shiftKey: true });
    expect(onValueChange).toHaveBeenLastCalledWith(['read', 'write', 'admin']);
    await fireEvent.click(screen.getByRole('option', { name: /Write/ }), { metaKey: true });
    expect(onValueChange).toHaveBeenLastCalledWith(['read', 'admin']);
    await fireEvent.keyDown(list, { key: 'a', ctrlKey: true });
    expect(onValueChange).toHaveBeenLastCalledWith(['read', 'write', 'admin']);
    expect(onValueChange).toHaveBeenCalledTimes(4);
  });

  test('modifier space toggles one item and select all keeps a selected unavailable item', async () => {
    const onValueChange = mock(() => {});
    render(TransferList, { props: { items, value: ['billing'], onValueChange } });
    const list = screen.getByRole('listbox');
    await fireEvent.focus(list);
    await fireEvent.keyDown(list, { key: ' ', metaKey: true });
    expect(onValueChange).toHaveBeenLastCalledWith(['billing', 'read']);
    await fireEvent.keyDown(list, { key: 'a', metaKey: true });
    expect(onValueChange).toHaveBeenLastCalledWith(['read', 'write', 'billing', 'admin']);
    expect(onValueChange).toHaveBeenCalledTimes(2);
  });

  test('reconciles the active descendant when parent items change', async () => {
    const { rerender } = render(TransferList, { props: { items, value: [] } });
    const list = screen.getByRole('listbox');

    await fireEvent.focus(list);
    await fireEvent.keyDown(list, { key: 'ArrowDown' });
    expect(
      document.getElementById(list.getAttribute('aria-activedescendant')!)?.textContent,
    ).toContain('Write');

    await rerender({
      items: items.map((item) => (item.id === 'write' ? { ...item, disabled: true } : item)),
      value: [],
    });

    expect(
      document.getElementById(list.getAttribute('aria-activedescendant')!)?.textContent,
    ).toContain('Read');
    await fireEvent.keyDown(list, { key: ' ' });
    expect(screen.getByRole('option', { name: /Read/ }).getAttribute('aria-selected')).toBe('true');
  });

  test('bind:value receives selection updates', async () => {
    render(TransferListFixture);
    expect(screen.getByTestId('value').textContent).toBe('read');
    await fireEvent.click(screen.getByRole('option', { name: 'Write' }));
    expect(screen.getByTestId('value').textContent).toBe('read,write');
  });

  test('deduplicates item IDs and drops unknown selected IDs', () => {
    render(TransferList, {
      props: {
        items: [
          { id: 'read', label: 'Read' },
          { id: 'read', label: 'Duplicate read' },
        ],
        value: ['read', 'missing', 'read'],
      },
    });

    expect(screen.getAllByRole('option')).toHaveLength(1);
    expect(screen.queryByText('Duplicate read')).toBeNull();
    expect(screen.getByText('1 item selected')).toBeTruthy();
  });
});

describe('TransferList layout', () => {
  test('is held to a readable measure and hugs a short list', async () => {
    const css = await Bun.file(new URL('./transfer-list.css', import.meta.url)).text();
    expect(/\.cinder-transfer-list \{([^}]*)\}/.exec(css)?.[1]).toContain('max-inline-size: 28rem');
    expect(/\.cinder-transfer-list__list \{([^}]*)\}/.exec(css)?.[1]).toContain(
      'min-block-size: 6rem',
    );
  });

  test('with an option active the list draws no ring of its own, so keyboard focus is one indicator', async () => {
    const css = await Bun.file(new URL('./transfer-list.css', import.meta.url)).text();
    const rule =
      /\.cinder-transfer-list__list:focus-visible:has\(> \[data-cinder-active\]\) \{([^}]*)\}/.exec(
        css,
      )?.[1] ?? '';
    expect(rule).toContain('box-shadow: var(--_cinder-transfer-list-scroll-shadow, none)');
    expect(rule).toContain('outline-color: transparent');
  });
});

test('the default label names the one list without promising a source pane', () => {
  render(TransferList, { props: { items } });
  expect(screen.getByRole('listbox', { name: 'Items' })).toBeTruthy();
});

describe('TransferList selected and disabled rows', () => {
  test('a selected row draws a start bar and a disabled label sits above the disabled ink', async () => {
    const css = await Bun.file(new URL('./transfer-list.css', import.meta.url)).text();
    expect(css).toMatch(
      /__option\[aria-selected='true'\]::before \{[^}]*inset-block: 0;[^}]*background: var\(--cinder-accent-solid\);/,
    );
    expect(css).toMatch(
      /__option\[aria-disabled='true'\] \{\s*color: color-mix\(in oklab, var\(--cinder-text-disabled\), var\(--cinder-text-muted\) 50%\);/,
    );
  });
});
