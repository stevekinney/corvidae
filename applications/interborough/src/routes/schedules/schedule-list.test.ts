/**
 * `<ScheduleList>` on the sample world's four schedules, against `installWorkflowWorld`, a stand-in
 * for the engine and the Bureau that keeps the schedules, workflow files and what needs attention
 * as a world a test can change: Daily summary (Assistant, four missed runs), Weekly refund audit
 * (its workflow's file can't load, so the Bureau holds it), Release notes digest (a workflow file's
 * trigger) and Inbox triage (paused). Each row is the status-first two-line row, one link to its
 * schedule, with no menu of actions.
 */
import { cleanup, fireEvent, render, waitFor, within } from '@testing-library/svelte';
import { afterEach, beforeEach, describe, expect, setSystemTime, test } from 'bun:test';
import { Window } from 'happy-dom';

import { SCHEDULE_COPY } from '~/src/application/copy/schedules.ts';
import { RETRY_LABEL } from '~/src/application/copy/views.ts';
import { router } from '~/src/lib/router.svelte.ts';
import {
  codeDefinition,
  emptyWorld,
  installWorkflowWorld,
  invalidFile,
  readyFile,
  scheduleFixture,
  sourceDefinition,
  type WorkflowStub,
  type World,
} from '~/src/lib/workflow-world.test-support.ts';
import IndexHarness from './index-test-harness.test-harness.svelte';

const DAY = 24 * 3_600_000;
let stub: WorkflowStub | undefined;

afterEach(() => {
  cleanup();
  stub?.restore();
  stub = undefined;
  Reflect.deleteProperty(window, 'matchMedia');
  setSystemTime();
});

beforeEach(() => {
  // A date in another year is written with its year, so a run due in four days read differently in
  // the last days of December.
  setSystemTime(new Date('2026-06-10T17:00:00.000Z'));
  if (!(window instanceof Window)) throw new Error('expected a happy-dom test window');
  window.happyDOM.setURL('http://localhost/');
});

const REFUND_SCHEDULE = 'bureau-workflow-schedule:order-refund:1';
const RELEASE_SCHEDULE = 'bureau-workflow-schedule:release-notes:1';
const INBOX_SCHEDULE = 'bureau-workflow-schedule:triage-inbox:1';

/** The sample world's schedules, counted from now so "next" and "last" are always in the right place. */
function sampleWorld(overrides: Partial<World> = {}): World {
  const now = Date.now();
  return emptyWorld({
    definitions: [
      codeDefinition('agentRun'),
      sourceDefinition('release-notes'),
      sourceDefinition('triage-inbox'),
    ],
    files: [
      readyFile('release-notes', {
        title: 'Release notes',
        trigger: { kind: 'schedule', spec: '0 11 * * 5', input: { branch: 'main' } },
        steps: [{ handler: 'agent', input: { agent: 'assistant' } }],
        schedule: { id: RELEASE_SCHEDULE, status: 'active', nextFireAt: null },
      }),
      invalidFile('order-refund'),
      readyFile('triage-inbox', {
        title: 'Triage inbox',
        paused: true,
        trigger: { kind: 'schedule', spec: '0 8 * * *' },
        steps: [{ handler: 'agent', input: { agent: 'assistant' } }],
        schedule: { id: INBOX_SCHEDULE, status: 'paused', nextFireAt: null },
      }),
    ],
    schedules: [
      scheduleFixture('daily', 'agentRun', {
        description: 'Daily summary',
        cronExpression: '0 9 * * *',
        missedFireCount: 4,
        lastFireAt: now - 4 * DAY,
        nextFireAt: now + DAY,
      }),
      scheduleFixture(INBOX_SCHEDULE, 'triage-inbox', {
        description: 'Inbox triage',
        status: 'paused',
        cronExpression: '0 8 * * *',
        lastFireAt: now - 9 * DAY,
        nextFireAt: now - 8 * DAY,
      }),
      scheduleFixture(RELEASE_SCHEDULE, 'release-notes', {
        description: 'Release notes digest',
        cronExpression: '0 11 * * 5',
        lastFireAt: now - 3 * DAY,
        nextFireAt: now + 4 * DAY,
      }),
      scheduleFixture(REFUND_SCHEDULE, 'order-refund', {
        description: 'Weekly refund audit',
        status: 'paused',
        cronExpression: '0 11 * * 1',
        nextFireAt: now + 14 * 60_000,
      }),
    ],
    scheduleAgents: { daily: 'assistant' },
    scheduleBlockers: {
      [REFUND_SCHEDULE]: {
        workflow: 'order-refund',
        message: 'The file is not valid JSON.',
        status: 'active',
      },
    },
    savedSteps: { 'order-refund': [{ handler: 'agent', input: { agent: 'tool-runner' } }] },
    agentModels: { assistant: null, 'tool-runner': 'anthropic/claude-sonnet-5-5' },
    agents: [
      { name: 'assistant', displayName: 'assistant', media: null },
      { name: 'tool-runner', displayName: 'tool-runner', media: null },
    ],
    attention: [
      { kind: 'no-provider', area: 'providers', at: now - 3_600_000, provider: 'anthropic' },
      {
        kind: 'missed-runs',
        area: 'schedules',
        at: now - DAY,
        scheduleId: 'daily',
        scheduleName: 'Daily summary',
        count: 4,
        since: now - 3 * DAY,
        occurrences: [],
      },
    ],
    ...overrides,
  });
}

