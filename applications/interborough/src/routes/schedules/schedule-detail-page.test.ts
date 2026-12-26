/**
 * The heading, the actions and the details card of a schedule's page (COR-2018, rows 72a to 72u,
 * 73r to 73t, 72l to 72p), driven against `installWorkflowWorld` as `schedule-controls.test.ts` is:
 * the Active switch named with its visible label first, the one status word, the sentence under
 * the heading, why Run now is off, a paused workflow and the link that resumes it, the actions a
 * schedule that a file defines offers, and the card's groups.
 */
import { cleanup, fireEvent, render, waitFor, within } from '@testing-library/svelte';
import { afterEach, describe, expect, test } from 'bun:test';
import { Window } from 'happy-dom';

import { breadcrumbTrail } from '~/src/application/breadcrumbs.svelte.ts';
import ToastHost from '~/src/application/toast-host.svelte';
import { router } from '~/src/lib/router.svelte.ts';
import {
  codeDefinition,
  emptyWorld,
  installWorkflowWorld,
  invalidFile,
  readyFile,
  runFixture,
  scheduleFixture,
  sourceDefinition,
  workflowFaults,
  type WorkflowStub,
  type World,
} from '~/src/lib/workflow-world.test-support.ts';
import IndexHarness from './index-test-harness.test-harness.svelte';

let stub: WorkflowStub | undefined;

afterEach(() => {
  cleanup();
  stub?.restore();
  stub = undefined;
});

const DAILY = 'daily';
const RUNNER = 'weekly-runner';
const DIGEST = 'bureau-workflow-schedule:digest:1';
const TRIAGE = 'bureau-workflow-schedule:triage:1';
const NOW = Date.now();
const DAY = 24 * 60 * 60_000;

function world(overrides: Partial<World> = {}): World {
  return emptyWorld({
    definitions: [
      codeDefinition('agentRun'),
      sourceDefinition('digest'),
      sourceDefinition('triage'),
    ],
    files: [
      readyFile('digest', {
        title: 'Release notes',
        trigger: { kind: 'schedule', spec: '0 11 * * 5', input: { branch: 'main' } },
      }),
      readyFile('triage', {
        title: 'Triage inbox',
        paused: true,
        trigger: { kind: 'schedule', spec: '0 8 * * *' },
        schedule: { id: TRIAGE, status: 'paused', nextFireAt: null },
      }),
    ],
    schedules: [
      scheduleFixture(DAILY, 'agentRun', {
        description: 'Daily summary',
        cronExpression: '0 9 * * *',
        revision: 3,
        createdAt: NOW - 7 * DAY,
        lastFireAt: NOW - 6 * DAY,
        nextFireAt: NOW + 16.5 * 60 * 60_000,
        missedFireCount: 4,
        lastMissedFireAt: NOW - DAY,
      }),
      scheduleFixture(RUNNER, 'agentRun', {
        description: 'Weekly runner',
        cronExpression: '0 11 * * 1',
        revision: 2,
      }),
      scheduleFixture(DIGEST, 'digest', {
        description: 'Release notes digest',
        cronExpression: '0 11 * * 5',
      }),
      scheduleFixture(TRIAGE, 'triage', {
        description: 'Inbox triage',
        status: 'paused',
        cronExpression: '0 8 * * *',
        nextFireAt: null,
      }),
    ],
    scheduleAgents: { [DAILY]: 'assistant', [RUNNER]: 'tool-runner' },
    scheduleInputs: {
      [DAILY]: 'Summarize yesterday’s chats and open reviews.',
      [RUNNER]: 'Audit refunds.',
    },
    agentModels: { assistant: null, 'tool-runner': 'anthropic/claude-sonnet-5-5' },
    agents: [
      { name: 'assistant', displayName: 'Assistant', media: null },
      { name: 'tool-runner', displayName: 'Tool runner', media: null },
    ],
    attention: [
      { kind: 'no-provider', area: 'providers', at: NOW - 3_600_000, provider: 'anthropic' },
      {
        kind: 'missed-runs',
        area: 'schedules',
        at: NOW - DAY,
        scheduleId: DAILY,
        scheduleName: 'Daily summary',
        count: 4,
        since: NOW - 3 * DAY,
        occurrences: [],
      },
    ],
    ...overrides,
  });
}

