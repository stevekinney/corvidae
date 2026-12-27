import { expect, it } from 'bun:test';

import { createGoalState, type GoalState } from '../goal-state';
import type { GoalAdvanceRequest, StoredRunResult } from './contract';
import { advanceGoal } from './goal-advance';

/** A goal whose first attempt is running. */
async function running(bounds: { maximumTotalCostUsd?: number }): Promise<GoalState> {
  const state = createGoalState({
    goalRunId: 'g1',
    identity: { name: 'goal', version: '1' },
    objective: { agentName: 'worker', prompt: 'work' },
    validator: { name: 'check', version: '1' },
    conversationPolicy: { kind: 'continue' },
    bounds: { maximumAttempts: 2, maximumTotalSteps: 100, ...bounds },
    now: new Date().toISOString(),
  });
  return advance(state, { kind: 'started', attemptIndex: 0 });
}

async function advance(state: GoalState, event: GoalAdvanceRequest['event']): Promise<GoalState> {
  const request = { state, event } as GoalAdvanceRequest;
  const advanced = await advanceGoal(request, undefined);
  return advanced.state;
}

const incomplete = {
  finishReason: 'stop-condition',
  steps: [],
  usage: { prompt: 1, completion: 1, total: 2 },
  costEstimate: { totalCost: 0.01 },
  accounting: { costBasis: 'estimated', costIncomplete: true },
} as unknown as StoredRunResult;

const ended = (state: GoalState) =>
  advance(state, {
    kind: 'ended',
    attemptIndex: 0,
    outcome: {
      result: incomplete,
      verdict: {
        identity: state.validator,
        startedAt: state.createdAt,
        completedAt: state.createdAt,
        outcome: { kind: 'pass', evidence: [] },
      },
    },
  });

it('fails a goal with a cost bound whose attempt reported an incomplete cost', async () => {
  const state = await ended(await running({ maximumTotalCostUsd: 1 }));

  expect(state.status).toBe('failed');
  expect(state.failureDetail).toContain('its cost cannot be accounted');
  expect(state.usage.costUsd).toBe(0.01);
});

it('judges an incomplete cost as any other when the goal has no cost bound', async () => {
  const state = await ended(await running({}));

  expect(state.status).toBe('succeeded');
});
