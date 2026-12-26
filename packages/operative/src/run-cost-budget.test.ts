/**
 * COR-1914 — a run's `costBudget`: it ends a run that has spent `perRunUsd` as `budget-exceeded`
 * with an error naming the limit, announces each `warnAt` fraction once, keeps counting across a
 * durable recovery, prices a step at the model it ran on, and is refused where it could not be
 * enforced.
 */
import { MemoryStorage, textValueStore } from '@lostgradient/storage';
import { createTool } from 'armorer';
import { createTestToolbox } from 'armorer/testing';
import { describe, expect, it } from 'bun:test';
import { Conversation, createConversationHistory } from 'conversationalist';
import { z } from 'zod';

import { HookRegistry } from '@lostgradient/lifecycle';
import { noToolCalls } from './conditions/predicates';
import type { RunCostBudget } from './cost-budget';
import { crossedThresholds, totalAccumulatedCost, validateRunCostBudget } from './cost-budget';
import { getModelPricing, providerModelPricingKey } from './cost-estimation';
import { createAgent } from './create-agent';
import { startDurableRunResult } from './durable/active-run-result-entrypoints';
import { createCheckpointStore } from './durable/checkpoint-store';
import { createRunEngine } from './durable/create-run-engine';
import { createRunWorkflow } from './durable/run-workflow';
import type { SteeringDesiredState } from './durable/types';
import { BudgetThresholdEvent } from './events';
import type { OperativeHookMap } from './hooks';
import { buildStepDeps, createRunState, executeLoop } from './loop';
import { ProviderContractError } from './providers/errors';
import { projectRunEvent } from './run-event-feed';
import { type EventDispatcher, runStep } from './run-step';
import type {
  GenerateResponse,
  RunOptions,
  RunOptionsBase,
  SteeringGate,
  TokenUsage,
} from './types';

const nextTool = createTool({
  name: 'next',
  description: 'continue to another step',
  input: z.object({}),
  execute: async () => 'ok',
});

/** One dollar per million tokens in, two out. */
const PRICING = {
  customPricing: {
    cheap: { promptCostPerMillionTokens: 1, completionCostPerMillionTokens: 2 },
    pricey: { promptCostPerMillionTokens: 10, completionCostPerMillionTokens: 20 },
  },
};
/** A request that costs $0.10 on `cheap`. */
const STEP_USAGE: TokenUsage = { prompt: 100_000, completion: 0, total: 100_000 };

/** A generate that asks for another step `steps - 1` times, then answers. */
function scripted(steps: number): RunOptions['generate'] {
  let call = 0;
  return async (): Promise<GenerateResponse> => {
    call += 1;
    const last = call >= steps;
    return {
      content: last ? 'done' : '',
      toolCalls: last ? [] : [{ name: 'next', arguments: {} }],
      usage: STEP_USAGE,
    };
  };
}

function recorder(): EventDispatcher & { events: Event[] } {
  const events: Event[] = [];
  return {
    events,
    dispatch(event) {
      events.push(event);
      return true;
    },
  };
}

function thresholds(events: readonly Event[]): Array<{ step: number | undefined; at: number }> {
  return events
    .filter((event): event is BudgetThresholdEvent => event instanceof BudgetThresholdEvent)
    .map((event) => ({ step: event.step, at: event.threshold }));
}

const BUDGET: RunCostBudget = { perRunUsd: 0.45, warnAt: [0.5, 0.9] };

/** An error's message, whatever the run result types the error as. */
function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function options(
  overrides: Partial<RunOptionsBase> = {},
  steered?: { readonly steering: SteeringGate; readonly runId: string },
): RunOptions {
  return {
    generate: scripted(8),
    toolbox: createTestToolbox([nextTool]),
    conversation: new Conversation(),
    stopWhen: noToolCalls(),
    costEstimation: { model: 'cheap', pricing: PRICING },
    costBudget: BUDGET,
    ...overrides,
    ...steered,
  } as RunOptions;
}

