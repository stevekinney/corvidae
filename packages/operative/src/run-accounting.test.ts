/**
 * COR-3642 — how a run's cost was worked out (`RunResult.accounting`) and who its model calls bill.
 */
import { createDefaultRuntimeServices, HookRegistry } from '@lostgradient/lifecycle';
import { MemoryStorage, textValueStore } from '@lostgradient/storage';
import { activity, Engine, workflow } from '@lostgradient/weft';
import { createTool } from 'armorer';
import { createTestToolbox } from 'armorer/testing';
import { describe, expect, it } from 'bun:test';
import {
  Conversation,
  createConversationHistory,
  tokenUsageSchema,
  type TokenUsage,
} from 'conversationalist';
import { z } from 'zod';

import { appendAgentInput } from './agent-input';
import type { AgentRun, SuccessfulRunResult } from './agent-run';
import { noToolCalls } from './conditions/predicates';
import { createSubagentTool } from './create-subagent-tool';
import { startDurableRunResult } from './durable/active-run-result-entrypoints';
import { createCheckpointStore } from './durable/checkpoint-store';
import { CHECKPOINT_RECORD_SCHEMA_VERSION } from './durable/checkpoint-version';
import { createRunEngine } from './durable/create-run-engine';
import { readDurableRunResult } from './durable/read-run-result';
import { createRunWorkflow } from './durable/run-workflow';
import type { AgentRunWorkflowInput } from './durable/run-workflow-input';
import { createStorageActivities } from './durable/storage-activities';
import type { DurableRunDeps } from './durable/types';
import type { OperativeHookMap } from './hooks';
import { executeLoop } from './loop';
import {
  createModelConnectionBinding,
  type ModelConnectionAdmission,
  type ModelConnectionDescriptor,
  type ModelConnectionRequest,
} from './providers/connection-binding';
import { ProviderStopError } from './providers/provider-stop';
import { runAccounting } from './run-accounting';
import type { RunnableAgent } from './runnable-agent';
import { drainMicrotasks } from './testing/drain-microtasks.test-support';
import type { GenerateResponse, RunAccounting, RunOptions, RunResult, SteeringGate } from './types';

/** `priced` is 3 and 15 US dollars per million; `unpriced` is named nowhere. */
const pricing = {
  customPricing: {
    priced: { promptCostPerMillionTokens: 3, completionCostPerMillionTokens: 15 },
    zero: { promptCostPerMillionTokens: 0, completionCostPerMillionTokens: 0 },
  },
};

const nextTool = createTool({
  name: 'next',
  description: 'continue to another step',
  input: z.object({}),
  execute: async () => 'ok',
});

/** One call: the model the step runs on, and what the response says it used. */
interface Call {
  model?: string;
  usage?: TokenUsage | undefined;
  /** The call throws this instead of answering. */
  throws?: unknown;
}

const counts: TokenUsage = { prompt: 1_000, completion: 1_000, total: 2_000 };
const apiKey: TokenUsage = { ...counts, billing: 'api-key' };
const everyCountUnstated: TokenUsage = {
  prompt: 0,
  completion: 0,
  total: 0,
  unstated: ['prompt', 'completion', 'total'],
};
/** What one `priced` call of {@link counts} costs. */
const pricedCost = 0.018;

/** A `generate` that answers each of `calls` in turn, asking for a tool until the last. */
function scripted(calls: readonly Call[], made = { count: 0 }): RunOptions['generate'] {
  return async (): Promise<GenerateResponse> => {
    const call = calls[made.count++]!;
    if (call.throws !== undefined) throw call.throws;
    const last = made.count === calls.length;
    return {
      content: last ? 'done' : '',
      toolCalls: last ? [] : [{ name: 'next', arguments: {} }],
      ...(call.usage === undefined ? {} : { usage: call.usage }),
    };
  };
}

