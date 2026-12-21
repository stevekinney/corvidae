import {
  SemanticEventSchema,
  semanticModelCallKey,
} from '@lostgradient/backchannel/semantic-events';
import { createManualRuntimeServices } from '@lostgradient/lifecycle';
import { MemoryStorage, textValueStore } from '@lostgradient/storage';
import { createTool, createToolbox } from 'armorer';
import { expect, it } from 'bun:test';
import { Conversation } from 'conversationalist';
import { z } from 'zod';

import { noToolCalls } from './conditions/predicates';
import { createAgent } from './create-agent';
import { createActiveRun } from './create-run';
import { createCheckpointStore } from './durable/checkpoint-store';
import { createRunEngine } from './durable/create-run-engine';
import { createRunWorkflow } from './durable/run-workflow';
import {
  GenerateCompletedEvent,
  GenerateErrorEvent,
  GenerateStartedEvent,
  type OperativeEventEmitter,
} from './events';
import {
  createSemanticEventExporter,
  observeSemanticExecution,
  type SemanticExecutionObservation,
} from './semantic-events';
import type { GenerateResponse } from './types';

it('exports scoped run observations without copying prompts, arguments, labels, or media captions', async () => {
  const observations: SemanticExecutionObservation[] = [];
  const exporter = createSemanticEventExporter({
    write(observation) {
      observations.push(observation);
    },
  });
  const search = createTool({
    name: 'private-tool-label',
    description: 'Search the local catalog',
    input: z.object({ term: z.string() }),
    execute: async () => 'private-tool-output',
  });
  const agent = createAgent({
    toolbox: createToolbox([search]),
    stopWhen: noToolCalls(),
    costEstimation: { model: 'priced-fixture', pricing: {} },
    generate: async ({ step }) => ({
      content: step === 0 ? '' : 'private-answer',
      toolCalls:
        step === 0 ? [{ name: 'private-tool-label', arguments: { term: 'private-argument' } }] : [],
      usage: { prompt: 9, completion: 3, total: 12, reportedCost: 0.125 },
      metadata: { effectiveModel: 'private-model-label' },
      ...(step === 1
        ? {
            parts: [
              { type: 'text' as const, text: 'private-answer' },
              {
                type: 'image' as const,
                source: { kind: 'managed-asset' as const, assetId: 'asset-1' },
                caption: 'private-caption',
              },
            ],
          }
        : {}),
    }),
  });
  try {
    const run = agent.run('private-prompt', {
      semanticEvents: { exporter, scope: 'test-bureau', sessionId: 'chat-1', includeCost: true },
    });
    const result = await run.result();
    await exporter.flush();
    expect(result.content).toBe('private-answer');

    const events = observations.flatMap((entry) => (entry.kind === 'event' ? [entry.event] : []));
    expect(events.length).toBeGreaterThan(0);
    for (const event of events) {
      expect(SemanticEventSchema.safeParse(event).success).toBe(true);
      expect(event.identity.run).toEqual({ kind: 'agent-run', scope: 'test-bureau', id: run.id });
      expect(event.identity.session).toMatchObject({ kind: 'session', id: 'chat-1' });
      expect(event.phase).toBe('provisional');
    }
    expect(new Set(events.map((event) => event.eventId)).size).toBe(events.length);
    expect(events.map((event) => event.sequence)).toEqual(events.map((_, index) => index + 1));
    expect(
      events.filter((event) => event.kind === 'model' && event.observation.outcome === 'succeeded'),
    ).toHaveLength(2);
    const tool = events.filter((event) => event.kind === 'tool');
    expect(tool.map((event) => event.observation.outcome)).toEqual(['started', 'succeeded']);
    expect(new Set(tool.map((event) => event.observationId)).size).toBe(1);
    expect(events.find((event) => event.kind === 'artifact')?.observation).toEqual({
      artifactId: 'asset-1',
    });

    const priced = observations.filter((entry) => entry.kind === 'cost');
    expect(priced.at(-1)?.observedTotalUsd).toBe(result.costEstimate?.totalCost);
    expect(priced.at(-1)?.observedTotalUsd).toBe(0.25);
    expect(JSON.stringify(observations)).not.toContain('private-');
  } finally {
    exporter.close();
  }
});

it('lets a run finish while a bounded exporter is stalled and exposes delivery failure', async () => {
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const received: SemanticExecutionObservation[] = [];
  const exporter = createSemanticEventExporter({
    capacity: 1,
    async write(observation) {
      received.push(observation);
      entered.resolve();
      await release.promise;
      throw new Error('destination unavailable');
    },
  });
  const agent = createAgent({
    generate: async () => ({
      content: 'available without a destination',
      toolCalls: [],
      usage: { prompt: 2, completion: 3, total: 5 },
    }),
    stopWhen: noToolCalls(),
  });
  try {
    const run = agent.run('input', { semanticEvents: { exporter, scope: 'offline' } });
    await entered.promise;
    const result = await run.result();
    expect(result.content).toBe('available without a destination');
    const second = await agent
      .run('another input', {
        semanticEvents: { exporter, scope: 'offline' },
      })
      .result();
    expect(second.content).toBe(result.content);
    expect(exporter.stats()).toMatchObject({ pending: 1, delivered: 0, dropped: 3 });
    release.resolve();
    await exporter.flush();
    expect(received).toHaveLength(1);
    expect(exporter.stats()).toMatchObject({ pending: 0, failed: 1 });
    const defaultResult = await agent.run('there is no exporter').result();
    expect(defaultResult.content).toBe(result.content);
    expect(received).toHaveLength(1);
  } finally {
    release.resolve();
    exporter.close();
  }
});