function open(path = '/schedules', world: World = sampleWorld(), scopes?: readonly string[]) {
  stub = installWorkflowWorld(world);
  router.navigate(path, { replace: true });
  return render(IndexHarness, {
    props: {
      client: stub.client,
      externalBureau: true,
      ...(scopes === undefined ? {} : { scopes: scopes as never }),
    },
  });
}

/** The rows, in the order they are listed. */
function rows(container: HTMLElement): HTMLElement[] {
  return [...container.querySelectorAll<HTMLElement>('li[data-schedule]')];
}

const titleOf = (row: HTMLElement): string =>
  row.querySelector('.cinder-stacked-list-item__title')?.textContent?.trim() ?? '';

const lineTwoOf = (row: HTMLElement): string =>
  (row.querySelector('.cinder-stacked-list-item__meta')?.textContent ?? '')
    .replaceAll(/\s+/g, ' ')
    .trim();

const nextOf = (row: HTMLElement): string =>
  row.querySelector('[data-testid="schedule-next"]')?.textContent?.trim() ?? '';

/** A filter segment by its word and its count, whose accessible name is "All, 4". */
function segment(view: ReturnType<typeof within>, word: string, count: number): HTMLElement {
  return view.getByRole('radio', { name: new RegExp(`^${word}\\s*,\\s*${String(count)}$`) });
}

/** The list once the Bureau has said what the schedules start and what needs attention. */
async function listed(container: HTMLElement): Promise<HTMLElement[]> {
  await waitFor(() => {
    const listed = rows(container);
    expect(listed).toHaveLength(4);
    // The workflow whose file can't load has its agent from the last saved version.
    expect(lineTwoOf(listed[1] as HTMLElement)).toContain('Tool runner');
  });
  return rows(container);
}

describe('the heading and the header action', () => {
  test('is Schedules, with its timetable subtitle and a labelled New schedule that makes one', async () => {
    const { container, findByRole } = open();
    await listed(container);

    expect(within(container).getByRole('heading', { level: 1, name: 'Schedules' })).not.toBeNull();
    expect(container.textContent).toMatch(/Runs that start on a timetable\. Times are in .+\./);
    const create = await findByRole('button', { name: 'New schedule' });
    // Its words are on the button, never a "+" alone (owner report, 2026-11-19).
    expect(create.textContent?.trim()).toBe('New schedule');
    expect(create.classList.contains('button-variant-primary')).toBe(true);
    await fireEvent.click(create);
    expect(router.pathname).toBe('/schedules/new');
  });

  test('is inert, and says why, for a caller who may not write schedules', async () => {
    const { container, findByRole } = open('/schedules', sampleWorld(), ['schedules:read']);
    await listed(container);

    const create = await findByRole('button', { name: 'New schedule' });
    expect(create.getAttribute('aria-disabled')).toBe('true');
    await fireEvent.click(create);
    expect(router.pathname).toBe('/schedules');
  });
});