/** Runs `calls` as consecutive steps, steering each step to its call's model. */
async function run(
  calls: readonly Call[],
  options: { defaultModel?: string | undefined; overrides?: Partial<RunOptions> } = {},
) {
  const made = { count: 0 };
  const steering: SteeringGate = {
    sessionId: 'session',
    getDesiredState: () => ({ paused: false, configVersion: 1, model: calls[made.count]?.model }),
    awaitResume: async () => {},
  };
  const events: { totalCost?: number; accounting?: RunAccounting }[] = [];
  const result = await executeLoop(
    {
      generate: scripted(calls, made),
      toolbox: createTestToolbox([nextTool]),
      conversation: new Conversation(),
      stopWhen: noToolCalls(),
      costEstimation: { model: options.defaultModel ?? 'priced', pricing },
      runId: 'run',
      steering,
      ...options.overrides,
    } as RunOptions,
    {
      dispatch(event: Event) {
        if (event.type === 'usage.accumulated') events.push(event as (typeof events)[number]);
        return true;
      },
    },
  );
  return { result, events };
}

describe('a priced step in a run whose default model has no price', () => {
  it.each([
    ['the priced step first', ['priced', 'unpriced']],
    ['the unpriced step first', ['unpriced', 'priced']],
  ])('keeps the priced cost with %s', async (_name, models) => {
    const { result, events } = await run(
      models.map((model) => ({ model, usage: counts })),
      { defaultModel: 'unpriced' },
    );

    expect(result.costEstimate?.totalCost).toBeCloseTo(pricedCost, 10);
    expect(events.at(-1)?.totalCost).toBeCloseTo(pricedCost, 10);
    expect(result.accounting).toEqual({
      costBasis: 'estimated',
      costIncomplete: true,
      billing: ['unknown'],
    });
  });
});

describe('combining calls', () => {
  const rows: ReadonlyArray<{
    name: string;
    calls: Call[];
    defaultModel?: string;
    cost: number | undefined;
    accounting: RunAccounting;
  }> = [
    {
      name: 'all calls priced from the list',
      calls: [{ usage: apiKey }, { usage: apiKey }],
      cost: 2 * pricedCost,
      accounting: { costBasis: 'estimated', billing: ['api-key'] },
    },
    {
      name: 'all calls charged by the provider',
      calls: [
        { usage: { ...apiKey, reportedCost: 0.2 } },
        { usage: { ...apiKey, reportedCost: 0.3 } },
      ],
      cost: 0.5,
      accounting: { costBasis: 'reported', billing: ['api-key'] },
    },
    {
      name: 'one of each',
      calls: [{ usage: apiKey }, { usage: { ...apiKey, reportedCost: 0.25 } }],
      cost: pricedCost + 0.25,
      accounting: { costBasis: 'mixed', billing: ['api-key'] },
    },
    {
      name: 'one priced and one with no price, default model priced',
      calls: [{ usage: apiKey }, { model: 'unpriced', usage: apiKey }],
      cost: pricedCost,
      accounting: { costBasis: 'estimated', costIncomplete: true, billing: ['api-key'] },
    },
    {
      name: 'one priced and one with no price, default model not priced',
      calls: [{ model: 'priced', usage: apiKey }, { usage: apiKey }],
      defaultModel: 'unpriced',
      cost: pricedCost,
      accounting: { costBasis: 'estimated', costIncomplete: true, billing: ['api-key'] },
    },
    {
      name: 'a price of zero',
      calls: [{ usage: apiKey }],
      defaultModel: 'zero',
      cost: 0,
      accounting: { costBasis: 'estimated', billing: ['api-key'] },
    },
    {
      name: 'a price of zero and a call with no price',
      calls: [{ usage: apiKey }, { model: 'unpriced', usage: apiKey }],
      defaultModel: 'zero',
      cost: 0,
      accounting: { costBasis: 'estimated', costIncomplete: true, billing: ['api-key'] },
    },
    {
      name: 'every call with no price',
      calls: [{ usage: apiKey }, { usage: apiKey }],
      defaultModel: 'unpriced',
      cost: undefined,
      accounting: { costIncomplete: true, billing: ['api-key'] },
    },
    {
      name: 'a response with no usage',
      calls: [{}],
      cost: undefined,
      accounting: { costIncomplete: true, billing: ['unknown'], tokensUnstated: true },
    },
    {
      name: 'a usage with every count unstated, from code that knows the billing',
      calls: [{ usage: { ...everyCountUnstated, billing: 'plan' } }],
      cost: undefined,
      accounting: { costIncomplete: true, billing: ['plan'], tokensUnstated: true },
    },
    {
      name: 'a call that throws with no billed usage',
      calls: [{ usage: apiKey }, { throws: new Error('refused') }],
      cost: pricedCost,
      accounting: { costBasis: 'estimated', billing: ['api-key'] },
    },
    {
      name: 'a call on api-key, then one on plan',
      calls: [{ usage: apiKey }, { usage: { ...counts, billing: 'plan' } }],
      cost: 2 * pricedCost,
      accounting: { costBasis: 'estimated', billing: ['api-key', 'plan'] },
    },
    {
      name: 'a generate that states no billing',
      calls: [{ usage: apiKey }, { usage: counts }],
      cost: 2 * pricedCost,
      accounting: { costBasis: 'estimated', billing: ['api-key', 'unknown'] },
    },
    {
      name: 'a billing value that is not one of the five',
      calls: [{ usage: { ...counts, billing: 'an account name' as 'plan' } }],
      cost: pricedCost,
      accounting: { costBasis: 'estimated', billing: ['unknown'] },
    },
    {
      name: 'a call with unstated token counts',
      calls: [{ usage: { ...apiKey, unstated: ['total'] } }],
      cost: pricedCost,
      accounting: { costBasis: 'estimated', billing: ['api-key'], tokensUnstated: true },
    },
  ];

  it.each(rows)('$name', async ({ calls, defaultModel, cost, accounting }) => {
    const { result, events } = await run(calls, { defaultModel });

    expect(result.accounting).toStrictEqual(accounting);
    expect(events.at(-1)?.accounting).toStrictEqual(accounting);
    if (cost === undefined) {
      expect(result.costEstimate).toBeUndefined();
      expect(events.at(-1)?.totalCost).toBeUndefined();
    } else {
      expect(result.costEstimate?.totalCost).toBeCloseTo(cost, 10);
    }
  });
});

