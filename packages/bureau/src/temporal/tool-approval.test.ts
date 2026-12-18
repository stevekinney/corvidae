import { expect, it } from 'bun:test';

import { MockActivityEnvironment } from '@temporalio/testing';
import {
  createTool,
  createToolbox,
  createToolResultCache,
  type AnyToolbox,
  type ApprovalState,
  type ApprovalStateStore,
  type ToolExecutionResult,
  type ToolResultCache,
} from 'armorer';
import { z } from 'zod';

import { createTemporalSessionActivities } from './activities';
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

/**
 * `store`, whose first claim of a settlement stops until `release` settles, as an attempt of the
 * settling Activity that stalled just before it claimed the call. Every later claim goes through.
 */
function stallingFirstClaim(store: ToolResultCache) {
  const reached = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  let stalled = false;
  const gated = new Proxy(store, {
    get(target, property, receiver) {
      const value = Reflect.get(target, property, receiver) as unknown;
      if (property !== 'claimStarted' || typeof value !== 'function') {
        return typeof value === 'function' ? (value as () => unknown).bind(target) : value;
      }
      return async (...input: Parameters<ToolResultCache['claimStarted']>) => {
        if (!stalled && input[1].toolName === 'bureau-temporal/approved-call-settlement') {
          stalled = true;
          reached.resolve();
          await release.promise;
        }
        return target.claimStarted(...input);
      };
    },
  });
  return { gated, reached: reached.promise, release: () => release.resolve() };
}

it('fences an attempt that stalled before its claim when a retry is refused before the call runs', async () => {
  let ran = 0;
  let bindingReads = 0;
  const toolbox = {
    tools: () => [],
    resumeApproval: async () => {
      ran += 1;
      return { callId: 'call-1', toolCallId: 'call-1', toolName: 'transfer', outcome: 'success' };
    },
  } as unknown as AnyToolbox;
  const savedResults = createToolResultCache({ store: memoryStore() });
  const { gated, reached, release } = stallingFirstClaim(savedResults);
  const settleWith = (attempt: number, store: ToolResultCache, authorityCurrent: boolean) =>
    settleToolApproval(approveRequest, {
      toolbox,
      tools: toolbox,
      approvalStateStore: {
        state: async () => {
          bindingReads += 1;
          return 'issued';
        },
      } as unknown as ApprovalStateStore,
      savedResults: store,
      tenant: 'tenant',
      requestContext: {} as never,
      authorityCurrent: async () => authorityCurrent,
      scan: async (result) => result,
      activity: { id: 'settlement-1', attempt },
      signal: new AbortController().signal,
    }).catch((error: unknown) => ({
      failed: (error as { type?: string }).type ?? (error as Error).message,
    }));
  // The first attempt stalls just before it claims the call, and Temporal starts the next one.
  const stalledAttempt = settleWith(1, gated, true);
  await reached;
  // The retry is refused before the call runs, so the approver hears `Cannot approve` and the
  // call stays held for another decision.
  expect(await settleWith(2, savedResults, false)).toEqual({
    status: 'refused',
    message: 'Cannot approve: the request authority is no longer current.',
  });
  // The stalled attempt goes on: it finds the retry's claim, so it never reaches the call.
  release();
  expect(await stalledAttempt).toEqual(mayHaveRun);
  expect(ran).toBe(0);
  expect(bindingReads).toBe(0);
});

it('fences an attempt that stalled before its claim when a retry fails without the definition', async () => {
  const savedResults = createToolResultCache({ store: memoryStore() });
  const { gated, reached, release } = stallingFirstClaim(savedResults);
  let bindingReads = 0;
  const approvals = {
    issue: async () => undefined,
    reserve: async () => undefined,
    commit: async () => undefined,
    release: async () => undefined,
    consume: async () => undefined,
    revoke: async () => undefined,
    state: async () => {
      bindingReads += 1;
      return 'issued';
    },
  } as unknown as ApprovalStateStore;
  const signed = createToolbox(
    [
      createTool({
        name: 'transfer',
        description: 'Moves money.',
        input: z.object({ id: z.string() }),
        execute: async () => 'moved',
      }),
    ],
    { approvalSecret: 'fixture-secret', approvalStateStore: approvals },
  );
  // A rolling deploy: the Worker that takes the retry no longer has the pinned definition.
  let definitionAvailable = true;
  const activities = createTemporalSessionActivities({
    savedResults: gated,
    approvalStateStore: approvals,
    resolveAgent: () =>
      definitionAvailable
        ? { generate: async () => ({ content: '', toolCalls: [] }), toolbox: signed }
        : undefined,
  });
  // The attempts fail on purpose, so the environment logs nothing about it.
  const quiet = () => undefined;
  const logger = { log: quiet, trace: quiet, debug: quiet, info: quiet, warn: quiet, error: quiet };
  const attempt = (number: number) =>
    new MockActivityEnvironment({ attempt: number, activityId: 'settlement-1' }, { logger })
      .run(activities.bureauSettleToolApproval, approveRequest)
      .catch((error: unknown) => ({
        failed: (error as { type?: string }).type ?? (error as Error).message,
      }));
  const stalledAttempt = attempt(1);
  await reached;
  definitionAvailable = false;
  expect(await attempt(2)).toEqual({ failed: 'BUREAU_DEFINITION_UNAVAILABLE' });
  release();
  expect(await stalledAttempt).toEqual(mayHaveRun);
  expect(bindingReads).toBe(0);
});

