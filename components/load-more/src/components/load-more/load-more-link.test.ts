/// <reference lib="dom" />
/**
 * COR-3467: a LoadMore with an `href` is a link. A plain click loads in place through the caller's
 * callback; every other click, and a link with no callback, is the browser's to follow.
 */
import { describe, expect, test } from 'bun:test';
import { tick } from 'svelte';

import { setupHappyDom } from '@lostgradient/testing';
import { cleanup, render } from '@testing-library/svelte';
import { setupLoadMoreTests } from './load-more-test-support.ts';

setupHappyDom();
setupLoadMoreTests(cleanup);

const { default: LoadMore } = await import('./load-more.svelte');

const HREF = '/runs?page=2';

function click(target: Element, modifiers: MouseEventInit = {}): MouseEvent {
  const event = new MouseEvent('click', { bubbles: true, cancelable: true, ...modifiers });
  target.dispatchEvent(event);
  return event;
}

function counted(result: () => Promise<void> = async () => {}) {
  const calls: number[] = [];
  return {
    calls,
    onLoadMore: () => {
      calls.push(calls.length);
      return result();
    },
  };
}

describe('LoadMore with an href', () => {
  test('renders a link to the next page', () => {
    const { getByRole, queryByRole } = render(LoadMore, { props: { href: HREF } });
    expect(getByRole('link', { name: 'Load more' }).getAttribute('href')).toBe(HREF);
    expect(queryByRole('button')).toBeNull();
  });

  test('loads in place on a plain click', async () => {
    const load = counted();
    const { getByRole } = render(LoadMore, { props: { href: HREF, onLoadMore: load.onLoadMore } });
    expect(click(getByRole('link')).defaultPrevented).toBe(true);
    await tick();
    expect(load.calls).toHaveLength(1);
  });

  test('leaves a modified or middle click to the browser', async () => {
    const load = counted();
    const { getByRole } = render(LoadMore, { props: { href: HREF, onLoadMore: load.onLoadMore } });
    for (const modifiers of [
      { metaKey: true },
      { ctrlKey: true },
      { shiftKey: true },
      { altKey: true },
      { button: 1 },
    ]) {
      expect(click(getByRole('link'), modifiers).defaultPrevented).toBe(false);
    }
    await tick();
    expect(load.calls).toHaveLength(0);
  });

  test('follows the link when there is no callback', () => {
    const { getByRole } = render(LoadMore, { props: { href: HREF } });
    expect(click(getByRole('link')).defaultPrevented).toBe(false);
  });

  test('keeps its href while loading, says it is busy and ignores further plain clicks', async () => {
    const pending = Promise.withResolvers<void>();
    const load = counted(() => pending.promise);
    const { getByRole } = render(LoadMore, { props: { href: HREF, onLoadMore: load.onLoadMore } });
    const link = getByRole('link');
    click(link);
    await tick();
    expect(link.getAttribute('href')).toBe(HREF);
    expect(link.getAttribute('aria-busy')).toBe('true');
    expect(click(link).defaultPrevented).toBe(true);
    expect(load.calls).toHaveLength(1);
    pending.resolve();
    await tick();
  });

  test('retries in place from the link after a failed load', async () => {
    const load = counted(async () => {
      throw new Error('offline');
    });
    const { getByRole, findByRole } = render(LoadMore, {
      props: { href: HREF, onLoadMore: load.onLoadMore },
    });
    click(getByRole('link'));
    const retry = await findByRole('link', { name: 'Try again' });
    expect(retry.getAttribute('href')).toBe(HREF);
    click(retry);
    await tick();
    expect(load.calls).toHaveLength(2);
  });

  test('is not a link to follow while disabled', () => {
    const load = counted();
    const { container } = render(LoadMore, {
      props: { href: HREF, disabled: true, onLoadMore: load.onLoadMore },
    });
    const link = container.querySelector('a')!;
    expect(link.getAttribute('aria-disabled')).toBe('true');
    expect(link.hasAttribute('href')).toBe(false);
    click(link);
    expect(load.calls).toHaveLength(0);
  });
});