describe('calls counted once, and steps that made none', () => {
  it('counts a response a validation hook discards', async () => {
    const hooks = new HookRegistry<OperativeHookMap>();
    hooks.on('validateResponse', () => {
      throw new Error('not allowed');
    });

    const { result } = await run([{ usage: apiKey }], { overrides: { hooks } });

    expect(result.costEstimate?.totalCost).toBeCloseTo(pricedCost, 10);
    expect(result.accounting).toStrictEqual({ costBasis: 'estimated', billing: ['api-key'] });
  });

  it('marks a discarded response that had no usage', async () => {
    const hooks = new HookRegistry<OperativeHookMap>();
    hooks.on('afterGenerate', () => {
      throw new Error('broken');
    });
    hooks.on('validateResponse', () => {
      throw new Error('not allowed');
    });

    const { result } = await run([{}], { overrides: { hooks } });

    expect(result.accounting).toStrictEqual({
      costIncomplete: true,
      billing: ['unknown'],
      tokensUnstated: true,
    });
  });

  it('counts a billed attempt that was retried, and the retry, once each', async () => {
    const failed = Object.assign(new Error('try again'), { usage: apiKey });

    const { result } = await run([{ throws: failed }, { usage: apiKey }], {
      overrides: { retry: { attempts: 2 } },
    });

    expect(result.costEstimate?.totalCost).toBeCloseTo(2 * pricedCost, 10);
    expect(result.accounting).toStrictEqual({ costBasis: 'estimated', billing: ['api-key'] });
  });

  it('adds nothing for a step a prepareStep hook answered without a call', async () => {
    const hooks = new HookRegistry<OperativeHookMap>();
    hooks.on('prepareStep', async () => ({ content: 'cached', toolCalls: [] }));

    const { result, events } = await run([], { overrides: { hooks } });

    expect(result.content).toBe('cached');
    expect(result.accounting).toBeUndefined();
    expect(events.at(-1)?.accounting).toBeUndefined();
  });

  it('adds no cost and no billing for a prepareStep answer that carries usage', async () => {
    let answered = false;
    const hooks = new HookRegistry<OperativeHookMap>();
    hooks.on('prepareStep', async () => {
      if (answered) return undefined;
      answered = true;
      return { content: '', toolCalls: [{ name: 'next', arguments: {} }], usage: apiKey };
    });

    const { result } = await run([{ usage: counts }], { overrides: { hooks } });

    expect(result.costEstimate?.totalCost).toBeCloseTo(pricedCost, 10);
    expect(result.accounting).toStrictEqual({ costBasis: 'estimated', billing: ['unknown'] });
    // The tokens are still counted, as before: they bound a run and a goal.
    expect(result.usage.total).toBe(2 * counts.total);
  });

  it('costs nothing for a run that only a prepareStep answer with usage served', async () => {
    const hooks = new HookRegistry<OperativeHookMap>();
    hooks.on('prepareStep', async () => ({ content: 'cached', toolCalls: [], usage: apiKey }));

    const { result } = await run([], { overrides: { hooks } });

    expect(result.costEstimate?.totalCost).toBe(0);
    expect(result.accounting).toBeUndefined();
  });

  // `priced` with a cache read price: 1,000 cached tokens cost 0.001 US dollars.
  it.each([
    {
      missing: 'the prompt count',
      usage: { prompt: 0, completion: 1_000, total: 1_000, unstated: ['prompt', 'total'] },
      cost: 0.015,
      accounting: { costBasis: 'estimated', costIncomplete: true },
    },
    {
      missing: 'the completion count',
      usage: { prompt: 1_000, completion: 0, total: 1_000, unstated: ['completion', 'total'] },
      cost: 0.003,
      accounting: { costBasis: 'estimated', costIncomplete: true },
    },
    {
      missing: 'both counts',
      usage: everyCountUnstated,
      cost: undefined,
      accounting: { costIncomplete: true },
    },
    {
      missing: 'both counts, with cache reads stated',
      usage: { ...everyCountUnstated, cacheReadTokens: 1_000 },
      cost: 0.001,
      accounting: { costBasis: 'estimated', costIncomplete: true },
    },
    {
      missing: 'one count, with a reported cost',
      usage: {
        prompt: 1_000,
        completion: 0,
        total: 1_000,
        unstated: ['completion', 'total'],
        reportedCost: 0.25,
      },
      cost: 0.25,
      accounting: { costBasis: 'reported' },
    },
  ] as const)('prices what was stated when a call leaves out $missing', async (row) => {
    const { result } = await run([{ usage: row.usage as unknown as TokenUsage }], {
      overrides: {
        costEstimation: {
          model: 'priced',
          pricing: {
            customPricing: {
              priced: { ...pricing.customPricing.priced, cacheReadCostPerMillionTokens: 1 },
            },
          },
        },
      },
    });

    if (row.cost === undefined) expect(result.costEstimate).toBeUndefined();
    else expect(result.costEstimate?.totalCost).toBeCloseTo(row.cost, 10);
    expect(result.accounting).toStrictEqual({
      ...row.accounting,
      billing: ['unknown'],
      tokensUnstated: true,
    });
  });

  it('calls the cost incomplete for a run with no cost estimation', async () => {
    const { result } = await run([{ usage: apiKey }], {
      overrides: { costEstimation: undefined },
    });

    expect(result.costEstimate).toBeUndefined();
    expect(result.accounting).toStrictEqual({ costIncomplete: true, billing: ['api-key'] });
  });
});

