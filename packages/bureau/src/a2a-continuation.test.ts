/** What one build reads of a continuation that another one wrote, as when two are installed at once. */
import { describe, expect, it } from 'bun:test';

import { continuationsOf } from './a2a-continuation.ts';

const read = (stored: Record<string, unknown>) =>
  continuationsOf({ taskContinuations: { task: stored as never } }).get('task');

describe('a stored continuation', () => {
  it('is read without the fields that are not known', () => {
    const owed = { runs: ['run-1'], state: 'owed' };
    expect(read({ ...owed, writtenByALaterBuild: 'run-2' })).toEqual({
      runs: ['run-1'],
      state: 'owed',
    });
  });

  it('says nothing of a run that never began when nothing, or no run, is written of one', () => {
    const owed = { runs: [], state: 'owed' };
    expect(read(owed)).not.toHaveProperty('neverBegan');
    expect(read({ ...owed, neverBegan: 7 })).not.toHaveProperty('neverBegan');
    expect(read({ ...owed, neverBegan: 'run-2' })).toHaveProperty('neverBegan', 'run-2');
  });
});