describe('a run over its cost budget', () => {
  it('finishes budget-exceeded with an error that names perRunUsd, on the step that spent it', async () => {
    const result = await executeLoop(options());

    expect(result.finishReason).toBe('budget-exceeded');
    // $0.10 a step against $0.45: the fifth step takes the run to $0.50.
    expect(result.steps).toHaveLength(5);
    expect(messageOf(result.error)).toContain('perRunUsd');
    expect(messageOf(result.error)).toContain('0.45');
    expect(result.costEstimate?.totalCost).toBeCloseTo(0.5, 10);
  });

  it('runs on to its own finish when it stays under the budget', async () => {
    const result = await executeLoop(options({ generate: scripted(3) }));

    expect(result.finishReason).toBe('stop-condition');
    expect(result.error).toBeUndefined();
  });

  it('has no limit without a costBudget', async () => {
    const result = await executeLoop(options({ costBudget: undefined, generate: scripted(8) }));
    expect(result.finishReason).toBe('stop-condition');
  });
});

describe('warnAt', () => {
  it('announces each fraction once, on the step that crossed it, and before the run ends', async () => {
    const events = recorder();
    await executeLoop(options(), events);

    // 0.5 of $0.45 is $0.225, passed by the third step ($0.30); 0.9 is $0.405, by the fifth ($0.50).
    expect(thresholds(events.events)).toEqual([
      { step: 2, at: 0.5 },
      { step: 4, at: 0.9 },
    ]);
    const names = events.events.map((event) => event.type);
    expect(names.lastIndexOf('budget.threshold')).toBeLessThan(names.lastIndexOf('run.error'));
  });

  it('announces several fractions that one step crossed together, lowest first', async () => {
    const events = recorder();
    await executeLoop(
      options({ costBudget: { perRunUsd: 0.5, warnAt: [0.15, 0.1, 0.05] }, generate: scripted(2) }),
      events,
    );
    expect(thresholds(events.events).map((entry) => entry.at)).toEqual([0.05, 0.1, 0.15]);
  });

  it('announces nothing when the budget lists none', async () => {
    const events = recorder();
    await executeLoop(options({ costBudget: { perRunUsd: 0.45 } }), events);
    expect(thresholds(events.events)).toEqual([]);
  });

  it('publishes on the run event feed with no request content', () => {
    const projected = projectRunEvent(
      new BudgetThresholdEvent(
        { threshold: 0.5, currentCost: 0.3, budget: 0.45, model: 'cheap' },
        2,
      ),
    );
    expect(projected).toEqual({
      kind: 'budget.threshold',
      payload: { step: 2, threshold: 0.5, currentCost: 0.3, budget: 0.45, model: 'cheap' },
    });
  });
});

describe('a recovered run', () => {
  function stepDeps(budget: RunCostBudget) {
    return buildStepDeps(options({ costBudget: budget, generate: scripted(1) }));
  }

  it('starts from the cost its cursor kept: a fraction it already crossed is not announced again', async () => {
    const events = recorder();
    const runState = createRunState();
    // What the cursor holds after three steps ($0.30), the 0.5 fraction ($0.225) already behind it.
    runState.totalUsage = { prompt: 300_000, completion: 0, total: 300_000 };
    runState.cost = { promptCost: 0.3, completionCost: 0, cacheWriteCost: 0, cacheReadCost: 0 };

    const outcome = await runStep(stepDeps(BUDGET), runState, new Conversation(), 3, events);

    // The fourth step takes it to $0.40: nothing crossed, so nothing is said.
    expect(thresholds(events.events)).toEqual([]);
    expect(outcome.kind).not.toBe('error');
    expect(totalAccumulatedCost(runState.cost)).toBeCloseTo(0.4, 10);
  });

  it('announces the fraction the first step after the recovery crosses', async () => {
    const events = recorder();
    const runState = createRunState();
    runState.totalUsage = { prompt: 300_000, completion: 0, total: 300_000 };
    runState.cost = { promptCost: 0.3, completionCost: 0, cacheWriteCost: 0, cacheReadCost: 0 };

    await runStep(
      stepDeps({ perRunUsd: 0.45, warnAt: [0.5, 0.8] }),
      runState,
      new Conversation(),
      3,
      events,
    );
    expect(thresholds(events.events)).toEqual([{ step: 3, at: 0.8 }]);
  });

  it('does not lose the spend before the recovery: it ends on the first step that passes the budget', async () => {
    const runState = createRunState();
    runState.totalUsage = { prompt: 400_000, completion: 0, total: 400_000 };
    runState.cost = { promptCost: 0.4, completionCost: 0, cacheWriteCost: 0, cacheReadCost: 0 };

    const outcome = await runStep(stepDeps(BUDGET), runState, new Conversation(), 4, recorder());

    expect(outcome.kind).toBe('error');
    if (outcome.kind !== 'error') return;
    expect(messageOf(outcome.error)).toContain('perRunUsd');
  });

  it('is enforced on a durable run, whose cursor keeps the cost', async () => {
    const storage = new MemoryStorage();
    const checkpointStore = createCheckpointStore(
      textValueStore(storage, { disposeUnderlyingStorage: false }),
    );
    const { engine } = await createRunEngine({
      storage,
      runWorkflow: createRunWorkflow(checkpointStore),
      recover: false,
    });
    try {
      const result = await startDurableRunResult(
        { engine, checkpointStore },
        {
          runId: 'budgeted',
          sessionId: 'budgeted',
          options: options({ conversation: createConversationHistory() }),
          prompt: 'go',
        },
      );

      expect(result.finishReason).toBe('budget-exceeded');
      expect(messageOf(result.error)).toContain('perRunUsd');
      const checkpoint = await checkpointStore.loadCheckpoint('budgeted');
      expect(totalAccumulatedCost(checkpoint.cursor.cost)).toBeCloseTo(0.5, 10);
    } finally {
      engine[Symbol.dispose]();
    }
  });
});

