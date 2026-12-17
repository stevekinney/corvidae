import { describe, expect, it } from 'bun:test';

import type { GoalState } from '../goal-state';
import type { BureauGoalRequest } from '../goal-types';
import {
  goalCancelUpdate,
  goalControllerWorkflowName,
  type GoalControllerStart,
  goalStateQuery,
} from './contract';
import { createFakeTemporal, type FakeExecution } from './fake-temporal.test-support';
import { createTemporalGoals } from './goals';

const request = (extra: Partial<BureauGoalRequest> = {}) =>
  ({
    goalRunId: 'g',
    agentName: 'worker',
    prompt: 'work',
    identity: { name: 'g', version: '1' },
    validator: { name: 'check', version: '1' },
    bounds: { maximumAttempts: 2 },
    principal: 'alice',
    ...extra,
  }) as BureauGoalRequest;

/** Goals over a fake Temporal, whose controllers answer their record and record each cancel. */
function harness() {
  const updates: unknown[] = [];
  const temporal = createFakeTemporal({
    onUpdate: (execution, name, args) => {
      if (name !== goalCancelUpdate) throw new Error(`No Update "${name}"`);
      updates.push(args[0]);
      return { outcome: 'canceled', goal: recordOf(execution) };
    },
  });
  const recordOf = (execution: FakeExecution) => (execution.args[0] as GoalControllerStart).state;
  const goals = createTemporalGoals({
    scope: 'scope',
    client: temporal.client,
    taskQueue: 'queue',
    definitionOf: async () => ({ revision: 'r1', maximumSteps: 1 }) as never,
  });
  /** The one controller each goal ID has, answering its record as a running one does. */
  const controllers = () => {
    const found = [...temporal.executions.values()].filter(
      ({ type }) => type === goalControllerWorkflowName,
    );
    for (const execution of found) {
      execution.queries.set(goalStateQuery, () => recordOf(execution));
    }
    return found;
  };
  return { temporal, goals, updates, controllers, recordOf };
}

describe('goals on Temporal', () => {
  it("names one goal by its ID whoever owns it: another owner's create is a conflict showing nothing", async () => {
    const { goals, controllers } = harness();

    expect(await goals.create(request())).toMatchObject({ outcome: 'created' });
    controllers();
    expect(await goals.create(request({ principal: 'bob' }))).toEqual({ outcome: 'conflict' });
    expect(controllers()).toHaveLength(1);
    // A trusted repeat that asks for something else sees the goal it conflicts with.
    expect(await goals.create(request({ principal: undefined, prompt: 'other' }))).toMatchObject({
      outcome: 'conflict',
      goal: { goalRunId: 'g', principal: 'alice' },
    });
    expect(await goals.get('g', { principal: 'bob' })).toBeUndefined();
  });

  it('reads a goal with no principal as the one goal its ID names, and cancels that goal', async () => {
    const { goals, controllers, updates } = harness();
    await goals.create(request());
    controllers();

    const read = await goals.get('g');
    expect(read).toMatchObject({ goalRunId: 'g', principal: 'alice' });
    expect(await goals.cancel('g', { principal: 'bob' })).toEqual({ outcome: 'not-found' });
    expect(await goals.cancel('g', { principal: 'alice', reason: 'enough' })).toMatchObject({
      outcome: 'canceled',
      goal: { goalRunId: 'g' },
    });
    // A trusted cancel names no caller, which the cancellation then records as Weft does.
    await goals.cancel('g');
    expect(updates).toEqual([{ principal: 'alice', reason: 'enough' }, {}]);
  });

  it('answers a stale revision for an ended goal before saying it is over, as Weft does', async () => {
    const { temporal, goals, controllers, recordOf } = harness();
    await goals.create(request());
    const [controller] = controllers();
    expect(controller).toBeDefined();
    const record = recordOf(controller!);
    temporal.complete(controller!.workflowId, {
      ...record,
      status: 'failed',
      terminalReason: 'attempt-run-failed',
      revision: record.revision + 1,
    } satisfies GoalState);

    expect(await goals.cancel('g', { expectedRevision: record.revision })).toMatchObject({
      outcome: 'stale-revision',
    });
    expect(await goals.cancel('g', { expectedRevision: record.revision + 1 })).toMatchObject({
      outcome: 'already-terminal',
    });
  });

  it("records the plugin a goal is for and the validator's configuration, timeout and determinism", async () => {
    const { goals, controllers, recordOf } = harness();

    const created = await goals.create(
      request({
        validator: { name: 'check', version: '1', configuration: { word: 'raw' } },
        validatorTimeoutMs: 50,
      }),
      { source: 'plugin-a', validatorConfiguration: { word: 'parsed' } },
    );

    expect(created).toMatchObject({ outcome: 'created', controller: { status: 'started' } });
    const [controller] = controllers();
    expect(recordOf(controller!)).toMatchObject({
      source: 'plugin-a',
      validatorConfiguration: { word: 'parsed' },
      validatorTimeoutMs: 50,
      status: 'pending',
    });
  });

  it('ends a goal that requires deterministic validation of a stochastic validator before any attempt', async () => {
    const { goals, controllers, recordOf } = harness();

    const created = await goals.create(request({ requireDeterministicValidation: true }), {
      validatorDeterminism: 'stochastic',
    });

    expect(created).toMatchObject({
      outcome: 'created',
      goal: { status: 'failed', terminalReason: 'unsupported-validation', attempts: [] },
      controller: { status: 'not-needed' },
    });
    // The controller holds the ended record, so it starts no attempt.
    expect(recordOf(controllers()[0]!)).toMatchObject({ status: 'failed' });
    expect(
      await goals.create(request({ goalRunId: 'h', requireDeterministicValidation: true }), {
        validatorDeterminism: 'deterministic',
      }),
    ).toMatchObject({ outcome: 'created', goal: { status: 'pending' } });
  });
});
