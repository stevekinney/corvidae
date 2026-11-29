/**
 * COR-2859 — a provider can report what a request cost (`TokenUsage.reportedCost`, US dollars). A
 * costed run counts that amount in place of the estimate for that request: in the accumulator, the
 * run total, the `costEstimate`, the cost limits and the usage event.
 */
import { TypedEventTarget } from '@lostgradient/lifecycle';
import { createTool } from 'armorer';
import { createTestToolbox } from 'armorer/testing';
import { describe, expect, it } from 'bun:test';
import { Conversation } from 'conversationalist';
import { z } from 'zod';

import { noToolCalls } from './conditions/predicates';
import { totalAccumulatedCost } from './cost-budget';
import { createCostBudgetMonitor } from './cost-budget-monitor';
import { type AccumulatedCost, estimateCost, reportedAccumulatedCost } from './cost-estimation';
import { UsageAccumulatedEvent } from './events';
import { createRunState, executeLoop } from './loop';
import { computeCostEstimate } from './run-lifecycle';
import { accumulateUsage } from './run-step-support';
import { withEnhancedStreaming } from './streaming/enhanced-streaming';
import type { StreamCustomEvent, StreamEventMap } from './streaming/types';
import type { GenerateResponse, RunOptions, StreamingGenerateFunction, TokenUsage } from './types';

/** One dollar per million tokens in, two out. */
const pricing = {
  customPricing: {
    cheap: { promptCostPerMillionTokens: 1, completionCostPerMillionTokens: 2 },
  },
};
const costEstimation = { model: 'cheap', pricing };

/** Costs $0.10 on `cheap` when estimated. */
const USAGE: TokenUsage = { prompt: 100_000, completion: 0, total: 100_000 };
const reporting = (reportedCost: number): TokenUsage => ({ ...USAGE, reportedCost });

const nextTool = createTool({
  name: 'next',
  description: 'continue to another step',
  input: z.object({}),
  execute: async () => 'ok',
});

function scripted(usages: TokenUsage[]): RunOptions['generate'] {
  let call = 0;
  return async (): Promise<GenerateResponse> => {
    const usage = usages[call++]!;
    const last = call === usages.length;
    return {
      content: last ? 'done' : '',
      toolCalls: last ? [] : [{ name: 'next', arguments: {} }],
      usage,
    };
  };
}

function bucketOf(cost: AccumulatedCost | undefined): number[] {
  return [
    cost?.promptCost ?? Number.NaN,
    cost?.completionCost ?? Number.NaN,
    cost?.cacheWriteCost ?? Number.NaN,
    cost?.cacheReadCost ?? Number.NaN,
  ];
}