describe('a step on a switched model', () => {
  function gate(model: string | undefined): SteeringGate {
    const state: SteeringDesiredState = { paused: false, configVersion: 1, model };
    return {
      sessionId: 'session',
      getDesiredState: () => state,
      awaitResume: async () => {},
    };
  }

  it('is priced at that model’s rate, so the budget counts what was spent', async () => {
    // $0.10 a step on `cheap` and $1.00 on `pricey`: one pricey step passes a $0.45 budget.
    const result = await executeLoop(options({}, { steering: gate('pricey'), runId: 'run-1' }));
    expect(result.finishReason).toBe('budget-exceeded');
    expect(result.steps).toHaveLength(1);
    expect(result.costEstimate?.totalCost).toBeCloseTo(1, 10);
  });

  it('stops the run before the step when the switched model has no price (COR-1921)', async () => {
    let asked = 0;
    const generate: RunOptions['generate'] = async (...input) => {
      asked += 1;
      return scripted(8)(...input);
    };
    const result = await executeLoop(
      options({ generate }, { steering: gate('unpriced'), runId: 'run-1' }),
    );
    expect(result.finishReason).toBe('budget-exceeded');
    expect(messageOf(result.error)).toContain('unpriced');
    expect(messageOf(result.error)).toContain('perRunUsd');
    // The model was never asked, so nothing was spent at another model's rate.
    expect(asked).toBe(0);
    expect(result.steps).toHaveLength(0);
  });

  it('stops a run that is switched to an unpriced model after its first steps', async () => {
    let switched = false;
    const steering: SteeringGate = {
      sessionId: 'session',
      getDesiredState: () => ({
        paused: false,
        configVersion: 1,
        ...(switched ? { model: 'unpriced' } : {}),
      }),
      awaitResume: async () => {},
    };
    const generate: RunOptions['generate'] = async (...input) => {
      switched = true;
      return scripted(8)(...input);
    };
    const result = await executeLoop(options({ generate }, { steering, runId: 'run-1' }));
    expect(result.finishReason).toBe('budget-exceeded');
    expect(result.steps).toHaveLength(1);
    expect(messageOf(result.error)).toContain('unpriced');
  });

  it('judges the provider a switch names: its own price runs, and a provider with none stops the run (COR-1921)', async () => {
    const pricing = {
      customPricing: {
        cheap: PRICING.customPricing.cheap,
        // Two providers serve `dual`: the bare name is the first one's, which has no price.
        dual: null,
        [providerModelPricingKey('bad', 'dual')]: null,
        [providerModelPricingKey('good', 'dual')]: PRICING.customPricing.pricey,
      },
    };
    const switchedTo = (modelProvider: string | undefined): SteeringGate => ({
      sessionId: 'session',
      getDesiredState: () => ({ paused: false, configVersion: 1, model: 'dual', modelProvider }),
      awaitResume: async () => {},
    });
    const run = (modelProvider: string | undefined) =>
      executeLoop(
        options(
          { costEstimation: { model: 'cheap', pricing } },
          { steering: switchedTo(modelProvider), runId: 'run-1' },
        ),
      );

    const good = await run('good');
    expect(good.finishReason).toBe('budget-exceeded');
    expect(good.steps).toHaveLength(1);
    expect(good.costEstimate?.totalCost).toBeCloseTo(1, 10);

    for (const provider of ['bad', undefined]) {
      const stopped = await run(provider);
      expect(stopped.finishReason).toBe('budget-exceeded');
      expect(stopped.steps).toHaveLength(0);
      expect(messageOf(stopped.error)).toContain('dual');
    }
  });

  it('counts a step on an unpriced switched model as unknown, never at the agent’s model rate', async () => {
    // Without a budget nothing stops the run on the unpriced model, and a run that only ever used it
    // has no cost to report: it is not free, and it did not cost what `cheap` charges.
    const onlyUnpriced = await executeLoop(
      options(
        { generate: scripted(3), costBudget: undefined },
        { steering: gate('unpriced'), runId: 'run-1' },
      ),
    );
    expect(onlyUnpriced.finishReason).toBe('stop-condition');
    expect(onlyUnpriced.costEstimate).toBeUndefined();

    // A run that used a priced model first keeps what that cost and adds nothing for the unpriced steps.
    let switched = false;
    const scriptedSteps = scripted(4);
    let calls = 0;
    const generate: RunOptions['generate'] = async (...args) => {
      calls += 1;
      // The session is switched after the second request, so the third and fourth are unpriced.
      if (calls >= 2) switched = true;
      return scriptedSteps(...args);
    };
    const mixed = await executeLoop(
      options(
        { generate, costBudget: undefined },
        {
          steering: {
            sessionId: 'session',
            getDesiredState: () => ({
              paused: false,
              configVersion: 1,
              model: switched ? 'unpriced' : 'pricey',
            }),
            awaitResume: async () => {},
          },
          runId: 'run-2',
        },
      ),
    );
    expect(mixed.finishReason).toBe('stop-condition');
    // Two steps ran on `pricey` ($1.00 a step), two on the unpriced model: only the first two count.
    expect(mixed.costEstimate?.totalCost).toBeCloseTo(2, 10);
  });

  it('keeps an unpriced run unknown through a durable cursor: no cost, never $0 or the agent’s rate', async () => {
    const storage = new MemoryStorage();
    const checkpointStore = createCheckpointStore(
      textValueStore(storage, { disposeUnderlyingStorage: false }),
    );
    const { engine } = await createRunEngine({
      storage,
      runWorkflow: createRunWorkflow(checkpointStore),
      recover: false,
    });
    try {
      const result = await startDurableRunResult(
        { engine, checkpointStore },
        {
          runId: 'unpriced-durable',
          sessionId: 'unpriced-durable',
          options: options(
            {
              conversation: createConversationHistory(),
              generate: scripted(3),
              costBudget: undefined,
            },
            { steering: gate('unpriced'), runId: 'unpriced-durable' },
          ),
          prompt: 'go',
        },
      );

      expect(result.finishReason).toBe('stop-condition');
      expect(result.costEstimate).toBeUndefined();
      // The cursor holds nothing known and says so, so a recovery does not price the run's tokens
      // at the agent's model.
      const checkpoint = await checkpointStore.loadCheckpoint('unpriced-durable');
      expect(totalAccumulatedCost(checkpoint.cursor.cost)).toBe(0);
      expect(checkpoint.cursor.cost?.unpriced).toBe(true);
    } finally {
      engine[Symbol.dispose]();
    }
  });

  it('prices a switched model it knows, and lets a run on an unpriced one finish without a budget', async () => {
    const priced = await executeLoop(
      options(
        { generate: scripted(2), costBudget: undefined },
        { steering: gate('pricey'), runId: 'run-1' },
      ),
    );
    expect(priced.finishReason).toBe('stop-condition');
    expect(priced.costEstimate?.totalCost).toBeCloseTo(2, 10);

    const unbudgeted = await executeLoop(
      options(
        { generate: scripted(8), costBudget: undefined },
        { steering: gate('unpriced'), runId: 'run-1' },
      ),
    );
    expect(unbudgeted.finishReason).toBe('stop-condition');
    expect(unbudgeted.steps).toHaveLength(8);
  });
});

