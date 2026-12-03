/**
 * What happened in an instance of a workflow file (`run-instance-happened.svelte`): the step a run
 * parked on a signal is on says what it waits for and what sends it on (row 56h).
 */
import { cleanup, render } from '@testing-library/svelte';
import { afterEach, describe, expect, test } from 'bun:test';

import RunInstanceHappened from './run-instance-happened.svelte';

afterEach(cleanup);

const STARTED = Date.parse('2026-11-02T09:50:02-06:00');

const ENTRIES = [
  {
    key: 'step-1',
    title: 'Step 1, Find the last release',
    offsetMilliseconds: 1_000,
    state: 'done',
  },
  {
    key: 'step-2',
    title: 'Step 2, Wait for approval',
    offsetMilliseconds: 9_000,
    state: 'current',
  },
] as const;

describe('RunInstanceHappened', () => {
  test('the current step of a run waiting for a signal names it and says what sends it on (56h)', () => {
    const { container } = render(RunInstanceHappened, {
      props: {
        runId: 'run-1',
        entries: ENTRIES,
        startedAt: STARTED,
        progress: undefined,
        waitingForSignals: ['notes-approved'],
      },
    });

    const details = [...container.querySelectorAll('.ib-run-happened__detail')];
    expect(details.map((detail) => detail.textContent)).toEqual([
      'Waiting for signal notes-approved. It starts again when something sends it.',
    ]);
    expect(details[0]?.closest('li')?.textContent).toContain('Step 2, Wait for approval');
  });

  test('a run that waits for no signal has no detail under its steps', () => {
    const { container } = render(RunInstanceHappened, {
      props: { runId: 'run-1', entries: ENTRIES, startedAt: STARTED, progress: undefined },
    });

    expect(container.querySelector('.ib-run-happened__detail')).toBeNull();
  });
});
