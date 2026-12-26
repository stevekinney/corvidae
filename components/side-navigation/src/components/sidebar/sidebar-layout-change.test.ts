/// <reference lib="dom" />
/** What Sidebar does when the page crosses its breakpoint, and what the open drawer does to the page. */
import { setupHappyDom, stubPrototypeMethod } from '@lostgradient/testing';
import { afterEach, describe, expect, test } from 'bun:test';

setupHappyDom();

const { render, cleanup } = await import('@testing-library/svelte');
const { tick } = await import('svelte');
const { default: Sidebar } = await import('./sidebar.svelte');

const originalMatchMedia = window.matchMedia;

/** A media query whose answer the test changes, as resizing the window does. */
function viewport(phone: boolean) {
  const listeners = new Set<() => void>();
  const list = {
    matches: phone,
    addEventListener: (_type: string, listener: () => void) => listeners.add(listener),
    removeEventListener: (_type: string, listener: () => void) => listeners.delete(listener),
  };
  window.matchMedia = () => list as unknown as MediaQueryList;
  return async (next: boolean) => {
    list.matches = next;
    for (const listener of listeners) listener();
    await tick();
  };
}

afterEach(() => {
  cleanup();
  window.matchMedia = originalMatchMedia;
});

async function sidebar(collapsed = false) {
  const changes: boolean[] = [];
  const result = render(Sidebar, {
    props: { collapsed, onCollapsedChange: (next: boolean) => changes.push(next) },
  });
  await tick();
  const aside = result.container.querySelector('aside');
  if (!aside) throw new Error('Expected the sidebar element');
  return { ...result, aside, changes };
}

describe('Sidebar crossing its breakpoint', () => {
  test('a page loaded on a phone and widened does not keep the closed state as an icon rail', async () => {
    const resize = viewport(true);
    const { aside, changes } = await sidebar();
    await resize(false);
    expect(changes).toEqual([true, false]);
    expect(aside.hasAttribute('data-cinder-collapsed')).toBe(false);
  });

  test('a wide page narrowed and widened gets its expanded sidebar back', async () => {
    const resize = viewport(false);
    const { changes } = await sidebar();
    await resize(true);
    await resize(false);
    expect(changes).toEqual([true, false]);
  });

  test('an icon rail comes back after the drawer was opened on the narrow page', async () => {
    const resize = viewport(false);
    const { aside, changes, rerender } = await sidebar(true);
    await resize(true);
    await rerender({ collapsed: false });
    await resize(false);
    expect(changes).toEqual([true]);
    expect(aside.hasAttribute('data-cinder-collapsed')).toBe(true);
  });

  test('is a popover only where it is a drawer, so a popovertarget button does nothing when wide', async () => {
    const resize = viewport(false);
    const { aside } = await sidebar();
    expect(aside.hasAttribute('popover')).toBe(false);
    await resize(true);
    expect(aside.getAttribute('popover')).toBe('auto');
    await resize(false);
    expect(aside.hasAttribute('popover')).toBe(false);
  });

  test('makes the rest of the page inert only while the drawer is open', async () => {
    viewport(true);
    // This DOM has no popovers, and the drawer's own effects ask for one.
    const restore = [
      stubPrototypeMethod(HTMLElement.prototype, 'showPopover', () => {}),
      stubPrototypeMethod(HTMLElement.prototype, 'hidePopover', () => {}),
    ];
    const behind = document.body.appendChild(document.createElement('main'));
    const alreadyInert = document.body.appendChild(document.createElement('div'));
    alreadyInert.setAttribute('inert', '');
    try {
      const { aside, container, rerender } = await sidebar();
      expect(behind.hasAttribute('inert')).toBe(false);
      await rerender({ collapsed: false });
      await tick();
      expect(behind.hasAttribute('inert')).toBe(true);
      expect(aside.closest('[inert]')).toBeNull();
      expect(container.closest('[inert]')).toBeNull();
      await rerender({ collapsed: true });
      await tick();
      expect(behind.hasAttribute('inert')).toBe(false);
      expect(alreadyInert.hasAttribute('inert')).toBe(true);
    } finally {
      behind.remove();
      alreadyInert.remove();
      for (const undo of restore) undo();
    }
  });
});