describe('spend a step folds in before it finishes', () => {
  /** A generate whose every response is billed and then refused, so the step has no answer. */
  const billedAndRefused: RunOptions['generate'] = async () => {
    throw new ProviderContractError({
      provider: 'test',
      reason: 'unlisted-block',
      blockType: 'mystery',
      partIndex: 0,
      usage: STEP_USAGE,
    });
  };

  function skipping(): HookRegistry<OperativeHookMap> {
    const hooks = new HookRegistry<OperativeHookMap>();
    hooks.on('onError', async () => 'skip');
    return hooks;
  }

  it('counts a billed response an onError hook skipped: it warns, then ends the run on the limit', async () => {
    const events = recorder();
    const result = await executeLoop(
      options({ generate: billedAndRefused, hooks: skipping() }),
      events,
    );

    expect(result.finishReason).toBe('budget-exceeded');
    expect(messageOf(result.error)).toContain('perRunUsd');
    // $0.10 a skipped step against $0.45: the fifth takes it to $0.50. 0.5 of $0.45 is passed by
    // the third ($0.30) and 0.9 by the fifth, though no step ever finished.
    expect(thresholds(events.events)).toEqual([
      { step: 2, at: 0.5 },
      { step: 4, at: 0.9 },
    ]);
  });

  it('prices a billed response at the model the step ran on', async () => {
    const result = await executeLoop(
      options(
        { generate: billedAndRefused, hooks: skipping() },
        {
          steering: {
            sessionId: 'session',
            getDesiredState: () => ({ paused: false, configVersion: 1, model: 'pricey' }),
            awaitResume: async () => {},
          },
          runId: 'run-1',
        },
      ),
    );

    // $1.00 at `pricey`'s rate, not $0.10 at `cheap`'s: one skipped step passes the budget.
    expect(result.finishReason).toBe('budget-exceeded');
    expect(result.costEstimate?.totalCost).toBeCloseTo(1, 10);
  });
});

