import { createManualRuntimeServices } from '@lostgradient/lifecycle';
import { MemoryStorage, textValueStore } from '@lostgradient/storage';
import { describe, expect, it } from 'bun:test';
import { z } from 'zod';

import { rejectionOf } from '@lostgradient/testing/promise-outcome';

import { routeEngineGoals } from './engine-goals';
import { createGoalState, type GoalState } from './goal-state';
import { createGoalStore } from './goal-store';
import type { BureauGoalRequest, BureauGoals } from './goal-types';
import type { GoalValidatorCatalog } from './goal-validator-catalog';
import { createGoalValidatorCatalog } from './goal-validator-catalog';
import { createBureauGoals, createGoalForPlugin } from './goals';
import { dependencies, NOW, scriptedEngine } from './testing/goal-control-fixtures.test-support';
import type { AgentExecutionGoals } from './weft-execution-driver';

const goal = (goalRunId: string, createdAt: string) => ({ goalRunId, createdAt }) as GoalState;

/**
 * A catalog holding `check@1`, a stochastic validator with no configuration, and `configured@1`,
 * a deterministic one whose configuration names a threshold that defaults to one.
 */
const catalog: Pick<GoalValidatorCatalog, 'resolve'> = {
  resolve: (identity) => {
    const name = String(identity.name);
    const version = String(identity.version);
    const requested = { name, version };
    if (name !== 'check' && name !== 'configured') {
      return { ok: false, reason: 'missing', requested, availableVersions: [] };
    }
    if (version !== '1') {
      return { ok: false, reason: 'version-mismatch', requested, availableVersions: ['1'] };
    }
    const configured = name === 'configured';
    return {
      ok: true,
      entry: {
        identity: requested,
        validator: {
          identity: requested,
          ...(configured
            ? { configuration: z.object({ threshold: z.number().default(1) }).strict() }
            : {}),
        },
        descriptor: { determinism: configured ? 'deterministic' : 'stochastic' },
        source: { kind: 'host' },
      },
    } as never;
  },
};

/** Goal services that record each call and hold, on the engine, only goals named `engine-*`. */
function services(calls: string[], created: unknown[][] = []) {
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
        : async (...args: unknown[]) => {
            const [goalRunId] = args;
            calls.push(`engine.${String(property)}`);
            if (property === 'create') created.push(args);
            if (property === 'list') return [goal('engine-a', '2026-01-01T00:00:00Z')];
            if (property === 'get' && typeof goalRunId === 'string') {
              return goalRunId.startsWith('engine-')
                ? { ...goal(goalRunId, '2026-01-01T00:00:00Z'), status: 'running' }
                : undefined;
            }
            return { outcome: 'created' };
          },
  });
  return routeEngineGoals(weft, engine, { catalog });
}

const request = (version: string, goalRunId = 'new', name = 'check') =>
  ({ goalRunId, validator: { name, version } }) as BureauGoalRequest;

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
    expect(calls).not.toContain('engine.create');
    expect(await goals.create(request('1'))).toEqual({ outcome: 'created' } as never);
    expect(calls.filter((call) => call.startsWith('engine.'))).toEqual(['engine.create']);
  });

  it("parses a validator's configuration by the catalog's schema and names its determinism, as Weft does", async () => {
    const created: unknown[][] = [];
    const goals = services([], created);

    expect(
      await goals.create({
        ...request('1', 'new', 'configured'),
        validator: { name: 'configured', version: '1', configuration: { threshold: 'high' } },
      }),
    ).toMatchObject({ outcome: 'rejected', code: 'invalid-configuration' });
    expect(created).toEqual([]);

    await goals.create({
      ...request('1', 'new', 'configured'),
      validator: { name: 'configured', version: '1', configuration: {} },
    });
    await goals.create(request('1'));
    expect(created.map(([, options]) => options)).toEqual([
      { validatorConfiguration: { threshold: 1 }, validatorDeterminism: 'deterministic' },
      { validatorDeterminism: 'stochastic' },
    ]);
  });

  it("creates a plugin's goal on the engine under the plugin's name", async () => {
    const created: unknown[][] = [];
    const goals = services([], created);

    await createGoalForPlugin(goals, request('1'), 'plugin-a');

    expect(created.map(([, options]) => options)).toEqual([
      { source: 'plugin-a', validatorDeterminism: 'stochastic' },
    ]);
  });

  it('lets the engine answer for a goal it already holds whatever the catalog holds now', async () => {
    const calls: string[] = [];
    const created: unknown[][] = [];
    const goals = services(calls, created);

    await goals.create(request('2', 'engine-a'));
    // A configuration the catalog no longer parses is compared as supplied, as Weft compares it.
    await goals.create({
      ...request('1', 'engine-a', 'configured'),
      validator: { name: 'configured', version: '1', configuration: { threshold: 'high' } },
    });
    expect(calls).toEqual(['weft.get', 'engine.create', 'weft.get', 'engine.create']);
    expect(created.map(([, options]) => options)).toEqual([
      {},
      { validatorConfiguration: { threshold: 'high' } },
    ]);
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

  it('leaves a goal ID Weft holds to Weft: creating it again starts nothing on the engine', async () => {
    const store = createGoalStore(textValueStore(new MemoryStorage()));
    await store.create(
      createGoalState({
        goalRunId: 'g',
        identity: { name: 'goal', version: '1' },
        objective: { agentName: 'worker', prompt: 'work' },
        validator: { name: 'check', version: '1' },
        conversationPolicy: { kind: 'continue' },
        bounds: { maximumAttempts: 2, maximumTotalSteps: 10 },
        now: NOW,
      }),
    );
    await store.applyTransition({
      goalRunId: 'g',
      seq: 1,
      transitionId: 'g:t1',
      to: 'failed',
      at: NOW,
      cause: 'fail: unsupported-validation',
      terminalReason: 'unsupported-validation',
    });
    const { engine: weftEngine } = scriptedEngine({ workflows: {} });
    const weft = createBureauGoals({
      ...dependencies(store, weftEngine).control,
      runtime: createManualRuntimeServices(),
      resolveFreshAttemptSource: undefined,
      planAgent: () => ({ durable: true, agentVersion: '1' }),
      catalog: createGoalValidatorCatalog([]),
    });
    const calls: string[] = [];
    const engine: AgentExecutionGoals = {
      holds: async () => false,
      create: async () => {
        calls.push('engine.create');
        return { outcome: 'created' } as never;
      },
      get: async () => undefined,
      list: async () => [],
      active: async () => undefined,
      cancel: async () => {
        calls.push('engine.cancel');
        return { outcome: 'not-found' };
      },
    };
    const goals = routeEngineGoals(
      { ...weft, events: async () => ({}) as never, subscribeEvents: () => ({}) as never },
      engine,
      { catalog },
    );

    const created = await goals.create({
      goalRunId: 'g',
      identity: { name: 'goal', version: '1' },
      agentName: 'worker',
      prompt: 'something else',
      validator: { name: 'check', version: '1' },
      bounds: { maximumAttempts: 2, maximumTotalSteps: 10 },
    } as BureauGoalRequest);

    expect(created).toMatchObject({ outcome: 'conflict', goal: { goalRunId: 'g' } });
    expect(await goals.get('g')).toMatchObject({ goalRunId: 'g', status: 'failed' });
    expect(await goals.cancel('g')).toMatchObject({ outcome: 'already-terminal' });
    expect(await goals.close('g')).toMatchObject({ outcome: 'closed' });
    expect(calls).toEqual([]);
  });
});