const runtime = createDefaultRuntimeServices();
const costEstimation = { model: 'priced', pricing };

function durableServices(runId: string, generate: RunOptions['generate']): DurableRunDeps {
  const toolbox = createTestToolbox([nextTool]) as unknown as DurableRunDeps['toolbox'];
  return {
    toolbox,
    options: {
      generate,
      toolbox,
      conversation: createConversationHistory(),
      stopWhen: noToolCalls(),
      costEstimation,
      runId,
    },
  };
}

function checkpoints() {
  const storage = new MemoryStorage();
  const values = textValueStore(storage, { disposeUnderlyingStorage: false });
  return { storage, values, checkpointStore: createCheckpointStore(values) };
}

async function engineFor(
  { storage, checkpointStore }: ReturnType<typeof checkpoints>,
  services: DurableRunDeps,
) {
  const { engine } = await createRunEngine({
    storage,
    runWorkflow: createRunWorkflow(checkpointStore),
    checkpointStore,
    recover: false,
    resolveWorkflowServices: () => ({ status: 'available', services }),
  });
  return engine;
}

async function accountingOfRun(
  engine: Awaited<ReturnType<typeof engineFor>>,
  checkpointStore: ReturnType<typeof checkpoints>['checkpointStore'],
  runId: string,
): Promise<RunResult> {
  const reading = await readDurableRunResult({ engine, checkpointStore }, runId, {
    runtime,
    costEstimation,
  });
  if (reading.status !== 'completed') throw new Error(`Run is ${reading.status}`);
  return reading.result;
}