describe('spend that cannot be counted against the budget', () => {
  const absent = { model: 'absent', pricing: PRICING };

  it('stops the run at a call on a model with no price', async () => {
    const result = await executeLoop(options({ costEstimation: absent }));

    expect(result.finishReason).toBe('budget-exceeded');
    expect(result.steps).toHaveLength(1);
    expect(messageOf(result.error)).toContain('cannot be counted');
    expect(messageOf(result.error)).toContain('perRunUsd');
  });

  it('runs on without a costBudget', async () => {
    const result = await executeLoop(
      options({ costBudget: undefined, costEstimation: absent, generate: scripted(3) }),
    );

    expect(result.finishReason).toBe('stop-condition');
  });

  // Only a missing price stops a run: the budget counts what a priced model's calls say.
  it.each([
    ['no usage', undefined],
    ['no completion count', { prompt: 1, completion: 0, total: 1, unstated: ['completion'] }],
  ] as const)('runs on past a priced response with %s', async (_name, usage) => {
    const result = await executeLoop(
      options({
        generate: async () => ({
          content: 'done',
          toolCalls: [],
          ...(usage === undefined ? {} : { usage: { ...usage, unstated: [...usage.unstated] } }),
        }),
      }),
    );

    expect(result.finishReason).toBe('stop-condition');
    expect(result.accounting?.costIncomplete).toBe(true);
  });

  // The provider the switch names decides the price, though the bare name has none.
  it.each([
    ['with usage', STEP_USAGE],
    ['without usage', undefined],
  ])('runs a switch to the provider that has a price, %s', async (_name, usage) => {
    const customPricing = {
      ...PRICING.customPricing,
      twin: null,
      [providerModelPricingKey('priced-provider', 'twin')]: PRICING.customPricing.cheap,
    };
    const result = await executeLoop(
      options(
        {
          costEstimation: { model: 'cheap', pricing: { customPricing } },
          generate: async () => ({
            content: 'done',
            toolCalls: [],
            ...(usage === undefined ? {} : { usage }),
          }),
        },
        {
          runId: 'run',
          steering: {
            sessionId: 'session',
            getDesiredState: () => ({
              paused: false,
              configVersion: 1,
              model: 'twin',
              modelProvider: 'priced-provider',
            }),
            awaitResume: async () => {},
          },
        },
      ),
    );

    expect(result.finishReason).toBe('stop-condition');
    expect(result.costEstimate?.totalCost).toBe(usage === undefined ? undefined : 0.1);
  });
});

