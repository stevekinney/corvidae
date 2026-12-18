/// <reference lib="dom" />
import { afterEach, beforeEach, describe, expect, mock, test } from 'bun:test';

import { requiredInstance, setupHappyDom } from '@lostgradient/testing';

setupHappyDom();

const computePositionSpy = mock(async () => ({
  x: 12,
  y: 34,
  placement: 'bottom-start',
  middlewareData: {},
}));
const autoUpdateTeardown = mock(() => {});
const autoUpdateSpy = mock((_anchor: unknown, _panel: HTMLElement, update: () => void) => {
  update();
  return autoUpdateTeardown;
});
const middlewareSpy = mock((options: unknown) => ({ name: 'middleware', options, fn: () => ({}) }));

mock.module('@floating-ui/dom', () => ({
  arrow: middlewareSpy,
  computePosition: computePositionSpy,
  autoUpdate: autoUpdateSpy,
  flip: middlewareSpy,
  shift: middlewareSpy,
  offset: middlewareSpy,
  size: middlewareSpy,
}));

const { cleanup, fireEvent, render, waitFor } = await import('@testing-library/svelte');
const { tick, flushSync } = await import('svelte');
const { resetEscapeStack } = await import('@lostgradient/foundation/_internal/overlay.ts');
const { default: CommandMenuHostFixture } =
  await import('../../test/fixtures/command-menu-host-fixture.svelte');
const { default: CommandMenuCaretSourceFixture } =
  await import('../../test/fixtures/command-menu-caret-source-fixture.svelte');

type VirtualReference = { getBoundingClientRect(): DOMRectReadOnly; contextElement?: Element };

function queryMenu() {
  return document.body.querySelector<HTMLElement>('.cinder-command-menu');
}

function activeOptionText() {
  return queryMenu()?.querySelector('[aria-selected="true"]')?.textContent?.trim() ?? null;
}

async function settle() {
  await Promise.resolve();
  await tick();
}

/** The reference element of the most recent `computePosition` call. */
function latestReference(): VirtualReference {
  const call = computePositionSpy.mock.calls.at(-1) as unknown as [VirtualReference] | undefined;
  if (!call) throw new Error('Expected a computePosition call.');
  return call[0];
}

function rectOf(left: number, top: number) {
  return new DOMRect(left, top, 2, 18);
}

beforeEach(() => {
  computePositionSpy.mockClear();
  autoUpdateSpy.mockClear();
  autoUpdateTeardown.mockClear();
  resetEscapeStack();
});

afterEach(() => {
  cleanup();
  document.body.innerHTML = '';
});

// Drives the same keyboard script against a text field and a caret source, so "behaves exactly as
// a text field" is one table with two columns instead of two sets of hand-copied assertions.
type KeyboardDriver = {
  name: string;
  /** What an unmodified Tab does while the menu is open and an option is active. */
  tab: 'left to the host' | 'selects the active option';
  /** Renders the host, types a trigger that opens the menu, and returns the key target. */
  open(options: {
    onSelected(value: string, query: string): void;
    onDismissed(): void;
  }): Promise<HTMLElement>;
};

const textFieldDriver: KeyboardDriver = {
  name: 'text field anchor',
  tab: 'left to the host',
  async open({ onSelected, onDismissed }) {
    const { getByTestId } = render(CommandMenuHostFixture, {
      fieldKind: 'textarea',
      onSelected,
      onDismissed,
    });
    const host = requiredInstance(getByTestId('host'), HTMLTextAreaElement);
    await fireEvent.input(host, { target: { value: '/' } });
    host.setSelectionRange(1, 1);
    await fireEvent.keyUp(host, { key: '/' });
    await waitFor(() => expect(queryMenu()).not.toBeNull());
    return host;
  },
};

const caretSourceDriver: KeyboardDriver = {
  name: 'caret source anchor',
  tab: 'selects the active option',
  async open({ onSelected, onDismissed }) {
    const { getByTestId } = render(CommandMenuCaretSourceFixture, {
      getRect: () => rectOf(10, 20),
      onSelected,
      onDismissed,
    });
    const host = requiredInstance(getByTestId('host'), HTMLDivElement);
    host.textContent = '/';
    await fireEvent.input(host);
    await waitFor(() => expect(queryMenu()).not.toBeNull());
    return host;
  },
};

