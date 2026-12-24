import { cleanup, render } from '@testing-library/svelte';
import { afterEach, describe, expect, test } from 'bun:test';
import { tick } from 'svelte';

import ListPageEmpty from './list-page-empty.svelte';

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
});

describe('list page empty state actions', () => {
  test('a create action arriving does not take over the focused secondary button (COR-3457)', async () => {
    const secondary = [{ label: 'Browse agents', href: '#agents' }];
    const view = render(ListPageEmpty, {
      props: { view: 'agents', title: 'No agents', description: 'None yet.', secondary },
    });
    view.getByRole('link', { name: 'Browse agents' }).focus();

    await view.rerender({ create: { label: 'New agent', href: '#new' } });
    await tick();
    await tick();

    // Not the create link now standing where the secondary one was.
    expect(document.activeElement?.textContent.trim()).not.toBe('New agent');
  });
});