describe('the rows', () => {
  test('are listed with the schedule that missed runs first, then the active ones soonest first, then the paused', async () => {
    const { container } = open();
    const listedRows = await listed(container);

    expect(listedRows.map(titleOf)).toEqual([
      'Daily summary',
      'Weekly refund audit',
      'Release notes digest',
      'Inbox triage',
    ]);
    expect(listedRows.map((row) => row.dataset['statusWord'])).toEqual([
      'Missed runs',
      // The refund audit will not start, so its desktop row says so and not Active.
      'Needs attention',
      'Active',
      'Paused',
    ]);
    expect(listedRows[0]?.querySelector('.cinder-status-dot__qualifier')?.textContent).toBe('4');
  });

  test('say the next run at the right: the day and time, when it is due, or no next run', async () => {
    const { container } = open();
    const [daily, refund, release, inbox] = await listed(container);

    expect(nextOf(daily as HTMLElement)).toMatch(/^Next /);
    // The status and line two say it will not start; the time says only when it is due.
    expect(nextOf(refund as HTMLElement)).toMatch(/^Due [^,]+(, [^,]+)?$/);
    expect(
      (refund as HTMLElement)
        .querySelector('[data-testid="schedule-next"]')
        ?.hasAttribute('data-tone'),
    ).toBe(false);
    expect(nextOf(release as HTMLElement)).toMatch(/^Next /);
    expect(nextOf(inbox as HTMLElement)).toBe('No next run');
  });

  test('keep the cadence, what they run and the last run in columns, and a reason on a line of its own', async () => {
    const { container } = open();
    const listing = await listed(container);
    const columns = (row: HTMLElement): string[] =>
      [...(row.querySelector('.ib-schedule-columns')?.children ?? [])].map((column) =>
        [...(column.children.length > 1 ? column.children : [column])]
          .map((part) => (part.textContent ?? '').replaceAll(/\s+/g, ' ').trim())
          .join(' | '),
      );
    const reasons = (row: HTMLElement): string[] =>
      [...row.querySelectorAll('.ib-schedule-reason')].map((reason) =>
        (reason.textContent ?? '').trim(),
      );
    const [daily, refund, release, inbox] = listing;

    expect(columns(daily!)).toEqual([
      expect.stringMatching(/^Every day at /),
      'Chat with an agent | Assistant',
      expect.stringMatching(/^Last ran [A-Z][a-z]{2} \d{1,2}$/),
    ]);
    expect(columns(refund!)).toEqual([
      expect.stringMatching(/^Every Monday at /),
      'Order refund | Tool runner',
      'Never run',
    ]);
    expect(columns(release!)[1]).toBe('Release notes | From a workflow file');
    expect(columns(inbox!)[1]).toBe('Triage inbox | Assistant');
    // A schedule that will start has no reason line, so the row is two lines.
    expect(reasons(daily!)).toEqual([]);
    expect(reasons(refund!)[0]).toMatch(/^Order refund can’t load\.?$/);
    // Every column a row cuts for room is whole in its tooltip.
    for (const row of listing) {
      const title = row.getAttribute('title') ?? '';
      expect(title).toContain(
        (row.querySelector('[data-testid="schedule-cadence"]')?.textContent ?? '?').trim(),
      );
    }
  });

  test('list a workflow that has the same name as its agent', async () => {
    const world = sampleWorld();
    const files = world.files.map((file) =>
      file.id === 'triage-inbox' ? { ...file, title: 'Assistant' } : file,
    );
    const { container } = open('/schedules', { ...world, files });
    const listing = await listed(container);
    const runs = [...listing[3]!.querySelectorAll('.ib-schedule-columns__runs > span')];
    expect(runs.map((part) => part.textContent)).toEqual(['Assistant', 'Assistant']);
  });

  test('are one link to the schedule, with no menu of actions', async () => {
    const { container, getAllByRole } = open();
    await listed(container);

    const link = within(rows(container)[0] as HTMLElement).getByRole('link', {
      name: 'Daily summary',
    });
    expect(link.getAttribute('href')).toBe('/schedules/daily');
    expect(getAllByRole('link', { name: /./ }).length).toBeGreaterThan(0);
    expect(container.querySelector('[aria-label^="Actions for"]')).toBeNull();
    await fireEvent.click(link);
    expect(router.pathname).toBe('/schedules/daily');
  });

  test('never put a can’t-load or provider reason on a schedule that runs a scripted agent', async () => {
    const { container } = open();
    const [daily] = await listed(container);

    expect(daily?.textContent).not.toContain('can’t load');
    expect(daily?.textContent).not.toContain('provider');
    expect(nextOf(daily as HTMLElement)).not.toContain('won’t start');
  });

  test('say a provider is missing, and not a file, for a workflow that loads when its agent needs a model', async () => {
    const world = sampleWorld();
    world.files = world.files.map((file) =>
      file.id === 'order-refund'
        ? readyFile('order-refund', {
            title: 'Order refund',
            steps: [{ handler: 'agent', input: { agent: 'tool-runner' } }],
            schedule: { id: REFUND_SCHEDULE, status: 'active', nextFireAt: null },
          })
        : file,
    );
    world.definitions.push(sourceDefinition('order-refund'));
    world.scheduleBlockers = {};
    const refund = world.schedules.find((schedule) => schedule.id === REFUND_SCHEDULE);
    if (refund === undefined) throw new Error('expected the schedule');
    refund.status = 'active';
    const { container } = open('/schedules', world);
    await waitFor(() => {
      const row = rows(container).find((candidate) => titleOf(candidate) === 'Weekly refund audit');
      expect(row?.querySelector('.ib-schedule-reason')?.textContent).toBe(
        'Won’t run until a provider is connected',
      );
    });
    const row = rows(container).find((candidate) => titleOf(candidate) === 'Weekly refund audit');
    expect(row?.textContent).not.toContain('can’t load');
  });
});

