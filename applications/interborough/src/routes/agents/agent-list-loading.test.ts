/** The delayed Agents controls and rows settle together, without a flash for a quick read. */
import { cleanup, fireEvent, render, within } from '@testing-library/svelte';
import { afterEach, describe, expect, jest, test } from 'bun:test';
import { flushSync } from 'svelte';

import { AGENTS_COPY } from '~/src/application/copy/agents.ts';
import AgentListLoading, {
  AGENT_LOADING_DELAY_MILLISECONDS,
  AGENT_STILL_LOADING_MILLISECONDS,
} from './agent-list-loading.svelte';

afterEach(() => {
  jest.useRealTimers();
  cleanup();
});

function mount(overrides: { segmentValue?: string; onCancel?: () => void } = {}) {
  return render(AgentListLoading, {
    props: {
      segments: [
        { value: 'all', label: AGENTS_COPY.segments.all },
        { value: 'available', label: AGENTS_COPY.segments.available },
      ],
      segmentValue: overrides.segmentValue ?? 'all',
      onSegmentChange: () => {},
      onCancel: overrides.onCancel ?? (() => {}),
    },
  } as never);
}

function advance(milliseconds: number): void {
  jest.advanceTimersByTime(milliseconds);
  flushSync();
}

describe('Agents list loading', () => {
  test('reveals Status controls and four status-dot rows together at 300 ms', () => {
    jest.useFakeTimers();
    const { container } = mount();
    const view = within(container);

    expect(container.querySelector('[data-testid="agents-list-loading"]')).toBeNull();
    advance(AGENT_LOADING_DELAY_MILLISECONDS - 1);
    expect(view.queryByRole('radio')).toBeNull();

    advance(1);
    expect(container.querySelectorAll('.cinder-skeleton-row')).toHaveLength(4);
    expect(container.querySelectorAll('.cinder-skeleton-row-status')).toHaveLength(4);
    for (const label of [AGENTS_COPY.segments.all, AGENTS_COPY.segments.available]) {
      expect(
        view.getByRole('radio', { name: new RegExp(`^${label}\\s*,\\s*loading$`) }),
      ).not.toBeNull();
    }
    expect(container.querySelectorAll('[data-cinder-count-pending]')).toHaveLength(2);
  });

  test('keeps the selected segment and offers Cancel only once the read is slow', async () => {
    jest.useFakeTimers();
    let cancelled = 0;
    const { container } = mount({
      segmentValue: 'available',
      onCancel: () => {
        cancelled += 1;
      },
    });
    const view = within(container);

    advance(AGENT_LOADING_DELAY_MILLISECONDS);
    expect(
      view
        .getByRole('radio', {
          name: new RegExp(`^${AGENTS_COPY.segments.available}\\s*,\\s*loading$`),
        })
        .getAttribute('aria-checked'),
    ).toBe('true');
    advance(AGENT_STILL_LOADING_MILLISECONDS - AGENT_LOADING_DELAY_MILLISECONDS - 1);
    expect(view.queryByRole('button', { name: 'Cancel' })).toBeNull();
    advance(1);
    await fireEvent.click(view.getByRole('button', { name: 'Cancel' }));
    expect(cancelled).toBe(1);
  });
});