it('uses the same local observation contract for a native durable execution', async () => {
  const storage = new MemoryStorage();
  const checkpointStore = createCheckpointStore(textValueStore(storage));
  const runWorkflow = createRunWorkflow(checkpointStore);
  const { engine } = await createRunEngine({ storage, runWorkflow, recover: false });
  const observations: SemanticExecutionObservation[] = [];
  const exporter = createSemanticEventExporter({
    write(observation) {
      observations.push(observation);
    },
  });
  try {
    const run = createActiveRun(
      {
        generate: async () => ({
          content: 'durable answer',
          toolCalls: [],
          usage: { prompt: 10, completion: 2, total: 12, reportedCost: 0.04 },
          metadata: { effectiveModel: 'known-model' },
        }),
        toolbox: createToolbox([]),
        conversation: new Conversation(),
        stopWhen: noToolCalls(),
      },
      { engine, checkpointStore, runId: 'active-durable', sessionId: 'real-session' },
      {
        semanticEvents: { exporter, scope: 'durable-host', includeLabels: true, includeCost: true },
      },
    );
    const result = await run.result;
    await exporter.flush();
    expect(result.content).toBe('durable answer');
    expect(observations).toContainEqual(
      expect.objectContaining({
        kind: 'event',
        event: expect.objectContaining({
          identity: {
            run: { kind: 'agent-run', scope: 'durable-host', id: 'active-durable' },
            session: { kind: 'session', scope: 'durable-host', id: 'real-session' },
          },
          observation: {
            provider: 'unknown',
            model: 'known-model',
            outcome: 'succeeded',
            inputTokens: 10,
            outputTokens: 2,
          },
        }),
      }),
    );
    expect(observations).toContainEqual(
      expect.objectContaining({ kind: 'cost', observedTotalUsd: 0.04 }),
    );
  } finally {
    exporter.close();
    engine[Symbol.dispose]();
  }
});

function scriptedGenerations(options: {
  readonly includeLabels: boolean;
  readonly observations: SemanticExecutionObservation[];
}) {
  const target = new EventTarget();
  const runtime = createManualRuntimeServices({ identifierSeed: 'cor-3220' });
  const exporter = createSemanticEventExporter({
    write(observation) {
      options.observations.push(observation);
    },
  });
  const stop = observeSemanticExecution(
    target as unknown as Pick<OperativeEventEmitter, 'addEventListener'>,
    'run-1',
    runtime,
    { scope: 'cor-3220-scope', exporter, includeLabels: options.includeLabels },
  );
  const selection = (provider: string | undefined, model: string | undefined) => ({
    effective: { provider, model },
    divergence: [],
    fallbackPlan: [],
  });
  return {
    exporter,
    stop,
    start: (provider?: string, model?: string) =>
      target.dispatchEvent(new GenerateStartedEvent(0, selection(provider, model))),
    complete: (response: GenerateResponse) =>
      target.dispatchEvent(new GenerateCompletedEvent(0, response, 1)),
    fail: () => target.dispatchEvent(new GenerateErrorEvent(0, new Error('private-failure'), 1)),
  };
}

function modelEvents(observations: readonly SemanticExecutionObservation[]) {
  return observations.flatMap((entry) =>
    entry.kind === 'event' && entry.event.kind === 'model' ? [entry.event] : [],
  );
}

it('keeps provider, model and call key from start to success and failure', async () => {
  const observations: SemanticExecutionObservation[] = [];
  const script = scriptedGenerations({ includeLabels: true, observations });
  script.start('known-provider', 'selected-model');
  script.complete({
    content: '',
    toolCalls: [],
    usage: { prompt: 4, completion: 1, total: 5 },
    metadata: { effectiveModel: 'rerouted-model' },
  });
  script.start('known-provider', 'selected-model');
  script.fail();
  await script.exporter.flush();
  const events = modelEvents(observations);
  expect(events.map((event) => event.observation)).toEqual([
    { provider: 'known-provider', model: 'selected-model', outcome: 'started' },
    {
      provider: 'known-provider',
      model: 'selected-model',
      outcome: 'succeeded',
      inputTokens: 4,
      outputTokens: 1,
    },
    { provider: 'known-provider', model: 'selected-model', outcome: 'started' },
    { provider: 'known-provider', model: 'selected-model', outcome: 'failed' },
  ]);
  const keys = events.map((event) => semanticModelCallKey('cor-3220-scope', event));
  expect(keys[0]).toBe(keys[1]);
  expect(keys[2]).toBe(keys[3]);
  expect(keys[0]).not.toBe(keys[2]);
  expect(new Set(events.map((event) => event.eventId)).size).toBe(4);
  expect(events.map((event) => event.sequence)).toEqual([1, 2, 3, 4]);
  script.exporter.close();
});