describe('a schedule whose workflow was deleted', () => {
  test('is Can’t find workflow, names the identifier, and has no next run', async () => {
    const world = sampleWorld();
    world.schedules.push(
      scheduleFixture('cleanup', 'weekly-cleanup', {
        description: 'Weekly cleanup',
        status: 'paused',
        cronExpression: '0 2 * * 0',
        lastFireAt: Date.now() - 8 * DAY,
      }),
    );
    world.savedSteps['weekly-cleanup'] = [{ handler: 'agent', input: { agent: 'tool-runner' } }];
    const { container } = open('/schedules', world);
    await waitFor(() => {
      const row = rows(container).find((candidate) => titleOf(candidate) === 'Weekly cleanup');
      expect(row?.dataset['statusWord']).toBe('Can’t find workflow');
      // The agent comes from the workflow's last saved version, which is read after the list.
      expect(lineTwoOf(row as HTMLElement)).toContain('Tool runner');
    });
    const row = rows(container).find((candidate) => titleOf(candidate) === 'Weekly cleanup');
    expect(row?.dataset['statusKey']).toBe('cannot-find');
    const reason = row?.querySelector<HTMLElement>('.ib-schedule-reason');
    expect(reason?.textContent).toBe('weekly-cleanup was deleted');
    expect(reason?.dataset['tone']).toBe('danger');
    expect(nextOf(row as HTMLElement)).toBe('No next run');
    // The schedule itself is paused, so it counts there: All 5, Active 4, Paused 1.
    const view = within(container);
    expect(segment(view, 'All', 5)).not.toBeNull();
    expect(segment(view, 'Active', 3)).not.toBeNull();
    expect(segment(view, 'Paused', 2)).not.toBeNull();
  });
});

