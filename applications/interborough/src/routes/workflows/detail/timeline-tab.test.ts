import { fireEvent, render, waitFor } from '@testing-library/svelte';
import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import type { ComponentProps } from 'svelte';

import type { WorkflowState, WorkflowTimelineEntry } from '@lostgradient/weft';
import { QueryClient } from '@tanstack/svelte-query';

import type { FleetEventFrame } from '~/src/lib/live-source/fleet-event-source.svelte.ts';
import { router } from '~/src/lib/router.svelte.ts';
import TimelineTabHarness from './timeline-tab.test-harness.svelte';
import { timelineSelectionFor } from './timeline/timeline-selection-store.svelte.ts';
import { WorkflowLiveObservations } from './timeline/workflow-live-observations.svelte.ts';

function workflow(overrides: Partial<WorkflowState> = {}): WorkflowState {
  return {
    id: 'wf-1',
    type: 'trip-booking-saga',
    status: 'running',
    input: {},
    versionTuple: { workflowVersion: '1' },
    createdAt: 1_000,
    updatedAt: 1_000,
    ...overrides,
  };
}

type EntryOverrides = { [K in keyof WorkflowTimelineEntry]?: WorkflowTimelineEntry[K] | undefined };

function entry(overrides: EntryOverrides): WorkflowTimelineEntry {
  // A key set to `undefined` stands for an entry the engine reported without it.
  return {
    step: 1,
    operationType: 'activity',
    operationLabel: 'doThing',
    inputSummary: '{}',
    timestamp: 1_000,
    status: 'completed',
    ...overrides,
  } as WorkflowTimelineEntry;
}

/** `count` finished steps, called "Step 1" and so on. */
function manySteps(count: number): WorkflowTimelineEntry[] {
  return Array.from({ length: count }, (_, index) =>
    entry({ step: index + 1, operationLabel: `step_${String(index + 1)}`, duration: 5 }),
  );
}

class InertFleet {
  caughtUp = false;
  #handler: ((frame: FleetEventFrame) => void) | null = null;

  subscribe(onFrame: (frame: FleetEventFrame) => void): () => void {
    this.#handler = onFrame;
    return () => {
      this.#handler = null;
    };
  }

  emit(frame: FleetEventFrame): void {
    this.#handler?.(frame);
  }
}

function inertQueryClient(): QueryClient {
  return new QueryClient({ defaultOptions: { queries: { retry: false } } });
}

function baseClient(
  entries: WorkflowTimelineEntry[],
  pendingItems: ReadonlyArray<{
    token: string;
    operationId: string;
    activityName: string;
    step: number;
    attempt: number;
    createdAt: number;
  }> = [],
) {
  return {
    operations: {
      'weft.workflows.timeline.get': async () => entries,
      'weft.workflows.activities.pending.list': async () => ({ items: pendingItems }),
      'weft.activities.complete': async () => ({ ok: true as const }),
      'weft.activities.fail': async () => ({ ok: true as const }),
    },
  };
}

function liveObservations(): WorkflowLiveObservations {
  return new WorkflowLiveObservations(new InertFleet(), inertQueryClient(), 'wf-1');
}

/** Gives every element `width` pixels, since the test browser lays nothing out. */
function spyOnWidth(width: number): { restore: () => void } {
  const own = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientWidth');
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', {
    configurable: true,
    get: () => width,
  });
  return {
    restore: () => {
      if (own === undefined) Reflect.deleteProperty(HTMLElement.prototype, 'clientWidth');
      else Object.defineProperty(HTMLElement.prototype, 'clientWidth', own);
    },
  };
}

