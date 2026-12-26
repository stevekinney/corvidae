import { fireEvent, render, waitFor, within } from '@testing-library/svelte';
import { afterEach, describe, expect, test } from 'bun:test';
import { Window } from 'happy-dom';
import { flushSync } from 'svelte';

import type { WorkflowState, WorkflowTimelineEntry } from '@lostgradient/weft';
import { QueryClient } from '@tanstack/svelte-query';

import type { FleetEventFrame } from '~/src/lib/live-source/fleet-event-source.svelte.ts';
import { router } from '~/src/lib/router.svelte.ts';
import TimelineTabHarness from './timeline-tab.test-harness.svelte';
import { WorkflowLiveObservations } from './timeline/workflow-live-observations.svelte.ts';

class InertFleet {
  caughtUp = false;

  subscribe(_onFrame: (frame: FleetEventFrame) => void): () => void {
    return () => {};
  }
}

function workflow(id: string): WorkflowState {
  return {
    id,
    type: 'trip-booking-saga',
    status: 'running',
    input: {},
    versionTuple: { workflowVersion: '1' },
    createdAt: 1_000,
    updatedAt: 1_000,
  };
}

function entries(length: number, failedCount = 0): WorkflowTimelineEntry[] {
  return Array.from({ length }, (_, index) => ({
    step: index + 1,
    operationType: 'activity',
    operationLabel: `step-${index + 1}`,
    inputSummary: '{}',
    timestamp: 1_000,
    status: index < failedCount ? 'failed' : 'completed',
  }));
}

function renderTimeline(id: string, timeline: WorkflowTimelineEntry[]) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const liveObservations = new WorkflowLiveObservations(new InertFleet(), queryClient, id);
  return render(TimelineTabHarness, {
    props: {
      client: {
        operations: {
          'weft.workflows.timeline.get': async () => timeline,
          'weft.workflows.activities.pending.list': async () => ({ items: [] }),
          'weft.activities.complete': async () => ({ ok: true as const }),
          'weft.activities.fail': async () => ({ ok: true as const }),
        },
      },
      workflow: workflow(id),
      liveObservations,
      finalizerStatus: null,
    },
  });
}

/**
 * Role queries for the pagination controls, scoped to the tab's
 * `Steps pagination` landmark. Every page past the threshold mounts 200
 * step rows, each carrying a button (the row's `Select
 * <label>` control and its collapsible `Input` trigger). An unscoped
 * `getByRole('button', { name })` computes the accessible name of all ~400 of
 * them before discarding the misses, and each name reads computed style from
 * freshly mounted nodes—about 3s per query after every page change on a
 * loaded host, which pushed this file past bun's 5000ms per-test budget.
 * Finding the landmark first touches one element; the scoped query then
 * touches the three pagination buttons and the jump-to-step input.
 */
function paginationControls(
  getByRole: (role: 'navigation', options: { name: string }) => HTMLElement,
) {
  return within(getByRole('navigation', { name: 'Steps pagination' }));
}

/** Opens the run page at `search`, on a window with the real origin `history` needs. */
function openAt(search: string): void {
  if (window instanceof Window) window.happyDOM.setURL('http://localhost/');
  router.navigate(`/runs/wf-deep-link${search}`, { replace: true });
}

afterEach(() => openAt(''));

