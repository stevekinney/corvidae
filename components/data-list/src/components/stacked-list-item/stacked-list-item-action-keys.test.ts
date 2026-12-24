/// <reference lib="dom" />
import { afterAll, afterEach, describe, expect, test } from 'bun:test';

import { setupHappyDom } from '@lostgradient/testing';

setupHappyDom();

// A controllable `matchMedia`, so a test can move the row between buttons and a menu.
type Listener = (event: Event) => void;
const listeners = new Set<Listener>();
let phone = false;
const originalMatchMedia = Object.getOwnPropertyDescriptor(window, 'matchMedia');
Object.defineProperty(window, 'matchMedia', {
  configurable: true,
  value: (query: string) => ({
    media: query,
    get matches() {
      return phone && query.includes('width <');
    },
    addEventListener: (_type: string, listener: Listener) => listeners.add(listener),
    removeEventListener: (_type: string, listener: Listener) => listeners.delete(listener),
    addListener: (listener: Listener) => listeners.add(listener),
    removeListener: (listener: Listener) => listeners.delete(listener),
  }),
});
afterAll(() => {
  if (originalMatchMedia) Object.defineProperty(window, 'matchMedia', originalMatchMedia);
  else Reflect.deleteProperty(window, 'matchMedia');
});

const { render, cleanup, fireEvent } = await import('@testing-library/svelte');
const { createRawSnippet, flushSync, tick } = await import('svelte');
const { default: StackedListItem } = await import('./stacked-list-item.svelte');

const fired: string[] = [];
const action = (name: string, key: string | undefined = name) => ({
  label: name,
  ...(key === undefined ? {} : { key }),
  onclick: () => fired.push(name),
});
const unkeyed = (name: string) => ({ label: name, onclick: () => fired.push(name) });
type Action = (ReturnType<typeof action> | ReturnType<typeof unkeyed>) & { href?: string };

function setPhone(next: boolean): void {
  phone = next;
  for (const listener of listeners) listener(new Event('change'));
  flushSync();
}

afterEach(() => {
  cleanup();
  setPhone(false);
  document.body.replaceChildren();
  fired.length = 0;
});

async function settle(): Promise<void> {
  await tick();
  await tick();
}

/** What Enter or Space on the focused element does: a button or link is clicked, a row is not. */
async function press(): Promise<void> {
  for (const key of ['Enter', ' ']) {
    const focused = document.activeElement as HTMLElement;
    await fireEvent.keyDown(focused, { key });
    if (focused.matches('button, a')) await fireEvent.click(focused);
  }
}

function row(actions: Action[]) {
  const title = createRawSnippet(() => ({ render: () => '<span>Row</span>' }));
  const view = render(StackedListItem, { props: { title, actions } });
  const button = (name: string) =>
    [...document.querySelectorAll<HTMLElement>('button, a')].find(
      (candidate) => candidate.textContent.trim() === name,
    )!;
  const change = async (next: Action[]) => {
    await view.rerender({ actions: next });
    await settle();
  };
  const item = view.container.querySelector('li')!;
  const trigger = () => view.container.querySelector<HTMLElement>('[aria-haspopup="menu"]')!;
  const openMenu = async () => {
    await fireEvent.click(trigger());
    await settle();
  };
  return { ...view, button, change, item, trigger, openMenu };
}

const changes = [
  ['an action arrives before the focused one', ['choose'], 'choose', ['forget', 'choose']],
  ['the focused action is replaced', ['drain', 'choose'], 'drain', ['forget', 'choose']],
  ['the focused action goes and another slides down', ['drain', 'choose'], 'drain', ['choose']],
  ['every action goes', ['drain'], 'drain', []],
] as const;