describe('a durable run', () => {
  const rows: { name: string; calls: Call[]; expected: RunAccounting }[] = [
    {
      name: 'a call with no usage',
      calls: [{}, { usage: { ...counts, billing: 'plan' } }],
      expected: {
        costBasis: 'estimated',
        costIncomplete: true,
        billing: ['plan', 'unknown'],
        tokensUnstated: true,
      },
    },
    {
      name: 'a call on a customer’s own computer',
      calls: [
        { usage: { ...counts, billing: 'plan', runtime: 'customer-managed' } },
        { usage: apiKey },
      ],
      expected: {
        costBasis: 'estimated',
        billing: ['api-key', 'plan'],
        runtime: 'customer-managed',
      },
    },
  ];

  it.each(rows)('ends as an uninterrupted one after $name', async ({ calls, expected }) => {
    const whole = checkpoints();
    const services = durableServices('whole', scripted(calls));
    const engine = await engineFor(whole, services);
    const uninterrupted = await startDurableRunResult(
      { engine, checkpointStore: whole.checkpointStore },
      { runId: 'whole', sessionId: 'whole', options: services.options, prompt: 'go' },
    );
    engine[Symbol.dispose]();

    const crashed = checkpoints();
    const reached = Promise.withResolvers<void>();
    const answer = scripted(calls);
    let asked = 0;
    const first = durableServices('crashed', async (context) => {
      if (asked++ === 0) return answer(context);
      reached.resolve();
      return new Promise<never>(() => {});
    });
    const engineA = await engineFor(crashed, first);
    await engineA.start(
      'agentRun',
      { runId: 'crashed', sessionId: 'crashed', agentName: '', prompt: 'go' },
      { id: 'crashed', services: first },
    );
    await reached.promise;
    await drainMicrotasks();
    engineA[Symbol.dispose]();

    const engineB = await engineFor(
      crashed,
      durableServices('crashed', scripted(calls, { count: 1 })),
    );
    const handle = await engineB.resume('crashed');
    await handle.result();
    const resumed = await accountingOfRun(engineB, crashed.checkpointStore, 'crashed');
    engineB[Symbol.dispose]();

    expect(uninterrupted.accounting).toStrictEqual(expected);
    expect(resumed.accounting).toStrictEqual(expected);
  });

  it('adds unknown billing to a stored checkpoint that has none', async () => {
    const stored = checkpoints();
    const services = durableServices('stored', scripted([{ usage: apiKey }]));
    const engine = await engineFor(stored, services);
    await startDurableRunResult(
      { engine, checkpointStore: stored.checkpointStore },
      { runId: 'stored', sessionId: 'stored', options: services.options, prompt: 'go' },
    );
    // The checkpoint as the code before this change saved it.
    const cursor = (await stored.checkpointStore.loadCursor('stored'))!;
    delete cursor.billing;
    delete cursor.cost!.estimated;
    await stored.checkpointStore.saveCursor('stored', cursor);

    const read = await accountingOfRun(engine, stored.checkpointStore, 'stored');
    engine[Symbol.dispose]();

    expect(read.accounting).toStrictEqual({ costBasis: 'estimated', billing: ['unknown'] });
    expect(read.costEstimate?.totalCost).toBeCloseTo(pricedCost, 10);
  });

  it('adds unknown billing for an old checkpoint whose only billed step aborted', async () => {
    const stored = checkpoints();
    const services = durableServices('aborted', scripted([{ usage: apiKey }]));
    const engine = await engineFor(stored, services);
    await startDurableRunResult(
      { engine, checkpointStore: stored.checkpointStore },
      { runId: 'aborted', sessionId: 'aborted', options: services.options, prompt: 'go' },
    );
    // An aborted step saves its usage without moving the cursor past it.
    const cursor = (await stored.checkpointStore.loadCursor('aborted'))!;
    delete cursor.billing;
    await stored.checkpointStore.saveCursor('aborted', { ...cursor, step: 0 });

    const read = await accountingOfRun(engine, stored.checkpointStore, 'aborted');
    engine[Symbol.dispose]();

    expect(read.accounting).toStrictEqual({ costBasis: 'estimated', billing: ['unknown'] });
  });

  it('adds unknown billing when it resumes a step recorded without any', async () => {
    const old = checkpoints();
    const reached = Promise.withResolvers<void>();
    const activities = createStorageActivities(old.checkpointStore);
    const olderActivities = {
      saveConversation: activities.saveConversation,
      recordStep: activity({
        name: 'recordStep',
        idempotent: true,
        execute: async (_input: { runId: string; record: unknown }) => undefined,
      }),
      saveCursor: activity({
        name: 'saveCursor',
        idempotent: true,
        execute: async (_input: { runId: string; cursor: unknown }) => undefined,
      }),
    };
    const stepZero = {
      step: 0,
      content: 'step 0',
      parts: [],
      toolCalls: [],
      results: [],
      usage: counts,
      final: false,
    };
    // One snapshot, so the transcript saved is the base the next step's delta is taken from.
    const seeded = new Conversation(createConversationHistory());
    appendAgentInput(seeded, 'go');
    const snapshot = seeded.snapshot();
    /** The history the code before this change recorded: no billing anywhere. */
    const older = workflow({ name: 'agentRun' })
      .activities(olderActivities)
      .execute(async function* (ctx, _input: AgentRunWorkflowInput) {
        yield* ctx.run('saveConversation', { runId: ctx.workflowId, snapshot });
        yield* ctx.memo('step-0', async () => ({
          outcome: { kind: 'continue' },
          record: { schemaVersion: CHECKPOINT_RECORD_SCHEMA_VERSION, ...stepZero },
          conversationSnapshot: snapshot,
          nextAccumulators: {
            totalUsage: counts,
            cost: {
              promptCost: 0.003,
              completionCost: 0.015,
              cacheWriteCost: 0,
              cacheReadCost: 0,
            },
            lastContent: 'step 0',
            lastParts: [],
            finalRowIsReplacement: false,
            schemaAttempts: 0,
            lastAppliedConfigVersion: 0,
          },
        }));
        yield* ctx.run('saveConversation', { runId: ctx.workflowId, snapshot });
        yield* ctx.run('recordStep', { runId: ctx.workflowId, record: stepZero });
        yield* ctx.run('saveCursor', { runId: ctx.workflowId, cursor: {} });
        yield* ctx.memo('step-1', () => {
          reached.resolve();
          return new Promise<never>(() => {});
        });
        return undefined;
      });
    const engineA = await Engine.create({
      storage: old.storage,
      recover: false,
      workflows: { agentRun: older },
      activities: olderActivities,
    });
    const services = durableServices('old', scripted([{ usage: apiKey }]));
    await engineA.start(
      'agentRun',
      { runId: 'old', sessionId: 'old', agentName: '', prompt: 'go' },
      { id: 'old', services },
    );
    await reached.promise;
    await drainMicrotasks();
    engineA[Symbol.dispose]();
    await old.checkpointStore.saveStep('old', {
      schemaVersion: CHECKPOINT_RECORD_SCHEMA_VERSION,
      ...stepZero,
      messageId: undefined,
    });

    const engineB = await engineFor(old, services);
    const handle = await engineB.resume('old');
    await handle.result();
    const resumed = await accountingOfRun(engineB, old.checkpointStore, 'old');
    engineB[Symbol.dispose]();

    expect(resumed.accounting).toStrictEqual({
      costBasis: 'estimated',
      billing: ['api-key', 'unknown'],
    });
    expect(resumed.costEstimate?.totalCost).toBeCloseTo(2 * pricedCost, 10);
  });
});

