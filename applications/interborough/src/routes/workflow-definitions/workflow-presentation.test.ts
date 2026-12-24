/** The words a catalog row carries: its list row, its segments, its steps and its trigger. */
import { describe, expect, test } from 'bun:test';

import { WORKFLOW_COPY } from '~/src/application/copy/workflows.ts';
import { joinCatalog } from '~/src/lib/workflow-catalog.ts';
import {
  codeDefinition,
  invalidFile,
  readyFile,
  sourceDefinition,
} from '~/src/lib/workflow-world.test-support.ts';
import { cadenceText } from '~/src/routes/schedules/schedule-cadence-text.ts';
import {
  definitionDetails,
  hasDefinitionDetails,
  hasProblem,
  inSegment,
  internalCells,
  internalWords,
  noMatchDescription,
  pluginTriggerSummary,
  rowSegment,
  scheduleLabel,
  schedulesSummary,
  schemaOf,
  segmentCounts,
  sortInternalRows,
  sortListRows,
  specCadence,
  startsOnSchedule,
  stepLabel,
  triggerLabel,
  triggerSummary,
  workflowListRow,
} from './workflow-presentation.ts';

function listingOf(file: ReturnType<typeof readyFile>) {
  const { text: _text, schedule: _schedule, ...rest } = file;
  return rest;
}

const ZONE = 'America/Chicago';
const NOW = Date.parse('2026-11-02T10:46:00-06:00');

/** The catalog row of one file, with the engine's source for it when it loaded. */
function fileRow(file: ReturnType<typeof readyFile>) {
  const [row] = joinCatalog([sourceDefinition(file.id)], [listingOf(file)]);
  if (row === undefined) throw new Error(`No row for ${file.id}.`);
  return row;
}

const STEPS = [
  { kind: 'activity', handler: 'agent', input: { agent: 'writer', message: 'One.' } },
  { kind: 'sleep', duration: '5m' },
  { kind: 'await-signal', signal: 'approve' },
  { kind: 'sleep', duration: '1m' },
];

const textsOf = (parts: readonly { readonly text: string }[]) => parts.map((part) => part.text);

