/** The delayed, cancellable first-read layout for `/workflows` (rows 61a and 61b). */
import { cleanup, fireEvent, render, within } from '@testing-library/svelte';
import { afterEach, describe, expect, jest, test } from 'bun:test';
import { flushSync } from 'svelte';

import { WORKFLOW_COPY } from '~/src/application/copy/workflows.ts';
import WorkflowListLoading, {
  WORKFLOW_LIST_LOADING_DELAY_MILLISECONDS,
  WORKFLOW_LIST_STILL_LOADING_MILLISECONDS,
} from './workflow-list-loading.svelte';

afterEach(() => {
  jest.useRealTimers();
  cleanup();
});

function mount(onCancel: () => void = () => {}) {
  return render(WorkflowListLoading, {
    props: {
      segments: [
        { value: 'all', label: WORKFLOW_COPY.list.segments.all },
        { value: 'paused', label: WORKFLOW_COPY.list.segments.paused },
        { value: 'problems', label: WORKFLOW_COPY.list.segments.problems },
      ],
      segmentValue: 'all',
      facets: [
        {
          type: 'choice',
          key: 'starts',
          label: WORKFLOW_COPY.list.startsLabel,
          multiple: false,
          options: [{ value: 'schedule', label: WORKFLOW_COPY.list.startsOnSchedule }],
        },
      ],
      appliedFilters: [],
      searchQuery: '',
      onSegmentChange: () => {},
      onFacetChange: () => {},
      onFilterRemove: () => {},
      onSearchChange: () => {},
      onCancel,
    },
  } as never);
}

function advance(milliseconds: number): void {
  jest.advanceTimersByTime(milliseconds);
  flushSync();
}

describe('the Workflow list first read', () => {
  test('waits 300 ms, then uses three real-layout rows and filters without invented counts', () => {
    jest.useFakeTimers();
    const { container } = mount();

    expect(container.querySelector('[data-testid="workflows-list-loading"]')).toBeNull();
    advance(WORKFLOW_LIST_LOADING_DELAY_MILLISECONDS - 1);
    expect(container.querySelector('[data-testid="workflows-list-loading"]')).toBeNull();

    advance(1);
    const view = within(container);
    expect(container.querySelectorAll('.cinder-skeleton-row')).toHaveLength(3);
    expect(container.querySelectorAll('.cinder-skeleton-status-bar')).toHaveLength(3);
    expect(container.querySelectorAll('.cinder-skeleton-title-bar')).toHaveLength(3);
    expect(container.querySelectorAll('.cinder-skeleton-meta-bar')).toHaveLength(3);
    expect(container.querySelectorAll('.cinder-skeleton-time-bar')).toHaveLength(3);
    expect(view.getByRole('combobox', { name: 'Status' })).not.toBeNull();
    expect(view.getByRole('button', { name: /Starts/ })).not.toBeNull();
    expect(container.querySelector('[data-cinder-layout="medium"]')).not.toBeNull();
    expect(view.queryByRole('button', { name: 'Search workflows' })).toBeNull();
  });

  test('uses Cinder’s own slow status and ghost Cancel after ten seconds', async () => {
    jest.useFakeTimers();
    let cancelled = 0;
    const { container } = mount(() => {
      cancelled += 1;
    });

    advance(WORKFLOW_LIST_STILL_LOADING_MILLISECONDS - 1);
    expect(container.textContent).not.toContain(WORKFLOW_COPY.list.stillLoading);
    advance(1);
    expect(container.textContent).toContain(WORKFLOW_COPY.list.stillLoading);
    const cancel = within(container).getByRole('button', { name: 'Cancel' });
    expect(cancel.classList.contains('button-variant-ghost')).toBe(true);
    expect(container.querySelector('.cinder-banner, [role="alert"]')).toBeNull();

    await fireEvent.click(cancel);
    expect(cancelled).toBe(1);
  });
});