function open(path: string, overrides: Partial<World> = {}) {
  if (!(window instanceof Window)) throw new Error('expected a happy-dom test window');
  window.happyDOM.setURL('http://localhost/');
  stub = installWorkflowWorld(world(overrides));
  router.navigate(path, { replace: true });
  return render(IndexHarness, { props: { client: stub.client, externalBureau: true } });
}

/** The status word of the heading row, which the page draws once. */
function headerStatus(): string | null | undefined {
  return document
    .querySelector('.cinder-page-header [data-status-word]')
    ?.getAttribute('data-status-word');
}

describe('the heading of a schedule', () => {
  test('is the name, the Active switch named label first, one status word, and the sentence in the header', async () => {
    const { findByRole, findByTestId } = open(`/schedules/${DAILY}`);

    await findByRole('heading', { level: 1, name: 'Daily summary' });
    const toggle = await findByRole('switch', { name: 'Active, Daily summary schedule' });
    expect(toggle).toHaveProperty('checked', true);
    expect(toggle.hasAttribute('data-changes')).toBe(true);
    await waitFor(() => expect(headerStatus()).toBe('Missed runs'));
    // How many were missed is said once, by the Runs list.
    expect(
      document.querySelector('.cinder-page-header [data-status-word]')?.textContent?.trim(),
    ).toBe('Missed runs');
    // The sentence: the workflow and the agent are links, and the schedule's own time is in parentheses.
    const sentence = await findByTestId('schedule-status-line');
    expect(sentence.closest('.cinder-page-header')).not.toBeNull();
    expect(sentence.textContent?.replace(/\s+/g, ' ').trim()).toMatch(
      /^Runs Chat with an agent with Assistant every day at .*\.$/,
    );
    expect(Array.from(sentence.querySelectorAll('a'), (link) => link.getAttribute('href'))).toEqual(
      ['/internal-workflows', '/agents/assistant'],
    );
  });

  test('names the schedule in the breadcrumb while the page is open', async () => {
    const { findByRole } = open(`/schedules/${DAILY}`);

    await findByRole('heading', { level: 1, name: 'Daily summary' });
    await waitFor(() =>
      expect(breadcrumbTrail(`/schedules/${DAILY}`).map((item) => item.label)).toEqual([
        'Schedules',
        'Daily summary',
      ]),
    );
  });

  test('has Edit, Run now and a menu', async () => {
    const { findByRole } = open(`/schedules/${DAILY}`);

    expect(await findByRole('button', { name: 'Edit' })).not.toBeNull();
    expect(await findByRole('button', { name: 'Run now' })).not.toBeNull();
    expect(await findByRole('button', { name: 'More actions' })).not.toBeNull();
  });

  test('ends the sentence with No next run for an active schedule that has none', async () => {
    const { findByTestId } = open(`/schedules/${DAILY}`, {
      schedules: [
        scheduleFixture(DAILY, 'agentRun', { description: 'Daily summary', nextFireAt: null }),
      ],
    });

    const sentence = await findByTestId('schedule-status-line');
    expect(sentence.textContent?.replace(/\s+/g, ' ').trim()).toMatch(/\. No next run\.$/);
  });

  test('marks Edit and the menu as controls that change the schedule, so the shell holds them with Run now while the server does not answer (row 73p)', async () => {
    const { findByRole } = open(`/schedules/${DAILY}`);

    const edit = await findByRole('button', { name: 'Edit' });
    const menu = await findByRole('button', { name: 'More actions' });
    expect(edit.hasAttribute('data-changes')).toBe(true);
    expect(menu.hasAttribute('data-changes')).toBe(true);
  });

  test('a paused schedule has the switch off and says Paused, and only that, of when it runs', async () => {
    const { findByRole, findByTestId } = open(`/schedules/${TRIAGE}`);

    const toggle = await findByRole('switch', { name: 'Active, Inbox triage schedule' });
    expect(toggle).toHaveProperty('checked', false);
    await waitFor(() => expect(headerStatus()).toBe('Paused'));
    // The off switch does not show the word Active beside the Paused status.
    const label = toggle
      .closest('.ib-schedule__switch')
      ?.querySelector('.cinder-toggle-field__label');
    expect(label?.hasAttribute('data-hidden')).toBe(true);
    const sentence = await findByTestId('schedule-status-line');
    expect(sentence.textContent).not.toContain('No next run');
  });
});

