import { describe, expect, test } from 'bun:test';

import { waitForActiveWorkflowSchedule } from './sample-world-host.ts';

describe('waitForActiveWorkflowSchedule', () => {
  test('reads the recovered durable schedule by workflow and active status before a story fire', async () => {
    const filters: unknown[] = [];
    const host = {
      engine: {
        async listSchedules(filter: unknown) {
          filters.push(filter);
          return { items: [{ id: 'bureau-workflow-schedule:triage-inbox:1' }], nextOffset: null };
        },
      },
    };

    await waitForActiveWorkflowSchedule(host as never, 'triage-inbox');

    expect(filters).toEqual([{ workflowType: 'triage-inbox', status: 'active', limit: 1 }]);
  });
});
