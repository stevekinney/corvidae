import type { WorkflowTimelineEntry, WorkflowTimelineOperationDetail } from '@lostgradient/weft';
import { describe, expect, test } from 'bun:test';

import {
  countSteps,
  countTries,
  documentBranchTitle,
  documentStepTitles,
  pausesAfterTries,
  stepNumbers,
  tryNumbers,
} from './document-step-titles.ts';

/** In the engine's order: 0 find, 1 publish, 2 approve, 3 fan out, 4 left, 5 right, 6 each, 7 note. */
const STEPS = [
  { title: 'Find the last release', kind: 'activity', handler: 'agent' },
  { title: 'Publish the notes', kind: 'workflow', workflow: 'publish' },
  { title: 'Wait for approval', kind: 'await-signal', signal: 'approve', timeout: '1h' },
  {
    title: 'Check both sides',
    kind: 'parallel',
    branches: {
      left: [{ title: 'Check the left', kind: 'activity', handler: 'agent' }],
      right: [{ title: 'Check the right', kind: 'await-signal', signal: 'right', timeout: '1h' }],
    },
  },
  {
    title: 'Read every change',
    kind: 'map',
    over: 'changes',
    steps: [
      { kind: 'activity', handler: 'agent', input: { agent: 'reader', message: 'Read it.' } },
    ],
  },
];

function entry(overrides: Partial<WorkflowTimelineEntry>): WorkflowTimelineEntry {
  return {
    step: 0,
    operationType: 'activity',
    operationLabel: 'agent',
    inputSummary: '{}',
    timestamp: 1_000,
    status: 'completed',
    ...overrides,
  };
}

function branch(
  overrides: Partial<WorkflowTimelineOperationDetail>,
): WorkflowTimelineOperationDetail {
  return {
    index: 0,
    operationId: 'branch',
    operationType: 'activity',
    operationLabel: 'agent',
    outcome: 'fulfilled',
    ...overrides,
  };
}

const raced = branch({
  index: 1,
  operationType: 'race',
  operationLabel: 'race',
  branches: [
    branch({ operationType: 'wait-signal', documentStep: 5 }),
    branch({ index: 1, operationType: 'sleep' }),
  ],
});

function titlesOf(
  entries: readonly WorkflowTimelineEntry[],
  steps: readonly Readonly<Record<string, unknown>>[] = STEPS,
  reachedAt?: number,
): (string | undefined)[] {
  const numbered = entries.map((value, step) => ({ ...value, step }));
  const titles = documentStepTitles(numbered, steps, reachedAt);
  return numbered.map((value) => titles.get(value.step));
}