describe('Run now', () => {
  test('is off, with its reason as its description, while no provider is connected and the agent needs a model', async () => {
    const { findByRole } = open(`/schedules/${RUNNER}`);

    const button = await findByRole('button', { name: 'Run now' });
    await waitFor(() => expect(button.getAttribute('aria-disabled')).toBe('true'));
    const reason = document.getElementById(button.getAttribute('aria-describedby') ?? '');
    expect(reason?.textContent).toBe('No model provider is connected.');

    await fireEvent.click(button);
    expect(stub?.callsTo('bureau.schedules.runnow')).toHaveLength(0);
  });

  test('is never off for a schedule on Assistant, which is scripted and needs no model', async () => {
    const { findByRole } = open(`/schedules/${DAILY}`);

    const button = await findByRole('button', { name: 'Run now' });
    // Let the agents and their models be read, which is when a provider would hold it.
    await waitFor(() => expect(headerStatus()).toBe('Missed runs'));
    expect(button.hasAttribute('aria-disabled')).toBe(false);
    expect((button as HTMLButtonElement).disabled).toBe(false);
  });
});

describe('a schedule whose workflow is paused', () => {
  test('says so under the sentence, describes the switch, and resumes the workflow from its link', async () => {
    const { findByRole, findByTestId } = open(`/schedules/${TRIAGE}`);

    const note = await findByTestId('schedule-workflow-paused');
    expect(note.textContent?.replace(/\s+/g, ' ').trim()).toBe(
      'Triage inbox is paused, so this schedule won’t run it. Resume workflow',
    );
    const toggle = await findByRole('switch', { name: 'Active, Inbox triage schedule' });
    const description = document.getElementById(toggle.getAttribute('aria-describedby') ?? '');
    expect(description?.textContent).toContain('Resuming this schedule would schedule runs');
    expect(description?.textContent).toContain('Resume workflow');

    await fireEvent.click(within(note).getByRole('button', { name: 'Resume workflow' }));

    await waitFor(() => expect(stub?.callsTo('bureau.workflows.resume')).toHaveLength(1));
    expect(stub?.callsTo('bureau.workflows.resume')[0]?.params['id']).toBe('triage');
  });

  test('has Run now off, because the Bureau refuses to start a paused workflow', async () => {
    const { findByRole } = open(`/schedules/${TRIAGE}`);

    const button = await findByRole('button', { name: 'Run now' });
    await waitFor(() => expect(button.getAttribute('aria-disabled')).toBe('true'));
    const reason = document.getElementById(button.getAttribute('aria-describedby') ?? '');
    expect(reason?.textContent).toBe('Triage inbox is paused.');

    await fireEvent.click(button);
    expect(stub?.callsTo('bureau.workflows.start')).toHaveLength(0);
  });

  test('says so for a schedule turned back on while its workflow stays paused', async () => {
    const { findByRole, findByTestId } = open(`/schedules/${TRIAGE}`, {
      schedules: [
        scheduleFixture(TRIAGE, 'triage', {
          description: 'Inbox triage',
          cronExpression: '0 8 * * *',
          nextFireAt: NOW + DAY,
        }),
      ],
    });

    const note = await findByTestId('schedule-workflow-paused');
    expect(note.textContent).toContain('Triage inbox is paused, so this schedule won’t run it.');
    const button = await findByRole('button', { name: 'Run now' });
    expect(button.getAttribute('aria-disabled')).toBe('true');
    // The runs agree with the notice: none counts down, and the empty state promises no first run.
    const runs = await findByTestId('schedule-runs');
    const titles = Array.from(runs.querySelectorAll('.cinder-timeline-item__title'), (title) =>
      title.textContent?.trim(),
    );
    expect(titles.length).toBeGreaterThan(0);
    expect(new Set(titles)).toEqual(new Set(['Won’t start']));
    const empty = await findByRole('group', { name: 'No runs yet.' });
    expect(empty.textContent?.trim()).toBe('No runs yet.');
  });
});

