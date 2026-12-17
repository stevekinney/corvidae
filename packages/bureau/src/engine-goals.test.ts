import { describe, expect, it } from 'bun:test';

import { rejectionOf } from '@lostgradient/testing/promise-outcome';

import { routeEngineGoals } from './engine-goals';
import type { GoalState } from './goal-state';
import type { BureauGoalRequest, BureauGoals } from './goal-types';
import type { AgentExecutionGoals } from './weft-execution-driver';

const goal = (goalRunId: string, createdAt: string) => ({ goalRunId, createdAt }) as GoalState;

/** Goal services that record each call and hold, on the engine, only goals named `engine-*`. */
function services(calls: string[]) {
  const weft = new Proxy({} as BureauGoals<string>, {
    get: (_target, property) =>
      property === 'validators'
        ? () => [{ name: 'check', version: '1' }]
        : async () => {
            calls.push(`weft.${String(property)}`);
            if (property === 'list') return [goal('weft-a', '2026-01-02T00:00:00Z')];
            return undefined;
          },
  });
  const engine = new Proxy({} as AgentExecutionGoals, {
    get: (_target, property) =>
      property === 'holds'
        ? async (goalRunId: string) => goalRunId.startsWith('engine-')
        : async (goalRunId: unknown) => {
            calls.push(`engine.${String(property)}`);
            if (property === 'list') return [goal('engine-a', '2026-01-01T00:00:00Z')];
            if (property === 'get' && typeof goalRunId === 'string') {
              return goalRunId.startsWith('engine-')
                ? { ...goal(goalRunId, '2026-01-01T00:00:00Z'), status: 'running' }
                : undefined;
            }
            return { outcome: 'created' };
          },
  });
  return routeEngineGoals(weft, engine);
}

const request = (version: string, goalRunId = 'new') =>
  ({ goalRunId, validator: { name: 'check', version } }) as BureauGoalRequest;

describe('a Bureau whose execution engine runs its goals', () => {
  it("checks a new goal's validator against the Bureau's catalog before the engine starts it", async () => {
    const calls: string[] = [];
    const goals = services(calls);

    expect(
      await goals.create({ ...request('1'), validator: { name: 'other', version: '1' } }),
    ).toMatchObject({ outcome: 'rejected', code: 'validator-missing' });
    expect(await goals.create(request('2'))).toMatchObject({
      outcome: 'rejected',
      code: 'validator-version-mismatch',
      availableVersions: ['1'],
    });
    expect(calls).toEqual([]);
    expect(await goals.create(request('1'))).toEqual({ outcome: 'created' } as never);
    expect(calls).toEqual(['engine.create']);
  });

  it('lets the engine answer for a goal it already holds whatever the catalog holds now', async () => {
    const calls: string[] = [];
    const goals = services(calls);

    await goals.create(request('2', 'engine-a'));
    expect(calls).toEqual(['engine.create']);
  });

  it("refuses the changes and history an engine's goal does not keep, and sends Weft's goals to Weft", async () => {
    const calls: string[] = [];
    const goals = services(calls);

    for (const refused of [
      () => goals.update('engine-a', { principal: 'owner' } as never),
      () => goals.close('engine-a'),
      () => goals.events('engine-a'),
    ]) {
      expect(await rejectionOf(refused())).toMatchObject({ code: 'UNSUPPORTED_CAPABILITY' });
    }
    expect(await goals.recover('engine-a')).toEqual({
      goals: [{ goalRunId: 'engine-a', outcome: 'running' }],
      failures: [],
    });
    await goals.cancel('engine-a');
    await goals.cancel('weft-a');
    await goals.update('weft-a', { principal: 'owner' } as never);
    expect(calls).toEqual(['engine.get', 'engine.cancel', 'weft.cancel', 'weft.update']);
  });

  it("lists the engine's goals with Weft's, oldest first", async () => {
    const goals = services([]);
    const listed = await goals.list();
    expect(listed.map(({ goalRunId }) => goalRunId)).toEqual(['engine-a', 'weft-a']);
  });
});
