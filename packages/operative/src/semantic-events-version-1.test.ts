/**
 * COR-3232 — the version 1 bytes a consumer receives with no new option. The snapshots were recorded
 * on the code before revision 2 existed, with a manual runtime so every identifier and time is fixed.
 * A change to one of them is a change to what an existing consumer receives.
 */
import { createManualRuntimeServices } from '@lostgradient/lifecycle';
import { MemoryStorage, textValueStore } from '@lostgradient/storage';
import { createTool, createToolbox } from 'armorer';
import { expect, it } from 'bun:test';
import { Conversation } from 'conversationalist';
import { z } from 'zod';

import { noToolCalls } from './conditions/predicates';
import { createActiveRun } from './create-run';
import { createCheckpointStore } from './durable/checkpoint-store';
import { createRunEngine } from './durable/create-run-engine';
import { createRunWorkflow } from './durable/run-workflow';
import { createSemanticEventExporter } from './semantic-events';
import type { GenerateResponse, RunOptions } from './types';

/** The exporter's writes, as the bytes a transport would carry. */
function recorder() {
  const written: string[] = [];
  const exporter = createSemanticEventExporter({
    write(observation) {
      written.push(JSON.stringify(observation));
    },
  });
  return { written, exporter };
}

const answer: GenerateResponse = {
  content: 'answer',
  toolCalls: [],
  usage: { prompt: 10, completion: 2, total: 12, reportedCost: 0.04 },
  metadata: { effectiveModel: 'known-model' },
};

function lookupTool() {
  return createTool({
    name: 'lookup',
    description: 'Look something up',
    input: z.object({ term: z.string() }),
    execute: async () => 'found',
  });
}

async function inMemory(
  seed: string,
  respond: (step: number) => GenerateResponse,
  toolbox: RunOptions['toolbox'] = createToolbox([]),
): Promise<string[]> {
  const runtime = createManualRuntimeServices({ identifierSeed: seed });
  const { written, exporter } = recorder();
  const run = createActiveRun(
    {
      generate: async ({ step }) => respond(step),
      toolbox,
      conversation: new Conversation(),
      stopWhen: noToolCalls(),
      runtime,
    },
    undefined,
    { semanticEvents: { exporter, scope: 'fixture', includeLabels: true, includeCost: true } },
  );
  await run.result;
  await exporter.flush();
  exporter.close();
  return written;
}

it('keeps the version 1 bytes of a direct run', async () => {
  expect(await inMemory('direct', () => answer)).toMatchSnapshot();
});

it('keeps the version 1 bytes of a tool run', async () => {
  const written = await inMemory(
    'tool',
    (step) =>
      step === 0
        ? { content: '', toolCalls: [{ id: 'call-1', name: 'lookup', arguments: { term: 'x' } }] }
        : answer,
    createToolbox([lookupTool()]),
  );
  expect(written).toMatchSnapshot();
});

it('keeps the version 1 bytes of an artifact', async () => {
  const written = await inMemory('artifact', () => ({
    ...answer,
    parts: [
      { type: 'text' as const, text: 'answer' },
      { type: 'image' as const, source: { kind: 'managed-asset' as const, assetId: 'asset-1' } },
    ],
  }));
  expect(written).toMatchSnapshot();
});

it('keeps the version 1 bytes of a durable run', async () => {
  const storage = new MemoryStorage();
  const checkpointStore = createCheckpointStore(textValueStore(storage));
  const { engine } = await createRunEngine({
    storage,
    runWorkflow: createRunWorkflow(checkpointStore),
    recover: false,
  });
  const runtime = createManualRuntimeServices({ identifierSeed: 'durable' });
  const { written, exporter } = recorder();
  try {
    const run = createActiveRun(
      {
        generate: async () => answer,
        toolbox: createToolbox([]),
        conversation: new Conversation(),
        stopWhen: noToolCalls(),
        runtime,
      },
      { engine, checkpointStore, runId: 'durable-run', sessionId: 'session-1' },
      { semanticEvents: { exporter, scope: 'fixture', includeLabels: true, includeCost: true } },
    );
    await run.result;
    await exporter.flush();
    expect(written).toMatchSnapshot();
  } finally {
    exporter.close();
    engine[Symbol.dispose]();
  }
});
