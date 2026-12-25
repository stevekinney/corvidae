/**
 * What a schedule's page says, worked out without a DOM (COR-2018): the sentence under the heading,
 * what Run now is called and why it is off, the card's When rows and viewer-zone sentence, and the input a schedule sends.
 */
import { describe, expect, test } from 'bun:test';

import type { ScheduleSummary } from '@lostgradient/weft';

import type { WorkflowFileListing } from '~/src/lib/workflow-files.ts';
import {
  hasNoNextRun,
  isFileDefined,
  jsonProblemLine,
  lineOfParseError,
  problemLocation,
  runGoingReason,
  runNowLabel,
  runNowOffReason,
  scheduleInput,
  sentenceCadence,
  triggerInput,
  viewerClockNote,
  whenRows,
} from './schedule-detail-model.ts';

// Monday, Nov 2, 2026, 10:46 AM in Central time.
const NOW = Date.parse('2026-11-02T16:46:00.000Z');

function schedule(overrides: Partial<ScheduleSummary> = {}): ScheduleSummary {
  return {
    id: 'daily',
    workflowType: 'agentRun',
    status: 'active',
    cronExpression: '0 9 * * *',
    timeZone: 'UTC',
    overlap: 'skip',
    backfill: false,
    revisionPolicy: 'active-at-fire',
    revision: 1,
    createdAt: NOW,
    updatedAt: NOW,
    missedFireCount: 0,
    skippedCount: 0,
    nextFireAt: Date.parse('2026-11-03T09:00:00.000Z'),
    queuedRuns: [],
    ...overrides,
  };
}

function file(trigger: Record<string, unknown> | null): WorkflowFileListing {
  return { id: 'digest', state: 'ready', trigger } as unknown as WorkflowFileListing;
}

describe('hasNoNextRun', () => {
  test('is a schedule that is not paused, which its status says, and will not run again', () => {
    expect(hasNoNextRun(schedule(), { status: 'active' })).toBe(false);
    expect(hasNoNextRun(schedule({ nextFireAt: null }), { status: 'active' })).toBe(true);
    expect(hasNoNextRun(schedule(), { status: 'cancelled' })).toBe(true);
    expect(hasNoNextRun(schedule({ nextFireAt: null }), { status: 'paused' })).toBe(false);
  });
});

describe('runNowLabel', () => {
  test('is Run now while no run is going, whatever the schedule does with overlap', () => {
    expect(runNowLabel('allow', 'code', false)).toBe('Run now');
    expect(runNowLabel('skip', 'workflow-file', false)).toBe('Run now');
  });

  test('says what pressing it does to the run that is going', () => {
    expect(runNowLabel('allow', 'agent-run', true)).toBe('Start a second run');
    expect(runNowLabel('queue', 'agent-run', true)).toBe('Queue a run');
    expect(runNowLabel('cancel-running', 'code', true)).toBe('Replace the current run');
    expect(runNowLabel('skip', 'code', true)).toBe('Run now');
  });

  test('always starts a second run of a workflow’s file, which is started past its overlap setting', () => {
    expect(runNowLabel('skip', 'workflow-file', true)).toBe('Start a second run');
    expect(runNowLabel('queue', 'workflow-file', true)).toBe('Start a second run');
  });
});

describe('runGoingReason', () => {
  const current = schedule({ currentWorkflowId: 'run-1' });
  const going = [{ id: 'run-1', status: 'running' as const }];

  test('says a run is still going, for a schedule that would skip the press', () => {
    expect(runGoingReason(current, 'agent-run', going)).toBe('A run is still going.');
    expect(runGoingReason(current, 'code', going)).toBe('A run is still going.');
  });

  test('is null for a workflow’s file and for every policy that takes the press', () => {
    expect(runGoingReason(current, 'workflow-file', going)).toBeNull();
    for (const overlap of ['allow', 'queue', 'cancel-running'] as const) {
      expect(runGoingReason({ ...current, overlap }, 'code', going)).toBeNull();
    }
  });

  test('is null once that run has ended, though the schedule still names it', () => {
    expect(runGoingReason(current, 'code', [{ id: 'run-1', status: 'completed' }])).toBeNull();
    expect(runGoingReason(current, 'code', [])).toBeNull();
  });

  test('is null while only a run the schedule does not wait for is going', () => {
    expect(runGoingReason(schedule(), 'code', going)).toBeNull();
    expect(
      runGoingReason(current, 'code', [{ id: 'run-2', status: 'running' as const }]),
    ).toBeNull();
  });
});

describe('runNowOffReason', () => {
  test('is null when nothing keeps the schedule from starting', () => {
    expect(runNowOffReason({ allBlockers: [] })).toBeNull();
  });

  test('says each reason in order: the workflow first, then the provider', () => {
    expect(
      runNowOffReason({
        allBlockers: [
          { kind: 'cannot-load', workflowType: 'order-refund', label: 'Order refund' },
          { kind: 'provider' },
        ],
      }),
    ).toBe('Order refund can’t load. No model provider is connected.');
    expect(
      runNowOffReason({ allBlockers: [{ kind: 'deleted', workflowType: 'weekly-cleanup' }] }),
    ).toBe('weekly-cleanup was deleted.');
  });
});