describe('the filters', () => {
  test('carry the counts of the segments, which partition the list, and of the Missed runs chip', async () => {
    const { container } = open();
    await listed(container);
    const view = within(container);

    expect(segment(view, 'All', 4)).not.toBeNull();
    expect(segment(view, 'Active', 3)).not.toBeNull();
    expect(segment(view, 'Paused', 1)).not.toBeNull();
    expect(view.getByRole('button', { name: /Has missed runs\s*1/ })).not.toBeNull();
    // The chip is not a fourth segment: a schedule can be Active and have missed runs.
    expect(view.queryByRole('radio', { name: /Missed runs/ })).toBeNull();
  });

  test('a segment narrows the list and goes in the address', async () => {
    const { container } = open();
    await listed(container);

    await fireEvent.click(segment(within(container), 'Paused', 1));
    await waitFor(() => expect(rows(container).map(titleOf)).toEqual(['Inbox triage']));
    expect(window.location.search).toBe('?status=paused');
  });

  test('the Missed runs chip narrows to schedules that missed runs, and goes in the address', async () => {
    const { container } = open();
    await listed(container);

    await fireEvent.click(within(container).getByRole('button', { name: /Has missed runs\s*1/ }));
    await waitFor(() => expect(rows(container).map(titleOf)).toEqual(['Daily summary']));
    expect(window.location.search).toBe('?missed=1');
  });

  test('an address names the filters, and the counts are those of the agent and workflow it leaves', async () => {
    const { container } = open('/schedules?agent=tool-runner&status=paused');
    await waitFor(() => expect(segment(within(container), 'All', 1)).not.toBeNull());
    const view = within(container);
    // The applied chip names the agent as a person reads it, not by its identifier.
    expect(container.textContent).toContain('Agent: Tool runner');
    expect(segment(view, 'Active', 1)).not.toBeNull();
    expect(segment(view, 'Paused', 0)).not.toBeNull();
    // Paused with Tool runner matches nothing: the filtered empty state, which clears the filters.
    expect(await view.findByText('No schedules match these filters')).not.toBeNull();
    expect(
      view.getByText('Tool runner has no paused schedules. Try another status or agent.'),
    ).not.toBeNull();
    await fireEvent.click(view.getByRole('button', { name: 'Clear filters' }));
    await waitFor(() => expect(window.location.search).toBe(''));
  });
});

describe('a workflow filter and a Bureau that did not say what the schedules start', () => {
  test('a workflow in the address that no schedule runs is still named by the chip, and filters to nothing', async () => {
    const { container } = open('/schedules?workflow=retired-workflow');
    const view = within(container);
    expect(await view.findByText('No schedules match these filters')).not.toBeNull();
    expect(container.textContent).toContain('Workflow: retired-workflow');
  });

  test('a workflow chosen from the address names the workflow as a person reads it', async () => {
    const { container } = open('/schedules?workflow=release-notes');
    await waitFor(() => expect(rows(container).map(titleOf)).toEqual(['Release notes digest']));
    expect(container.textContent).toContain('Workflow: Release notes');
  });

  test('says so over the rows it has, and Retry asks again', async () => {
    const world = sampleWorld({ failBureauSchedules: true, failBureauFiles: true });
    const { container, findByRole } = open('/schedules', world);
    const retry = await findByRole('button', { name: RETRY_LABEL });
    expect(container.textContent).toContain(SCHEDULE_COPY.overlayFailed.title);
    world.failBureauSchedules = false;
    world.failBureauFiles = false;
    await fireEvent.click(retry);
    await waitFor(() =>
      expect(container.textContent).not.toContain(SCHEDULE_COPY.overlayFailed.title),
    );
  });
});