describe('TimelineTab', () => {
  test('shows an empty state with no steps', async () => {
    const { getByText } = render(TimelineTabHarness, {
      props: {
        client: baseClient([]),
        workflow: workflow(),
        liveObservations: liveObservations(),
        finalizerStatus: null,
      },
    });

    await waitFor(() => expect(getByText('No steps yet')).not.toBeNull());
  });

  test('a run of ten steps or more has the filter and a frame that scrolls; a shorter one has neither', async () => {
    const show = (count: number) =>
      render(TimelineTabHarness, {
        props: {
          client: baseClient(manySteps(count)),
          workflow: workflow({ id: `wf-length-${String(count)}` }),
          liveObservations: liveObservations(),
          finalizerStatus: null,
        },
      });
    const short = show(9);
    await waitFor(() => expect(short.getByText('9 steps so far')).not.toBeNull());
    expect(short.queryAllByRole('radio')).toHaveLength(0);
    expect(short.getByTestId('run-steps').hasAttribute('data-long')).toBe(false);
    short.unmount();

    const width = spyOnWidth(600);
    const long = show(10);
    await waitFor(() => expect(long.getByText('10 steps so far')).not.toBeNull());
    expect(long.getAllByRole('radio').map((radio) => radio.textContent?.trim())).toEqual([
      'All',
      'Failed',
      'Running',
    ]);
    expect(long.getByTestId('run-steps').hasAttribute('data-long')).toBe(true);
    width.restore();
  });

  test('lists the steps in order, each in words, under how many there are', async () => {
    const entries = [
      entry({ step: 1, operationLabel: 'reserveFlight' }),
      entry({ step: 2, operationLabel: 'reserveHotel', status: 'running' }),
    ];

    const { getAllByText, getByRole } = render(TimelineTabHarness, {
      props: {
        client: baseClient(entries),
        workflow: workflow(),
        liveObservations: liveObservations(),
        finalizerStatus: null,
      },
    });

    await waitFor(() => {
      expect(getAllByText('Reserve flight').length).toBeGreaterThan(0);
      expect(getAllByText('Reserve hotel').length).toBeGreaterThan(0);
    });
    expect(getByRole('heading', { level: 3, name: '2 steps so far' })).not.toBeNull();
  });

  test('draws every step’s bar on one scale, from the run’s start', async () => {
    const entries = [
      entry({ step: 1, operationLabel: 'first', timestamp: 1_000, duration: 250 }),
      entry({ step: 2, operationLabel: 'second', timestamp: 1_250, duration: 750 }),
    ];

    const { container } = render(TimelineTabHarness, {
      props: {
        client: baseClient(entries),
        workflow: workflow({ createdAt: 1_000 }),
        liveObservations: liveObservations(),
        finalizerStatus: null,
        now: 5_000,
      },
    });

    await waitFor(() => expect(container.querySelectorAll('.ib-step-row__bar')).toHaveLength(2));
    const [first, second] = [...container.querySelectorAll('.ib-step-row__bar')].map((bar) =>
      bar.getAttribute('style'),
    );
    expect(first).toContain('--start: 0%');
    expect(first).toContain('inline-size: 25%');
    expect(second).toContain('--start: 25%');
    expect(second).toContain('inline-size: 75%');
  });

  test('opening a step shows it beside the list, links it to Events, and marks its row current', async () => {
    const entries = [entry({ step: 1, operationLabel: 'reserveFlight' })];

    const { getByText, getByRole, getAllByRole } = render(TimelineTabHarness, {
      props: {
        client: baseClient(entries),
        workflow: workflow({ id: 'wf-select-1' }),
        liveObservations: liveObservations(),
        finalizerStatus: null,
      },
    });

    await waitFor(() => expect(getByText('Reserve flight')).not.toBeNull());
    const row = getByRole('button', { name: /Reserve flight/ });
    expect(row.getAttribute('aria-current')).toBeNull();

    await fireEvent.click(row);

    await waitFor(() => {
      expect(getAllByRole('heading', { level: 3, name: 'Reserve flight' })).toHaveLength(1);
    });
    expect(getByRole('button', { name: /Reserve flight/ }).getAttribute('aria-current')).toBe(
      'true',
    );
    expect(timelineSelectionFor('wf-select-1').selectedStepId).toBe('step-1');
  });

  describe('the step that opens itself', () => {
    let restoreWidth: (() => void) | undefined;
    afterEach(() => {
      restoreWidth?.();
      restoreWidth = undefined;
    });

    /** Shows a run whose steps have `width` pixels. */
    function show(
      width: number,
      state: Partial<WorkflowState> & { id: string },
      entries: WorkflowTimelineEntry[],
      file: Partial<ComponentProps<typeof TimelineTabHarness>> = {},
    ) {
      restoreWidth = spyOnWidth(width).restore;
      return render(TimelineTabHarness, {
        props: {
          client: baseClient(entries),
          workflow: workflow(state),
          liveObservations: liveObservations(),
          finalizerStatus: null,
          ...file,
        },
      });
    }

    const failed = [
      entry({ step: 1, operationLabel: 'reserveFlight', duration: 5 }),
      entry({ step: 2, operationLabel: 'chargeCard', status: 'failed', duration: 5 }),
      entry({ step: 3, operationLabel: 'refundCard', duration: 5 }),
    ];
    const running = [
      entry({ step: 1, operationLabel: 'reserveFlight', duration: 5 }),
      entry({ step: 2, operationLabel: 'chargeCard', status: 'running' }),
    ];

    test.each([
      ['failed', 'wf-auto-failed', failed],
      ['running', 'wf-auto-running', running],
    ] as const)(
      'is the one a %s run stands at, and neither filters Events nor changes the address',
      async (status, id, entries) => {
        const navigate = spyOn(router, 'navigate');
        try {
          const view = show(900, { id, status }, [...entries]);
          await waitFor(() =>
            expect(view.getByRole('article', { name: 'Charge card' })).not.toBeNull(),
          );
          expect(timelineSelectionFor(id).selectedStepId).toBeNull();
          expect(navigate).not.toHaveBeenCalled();

          // A person who then chooses it has chosen it.
          await fireEvent.click(view.getByRole('button', { name: /Charge card/ }));
          expect(timelineSelectionFor(id).selectedStepId).toBe('step-2');
          expect(navigate).toHaveBeenCalled();
        } finally {
          navigate.mockRestore();
        }
      },
    );

    test('takes the picker’s place on a phone when a person opens one', async () => {
      const own = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollWidth');
      Object.defineProperty(HTMLElement.prototype, 'scrollWidth', {
        configurable: true,
        get: () => 900,
      });
      try {
        const view = show(343, { id: 'wf-phone', status: 'completed' }, failed, { inTabs: true });
        await waitFor(() => expect(view.getByText('3 steps ran')).not.toBeNull());
        const picker = () => view.container.querySelector('.cinder-tabs__collapse');
        await waitFor(() => expect(picker()).not.toBeNull());
        await fireEvent.click(view.getByRole('button', { name: /Charge card/ }));
        await waitFor(() => expect(picker()).toBeNull());
      } finally {
        if (own === undefined) Reflect.deleteProperty(HTMLElement.prototype, 'scrollWidth');
        else Object.defineProperty(HTMLElement.prototype, 'scrollWidth', own);
      }
    });

    test('is the only one of a run that is over, however it ended', async () => {
      const only = entry({ step: 1, stepIndex: 0, operationLabel: 'reserveFlight', duration: 5 });
      const view = show(900, { id: 'wf-auto-only', status: 'completed' }, [only]);
      await waitFor(() =>
        expect(view.getByRole('article', { name: 'Reserve flight' })).not.toBeNull(),
      );
      // The open step says the number its row shows.
      expect(view.container.querySelector('.ib-step-row__number')?.textContent).toBe('1');
      expect(
        view.container.querySelector('.ib-step-detail__status')?.firstElementChild?.textContent,
      ).toBe('Step 1');
    });

    const charge = { title: 'Charge the card', kind: 'activity', handler: 'agent' };
    const ofFile = { documentWorkflow: true, names: { steps: [charge], reachedAt: 1 } };
    const retried = [
      entry({ step: 1, stepIndex: 0, documentStep: 0, status: 'failed', duration: 5 }),
      entry({ step: 2, stepIndex: 1, operationType: 'sleep', operationLabel: 'sleep' }),
      entry({ step: 3, stepIndex: 0, documentStep: 0, duration: 5 }),
    ];

    test('is the try that succeeded when the only step took more than one', async () => {
      const view = show(900, { id: 'wf-auto-retried', status: 'completed' }, retried, ofFile);
      await waitFor(() => expect(view.getByText('1 step ran in 2 tries')).not.toBeNull());
      await waitFor(() =>
        expect(view.container.querySelector('article[data-step="3"]')).not.toBeNull(),
      );
      const labels = [1, 2, 3].map(
        (step) =>
          view.container.querySelector(`[data-step-row="${String(step)}"] .ib-step-row__name`)
            ?.textContent,
      );
      // Its row is under the first try's, which has said the step's name; a screen reader hears both.
      expect(labels).toEqual(['Charge the card', undefined, 'Try 2']);
      expect(view.getByRole('button', { name: /Charge the card\s*Try 2/ })).not.toBeNull();
      expect(view.container.querySelector('article[data-step="3"]')?.textContent).toContain(
        'Try 2',
      );
    });

    test('shows a pause under the try it follows, and opens that try while the run waits', async () => {
      const waiting = [
        ...retried.slice(0, 1),
        entry({
          step: 2,
          stepIndex: 1,
          operationType: 'sleep',
          operationLabel: 'sleep',
          status: 'running',
        }),
      ];
      const view = show(900, { id: 'wf-waiting', status: 'running' }, waiting, {
        ...ofFile,
        now: 41_000,
      });
      await waitFor(() =>
        expect(view.container.querySelector('article[data-step="1"]')).not.toBeNull(),
      );
      expect(view.getByText('1 step so far')).not.toBeNull();
      expect(view.container.querySelectorAll('[data-step-row]')).toHaveLength(1);
      expect(view.getByText('Has waited 40s to try again')).not.toBeNull();
    });

    test('opens the try a pause follows from an address that names the pause', async () => {
      router.navigate('/runs/wf-old-link?step=2', { replace: true });
      try {
        const view = show(900, { id: 'wf-old-link', status: 'completed' }, retried, ofFile);
        await waitFor(() =>
          expect(view.container.querySelector('article[data-step="1"]')).not.toBeNull(),
        );
      } finally {
        router.navigate('/', { replace: true });
      }
    });

    test('finds a run in a pause under Running, at the try it will make again', async () => {
      const tries = [...Array(10).keys()].flatMap((at) => [
        entry({ step: at * 2 + 1, stepIndex: 0, documentStep: 0, status: 'failed', duration: 5 }),
        entry({
          step: at * 2 + 2,
          stepIndex: at + 1,
          operationType: 'sleep',
          operationLabel: 'sleep',
          status: at === 9 ? 'running' : 'completed',
        }),
      ]);
      const view = show(900, { id: 'wf-pause-only', status: 'running' }, tries, ofFile);
      await waitFor(() => expect(view.getByText('1 step so far in 10 tries')).not.toBeNull());
      expect(view.getByRole('radio', { name: /^Failed\s*, 10$/ })).not.toBeNull();
      await fireEvent.click(view.getByRole('radio', { name: 'Running' }));
      expect(view.container.querySelectorAll('[data-step-row]')).toHaveLength(1);
      // Alone in the list, so it says its step's name again.
      expect(
        view.container.querySelector('[data-step-row="19"] .ib-step-row__name')?.textContent,
      ).toBe('Charge the card');
      expect(view.getByText('1 step so far')).not.toBeNull();
    });

    test.each([
      ['a run that succeeded', 900, 'completed', 'wf-auto-done'],
      ['a narrow screen, where it would hide the list', 343, 'failed', 'wf-auto-narrow'],
    ] as const)('is not for %s', async (_, width, status, id) => {
      const view = show(width, { id, status }, failed);
      await waitFor(() => expect(view.getByText('3 steps ran')).not.toBeNull());
      expect(view.queryByRole('article')).toBeNull();
    });
  });

  test('a long list has a height of its own only while the panes are side by side', async () => {
    const width = spyOnWidth(599);
    try {
      const { getByTestId, getByText } = render(TimelineTabHarness, {
        props: {
          client: baseClient(manySteps(10)),
          workflow: workflow({ id: 'wf-long-stacked' }),
          liveObservations: liveObservations(),
          finalizerStatus: null,
        },
      });
      await waitFor(() => expect(getByText('Step 10')).not.toBeNull());
      expect(getByTestId('run-steps').hasAttribute('data-long')).toBe(false);
    } finally {
      width.restore();
    }
  });

  test('filters to Failed and to Running, and offers a way back when nothing matches', async () => {
    const entries = [
      ...manySteps(9),
      entry({ step: 10, operationLabel: 'brokenStep', status: 'failed' }),
      entry({ step: 11, operationLabel: 'openStep', status: 'running', duration: undefined }),
    ];

    const { getByRole, getByText, queryByText } = render(TimelineTabHarness, {
      props: {
        client: baseClient(entries),
        workflow: workflow({ id: 'wf-filter-1' }),
        liveObservations: liveObservations(),
        finalizerStatus: null,
      },
    });

    await waitFor(() => expect(getByText('Step 1')).not.toBeNull());
    await fireEvent.click(getByRole('radio', { name: /^Failed\s*, 1$/ }));
    await waitFor(() => expect(queryByText('Step 1')?.outerHTML ?? null).toBeNull());
    expect(getByText('Broken step')).not.toBeNull();
    expect(getByRole('heading', { level: 3, name: '1 of 11 steps' })).not.toBeNull();

    await fireEvent.click(getByRole('radio', { name: 'Running' }));
    await waitFor(() => expect(getByText('Open step')).not.toBeNull());
    expect(queryByText('Broken step')).toBeNull();
  });

  test('says so, with a way to try again, when the steps cannot be read', async () => {
    const { findByText, findByRole } = render(TimelineTabHarness, {
      props: {
        client: {
          ...baseClient([]),
          operations: {
            ...baseClient([]).operations,
            'weft.workflows.timeline.get': async () => {
              throw new Error('timeline is down');
            },
          },
        },
        workflow: workflow({ id: 'wf-error-1' }),
        liveObservations: liveObservations(),
        finalizerStatus: null,
      },
    });

    expect(await findByText('The steps could not be read')).not.toBeNull();
    expect(await findByRole('button', { name: 'Try again' })).not.toBeNull();
  });
});
