/**
 * COR-3235: whose words a goal's attempt is sent from before it, and which runs are sent no chat's
 * history.
 */
import { describe, expect, it } from 'bun:test';

import { goalAttemptRunId } from './goal-state';
import type { RunContributors } from './run-contributors';
import { earlierAttemptsContribution, startedByAnotherRun } from './run-earlier-words';

/** The reads of a goal whose sessions all hold `runIds`, with `recorded` on record for each. */
function reads(recorded: RunContributors | undefined, runIds: readonly string[]) {
  return {
    records: {
      recordedContribution: async () => ['a'],
      chats: { recorded: async () => recorded },
    },
    sessions: {
      load: async () => ({ incarnation: 'one', runs: runIds.map((runId) => ({ runId })) }),
    },
  } as unknown as Parameters<typeof earlierAttemptsContribution>[0];
}

const attempt = goalAttemptRunId('goal', 0);

describe('the people of a goal’s earlier attempts', () => {
  it('includes whoever is recorded as writing in its sessions', async () => {
    const written = reads({ known: true, people: ['b'] }, [attempt]);

    expect(await earlierAttemptsContribution(written, 'goal', 1)).toEqual(['a', 'b']);
  });

  it('is not known when its sessions’ writers are not', async () => {
    const written = reads({ known: false }, [attempt]);

    expect(await earlierAttemptsContribution(written, 'goal', 1)).toBeUndefined();
  });

  it('takes a session only the goal’s attempts wrote in, though nothing is recorded', async () => {
    const written = reads(undefined, [attempt]);

    expect(await earlierAttemptsContribution(written, 'goal', 1)).toEqual(['a']);
  });

  it('is not known when another run wrote in a session with no record', async () => {
    const written = reads(undefined, [attempt, 'run-of-someone']);

    expect(await earlierAttemptsContribution(written, 'goal', 1)).toBeUndefined();
  });
});

describe('a run another run started', () => {
  it('is a child or a goal’s attempt, and not one a person started', () => {
    expect(startedByAnotherRun({ kind: 'goal', goalRunId: 'goal', attemptId: attempt })).toBe(true);
    expect(startedByAnotherRun({ kind: 'parent', parentRunId: 'run' })).toBe(true);
    expect(startedByAnotherRun({ kind: 'api' })).toBe(false);
    expect(startedByAnotherRun(undefined)).toBe(false);
    // A kind a later release wrote says nothing about who started it.
    expect(startedByAnotherRun({ kind: 'later' })).toBe(false);
  });
});