describe('a schedule that a file defines', () => {
  test('offers Open file and Run now only, with a focusable read-only switch described by its file', async () => {
    const { findByRole, queryByRole } = open(`/schedules/${DIGEST}`);

    const open_ = await findByRole('link', { name: 'Open file' });
    expect(open_.getAttribute('href')).toBe('/workflows/digest/edit');
    expect(await findByRole('button', { name: 'Run now' })).not.toBeNull();
    expect(queryByRole('button', { name: 'Edit' })).toBeNull();
    expect(queryByRole('button', { name: 'More actions' })).toBeNull();
    const toggle = await findByRole('switch', { name: 'Active, Release notes digest schedule' });
    expect(toggle.getAttribute('aria-readonly')).toBe('true');
    expect(toggle.hasAttribute('disabled')).toBe(false);
    toggle.focus();
    expect(document.activeElement).toBe(toggle);
    const description = document.getElementById(toggle.getAttribute('aria-describedby') ?? '');
    expect(description?.textContent).toBe('Set in the workflow’s file.');
  });

  test('says so at the end of its sentence, in words and with no path', async () => {
    const { findByTestId } = open(`/schedules/${DIGEST}`);

    const sentence = await findByTestId('schedule-status-line');
    await waitFor(() =>
      expect(sentence.textContent?.replace(/\s+/g, ' ').trim()).toMatch(
        /^Runs Release notes every Friday at .*, set in the workflow’s file\.$/,
      ),
    );
    expect(document.querySelector('.cinder-page-header')?.textContent).not.toContain('.json');
  });

  test('is not said of a schedule made for the workflow, which Edit opens', async () => {
    const { findByRole, findByTestId } = open(`/schedules/${DAILY}`);

    await findByRole('button', { name: 'Edit' });
    const sentence = await findByTestId('schedule-status-line');
    expect(sentence.textContent).not.toContain('file');
  });
});