describe('accumulating a reported cost', () => {
  it('AC3: adds exactly the reported amount and nothing to the estimated buckets', () => {
    const runState = createRunState();
    accumulateUsage(runState, undefined, 0, reporting(0.004), costEstimation);
    accumulateUsage(runState, undefined, 1, reporting(0.006), costEstimation);

    expect(runState.cost?.reportedCost).toBeCloseTo(0.01, 12);
    expect(bucketOf(runState.cost)).toEqual([0, 0, 0, 0]);
    expect(runState.cost?.unpriced).toBeUndefined();
  });

  it('AC3: counts a report from a switched model with no price, and does not mark the run unpriced', () => {
    const runState = createRunState();
    const steered = { model: 'unpriced-model' } as never;
    accumulateUsage(runState, undefined, 0, reporting(0.02), costEstimation, steered);

    expect(runState.cost?.reportedCost).toBe(0.02);
    expect(runState.cost?.unpriced).toBeUndefined();
    expect(bucketOf(runState.cost)).toEqual([0, 0, 0, 0]);
  });

  it('AC4: prices a request without a report exactly as before, and mixes with a reported one', () => {
    const runState = createRunState();
    accumulateUsage(runState, undefined, 0, USAGE, costEstimation);
    expect(runState.cost?.reportedCost).toBeUndefined();
    expect(Object.hasOwn(runState.cost ?? {}, 'reportedCost')).toBe(false);
    expect(runState.cost?.promptCost).toBeCloseTo(0.1, 12);

    accumulateUsage(runState, undefined, 1, reporting(0.03), costEstimation);
    accumulateUsage(runState, undefined, 2, USAGE, costEstimation);
    expect(runState.cost?.promptCost).toBeCloseTo(0.2, 12);
    expect(runState.cost?.reportedCost).toBe(0.03);
    expect(totalAccumulatedCost(runState.cost)).toBeCloseTo(0.23, 12);
  });

  it('keeps a reported amount when a later request is unpriced', () => {
    const runState = createRunState();
    const steered = { model: 'unpriced-model' } as never;
    accumulateUsage(runState, undefined, 0, reporting(0.02), costEstimation);
    accumulateUsage(runState, undefined, 1, USAGE, costEstimation, steered);

    expect(runState.cost?.reportedCost).toBe(0.02);
    expect(runState.cost?.unpriced).toBe(true);
    expect(reportedAccumulatedCost(runState.cost)).toBeDefined();
  });

  it('AC7: sums the reported amounts on the run total, only once a step reports one', () => {
    const runState = createRunState();
    const events: UsageAccumulatedEvent[] = [];
    const emitter = {
      dispatch(event: unknown) {
        if (event instanceof UsageAccumulatedEvent) events.push(event);
        return true;
      },
    };
    accumulateUsage(runState, emitter as never, 0, USAGE, costEstimation);
    expect(Object.hasOwn(runState.totalUsage, 'reportedCost')).toBe(false);

    accumulateUsage(runState, emitter as never, 1, reporting(0.004), costEstimation);
    accumulateUsage(runState, emitter as never, 2, reporting(0.006), costEstimation);

    expect(runState.totalUsage.reportedCost).toBeCloseTo(0.01, 12);
    expect(events[0]?.totalUsage.reportedCost).toBeUndefined();
    expect(events[2]?.totalUsage.reportedCost).toBeCloseTo(0.01, 12);
    expect(events[2]?.stepUsage?.reportedCost).toBe(0.006);
    expect(events[2]?.totalCost).toBeCloseTo(0.1 + 0.01, 12);
  });

  it('AC7: a run without costEstimation sums the reported amount but accumulates no cost', () => {
    const runState = createRunState();
    accumulateUsage(runState, undefined, 0, reporting(0.02), undefined);
    expect(runState.totalUsage.reportedCost).toBe(0.02);
    expect(runState.cost).toBeUndefined();
  });
});

describe('totals of a reported cost', () => {
  it('AC5: totalAccumulatedCost and the known amount include the bucket', () => {
    const cost: AccumulatedCost = {
      promptCost: 0.1,
      completionCost: 0.2,
      cacheWriteCost: 0,
      cacheReadCost: 0,
      reportedCost: 0.05,
    };
    expect(totalAccumulatedCost(cost)).toBeCloseTo(0.35, 12);
    expect(reportedAccumulatedCost({ ...cost, unpriced: true })).toBeDefined();
    const reportedOnly: AccumulatedCost = {
      promptCost: 0,
      completionCost: 0,
      cacheWriteCost: 0,
      cacheReadCost: 0,
      reportedCost: 0.05,
      unpriced: true,
    };
    expect(reportedAccumulatedCost(reportedOnly)).toBe(reportedOnly);
    expect(reportedAccumulatedCost({ ...reportedOnly, reportedCost: undefined })).toBeUndefined();
  });

  it('AC5: costEstimate carries the component only when the bucket is present', async () => {
    const reported = await executeLoop({
      generate: scripted([reporting(0.004), reporting(0.006)]),
      toolbox: createTestToolbox([nextTool]),
      conversation: new Conversation(),
      stopWhen: noToolCalls(),
      costEstimation,
    });
    expect(reported.costEstimate?.reportedCost).toBeCloseTo(0.01, 12);
    expect(reported.costEstimate?.totalCost).toBeCloseTo(0.01, 12);
    expect(reported.costEstimate?.promptCost).toBe(0);
    expect(reported.usage.reportedCost).toBeCloseTo(0.01, 12);

    const estimated = await executeLoop({
      generate: scripted([USAGE]),
      toolbox: createTestToolbox([]),
      conversation: new Conversation(),
      stopWhen: noToolCalls(),
      costEstimation,
    });
    expect(estimated.costEstimate?.totalCost).toBeCloseTo(0.1, 12);
    expect(Object.hasOwn(estimated.costEstimate ?? {}, 'reportedCost')).toBe(false);
  });

  it('AC5: an unpriced run model with a reported amount still has an estimate; with none it has none', () => {
    const unpriced = { model: 'unpriced-model', pricing };
    const runState = createRunState();
    accumulateUsage(runState, undefined, 0, reporting(0.02), unpriced);
    const estimate = computeCostEstimate(runState.totalUsage, unpriced, runState.cost);
    expect(estimate?.totalCost).toBe(0.02);
    expect(estimate?.reportedCost).toBe(0.02);

    const none = createRunState();
    accumulateUsage(none, undefined, 0, USAGE, unpriced);
    expect(computeCostEstimate(none.totalUsage, unpriced, none.cost)).toBeUndefined();
    expect(computeCostEstimate(USAGE, unpriced, undefined)).toBeUndefined();
  });
});