describe('the segments of the list', () => {
  const rows = joinCatalog(
    [
      codeDefinition('order-processing'),
      codeDefinition('agentRun'),
      sourceDefinition('flaky', {
        state: 'failed',
        lastFailureCategory: 'resource',
        contract: null,
      }),
      sourceDefinition('plain'),
      sourceDefinition('stopped'),
    ],
    [
      listingOf(invalidFile('broken')),
      listingOf(readyFile('flaky', { paused: true })),
      listingOf(readyFile('plain')),
      listingOf(readyFile('stopped', { paused: true })),
    ],
  );
  // The types Interborough runs itself are never rows of the list, so they are never counted.
  const workflows = rows.filter((row) => !row.engine);
  const named = (name: string) => {
    const found = workflows.find((row) => row.name === name);
    if (found === undefined) throw new Error(`No row for ${name}.`);
    return found;
  };

  test('count the rows each shows, from the same rows: a problem is not also paused', () => {
    expect(segmentCounts(workflows)).toEqual({ all: 5, paused: 1, problems: 2 });
    for (const segment of ['all', 'paused', 'problems'] as const) {
      expect(workflows.filter((row) => inSegment(row, segment)).length).toBe(
        segmentCounts(workflows)[segment],
      );
    }
    expect(workflows.filter((row) => inSegment(row, 'paused')).map((row) => row.name)).toEqual([
      'stopped',
    ]);
    expect(workflows.filter((row) => inSegment(row, 'problems')).map((row) => row.name)).toEqual([
      'broken',
      'flaky',
    ]);
  });

  test('leave out the types the engine runs for itself, whatever the catalog holds', () => {
    expect(rows.map((row) => row.name)).toContain('agentRun');
    expect(segmentCounts(workflows).all).toBe(rows.length - 1);
  });

  test('read a source that failed to load, or an invalid file, as a problem and nothing else', () => {
    expect(hasProblem(named('broken'))).toBe(true);
    expect(hasProblem(named('flaky'))).toBe(true);
    expect(hasProblem(named('plain'))).toBe(false);
    expect(rowSegment(named('plain'))).toBeNull();
    expect(rowSegment(named('flaky'))).toBe('problems');
    expect(rowSegment(named('stopped'))).toBe('paused');
  });

  test('places a broken workflow after ready rows and before paused rows', () => {
    expect(
      sortListRows([named('stopped'), named('broken'), named('plain')]).map((row) => row.name),
    ).toEqual(['plain', 'broken', 'stopped']);
  });

  test('finds schedule starts from a saved file trigger and an engine-owned code schedule', () => {
    const file = fileRow(readyFile('daily', { trigger: { kind: 'schedule', spec: '1d' } }));
    const signal = fileRow(readyFile('signal', { trigger: { kind: 'signal', name: 'deploy' } }));
    const [code] = joinCatalog([codeDefinition('nightly')], []);
    if (code === undefined) throw new Error('expected a code workflow');

    const noSchedules = new Set<string>();
    expect(startsOnSchedule(file, undefined, noSchedules)).toBe(true);
    expect(startsOnSchedule(signal, undefined, noSchedules)).toBe(false);
    expect(
      startsOnSchedule(
        code,
        { runs: null, schedules: [{ cronExpression: '0 9 * * *' }] },
        noSchedules,
      ),
    ).toBe(true);
    expect(startsOnSchedule(code, { runs: null, schedules: [] }, noSchedules)).toBe(false);
    expect(startsOnSchedule(signal, undefined, new Set(['signal']))).toBe(true);
  });

  test('words the empty filter for a schedule alone, and generically once anything else narrows it (row 60y)', () => {
    const sentence = 'None of your workflows start on a schedule. Try another filter.';
    expect(noMatchDescription({ starts: 'schedule', segment: 'all', search: '' })).toBe(sentence);
    expect(noMatchDescription({ starts: 'schedule', segment: 'paused', search: '' })).not.toBe(
      sentence,
    );
    expect(noMatchDescription({ starts: 'schedule', segment: 'all', search: 'daily' })).not.toBe(
      sentence,
    );
    expect(noMatchDescription({ starts: '', segment: 'paused', search: '' })).not.toBe(sentence);
  });
});