describe('a schedule while one of its runs is going', () => {
  test('names Run now for the second run it starts, and leaves the run itself to the Runs list', async () => {
    const going = runFixture('run-now', 'digest', {
      status: 'running',
      createdAt: Date.now() - 38_000,
      updatedAt: Date.now() - 38_000,
    });
    const { findByRole, queryByRole } = open(`/schedules/${DIGEST}`, { runs: [going] });

    const second = await findByRole('button', { name: 'Start a second run' });
    expect(second.hasAttribute('disabled')).toBe(false);
    expect(queryByRole('button', { name: 'Run now' })).toBeNull();
    const toggle = await findByRole('switch', { name: 'Active, Release notes digest schedule' });
    expect(toggle).toHaveProperty('checked', true);
    expect(headerStatus()).toBeUndefined();

    await fireEvent.click(second);
    await waitFor(() => expect(stub?.callsTo('bureau.workflows.start')).toHaveLength(1));
  });

  test('names it for what the schedule does with a run that overlaps', async () => {
    const going = runFixture('run-now', 'agentRun', { status: 'running' });
    const { findByRole } = open(`/schedules/${DAILY}`, {
      runs: [going],
      schedules: [
        scheduleFixture(DAILY, 'agentRun', { description: 'Daily summary', overlap: 'queue' }),
      ],
    });

    expect(await findByRole('button', { name: 'Queue a run' })).not.toBeNull();
  });

  test('is off and says a run is going, on a schedule that would skip the press', async () => {
    const going = runFixture('run-now', 'agentRun', { status: 'running' });
    const { findByRole, queryByRole } = open(`/schedules/${DAILY}`, {
      runs: [going],
      schedules: [
        scheduleFixture(DAILY, 'agentRun', {
          description: 'Daily summary',
          currentWorkflowId: 'run-now',
        }),
      ],
    });

    const button = await findByRole('button', { name: 'A run is going' });
    expect(button.getAttribute('aria-disabled')).toBe('true');
    // The label is the reason, so nothing repeats it, and the button stays in the tab order.
    expect(button.hasAttribute('aria-describedby')).toBe(false);
    expect(button.hasAttribute('title')).toBe(false);
    expect(button.hasAttribute('disabled')).toBe(false);
    expect(queryByRole('button', { name: 'Run now' })).toBeNull();
    await fireEvent.click(button);
    expect(stub?.callsTo('bureau.schedules.runnow')).toHaveLength(0);
  });

  test('says in the details that a file’s overlap rule is for its scheduled runs', async () => {
    const { findByTestId } = open(`/schedules/${DIGEST}`);

    const overlap = await findByTestId('schedule-overlap');
    await waitFor(() => expect(overlap.textContent?.trim()).toBe('Skip the scheduled one'));
  });

  test('keeps Run now when no run is going', async () => {
    const finished = runFixture('run-done', 'digest', { status: 'completed' });
    const { findByRole, findAllByText } = open(`/schedules/${DIGEST}`, { runs: [finished] });

    // The Runs list has read the same runs by the time it names one.
    const ended = await findAllByText(/Succeeded|Done|Completed|Finished/);
    expect(ended.length).toBeGreaterThan(0);
    expect(await findByRole('button', { name: 'Run now' })).not.toBeNull();
  });
});

describe('the details card', () => {
  test('has Input with a Fields and JSON switch and a copy button, Behaviour and Created, and nothing the sentence says', async () => {
    const written: string[] = [];
    const original = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: (text: string) => (written.push(text), Promise.resolve()) },
    });
    try {
      const { findByTestId } = open(`/schedules/${DAILY}`);
      const card = within(await findByTestId('schedule-details'));

      // Input: fields first, JSON on the switch, one copy button.
      const input = within(card.getByTestId('schedule-input'));
      expect(input.getByText('Message')).not.toBeNull();
      expect(input.getByText('Summarize yesterday’s chats and open reviews.')).not.toBeNull();
      await fireEvent.click(input.getByRole('radio', { name: 'JSON' }));
      // The JSON view shows the stored key, `message`, where the fields showed its label.
      await waitFor(() =>
        expect(card.getByTestId('schedule-input').textContent).toContain('message'),
      );
      expect(input.queryByText('Message')).toBeNull();
      await fireEvent.click(input.getByRole('button', { name: 'Copy input' }));
      await waitFor(() =>
        expect(JSON.parse(written[0] ?? 'null')).toEqual({
          message: 'Summarize yesterday’s chats and open reviews.',
        }),
      );

      // The workflow, the agent and the cadence are the sentence's, and Edit is the header's.
      expect(
        card.getAllByRole('heading', { level: 3 }).map((heading) => heading.textContent),
      ).toEqual(['Input', 'Behavior']);
      expect(card.queryByRole('link')).toBeNull();
      expect(card.getByText('If a run is still going')).not.toBeNull();
      expect(card.getByText('Skip this one')).not.toBeNull();
      expect(card.getByText('If Interborough was off')).not.toBeNull();
      expect(card.getByText('Don’t catch up on missed runs')).not.toBeNull();
      expect(card.getByText('Workflow version')).not.toBeNull();
      expect(card.getByText('Latest')).not.toBeNull();
      expect(card.getByRole('button', { name: 'About the workflow version' })).not.toBeNull();
      expect(card.getByTestId('schedule-created').textContent).toMatch(
        /^Created [A-Z][a-z]{2} \d+$/,
      );
    } finally {
      if (original) Object.defineProperty(navigator, 'clipboard', original);
      else Reflect.deleteProperty(navigator, 'clipboard');
    }
  });

  test('has no Input group for a workflow with no input, and a file’s trigger values are its fields', async () => {
    const { findByTestId, queryByTestId } = open(`/schedules/${TRIAGE}`);
    const card = await findByTestId('schedule-details');
    expect(within(card).getByText('If a run is still going')).not.toBeNull();
    expect(queryByTestId('schedule-input')).toBeNull();
  });

  test('a file-defined schedule’s Input group is the values its trigger sends, by their labels', async () => {
    const { findByTestId } = open(`/schedules/${DIGEST}`);
    const input = within(await findByTestId('schedule-input'));
    expect(input.getByText('Branch')).not.toBeNull();
    expect(input.getByText('main')).not.toBeNull();
  });
});

