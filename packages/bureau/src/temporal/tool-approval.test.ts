import { expect, it } from 'bun:test';

import { createToolResultCache, type ToolExecutionResult } from 'armorer';

import { createStepAskRecords } from './tool-approval';

/** A key-value store in memory, as `createToolResultCache` takes one. */
function memoryStore() {
  const entries = new Map<string, string>();
  return {
    get: async (key: string) => entries.get(key) ?? null,
    set: async (key: string, value: string) => {
      entries.set(key, value);
    },
    delete: async (key: string) => {
      entries.delete(key);
    },
    list: async (prefix: string) => [...entries.keys()].filter((key) => key.startsWith(prefix)),
  };
}

/** An ask whose binding's keys are out of alphabetical order, as Armorer issues them. */
function ask(nonce: string): ToolExecutionResult {
  return {
    callId: 'call-1',
    toolCallId: 'call-1',
    toolName: 'transfer',
    outcome: 'action_required',
    content: '',
    pendingApproval: {
      callId: 'call-1',
      toolName: 'transfer',
      arguments: { id: 'one' },
      approvalToken: `token-${nonce}`,
      approvalBinding: { version: 1, runId: 'run', nonce, agentId: 'agent' },
    },
  } as unknown as ToolExecutionResult;
}

it('answers a retried step with the first ask, its binding as the store issued it', async () => {
  const records = createStepAskRecords({
    store: createToolResultCache({ store: memoryStore() }),
    tenant: 'tenant',
    executionId: 'run',
    step: 1,
    toolbox: undefined,
  });
  const call = { name: 'transfer', arguments: { id: 'one' } };
  const first = ask('first');
  await records.write(call, 1, first);
  // A later attempt's own ask does not replace the first one.
  expect(await records.write(call, 1, ask('second'))).toEqual(JSON.parse(JSON.stringify(first)));
  const recorded = await records.read(call, 1);
  // A store may compare a binding as text, so the recorded one keeps the issued key order.
  expect(JSON.stringify(recorded?.pendingApproval?.approvalBinding)).toBe(
    JSON.stringify(first.pendingApproval?.approvalBinding),
  );
  expect(await records.read(call, 2)).toBeUndefined();
});