describe('a row of the list', () => {
  test('is titled from its file, with the identifier beside it, the day it last ran at the right, and its steps and counts under it', () => {
    const row = fileRow(
      readyFile('release-notes', {
        title: 'Release notes',
        steps: STEPS,
        runs: {
          active: 0,
          current: null,
          last: { status: 'failed', failedStep: 2 },
          last24Hours: 1,
          lastRunAt: '2026-10-30T10:07:00-05:00',
          total: 1,
        },
      }),
    );
    const model = workflowListRow(row, undefined, NOW, ZONE);
    expect(model.name).toBe('release-notes');
    expect(model.title).toBe('Release notes');
    expect(model.statusWord).toBe('Failed');
    expect(model.date).toBe('Oct 30');
    expect(textsOf(model.line)).toEqual(['4 steps', '1 run', 'Stopped at step 2']);
  });

  test('shows a file with no title by its identifier alone', () => {
    expect(workflowListRow(fileRow(readyFile('plain')), undefined, NOW, ZONE).title).toBeNull();
    expect(
      workflowListRow(fileRow(readyFile('blank', { title: '   ' })), undefined, NOW, ZONE).title,
    ).toBeNull();
  });

  test('says "Never run" at the right edge, and says nothing of runs under the title', () => {
    const model = workflowListRow(
      fileRow(readyFile('quiet', { steps: STEPS.slice(0, 3) })),
      undefined,
      NOW,
      ZONE,
    );
    expect(model.date).toBe(WORKFLOW_COPY.list.neverRun);
    expect(textsOf(model.line)).toEqual(['3 steps']);
  });

  test('shows the clock for a run today and the day, with the year when it is not this one, for an older run', () => {
    const at = (lastRunAt: string) =>
      workflowListRow(
        fileRow(readyFile('dated', { runs: { active: 0, last24Hours: 0, lastRunAt } })),
        undefined,
        NOW,
        ZONE,
      ).date;
    expect(at('2026-11-02T09:15:00-06:00')).toBe('9:15\u00a0AM');
    expect(at('2026-10-24T09:15:00-05:00')).toBe('Oct 24');
    expect(at('2025-12-31T09:15:00-06:00')).toBe('Dec 31, 2025');
  });

  test('says when the run in progress began at the right edge, and leads the line under the title with Running', () => {
    const model = workflowListRow(
      fileRow(
        readyFile('release-notes', {
          steps: STEPS,
          runs: {
            active: 1,
            current: {
              startedAt: '2026-11-02T10:00:00-06:00',
              status: 'running',
              step: 2,
              totalSteps: 4,
              waitingForSignal: null,
            },
            last: { status: 'completed', failedStep: null },
            last24Hours: 2,
            lastRunAt: '2026-11-02T10:45:00-06:00',
            total: 2,
          },
        }),
      ),
      undefined,
      NOW,
      ZONE,
    );
    expect(model.date).toBe('Started 10:00\u00a0AM');
    expect(model.line.map((part) => part.status)).toEqual([
      'Running, step 2 of 4',
      undefined,
      undefined,
    ]);
    expect(textsOf(model.line)).toEqual(['Running, step 2 of 4', '4 steps', '2 runs']);
    // A run does not change the workflow's own status.
    expect(model.statusWord).toBeNull();
  });

  test('has Paused in its status column when its file is paused', () => {
    const model = workflowListRow(
      fileRow(readyFile('triage-inbox', { paused: true, steps: STEPS.slice(0, 3) })),
      undefined,
      NOW,
      ZONE,
    );
    expect(model.statusWord).toBe('Paused');
  });

  test('has Can’t load for a file the Bureau cannot use, with its file and its problem under the identifier and no counts', () => {
    const [row] = joinCatalog([], [listingOf(invalidFile('order-refund'))]);
    if (row === undefined) throw new Error('No row for order-refund.');
    const model = workflowListRow(row, undefined, NOW, ZONE);
    expect(model.statusWord).toBe('Can’t load');
    expect(model.title).toBeNull();
    expect(textsOf(model.line)).toEqual(['order-refund.json', 'The document is not a workflow.']);
    expect(model.line[1]?.testId).toBe('workflow-problem');
  });

  test('says when a file the Bureau cannot use last ran only from the engine’s count of its type, and leaves the edge blank until it has one or when it would not give one', () => {
    const [row] = joinCatalog([], [listingOf(invalidFile('order-refund'))]);
    if (row === undefined) throw new Error('No row for order-refund.');
    // The Bureau does not count a file it cannot use, so no count is not "never run".
    expect(workflowListRow(row, undefined, NOW, ZONE).date).toBeNull();
    expect(workflowListRow(row, { runs: null, schedules: null }, NOW, ZONE).date).toBeNull();
    const never = { runs: { running: 0, today: 0, lastRunAt: null }, schedules: null };
    expect(workflowListRow(row, never, NOW, ZONE).date).toBe(WORKFLOW_COPY.list.neverRun);
    // A file that ran and then broke shows when it last ran, not never run.
    const ran = {
      runs: {
        running: 0,
        today: 0,
        lastRunAt: '2026-10-24T09:15:00-05:00',
      },
      schedules: null,
    };
    expect(workflowListRow(row, ran, NOW, ZONE).date).toBe('Oct 24');
    // It still has no counts under its title: its line says its file and its problem.
    expect(textsOf(workflowListRow(row, ran, NOW, ZONE).line)).toEqual([
      'order-refund.json',
      'The document is not a workflow.',
    ]);
  });

  test('prefers the Bureau’s own count of a file that loaded to the engine’s', () => {
    const row = fileRow(
      readyFile('counted', {
        runs: { active: 0, last24Hours: 1, lastRunAt: '2026-11-02T08:00:00-06:00' },
      }),
    );
    const engine = {
      runs: { running: 0, today: 9, lastRunAt: '2026-10-01T08:00:00-05:00' },
      schedules: null,
    };
    expect(workflowListRow(row, engine, NOW, ZONE).date).toBe('8:00\u00a0AM');
  });

  test('has Can’t load for a source the engine failed to load, and keeps what the file says', () => {
    const [row] = joinCatalog(
      [
        sourceDefinition('flaky', {
          state: 'failed',
          lastFailureCategory: 'resource',
          contract: null,
        }),
      ],
      [listingOf(readyFile('flaky', { steps: STEPS.slice(0, 2), paused: true }))],
    );
    if (row === undefined) throw new Error('No row for flaky.');
    const model = workflowListRow(row, undefined, NOW, ZONE);
    // A failed source is Can’t load before it is Paused.
    expect(model.statusWord).toBe('Can’t load');
    expect(textsOf(model.line)).toEqual([WORKFLOW_COPY.sourceFailed('resource'), '2 steps']);
  });

  test('leaves a code-defined type’s date and counts blank until the engine says, and blank when it would not', () => {
    const [row] = joinCatalog([codeDefinition('order-processing')], []);
    if (row === undefined) throw new Error('No row for order-processing.');
    const waiting = workflowListRow(row, undefined, NOW, ZONE);
    expect(waiting.date).toBeNull();
    expect(waiting.line).toEqual([]);
    // A count the engine would not give is left out, never shown as zero or as never run.
    const failed = workflowListRow(row, { runs: null, schedules: null }, NOW, ZONE);
    expect(failed.date).toBeNull();
    expect(failed.line).toEqual([]);
    const counted = workflowListRow(
      row,
      {
        runs: {
          running: 1,
          today: 3,
          lastRunAt: '2026-11-02T10:44:00-06:00',
        },
        schedules: null,
      },
      NOW,
      ZONE,
    );
    expect(counted.date).toBeNull();
    expect(textsOf(counted.line)).toEqual(['3 runs today', '1 running', 'Last ran 2m ago']);
  });

  test('counts one step and one run in the singular', () => {
    const model = workflowListRow(
      fileRow(
        readyFile('single', {
          steps: STEPS.slice(0, 1),
          runs: { active: 0, last24Hours: 1, lastRunAt: '2026-11-02T08:00:00-06:00' },
        }),
      ),
      undefined,
      NOW,
      ZONE,
    );
    expect(textsOf(model.line)).toEqual(['1 step', '1 run']);
  });

  test('says a run with a named signal is waiting even while the engine reports it running', () => {
    const model = workflowListRow(
      fileRow(
        readyFile('release-notes', {
          paused: false,
          steps: STEPS,
          runs: {
            active: 1,
            current: {
              startedAt: '2026-11-02T10:00:00-06:00',
              status: 'running',
              step: 2,
              totalSteps: 4,
              waitingForSignal: 'approve',
            },
            last: { status: 'completed', failedStep: null },
            last24Hours: 1,
            lastRunAt: '2026-11-02T10:45:00-06:00',
            total: 2,
          },
        }),
      ),
      undefined,
      NOW,
      ZONE,
    );
    expect(model.statusWord).toBeNull();
    expect(textsOf(model.line)).toEqual(['Waiting', '4 steps', '2 runs']);
  });

  test('distinguishes a wait on a person from a wait on a signal', () => {
    const model = workflowListRow(
      fileRow(
        readyFile('release-notes', {
          steps: STEPS,
          runs: {
            active: 1,
            current: {
              startedAt: '2026-11-02T10:00:00-06:00',
              status: 'suspended',
              step: 2,
              totalSteps: 4,
              waitingForSignal: null,
            },
            last: null,
            last24Hours: 1,
            lastRunAt: '2026-11-02T10:45:00-06:00',
            total: 1,
          },
        }),
      ),
      undefined,
      NOW,
      ZONE,
    );
    expect(textsOf(model.line)).toEqual(['Waiting on you', '4 steps', '1 run']);
  });
});

