/// <reference lib="dom" />
import { afterEach, describe, expect, test } from 'bun:test';

import { setupHappyDom } from '@lostgradient/testing';

setupHappyDom();

const { render, cleanup, fireEvent } = await import('@testing-library/svelte');
const { tick } = await import('svelte');
const { default: EmptyState } = await import('./empty-state.svelte');

const fired: string[] = [];
const action = (name: string, key: string = name) => ({
  label: name,
  key,
  onclick: () => fired.push(name),
});
const unkeyed = (name: string) => ({ label: name, onclick: () => fired.push(name) });
type Action = (ReturnType<typeof action> | ReturnType<typeof unkeyed>) & { href?: string };

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
  fired.length = 0;
});

/** What Enter or Space on the focused element does: a button or link is clicked, nothing else. */
async function press(): Promise<void> {
  for (const key of ['Enter', ' ']) {
    const focused = document.activeElement as HTMLElement;
    await fireEvent.keyDown(focused, { key });
    if (focused.matches('button, a')) await fireEvent.click(focused);
  }
}

function state(actions: Action[]) {
  const view = render(EmptyState, { props: { title: 'Nothing here', actions } });
  const root = view.container.querySelector<HTMLElement>('.cinder-empty-state')!;
  const button = (name: string) =>
    [...root.querySelectorAll<HTMLElement>('button, a')].find(
      (candidate) => candidate.textContent.trim() === name,
    )!;
  const change = async (next: Action[]) => {
    await view.rerender({ actions: next });
    await tick();
    await tick();
  };
  return { ...view, root, button, change };
}

const changes = [
  ['an action arrives before the focused one', ['create'], 'create', ['import', 'create']],
  ['the focused action is replaced', ['retry', 'guide'], 'retry', ['clear', 'guide']],
  ['the focused action goes and another slides down', ['retry', 'clear'], 'retry', ['clear']],
  ['every action goes', ['retry'], 'retry', []],
] as const;

describe('EmptyState action keys', () => {
  test.each(changes)('when %s, no other action fires', async (_, before, held, after) => {
    const view = state(before.map((name) => action(name)));
    view.button(held).focus();

    await view.change(after.map((name) => action(name)));

    const stays = (after as readonly string[]).includes(held);
    expect(document.activeElement === (stays ? view.button(held) : view.root)).toBe(true);
    await press();
    expect(fired).toEqual(stays ? [held, held] : []);
  });

  test('a moved button keeps focus, and a keyed one that becomes a link does too', async () => {
    const view = state([action('x'), action('y')]);
    const held = view.button('x');
    held.focus();

    await view.change([action('y'), action('x')]);
    expect(document.activeElement === held).toBe(true);

    await view.change([action('y'), { ...action('x'), href: '#x' }]);
    expect(document.activeElement === view.button('x')).toBe(true);
  });

  test('a button without a key keeps focus when it changes its label in place', async () => {
    const view = state([unkeyed('Pause')]);
    const held = view.button('Pause');
    held.focus();

    await view.change([unkeyed('Resume')]);

    expect(document.activeElement === held).toBe(true);
  });

  test('keyed and unkeyed actions mix', async () => {
    const view = state([action('retry'), unkeyed('Pause')]);
    view.button('retry').focus();

    await view.change([unkeyed('Pause')]);
    await press();

    expect(document.activeElement === view.root).toBe(true);
    expect(fired).toEqual([]);
  });

  test('two actions with one key are drawn, and tied to their positions', async () => {
    const view = state([action('first', 'same'), action('second', 'same')]);
    expect(view.button('first')).toBeDefined();
    view.button('second').focus();

    await view.change([action('third', 'same')]);

    expect(document.activeElement === view.root).toBe(true);
  });
});