describe('StackedListItem action keys', () => {
  test.each(changes)('buttons: when %s, no other action fires', async (_, before, held, after) => {
    const view = row(before.map((name) => action(name)));
    view.button(held).focus();

    await view.change(after.map((name) => action(name)));

    const stays = (after as readonly string[]).includes(held);
    expect(document.activeElement === (stays ? view.button(held) : view.item)).toBe(true);
    await press();
    expect(fired).toEqual(stays ? [held, held] : []);
  });

  test('buttons: a moved button keeps focus', async () => {
    const view = row([action('x'), action('y')]);
    const held = view.button('x');
    held.focus();

    await view.change([action('y'), action('x')]);

    expect(document.activeElement === held).toBe(true);
  });

  test('a button without a key keeps focus when it changes its label in place', async () => {
    const view = row([unkeyed('Pause')]);
    const held = view.button('Pause');
    held.focus();

    await view.change([unkeyed('Resume')]);

    expect(document.activeElement === held).toBe(true);
    await press();
    expect(fired).toEqual(['Resume', 'Resume']);
  });

  test('a keyed action that becomes a link keeps focus', async () => {
    const view = row([action('open')]);
    view.button('open').focus();

    await view.change([{ ...action('open'), href: '#open' }]);

    expect(document.activeElement === view.button('open')).toBe(true);
  });

  test('keyed and unkeyed actions mix in one row', async () => {
    const view = row([action('drain'), unkeyed('Pause')]);
    view.button('drain').focus();

    await view.change([unkeyed('Pause')]);
    await press();

    expect(document.activeElement === view.item).toBe(true);
    expect(fired).toEqual([]);
  });

  test('two actions with one key are drawn, and tied to their positions', async () => {
    const view = row([action('first', 'same'), action('second', 'same')]);
    expect(view.button('first')).toBeDefined();
    const held = view.button('second');
    held.focus();

    await view.change([action('first', 'same'), action('other', 'same')]);
    expect(document.activeElement === held).toBe(true);

    await view.change([action('third', 'same')]);
    expect(document.activeElement === view.item).toBe(true);
  });

  test('a key that becomes shared does not hand its button to the newcomer', async () => {
    const view = row([action('retry')]);
    view.button('retry').focus();

    await view.change([action('clear', 'retry'), action('retry')]);
    await press();

    expect(fired).toEqual([]);
    expect(document.activeElement === view.item).toBe(true);
  });

  test('the row stops being focusable once focus leaves it', async () => {
    const view = row([action('drain')]);
    view.button('drain').focus();

    await view.change([]);
    expect(view.item.getAttribute('tabindex')).toBe('-1');
    view.item.blur();

    expect(view.item.hasAttribute('tabindex')).toBe(false);
  });

  test('leaves focus where it was moved on purpose', async () => {
    const elsewhere = document.body.appendChild(document.createElement('input'));
    const view = row([action('drain')]);
    view.button('drain').focus();

    const changing = view.rerender({ actions: [] });
    flushSync();
    elsewhere.focus();
    await changing;
    await settle();

    expect(document.activeElement === elsewhere).toBe(true);
  });

  test.each(changes.slice(1, 3))(
    'open menu: when %s, no other action fires and focus stays on the menu',
    async (_, before, held, after) => {
      setPhone(true);
      const names = [...before, 'more'];
      const view = row(names.map((name) => action(name)));
      await view.openMenu();
      view.button(held).focus();

      await view.change([...after, 'more'].map((name) => action(name)));

      expect(document.activeElement?.getAttribute('role')).toBe('menu');
      await press();
      expect(fired).toEqual([]);
    },
  );

  test('open menu: a focused item keeps focus when another arrives before it', async () => {
    setPhone(true);
    const view = row([action('choose'), action('more')]);
    await view.openMenu();
    view.button('choose').focus();

    await view.change([action('forget'), action('choose'), action('more')]);
    await press();

    expect(fired).toEqual(['choose']);
  });

  test('the menu gives way to the row when every action goes', async () => {
    setPhone(true);
    const view = row([action('a'), action('b')]);
    await view.openMenu();
    view.button('a').focus();

    await view.change([]);

    expect(document.activeElement === view.item).toBe(true);
  });

  test('a button that moves into the menu hands focus to the menu trigger', async () => {
    const view = row([action('a'), action('b')]);
    view.button('b').focus();

    setPhone(true);
    await settle();

    expect(document.activeElement === view.trigger()).toBe(true);
    expect(fired).toEqual([]);
  });

  test('a keyed menu item that comes out as a button keeps focus', async () => {
    setPhone(true);
    const view = row([action('a'), action('b')]);
    await view.openMenu();
    view.button('b').focus();

    setPhone(false);
    await settle();

    expect(document.activeElement === view.button('b')).toBe(true);
  });

  test('a focused menu trigger that goes away hands focus to the row', async () => {
    setPhone(true);
    const view = row([action('a'), action('b')]);
    view.trigger().focus();

    setPhone(false);
    await settle();

    expect(document.activeElement === view.item).toBe(true);
  });
});