describe('cost limits count a reported cost', () => {
  it('AC6: the cost budget monitor stops after the second of two $0.01 requests at a $0.015 limit', () => {
    const monitor = createCostBudgetMonitor({ budget: 0.015, model: 'cheap', pricing });
    const context = (usage: TokenUsage) => ({ usage }) as never;
    expect(monitor.stopCondition(context(reporting(0.01)))).toBe(false);
    expect(monitor.stopCondition(context(reporting(0.01)))).toBe(true);
    expect(monitor.currentCost).toBeCloseTo(0.02, 12);
  });

  it('AC6: a run with a per-run cost limit stops at the limit after the second request', async () => {
    const result = await executeLoop({
      generate: scripted([reporting(0.01), reporting(0.01), reporting(0.01)]),
      toolbox: createTestToolbox([nextTool]),
      conversation: new Conversation(),
      stopWhen: noToolCalls(),
      costEstimation,
      costBudget: { perRunUsd: 0.015 },
    } as RunOptions);
    expect(result.finishReason).toBe('budget-exceeded');
    expect(result.steps).toHaveLength(2);
    expect(result.costEstimate?.totalCost).toBeCloseTo(0.02, 12);
  });
});

describe('resuming from a checkpoint written before reported costs', () => {
  /** A cursor as an earlier build stored it: no `reportedCost` on the usage or the accumulator. */
  const stored = JSON.parse(
    '{"totalUsage":{"prompt":150000,"completion":4000,"total":154000},' +
      '"cost":{"promptCost":0.15,"completionCost":0.008,"cacheWriteCost":0,"cacheReadCost":0}}',
  ) as { totalUsage: TokenUsage; cost: AccumulatedCost };

  it('AC8: keeps the same accumulated cost and costEstimate', () => {
    const runState = createRunState();
    runState.totalUsage = { ...stored.totalUsage };
    runState.cost = { ...stored.cost };

    const before = computeCostEstimate(runState.totalUsage, costEstimation, runState.cost);
    expect(before?.totalCost).toBeCloseTo(0.158, 12);
    expect(Object.hasOwn(before ?? {}, 'reportedCost')).toBe(false);

    accumulateUsage(runState, undefined, 5, USAGE, costEstimation);
    const after = computeCostEstimate(runState.totalUsage, costEstimation, runState.cost);
    expect(after?.totalCost).toBeCloseTo(
      0.158 + estimateCost(USAGE, 'cheap', pricing).totalCost,
      12,
    );
    expect(Object.hasOwn(runState.cost ?? {}, 'reportedCost')).toBe(false);
    expect(Object.hasOwn(runState.totalUsage, 'reportedCost')).toBe(false);
  });
});

describe('a streamed step', () => {
  it('AC9: a scripted streaming provider that reports a cost reaches the bucket', async () => {
    const eventTarget = new TypedEventTarget<StreamEventMap>();
    const streamed: TokenUsage[] = [];
    eventTarget.addEventListener(
      'stream:complete',
      (event: StreamCustomEvent<'stream:complete'>) => {
        const usage = event.detail.state.usage;
        if (usage) streamed.push(usage);
      },
    );
    const streaming: StreamingGenerateFunction = async ({ streaming: handle }) => {
      handle.update('do');
      handle.update('done');
      return { content: 'done', toolCalls: [], usage: reporting(0.007) };
    };

    const result = await executeLoop({
      generate: withEnhancedStreaming(streaming, { eventTarget }),
      toolbox: createTestToolbox([]),
      conversation: new Conversation(),
      stopWhen: noToolCalls(),
      costEstimation,
    });

    expect(streamed[0]?.reportedCost).toBe(0.007);
    expect(result.costEstimate?.reportedCost).toBe(0.007);
    expect(result.costEstimate?.totalCost).toBe(0.007);
    expect(result.costEstimate?.promptCost).toBe(0);
  });
});
