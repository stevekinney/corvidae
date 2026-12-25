/**
 * The updated window on the workflow list. No control in the bar sets it (a link does, the Health
 * overview's Failed in 24h), so the bar must name it and let the person drop it.
 */
import { fireEvent, render } from '@testing-library/svelte';
import { afterEach, describe, expect, test } from 'bun:test';

import type { WorkflowListQuery } from '~/src/lib/filters.ts';
import WorkflowListFilters from './workflow-list-filters.svelte';

const DAY_MS = 24 * 60 * 60 * 1000;

function mountWith(filter: WorkflowListQuery) {
  const changes: WorkflowListQuery[] = [];
  const result = render(WorkflowListFilters, {
    props: {
      filter,
      onFilterChange: (next: WorkflowListQuery) => changes.push(next),
      queryBuilderOpen: false,
      onQueryBuilderOpenChange: () => {},
      activeConditionCount: 0,
    },
  });
  return { ...result, changes };
}

describe('the workflow list filters, with an updated window', () => {
  test('name the window in a chip, and drop it with the chip’s Remove', async () => {
    const { container, getByRole, changes } = mountWith({
      status: 'failed',
      updatedAt: { gte: Date.now() - DAY_MS },
      limit: 25,
    });

    expect(container.textContent).toContain('Updated');
    expect(container.textContent).toContain('Last 24 hours');

    await fireEvent.click(getByRole('button', { name: /remove filter: updated/i }));
    expect(changes).toEqual([{ status: 'failed', limit: 25 }]);
  });

  test('show no chip when there is no window, and call an unmatched window a custom range', () => {
    expect(mountWith({ status: 'failed' }).container.textContent).not.toContain('Updated');

    const { container } = mountWith({ updatedAt: { gte: 1, lte: 2 } });
    expect(container.textContent).toContain('Custom range');
  });
});

describe('the status chips', () => {
  // The check mark takes the icon's place when a status is pressed. A narrower icon moved every chip
  // after it.
  test('draw each status icon at the size of the check mark that replaces it', () => {
    const { getByRole } = render(WorkflowListFilters, {
      props: {
        filter: { status: ['failed'] },
        onFilterChange: () => {},
        queryBuilderOpen: false,
        onQueryBuilderOpenChange: () => {},
        activeConditionCount: 0,
      },
    });
    const glyph = (name: string) => {
      const glyphs = getByRole('button', { name }).querySelectorAll('svg');
      expect(glyphs).toHaveLength(1);
      return glyphs[0]!;
    };
    expect(getByRole('button', { name: 'Failed' }).getAttribute('aria-pressed')).toBe('true');
    expect(glyph('Failed').classList.contains('cinder-icon-xs')).toBe(true);
    expect(glyph('Running').classList.contains('cinder-icon-xs')).toBe(true);
  });
});

describe('the workflow list filters on a phone', () => {
  const original = window.matchMedia;
  afterEach(() => {
    window.matchMedia = original;
  });

  test('count the attribute search on Filter while its builder is open, and draw no second copy', () => {
    window.matchMedia = ((query: string) => ({
      matches: query === '(width < 640px)',
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
    })) as unknown as typeof window.matchMedia;
    const mountOpen = (queryBuilderOpen: boolean) =>
      render(WorkflowListFilters, {
        props: {
          filter: { failedStep: 'charge-card', retrying: true },
          onFilterChange: () => {},
          queryBuilderOpen,
          onQueryBuilderOpenChange: () => {},
          activeConditionCount: 2,
        },
      });
    const chip = /remove filter: search attributes/i;

    const open = mountOpen(true);
    expect(open.getByRole('button', { name: 'Filter, 2 applied' })).toBeDefined();
    expect(open.queryByRole('button', { name: chip })).toBeNull();
    open.unmount();

    const closed = mountOpen(false);
    expect(closed.getByRole('button', { name: 'Filter, 2 applied' })).toBeDefined();
    expect(closed.getByRole('button', { name: chip })).toBeDefined();
  });
});