describe('the internal workflows', () => {
  test('are listed in the order Interborough gives them, then any other as the catalog sorts them', () => {
    const rows = joinCatalog(
      [
        codeDefinition('durableHeartbeatTick'),
        codeDefinition('futureTick'),
        codeDefinition('goalRun'),
        codeDefinition('agentRun'),
        codeDefinition('scheduleTick'),
      ],
      [],
    );
    expect(sortInternalRows(rows).map((row) => row.name)).toEqual([
      'agentRun',
      'goalRun',
      'durableHeartbeatTick',
      'scheduleTick',
      'futureTick',
    ]);
  });

  test('are named in the words Interborough gives the types it knows, and by their identifier in words otherwise', () => {
    expect(internalWords('agentRun', 'Engine words.')).toEqual({
      title: 'Chat with an agent',
      description: WORKFLOW_COPY.internal.types.agentRun.description,
    });
    expect(internalWords('durableHeartbeatTick', null).title).toBe('Schedule tick');
    expect(internalWords('someFutureTick', 'Ticks.')).toEqual({
      title: 'Some Future Tick',
      description: 'Ticks.',
    });
    // A type with no words of either kind has none to show, and the page says so.
    expect(internalWords('someFutureTick', null).description).toBeNull();
    // An inherited property name is not a known type.
    expect(internalWords('constructor', null).description).toBeNull();
  });

  test('say how many runs and when the last began, blank for a read the engine would not give, never zero', () => {
    const iso = (text: string) => new Date(text).toISOString();
    expect(
      internalCells({ runs: 6, lastRunAt: iso('2026-11-02T10:42:00-06:00') }, NOW, ZONE),
    ).toEqual({ runs: '6', lastRun: 'Today, 10:42\u00a0AM' });
    expect(
      internalCells({ runs: 8, lastRunAt: iso('2026-10-30T10:07:00-05:00') }, NOW, ZONE),
    ).toEqual({ runs: '8', lastRun: 'Oct 30, 10:07\u00a0AM' });
    expect(internalCells({ runs: 0, lastRunAt: null }, NOW, ZONE)).toEqual({
      runs: '0',
      lastRun: WORKFLOW_COPY.internal.neverRun,
    });
    expect(internalCells(null, NOW, ZONE)).toEqual({ runs: null, lastRun: null });
    expect(internalCells(undefined, NOW, ZONE)).toEqual({ runs: null, lastRun: null });
  });
});

