import { describe, expect, it } from 'bun:test';

import { stepCompletionTimes } from './durable-run-waits';

describe('stepCompletionTimes (COR-3680)', () => {
  it('reads a step this process never saw complete as the time the run ended, ahead of its own', () => {
    const run = {
      steps: ['saved by the host that stopped', 'taken here'],
      actions: [
        { type: 'step.completed', timestamp: 100 },
        { type: 'run.completed', timestamp: 200 },
      ],
    };

    expect(stepCompletionTimes(run)).toEqual([200, 100]);
  });
});
