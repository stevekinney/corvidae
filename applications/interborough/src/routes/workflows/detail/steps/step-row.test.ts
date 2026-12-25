import type { WorkflowTimelineEntry } from '@lostgradient/weft';
import { fireEvent, render } from '@testing-library/svelte';
import { describe, expect, test } from 'bun:test';

import type { WaterfallBar } from '@lostgradient/interborough-plugin/step-waterfall';
import StepRow from './step-row.svelte';

type EntryOverrides = { [K in keyof WorkflowTimelineEntry]?: WorkflowTimelineEntry[K] | undefined };

function entry(overrides: EntryOverrides = {}): WorkflowTimelineEntry {
  // A key set to `undefined` stands for an entry the engine reported without it.
  return {
    step: 3,
    operationType: 'activity',
    operationLabel: 'chargeCard',
    inputSummary: '{}',
    timestamp: 1_000,
    duration: 18,
    status: 'completed',
    ...overrides,
  } as WorkflowTimelineEntry;
}

const bar: WaterfallBar = { offset: 25, width: 50, open: false, instant: false, startedAfter: 5 };

function row(overrides: Partial<{ selected: boolean; open: () => void }> = {}) {
  return { selected: false, active: false, open: () => {}, ...overrides };
}

describe('StepRow', () => {
  test('names the step in words alone, with how long it took and no word for success', () => {
    const { container, getByRole, getByText, queryByText } = render(StepRow, {
      props: { entry: entry(), bar, open: true, row: row() },
    });
    expect(getByText('Charge card')).not.toBeNull();
    expect(getByText('18ms')).not.toBeNull();
    // The name in code is the open step's to show; success is the dot, which a screen reader reads.
    expect(queryByText('chargeCard')).toBeNull();
    expect(getByRole('img', { name: 'Succeeded' })).not.toBeNull();
    expect(container.querySelector('.ib-step-row__word')).toBeNull();
  });

  test('shows its number apart from its name, and keeps the space when it has none', () => {
    const numberIn = (number: number | undefined) =>
      render(StepRow, { props: { entry: entry(), number, bar, open: true, row: row() } }).container;
    const numbered = numberIn(2);
    expect(numbered.querySelector('.ib-step-row__number')?.textContent).toBe('2');
    expect(numbered.querySelector('.ib-step-row__name')?.textContent).toBe('Charge card');
    expect(numberIn(undefined).querySelector('.ib-step-row__number')?.textContent).toBe('');
  });

  test.each([
    ['completed', false, 150_000, undefined, 'Waited 2m 30s before trying again'],
    ['running', true, undefined, 40_000, 'Has waited 40s to try again'],
    ['running', false, undefined, undefined, 'Stopped before trying again'],
  ] as const)(
    'says a %s pause (open: %p) under the try it follows, as words and nothing to open',
    (status, open, duration, elapsed, words) => {
      const pause = { entry: entry({ operationType: 'sleep', status, duration }), open, elapsed };
      const { getByText, getAllByRole } = render(StepRow, {
        props: { entry: entry({ status: 'failed' }), pause, bar, open: false, row: row() },
      });
      expect(getByText(words).closest('button')).toBeNull();
      // The row's own dot and bar, and none for the pause.
      expect(getAllByRole('img')).toHaveLength(2);
      expect(getAllByRole('button')).toHaveLength(1);
    },
  );

  test('ends in the arrow Cinder shows while the list and the step take turns', () => {
    const { getByRole } = render(StepRow, {
      props: { entry: entry(), bar, open: true, row: row() },
    });
    expect(getByRole('button').querySelector('.cinder-selectable-row__arrow')).not.toBeNull();
  });

  test.each([
    ['failed', 'Failed'],
    ['timed-out', 'Timed out'],
    ['cancelled', 'Canceled'],
  ] as const)('says in a word that a step %s, once to a screen reader', (value, word) => {
    const { container, getByRole } = render(StepRow, {
      props: { entry: entry({ status: value }), bar, open: false, row: row() },
    });
    const said = container.querySelector('.ib-step-row__word');
    expect(said?.textContent).toBe(word);
    expect(said?.getAttribute('aria-hidden')).toBe('true');
    expect(getByRole('img', { name: word })).not.toBeNull();
  });

  test('places the bar by the step’s start and duration, as a share of the run', () => {
    const { container } = render(StepRow, {
      props: { entry: entry(), bar, open: true, row: row() },
    });
    const drawn = container.querySelector<HTMLElement>('.ib-step-row__bar');
    expect(drawn?.getAttribute('style')).toContain('--start: 25%');
    expect(drawn?.getAttribute('style')).toContain('inline-size: 50%');
    expect(drawn?.getAttribute('data-status')).toBe('completed');
    const track = container.querySelector('[data-waterfall]');
    expect(track?.getAttribute('aria-label')).toBe('Started 5ms into the run, took 18ms');
  });

  test('starts a bar at the track’s edge when it began almost with the run, and ends it where it did', () => {
    const { container } = render(StepRow, {
      props: { entry: entry(), bar: { ...bar, offset: 2, width: 40 }, open: true, row: row() },
    });
    const drawn = container.querySelector('.ib-step-row__bar');
    expect(drawn?.getAttribute('style')).toContain('--start: 0%');
    expect(drawn?.getAttribute('style')).toContain('inline-size: 42%');
  });

  test('keeps bars in the order they began when both start at the track’s edge', () => {
    for (const instant of [true, false]) {
      const { container } = render(StepRow, {
        props: { entry: entry(), bar: { ...bar, offset: 2, instant }, open: true, row: row() },
      });
      expect(container.querySelector('.ib-step-row__bar')?.getAttribute('style')).toContain(
        '--start: 0%',
      );
    }
  });

  test('draws a track and no bar for a step with no start time, and says so', () => {
    const { container } = render(StepRow, {
      props: { entry: entry(), bar: undefined, open: true, row: row() },
    });
    expect(container.querySelector('.ib-step-row__bar')).toBeNull();
    expect(container.querySelector('[data-waterfall]')?.getAttribute('aria-label')).toBe(
      'no start time kept',
    );
  });

  test('marks a step still going as open and shows how long it has taken', () => {
    const { container, getByText } = render(StepRow, {
      props: {
        entry: entry({ status: 'running', duration: undefined }),
        bar: { ...bar, open: true },
        open: true,
        elapsed: 190_000,
        row: row(),
      },
    });
    expect(container.querySelector('.ib-step-row__bar')?.hasAttribute('data-open')).toBe(true);
    expect(getByText('Running')).not.toBeNull();
    expect(getByText('3m 10s')).not.toBeNull();
  });

  test('says once that how a step ended was not recorded, in the bar’s place', () => {
    const { container, getByRole, getByText, queryByText } = render(StepRow, {
      props: {
        entry: entry({ status: 'running', duration: undefined }),
        bar: { ...bar, open: false },
        open: false,
        row: row(),
      },
    });
    expect(getByRole('img', { name: 'Ended' })).not.toBeNull();
    expect(getByText('How it ended wasn’t recorded')).not.toBeNull();
    expect(queryByText('Running')).toBeNull();
    expect(container.querySelector('.ib-step-row__word')).toBeNull();
    expect(container.querySelector('[data-waterfall]')).toBeNull();
  });

  test('opens the step when it is chosen', async () => {
    let opened = 0;
    const { getByRole } = render(StepRow, {
      props: { entry: entry(), bar, open: true, row: row({ open: () => (opened += 1) }) },
    });
    await fireEvent.click(getByRole('button', { name: /Charge card/ }));
    expect(opened).toBe(1);
  });
});