describe('a step, a trigger, and a schedule in words', () => {
  test('names an agent step by its agent and message', () => {
    expect(
      stepLabel({ kind: 'activity', handler: 'agent', input: { agent: 'writer', message: 'Hi' } }),
    ).toBe(WORKFLOW_COPY.steps.agent('writer', 'Hi'));
  });

  test('names a sleep, a wait for a signal, and any other activity', () => {
    expect(stepLabel({ kind: 'sleep', duration: '5m' })).toBe(WORKFLOW_COPY.steps.sleep('5m'));
    expect(stepLabel({ kind: 'sleep', duration: 30 })).toBe(WORKFLOW_COPY.steps.sleep('30'));
    expect(stepLabel({ kind: 'await-signal', signal: 'approve' })).toBe(
      WORKFLOW_COPY.steps.awaitSignal('approve'),
    );
    expect(stepLabel({ kind: 'activity', handler: 'other' })).toBe(
      WORKFLOW_COPY.steps.activity('other'),
    );
    expect(stepLabel({ kind: 'mystery' })).toBe(WORKFLOW_COPY.steps.unknown('mystery'));
  });

  test('names a schedule trigger by its spec and overlap, and a signal trigger by its name', () => {
    expect(triggerLabel({ kind: 'schedule', spec: '1h', overlap: 'queue' })).toBe(
      WORKFLOW_COPY.triggers.schedule('1h', 'queue'),
    );
    expect(triggerLabel({ kind: 'schedule', spec: '1h' })).toBe(
      WORKFLOW_COPY.triggers.schedule('1h', null),
    );
    expect(triggerLabel({ kind: 'signal', name: 'begin' })).toBe(
      WORKFLOW_COPY.triggers.signal('begin'),
    );
    expect(triggerLabel({ kind: 'other' })).toBe(WORKFLOW_COPY.triggers.unknown('other'));
  });

  test('names a schedule by its cadence, and an interval by its length', () => {
    expect(scheduleLabel({ cronExpression: '*/5 * * * *' })).toContain('5');
    expect(scheduleLabel({ intervalMs: 3_600_000 })).toBeTruthy();
  });
});

