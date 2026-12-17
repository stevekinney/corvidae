import { expect, it } from 'bun:test';

import {
  createToolResultCache,
  type AnyToolbox,
  type ApprovalState,
  type ApprovalStateStore,
  type ToolExecutionResult,
  type ToolResultCache,
} from 'armorer';

import type { ApprovalSettlementRequest } from './contract';
import { createStepAskRecords, settleToolApproval } from './tool-approval';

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

/** An approve of the held call `ask` names, as the Workflow sends it to be settled. */
const approveRequest = {
  scope: 'scope',
  principal: 'owner',
  agentName: 'agent',
  revision: 'r1',
  executionId: 'run',
  step: 1,
  pending: [],
  seed: { conversation: { ids: [], messages: {} } },
  callId: 'call-1',
  approval: ask('held').pendingApproval,
  decision: { decision: 'approve', decidedBy: 'owner', decidedAt: '2026-12-17T00:00:00.000Z' },
} as unknown as ApprovalSettlementRequest;

/**
 * A not-repeat-safe call held for approval, whose settlements each run as one attempt of one
 * settling Activity. The call's Worker stops once the call has run, so no attempt returns a
 * result; the test sets what the approval state store reads the binding as.
 */
function heldCall(savedResults: ToolResultCache | undefined) {
  let ran = 0;
  let binding: ApprovalState | undefined = 'issued';
  const toolbox = {
    tools: () => [],
    resumeApproval: async () => {
      ran += 1;
      binding = 'consumed';
      throw new Error('The Worker stopped after the call ran.');
    },
  } as unknown as AnyToolbox;
  return {
    ran: () => ran,
    /** The store purges the binding, as one does once a consumed binding expires. */
    purge: () => {
      binding = undefined;
    },
    /** Attempt `attempt` of the settling Activity `activity`: its outcome or its failure's type. */
    settle: (activity: string, attempt: number) =>
      settleToolApproval(approveRequest, {
        toolbox,
        tools: toolbox,
        approvalStateStore: { state: async () => binding } as unknown as ApprovalStateStore,
        savedResults,
        tenant: 'tenant',
        requestContext: {} as never,
        authorityCurrent: async () => true,
        scan: async (result) => result,
        activity: { id: activity, attempt },
        signal: new AbortController().signal,
      }).catch((error: unknown) => ({
        failed: (error as { type?: string }).type ?? (error as Error).message,
      })),
  };
}

const refusal = {
  status: 'refused',
  message: 'Cannot approve: the approval binding is not issued.',
} as const;
const mayHaveRun = { failed: 'BUREAU_APPROVED_CALL_NOT_REPEATABLE' };
const stopped = { failed: 'The Worker stopped after the call ran.' };

it('fails closed when a retried settlement finds the binding the call consumed purged', async () => {
  const call = heldCall(createToolResultCache({ store: memoryStore() }));
  expect(await call.settle('settlement-1', 1)).toEqual(stopped);
  call.purge();
  // The next attempt may not run the call again, nor reopen it as an approve never run.
  expect(await call.settle('settlement-1', 2)).toEqual(mayHaveRun);
  expect(call.ran()).toBe(1);
  // Each settlement records its own start: another settlement that never reached the call, such
  // as a later decision's, is refused before it runs, as the binding is no longer issued.
  expect(await call.settle('settlement-2', 1)).toEqual(refusal);
  expect(call.ran()).toBe(1);
});

it('fails closed when an earlier attempt claimed the call, though it stopped before the call ran', async () => {
  let ran = 0;
  let stops = true;
  let authorityCurrent = true;
  const toolbox = {
    tools: () => [],
    resumeApproval: async () => {
      if (stops) throw new Error('The Worker stopped before the call ran.');
      ran += 1;
      return { callId: 'call-1', toolCallId: 'call-1', toolName: 'transfer', outcome: 'success' };
    },
  } as unknown as AnyToolbox;
  const savedResults = createToolResultCache({ store: memoryStore() });
  const settleWith = (attempt: number) =>
    settleToolApproval(approveRequest, {
      toolbox,
      tools: toolbox,
      // The call never ran, so its binding is still issued.
      approvalStateStore: { state: async () => 'issued' } as unknown as ApprovalStateStore,
      savedResults,
      tenant: 'tenant',
      requestContext: {} as never,
      authorityCurrent: async () => authorityCurrent,
      scan: async (result) => result,
      activity: { id: 'settlement-1', attempt },
      signal: new AbortController().signal,
    }).catch((error: unknown) => ({
      failed: (error as { type?: string }).type ?? (error as Error).message,
    }));
  expect(await settleWith(1)).toEqual({ failed: 'The Worker stopped before the call ran.' });
  stops = false;
  // A later attempt finds the claim: it cannot tell that the call did not run, so it fails closed,
  // and never answers `Cannot approve` for a call another attempt may have run.
  authorityCurrent = false;
  expect(await settleWith(2)).toEqual(mayHaveRun);
  authorityCurrent = true;
  expect(await settleWith(3)).toEqual(mayHaveRun);
  expect(ran).toBe(0);
});

it('reads every attempt after the first as one that may have run without a saved-result store', async () => {
  const call = heldCall(undefined);
  call.purge();
  expect(await call.settle('settlement-1', 1)).toEqual(refusal);
  expect(await call.settle('settlement-1', 2)).toEqual(mayHaveRun);
  expect(call.ran()).toBe(0);
});