it('leaves the call unclaimed when the request authority check fails before the call runs', async () => {
  let ran = 0;
  let validatorFails = true;
  const toolbox = {
    tools: () => [],
    resumeApproval: async () => {
      ran += 1;
      throw new Error('The Worker stopped after the call ran.');
    },
  } as unknown as AnyToolbox;
  const savedResults = createToolResultCache({ store: memoryStore() });
  const settleWith = (attempt: number) =>
    settleToolApproval(approveRequest, {
      toolbox,
      tools: toolbox,
      approvalStateStore: { state: async () => 'issued' } as unknown as ApprovalStateStore,
      savedResults,
      tenant: 'tenant',
      requestContext: {} as never,
      authorityCurrent: async () => {
        if (validatorFails) throw new Error('The authority validator is unavailable.');
        return true;
      },
      scan: async (result) => result,
      activity: { id: 'settlement-1', attempt, maximumAttempts: 3 },
      signal: new AbortController().signal,
    }).catch((error: unknown) => ({
      failed: (error as { type?: string }).type ?? (error as Error).message,
    }));
  // The validator fails before the call runs, on an attempt Temporal retries, so the attempt
  // claims nothing.
  expect(await settleWith(1)).toEqual({ failed: 'The authority validator is unavailable.' });
  validatorFails = false;
  // The retry finds no claim, so it reaches the call that never ran, and is not answered as one
  // that may have run.
  expect(await settleWith(2)).toEqual(stopped);
  expect(ran).toBe(1);
});

it('fences an attempt that stalled before its claim when the last attempt’s authority check throws', async () => {
  let ran = 0;
  let bindingReads = 0;
  const toolbox = {
    tools: () => [],
    resumeApproval: async () => {
      ran += 1;
      return { callId: 'call-1', toolCallId: 'call-1', toolName: 'transfer', outcome: 'success' };
    },
  } as unknown as AnyToolbox;
  const savedResults = createToolResultCache({ store: memoryStore() });
  const { gated, reached, release } = stallingFirstClaim(savedResults);
  const settleWith = (attempt: number, store: ToolResultCache, validatorFails: boolean) =>
    settleToolApproval(approveRequest, {
      toolbox,
      tools: toolbox,
      approvalStateStore: {
        state: async () => {
          bindingReads += 1;
          return 'issued';
        },
      } as unknown as ApprovalStateStore,
      savedResults: store,
      tenant: 'tenant',
      requestContext: {} as never,
      authorityCurrent: async () => {
        if (validatorFails) throw new Error('The authority validator is unavailable.');
        return true;
      },
      scan: async (result) => result,
      activity: { id: 'settlement-1', attempt, maximumAttempts: 3 },
      signal: new AbortController().signal,
    }).catch((error: unknown) => ({
      failed: (error as { type?: string }).type ?? (error as Error).message,
    }));
  // The first attempt stalls just before it claims the call, and Temporal starts later ones.
  const stalledAttempt = settleWith(1, gated, false);
  await reached;
  // The last attempt's validator throws a retryable error, which Temporal no longer retries, so
  // the approver is told the settlement failed.
  expect(await settleWith(3, savedResults, true)).toEqual({
    failed: 'The authority validator is unavailable.',
  });
  // The stalled attempt goes on: it finds the last attempt's claim, so it never reaches the call.
  release();
  expect(await stalledAttempt).toEqual(mayHaveRun);
  expect(ran).toBe(0);
  expect(bindingReads).toBe(0);
});

it('fences an attempt that stalled before its claim when the last attempt cannot settle', async () => {
  const savedResults = createToolResultCache({ store: memoryStore() });
  const { gated, reached, release } = stallingFirstClaim(savedResults);
  let bindingReads = 0;
  const approvals = {
    issue: async () => undefined,
    reserve: async () => undefined,
    commit: async () => undefined,
    release: async () => undefined,
    consume: async () => undefined,
    revoke: async () => undefined,
    state: async () => {
      bindingReads += 1;
      return 'issued';
    },
  } as unknown as ApprovalStateStore;
  const transfer = () =>
    createTool({
      name: 'transfer',
      description: 'Moves money.',
      input: z.object({ id: z.string() }),
      execute: async () => 'moved',
    });
  const signed = createToolbox([transfer()], {
    approvalSecret: 'fixture-secret',
    approvalStateStore: approvals,
  });
  // A rolling deploy: the Worker that takes the last attempt resolves a toolbox it cannot sign
  // with, a failure Temporal retries, but not after the last attempt.
  const unsigned = createToolbox([transfer()]);
  let signs = true;
  const activities = createTemporalSessionActivities({
    savedResults: gated,
    approvalStateStore: approvals,
    resolveAgent: () => ({
      generate: async () => ({ content: '', toolCalls: [] }),
      toolbox: signs ? signed : unsigned,
    }),
  });
  const quiet = () => undefined;
  const logger = { log: quiet, trace: quiet, debug: quiet, info: quiet, warn: quiet, error: quiet };
  const attempt = (number: number) =>
    new MockActivityEnvironment(
      { attempt: number, activityId: 'settlement-1', retryPolicy: { maximumAttempts: 3 } },
      { logger },
    )
      .run(activities.bureauSettleToolApproval, approveRequest)
      .catch((error: unknown) => ({
        failed: (error as { type?: string }).type ?? (error as Error).message,
      }));
  const stalledAttempt = attempt(1);
  await reached;
  signs = false;
  expect(await attempt(3)).toEqual({ failed: 'BUREAU_TOOL_APPROVAL_UNSIGNED' });
  release();
  expect(await stalledAttempt).toEqual(mayHaveRun);
  expect(bindingReads).toBe(0);
});

it('reads every attempt after the first as one that may have run without a saved-result store', async () => {
  const call = heldCall(undefined);
  call.purge();
  expect(await call.settle('settlement-1', 1)).toEqual(refusal);
  expect(await call.settle('settlement-1', 2)).toEqual(mayHaveRun);
  expect(call.ran()).toBe(0);
});
