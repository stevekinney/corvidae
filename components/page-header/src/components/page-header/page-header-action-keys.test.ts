/// <reference lib="dom" />
import { afterEach, describe, expect, test } from 'bun:test';

import { setupHappyDom } from '@lostgradient/testing';

setupHappyDom();

const { render, cleanup, fireEvent } = await import('@testing-library/svelte');
const { tick } = await import('svelte');
const { default: PageHeader } = await import('./page-header.svelte');

const fired: string[] = [];
type Options = { key?: string; decision?: boolean };
const action = (name: string, options: Options = {}) => ({
  label: name,
  key: name,
  onclick: () => fired.push(name),
  ...options,
});
const decision = (name: string, options: Options = {}) =>
  action(name, { decision: true, ...options });
const unkeyed = (name: string, isDecision = false) => ({
  label: name,
  decision: isDecision,
  onclick: () => fired.push(name),
});
type Action = ReturnType<typeof action> | ReturnType<typeof unkeyed>;

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
  fired.length = 0;
});

async function settle(): Promise<void> {
  await tick();
  await tick();
}

/** What Enter or Space on the focused element does: a button or link is clicked, nothing else. */
async function press(): Promise<void> {
  for (const key of ['Enter', ' ']) {
    const focused = document.activeElement as HTMLElement;
    await fireEvent.keyDown(focused, { key });
    if (focused.matches('button, a')) await fireEvent.click(focused);
  }
}

function header(overflow: Action[], props: { variant?: 'large'; collapsed?: boolean } = {}) {
  const view = render(PageHeader, { props: { title: 'Page', overflow, ...props } });
  const root = view.container.querySelector<HTMLElement>('.cinder-page-header')!;
  const button = (name: string, within: ParentNode = document) =>
    [...within.querySelectorAll<HTMLElement>('button, a')].find(
      (candidate) => candidate.textContent.trim() === name,
    )!;
  const change = async (next: Action[]) => {
    await view.rerender({ overflow: next });
    await settle();
  };
  const trigger = () => view.container.querySelector<HTMLElement>('[aria-haspopup="menu"]')!;
  const openMenu = async () => {
    await fireEvent.click(trigger());
    await settle();
  };
  return { ...view, root, button, change, trigger, openMenu };
}

const changes = [
  ['an action arrives before the focused one', ['deny'], 'deny', ['approve', 'deny']],
  ['the focused action is replaced', ['cancel', 'edit'], 'cancel', ['resume', 'edit']],
  ['the focused action goes and another slides down', ['cancel', 'edit'], 'cancel', ['edit']],
  ['every action goes', ['cancel'], 'cancel', []],
] as const;

describe('PageHeader overflow action keys', () => {
  test.each(changes)(
    'decisions: when %s, no other action fires',
    async (_, before, held, after) => {
      const view = header(before.map((name) => decision(name)));
      view.button(held).focus();

      await view.change(after.map((name) => decision(name)));

      const stays = (after as readonly string[]).includes(held);
      expect(document.activeElement === (stays ? view.button(held) : view.root)).toBe(true);
      await press();
      expect(fired).toEqual(stays ? [held, held] : []);
    },
  );

  test.each(changes.slice(1, 3))(
    'open menu: when %s, no other action fires and focus stays on the menu',
    async (_, before, held, after) => {
      const view = header([...before, 'more'].map((name) => action(name)));
      await view.openMenu();
      view.button(held).focus();

      await view.change([...after, 'more'].map((name) => action(name)));

      expect(document.activeElement?.getAttribute('role')).toBe('menu');
      await press();
      expect(fired).toEqual([]);
    },
  );

  test('open menu: a focused item keeps focus when another arrives before it', async () => {
    const view = header([action('rename')]);
    await view.openMenu();
    view.button('rename').focus();

    await view.change([action('delete'), action('rename')]);
    await press();

    expect(fired).toEqual(['rename']);
  });

  test('a menu that empties hands focus to the header', async () => {
    const view = header([action('rename')]);
    await view.openMenu();
    view.button('rename').focus();

    await view.change([]);

    expect(document.activeElement === view.root).toBe(true);
    expect(view.root.getAttribute('tabindex')).toBe('-1');
  });

  test('a decision that moves into the menu hands focus to the menu trigger', async () => {
    const view = header([decision('cancel'), action('rename')]);
    view.button('cancel').focus();

    await view.change([action('cancel'), action('rename')]);

    // The trigger opens the menu when pressed, which chooses nothing.
    expect(document.activeElement === view.trigger()).toBe(true);
    expect(fired).toEqual([]);
  });

  test('a press still held when focus reaches the menu trigger does not open the menu', async () => {
    const view = header([decision('cancel'), action('rename')]);
    view.button('cancel').focus();
    await view.change([action('cancel'), action('rename')]);

    // A held key repeats; a browser clicks the button for each repeat that is not prevented.
    for (const key of ['Enter', ' ']) {
      expect(await fireEvent.keyDown(view.trigger(), { key, repeat: true })).toBe(false);
    }
  });

  test('a keyed menu item that comes out as a decision keeps focus', async () => {
    const view = header([action('cancel'), action('rename')]);
    await view.openMenu();
    view.button('cancel').focus();

    await view.change([decision('cancel'), action('rename')]);
    await press();

    expect(fired).toEqual(['cancel', 'cancel']);
  });

  test('a button without a key keeps focus when it changes its label in place', async () => {
    const view = header([unkeyed('Pause', true)]);
    const held = view.button('Pause');
    held.focus();

    await view.change([unkeyed('Resume', true)]);
    await press();

    expect(document.activeElement === held).toBe(true);
    expect(fired).toEqual(['Resume', 'Resume']);
  });

  test('keyed and unkeyed actions mix', async () => {
    const view = header([decision('cancel'), unkeyed('Pause', true)]);
    view.button('cancel').focus();

    await view.change([unkeyed('Pause', true)]);
    await press();

    expect(document.activeElement === view.root).toBe(true);
    expect(fired).toEqual([]);
  });

  test('two actions with one key are drawn, as decisions or in the menu', async () => {
    const view = header([
      decision('first', { key: 'same' }),
      decision('second', { key: 'same' }),
      action('third', { key: 'same' }),
      action('fourth', { key: 'same' }),
    ]);
    await view.openMenu();
    for (const name of ['first', 'second', 'third', 'fourth']) {
      expect(view.button(name)).toBeDefined();
    }
  });

  test('a key shared between a decision and a menu item identifies neither', async () => {
    const view = header([decision('retry')]);
    view.button('retry').focus();

    await view.change([decision('clear', { key: 'retry' }), action('old', { key: 'retry' })]);
    await press();

    expect(fired).toEqual([]);
  });

  // `collapsed` is the state in which the bar shows and its buttons can hold focus.
  test('the sticky bar of a large title does not give its focused button to another', async () => {
    const view = header([decision('approve'), decision('deny')], {
      variant: 'large',
      collapsed: true,
    });
    const bar = view.container.querySelector<HTMLElement>('.cinder-page-header__bar')!;
    view.button('approve', bar).focus();

    await view.change([decision('deny')]);
    await press();

    expect(fired).toEqual([]);
    expect(document.activeElement === view.root).toBe(true);
  });

  test('a keyed button of the sticky bar stays in the bar', async () => {
    const view = header([decision('approve')], { variant: 'large', collapsed: true });
    const bar = view.container.querySelector<HTMLElement>('.cinder-page-header__bar')!;
    const held = view.button('approve', bar);
    held.focus();

    await view.change([decision('deny'), decision('approve')]);

    expect(document.activeElement === held).toBe(true);
  });
});
