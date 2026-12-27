/// <reference lib="dom" />
import { afterEach, describe, expect, test } from 'bun:test';
import { createRawSnippet } from 'svelte';

import { setupHappyDom } from '@lostgradient/testing';

setupHappyDom();

const { cleanup, render } = await import('@testing-library/svelte');
const { default: GroupedListItem } = await import('./grouped-list-item.svelte');

afterEach(cleanup);

const text = (value: string) => createRawSnippet(() => ({ render: () => `<span>${value}</span>` }));
const icon = createRawSnippet(() => ({ render: () => '<svg data-testid="icon"></svg>' }));

// COR-3649
describe('GroupedListItem destructive actions', () => {
  test.each([
    ['a button', undefined],
    ['a link', '/remove'],
  ])('%s with variant ghost-danger draws the ghost-danger button', (_, href) => {
    const { container } = render(GroupedListItem, {
      props: {
        title: text('Studio desktop'),
        actions: [{ label: 'Remove access', variant: 'ghost-danger', ...(href ? { href } : {}) }],
      },
    });

    const control = container.querySelector('.cinder-grouped-list-item__actions .cinder-button')!;
    expect(control.classList.contains('button-variant-ghost-danger')).toBe(true);
  });

  test.each([
    ['a button', undefined],
    ['a link', '/remove'],
  ])('%s draws its icon before the label, hidden from assistive technology', (_, href) => {
    const { container, getByTestId } = render(GroupedListItem, {
      props: {
        title: text('Studio desktop'),
        actions: [{ label: 'Remove access', icon, ...(href ? { href } : {}) }],
      },
    });

    const control = container.querySelector('.cinder-grouped-list-item__actions .cinder-button')!;
    const wrapper = getByTestId('icon').parentElement!;
    expect(control.firstElementChild).toBe(wrapper);
    expect(wrapper.getAttribute('aria-hidden')).toBe('true');
    // The name is still the label's words and nothing else.
    expect(control.textContent.trim()).toBe('Remove access');
    expect(control.hasAttribute('aria-label')).toBe(false);
  });

  test('an accessible name is unchanged by an icon', () => {
    const { container } = render(GroupedListItem, {
      props: {
        title: text('Studio desktop'),
        actions: [{ label: 'Remove access', accessibleName: 'Remove access, Studio', icon }],
      },
    });

    expect(container.querySelector('button')!.getAttribute('aria-label')).toBe(
      'Remove access, Studio',
    );
  });
});