describe('documentStepTitles', () => {
  test('names each try of a step by its title, and the wait between tries for what it is', () => {
    expect(
      titlesOf([
        entry({ documentStep: 0, status: 'failed' }),
        entry({ operationType: 'sleep', operationLabel: 'sleep' }),
        entry({ documentStep: 0 }),
      ]),
    ).toEqual(['Find the last release', 'Wait before the next try', 'Find the last release']);
    // A sleep that follows no failed try is not called one.
    expect(titlesOf([entry({ operationType: 'sleep', operationLabel: 'sleep' })])).toEqual([
      undefined,
    ]);
  });

  test('names the start of another workflow by the step’s title, and the check before it apart', () => {
    const start = entry({ operationType: 'child-workflow', operationLabel: 'publish' });
    expect(titlesOf([entry({ documentStep: 1 }), start])).toEqual([
      'Check before “Publish the notes”',
      'Publish the notes',
    ]);
    // With no check before it, the start is named only when one step starts that workflow.
    expect(titlesOf([start])).toEqual(['Publish the notes']);
    expect(titlesOf([start], [STEPS[1]!, STEPS[1]!])).toEqual([undefined]);
  });

  test.each(['running', 'cancelled', 'timed-out', 'failed'] as const)(
    'names a wait or a group left %s, whose branches the engine has not recorded',
    (status) => {
      const open = (operationType: string) =>
        entry({ operationType, operationLabel: operationType, status });
      expect(titlesOf([open('race')], STEPS, 3)).toEqual(['Wait for approval']);
      expect(titlesOf([open('parallel')], STEPS, 5)).toEqual(['Check both sides']);
      // Only the last entry is where the run is.
      expect(titlesOf([open('race'), open('race')], STEPS, 3)).toEqual([
        undefined,
        'Wait for approval',
      ]);
    },
  );

  test('names every entry of an operation the engine issued again after a restart', () => {
    const again = (overrides: Partial<WorkflowTimelineEntry>) =>
      [0, 1].map(() => entry({ stepIndex: 7, status: 'running', ...overrides }));
    const wait = again({ operationType: 'race' });
    expect(titlesOf(wait, STEPS, 3)).toEqual(['Wait for approval', 'Wait for approval']);
    const group = again({ operationType: 'parallel' });
    expect(titlesOf(group, STEPS, 5)).toEqual(['Check both sides', 'Check both sides']);

    // Once it settles, only the last entry has the branches, and the run has moved on.
    const settled = {
      ...wait[1]!,
      status: 'completed' as const,
      branches: [branch({ documentStep: 2 })],
    };
    expect(
      titlesOf([wait[0]!, settled, entry({ stepIndex: 8, documentStep: 0 })], STEPS, 1),
    ).toEqual(['Wait for approval', 'Wait for approval', 'Find the last release']);

    const start = again({ operationType: 'child-workflow', operationLabel: 'publish' });
    const twice = [STEPS[1]!, STEPS[1]!];
    expect(titlesOf([entry({ stepIndex: 6, documentStep: 1 }), ...start], twice).slice(1)).toEqual([
      'Publish the notes',
      'Publish the notes',
    ]);
    const tried = entry({ stepIndex: 6, documentStep: 0, status: 'failed' });
    expect(titlesOf([tried, ...again({ operationType: 'sleep' })]).slice(1)).toEqual([
      'Wait before the next try',
      'Wait before the next try',
    ]);
  });

  test('names no wait or group the history does not place', () => {
    const going = (operationType: string) =>
      entry({ operationType, operationLabel: operationType, status: 'running' });
    // The history has not said where the run is, or says a step that is no wait.
    expect(titlesOf([going('race')], STEPS)).toEqual([undefined]);
    expect(titlesOf([going('race')], STEPS, 1)).toEqual([undefined]);
  });

  test('names a group whose branches start workflows, and tells a branch’s check from its start', () => {
    const steps = [
      { title: 'Publish each', kind: 'map', over: 'notes', steps: [STEPS[1]!] },
    ] as unknown as typeof STEPS;
    const start = branch({ operationType: 'child-workflow', operationLabel: 'publish' });
    const starts = entry({
      operationType: 'parallel',
      operationLabel: 'parallel',
      branches: [start, { ...start, index: 1 }],
    });
    expect(titlesOf([starts], steps)).toEqual(['Publish each']);
    // Two steps of one group start the same workflow: the group is certain, the branch is not.
    const twice = [{ title: 'Both', kind: 'map', over: 'notes', steps: [STEPS[1]!, STEPS[1]!] }];
    expect(titlesOf([starts], twice)).toEqual(['Both']);
    expect(documentBranchTitle(start, twice)).toBeUndefined();
    expect(documentBranchTitle(start, steps)).toBe('Publish the notes');
    expect(documentBranchTitle(branch({ documentStep: 1 }), steps)).toBe(
      'Check before “Publish the notes”',
    );
  });

  test('names a wait with a time limit by its step', () => {
    const wait = entry({
      operationType: 'race',
      operationLabel: 'race',
      branches: [branch({ key: 'signal', documentStep: 2 }), branch({ index: 1, key: 'timeout' })],
    });
    expect(titlesOf([wait])).toEqual(['Wait for approval']);
  });

  test('names a group by the step around its branches, and none when groups are nested', () => {
    const group = (...branches: WorkflowTimelineOperationDetail[]) =>
      entry({ operationType: 'parallel', operationLabel: 'parallel', branches });
    expect(titlesOf([group(branch({ documentStep: 4 }), raced)])).toEqual(['Check both sides']);
    expect(titlesOf([group(branch({ documentStep: 7 }), branch({ documentStep: 7 }))])).toEqual([
      'Read every change',
    ]);
    const nested = [{ title: 'Outer', kind: 'map', over: 'items', steps: [STEPS[3]!] }];
    expect(titlesOf([group(branch({ documentStep: 2 }))], nested as never)).toEqual([undefined]);
  });

  test('names nothing for a code workflow, or before the file’s steps are known', () => {
    expect(titlesOf([entry({})])).toEqual([undefined]);
    expect(documentStepTitles([entry({ documentStep: 0 })], undefined).size).toBe(0);
  });
});

