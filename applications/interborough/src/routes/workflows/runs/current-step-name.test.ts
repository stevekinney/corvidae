import type { WorkflowTimelineEntry } from '@lostgradient/weft';
import { describe, expect, test } from 'bun:test';

import { currentStepName, type CurrentStepReads } from './current-step-name.ts';

const RUN = { id: 'run-1', type: 'release-notes', version: 'v1' };

const STEPS = [
  { kind: 'activity', title: 'Find the last release.' },
  { kind: 'activity', title: 'Collect merged changes.' },
  {
    kind: 'parallel',
    title: 'Check both sites',
    branches: {
      left: [{ kind: 'activity', title: 'Check one' }],
      right: [{ kind: 'activity', title: 'Check two' }],
    },
  },
];

function going(overrides: Partial<WorkflowTimelineEntry> = {}): WorkflowTimelineEntry[] {
  const entry: WorkflowTimelineEntry = {
    step: 1,
    stepIndex: 1,
    operationType: 'activity',
    operationLabel: 'agent',
    documentStep: 1,
    inputSummary: '',
    timestamp: 0,
    status: 'running',
    ...overrides,
  };
  return [{ ...entry, step: 0, stepIndex: 0, documentStep: 0, status: 'completed' }, entry];
}

/** The Bureau's reads, counting the runs whose history was asked for. */
function reads(options: { failing?: boolean; reached?: number } = {}) {
  const histories: string[] = [];
  const answer = {
    versions: () =>
      options.failing === true
        ? Promise.reject(new Error('no'))
        : Promise.resolve([{ workflowVersion: 'v1', steps: STEPS }]),
    revisions: () =>
      options.failing === true
        ? Promise.reject(new Error('no'))
        : Promise.resolve({ revisions: [] }),
    history: (runId: string) => {
      histories.push(runId);
      return Promise.resolve({
        events: [{ type: 'file-workflow:step-started', step: String(options.reached) }],
      });
    },
  } as unknown as CurrentStepReads;
  return { answer, histories };
}

describe('currentStepName', () => {
  test('is the title the step has in the workflow file, never the engine’s "agent"', async () => {
    const { answer, histories } = reads();
    expect(await currentStepName(RUN, going(), answer)).toBe('Collect merged changes');
    expect(histories).toEqual([]);
  });

  test('says nothing for a step of a file whose title could not be read', async () => {
    expect(await currentStepName(RUN, going(), reads({ failing: true }).answer)).toBeUndefined();
    const unread = { ...RUN, type: undefined };
    expect(await currentStepName(unread, going(), reads().answer)).toBeUndefined();
  });

  test('is the activity’s name in words for a code workflow, which has no file to ask for', async () => {
    const { answer } = reads({ failing: true });
    const entries = going({ operationLabel: 'chargeCard', documentStep: undefined } as never);
    expect(await currentStepName({ ...RUN, type: 'shop:order' }, entries, answer)).toBe(
      'Charge card',
    );
  });

  test('names a group by the step the run’s history last started, which is inside it', async () => {
    const { answer, histories } = reads({ reached: 3 });
    const entries = going({ operationType: 'parallel', documentStep: undefined } as never);
    expect(await currentStepName(RUN, entries, answer)).toBe('Check both sites');
    expect(histories).toEqual(['run-1']);
  });

  test('is nothing when no step is going', async () => {
    const entries = going({ status: 'completed' });
    expect(await currentStepName(RUN, entries, reads().answer)).toBeUndefined();
  });
});
