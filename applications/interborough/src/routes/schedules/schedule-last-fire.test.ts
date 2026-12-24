/**
 * `<ScheduleLastFire>` follows the engine: it is shown once a schedule has fired, and the word
 * after the date is how the newest run ended ("Last ran Oct 30 and failed"). The fleet feed moves it when the schedule fires
 * again and when that run settles (Codex review on COR-1654): the cached history of an earlier fire
 * must never sit beside a later fire's time.
 */
import type { QueryClient } from '@tanstack/svelte-query';
import { render, waitFor } from '@testing-library/svelte';
import { describe, expect, test } from 'bun:test';

import type { HttpClient, WorkflowState } from '@lostgradient/weft';

import { quietFor } from '@lostgradient/testing/wait-until';
import {
  applyFleetEventFrame,
  applyScheduleFleetFrame,
} from '~/src/lib/live-source/cache-integration.ts';
import type { FleetEventFrame } from '~/src/lib/live-source/fleet-event-source.svelte.ts';
import { AUTHORIZATION_SCOPES, principalQueryScope } from '~/src/lib/scopes.svelte.ts';
import ScheduleLastFireHarness from './schedule-last-fire-test-harness.test-harness.svelte';
import { scheduleRunHistoryQueryKey } from './schedule-queries.ts';

const harnessPrincipal = { scopes: AUTHORIZATION_SCOPES, unauthenticatedAccess: null };

function scopedHistoryKey(scheduleId: string) {
  return [...scheduleRunHistoryQueryKey(scheduleId), principalQueryScope(harnessPrincipal)];
}

/** The text a component shows, with its whitespace collapsed. */
function textOf(container: HTMLElement): string {
  return (container.textContent ?? '').replaceAll(/\s+/g, ' ').trim();
}

type Run = { id: string; status: string; createdAt: number; updatedAt: number };

function run(id: string, status: string, createdAt: number): Run {
  return { id, status, createdAt, updatedAt: createdAt + 1 };
}

/**
 * Just what the component reads of the engine's client: the schedule's runs, newest first, and for a
 * run that failed the steps it went through, which say where it stopped.
 */
function clientListing(
  history: { runs: Run[] },
  failedStep?: { step: number; stepIndex: number },
  state?: Pick<WorkflowState, 'status' | 'waitingForSignals'>,
): HttpClient {
  return {
    baseUrl: 'http://localhost:1',
    headers: {},
    operations: {
      'weft.workflows.list': async () => ({
        items: history.runs,
        total: history.runs.length,
        offset: 0,
        limit: 10,
      }),
      'weft.workflows.get': async () => state ?? null,
      'weft.workflows.timeline.get': async () =>
        failedStep === undefined
          ? []
          : [{ ...failedStep, status: 'failed', operationLabel: 'Collect' }],
      'weft.workflows.scheduleprovenance.get': async () => null,
    },
  } as unknown as HttpClient;
}

function frame(kind: string, workflowId?: string): FleetEventFrame {
  return {
    kind,
    ...(workflowId === undefined ? {} : { workflowId }),
    sequence: 1,
    cursor: '1',
    emittedAtMs: 0,
    payload: { scheduleId: 'nightly' },
  };
}

describe('ScheduleLastFire in the summary line of a schedule’s page', () => {
  test('says Last ran with the date and how it ended: done, failed, and Never run', async () => {
    const history = { runs: [run('run-1', 'completed', 1_000)] };
    const { container, rerender } = render(ScheduleLastFireHarness, {
      props: {
        client: clientListing(history),
        scheduleId: 'nightly',
        lastFireAt: 1_000,
        summary: true,
      },
    });
    await waitFor(() =>
      expect(textOf(container)).toMatch(/^Last ran [A-Z][a-z]{2} \d{1,2} and finished$/),
    );

    history.runs = [run('run-2', 'failed', 2_000), run('run-1', 'completed', 1_000)];
    await rerender({ lastFireAt: 2_000 });
    await waitFor(() =>
      expect(textOf(container)).toMatch(/^Last ran [A-Z][a-z]{2} \d{1,2} and failed$/),
    );

    await rerender({ lastFireAt: undefined });
    expect(textOf(container)).toBe('Never run');
  });
});