describe('stepNumbers', () => {
  const numbersOf = (
    entries: readonly WorkflowTimelineEntry[],
    ofFile: boolean,
    reachedAt: number | null = null,
  ) => {
    const numbered = entries.map((value, step) => ({ ...value, step }));
    const numbers = stepNumbers(numbered, { steps: STEPS, reachedAt }, ofFile);
    return numbered.map((value) => numbers.get(value.step));
  };

  test('gives every try the number the run says it failed at, and a pause between tries none', () => {
    // The fourth and fifth rows are the step the run says it failed at, the second in the file.
    const reachedAt = 2;
    const numbers = numbersOf(
      [
        entry({ stepIndex: 0, documentStep: 0, status: 'failed' }),
        entry({ stepIndex: 1, operationType: 'sleep', operationLabel: 'sleep' }),
        entry({ stepIndex: 0, documentStep: 0 }),
        entry({ stepIndex: 2, documentStep: 1 }),
        entry({
          stepIndex: 3,
          operationType: 'child-workflow',
          operationLabel: 'publish',
          status: 'failed',
        }),
      ],
      true,
      reachedAt,
    );
    expect(numbers).toEqual([1, undefined, 1, reachedAt, reachedAt]);
  });

  test('numbers a code workflow by its durable steps, and an entry kept without one not at all', () => {
    expect(numbersOf([entry({ stepIndex: 0 }), entry({ stepIndex: 2 }), entry({})], false)).toEqual(
      [1, 3, undefined],
    );
  });
});

describe('tryNumbers', () => {
  const triesOf = (entries: readonly WorkflowTimelineEntry[], ofFile = true) => {
    const keyed = entries.map((value, step) => ({ ...value, step }));
    const numbers = stepNumbers(keyed, { steps: STEPS, reachedAt: null }, ofFile);
    const tries = tryNumbers(keyed, numbers, ofFile);
    return keyed.map((value) => tries.get(value.step));
  };
  const pause = entry({ operationType: 'sleep', operationLabel: 'sleep' });

  test('numbers the tries after one that failed, and neither the pause nor the next step', () => {
    const entries = [
      entry({ stepIndex: 0, documentStep: 0, status: 'failed' }),
      { ...pause, stepIndex: 1 },
      entry({ stepIndex: 2, documentStep: 0, status: 'timed-out' }),
      { ...pause, stepIndex: 3 },
      entry({ stepIndex: 4, documentStep: 0 }),
      entry({ stepIndex: 5, documentStep: 1 }),
    ];
    expect(triesOf(entries)).toEqual([undefined, undefined, 2, undefined, 3, undefined]);
    expect(triesOf(entries, false)).toEqual(entries.map(() => undefined));
  });

  test('takes neither a step a restart issued again nor a workflow after its check for a try', () => {
    expect(
      triesOf([
        entry({ stepIndex: 0, documentStep: 0, status: 'running' }),
        entry({ stepIndex: 0, documentStep: 0 }),
        entry({ stepIndex: 1, documentStep: 1 }),
        entry({ stepIndex: 2, operationType: 'child-workflow', operationLabel: 'publish' }),
      ]),
    ).toEqual([undefined, undefined, undefined, undefined]);
  });
});