describe.each([textFieldDriver, caretSourceDriver])('CommandMenu keys: $name', (driver) => {
  let stopHostHandling: AbortController | undefined;

  afterEach(() => {
    stopHostHandling?.abort();
  });

  async function openMenu() {
    const selected: Array<{ value: string; query: string }> = [];
    const dismissed: string[] = [];
    const bubbled: string[] = [];
    const host = await driver.open({
      onSelected: (value, query) => selected.push({ value, query }),
      onDismissed: () => dismissed.push('dismissed'),
    });
    // A host's own handling of a key sits above the editing surface, in the bubble phase.
    stopHostHandling = new AbortController();
    document.body.addEventListener('keydown', (event) => bubbled.push(event.key), {
      signal: stopHostHandling.signal,
    });
    return { host, selected, dismissed, bubbled };
  }

  test('ArrowDown and ArrowUp move the active option and are default-prevented', async () => {
    const { host } = await openMenu();
    // The first option is active as soon as the list registers.
    expect(activeOptionText()).toBe('Alpha');

    expect(await fireEvent.keyDown(host, { key: 'ArrowDown' })).toBe(false);
    await settle();
    expect(activeOptionText()).toBe('Beta');

    expect(await fireEvent.keyDown(host, { key: 'ArrowUp' })).toBe(false);
    await settle();
    expect(activeOptionText()).toBe('Alpha');
    expect(queryMenu()).not.toBeNull();
  });

  test('Home and End jump to the first and last option and are default-prevented', async () => {
    const { host } = await openMenu();

    expect(await fireEvent.keyDown(host, { key: 'End' })).toBe(false);
    await settle();
    expect(activeOptionText()).toBe('Beta');

    expect(await fireEvent.keyDown(host, { key: 'Home' })).toBe(false);
    await settle();
    expect(activeOptionText()).toBe('Alpha');
  });

  test('Enter selects the active option and the host does not also see the key', async () => {
    const { host, selected, bubbled } = await openMenu();
    await fireEvent.keyDown(host, { key: 'ArrowDown' });
    await settle();
    bubbled.length = 0;

    expect(await fireEvent.keyDown(host, { key: 'Enter' })).toBe(false);

    expect(selected).toEqual([{ value: 'beta', query: '' }]);
    expect(bubbled).toEqual([]);
  });

  test('Escape dismisses the menu and the host does not also see the key', async () => {
    const { host, dismissed, bubbled } = await openMenu();
    bubbled.length = 0;

    expect(await fireEvent.keyDown(host, { key: 'Escape' })).toBe(false);
    flushSync();

    expect(dismissed).toEqual(['dismissed']);
    expect(queryMenu()).toBeNull();
    expect(bubbled).toEqual([]);
  });

  test.if(driver.tab === 'selects the active option')(
    'Tab selects the active option, is default-prevented, and the host does not also see the key',
    async () => {
      const { host, selected, dismissed, bubbled } = await openMenu();
      await fireEvent.keyDown(host, { key: 'ArrowDown' });
      await settle();
      bubbled.length = 0;

      // `fireEvent` resolves to false when the event was default-prevented, so focus stays put.
      expect(await fireEvent.keyDown(host, { key: 'Tab' })).toBe(false);

      expect(selected).toEqual([{ value: 'beta', query: '' }]);
      expect(dismissed).toEqual([]);
      expect(bubbled).toEqual([]);
    },
  );

  test.if(driver.tab === 'selects the active option')(
    'Shift+Tab and other modified Tab presses are never taken',
    async () => {
      const { host, selected, bubbled } = await openMenu();
      bubbled.length = 0;

      for (const modifier of ['shiftKey', 'altKey', 'ctrlKey', 'metaKey'] as const) {
        expect(await fireEvent.keyDown(host, { key: 'Tab', [modifier]: true })).toBe(true);
      }

      expect(selected).toEqual([]);
      expect(bubbled).toEqual(['Tab', 'Tab', 'Tab', 'Tab']);
    },
  );

  test.if(driver.tab === 'left to the host')(
    'Tab is left to the host: nothing is selected, dismissed, moved or default-prevented',
    async () => {
      const { host, selected, dismissed, bubbled } = await openMenu();
      await fireEvent.keyDown(host, { key: 'ArrowDown' });
      await settle();
      bubbled.length = 0;

      expect(await fireEvent.keyDown(host, { key: 'Tab' })).toBe(true);
      await settle();

      expect(activeOptionText()).toBe('Beta');
      expect(selected).toEqual([]);
      expect(dismissed).toEqual([]);
      expect(queryMenu()).not.toBeNull();
      expect(bubbled).toEqual(['Tab']);
    },
  );

  test('keys pressed during IME composition navigate, select and dismiss nothing', async () => {
    const { host, selected, dismissed } = await openMenu();
    await fireEvent.keyDown(host, { key: 'ArrowDown' });
    await settle();

    await fireEvent.compositionStart(host);
    for (const key of ['ArrowDown', 'ArrowUp', 'Home', 'End', 'Enter', 'Tab', 'Escape']) {
      // `isComposing` is how a browser reports composition; keyCode 229 is how an IME that does
      // not set it reports it.
      const composing = new KeyboardEvent('keydown', {
        key,
        isComposing: true,
        bubbles: true,
        cancelable: true,
      });
      host.dispatchEvent(composing);
      expect(composing.defaultPrevented).toBe(false);

      const processing = new KeyboardEvent('keydown', {
        key,
        keyCode: 229,
        bubbles: true,
        cancelable: true,
      });
      host.dispatchEvent(processing);
      expect(processing.defaultPrevented).toBe(false);
    }
    await settle();

    expect(activeOptionText()).toBe('Beta');
    expect(selected).toEqual([]);
    expect(dismissed).toEqual([]);
    expect(queryMenu()).not.toBeNull();
  });
});

