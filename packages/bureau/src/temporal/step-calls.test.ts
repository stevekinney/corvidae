import type { PersistedSessionTaint } from '@lostgradient/operative';
import { MemoryStorage, textValueStore } from '@lostgradient/storage';
import { ApplicationFailure } from '@temporalio/client';
import { createTool, createToolbox, createToolResultCache, type ToolResultCache } from 'armorer';
import { describe, expect, it } from 'bun:test';
import { z } from 'zod';

import {
  RETRYING_STEP_SCHEDULE_TO_CLOSE_MILLISECONDS,
  SAVED_RESULT_TTL_MILLISECONDS,
} from './contract';
import {
  admitStepAttempt,
  callListKey,
  createCallListGuard,
  createStepTaintRecord,
  savedResultTenant,
  STEP_FAILURES,
} from './step-calls';

const toolbox = createToolbox([
  createTool({
    name: 'charge',
    description: 'A repeat-safe tool.',
    input: z.object({ id: z.string() }),
    idempotencyKey: (input) => (input as { id: string }).id,
    execute: async () => 'charged',
  }),
  createTool({
    name: 'notify',
    description: 'A tool that is not repeat-safe.',
    input: z.object({ id: z.string() }),
    execute: async () => 'notified',
  }),
]);

function savedResults(): ToolResultCache {
  return createToolResultCache({ store: textValueStore(new MemoryStorage()) });
}

function guard(store: ToolResultCache, attemptId: string) {
  return createCallListGuard({ store, key: 'step', attemptId, toolbox, now: () => 1 });
}

async function refusal(admitted: Promise<void>): Promise<string | undefined> {
  const error = await admitted.then(
    () => undefined,
    (thrown: unknown) => thrown,
  );
  if (error === undefined) return undefined;
  expect(error).toBeInstanceOf(ApplicationFailure);
  expect((error as ApplicationFailure).nonRetryable).toBe(true);
  return (error as ApplicationFailure).type ?? undefined;
}

describe('the keys and encodings a step persists', () => {
  it('keeps saved results apart by principal, whatever the names contain', () => {
    expect(savedResultTenant('scope', 'alice')).not.toBe(savedResultTenant('scope', 'bob'));
    expect(savedResultTenant('a:b', 'c')).not.toBe(savedResultTenant('a', 'b:c'));
    expect(callListKey(savedResultTenant('scope', 'alice'), 'run@1', 1)).not.toBe(
      callListKey(savedResultTenant('scope', 'alice'), 'run@1', 2),
    );
  });

  it('compares calls by position, tool name and canonical arguments', async () => {
    const first = [
      { name: 'charge', arguments: { id: 'a', amount: 1 } },
      { name: 'charge', arguments: { id: 'b' } },
    ];
    const later = async (calls: typeof first) => {
      const store = savedResults();
      await guard(store, 'attempt-1').admit(first);
      return refusal(guard(store, 'attempt-2').admit(calls));
    };
    // The same calls with their arguments' keys in another order are the same calls.
    expect(
      await later([
        { name: 'charge', arguments: { amount: 1, id: 'a' } },
        { name: 'charge', arguments: { id: 'b' } },
      ]),
    ).toBeUndefined();
    for (const changed of [
      [first[1]!, first[0]!],
      [first[0]!, { name: 'notify', arguments: { id: 'b' } }],
      [{ name: 'charge', arguments: { id: 'a', amount: 2 } }, first[1]!],
    ]) {
      expect(await later(changed)).toBe(STEP_FAILURES.callsChanged);
    }
  });
});