describe('ScheduleLastFire names the run the last fire launched', () => {
  test('uses a running status on the list without changing the detail summary', async () => {
    const client = clientListing({ runs: [run('run-1', 'running', 1_000)] });
    const { container, rerender } = render(ScheduleLastFireHarness, {
      props: { client, scheduleId: 'nightly', lastFireAt: 1_000 },
    });

    await waitFor(() => expect(textOf(container)).toBe('Running'));
    await rerender({ summary: true });
    expect(textOf(container)).toMatch(/^Last ran [A-Z][a-z]{2} \d{1,2}$/);
  });

  test('distinguishes a visible review on the same run from an external signal', async () => {
    const client = clientListing({ runs: [run('run-1', 'suspended', 1_000)] }, undefined, {
      status: 'suspended',
      waitingForSignals: ['release-approved'],
    });
    const { container, rerender } = render(ScheduleLastFireHarness, {
      props: {
        client,
        scheduleId: 'nightly',
        lastFireAt: 1_000,
        waitingRunIds: new Set(['unrelated']),
      },
    });
    await waitFor(() => expect(textOf(container)).toBe('Waiting'));

    await rerender({ waitingRunIds: new Set(['run-1']) });
    expect(textOf(container)).toBe('Waiting on you');

    await rerender({ waitingRunIds: new Set() });
    expect(textOf(container)).toBe('Waiting');
  });

  test('keeps a pending review visible after the selected engine run settled', async () => {
    const client = clientListing({ runs: [run('run-1', 'completed', 1_000)] });
    const { container } = render(ScheduleLastFireHarness, {
      props: {
        client,
        scheduleId: 'nightly',
        lastFireAt: 1_000,
        waitingRunIds: new Set(['run-1']),
      },
    });
    await waitFor(() => expect(textOf(container)).toBe('Waiting on you'));
  });

  test('does not use a cached review without the reviews read scope', async () => {
    const client = clientListing({ runs: [run('run-1', 'suspended', 1_000)] }, undefined, {
      status: 'suspended',
      waitingForSignals: ['release-approved'],
    });
    const { container } = render(ScheduleLastFireHarness, {
      props: {
        client,
        scheduleId: 'nightly',
        lastFireAt: 1_000,
        waitingRunIds: new Set(['run-1']),
        scopes: ['schedules:read', 'workflows:read'],
      },
    });
    await waitFor(() => expect(textOf(container)).toBe('Waiting'));
  });

  test('keeps the date for a suspension with no known signal or review', async () => {
    const client = clientListing({ runs: [run('run-1', 'suspended', 1_000)] }, undefined, {
      status: 'suspended',
    });
    const { container, rerender } = render(ScheduleLastFireHarness, {
      props: {
        client,
        scheduleId: 'nightly',
        lastFireAt: 1_000,
        waitingRunIds: new Set(['run-1']),
      },
    });
    await waitFor(() => expect(textOf(container)).toBe('Waiting on you'));
    await rerender({ waitingRunIds: new Set() });
    expect(textOf(container)).toMatch(/^Last ran [A-Z][a-z]{2} \d{1,2}$/);
  });

  test('says where a failed run stopped in the summary line, and only there', async () => {
    const history = { runs: [run('run-2', 'failed', 2_000)] };
    const client = clientListing(history, { step: 1, stepIndex: 1 });
    const summary = render(ScheduleLastFireHarness, {
      props: { client, scheduleId: 'nightly', lastFireAt: 2_000, summary: true },
    });
    await waitFor(() =>
      expect(textOf(summary.container)).toMatch(
        /^Last ran [A-Z][a-z]{2} \d{1,2} and failed at step 2$/,
      ),
    );
    summary.unmount();

    const list = render(ScheduleLastFireHarness, {
      props: { client, scheduleId: 'nightly', lastFireAt: 2_000 },
    });
    await waitFor(() =>
      expect(textOf(list.container)).toMatch(/^Last ran [A-Z][a-z]{2} \d{1,2} and failed$/),
    );
  });

  test('is not a run a person started after the fire, which is going or newer', async () => {
    // A run started with Run now two days after the last fire is the newest run, but not the fire's.
    const history = {
      runs: [run('run-now', 'running', 2_000_000_000), run('run-fire', 'failed', 1_000)],
    };
    const { container } = render(ScheduleLastFireHarness, {
      props: {
        client: clientListing(history, { step: 1, stepIndex: 1 }),
        scheduleId: 'nightly',
        lastFireAt: 1_000,
        summary: true,
      },
    });
    await waitFor(() =>
      expect(textOf(container)).toMatch(/^Last ran [A-Z][a-z]{2} \d{1,2} and failed at step 2$/),
    );
  });
});