describe('the cadence in the sentence and the card', () => {
  test('is lower case after Runs, and says the time of day', () => {
    expect(sentenceCadence(schedule(), NOW)).toMatch(/^every day at \d{1,2}:\d{2}\u00a0[AP]M/);
  });

  test('says a cadence with no clock time as a cron, as it always has', () => {
    expect(sentenceCadence(schedule({ cronExpression: '*/7 9 * * 1-5' }), NOW)).toBe(
      'on cron */7 9 * * 1-5',
    );
  });

  test('When rows are the New schedule form’s own', () => {
    expect(whenRows(schedule())).toEqual([
      { label: 'Repeats', value: 'Every day' },
      { label: 'At', value: '9:00\u00a0AM' },
      { label: 'Time zone', value: 'UTC' },
    ]);
  });
});

describe('the input a schedule sends', () => {
  test('a chat is its message, as one field and as JSON', () => {
    expect(scheduleInput(schedule(), 'Summarize yesterday’s chats.', undefined)).toEqual({
      fields: [{ label: 'Message', value: 'Summarize yesterday’s chats.' }],
      payload: { message: 'Summarize yesterday’s chats.' },
    });
  });

  test('a chat the Bureau says no message of has no input to show', () => {
    expect(scheduleInput(schedule(), undefined, undefined)).toBeUndefined();
  });

  test('a file’s trigger sends its values, labelled in sentence case', () => {
    const input = scheduleInput(
      schedule({ workflowType: 'digest' }),
      undefined,
      file({
        input: { branch: 'main', sinceDate: '2026-10-01', draft: true, depth: 2, skipped: null },
      }),
    );

    expect(input?.fields).toEqual([
      { label: 'Branch', value: 'main' },
      { label: 'Since date', value: '2026-10-01' },
      { label: 'Draft', value: 'Yes' },
      { label: 'Depth', value: '2' },
      { label: 'Skipped', value: '' },
    ]);
    const nested = scheduleInput(
      schedule({ workflowType: 'digest' }),
      undefined,
      file({ input: { labels: ['a', 'b'] } }),
    );
    expect(nested?.fields).toEqual([{ label: 'Labels', value: '["a","b"]' }]);
  });

  test('a workflow with no input has none to show', () => {
    expect(
      scheduleInput(schedule({ workflowType: 'triage' }), undefined, file({})),
    ).toBeUndefined();
    expect(
      scheduleInput(schedule({ workflowType: 'triage' }), undefined, undefined),
    ).toBeUndefined();
  });
});

describe('a schedule a file defines', () => {
  test('is one whose trigger fixes the values it sends', () => {
    expect(isFileDefined(file({ input: { branch: 'main' } }))).toBe(true);
    expect(isFileDefined(file({ kind: 'schedule' }))).toBe(false);
    expect(isFileDefined(file(null))).toBe(false);
    expect(triggerInput(file({ input: ['not', 'an', 'object'] }))).toBeUndefined();
  });
});

describe('where a workflow file stopped parsing', () => {
  test('reads the line a parser names, or counts the lines before the position it names', () => {
    expect(lineOfParseError('Expected ‘,’ in JSON at line 12 column 3', '')).toBe(12);
    expect(lineOfParseError('Unexpected token in JSON at position 6', 'a\nb\nc\nd')).toBe(4);
    expect(lineOfParseError("JSON Parse error: Expected '}'", '{}')).toBeUndefined();
  });

  test('is none for text that parses, and a number or nothing for text that does not', () => {
    expect(jsonProblemLine('{"a": 1}')).toBeUndefined();
    const line = jsonProblemLine('{\n  "a": 1\n  "b": 2\n}');
    expect(line === undefined || line >= 1).toBe(true);
  });

  test('says the file and the line, or the type alone when no line is known', () => {
    expect(problemLocation('order-refund', 12)).toBe('order-refund.json, line 12');
    expect(problemLocation('order-refund', undefined)).toBe('order-refund');
  });
});

describe('viewerClockNote', () => {
  test('reads the schedule’s clock in the viewer’s zone, whose cadence puts a no-break space before AM or PM', () => {
    const note = viewerClockNote(
      schedule({ cronExpression: '0 9 * * *', timeZone: 'Pacific/Kiritimati' }),
      NOW,
    );

    expect(note).toMatch(/^That is \d{1,2}:\d{2}\s[AP]M in /);
  });

  test('says nothing for a schedule with no clock time', () => {
    expect(viewerClockNote(schedule({ cronExpression: '*/15 * * * *' }), NOW)).toBeNull();
  });
});