describe('the call-list guard of a step attempt', () => {
  const calls = [{ name: 'charge', arguments: { id: 'a' } }];

  it('records the first attempt’s calls and admits a later attempt that asks for the same repeat-safe calls', async () => {
    const store = savedResults();
    expect(await refusal(guard(store, 'attempt-1').admit(calls))).toBeUndefined();
    expect(await store.getState('step')).toMatchObject({
      status: 'started',
      // The persisted record's name: a later Worker must read what an earlier one wrote.
      toolName: 'bureau-temporal/step-calls',
      attemptId: 'attempt-1',
    });
    expect(await refusal(guard(store, 'attempt-2').admit(calls))).toBeUndefined();
  });

  it('refuses a later attempt that asks for other calls, and keeps the first record', async () => {
    const store = savedResults();
    await guard(store, 'attempt-1').admit(calls);
    const later = guard(store, 'attempt-2');
    expect(await refusal(later.admit([{ name: 'charge', arguments: { id: 'b' } }]))).toBe(
      STEP_FAILURES.callsChanged,
    );
    expect(later.failure?.type).toBe(STEP_FAILURES.callsChanged);
    expect(await refusal(later.admit(calls))).toBe(STEP_FAILURES.callsChanged);
    expect(await store.getState('step')).toMatchObject({ attemptId: 'attempt-1' });
    // The refused attempt replaced nothing: a third that asks for the first calls is admitted.
    expect(await refusal(guard(store, 'attempt-3').admit(calls))).toBeUndefined();
  });

  it('refuses a later attempt whose calls reach a tool that is not repeat-safe', async () => {
    const store = savedResults();
    const unsafe = [{ name: 'notify', arguments: { id: 'a' } }];
    await guard(store, 'attempt-1').admit(unsafe);
    expect(await refusal(guard(store, 'attempt-2').admit(unsafe))).toBe(
      STEP_FAILURES.notRepeatable,
    );
  });

  it('fails closed when the call list cannot be recorded', async () => {
    const store = savedResults();
    const failing: ToolResultCache = {
      ...store,
      claimStarted: () => Promise.reject(new Error('store unavailable')),
    };
    expect(await refusal(guard(failing, 'attempt-1').admit(calls))).toBe(
      STEP_FAILURES.callsUnrecorded,
    );
  });
});

describe('the attempt records of a step', () => {
  const admit = (store: ToolResultCache, attempt: number) =>
    refusal(
      admitStepAttempt({
        store,
        tenant: savedResultTenant('scope', 'alice'),
        executionId: 'run@1',
        step: 1,
        attempt,
        now: () => 1,
      }),
    );

  it('admits a later attempt only when every earlier attempt recorded itself', async () => {
    const store = savedResults();
    expect(await admit(store, 1)).toBeUndefined();
    expect(await admit(store, 2)).toBeUndefined();
    expect(await admit(store, 3)).toBeUndefined();
  });

  it('writes each attempt record under its persisted key and name', async () => {
    const claimed: [string, string][] = [];
    const store = savedResults();
    const recording: ToolResultCache = {
      ...store,
      claimStarted: (key, execution, ttl) => {
        claimed.push([key, execution.toolName]);
        return store.claimStarted(key, execution, ttl);
      },
    };
    await admit(recording, 1);
    // A later Worker must read what an earlier one wrote.
    expect(claimed).toEqual([
      [
        JSON.stringify([
          'bureau-temporal/step-attempt',
          1,
          savedResultTenant('scope', 'alice'),
          'run@1',
          1,
          1,
        ]),
        'bureau-temporal/step-attempt',
      ],
    ]);
  });

  it('refuses a later attempt after one that ran on a Worker that recorded nothing', async () => {
    // Attempt 1 ran with no store: attempt 2 runs nothing.
    expect(await admit(savedResults(), 2)).toBe(STEP_FAILURES.notRepeatable);
    // Attempt 2 ran with no store between two that had one: attempt 3 runs nothing.
    const store = savedResults();
    await admit(store, 1);
    expect(await admit(store, 3)).toBe(STEP_FAILURES.notRepeatable);
  });

  it('does not take a call list or a saved result for an attempt record', async () => {
    const store = savedResults();
    const tenant = savedResultTenant('scope', 'alice');
    await store.claimStarted(callListKey(tenant, 'run@1', 1), {
      status: 'started',
      toolName: 'bureau-temporal/step-calls',
      startedAt: 1,
      ttl: 1000,
    });
    expect(await admit(store, 2)).toBe(STEP_FAILURES.notRepeatable);
  });

  it('fails closed when an attempt record cannot be read or written', async () => {
    const store = savedResults();
    await admit(store, 1);
    const unreadable: ToolResultCache = {
      ...store,
      getState: () => Promise.reject(new Error('store unavailable')),
    };
    expect(await admit(unreadable, 2)).toBe(STEP_FAILURES.callsUnrecorded);
    const unwritable: ToolResultCache = {
      ...store,
      claimStarted: () => Promise.reject(new Error('store unavailable')),
    };
    expect(await admit(unwritable, 1)).toBe(STEP_FAILURES.callsUnrecorded);
  });
});

