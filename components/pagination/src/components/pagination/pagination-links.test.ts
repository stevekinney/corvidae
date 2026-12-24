/// <reference lib="dom" />
import { afterEach, describe, expect, test } from 'bun:test';

import { requiredInstance, setupHappyDom } from '@lostgradient/testing';

// setupHappyDom() MUST run before any `@testing-library/svelte` import.
setupHappyDom();

const { cleanup, render } = await import('@testing-library/svelte');
const { default: Pagination } = await import('./pagination.svelte');

afterEach(() => cleanup());

const buildHref = (page: number): string => `/writing/page/${page}`;

function step(container: HTMLElement, direction: 'previous' | 'next'): HTMLAnchorElement {
  return requiredInstance(
    container.querySelector(`a[aria-label="Go to ${direction} page"]`),
    HTMLAnchorElement,
  );
}

function listText(container: HTMLElement): string[] {
  return Array.from(
    container.querySelectorAll('.cinder-pagination__pages > li'),
    (item) => item.textContent?.trim() ?? '',
  );
}

/** Whether anything kept the browser from following a click made with these keys held. */
function preventsClick(link: HTMLAnchorElement, init: MouseEventInit = {}): boolean {
  const event = new MouseEvent('click', { bubbles: true, cancelable: true, ...init });
  let prevented = false;
  // Read at the window, after every component handler, then stop happy-dom from navigating.
  const read = (clicked: Event): void => {
    prevented = clicked.defaultPrevented;
    clicked.preventDefault();
  };
  window.addEventListener('click', read);
  link.dispatchEvent(event);
  window.removeEventListener('click', read);
  return prevented;
}

describe('Pagination links by page number (COR-3466)', () => {
  test('previous, next and every page number are links, with the button mode ellipses', () => {
    const buttons = render(Pagination, { props: { currentPage: 5, totalPages: 10 } });
    const expected = listText(buttons.container);
    cleanup();

    const { container } = render(Pagination, {
      props: { currentPage: 5, totalPages: 10, buildHref },
    });
    expect(container.querySelector('button')).toBeNull();
    expect(listText(container)).toEqual(expected);
    expect(
      Array.from(container.querySelectorAll('a.cinder-pagination__page'), (link) =>
        link.getAttribute('href'),
      ),
    ).toEqual([1, 4, 5, 6, 10].map(buildHref));
    expect(step(container, 'previous').getAttribute('href')).toBe('/writing/page/4');
    expect(step(container, 'next').getAttribute('href')).toBe('/writing/page/6');
    expect(step(container, 'previous').getAttribute('rel')).toBe('prev');
    expect(step(container, 'next').getAttribute('rel')).toBe('next');
    const current = container.querySelectorAll('[aria-current="page"]');
    expect(current).toHaveLength(1);
    expect(current[0]?.getAttribute('href')).toBe('/writing/page/5');
  });

  test('an unavailable step has no href and says it is disabled', () => {
    for (const [currentPage, unavailable, available] of [
      [1, 'previous', 'next'],
      [3, 'next', 'previous'],
    ] as const) {
      const { container } = render(Pagination, {
        props: { currentPage, totalPages: 3, buildHref },
      });
      const off = step(container, unavailable);
      expect(off.hasAttribute('href')).toBe(false);
      expect(off.getAttribute('aria-disabled')).toBe('true');
      expect(off.getAttribute('role')).toBe('link');
      expect(off.hasAttribute('rel')).toBe(false);
      expect(step(container, available).hasAttribute('aria-disabled')).toBe(false);
      expect(step(container, available).hasAttribute('role')).toBe(false);
      cleanup();
    }
  });

  test('a click, modified or not, is left to the browser and writes no page', () => {
    let currentPage = 2;
    const { container } = render(Pagination, {
      props: {
        get currentPage() {
          return currentPage;
        },
        set currentPage(value: number) {
          currentPage = value;
        },
        totalPages: 3,
        buildHref,
      },
    });
    for (const link of container.querySelectorAll('a')) {
      expect(preventsClick(link)).toBe(false);
      expect(preventsClick(link, { metaKey: true })).toBe(false);
      expect(preventsClick(link, { ctrlKey: true })).toBe(false);
    }
    expect(currentPage).toBe(2);
  });
});

describe('Pagination links by cursor (COR-3466)', () => {
  test('previous and next are links, with no page numbers', () => {
    const { container } = render(Pagination, {
      props: { previousHref: '/runs?before=a', nextHref: '/runs?after=b' },
    });
    expect(container.querySelector('button')).toBeNull();
    expect(container.querySelector('.cinder-pagination__pages')).toBeNull();
    expect(step(container, 'previous').getAttribute('href')).toBe('/runs?before=a');
    expect(step(container, 'previous').getAttribute('rel')).toBe('prev');
    expect(step(container, 'next').getAttribute('href')).toBe('/runs?after=b');
    expect(step(container, 'next').getAttribute('rel')).toBe('next');
    expect(preventsClick(step(container, 'next'), { metaKey: true })).toBe(false);
  });

  test('a missing cursor leaves that step unavailable', () => {
    const { container } = render(Pagination, {
      props: { previousHref: undefined, nextHref: '/runs?after=b' },
    });
    expect(step(container, 'previous').hasAttribute('href')).toBe(false);
    expect(step(container, 'previous').getAttribute('aria-disabled')).toBe('true');
    expect(step(container, 'next').getAttribute('href')).toBe('/runs?after=b');
  });

  test('a single page of results, with neither cursor, still draws two unavailable links', () => {
    const { container } = render(Pagination, {
      props: { previousHref: undefined, nextHref: undefined },
    });
    expect(container.querySelector('button')).toBeNull();
    expect(container.querySelector('.cinder-pagination__pages')).toBeNull();
    for (const direction of ['previous', 'next'] as const) {
      expect(step(container, direction).getAttribute('aria-disabled')).toBe('true');
    }
  });

  test('keeps the position and count, and leaks neither href onto the nav', () => {
    const { container } = render(Pagination, {
      props: {
        previousHref: '/a',
        nextHref: '/b',
        currentPage: 2,
        totalPages: 4,
        totalCount: 40,
        countLabel: (count: number) => `${count} runs`,
      },
    });
    expect(container.querySelector('.cinder-pagination__position')?.textContent?.trim()).toBe(
      'Page 2 of 4',
    );
    expect(container.querySelector('.cinder-pagination__count')?.textContent?.trim()).toBe(
      '40 runs',
    );
    const nav = container.querySelector('nav') as HTMLElement;
    expect(nav.hasAttribute('previoushref')).toBe(false);
    expect(nav.hasAttribute('nexthref')).toBe(false);
  });
});