describe('CommandMenu caret source anchor', () => {
  test('opens against a contenteditable host and positions from the supplied rectangle', async () => {
    const { getByTestId } = render(CommandMenuCaretSourceFixture, {
      getRect: () => rectOf(120, 340),
    });
    const host = requiredInstance(getByTestId('host'), HTMLDivElement);
    host.focus();

    host.textContent = '/';
    await fireEvent.input(host);
    await waitFor(() => expect(computePositionSpy).toHaveBeenCalled());

    expect(queryMenu()).not.toBeNull();
    const reference = latestReference();
    expect(reference.getBoundingClientRect()).toEqual(rectOf(120, 340));
    expect(reference.contextElement).toBe(host);
    expect(document.activeElement).toBe(host);
  });

  test('repositions when the host reports a different rectangle', async () => {
    let current = rectOf(10, 20);
    const { getByTestId, rerender } = render(CommandMenuCaretSourceFixture, {
      getRect: () => current,
    });
    const host = requiredInstance(getByTestId('host'), HTMLDivElement);
    host.textContent = '/';
    await fireEvent.input(host);
    await waitFor(() => expect(computePositionSpy).toHaveBeenCalled());
    expect(latestReference().getBoundingClientRect()).toEqual(rectOf(10, 20));

    // The same source object moves with the host's caret: the next input reads it again.
    current = rectOf(50, 60);
    computePositionSpy.mockClear();
    host.textContent = '/a';
    await fireEvent.input(host);
    await waitFor(() => expect(computePositionSpy).toHaveBeenCalled());
    expect(latestReference().getBoundingClientRect()).toEqual(rectOf(50, 60));

    // A new source object, as a host that derives one from its editor's caret hands over.
    computePositionSpy.mockClear();
    await rerender({ getRect: () => rectOf(70, 80) });
    await waitFor(() => expect(computePositionSpy).toHaveBeenCalled());
    expect(latestReference().getBoundingClientRect()).toEqual(rectOf(70, 80));
  });

  test('falls back to the host element when the source has no rectangle', async () => {
    const { getByTestId } = render(CommandMenuCaretSourceFixture, { getRect: () => null });
    const host = requiredInstance(getByTestId('host'), HTMLDivElement);
    host.textContent = '/';
    await fireEvent.input(host);
    await waitFor(() => expect(computePositionSpy).toHaveBeenCalled());

    expect(latestReference().getBoundingClientRect()).toEqual(host.getBoundingClientRect());
  });

  test('gives the host the combobox semantics while open and takes them back on close', async () => {
    const { getByTestId } = render(CommandMenuCaretSourceFixture, {
      getRect: () => rectOf(10, 20),
    });
    const host = requiredInstance(getByTestId('host'), HTMLDivElement);
    host.textContent = '/';
    await fireEvent.input(host);
    await waitFor(() => expect(queryMenu()).not.toBeNull());

    expect(host.getAttribute('role')).toBe('combobox');
    expect(host.getAttribute('aria-expanded')).toBe('true');
    expect(host.getAttribute('aria-controls')).toBe(
      document.body.querySelector('[role="listbox"]')?.id ?? null,
    );

    await fireEvent.keyDown(host, { key: 'Escape' });
    flushSync();
    expect(host.getAttribute('role')).toBe('textbox');
    expect(host.hasAttribute('aria-expanded')).toBe(false);
    expect(host.hasAttribute('aria-controls')).toBe(false);
  });

  test('lifts aria-multiline off a multi-line host while it is a combobox, then puts it back', async () => {
    // A combobox does not support aria-multiline, so axe fails a multi-line textbox host that
    // keeps it while the menu is open (a `contenteditable` editor is one).
    const { getByTestId } = render(CommandMenuCaretSourceFixture, {
      getRect: () => rectOf(10, 20),
    });
    const host = requiredInstance(getByTestId('host'), HTMLDivElement);
    host.setAttribute('aria-multiline', 'true');
    host.textContent = '/';
    await fireEvent.input(host);
    await waitFor(() => expect(queryMenu()).not.toBeNull());

    expect(host.getAttribute('role')).toBe('combobox');
    expect(host.hasAttribute('aria-multiline')).toBe(false);

    await fireEvent.keyDown(host, { key: 'Escape' });
    flushSync();
    expect(host.getAttribute('role')).toBe('textbox');
    expect(host.getAttribute('aria-multiline')).toBe('true');
  });

  test('onStateChange reports the listbox id and the active option id', async () => {
    const states: Array<{ listboxId: string; activeItemId: string | null }> = [];
    const { getByTestId } = render(CommandMenuCaretSourceFixture, {
      getRect: () => rectOf(10, 20),
      onStateChanged: (listboxId: string, activeItemId: string | null) =>
        states.push({ listboxId, activeItemId }),
    });
    const host = requiredInstance(getByTestId('host'), HTMLDivElement);
    host.textContent = '/';
    await fireEvent.input(host);
    await waitFor(() => expect(queryMenu()).not.toBeNull());

    await fireEvent.keyDown(host, { key: 'ArrowDown' });
    await settle();

    const listbox = document.body.querySelector('[role="listbox"]');
    const activeOption = queryMenu()?.querySelector('[aria-selected="true"]');
    expect(listbox?.id).toBeTruthy();
    expect(activeOption?.id).toBeTruthy();
    expect(states.at(-1)).toEqual({ listboxId: listbox!.id, activeItemId: activeOption!.id });
    expect(host.getAttribute('aria-controls')).toBe(listbox!.id);
    expect(host.getAttribute('aria-activedescendant')).toBe(activeOption!.id);
  });

  test('Escape keeps the menu dismissed until the caret or the query changes', async () => {
    let current = rectOf(10, 20);
    const { getByTestId } = render(CommandMenuCaretSourceFixture, { getRect: () => current });
    const host = requiredInstance(getByTestId('host'), HTMLDivElement);
    host.textContent = '/a';
    await fireEvent.input(host);
    await waitFor(() => expect(queryMenu()).not.toBeNull());

    await fireEvent.keyDown(host, { key: 'Escape' });
    flushSync();
    expect(queryMenu()).toBeNull();

    // The host re-evaluates its trigger on key release; nothing moved, so the latch holds.
    await fireEvent.keyUp(host, { key: 'Escape' });
    await settle();
    expect(queryMenu()).toBeNull();

    current = rectOf(30, 20);
    await fireEvent.keyUp(host, { key: 'ArrowRight' });
    await waitFor(() => expect(queryMenu()).not.toBeNull());
  });

  test('keeps listeners and focus on the host element when the source object is replaced', async () => {
    const { getByTestId, rerender } = render(CommandMenuCaretSourceFixture, {
      getRect: () => rectOf(10, 20),
    });
    const host = requiredInstance(getByTestId('host'), HTMLDivElement);
    host.textContent = '/';
    await fireEvent.input(host);
    await waitFor(() => expect(queryMenu()).not.toBeNull());

    await fireEvent.compositionStart(host);
    await rerender({ getRect: () => rectOf(40, 50) });
    await settle();

    expect(host.getAttribute('role')).toBe('combobox');
    const composing = new KeyboardEvent('keydown', {
      key: 'ArrowDown',
      isComposing: true,
      bubbles: true,
      cancelable: true,
    });
    host.dispatchEvent(composing);
    expect(composing.defaultPrevented).toBe(false);
    expect(await fireEvent.keyDown(host, { key: 'ArrowDown' })).toBe(false);
    await settle();
    expect(activeOptionText()).toBe('Beta');
  });
});