describe('the taint record of a step', () => {
  const tenant = savedResultTenant('scope', 'alice');
  const record = (store: ToolResultCache) =>
    createStepTaintRecord({ store, tenant, executionId: 'run@1', step: 1, now: () => 1 });
  const taint = (detector: string): PersistedSessionTaint => ({
    category: 'probe',
    detector,
    provenance: 'recalled-memory',
    confidence: 0.95,
    at: 7,
    runId: 'run@1',
  });
  const failure = async (pending: Promise<unknown>) => {
    const error = await pending.then(
      () => undefined,
      (thrown: unknown) => thrown,
    );
    expect(error).toBeInstanceOf(ApplicationFailure);
    expect((error as ApplicationFailure).nonRetryable).toBe(true);
    return (error as ApplicationFailure).type;
  };

  it('reads back, through another Worker’s store, the taint an earlier attempt wrote under its persisted key', async () => {
    const claimed: string[] = [];
    const store = savedResults();
    const recording: ToolResultCache = {
      ...store,
      claimStarted: (key, execution, ttl) => {
        claimed.push(key);
        return store.claimStarted(key, execution, ttl);
      },
    };
    expect(await record(store).read()).toBeUndefined();
    expect(await record(recording).write(taint('first'))).toEqual(taint('first'));
    // A later Worker must read what an earlier one wrote.
    expect(claimed).toEqual([
      JSON.stringify(['bureau-temporal/step-taint', 1, tenant, 'run@1', 1]),
    ]);
    expect(await record(store).read()).toEqual(taint('first'));
  });

  it('keeps the first taint recorded', async () => {
    const store = savedResults();
    await record(store).write(taint('first'));
    expect(await record(store).write(taint('second'))).toEqual(taint('first'));
    expect(await record(store).read()).toEqual(taint('first'));
  });

  it('fails closed when the taint cannot be written, read or decoded', async () => {
    const store = savedResults();
    const unwritable: ToolResultCache = {
      ...store,
      claimStarted: () => Promise.reject(new Error('store unavailable')),
    };
    expect(await failure(record(unwritable).write(taint('first')))).toBe(
      STEP_FAILURES.taintUnrecorded,
    );
    const unreadable: ToolResultCache = {
      ...store,
      getState: () => Promise.reject(new Error('store unavailable')),
    };
    expect(await failure(record(unreadable).read())).toBe(STEP_FAILURES.taintUnrecorded);
    await store.claimStarted(
      JSON.stringify(['bureau-temporal/step-taint', 1, tenant, 'run@1', 1]),
      {
        status: 'started',
        toolName: 'bureau-temporal/step-taint',
        startedAt: 1,
        ttl: 1000,
        inputDigest: '{"detector":"partial"}',
      },
    );
    expect(await failure(record(store).read())).toBe(STEP_FAILURES.taintUnrecorded);
    expect(await failure(record(store).write(taint('first')))).toBe(STEP_FAILURES.taintUnrecorded);
  });
});

describe('how long a retrying step may take', () => {
  it('ends every attempt before the records the step wrote after it was scheduled expire', () => {
    expect(RETRYING_STEP_SCHEDULE_TO_CLOSE_MILLISECONDS).toBeLessThan(
      SAVED_RESULT_TTL_MILLISECONDS,
    );
  });
});