describe('a restored total with no accumulated cost', () => {
  it.each([
    [
      'marks a total with an unstated count incomplete',
      { ...counts, unstated: ['completion' as const] },
      { costBasis: 'estimated', costIncomplete: true },
    ],
    ['does not mark a fully stated total', counts, { costBasis: 'estimated' }],
  ])('%s', (_name, totalUsage, expected) => {
    const accounting = runAccounting({ totalUsage }, costEstimation);

    expect(accounting).toStrictEqual({
      ...expected,
      ...('unstated' in totalUsage ? { tokensUnstated: true } : {}),
    } as RunAccounting);
  });
});

describe('TokenUsage.billing', () => {
  it('survives the usage rebuilt for a connection-bound call', async () => {
    const connection: ModelConnectionDescriptor = {
      id: 'connection-1',
      revision: 1,
      runtime: 'hosted',
      auth: 'api-key',
      billing: 'api-key',
      purpose: 'model-inference',
    };
    const admission: ModelConnectionAdmission<ModelConnectionDescriptor, ModelConnectionRequest> = {
      admit: async () => ({ ok: true, handle: { reveal: () => 'secret' } }),
      dispatch: async (_connection, _request, dispatched) => ({
        ok: true,
        value: await dispatched({ reveal: () => 'secret' }),
      }),
    };
    const binding = createModelConnectionBinding(
      {
        admission,
        connection,
        request: { principal: 'user', workspace: 'workspace', deployment: 'deployment' },
        fetch: async () => new Response('{}'),
      },
      {
        provider: 'example',
        baseURL: 'https://api.example/v1',
        accepts: ['api-key/api-key'],
        forwardHeaders: [],
      },
    );
    const rebuilt = async (billing: string) => {
      const error: unknown = await binding
        .call(undefined, async () => {
          throw new ProviderStopError({
            provider: 'example',
            stop: 'content-filter',
            rawStop: undefined,
            usage: { ...counts, billing: billing as 'plan' },
            toolCallCount: 0,
          });
        })
        .catch((thrown: unknown) => thrown);
      return (error as ProviderStopError).usage;
    };

    expect(await rebuilt('plan')).toStrictEqual({ ...counts, billing: 'plan' });
    expect(await rebuilt('an account name')).toStrictEqual(counts);
  });

  it('survives the token usage schema', () => {
    const usage = { ...counts, billing: 'plan', runtime: 'customer-managed' };
    expect(tokenUsageSchema.parse(usage)).toEqual(usage as TokenUsage);
  });
});