describe('countTries', () => {
  test('counts a step once for each try, and once for what a restart issued again', () => {
    const entries = [
      entry({ step: 1, stepIndex: 0, documentStep: 0, status: 'failed' }),
      entry({ step: 2, stepIndex: 1, documentStep: 0, status: 'running' }),
      entry({ step: 3, stepIndex: 1, documentStep: 0 }),
      entry({ step: 4, stepIndex: 2, documentStep: 1 }),
    ];
    const numbers = stepNumbers(entries, { steps: STEPS, reachedAt: null }, true);
    expect(countTries(entries, numbers, tryNumbers(entries, numbers, true))).toBe(3);
  });
});

describe('pausesAfterTries', () => {
  const pause = { operationType: 'sleep', operationLabel: 'sleep' } as const;

  test('ties both entries of a pause a restart issued again to the one try', () => {
    const entries = [
      entry({ step: 1, stepIndex: 0, documentStep: 0, status: 'timed-out' }),
      entry({ step: 2, stepIndex: 1, ...pause, status: 'running' }),
      entry({ step: 3, stepIndex: 1, ...pause }),
      entry({ step: 4, stepIndex: 2, documentStep: 0 }),
    ];
    expect([...pausesAfterTries(entries, true)]).toEqual([
      [2, 1],
      [3, 1],
    ]);
  });

  test('takes neither a sleep the file asks for nor one after a step that worked for a pause', () => {
    const entries = [
      entry({ step: 1, stepIndex: 0, documentStep: 0, status: 'failed' }),
      entry({ step: 2, stepIndex: 1, documentStep: 1, ...pause }),
      entry({ step: 3, stepIndex: 2, documentStep: 2 }),
      entry({ step: 4, stepIndex: 3, ...pause }),
    ];
    expect(pausesAfterTries(entries, true).size).toBe(0);
  });
});

describe('countSteps', () => {
  test('counts a step tried twice once and leaves out the pause between, so the last number fits', () => {
    const entries = [
      entry({ step: 1, stepIndex: 0, documentStep: 0, status: 'failed' }),
      entry({ step: 2, stepIndex: 1, operationType: 'sleep', operationLabel: 'sleep' }),
      entry({ step: 3, stepIndex: 0, documentStep: 0 }),
      entry({ step: 4, stepIndex: 2, documentStep: 1 }),
    ];
    const numbers = stepNumbers(entries, { steps: STEPS, reachedAt: null }, true);
    const pauses = pausesAfterTries(entries, true);
    expect([...pauses]).toEqual([[2, 1]]);
    // A code workflow's sleep is a step like any other.
    expect(pausesAfterTries(entries, false).size).toBe(0);
    const rows = entries.filter((each) => !pauses.has(each.step));
    expect(countSteps(rows, numbers)).toBe(2);
    expect(Math.max(...numbers.values())).toBe(2);
  });

  test('counts an entry kept without a number as a step of its own', () => {
    const entries = [entry({ step: 1 }), entry({ step: 2, operationType: 'sleep' })];
    expect(countSteps(entries, stepNumbers(entries, undefined, false))).toBe(2);
  });
});

describe('documentBranchTitle', () => {
  test('names a branch by its step, through the race a wait with a time limit runs', () => {
    expect(documentBranchTitle(branch({ documentStep: 4 }), STEPS)).toBe('Check the left');
    expect(documentBranchTitle(raced, STEPS)).toBe('Check the right');
    expect(documentBranchTitle(branch({}), STEPS)).toBeUndefined();
  });
});
