import {
  createCheckpointStore,
  createRunWorkflow,
  createStorageActivities,
  stopWhen,
  type DurableRunDeps,
} from '@lostgradient/operative';
import { createScriptedGenerate, createScriptedTool } from '@lostgradient/operative/testing';
import { MemoryStorage, textValueStore } from '@lostgradient/storage';
import { Engine } from '@lostgradient/weft';
import { createToolbox } from 'armorer';
import { expect, test } from 'bun:test';
import { Conversation, createConversationHistory } from 'conversationalist';

import { agentScenarioFixtures } from './agent-scenarios';

test('replays a committed tool receipt with a fresh deterministic model and tool', async () => {
  const fixture = agentScenarioFixtures['interrupted-tool'];
  const input = JSON.parse(JSON.stringify(fixture.input)) as typeof fixture.input;
  const expected = fixture.expected.recoveredReceipt;
  const storage = new MemoryStorage();
  const checkpoints = createCheckpointStore(
    textValueStore(storage, { disposeUnderlyingStorage: false }),
  );
  const activities = createStorageActivities(checkpoints);
  const workflow = createRunWorkflow(checkpoints);
  function buildEngine(services: DurableRunDeps) {
    return Engine.create({
      storage,
      recover: false,
      workflows: { agentRun: workflow },
      activities: {
        saveCursor: activities.saveCursor,
        saveConversation: activities.saveConversation,
        recordStep: activities.recordStep,
      },
      resolveWorkflowServices: () => ({ status: 'available', services }),
    });
  }
  function services(
    generate: ReturnType<typeof createScriptedGenerate>,
    tool: ReturnType<typeof createScriptedTool>,
  ): DurableRunDeps {
    const toolbox = createToolbox([tool]);
    return {
      toolbox,
      options: {
        generate,
        toolbox,
        conversation: createConversationHistory(),
        stopWhen: stopWhen.noToolCalls(),
      },
    };
  }

  const beforeTool = createScriptedTool('record_receipt', [
    {
      kind: 'resolve',
      result: { operationId: input.operationId, receiptId: input.knownReceiptId },
    },
  ]);
  const beforeModel = createScriptedGenerate([
    {
      kind: 'respond',
      response: {
        content: '',
        toolCalls: [{ name: beforeTool.name, arguments: { operationId: input.operationId } }],
      },
    },
    { kind: 'block', barrier: 'after-receipt' },
    { kind: 'fail', error: new Error('The original worker stopped after recording its receipt.') },
  ]);
  const beforeServices = services(beforeModel, beforeTool);
  const before = await buildEngine(beforeServices);
  try {
    const handle = await before.start(
      'agentRun',
      {
        runId: input.run.id,
        sessionId: input.run.id,
        agentName: 'receipt-fixture',
        prompt: 'Record the fixture receipt.',
        maximumSteps: 2,
      },
      { id: input.run.id, services: beforeServices },
    );
    await Promise.race([
      beforeModel.reached('after-receipt'),
      handle.result().then(() => {
        throw new Error('The fixture finished before reaching the interruption point.');
      }),
    ]);
  } finally {
    before[Symbol.dispose]();
    beforeModel.release('after-receipt');
  }

  const afterTool = createScriptedTool(beforeTool.name, [
    { kind: 'reject', error: new Error('Recovery dispatched the already committed tool.') },
  ]);
  const afterModel = createScriptedGenerate([
    { kind: 'respond', response: { content: 'Recovered the saved receipt.', toolCalls: [] } },
  ]);
  const after = await buildEngine(services(afterModel, afterTool));
  try {
    const [recovered] = await after.recoverAll();
    if (recovered === undefined) throw new Error('The interrupted fixture run did not recover.');
    expect(recovered.id).toBe(expected.run.id);
    expect(await recovered.result()).toMatchObject({
      finishReason: 'stop-condition',
      steps: 2,
      content: 'Recovered the saved receipt.',
    });
    expect(afterModel.calls.map((call) => call.context.step)).toEqual([1]);
    const transcript = await checkpoints.loadConversation(input.run.id, { strict: true });
    if (transcript === null) throw new Error('The recovered run did not save its transcript.');
    const receipts = Conversation.from(transcript)
      .getMessages()
      .filter((message) => message.role === 'tool-result')
      .map((message) => message.toolResult?.content);
    expect(receipts).toEqual([
      { operationId: expected.operationId, receiptId: expected.receiptId },
    ]);
    expect(beforeTool.callCount).toBe(expected.effectCount);
    expect(afterTool.callCount).toBe(0);
  } finally {
    after[Symbol.dispose]();
  }
});