describe('a schedule trigger’s spec in words', () => {
  test('reads a duration as an interval, in the units the Bureau accepts', () => {
    expect(specCadence('24h')).toEqual({ intervalMs: 86_400_000 });
    expect(specCadence('1h')).toEqual({ intervalMs: 3_600_000 });
    expect(specCadence('30 seconds')).toEqual({ intervalMs: 30_000 });
    expect(specCadence('5m')).toEqual({ intervalMs: 300_000 });
    expect(specCadence('1.5h')).toEqual({ intervalMs: 5_400_000 });
    expect(specCadence('250ms')).toEqual({ intervalMs: 250 });
    expect(specCadence('2 days')).toEqual({ intervalMs: 172_800_000 });
  });

  test('reads anything else as a cron expression', () => {
    expect(specCadence(' 0 6 * * * ')).toEqual({ cronExpression: '0 6 * * *' });
    expect(specCadence('@daily')).toEqual({ cronExpression: '@daily' });
  });

  test('says the same words the schedules area says', () => {
    expect(triggerSummary({ kind: 'schedule', spec: '1h' })).toEqual({
      kind: 'schedule',
      words: 'Every hour',
    });
    expect(triggerSummary({ kind: 'schedule', spec: '24h' })).toEqual({
      kind: 'schedule',
      words: 'Every day',
    });
    // A cron is said as the schedules say it, with a clock time, and never as "Cron, 0 9 * * 1-5".
    expect(triggerSummary({ kind: 'schedule', spec: '0 6 * * *' })).toMatchObject({
      kind: 'schedule',
      words: expect.stringMatching(/^Every day at \d{1,2}:\d{2}\u00a0[AP]M/),
    });
    expect(triggerSummary({ kind: 'schedule', spec: '0 9 * * 1-5' })).toMatchObject({
      kind: 'schedule',
      words: expect.stringMatching(/^Weekdays at \d{1,2}:\d{2}\u00a0[AP]M/),
    });
  });

  test('uses the timezone declared by a file schedule to calculate its next start', () => {
    const cronExpression = '0 11 * * 5';
    const timeZone = 'America/Chicago';
    expect(triggerSummary({ kind: 'schedule', spec: cronExpression, timezone: timeZone })).toEqual({
      kind: 'schedule',
      words: cadenceText({ cronExpression, timeZone }).full,
    });
  });

  test('names a signal trigger by its signal, and says nothing for a trigger it cannot read', () => {
    expect(triggerSummary({ kind: 'signal', name: 'deploy' })).toEqual({
      kind: 'signal',
      name: 'deploy',
    });
    expect(triggerSummary({ kind: 'other' })).toBeNull();
    expect(triggerSummary({ kind: 'schedule' })).toBeNull();
    expect(triggerSummary(null)).toBeNull();
  });

  test('says what starts a plugin’s trigger from its kind’s own description, after "Starts when" (COR-2171)', () => {
    const kinds = [
      { id: 'github:webhook', description: 'GitHub sends a push or a pull request.' },
      { id: 'linear:issues', description: 'An issue changes in Linear.' },
      { id: 'clock:tick', description: 'The clock strikes the hour' },
      { id: 'quiet:none', description: ' . ' },
    ];
    expect(pluginTriggerSummary({ kind: 'github:webhook' }, kinds)).toEqual({
      kind: 'plugin',
      words: 'GitHub sends a push or a pull request',
    });
    // A leading article is lower-cased, so it reads after "Starts when", and a name keeps its capital.
    expect(pluginTriggerSummary({ kind: 'linear:issues' }, kinds)).toEqual({
      kind: 'plugin',
      words: 'an issue changes in Linear',
    });
    expect(pluginTriggerSummary({ kind: 'clock:tick' }, kinds)).toEqual({
      kind: 'plugin',
      words: 'the clock strikes the hour',
    });
  });

  test('says nothing for a plugin trigger whose kind is not loaded, says nothing, or is no kind (COR-2171)', () => {
    const kinds = [
      { id: 'github:webhook', description: 'GitHub sends a push.' },
      { id: 'quiet:none', description: ' . ' },
    ];
    expect(pluginTriggerSummary({ kind: 'github:webhook' }, undefined)).toBeNull();
    expect(pluginTriggerSummary({ kind: 'linear:issues' }, kinds)).toBeNull();
    expect(pluginTriggerSummary({ kind: 'quiet:none' }, kinds)).toBeNull();
    expect(pluginTriggerSummary({ kind: 7 }, kinds)).toBeNull();
    expect(pluginTriggerSummary(null, kinds)).toBeNull();
  });

  test('keeps saying nothing for a plugin trigger from triggerSummary, which reads only the built-in kinds', () => {
    expect(triggerSummary({ kind: 'github:webhook' })).toBeNull();
  });

  test('says the schedules of a code-defined type: none, one in words, or several by count', () => {
    expect(schedulesSummary(null)).toBeNull();
    expect(schedulesSummary([])).toBeNull();
    expect(schedulesSummary([{ intervalMs: 3_600_000 }])).toEqual({
      kind: 'schedule',
      words: 'Every hour',
    });
    expect(schedulesSummary([{ intervalMs: 3_600_000 }, { cronExpression: '0 6 * * *' }])).toEqual({
      kind: 'schedule',
      words: WORKFLOW_COPY.list.schedules(2),
      count: 2,
    });
  });
});