describe('on a phone', () => {
  function phoneViewport(): void {
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: (query: string) => ({
        media: query,
        matches: query.includes('640'),
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
        addListener: () => undefined,
        removeListener: () => undefined,
      }),
    });
  }

  test('a schedule held for its chat says why, and that no run is coming', async () => {
    phoneViewport();
    const { container } = open(
      '/schedules',
      sampleWorld({ scheduleBlockers: { daily: { chat: 'chat-deleted', status: 'active' } } }),
    );
    await waitFor(() => {
      const held = container.querySelector<HTMLElement>('[data-schedule="daily"]');
      const facts = [...(held?.querySelectorAll('.ib-schedule-fact') ?? [])].map((fact) =>
        fact.textContent?.trim(),
      );
      expect(facts.slice(0, 2)).toEqual(['Its chat was deleted', 'No next run']);
    });
  });

  test('the status moves to line two, the next run stays at the right of line one, and a third line says why and when', async () => {
    phoneViewport();
    const { container } = open();
    await waitFor(() => {
      const listed = rows(container);
      expect(listed).toHaveLength(4);
      expect(
        listed[3]?.querySelector('[data-testid="schedule-line-three"]')?.textContent,
      ).toContain('provider');
    });
    // The list pattern's phone frame is a set by name: Daily summary, Inbox triage, Release notes
    // digest, Weekly refund audit (row 10v), not the desktop's missed, soonest, paused.
    expect(rows(container).map(titleOf)).toEqual([
      'Daily summary',
      'Inbox triage',
      'Release notes digest',
      'Weekly refund audit',
    ]);
    const [daily, inbox, release, refund] = rows(container);
    expect(refund?.dataset['statusWord']).toBe('Needs attention');
    expect(refund?.dataset['statusKey']).toBe('active');
    expect(refund?.querySelector('[data-cinder-status="warning"]')).not.toBeNull();

    // The cadence sits beside the status, and what matters next is on a line of its own under them.
    const cadence = (row: HTMLElement | undefined): string =>
      (row?.querySelector('.cinder-stacked-list-item__meta')?.textContent ?? '')
        .replaceAll(/\s+/g, ' ')
        .trim();
    expect(cadence(daily)).toMatch(/^Every day at /);
    expect(cadence(refund)).toMatch(/^Mondays at /);
    // A workflow file words its own cadence, so its schedule says "Every Friday" (row 10x).
    expect(cadence(release)).toMatch(/^Every Friday at /);
    const facts = (row: HTMLElement): string[] =>
      [...row.querySelectorAll('.ib-schedule-fact')].map((fact) =>
        (fact.textContent ?? '').replaceAll(/\s+/g, ' ').trim(),
      );
    // What it runs and as whom is on its page and in the tooltip, not another line of the list.
    expect(facts(daily as HTMLElement).join(' ')).not.toContain('Chat with an agent');
    for (const row of rows(container)) {
      for (const fact of facts(row)) expect(fact).not.toMatch(/,$/);
    }
    // A paused schedule says nothing of a next run, not a dash.
    expect(nextOf(inbox as HTMLElement)).toBe('');
    expect((inbox as HTMLElement).textContent).not.toContain('—');
    // Tomorrow's run is named by its weekday alone, and a later one keeps its date (row 10w).
    expect(nextOf(daily as HTMLElement)).toMatch(/^Next [A-Z][a-z]{2} \d{1,2}:\d{2}\u00a0(AM|PM)$/);
    expect(nextOf(release as HTMLElement)).toMatch(
      /^Next [A-Z][a-z]{2} [A-Z][a-z]{2} \d{1,2}, \d{1,2}:\d{2}\u00a0(AM|PM)$/,
    );
    const third = (row: HTMLElement | undefined): string[] =>
      [
        ...(row?.querySelectorAll('[data-testid="schedule-line-three"] .ib-schedule-fact') ?? []),
      ].map((fact) => (fact.textContent ?? '').replaceAll(/\s+/g, ' ').trim());
    // The missed count is the status's qualifier alone, so no line repeats it.
    expect(third(daily)).toHaveLength(1);
    expect(third(daily)[0]).toMatch(/^Next [A-Z][a-z]{2} \d{1,2}:\d{2} (AM|PM)$/);
    expect((daily as HTMLElement).textContent).not.toContain('Missed 4 times');
    // A schedule that will not start says why, and never a next run it will not keep.
    expect(third(refund)).toEqual([
      'Order refund can’t load',
      'Won’t run until a provider is connected',
    ]);
    expect(third(release)).toEqual([
      expect.stringMatching(/^Next [A-Z][a-z]{2} [A-Z][a-z]{2} \d{1,2}, \d{1,2}:\d{2} (AM|PM)$/),
      expect.stringMatching(/^Last ran [A-Z][a-z]{2} \d{1,2}/),
    ]);
    expect(third(inbox)).toEqual([expect.stringMatching(/^Last ran [A-Z][a-z]{2} \d{1,2}$/)]);
  });
});
