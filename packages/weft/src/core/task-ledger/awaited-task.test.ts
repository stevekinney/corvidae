import { describe, expect, it } from 'bun:test';

import { MemoryStorage } from '@lostgradient/storage';
import { KEYS } from '../../storage/keys.ts';
import { encode } from '../codec.ts';
import type { WorkflowState } from '../types.ts';
import { liveRunCondition } from './awaited-task.ts';

describe('the condition that a run is live', () => {
  const cases: [string, Partial<WorkflowState> | null, string | undefined, boolean][] = [
    ['holds for the run that asks', { workflowExecutionToken: 'one' }, 'one', true],
    ['fails for another run under the same ID', { workflowExecutionToken: 'two' }, 'one', false],
    ['goes by the ID when the record names no run', {}, 'one', true],
    [
      'goes by the ID when the caller names no run',
      { workflowExecutionToken: 'two' },
      undefined,
      true,
    ],
    [
      'fails once the run has ended',
      { workflowExecutionToken: 'one', status: 'cancelled' },
      'one',
      false,
    ],
    ['fails when the run is gone', null, 'one', false],
  ];
  for (const [behavior, record, workflowExecutionToken, isLive] of cases) {
    it(behavior, async () => {
      const storage = new MemoryStorage();
      const key = KEYS.workflow('asked');
      if (record !== null) {
        await storage.put(
          key,
          encode({
            id: 'asked',
            type: 'asking',
            status: 'running',
            input: null,
            createdAt: 1,
            updatedAt: 1,
            versionTuple: { workflowVersion: '1' },
            ...record,
          }),
        );
      }
      const stored = await storage.get(key);
      expect(await liveRunCondition(storage, 'asked', workflowExecutionToken)).toEqual(
        isLive ? { key, expectedValue: stored! } : undefined,
      );
    });
  }
});