describe('ScheduleLastFire as the schedule fires again', () => {
  test('moves a pending last fire into Running when the fleet reports its start', async () => {
    const history = { runs: [run('run-1', 'pending', 1_000)] };
    let queryClient: QueryClient | undefined;
    const { container } = render(ScheduleLastFireHarness, {
      props: {
        client: clientListing(history),
        scheduleId: 'nightly',
        lastFireAt: 1_000,
        onQueryClient: (created: QueryClient) => {
          queryClient = created;
        },
      },
    });
    await waitFor(() =>
      expect(queryClient?.getQueryState(scopedHistoryKey('nightly'))?.status).toBe('success'),
    );
    expect(textOf(container)).toMatch(/^Last ran [A-Z][a-z]{2} \d{1,2}$/);
    history.runs = [run('run-1', 'running', 1_000)];
    applyFleetEventFrame(queryClient!, frame('workflow:started', 'run-1'));
    await waitFor(() => expect(textOf(container)).toBe('Running'));
  });

  test('shows the outcome of the newest run, not the run it showed when it first rendered', async () => {
    const history = { runs: [run('run-1', 'completed', 1_000)] };
    let queryClient: QueryClient | undefined;
    const { container, rerender } = render(ScheduleLastFireHarness, {
      props: {
        client: clientListing(history),
        scheduleId: 'nightly',
        lastFireAt: 1_000,
        onQueryClient: (created: QueryClient) => {
          queryClient = created;
        },
      },
    });
    const outcome = () =>
      container.querySelector('[data-testid="schedule-last-fire"]')?.getAttribute('data-outcome');
    await waitFor(() => expect(outcome()).toBe('succeeded'));
    expect(textOf(container)).toMatch(/^Last ran [A-Z][a-z]{2} \d{1,2}$/);

    // The same wiring the shell makes: one subscription, applying each frame to the query cache.
    const deliver = (next: FleetEventFrame) => applyFleetEventFrame(queryClient!, next);

    // It fires again: the new run is going, so how it ended is not known yet, and the success of
    // the one before it is no longer the answer.
    history.runs = [run('run-2', 'running', 2_000), run('run-1', 'completed', 1_000)];
    await rerender({ lastFireAt: 2_000 });
    deliver(frame('schedule:fired', 'run-2'));
    await waitFor(() => expect(textOf(container)).toBe('Running'));
    expect(outcome()).toBe('unknown');

    // The run fails: the glyph changes from success to failure.
    history.runs = [run('run-2', 'failed', 2_000), run('run-1', 'completed', 1_000)];
    deliver(frame('workflow:failed', 'run-2'));
    await waitFor(() => expect(outcome()).toBe('failed'));
    expect(textOf(container)).toMatch(/^Last ran [A-Z][a-z]{2} \d{1,2} and failed$/);
  });

  test('a run that settles in a history the schedule does not own leaves the outcome alone', async () => {
    const history = { runs: [run('run-1', 'completed', 1_000)] };
    let queryClient: QueryClient | undefined;
    const { container } = render(ScheduleLastFireHarness, {
      props: {
        client: clientListing(history),
        scheduleId: 'nightly',
        lastFireAt: 1_000,
        onQueryClient: (created: QueryClient) => {
          queryClient = created;
        },
      },
    });
    const outcome = () =>
      container.querySelector('[data-testid="schedule-last-fire"]')?.getAttribute('data-outcome');
    await waitFor(() => expect(outcome()).toBe('succeeded'));

    history.runs = [run('run-1', 'failed', 1_000)];
    applyScheduleFleetFrame(queryClient!, frame('workflow:failed', 'someone-elses-run'));
    await quietFor(50);

    expect(outcome()).toBe('succeeded');
  });
});

describe('ScheduleLastFire for a schedule that has not fired', () => {
  test('says "Never run", and a phone says nothing', async () => {
    const client = clientListing({ runs: [] });
    const first = render(ScheduleLastFireHarness, {
      props: { client, scheduleId: 'nightly', lastFireAt: undefined },
    });
    expect(textOf(first.container)).toBe('Never run');
    first.unmount();
    const phone = render(ScheduleLastFireHarness, {
      props: { client, scheduleId: 'nightly', lastFireAt: undefined, phone: true },
    });
    expect(textOf(phone.container)).toBe('');
  });

  test('a phone says "Last ran" and a canceled run says so', async () => {
    const history = { runs: [run('run-1', 'cancelled', 1_000)] };
    const { container } = render(ScheduleLastFireHarness, {
      props: {
        client: clientListing(history),
        scheduleId: 'nightly',
        lastFireAt: 1_000,
        phone: true,
      },
    });
    await waitFor(() =>
      expect(textOf(container)).toMatch(/^Last ran [A-Z][a-z]{2} \d{1,2} and was canceled$/),
    );
  });
});