describe('TimelineTab pagination', () => {
  test('opens a step named in the address even when it is on a later page', async () => {
    openAt('?step=450');
    const { getByText, container } = renderTimeline('wf-deep-link', entries(501));

    await waitFor(() => {
      expect(getByText('Page 3 of 3')).not.toBeNull();
      expect(container.querySelector('article[data-step="450"]')).not.toBeNull();
    });
  });

  test('renders no pagination landmark at or below the threshold', async () => {
    const { getByText, queryByRole } = renderTimeline('wf-unpaginated', entries(3));

    await waitFor(() => expect(getByText('Step 3')).not.toBeNull());
    expect(queryByRole('navigation', { name: 'Steps pagination' })).toBeNull();
  });

  test('supports Previous, Next, and jump-to-step beyond the threshold', async () => {
    const { getByText, getByRole, queryByText } = renderTimeline('wf-paginated', entries(501));

    await waitFor(() => expect(getByText('Step 1')).not.toBeNull());
    expect(getByText('Page 1 of 3')).not.toBeNull();
    expect(
      paginationControls(getByRole)
        .getByRole('button', { name: 'Previous' })
        .hasAttribute('disabled'),
    ).toBe(true);

    await fireEvent.click(paginationControls(getByRole).getByRole('button', { name: 'Next' }));
    flushSync();
    expect(getByText('Page 2 of 3')).not.toBeNull();
    expect(queryByText('Step 1')?.outerHTML ?? null).toBeNull();
    expect(getByText('Step 201')).not.toBeNull();

    await fireEvent.click(paginationControls(getByRole).getByRole('button', { name: 'Previous' }));
    await waitFor(() => expect(getByText('Step 1')).not.toBeNull());

    const jumpInput = paginationControls(getByRole).getByRole('textbox', { name: 'Jump to step' });
    await fireEvent.input(jumpInput, { target: { value: '450' } });
    await fireEvent.keyDown(jumpInput, { key: 'Enter' });

    await waitFor(() => {
      expect(getByText('Page 3 of 3')).not.toBeNull();
      expect(getByText('Step 450')).not.toBeNull();
    });
  });

  test('jumps to a step by the number its row shows', async () => {
    // The first step took two durable steps, so every number after it is one more than the key.
    const timeline = entries(501).map((entry) => ({
      ...entry,
      stepIndex: entry.step === 1 ? 0 : entry.step,
    }));
    const { getByText, getByRole } = renderTimeline('wf-jump-number', timeline);
    await waitFor(() => expect(getByText('Step 1')).not.toBeNull());

    const jumpInput = paginationControls(getByRole).getByRole('textbox', { name: 'Jump to step' });
    await fireEvent.input(jumpInput, { target: { value: '201' } });
    await fireEvent.keyDown(jumpInput, { key: 'Enter' });
    // Number 201 is the entry keyed 200, the last on the first page.
    expect(getByText('Page 1 of 3')).not.toBeNull();
    await fireEvent.input(jumpInput, { target: { value: '202' } });
    await fireEvent.keyDown(jumpInput, { key: 'Enter' });
    await waitFor(() => expect(getByText('Page 2 of 3')).not.toBeNull());
  });

  test('a narrowing quick filter resets an out-of-range page', async () => {
    // Reach page 4 of 4 via jump-to-step rather than three sequential
    // `Next` clicks: Previous/Next navigation is already exercised by
    // 'supports Previous, Next, and jump-to-step beyond the threshold'
    // above, and each intermediate click forces a full re-render of a
    // 200-row `RunStepTimeline` page that this test's own assertion (the
    // quick filter's page-reset behavior) does not need. This was the
    // dominant cost behind this test's runtime — see COR-1321.
    const { getByText, getByRole } = renderTimeline('wf-filtered-pagination', entries(601, 501));

    await waitFor(() => expect(getByText('Page 1 of 4')).not.toBeNull());
    const jumpInput = paginationControls(getByRole).getByRole('textbox', { name: 'Jump to step' });
    await fireEvent.input(jumpInput, { target: { value: '601' } });
    await fireEvent.keyDown(jumpInput, { key: 'Enter' });
    await waitFor(() => expect(getByText('Page 4 of 4')).not.toBeNull());

    await fireEvent.click(getByRole('radio', { name: /^Failed/ }));

    await waitFor(() => {
      expect(getByText('Page 1 of 3')).not.toBeNull();
      expect(getByText('Step 1')).not.toBeNull();
    });
  });

  test('an invalid jump-to-step value is a no-op', async () => {
    const { getByText, getByRole } = renderTimeline('wf-paginated-invalid', entries(501));

    await waitFor(() => expect(getByText('Step 1')).not.toBeNull());
    const jumpInput = paginationControls(getByRole).getByRole('textbox', { name: 'Jump to step' });
    await fireEvent.input(jumpInput, { target: { value: 'not-a-number' } });
    await fireEvent.keyDown(jumpInput, { key: 'Enter' });

    expect(getByText('Page 1 of 3')).not.toBeNull();
  });
});