it('adopts the response model only when the start did not know one, and ignores malformed metadata', async () => {
  const observations: SemanticExecutionObservation[] = [];
  const script = scriptedGenerations({ includeLabels: true, observations });
  const bare = { content: '', toolCalls: [] } as const;
  script.start('known-provider');
  script.complete({ ...bare, metadata: { effectiveModel: 'late-model' } });
  script.start('known-provider');
  script.complete({ ...bare, metadata: { effectiveModel: { provider: 'injected' } } });
  script.start('known-provider');
  script.complete({ ...bare, metadata: { effectiveModel: 'x'.repeat(129), provider: 'bad' } });
  await script.exporter.flush();
  const terminal = modelEvents(observations).filter(
    (event) => event.observation.outcome === 'succeeded',
  );
  expect(terminal.map((event) => event.observation)).toEqual([
    { provider: 'known-provider', model: 'late-model', outcome: 'succeeded' },
    { provider: 'known-provider', model: 'unknown', outcome: 'succeeded' },
    { provider: 'known-provider', model: 'unknown', outcome: 'succeeded' },
  ]);
  expect(JSON.stringify(observations)).not.toContain('injected');
  expect(JSON.stringify(observations)).not.toContain('bad');
  script.exporter.close();
});

it('keeps every phase redacted when labels are disabled', async () => {
  const observations: SemanticExecutionObservation[] = [];
  const script = scriptedGenerations({ includeLabels: false, observations });
  script.start('private-provider', 'private-model');
  script.complete({
    content: '',
    toolCalls: [],
    metadata: { effectiveModel: 'private-effective' },
  });
  script.start('private-provider', 'private-model');
  script.fail();
  await script.exporter.flush();
  const events = modelEvents(observations);
  expect(events).toHaveLength(4);
  for (const event of events) {
    expect(event.observation).toMatchObject({ provider: 'redacted', model: 'redacted' });
  }
  expect(JSON.stringify(observations)).not.toContain('private-');
  script.exporter.close();
});

it('does not let a failed generation or a duplicate terminal event leak into the next', async () => {
  const observations: SemanticExecutionObservation[] = [];
  const script = scriptedGenerations({ includeLabels: true, observations });
  script.start('first-provider', 'first-model');
  script.fail();
  script.fail();
  script.start('second-provider', 'second-model');
  const response = { content: '', toolCalls: [], usage: { prompt: 7, completion: 2, total: 9 } };
  script.complete(response);
  script.complete(response);
  await script.exporter.flush();
  const events = modelEvents(observations);
  expect(events.map((event) => event.observation)).toEqual([
    { provider: 'first-provider', model: 'first-model', outcome: 'started' },
    { provider: 'first-provider', model: 'first-model', outcome: 'failed' },
    { provider: 'second-provider', model: 'second-model', outcome: 'started' },
    {
      provider: 'second-provider',
      model: 'second-model',
      outcome: 'succeeded',
      inputTokens: 7,
      outputTokens: 2,
    },
  ]);
  expect(events[1]?.observationId).not.toBe(events[3]?.observationId);
  script.exporter.close();
});

it('leaves an unfinished generation visible and never reuses its identity for the next start', async () => {
  const observations: SemanticExecutionObservation[] = [];
  const script = scriptedGenerations({ includeLabels: true, observations });
  script.start('first-provider', 'first-model');
  script.start('second-provider', 'second-model');
  script.fail();
  await script.exporter.flush();
  const events = modelEvents(observations);
  expect(events.map((event) => event.observation.outcome)).toEqual([
    'started',
    'started',
    'failed',
  ]);
  expect(events[2]).toMatchObject({
    observationId: events[1]?.observationId,
    observation: { provider: 'second-provider' },
  });
  expect(events[0]?.observationId).not.toBe(events[1]?.observationId);
  script.exporter.close();
});

it('does not dispatch another generation when the exporter fails, backs up or closes', async () => {
  const release = Promise.withResolvers<void>();
  let generations = 0;
  const exporter = createSemanticEventExporter({
    capacity: 1,
    async write() {
      await release.promise;
      throw new Error('destination unavailable');
    },
  });
  const agent = createAgent({
    generate: async () => {
      generations += 1;
      return {
        content: 'same answer',
        toolCalls: [],
        usage: { prompt: 1, completion: 1, total: 2 },
      };
    },
    stopWhen: noToolCalls(),
  });
  try {
    const run = agent.run('input', { semanticEvents: { exporter, scope: 'offline' } });
    const result = await run.result();
    expect(generations).toBe(1);
    expect(result.content).toBe('same answer');
    exporter.close();
    release.resolve();
    await exporter.flush();
    expect(generations).toBe(1);
  } finally {
    release.resolve();
    exporter.close();
  }
});