describe('a custom sub-agent toToolOutput', () => {
  it.each(['summary', 'full'] as const)(
    'receives no accounting and no billing in %s mode',
    async (returnMode) => {
      const usage: TokenUsage = { ...counts, billing: 'plan' };
      // A streaming wrapper stores a response's usage on the row it writes.
      const conversation = new Conversation();
      conversation.appendMessages({ role: 'assistant', content: 'found it', tokenUsage: usage });
      const child = {
        conversation,
        steps: [{ step: 0, usage, conversation }],
        content: 'found it',
        parts: [],
        usage,
        finishReason: 'stop-condition',
        accounting: { billing: ['plan'] },
      } as unknown as RunResult<never, false>;
      const agent = {
        name: 'child',
        hasOutput: false,
        run: () => ({ result: async () => child, abort: () => {} }) as unknown as AgentRun,
      } as unknown as RunnableAgent<never, false>;
      let received: SuccessfulRunResult<never, false> | undefined;
      const tool = createSubagentTool<Record<string, never>, never, false>({
        name: 'delegate',
        description: 'delegate',
        agent,
        agentName: 'child',
        input: z.object({}),
        returnMode,
        toToolOutput: (result) => {
          received = result;
          return result.content;
        },
      });

      await (
        tool as unknown as { rawExecute: (p: unknown, c: unknown) => Promise<unknown> }
      ).rawExecute({}, {});

      expect(received).not.toHaveProperty('accounting');
      expect(received!.usage).toStrictEqual(counts);
      expect(received!.steps.map((step) => step.usage)).toStrictEqual([counts]);
      for (const held of [received!.conversation, received!.steps[0]!.conversation]) {
        expect(held.getMessages().map((message) => message.tokenUsage)).toStrictEqual([counts]);
      }
      // The child's own result keeps what it holds.
      expect(conversation.getMessages()[0]!.tokenUsage).toStrictEqual(usage);
      expect(child.usage.billing).toBe('plan');
      expect(child.accounting).toEqual({ billing: ['plan'] });
    },
  );
});