describe('the details of a type', () => {
  test('keep only what the contract declares, so nothing is padded with “None”', () => {
    const bare = definitionDetails(
      codeDefinition('bare', {
        signals: null,
        updates: null,
        queries: null,
        contract: null,
      }),
      [],
    );
    expect(bare).toEqual({ signals: [], updates: [], queries: [] });
    expect(hasDefinitionDetails(bare)).toBe(false);
  });

  test('keep the signals, updates, and queries it declares', () => {
    const full = definitionDetails(codeDefinition('full', { updates: ['bump'] }), ['approve']);
    expect(full.signals).toEqual(['approve']);
    expect(full.updates).toEqual(['bump']);
    expect(full.queries).toEqual(['progress']);
    expect(hasDefinitionDetails(full)).toBe(true);
    expect(
      hasDefinitionDetails(
        definitionDetails(
          codeDefinition('only-signals', {
            signals: null,
            updates: null,
            queries: null,
            contract: null,
          }),
          ['approve'],
        ),
      ),
    ).toBe(true);
  });
});

describe('the schema a workflow is held to', () => {
  const declared = { type: 'object', properties: { id: { type: 'string' } } };

  test('is the file’s own when it declares one, before the engine’s contract', () => {
    expect(schemaOf(declared, codeDefinition('typed'), 'inputSchema')).toBe(declared);
  });

  test('is the engine’s contract when the file declares none', () => {
    expect(schemaOf(null, codeDefinition('typed'), 'inputSchema')).toEqual({
      type: 'object',
      properties: { orderId: { type: 'string' } },
    });
    expect(schemaOf(undefined, codeDefinition('typed'), 'outputSchema')).toEqual({
      type: 'object',
      properties: { shipped: { type: 'boolean' } },
    });
  });

  test('is nothing when neither declares one', () => {
    expect(schemaOf(null, undefined, 'inputSchema')).toBeUndefined();
    expect(
      schemaOf(null, codeDefinition('bare', { contract: null }), 'inputSchema'),
    ).toBeUndefined();
    expect(
      schemaOf(
        null,
        codeDefinition('null-schema', { contract: { inputSchema: null } }),
        'inputSchema',
      ),
    ).toBeUndefined();
  });
});
