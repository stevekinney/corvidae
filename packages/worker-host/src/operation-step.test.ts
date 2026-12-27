import { waitUntil } from '@lostgradient/testing';
import { describe, expect, test } from 'bun:test';

import { encodeModelStep, modelStepKey, stepOf } from './operation-step.ts';
import { connected, shutDown, useRigCleanup, world } from './weft-worker.test-support.ts';

useRigCleanup();

describe('the step of an operation', () => {
  test.each([
    ['async-act:v1:order-1:0:1', 'async-act:v1:order-1:0'],
    ['async-act:v1:order-1:0:12', 'async-act:v1:order-1:0'],
    ['async-act:v1:order:with:colons:3:2', 'async-act:v1:order:with:colons:3'],
    ['async-act:v1:order\nline:0:2', 'async-act:v1:order\nline:0'],
    // Any other form is a step of its own.
    ['async-act:v1:order-1:0:first', 'async-act:v1:order-1:0:first'],
    ['async-act:v2:order-1:0:1', 'async-act:v2:order-1:0:1'],
    ['operation-1', 'operation-1'],
    ['operation:1', 'operation:1'],
  ])('of %j is %j', (operationId, step) => {
    expect(stepOf(operationId)).toBe(step);
  });

  test('has one stored key and names the operation that holds it', () => {
    // Golden: both are on people's machines.
    expect(modelStepKey('async-act:v1:order-1:0:2')).toBe(
      'worker-host:model-step:async-act:v1:order-1:0',
    );
    expect(new TextDecoder().decode(encodeModelStep('async-act:v1:order-1:0:2'))).toBe(
      '{"version":1,"operationId":"async-act:v1:order-1:0:2"}',
    );
  });
});

describe('a retry of a real Weft workflow', () => {
  test('after `Task cancelled` is another operation of the step and calls nothing', async () => {
    const { rig, machine } = await world({ graceMilliseconds: 5000 });
    await connected('websocket', rig, machine);
    machine.state.provider = (signal) =>
      new Promise((resolve, reject) => {
        if (machine.state.providerCalls.length > 1) resolve({ text: 'a second call' });
        signal.addEventListener('abort', () => reject(new Error('aborted')));
      });
    rig.claims.header = machine.connectionClaim();
    const input = { model: 'model-one', tools: [], input: { prompt: 'hello' } };
    const handle = await rig.start('model', input, true);
    const [first] = await rig.dispatched();
    await waitUntil(() => machine.state.providerCalls.length === 1);
    await shutDown(rig);

    expect(await handle.result()).toEqual({ status: 'ambiguous', dispatched: true });
    expect(machine.state.providerCalls).toHaveLength(1);
    const operations = await rig.operations();
    const attempts = operations.toSorted();
    // The exact names `stepOf` reads. A change of their form fails here before it costs a call.
    const step = `async-act:v1:${handle.id}:0`;
    expect(attempts).toEqual([`${step}:1`, `${step}:2`]);
    expect(first).toBe(`${step}:1`);
    expect(attempts.map(stepOf)).toEqual([step, step]);
    expect(await machine.records.get(modelStepKey(`${step}:2`))).toEqual(
      encodeModelStep(`${step}:1`),
    );
  });
});