describe('a model set to null in customPricing', () => {
  it('has no price, even beside models the same table prices (COR-1921)', () => {
    const customPricing = { priced: PRICING.customPricing.cheap, unpriced: null };
    expect(getModelPricing('priced', { customPricing })).toBe(PRICING.customPricing.cheap);
    expect(getModelPricing('unpriced', { customPricing })).toBeUndefined();
    expect(getModelPricing('absent', { customPricing })).toBeUndefined();
  });

  it('is unpriced when no pricing is given: Operative holds no price of its own', () => {
    expect(getModelPricing('priced')).toBeUndefined();
  });
});

describe('what a budget needs', () => {
  const generate = scripted(1);

  it('createAgent refuses a budget with no costEstimation', () => {
    expect(() => createAgent({ generate, costBudget: BUDGET })).toThrow('costEstimation');
  });

  it('createAgent refuses a budget whose model has no price', () => {
    expect(() =>
      createAgent({ generate, costBudget: BUDGET, costEstimation: { model: 'no-such-model' } }),
    ).toThrow('costEstimation');
  });

  it('createAgent accepts a budget with a priced model', () => {
    expect(() =>
      createAgent({
        generate,
        costBudget: BUDGET,
        costEstimation: { model: 'cheap', pricing: PRICING },
      }),
    ).not.toThrow();
  });

  it('createAgent refuses a budget that is not a positive amount or a fraction list', () => {
    const costEstimation = { model: 'cheap', pricing: PRICING };
    for (const costBudget of [
      { perRunUsd: 0 },
      { perRunUsd: -1 },
      { perRunUsd: Number.NaN },
      { perRunUsd: Number.POSITIVE_INFINITY },
      { perRunUsd: 1, warnAt: [0] },
      { perRunUsd: 1, warnAt: [1] },
      { perRunUsd: 1, warnAt: [1.5] },
      { perRunUsd: 1, warnAt: Array.from({ length: 11 }, (_, index) => (index + 1) / 20) },
    ]) {
      expect(() => createAgent({ generate, costBudget, costEstimation })).toThrow('costBudget');
    }
  });
});

describe('crossedThresholds and validateRunCostBudget', () => {
  it('crosses a fraction in exactly one step’s range, and the budget itself is not a fraction', () => {
    const budget = { perRunUsd: 10, warnAt: [0.25, 0.5] };
    expect(crossedThresholds(budget, 0, 2)).toEqual([]);
    expect(crossedThresholds(budget, 2, 2.5)).toEqual([0.25]);
    expect(crossedThresholds(budget, 2.5, 5)).toEqual([0.5]);
    expect(crossedThresholds(budget, 5, 9)).toEqual([]);
    expect(crossedThresholds({ perRunUsd: 10 }, 0, 9)).toEqual([]);
    // A fraction listed twice is announced once.
    expect(crossedThresholds({ perRunUsd: 10, warnAt: [0.5, 0.5] }, 0, 9)).toEqual([0.5]);
  });

  it('accepts a good budget', () => {
    expect(validateRunCostBudget({ perRunUsd: 0.01, warnAt: [0.5, 0.9] })).toBeUndefined();
    expect(validateRunCostBudget({ perRunUsd: 1 })).toBeUndefined();
  });
});