describe('a schedule whose workflow cannot start', () => {
  const BROKEN = 'bureau-workflow-schedule:order-refund:1';

  /** A schedule on a workflow whose file cannot load, and the Bureau holds it for that. */
  const brokenWorld = (): Partial<World> => ({
    definitions: [codeDefinition('agentRun'), sourceDefinition('order-refund')],
    files: [invalidFile('order-refund')],
    schedules: [
      scheduleFixture(BROKEN, 'order-refund', {
        description: 'Weekly refund audit',
        status: 'paused',
        cronExpression: '0 11 * * 1',
      }),
    ],
    scheduleAgents: {},
    scheduleBlockers: {
      [BROKEN]: {
        workflow: 'order-refund',
        message: 'The file is not valid JSON.',
        status: 'active',
      },
    },
    attention: [],
  });

  test('names the workflow by its name everywhere, and its reason beside a link to the workflow', async () => {
    const { findByTestId } = open(`/schedules/${BROKEN}`, brokenWorld());

    const sentence = await findByTestId('schedule-status-line');
    expect(sentence.textContent).toContain('Order refund');
    expect(sentence.textContent).not.toContain('order-refund');
    const reasons = await findByTestId('schedule-blockers');
    expect(within(reasons).getByText('Order refund can’t load')).not.toBeNull();
    expect(within(reasons).getByRole('link', { name: 'Open workflow' })).not.toBeNull();
  });

  test('a workflow whose file is gone is a reason with no link', async () => {
    const { findByTestId } = open(`/schedules/${BROKEN}`, {
      ...brokenWorld(),
      files: [],
      definitions: [codeDefinition('agentRun')],
      scheduleBlockers: {},
    });

    const reasons = await findByTestId('schedule-blockers');
    expect(within(reasons).getByText(/order-refund was deleted/)).not.toBeNull();
    expect(within(reasons).queryByRole('link')).toBeNull();
  });
});

describe('a schedule on a workflow that runs more than one agent', () => {
  test('names every agent in the sentence, for a schedule set in its file too', async () => {
    const { findByTestId } = open(`/schedules/${DIGEST}`, {
      files: [
        readyFile('digest', {
          title: 'Release notes',
          trigger: { kind: 'schedule', spec: '0 11 * * 5' },
          steps: [
            { handler: 'agent', input: { agent: 'assistant' } },
            { handler: 'agent', input: { agent: 'tool-runner' } },
          ],
        }),
      ],
    });

    const sentence = await findByTestId('schedule-status-line');
    await waitFor(() =>
      expect(sentence.textContent?.replace(/\s+/g, ' ').trim()).toStartWith(
        'Runs Release notes with Assistant and Tool runner every ',
      ),
    );
  });
});

describe('resuming a paused workflow that the Bureau refuses', () => {
  test('says the workflow was not resumed, with the reason', async () => {
    render(ToastHost);
    const { findByTestId, findByText } = open(`/schedules/${TRIAGE}`);
    stub?.on('bureau.workflows.resume', () => {
      throw workflowFaults.unavailable();
    });
    const note = await findByTestId('schedule-workflow-paused');

    await fireEvent.click(within(note).getByRole('button', { name: 'Resume workflow' }));

    expect(await findByText(/The workflow was not resumed/)).not.toBeNull();
  });
});
