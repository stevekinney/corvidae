import { createTool, createToolbox } from 'armorer';
import { expect, test } from 'bun:test';
import { z } from 'zod';

import { createAgent, stopWhen, type GenerateFunction, type GenerateResponse } from '../src';

type Interruption = 'after-generation' | 'after-tool' | 'after-step';
type Boundary = 'whole-step' | 'model-checkpoint';
const interruption = new Error('The fixture stopped after the provider returned a model response.');

interface Counts {
  providerRequests: number;
  toolDispatches: number;
  providerEffects: number;
  checkpointWrites: number;
  modelCheckpointBytes: number;
}

const recordedOperation = { operationId: 'fixture/run-1/step-0/record' };

function plan(toolName: string): GenerateResponse {
  return {
    content: 'Record one operation.',
    toolCalls: [{ id: 'fixture-tool-call', name: toolName, arguments: recordedOperation }],
  };
}

function newAgent(
  generate: GenerateFunction,
  toolName: string,
  effect: (operationId: string) => string,
) {
  const tool = createTool({
    name: toolName,
    description: 'Record one synthetic operation.',
    input: z.object({ operationId: z.string() }),
    execute: async ({ operationId }) => effect(operationId),
  });
  return createAgent({
    generate,
    toolbox: createToolbox([tool]),
    maximumSteps: 1,
    stopWhen: stopWhen.maximumSteps(1),
  });
}

async function compare(cut: Interruption, boundary: Boundary) {
  const counts: Counts = {
    providerRequests: 0,
    toolDispatches: 0,
    providerEffects: 0,
    checkpointWrites: 0,
    modelCheckpointBytes: 0,
  };
  const identity = { version: 1, runId: 'run-1', step: 0, definition: 'record-v1' };
  let savedModel: string | undefined;
  let savedStep: string | undefined;
  // Represents a provider receipt retained across fresh Agent instances.
  let providerReceipt: string | undefined;
  const readEffect = (operationId: string) => {
    counts.toolDispatches++;
    if (providerReceipt === undefined) {
      counts.providerEffects++;
      providerReceipt = JSON.stringify({ operationId, result: 'recorded' });
    }
    const receipt = JSON.parse(providerReceipt) as { operationId: string; result: string };
    expect(receipt.operationId).toBe(operationId);
    return receipt.result;
  };

  const execute = (stopBeforeTool: boolean) =>
    newAgent(
      async () => {
        let response: GenerateResponse;
        if (savedModel === undefined) {
          counts.providerRequests++;
          response = plan('record_value');
          if (boundary === 'model-checkpoint') {
            savedModel = JSON.stringify({ ...identity, response });
            counts.checkpointWrites++;
            counts.modelCheckpointBytes = Buffer.byteLength(savedModel);
          }
        } else {
          const { response: captured, ...capturedIdentity } = JSON.parse(
            savedModel,
          ) as typeof identity & {
            response: GenerateResponse;
          };
          expect(capturedIdentity).toEqual(identity);
          response = captured;
        }
        if (stopBeforeTool) throw interruption;
        return response;
      },
      'record_value',
      readEffect,
    )
      .run('Record the fixture operation.')
      .result();

  const first = await execute(cut === 'after-generation');
  if (cut === 'after-generation') {
    expect(first.error).toMatchObject({ cause: interruption });
    expect(counts.toolDispatches).toBe(0);
  } else {
    expect(first.error).toBeUndefined();
    expect(counts.toolDispatches).toBe(1);
  }
  if (cut === 'after-step') {
    savedStep = JSON.stringify(first.conversation.current);
    counts.checkpointWrites++;
  }

  if (savedStep === undefined) {
    const recovered = await execute(false);
    expect(recovered.error).toBeUndefined();
    savedStep = JSON.stringify(recovered.conversation.current);
    counts.checkpointWrites++;
  }
  const recovered = JSON.parse(savedStep) as typeof first.conversation.current;
  expect(Object.values(recovered.messages).map((message) => message.role)).toEqual([
    'user',
    'assistant',
    'tool-call',
    'tool-result',
  ]);
  expect(counts.providerEffects).toBe(1);
  return { cut, boundary, ...counts };
}

test('measures work and writes when replaying a whole step or a serialized model result', async () => {
  const rows = [];
  for (const cut of ['after-generation', 'after-tool', 'after-step'] as const) {
    for (const boundary of ['whole-step', 'model-checkpoint'] as const) {
      rows.push(await compare(cut, boundary));
    }
  }
  console.log(JSON.stringify(rows, null, 2));
  expect(
    rows.map(({ providerRequests, toolDispatches, providerEffects, checkpointWrites }) => [
      providerRequests,
      toolDispatches,
      providerEffects,
      checkpointWrites,
    ]),
  ).toEqual([
    [2, 1, 1, 1],
    [1, 1, 1, 2],
    [2, 2, 1, 1],
    [1, 2, 1, 2],
    [1, 1, 1, 1],
    [1, 1, 1, 2],
  ]);
});

test('a serialized model response cannot be used with a different tool definition', async () => {
  const stale = JSON.parse(JSON.stringify(plan('old_record'))) as GenerateResponse;
  const effects: string[] = [];
  const record = (operationId: string) => {
    effects.push(operationId);
    return 'recorded';
  };

  const unpinned = await newAgent(async () => stale, 'current_record', record)
    .run('Record the fixture operation.')
    .result();
  expect(effects).toEqual([]);
  const staleTool = unpinned.conversation
    .getMessages()
    .find((message) => message.role === 'tool-result');
  expect(staleTool?.toolResult).toMatchObject({
    outcome: 'error',
    error: { code: 'NOT_FOUND', retryable: false },
  });

  const current = await newAgent(async () => plan('current_record'), 'current_record', record)
    .run('Record the fixture operation.')
    .result();
  expect(current.error).toBeUndefined();
  expect(effects).toEqual([recordedOperation.operationId]);
});
