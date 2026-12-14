import { SemanticEventSchema } from '@lostgradient/backchannel/semantic-events';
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
import { createSemanticEventExporter, type SemanticExecutionObservation } from './semantic-events';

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
