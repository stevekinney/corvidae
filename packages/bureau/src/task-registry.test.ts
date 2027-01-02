import { createManualRuntimeServices } from '@lostgradient/lifecycle';
import {
  type ConditionalTextValueStore,
  MemoryStorage,
  textValueStore,
} from '@lostgradient/storage';
import { WEFT_RESERVED_KEY_PREFIXES, yieldToPortableEventLoop } from '@lostgradient/weft';
import { describe, expect, it } from 'bun:test';

import {
  aggregateCleanup,
  cleanupStateOf,
  createTaskRegistry,
  type LiveTask,
  originatingMessageText,
  settledTaskState,
  TASK_CONTEXT_INDEX_KEY_PREFIX,
  TASK_OWNER_LOST_FINISH_REASON,
  TASK_RECORD_KEY_PREFIX,
  type TaskCleanupState,
  type TaskRecord,
  type TaskRegistryHost,
  type TaskView,
} from './task-registry';
import { modelExplanationFenceOf } from './task-model-explanation';
import type { TaskOrigin } from './task-origin';
import { notificationOutboxKey } from './notifications/notification-outbox';
import { rejectionOf, throwingRejectionOf } from '@lostgradient/testing/promise-outcome';
import type { CancelDurableRunOutcome } from './bureau-types/runs';
import type { PendingReview } from './bureau-types/reviews';

const OWNER = 'api-key:alice';

function humanWait(runId: string, signalName = 'human-response'): PendingReview {
  return {
    kind: 'human-wait',
    id: `human-wait:${runId}:${signalName}:0`,
    runId,
    sessionId: 'session',
    agentName: 'assistant',
    signalName,
    prompt: 'Secret prompt',
    requestedAt: 1,
    ageMilliseconds: 0,
    status: 'pending',
  };
}

type HostState = {
  live: Map<string, LiveTask>;
  contexts: Map<string, string>;
  reviews: PendingReview[];
  aborted: string[];
  durable: CancelDurableRunOutcome;
  liveTasksOfContextsCalls: number;
  /** What the host's abort answers; by default, whether it holds the run. */
  abortOutcome?: 'requested' | 'already-terminal' | 'not-found';
  /** Every child the host was asked to stop, and what that answers. */
  childCancelled: { parentRunId: string; childRunId: string }[];
  childOutcome: 'requested' | 'already-terminal' | 'not-found';
  /** Every durable run the host was asked to cancel. */
  durableCancelled: string[];
  /** The runs whose live workflow claim another process now holds. */
  claimedElsewhere: Set<string>;
  /** Runs after a claim read and before the write it fences: where a takeover can land. */
  afterClaimRead?: (taskId: string) => Promise<void> | void;
};

function build(
  state?: Partial<HostState>,
  options: {
    kv?: ConditionalTextValueStore;
    onSettled?: Parameters<typeof createTaskRegistry>[0]['onSettled'];
    onCleanupAcknowledged?: Parameters<typeof createTaskRegistry>[0]['onCleanupAcknowledged'];
    processId?: string;
  } = {},
) {
  const runtime = createManualRuntimeServices({ origin: '2026-10-18T00:00:00.000Z' });
  const held: HostState = {
    live: new Map(),
    contexts: new Map(),
    reviews: [],
    aborted: [],
    durable: { status: 'requested' },
    liveTasksOfContextsCalls: 0,
    childCancelled: [],
    childOutcome: 'requested',
    durableCancelled: [],
    claimedElsewhere: new Set(),
    ...state,
  };
  const diagnostics: string[] = [];
  const host: TaskRegistryHost = {
    liveTask: (taskId) => held.live.get(taskId),
    liveTasksOfContexts: (contextIds) => {
      held.liveTasksOfContextsCalls += 1;
      const grouped = new Map<string, { taskId: string; phase: LiveTask['phase'] }[]>();
      for (const [taskId, task] of held.live) {
        const contextId = held.contexts.get(taskId);
        if (contextId === undefined || !contextIds.includes(contextId)) continue;
        grouped.set(contextId, [...(grouped.get(contextId) ?? []), { taskId, phase: task.phase }]);
      }
      return grouped;
    },
    pendingReviews: () => held.reviews,
    currentIncarnation: async () => 'incarnation-1',
    abort: (taskId) => {
      held.aborted.push(taskId);
      const live = held.live.get(taskId);
      if (live) held.live.set(taskId, { ...live, phase: 'aborting' });
      if (held.abortOutcome !== undefined) return held.abortOutcome;
      return live === undefined ? 'not-found' : 'requested';
    },
    cancelChild: async (child) => {
      held.childCancelled.push(child);
      return held.childOutcome;
    },
    cancelDurable: async (taskId) => {
      held.durableCancelled.push(taskId);
      return held.durable;
    },
    // The claim's holder record lives in the registry's own store here, as Weft's lives in the
    // store Bureau's registry shares; it is read before `elsewhere` is judged, as the Bureau does.
    claimFence: async (taskId) => {
      const key = `claim-holder:${taskId}`;
      const expectedValue = await kv.get(key);
      const elsewhere = held.claimedElsewhere.has(taskId);
      await held.afterClaimRead?.(taskId);
      return { elsewhere, holder: { key, expectedValue } };
    },
    sleep: (milliseconds) =>
      new Promise<void>((resolve) => {
        runtime.timers.setTimeout(resolve, milliseconds);
      }),
  };
  const kv = options.kv ?? textValueStore(new MemoryStorage());
  const registry = createTaskRegistry({
    kv,
    clock: runtime.clock,
    identifiers: runtime.identifiers,
    host,
    diagnose: (message) => diagnostics.push(message),
    onSettled: options.onSettled,
    onCleanupAcknowledged: options.onCleanupAcknowledged,
    ...(options.processId === undefined ? {} : { processId: options.processId }),
  });
  return { registry, kv, host, held, runtime, diagnostics };
}

const running: LiveTask = {
  phase: 'running',
  finishReason: undefined,
  error: undefined,
  updatedAt: undefined,
};

async function admit(
  registry: ReturnType<typeof build>['registry'],
  taskId: string,
  overrides: Partial<Parameters<ReturnType<typeof build>['registry']['recordAdmission']>[0]> = {},
) {
  await registry.recordAdmission({
    taskId,
    contextId: 'context-1',
    incarnation: 'incarnation-1',
    agentName: 'assistant',
    owner: OWNER,
    origin: { kind: 'api' },
    message: `message of ${taskId}`,
    ...overrides,
  });
}

/** One field of a task's view, or `undefined` for a task with none. */
async function viewField<K extends keyof TaskView>(
  registry: ReturnType<typeof build>['registry'],
  taskId: string,
  key: K,
): Promise<TaskView[K] | undefined> {
  const view = await registry.get(taskId);
  return view?.[key];
}

/** One field of a task's record as stored, or `undefined` for a task with none. */
async function recordField<K extends keyof TaskRecord>(
  registry: ReturnType<typeof build>['registry'],
  taskId: string,
  key: K,
): Promise<TaskRecord[K] | undefined> {
  const record = await registry.record(taskId);
  return record?.[key];
}

describe('the task record keys', () => {
  const OTHER_PREFIXES = [
    'bureau-catalog-run:',
    'bureau-child:',
    'bureau-delegation:',
    'bureau-goal:',
    'bureau-steering-run:',
    'command-ledger:v1',
    // The respond command's own ledger, a sibling of run creation's.
    'command-ledger:tasks-respond:v1',
    // Pull request #359's AG-UI lease records.
    'ag-ui-lease:v1:',
    'agent-session:',
    'agent-session-v2:body:',
    'agent-session-outbox:',
    'asset:v1:',
    'audit:v1:',
    'audit-dedupe:v1:',
    'audit-retention:v1:',
    'audit-sequence:v1:',
    'durable-run:',
    'goal:',
    'outbox-dedupe:',
    'schedule:',
    'session:',
    'session-deletion-owner:v1:',
    'session-input-identity:v1',
    'session-input-open:v2:',
    'steering-key:v1',
    'steering-log:v1',
    'webhook-delivery:v1:',
    ...WEFT_RESERVED_KEY_PREFIXES,
  ];

  it('are disjoint from each other and from every other prefix the Bureau stores under', () => {
    const ours = [TASK_RECORD_KEY_PREFIX, TASK_CONTEXT_INDEX_KEY_PREFIX];
    expect(TASK_RECORD_KEY_PREFIX.startsWith(TASK_CONTEXT_INDEX_KEY_PREFIX)).toBe(false);
    expect(TASK_CONTEXT_INDEX_KEY_PREFIX.startsWith(TASK_RECORD_KEY_PREFIX)).toBe(false);
    for (const prefix of ours) {
      for (const other of OTHER_PREFIXES) {
        expect(prefix.startsWith(other), `${prefix} starts with ${other}`).toBe(false);
        expect(other.startsWith(prefix), `${other} starts with ${prefix}`).toBe(false);
      }
    }
  });
});

describe('recordAdmission and history', () => {
  it('preserves a reserved task against a stale claimant and rejects identity collisions', async () => {
    const { registry } = build();
    await admit(registry, 'reserved-run', { reservationFence: 1 });
    await admit(registry, 'reserved-run', { reservationFence: 2 });
    await registry.discard('reserved-run', 1);
    expect(await registry.get('reserved-run')).toMatchObject({ id: 'reserved-run', owner: OWNER });
    expect(await registry.history('reserved-run')).toHaveLength(1);
    expect(
      await rejectionOf(admit(registry, 'reserved-run', { reservationFence: 1 })),
    ).toBeInstanceOf(Error);
    expect(
      await rejectionOf(admit(registry, 'reserved-run', { reservationFence: 3, owner: 'other' })),
    ).toBeInstanceOf(Error);
    await registry.discard('reserved-run', 2);
    expect(await registry.get('reserved-run')).toBeUndefined();
  });
  it('records the originating user message as the task history, with its own message identifier', async () => {
    const { registry } = build();
    await admit(registry, 'run-1', { message: 'Please plan my trip' });

    const history = await registry.history('run-1');

    expect(history).toHaveLength(1);
    expect(history?.[0]).toMatchObject({ role: 'user', text: 'Please plan my trip' });
    expect(history?.[0]?.messageId).toMatch(/task-message-/);
  });

  it('records no history entry for a task admitted without a message, and nothing for an unknown task', async () => {
    const { registry } = build();
    await admit(registry, 'run-1', { message: undefined });

    expect(await registry.history('run-1')).toEqual([]);
    expect(await registry.history('run-unknown')).toBeUndefined();
  });

  it('writes a record once: admitting the same run again leaves the first', async () => {
    const { registry } = build();
    await admit(registry, 'run-1', { message: 'first' });
    await admit(registry, 'run-1', { message: 'second' });

    const history = await registry.history('run-1');
    expect(history?.[0]?.text).toBe('first');
  });

  it('does not admit a task after its continuation fence was recorded', async () => {
    const { registry, kv } = build();
    await kv.set('continuation-fence:run-1', 'retired');

    const rejected = await admit(registry, 'run-1', {
      admissionFence: 'continuation-fence:run-1',
    }).then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(rejected).toBeInstanceOf(Error);
    expect((rejected as Error).message).toContain('was fenced off');
    expect(await registry.record('run-1')).toBeUndefined();
  });

  it('keeps every originating message out of a view', async () => {
    const { registry, held } = build();
    await admit(registry, 'run-1', { message: 'a private request' });
    held.live.set('run-1', running);

    expect(JSON.stringify(await registry.get('run-1'))).not.toContain('a private request');
  });

  it('empties the history of one incarnation of a context and keeps status and cleanup', async () => {
    const { registry } = build();
    await admit(registry, 'run-old', { incarnation: 'old', message: 'old text' });
    await admit(registry, 'run-new', { incarnation: 'incarnation-1', message: 'new text' });
    await registry.recordSettled('run-old', {
      at: '2026-10-18T00:00:01.000Z',
      status: 'completed',
      finishReason: 'stop-condition',
      message: null,
    });

    expect(await registry.clearHistory('context-1', 'old')).toBe(1);

    expect(await registry.history('run-old')).toEqual([]);
    const old = await registry.record('run-old');
    const fresh = await registry.history('run-new');
    expect(old?.settled?.status).toBe('completed');
    expect(fresh?.[0]?.text).toBe('new text');
  });
});

describe('originatingMessageText', () => {
  it('reads text input, the text parts of a part list, and the latest visible user row of a conversation', () => {
    expect(originatingMessageText('hello')).toBe('hello');
    expect(
      originatingMessageText([
        { type: 'text', text: 'one' },
        { type: 'image', source: { kind: 'url', url: 'https://example.test/a.png' } } as never,
        { type: 'text', text: 'two' },
      ]),
    ).toBe('one\ntwo');
    const message = (id: string, role: string, content: string, hidden = false) => ({
      id,
      role,
      content,
      hidden,
      position: 0,
      createdAt: '',
      metadata: {},
    });
    expect(
      originatingMessageText({
        conversation: {
          ids: ['a', 'b', 'c'],
          messages: {
            a: message('a', 'user', 'first'),
            b: message('b', 'assistant', 'reply'),
            c: message('c', 'user', 'hidden', true),
          },
        } as never,
      }),
    ).toBe('first');
  });
});

describe('views', () => {
  it('maps a live run, a settled record, and a pending review onto the task states', async () => {
    const { registry, held } = build();
    await admit(registry, 'run-working');
    await admit(registry, 'run-waiting');
    await admit(registry, 'run-done');
    await admit(registry, 'run-failed');
    await admit(registry, 'run-canceled');
    await admit(registry, 'run-submitted');
    held.live.set('run-working', running);
    held.live.set('run-waiting', running);
    held.live.set('run-submitted', { ...running, phase: 'submitted' });
    held.live.set('run-done', {
      phase: 'completed',
      finishReason: 'stop-condition',
      error: undefined,
      updatedAt: Date.parse('2026-10-18T00:00:05.000Z'),
    });
    held.live.set('run-failed', {
      phase: 'completed',
      finishReason: 'maximum-steps',
      error: undefined,
      updatedAt: undefined,
    });
    held.live.set('run-canceled', {
      phase: 'aborted',
      finishReason: 'aborted',
      error: undefined,
      updatedAt: undefined,
    });
    held.reviews = [humanWait('run-waiting')];

    const statuses = Object.fromEntries(
      await Promise.all(
        ['working', 'waiting', 'done', 'failed', 'canceled', 'submitted'].map(async (name) => {
          const view = await registry.get(`run-${name}`);
          return [name, view?.status] as const;
        }),
      ),
    );

    expect(statuses).toEqual({
      working: 'working',
      waiting: 'input-required',
      done: 'completed',
      failed: 'failed',
      canceled: 'canceled',
      submitted: 'submitted',
    });
    const waiting = await registry.get('run-waiting');
    expect(waiting?.openWaits).toEqual([
      {
        kind: 'human-wait',
        reviewId: 'human-wait:run-waiting:human-response:0',
        signalName: 'human-response',
      },
    ]);
    const failed = await registry.get('run-failed');
    const done = await registry.get('run-done');
    expect(failed?.statusMessage).toBe('maximum-steps');
    expect(done?.updatedAt).toBe('2026-10-18T00:00:05.000Z');
  });

  it('reads a task this process holds no run for from its settlement', async () => {
    const { registry } = build();
    await admit(registry, 'run-1');
    await registry.recordSettled('run-1', {
      at: '2026-10-18T01:00:00.000Z',
      status: 'failed',
      finishReason: 'error',
      message: 'boom',
    });

    expect(await registry.get('run-1')).toMatchObject({
      status: 'failed',
      finishReason: 'error',
      statusMessage: 'boom',
      updatedAt: '2026-10-18T01:00:00.000Z',
    });
  });

  describe('the notification outbox (COR-1945)', () => {
    const settlement = (status: 'failed' | 'completed' | 'canceled') => ({
      at: '2026-10-18T01:00:00.000Z',
      status,
      finishReason: status === 'failed' ? 'error' : 'stop-condition',
      message: status === 'failed' ? 'boom' : null,
    });

    it('commits the entry of a run that failed in the same batch as its settlement, once', async () => {
      const batches: { keys: string[] }[] = [];
      const memory = textValueStore(new MemoryStorage());
      const kv: ConditionalTextValueStore = {
        ...memory,
        conditionalBatch: async (conditions, operations) => {
          batches.push({ keys: operations.map((operation) => operation.key) });
          return memory.conditionalBatch(conditions, operations);
        },
      };
      const { registry } = build(undefined, { kv });
      await admit(registry, 'run-1');
      batches.length = 0;

      await registry.recordSettled('run-1', settlement('failed'));
      await registry.recordSettled('run-1', settlement('failed'));

      const outboxKey = notificationOutboxKey('run-1');
      const settledBatches = batches.filter((batch) => batch.keys.includes(outboxKey));
      expect(settledBatches).toHaveLength(1);
      expect(settledBatches[0]?.keys).toContain('bureau-task:v1:run-1');
      expect(await kv.list('bureau-notification:v1:o:')).toEqual([outboxKey]);
    });

    it.each(['completed', 'canceled'] as const)(
      'writes no entry for a run that %s',
      async (status) => {
        const { registry, kv } = build();
        await admit(registry, 'run-1');

        await registry.recordSettled('run-1', settlement(status));

        expect(await kv.list('bureau-notification:v1:o:')).toEqual([]);
      },
    );

    it('writes no entry when the settlement did not commit', async () => {
      const { registry, kv } = build();

      expect(await registry.recordSettled('absent', settlement('failed'))).toBe(false);
      expect(await kv.list('bureau-notification:v1:o:')).toEqual([]);
    });
  });

  it('maps finish reasons onto settled states', () => {
    expect(settledTaskState('completed', 'stop-condition')).toBe('completed');
    expect(settledTaskState('completed', 'elicitation-denied')).toBe('failed');
    expect(settledTaskState('completed', 'tripwire')).toBe('failed');
    expect(settledTaskState('completed', 'budget-exceeded')).toBe('failed');
    expect(settledTaskState('completed', 'aborted')).toBe('canceled');
    expect(settledTaskState('error', undefined)).toBe('failed');
    expect(settledTaskState('aborted', undefined)).toBe('canceled');
  });
});

describe('list', () => {
  it('filters by owner, agent, status and context, newest first, and pages with nextOffset', async () => {
    const { registry, held, runtime } = build();
    for (const [index, owner] of [OWNER, OWNER, 'api-key:bob', OWNER].entries()) {
      runtime.setTime(Date.parse('2026-10-18T00:00:00.000Z') + index * 1000);
      await admit(registry, `run-${index}`, {
        owner,
        agentName: index === 3 ? 'writer' : 'assistant',
        contextId: index === 1 ? 'context-2' : 'context-1',
      });
      held.live.set(`run-${index}`, running);
    }

    const own = await registry.enumerate({ owner: OWNER, limit: 50, offset: 0 });
    const everyone = await registry.enumerate({ limit: 50, offset: 0 });
    const writer = await registry.enumerate({ agentName: 'writer', limit: 50, offset: 0 });
    const context = await registry.enumerate({ contextId: 'context-1', limit: 50, offset: 0 });
    const paged = await registry.enumerate({ limit: 2, offset: 0 });
    const last = await registry.enumerate({ limit: 2, offset: 2 });
    const none = await registry.enumerate({ status: 'completed', limit: 50, offset: 0 });

    expect(own.tasks.map((task) => task.id)).toEqual(['run-3', 'run-1', 'run-0']);
    expect(everyone.tasks).toHaveLength(4);
    expect(writer.tasks.map((task) => task.id)).toEqual(['run-3']);
    expect(context.tasks.map((task) => task.id)).toEqual(['run-3', 'run-2', 'run-0']);
    expect(paged.nextOffset).toBe(2);
    expect(last.nextOffset).toBeNull();
    expect(none.tasks).toEqual([]);
  });

  it('returns only the current incarnation of a context', async () => {
    const { registry } = build();
    await admit(registry, 'run-old', { incarnation: 'before-delete' });
    await admit(registry, 'run-new', { incarnation: 'incarnation-1' });

    const page = await registry.enumerate({ contextId: 'context-1', limit: 50, offset: 0 });

    expect(page.tasks.map((task) => task.id)).toEqual(['run-new']);
  });
});

describe('activityOf', () => {
  it('answers a whole page with one query to the host', async () => {
    const { registry, held } = build();
    held.contexts.set('run-1', 'context-1');
    held.contexts.set('run-2', 'context-2');
    held.contexts.set('run-3', 'context-3');
    held.live.set('run-1', running);
    held.live.set('run-2', running);
    held.live.set('run-3', { ...running, phase: 'completed' });
    held.reviews = [humanWait('run-2')];
    await admit(registry, 'run-1', { contextId: 'context-1' });
    await admit(registry, 'run-2', { contextId: 'context-2' });
    await admit(registry, 'run-3', { contextId: 'context-3' });

    const activity = await registry.activityOf([
      'context-1',
      'context-2',
      'context-3',
      'context-4',
    ]);

    expect(held.liveTasksOfContextsCalls).toBe(1);
    expect([...activity]).toEqual([
      ['context-1', 'running'],
      ['context-2', 'awaiting-input'],
      ['context-3', 'idle'],
      ['context-4', 'idle'],
    ]);
  });

  async function activityWith(
    tasks: ReadonlyArray<readonly [string, LiveTask['phase']]>,
    parked: readonly string[],
  ) {
    const { registry, held } = build();
    for (const [taskId, phase] of tasks) {
      held.contexts.set(taskId, 'context-1');
      held.live.set(taskId, { ...running, phase });
      await admit(registry, taskId, { contextId: 'context-1' });
    }
    held.reviews = parked.map((taskId) => humanWait(taskId));
    const activity = await registry.activityOf(['context-1']);
    return activity.get('context-1');
  }

  it('is decided by the context’s latest task alone: an older parked task does not hold a newer working one', async () => {
    expect(
      await activityWith(
        [
          ['run-old', 'running'],
          ['run-new', 'running'],
        ],
        ['run-old'],
      ),
    ).toBe('running');
    expect(
      await activityWith(
        [
          ['run-old', 'running'],
          ['run-new', 'running'],
        ],
        ['run-new'],
      ),
    ).toBe('awaiting-input');
  });

  it('reads idle when the latest task has ended, whatever an older task is still doing', async () => {
    expect(
      await activityWith(
        [
          ['run-old', 'running'],
          ['run-new', 'completed'],
        ],
        [],
      ),
    ).toBe('idle');
  });

  it('counts only the tasks of the incarnation it is asked about, and the one the context has now by default', async () => {
    const { registry, held } = build();
    // The context was deleted and created again: the old incarnation's task still lingers.
    held.contexts.set('run-old', 'context-1');
    held.contexts.set('run-new', 'context-1');
    held.live.set('run-old', running);
    held.live.set('run-new', { ...running, phase: 'completed' });
    await admit(registry, 'run-old', { contextId: 'context-1', incarnation: 'incarnation-0' });
    await admit(registry, 'run-new', { contextId: 'context-1', incarnation: 'incarnation-1' });

    const authorized = await registry.activityOf(
      ['context-1'],
      new Map([['context-1', 'incarnation-1']]),
    );
    const previous = await registry.activityOf(
      ['context-1'],
      new Map([['context-1', 'incarnation-0']]),
    );
    const current = await registry.activityOf(['context-1']);

    expect(authorized.get('context-1')).toBe('idle');
    expect(previous.get('context-1')).toBe('running');
    expect(current.get('context-1')).toBe('idle');
  });

  it('agrees with list about which tasks belong to a context, catalog records included', async () => {
    const { registry, held } = build();
    held.contexts.set('run-catalog', 'context-1');
    held.live.set('run-catalog', running);
    // A catalog record has no incarnation; the context has a session, so neither read counts it.
    await admit(registry, 'run-catalog', { contextId: 'context-1', incarnation: '' });

    const activity = await registry.activityOf(['context-1']);
    const listed = await registry.enumerate({ contextId: 'context-1', limit: 10, offset: 0 });

    expect(listed.tasks).toEqual([]);
    expect(activity.get('context-1')).toBe('idle');
  });
});

describe('cleanup states', () => {
  it('maps every acknowledgement onto a cleanup state', () => {
    expect(cleanupStateOf({ status: 'not-required' })).toBe('cleaned-up');
    expect(cleanupStateOf({ status: 'completed' })).toBe('cleaned-up');
    expect(cleanupStateOf({ status: 'failed' })).toBe('cleanup-failed');
    expect(cleanupStateOf({ status: 'unresolved', reason: 'timed-out' })).toBe(
      'cleanup-unresolved',
    );
    expect(cleanupStateOf({ status: 'unresolved', reason: 'unreachable' })).toBe(
      'cleanup-unresolved',
    );
    expect(cleanupStateOf({ status: 'unresolved', reason: 'persistence-failed' })).toBe(
      'cleanup-unresolved',
    );
    expect(cleanupStateOf({ status: 'unresolved', reason: 'unknown-effect' })).toBe(
      'unknown-outcome',
    );
  });

  it('aggregates by the least settled state, and treats a request or a stop with no evidence conservatively', () => {
    expect(aggregateCleanup([])).toBeUndefined();
    expect(aggregateCleanup(['cleaned-up'])).toBe('cleaned-up');
    expect(aggregateCleanup(['cleaned-up', 'cleanup-failed'])).toBe('cleanup-failed');
    expect(aggregateCleanup(['cleanup-failed', 'unknown-outcome'])).toBe('unknown-outcome');
    expect(aggregateCleanup(['unknown-outcome', 'cleanup-unresolved'])).toBe('cleanup-unresolved');
    expect(aggregateCleanup(['cleanup-unresolved', 'cleanup-pending', 'cleaned-up'])).toBe(
      'cleanup-pending',
    );
    expect(aggregateCleanup(['cancel-requested', 'cleaned-up'])).toBe('cleanup-pending');
    expect(aggregateCleanup(['canceled', 'cleaned-up'])).toBe('cleanup-unresolved');
  });
});

describe('cancel of a subordinate task (COR-1868)', () => {
  const CHILD = { kind: 'agent', parentRunId: 'run-parent', agentName: 'planner' } as const;
  const ATTEMPT = { kind: 'goal', goalRunId: 'g1', attemptId: 'g1:a0' } as const;
  const STEP = { kind: 'parent', parentRunId: 'instance-1' } as const;

  it('stops a child through the topology that owns it, and never cancels the engine run itself', async () => {
    const { registry, held } = build();
    await admit(registry, 'child-1', { origin: CHILD, incarnation: '' });

    const outcome = await registry.cancel('child-1', 0);

    expect(outcome).toEqual({ receipt: 'cancel-requested' });
    expect(held.childCancelled).toEqual([{ parentRunId: 'run-parent', childRunId: 'child-1' }]);
    expect(held.aborted).toEqual([]);
    expect(held.durableCancelled).toEqual([]);
  });

  it.each(['already-terminal', 'not-found'] as const)(
    'rejects a child the topology answers %s for, as already terminal',
    async (childOutcome) => {
      const { registry, held } = build({ childOutcome });
      await admit(registry, 'child-1', { origin: CHILD, incarnation: '' });

      expect(await registry.cancel('child-1', 0)).toEqual({
        receipt: 'rejected',
        reason: 'already-terminal',
      });
      expect(held.durableCancelled).toEqual([]);
    },
  );

  it('does not ask the topology about a child whose task already ended', async () => {
    const { registry, held } = build();
    await admit(registry, 'child-1', { origin: CHILD, incarnation: '' });
    await registry.recordSettled('child-1', {
      at: '2026-10-18T00:00:09.000Z',
      status: 'completed',
      finishReason: 'stop-condition',
      message: null,
    });

    expect(await registry.cancel('child-1', 0)).toEqual({
      receipt: 'rejected',
      reason: 'already-terminal',
    });
    expect(held.childCancelled).toEqual([]);
    expect(held.durableCancelled).toEqual([]);
  });

  it('stops nothing for a child whose origin this release cannot read', async () => {
    const { registry, held } = build();
    await admit(registry, 'child-1', {
      origin: { kind: 'agent', parentRunId: 7 },
      incarnation: '',
    });

    const outcome = await registry.cancel('child-1', 0);

    expect(outcome).toEqual({ receipt: 'rejected', reason: 'already-terminal' });
    expect(held.childCancelled).toEqual([]);
    expect(held.durableCancelled).toEqual([]);
  });

  it.each([
    ['a goal attempt', ATTEMPT, 'owned-by-goal'],
    ['a workflow step', STEP, 'owned-by-workflow'],
  ] as const)(
    'refuses %s as %s, unsettled or settled, and reaches no run',
    async (_label, origin, reason) => {
      const { registry, held } = build();
      await admit(registry, 'task-1', { origin, incarnation: '' });

      const unsettled = await registry.cancel('task-1', 0);
      await registry.recordSettled('task-1', {
        at: '2026-10-18T00:00:09.000Z',
        status: 'completed',
        finishReason: 'stop-condition',
        message: null,
      });
      const settled = await registry.cancel('task-1', 0);

      expect(unsettled).toEqual({ receipt: 'rejected', reason });
      expect(settled).toEqual({ receipt: 'rejected', reason });
      expect(held.aborted).toEqual([]);
      expect(held.durableCancelled).toEqual([]);
      expect(held.childCancelled).toEqual([]);
    },
  );
});

describe('cancel', () => {
  function settle(registry: ReturnType<typeof build>['registry'], taskId: string) {
    return registry.recordSettled(taskId, {
      at: '2026-10-18T00:00:09.000Z',
      status: 'completed',
      finishReason: 'stop-condition',
      message: null,
    });
  }

  it('is not found for a task with no record', async () => {
    const { registry } = build();

    expect(await registry.cancel('run-unknown', 0)).toBeUndefined();
  });

  it('stays canceled when its run finishes on the host that held it', async () => {
    const { registry } = build();
    await admit(registry, 'run-1');
    expect(await registry.cancel('run-1', 0)).toEqual({ receipt: 'canceled' });

    await settle(registry, 'run-1');

    expect(await registry.record('run-1')).toMatchObject({
      settled: { status: 'canceled', finishReason: 'aborted' },
      cleanup: 'canceled',
    });
  });

  it('answers cancel-requested without waiting, and then the settled cleanup state', async () => {
    const { registry, held } = build();
    await admit(registry, 'run-1');
    held.live.set('run-1', running);
    let acknowledge: (value: { status: 'completed' }) => void = () => undefined;
    const closed = new Promise<{ status: 'completed' }>((resolve) => {
      acknowledge = resolve;
    });
    const watching = registry.watchCleanup('run-1', closed);

    const pending = await registry.cancel('run-1', 0);
    acknowledge({ status: 'completed' });
    await watching;
    held.live.set('run-1', { ...running, phase: 'aborted', finishReason: 'aborted' });
    const settledOutcome = await registry.cancel('run-1', 0);

    expect(pending).toEqual({ receipt: 'cancel-requested' });
    expect(held.aborted).toContain('run-1');
    expect(settledOutcome).toEqual({ receipt: 'cleaned-up' });
  });

  it('waits for the acknowledgement up to waitMilliseconds, and reports cleanup-pending when the wait elapses first', async () => {
    const { registry, held, runtime } = build();
    await admit(registry, 'run-1');
    held.live.set('run-1', running);
    void registry.watchCleanup('run-1', new Promise(() => undefined));

    const outcome = registry.cancel('run-1', 1000);
    // The cancel has aborted the run, which reaches its terminal state at once.
    while (runtime.pendingTimers().length === 0) await Promise.resolve();
    held.live.set('run-1', { ...running, phase: 'aborted', finishReason: 'aborted' });
    await runtime.advance(1000);

    expect(await outcome).toEqual({ receipt: 'cleanup-pending' });
    expect(held.aborted).toContain('run-1');
  });

  it('reports each acknowledgement it waits for', async () => {
    const cases: Array<[Parameters<typeof cleanupStateOf>[0], TaskCleanupState]> = [
      [{ status: 'completed' }, 'cleaned-up'],
      [{ status: 'not-required' }, 'cleaned-up'],
      [{ status: 'failed' }, 'cleanup-failed'],
      [{ status: 'unresolved', reason: 'timed-out' }, 'cleanup-unresolved'],
      [{ status: 'unresolved', reason: 'unknown-effect' }, 'unknown-outcome'],
    ];
    for (const [acknowledgement, receipt] of cases) {
      const { registry, held } = build();
      await admit(registry, 'run-1');
      held.live.set('run-1', running);
      void registry.watchCleanup('run-1', Promise.resolve(acknowledgement));

      const outcome = await registry.cancel('run-1', 1000);

      expect(outcome).toEqual({ receipt });
    }
  });

  it('announces each acknowledgement once, after its write, and not for a task with no record (COR-1721)', async () => {
    const announced: Array<{ taskId: string; cleanup: TaskCleanupState }> = [];
    // What the record held when each announcement was made: the write has already landed.
    const storedAtAnnouncement: Array<Promise<TaskCleanupState | undefined>> = [];
    const { registry } = build(undefined, {
      onCleanupAcknowledged: (taskId, cleanup) => {
        announced.push({ taskId, cleanup });
        storedAtAnnouncement.push(registry.record(taskId).then((record) => record?.cleanup));
      },
    });
    await admit(registry, 'run-1');
    await admit(registry, 'run-2');

    await registry.watchCleanup('run-1', Promise.resolve({ status: 'completed' }));
    await registry.watchCleanup('run-1', Promise.resolve({ status: 'failed' }));
    await registry.watchCleanup(
      'run-2',
      Promise.resolve({ status: 'unresolved', reason: 'unknown-effect' }),
    );
    await registry.watchCleanup('run-missing', Promise.resolve({ status: 'completed' }));
    await registry.flush();

    expect(announced).toEqual([
      { taskId: 'run-1', cleanup: 'cleaned-up' },
      { taskId: 'run-2', cleanup: 'unknown-outcome' },
    ]);
    expect(await Promise.all(storedAtAnnouncement)).toEqual(['cleaned-up', 'unknown-outcome']);
  });

  it('diagnoses a throwing cleanup listener and still resolves the cleanup state (COR-1721)', async () => {
    const { registry, diagnostics } = build(undefined, {
      onCleanupAcknowledged: () => {
        throw new Error('listener failed');
      },
    });
    await admit(registry, 'run-1');

    const state = await registry.watchCleanup('run-1', Promise.resolve({ status: 'completed' }));

    expect(state).toBe('cleaned-up');
    expect(diagnostics).toContain('Could not announce the cleanup of task "run-1"');
  });

  it('keeps the acknowledgement’s status and reason on the record, and never its error', async () => {
    const { registry } = build();
    await admit(registry, 'run-1');
    await admit(registry, 'run-2');

    await registry.watchCleanup(
      'run-1',
      Promise.resolve({ status: 'unresolved', reason: 'unreachable', error: new Error('secret') }),
    );
    await registry.watchCleanup('run-2', Promise.resolve({ status: 'failed', error: 'detail' }));
    await registry.flush();

    const unresolved = await registry.record('run-1');
    const failed = await registry.record('run-2');
    expect(unresolved?.cleanupAcknowledgement).toEqual({
      status: 'unresolved',
      reason: 'unreachable',
    });
    expect(failed?.cleanupAcknowledgement).toEqual({ status: 'failed' });
  });

  it('rejects a task that finished without being canceled, and reports a repeated cancel of a canceled one', async () => {
    const { registry, held } = build();
    await admit(registry, 'run-done');
    await settle(registry, 'run-done');
    await admit(registry, 'run-canceled');
    held.live.set('run-canceled', { ...running, phase: 'aborted', finishReason: 'aborted' });
    void registry.watchCleanup('run-canceled', Promise.resolve({ status: 'completed' }));
    await registry.watchCleanup('run-canceled', Promise.resolve({ status: 'completed' }));

    expect(await registry.cancel('run-done', 0)).toEqual({
      receipt: 'rejected',
      reason: 'already-terminal',
    });
    expect(await registry.cancel('run-canceled', 0)).toEqual({ receipt: 'cleaned-up' });
    expect(await registry.cancel('run-canceled', 0)).toEqual({ receipt: 'cleaned-up' });
  });

  it('rejects a cancel that loses to the run completing between the live check and the abort', async () => {
    const { registry, held } = build();
    await admit(registry, 'run-1');
    held.live.set('run-1', running);
    // The run ends after the registry saw it running, so the abort finds it over.
    held.abortOutcome = 'already-terminal';

    const outcome = await registry.cancel('run-1', 0);

    expect(outcome).toEqual({ receipt: 'rejected', reason: 'already-terminal' });
  });

  it('answers a repeated cancel at once while the cleanup is still pending, whatever the wait', async () => {
    const { registry, held, runtime } = build();
    await admit(registry, 'run-1');
    held.live.set('run-1', running);
    void registry.watchCleanup('run-1', new Promise(() => undefined));
    held.live.set('run-1', { ...running, phase: 'aborted', finishReason: 'aborted' });

    const immediate = await registry.cancel('run-1', 0);
    const waiting = registry.cancel('run-1', 1000);
    for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();
    await runtime.advance(1000);
    const waited = await waiting;

    expect(immediate).toEqual({ receipt: 'cleanup-pending' });
    expect(waited).toEqual({ receipt: 'cleanup-pending' });
  });

  it('keeps the answer whichever of two settlements of one task lands last', async () => {
    const withAnswer = {
      at: '2026-10-18T00:00:09.000Z',
      status: 'completed' as const,
      finishReason: 'stop-condition',
      message: null,
      answer: { text: 'the answer', truncated: false },
    };
    const withoutAnswer = { ...withAnswer, answer: undefined };
    for (const order of [
      [withoutAnswer, withAnswer],
      [withAnswer, withoutAnswer],
    ]) {
      const { registry } = build();
      await admit(registry, 'run-1', { incarnation: '' });
      for (const settlement of order) await registry.recordSettled('run-1', settlement);

      const record = await registry.record('run-1');

      expect(record?.settled?.answer).toEqual({ text: 'the answer', truncated: false });
    }
  });

  it('announces settlement only after the committed write and only once', async () => {
    const release = Promise.withResolvers<void>();
    const base = textValueStore(new MemoryStorage());
    let hold = false;
    const kv = new Proxy(base, {
      get(target, property, receiver) {
        if (property !== 'conditionalBatch') return Reflect.get(target, property, receiver);
        return async (...args: Parameters<typeof base.conditionalBatch>) => {
          if (hold) await release.promise;
          return base.conditionalBatch(...args);
        };
      },
    });
    const events: string[] = [];
    const { registry } = build(undefined, {
      kv,
      onSettled: async (record) => {
        events.push(record.taskId);
      },
    });
    await admit(registry, 'run-1');
    hold = true;
    const writing = registry.recordSettled('run-1', {
      at: '2026-10-18T00:00:09.000Z',
      status: 'completed',
      finishReason: 'stop-condition',
      message: null,
    });
    await Promise.resolve();
    expect(events).toEqual([]);

    hold = false;
    release.resolve();
    await writing;
    await registry.recordSettled('run-1', {
      at: '2026-10-18T00:00:10.000Z',
      status: 'completed',
      finishReason: 'stop-condition',
      message: null,
    });

    expect(events).toEqual(['run-1']);
  });

  it('stores an answer on a catalog task’s record only, never on a session task’s', async () => {
    const { registry } = build();
    await admit(registry, 'run-catalog', { incarnation: '' });
    await admit(registry, 'run-session', { incarnation: 'incarnation-1' });
    const settlement = {
      at: '2026-10-18T00:00:09.000Z',
      status: 'completed' as const,
      finishReason: 'stop-condition',
      message: null,
      answer: { text: 'SESSION-ANSWER', truncated: false },
    };

    await registry.recordSettled('run-catalog', settlement);
    await registry.recordSettled('run-session', settlement);

    const catalog = await registry.record('run-catalog');
    const session = await registry.record('run-session');
    expect(catalog?.settled?.answer).toBeDefined();
    expect(session?.settled?.answer).toBeUndefined();
  });

  it('lets a shutdown wait for the settlement and cleanup writes in flight', async () => {
    const { registry } = build();
    await admit(registry, 'run-1');
    const writing = registry.recordSettled('run-1', {
      at: '2026-10-18T00:00:09.000Z',
      status: 'completed',
      finishReason: 'stop-condition',
      message: null,
    });

    await registry.flush();

    await writing;
    const record = await registry.record('run-1');
    expect(record?.settled?.status).toBe('completed');
  });

  it('lists the records no settlement has been written for', async () => {
    const { registry } = build();
    await admit(registry, 'run-open');
    await admit(registry, 'run-done');
    await settle(registry, 'run-done');

    const open = await registry.unsettled();

    expect(open.map((record) => record.taskId)).toEqual(['run-open']);
  });

  it('answers a repeated cancel of a durable run it stopped as canceled, and records that on the task', async () => {
    const { registry } = build();
    await admit(registry, 'run-1');

    const first = await registry.cancel('run-1', 0);
    const repeat = await registry.cancel('run-1', 0);
    const view = await registry.get('run-1');

    expect(first).toEqual({ receipt: 'canceled' });
    expect(repeat).toEqual({ receipt: 'canceled' });
    expect(view?.cleanup).toBe('canceled');
  });

  it('cancels a durable run this process holds no live run for', async () => {
    const settled: string[] = [];
    const requested = build(undefined, {
      onSettled: async (record) => {
        settled.push(record.taskId);
      },
    });
    await admit(requested.registry, 'run-1');
    expect(settled).toEqual([]);

    expect(await requested.registry.cancel('run-1', 0)).toEqual({ receipt: 'canceled' });
    const afterwards = await requested.registry.get('run-1');
    expect(afterwards?.status).toBe('canceled');
    expect(settled).toEqual(['run-1']);
    expect(await requested.registry.cancel('run-1', 0)).toEqual({ receipt: 'canceled' });
    expect(settled).toEqual(['run-1']);

    const base = textValueStore(new MemoryStorage());
    let failWrites = false;
    const failingKv = new Proxy(base, {
      get(target, property, receiver) {
        if (property !== 'conditionalBatch') return Reflect.get(target, property, receiver);
        return async (...args: Parameters<typeof base.conditionalBatch>) => {
          if (failWrites) return false;
          return base.conditionalBatch(...args);
        };
      },
    });
    const failedSettled: string[] = [];
    const failed = build(undefined, {
      kv: failingKv,
      onSettled: async (record) => {
        failedSettled.push(record.taskId);
      },
    });
    await admit(failed.registry, 'run-2');
    failWrites = true;
    await rejectionOf(failed.registry.cancel('run-2', 0));
    expect(failedSettled).toEqual([]);
    const failedView = await failed.registry.get('run-2');
    expect(failedView?.status).toBe('working');

    const racedBase = textValueStore(new MemoryStorage());
    const firstSettled: string[] = [];
    const first = build(undefined, {
      kv: racedBase,
      onSettled: async (record) => {
        firstSettled.push(record.taskId);
      },
    });
    await admit(first.registry, 'run-3');
    let interleave = false;
    let interleaved = false;
    const racedKv = new Proxy(racedBase, {
      get(target, property, receiver) {
        if (property !== 'conditionalBatch') return Reflect.get(target, property, receiver);
        return async (...args: Parameters<typeof racedBase.conditionalBatch>) => {
          if (interleave && !interleaved) {
            interleaved = true;
            await first.registry.recordSettled('run-3', {
              at: '2026-10-18T00:00:10.000Z',
              status: 'completed',
              finishReason: 'stop-condition',
              message: null,
            });
            return false;
          }
          return target.conditionalBatch(...args);
        };
      },
    });
    const secondSettled: string[] = [];
    const second = build(undefined, {
      kv: racedKv,
      onSettled: async (record) => {
        secondSettled.push(record.taskId);
      },
    });
    interleave = true;
    expect(await second.registry.cancel('run-3', 0)).toEqual({ receipt: 'canceled' });
    expect(firstSettled).toEqual(['run-3']);
    expect(secondSettled).toEqual([]);

    const terminal = build({ durable: { status: 'already-terminal' } });
    await admit(terminal.registry, 'run-1');
    expect(await terminal.registry.cancel('run-1', 0)).toEqual({
      receipt: 'rejected',
      reason: 'already-terminal',
    });

    const failing = build({ durable: { status: 'failed', error: new Error('engine down') } });
    await admit(failing.registry, 'run-1');
    const failure = await rejectionOf(failing.registry.cancel('run-1', 0));
    expect((failure as Error).message).toBe('engine down');
  });
});

describe('remove and expire', () => {
  it('removes a record with its context index entry', async () => {
    const { registry, kv } = build();
    await admit(registry, 'run-1');

    await registry.remove('run-1');

    expect(await registry.get('run-1')).toBeUndefined();
    expect(await kv.list(TASK_RECORD_KEY_PREFIX)).toEqual([]);
    expect(await kv.list(TASK_CONTEXT_INDEX_KEY_PREFIX)).toEqual([]);
  });

  it('expires only settled records past the cutoff that no live run and no kept id holds', async () => {
    const { registry, held } = build();
    for (const id of ['old', 'recent', 'kept', 'live', 'unsettled']) await admit(registry, id);
    const settledAt = (iso: string) => ({
      at: iso,
      status: 'completed' as const,
      finishReason: 'stop-condition',
      message: null,
    });
    await registry.recordSettled('old', settledAt('2026-09-01T00:00:00.000Z'));
    await registry.recordSettled('recent', settledAt('2026-10-17T00:00:00.000Z'));
    await registry.recordSettled('kept', settledAt('2026-09-01T00:00:00.000Z'));
    await registry.recordSettled('live', settledAt('2026-09-01T00:00:00.000Z'));
    held.live.set('live', { ...running, phase: 'completed' });

    const removed = await registry.expire(
      Date.parse('2026-10-01T00:00:00.000Z'),
      new Set(['kept']),
    );

    expect(removed).toBe(1);
    expect(await registry.record('old')).toBeUndefined();
    for (const id of ['recent', 'kept', 'live', 'unsettled']) {
      expect(await registry.record(id), id).toBeDefined();
    }
  });
});

/** A stored task record, valid in every field, for a test to break one field of. */
function storedRecord(overrides: Record<string, unknown> = {}) {
  return {
    schemaVersion: 1,
    taskId: 'run-bad',
    contextId: 'context-1',
    incarnation: 'incarnation-1',
    agentName: 'assistant',
    owner: OWNER,
    createdAt: '2026-09-01T00:00:00.000Z',
    history: [],
    ...overrides,
  };
}

describe('a task record with a malformed field', () => {
  const settled = {
    at: '2026-09-01T00:00:00.000Z',
    status: 'completed',
    finishReason: 'stop-condition',
    message: null,
  };
  const MALFORMED: ReadonlyArray<readonly [string, Record<string, unknown>]> = [
    ['no agentName', { agentName: undefined }],
    ['a numeric agentName', { agentName: 7 }],
    ['an invalid createdAt', { createdAt: 'yesterday' }],
    [
      'a history entry without text',
      { history: [{ messageId: 'm', role: 'user', createdAt: '2026-09-01T00:00:00.000Z' }] },
    ],
    ['a settlement with an invalid timestamp', { settled: { ...settled, at: 'not a date' } }],
    ['a settlement with an unknown status', { settled: { ...settled, status: 'working' } }],
    ['a settlement with a numeric message', { settled: { ...settled, message: 4 } }],
    ['a settlement with a malformed answer', { settled: { ...settled, answer: { text: 1 } } }],
    ['an unknown cleanup state', { cleanup: 'tidy' }],
    ['an origin that is not an object', { origin: 'chat' }],
    ['an origin without a kind', { origin: { principal: 'p' } }],
    ['an origin with an empty kind', { origin: { kind: '' } }],
    ['a pending wakeup that is not an object', { pendingWakeup: 'soon' }],
    ['a pending wakeup without a time', { pendingWakeup: {} }],
    ['a pending wakeup with a time that is not a number', { pendingWakeup: { wakeAt: null } }],
    ['a model explanation with no text', { modelExplanation: { model: 'a/b', costUsd: null } }],
    [
      'a model explanation with a cost that is not a number',
      {
        modelExplanation: {
          text: 't',
          model: 'a/b',
          generatedAt: '2026-09-01T00:00:00.000Z',
          costUsd: 'free',
        },
      },
    ],
  ];

  it.each(MALFORMED)(
    'is isolated, never thrown and never pruned, and leaves the good rows listed: %s',
    async (_label, overrides) => {
      const { registry, kv, diagnostics } = build();
      await admit(registry, 'run-good');
      const key = `${TASK_RECORD_KEY_PREFIX}run-bad`;
      const raw = JSON.stringify(storedRecord(overrides));
      await kv.set(key, raw);

      const listed = await registry.enumerate({ limit: 50, offset: 0 });
      const got = await registry.get('run-bad');
      // Far in the future: a settlement timestamp read as 0 or NaN would qualify at once.
      const removed = await registry.expire(Date.parse('2030-01-01T00:00:00.000Z'), new Set());

      expect(listed.tasks.map((task) => task.id)).toEqual(['run-good']);
      expect(got).toBeUndefined();
      expect(removed).toBe(0);
      expect(await kv.get(key)).toBe(raw);
      expect(diagnostics.length).toBeGreaterThan(0);
    },
  );

  it('reads a record whose every field is well formed', async () => {
    const { registry, kv } = build();
    await kv.set(
      `${TASK_RECORD_KEY_PREFIX}run-bad`,
      JSON.stringify(storedRecord({ settled, cleanup: 'cleaned-up', agentName: null })),
    );

    const view = await registry.get('run-bad');
    expect(view?.status).toBe('completed');
  });
});

describe('a task’s origin', () => {
  const ORIGINS: ReadonlyArray<readonly [string, TaskOrigin]> = [
    ['chat', { kind: 'chat', contextId: 'context-1', agentName: 'assistant', principal: OWNER }],
    ['person', { kind: 'person', principal: OWNER, surface: 'palette' }],
    ['schedule', { kind: 'schedule', scheduleId: 'schedule-1', fireId: 'fire-1' }],
    [
      'manual schedule',
      { kind: 'schedule', scheduleId: 'schedule-1', fireId: 'fire-2', manual: true },
    ],
    ['api', { kind: 'api' }],
  ];

  it.each(ORIGINS)(
    'reads back the %s origin it was admitted with, identifiers included',
    async (_label, origin) => {
      const { registry, kv } = build();
      await admit(registry, 'run-1', { origin });

      const view = await registry.get('run-1');
      const record = await registry.record('run-1');
      expect(view?.origin).toEqual(origin);
      expect(record?.origin).toEqual(origin);
      // A stored record is JSON, so what was read is what a restart reads.
      const raw = await kv.get(`${TASK_RECORD_KEY_PREFIX}run-1`);
      expect((JSON.parse(raw ?? '{}') as { origin?: unknown }).origin).toEqual(origin);
    },
  );

  it('records no origin for an admission that has none, and reads it as null', async () => {
    const { registry, kv } = build();
    await admit(registry, 'run-1', { origin: undefined });

    const view = await registry.get('run-1');
    expect(view?.origin).toBeNull();
    const raw = await kv.get(`${TASK_RECORD_KEY_PREFIX}run-1`);
    expect(Object.hasOwn(JSON.parse(raw ?? '{}') as object, 'origin')).toBe(false);
  });

  it('reads a record stored before origins were kept as origin null, without a diagnostic', async () => {
    const { registry, kv, diagnostics } = build();
    // The shape every record had before COR-1867: no `origin` field at all.
    await kv.set(
      `${TASK_RECORD_KEY_PREFIX}run-old`,
      JSON.stringify(storedRecord({ taskId: 'run-old' })),
    );

    const view = await registry.get('run-old');
    const listed = await registry.enumerate({ limit: 50, offset: 0 });

    expect(view?.origin).toBeNull();
    expect(listed.tasks.map((task) => task.origin)).toEqual([null]);
    expect(diagnostics).toEqual([]);
  });
});

describe('a task record whose origin this release cannot read (COR-1867)', () => {
  const UNREADABLE_ORIGINS: ReadonlyArray<readonly [string, unknown]> = [
    ['a kind this release does not know', { kind: 'agent', parentRunId: 'run-0' }],
    ['a chat without its context', { kind: 'chat', agentName: 'a', principal: 'p' }],
    ['a person on an unknown surface', { kind: 'person', principal: 'p', surface: 'fax' }],
    ['a person with an empty principal', { kind: 'person', principal: '', surface: 'web' }],
    ['a schedule without its fire', { kind: 'schedule', scheduleId: 's' }],
    [
      'a schedule with manual false',
      { kind: 'schedule', scheduleId: 's', fireId: 'f', manual: false },
    ],
  ];

  it.each(UNREADABLE_ORIGINS)(
    'stays readable, settles, lists, and is removed, and its view shows origin null: %s',
    async (_label, origin) => {
      const { registry, kv, diagnostics } = build();
      const key = `${TASK_RECORD_KEY_PREFIX}run-other`;
      await kv.set(key, JSON.stringify(storedRecord({ taskId: 'run-other', origin })));

      const view = await registry.get('run-other');
      const listed = await registry.enumerate({ limit: 50, offset: 0 });
      const settled = await registry.recordSettled('run-other', {
        at: '2026-09-01T00:00:00.000Z',
        status: 'completed',
        finishReason: 'stop-condition',
        message: null,
      });
      const settledView = await registry.get('run-other');
      const stored = JSON.parse((await kv.get(key)) ?? '{}') as { origin?: unknown };

      expect(view?.origin).toBeNull();
      expect(listed.tasks.map((task) => task.id)).toEqual(['run-other']);
      expect(settled).toBe(true);
      expect(settledView?.status).toBe('completed');
      // Settling keeps the origin as written, so the release that wrote it still reads it.
      expect(stored.origin).toEqual(origin);

      await registry.remove('run-other');
      expect(await registry.record('run-other')).toBeUndefined();
      expect(diagnostics).toEqual([]);
    },
  );

  it('filters by the kind as stored, whether or not this release knows it', async () => {
    const { registry, kv } = build();
    await kv.set(
      `${TASK_RECORD_KEY_PREFIX}run-chat`,
      JSON.stringify(
        storedRecord({
          taskId: 'run-chat',
          origin: { kind: 'chat', agentName: 'a', principal: 'p' },
        }),
      ),
    );
    await admit(registry, 'run-api');

    const chats = await registry.enumerate({ limit: 50, offset: 0, origin: 'chat' });

    // The chat origin is malformed for this release, so it views null but still matches its kind.
    expect(chats.tasks.map((task) => task.id)).toEqual(['run-chat']);
    expect(chats.tasks[0]?.origin).toBeNull();
  });

  it('keeps a start that states an empty principal readable', async () => {
    const { registry } = build();
    const origin = { kind: 'person', principal: '', surface: 'web' } as const;
    await admit(registry, 'run-empty', { owner: '', origin });

    const view = await registry.get('run-empty');

    expect(view).toBeDefined();
    const record = await registry.record('run-empty');
    expect(record?.origin).toEqual(origin);
  });

  it('refuses at admission an origin the reader could not store', async () => {
    const { registry } = build();

    expect(
      await throwingRejectionOf(
        admit(registry, 'run-bad', { origin: { kind: '' } as unknown as TaskOrigin }),
      ),
    ).toThrow('origin');
    expect(await registry.record('run-bad')).toBeUndefined();
  });
});

describe('expiry and a review still pending', () => {
  it('keeps a settled task whose review is still open until the review is gone', async () => {
    const { registry, held } = build();
    await admit(registry, 'run-1');
    await registry.recordSettled('run-1', {
      at: '2026-09-01T00:00:00.000Z',
      status: 'completed',
      finishReason: 'stop-condition',
      message: null,
    });
    held.reviews = [humanWait('run-1')];
    const cutoff = Date.parse('2026-10-01T00:00:00.000Z');

    const whileOpen = await registry.expire(cutoff, new Set());
    const view = await registry.get('run-1');
    held.reviews = [];
    const afterwards = await registry.expire(cutoff, new Set());

    expect(whileOpen).toBe(0);
    expect(view?.status).toBe('input-required');
    expect(afterwards).toBe(1);
    expect(await registry.record('run-1')).toBeUndefined();
  });
});

describe('an unreadable task record', () => {
  const UNREADABLE = [
    ['an unknown schema version', JSON.stringify({ schemaVersion: 2, taskId: 'run-bad' })],
    ['malformed JSON', '{not json'],
    ['a value that is not a record', '[]'],
  ] as const;

  it.each(UNREADABLE)(
    'is skipped and diagnosed, not thrown, by listing, expiry and removal: %s',
    async (_label, value) => {
      const { registry, kv, diagnostics } = build();
      await admit(registry, 'run-good', { owner: OWNER });
      await admit(registry, 'run-old');
      await registry.recordSettled('run-old', {
        at: '2026-09-01T00:00:00.000Z',
        status: 'completed',
        finishReason: 'stop-condition',
        message: null,
      });
      await kv.set(`${TASK_RECORD_KEY_PREFIX}run-bad`, value);

      const listed = await registry.enumerate({ limit: 50, offset: 0 });
      const removed = await registry.expire(Date.parse('2026-10-01T00:00:00.000Z'), new Set());
      await registry.remove('run-bad');

      expect(listed.tasks.map((task) => task.id).toSorted()).toEqual(['run-good', 'run-old']);
      expect(removed).toBe(1);
      expect(await registry.record('run-old')).toBeUndefined();
      expect(await registry.get('run-bad')).toBeUndefined();
      expect(diagnostics.length).toBeGreaterThan(0);
    },
  );
});

describe('idle', () => {
  /** An acknowledgement that arrives after `turns` event-loop turns. */
  function acknowledgedAfter(turns: number): Promise<{ status: 'completed' }> {
    return (async () => {
      // load-proof: the work these turns let finish runs on in-memory storage and doubles and settles through promise continuations only, so a microtask drain completes it (checked by replacing the turns with one); no timer or I/O is pending
      for (let turn = 0; turn < turns; turn += 1) await yieldToPortableEventLoop();
      return { status: 'completed' as const };
    })();
  }

  it('records an acknowledgement that arrives within its turn limit', async () => {
    const { registry } = build();
    await admit(registry, 'run-1');
    void registry.watchCleanup('run-1', acknowledgedAfter(5));

    await registry.idle();

    const record = await registry.record('run-1');

    expect(record?.cleanup).toBe('cleaned-up');
  });

  it('is a bound, not a barrier: it stops waiting at its turn limit, and a limit of zero waits for no acknowledgement', async () => {
    const { registry } = build();
    await admit(registry, 'run-1');
    void registry.watchCleanup('run-1', acknowledgedAfter(5));

    await registry.idle(0);

    const record = await registry.record('run-1');

    expect(record?.cleanup).toBeUndefined();
  });
});

describe('a task started on its owner’s behalf (COR-1482)', () => {
  it('records the actor beside the owner, and shows a task its owner started with none', async () => {
    const { registry } = build();
    await admit(registry, 'fire-1', { incarnation: '', actor: 'system:scheduler' });
    await admit(registry, 'own-1');

    expect(await registry.get('fire-1')).toMatchObject({ owner: OWNER, actor: 'system:scheduler' });
    const awaited16 = await registry.record('fire-1');
    expect(awaited16?.actor).toBe('system:scheduler');
    expect(await registry.get('own-1')).toMatchObject({ owner: OWNER, actor: null });
    const awaited17 = await registry.record('own-1');
    expect(awaited17?.actor).toBeUndefined();
  });

  it('binds an unbound task to the incarnation its session turned out to have, once', async () => {
    const { registry } = build();
    await admit(registry, 'fire-1', { incarnation: '', actor: 'system:scheduler' });

    // Unbound, it is a context that is only a run: found while the context has no incarnation.
    expect(await registry.bindIncarnation('fire-1', '')).toBe(false);
    expect(await registry.bindIncarnation('fire-1', 'incarnation-1')).toBe(true);
    const awaited18 = await registry.record('fire-1');
    expect(awaited18?.incarnation).toBe('incarnation-1');
    // A task already bound keeps what it has, and a task with no record has nothing to bind.
    expect(await registry.bindIncarnation('fire-1', 'incarnation-2')).toBe(false);
    const awaited19 = await registry.record('fire-1');
    expect(awaited19?.incarnation).toBe('incarnation-1');
    expect(await registry.bindIncarnation('nobody', 'incarnation-1')).toBe(false);
    const found = await registry.enumerate({ contextId: 'context-1', limit: 10, offset: 0 });
    expect(found.tasks.map((task) => task.id)).toEqual(['fire-1']);
  });
});

describe('a schedule fire in the registry (COR-1482)', () => {
  it('keeps its kind, is unsettled until it is settled, and keeps its answer however it is bound', async () => {
    const { registry } = build();
    await admit(registry, 'fire-1', { incarnation: '', kind: 'schedule-fire' });
    await admit(registry, 'own-1', { contextId: 'context-2' });

    const fireRecord = await registry.record('fire-1');
    const ownRecord = await registry.record('own-1');
    expect(fireRecord?.kind).toBe('schedule-fire');
    expect(ownRecord?.kind).toBeUndefined();
    const unsettled = await registry.unsettledFiresOfContext('context-1', 'incarnation-1');
    expect(unsettled.map((record) => record.taskId)).toEqual(['fire-1']);
    expect(await registry.unsettledFiresOfContext('context-2', 'incarnation-1')).toEqual([]);

    await registry.bindIncarnation('fire-1', 'incarnation-1');
    await registry.recordSettled('fire-1', {
      at: '2026-10-18T00:00:01.000Z',
      status: 'completed',
      finishReason: 'stop',
      message: null,
      answer: { text: 'the answer', truncated: false },
    });

    const record = await registry.record('fire-1');
    expect(record?.settled?.answer).toEqual({ text: 'the answer', truncated: false });
    expect(await registry.unsettledFiresOfContext('context-1', 'incarnation-1')).toEqual([]);
  });

  it('keeps its context running while it is unsettled, bound to the session or not', async () => {
    const { registry } = build();
    await admit(registry, 'fire-1', { incarnation: '', kind: 'schedule-fire' });

    const running = await registry.activityOf(['context-1']);
    expect(running.get('context-1')).toBe('running');
    await registry.recordSettled('fire-1', {
      at: '2026-10-18T00:00:01.000Z',
      status: 'completed',
      finishReason: 'stop',
      message: null,
    });
    const idle = await registry.activityOf(['context-1']);
    expect(idle.get('context-1')).toBe('idle');
  });

  it('tells a listener once that it settled, whether the run ended or it was cancelled, and not before', async () => {
    const { registry } = build();
    await admit(registry, 'fire-1', { incarnation: '', kind: 'schedule-fire' });
    await admit(registry, 'fire-2', { incarnation: '', kind: 'schedule-fire' });
    const told: string[] = [];
    registry.onSettled('fire-1', (view) => told.push(`${view.id}:${view.status}`));
    registry.onSettled('fire-2', (view) => told.push(`${view.id}:${view.status}`));
    const stopped = registry.onSettled('fire-2', () => told.push('stopped listener'));
    stopped();

    await registry.recordSettled('fire-1', {
      at: '2026-10-18T00:00:01.000Z',
      status: 'failed',
      finishReason: null,
      message: 'it failed',
    });
    await registry.recordSettled('fire-1', {
      at: '2026-10-18T00:00:02.000Z',
      status: 'failed',
      finishReason: null,
      message: 'it failed again',
    });
    expect(told).toEqual(['fire-1:failed']);

    const outcome = await registry.cancel('fire-2', 0);
    expect(outcome?.receipt).toBe('canceled');
    expect(told).toEqual(['fire-1:failed', 'fire-2:canceled']);
  });

  it('tells a listener once when two settlements are written back to back (COR-1627)', async () => {
    const { registry } = build();
    await admit(registry, 'fire-1', { incarnation: '', kind: 'schedule-fire' });
    const told: string[] = [];
    registry.onSettled('fire-1', (view) => told.push(`${view.id}:${view.status}`));

    // Two writers record the same task's end without waiting for each other, as the action that
    // ends a run and the catalog hook that carries its answer do. Each announces after its own
    // awaits, and the second finds the first has already told the listeners.
    await Promise.all([
      registry.recordSettled('fire-1', {
        at: '2026-10-18T00:00:01.000Z',
        status: 'failed',
        finishReason: null,
        message: 'it failed',
      }),
      registry.recordSettled('fire-1', {
        at: '2026-10-18T00:00:02.000Z',
        status: 'failed',
        finishReason: 'maximum-steps',
        message: 'it failed',
      }),
    ]);

    expect(told).toEqual(['fire-1:failed']);
  });

  it('flushes a settlement only after its listeners have heard it', async () => {
    const { registry } = build();
    await admit(registry, 'fire-1', { incarnation: '', kind: 'schedule-fire' });
    const told: string[] = [];
    registry.onSettled('fire-1', (view) => told.push(view.status));

    void registry.recordSettled('fire-1', {
      at: '2026-10-18T00:00:01.000Z',
      status: 'completed',
      finishReason: 'stop',
      message: null,
    });
    await registry.flush();

    expect(told).toEqual(['completed']);
  });

  it('keeps an expired task whose pre-removal cleanup fails, so a later pass retries it', async () => {
    const { registry } = build();
    await admit(registry, 'fire-1', { incarnation: '', kind: 'schedule-fire' });
    await registry.recordSettled('fire-1', {
      at: '2026-10-18T00:00:01.000Z',
      status: 'completed',
      finishReason: 'stop',
      message: null,
    });
    const cutoff = Date.parse('2026-10-19T00:00:00.000Z');

    const failed = await registry.expire(cutoff, new Set(), undefined, async () => {
      throw new Error('storage unavailable');
    });
    expect(failed).toBe(0);
    expect(await registry.record('fire-1')).toBeDefined();

    expect(await registry.expire(cutoff, new Set(), undefined, async () => {})).toBe(1);
    expect(await registry.record('fire-1')).toBeUndefined();
  });

  it('survives a listener that throws, diagnosing it', async () => {
    const { registry, diagnostics } = build();
    await admit(registry, 'fire-1', { incarnation: '', kind: 'schedule-fire' });
    registry.onSettled('fire-1', () => {
      throw new Error('listener failed');
    });

    const recorded = await registry.recordSettled('fire-1', {
      at: '2026-10-18T00:00:01.000Z',
      status: 'completed',
      finishReason: 'stop',
      message: null,
    });

    expect(recorded).toBe(true);
    expect(
      diagnostics.some((message) => message.includes('listener of task "fire-1" failed')),
    ).toBe(true);
  });
});

describe('a context’s activity with a schedule fire in it (COR-1482)', () => {
  it('is decided by the latest task, the fires and the runs of the store sorted together', async () => {
    const { registry, held } = build();
    await admit(registry, 'old-fire', {
      incarnation: '',
      kind: 'schedule-fire',
      createdAt: '2026-10-18T00:00:00.000Z',
    });
    await admit(registry, 'newer-run', { createdAt: '2026-10-18T00:00:05.000Z' });
    held.live.set('newer-run', running);
    held.contexts.set('newer-run', 'context-1');
    held.reviews.push(humanWait('newer-run'));

    // The older fire is still running, but the context's latest task is waiting on its requester.
    const activity = await registry.activityOf(['context-1']);

    expect(activity.get('context-1')).toBe('awaiting-input');
  });

  it('counts a fire bound to an earlier incarnation of the context as no part of a recreated one', async () => {
    const { registry } = build();
    await admit(registry, 'unbound-fire', { incarnation: '', kind: 'schedule-fire' });
    await admit(registry, 'previous-fire', {
      incarnation: 'incarnation-0',
      kind: 'schedule-fire',
    });
    await admit(registry, 'current-fire', { incarnation: 'incarnation-1', kind: 'schedule-fire' });

    const unsettled = await registry.unsettledFiresOfContext('context-1', 'incarnation-1');
    expect(unsettled.map((record) => record.taskId).toSorted()).toEqual([
      'current-fire',
      'unbound-fire',
    ]);
    // With no current incarnation, only a fire not yet bound to one is the context's.
    const none = await registry.unsettledFiresOfContext('context-1', undefined);
    expect(none.map((record) => record.taskId)).toEqual(['unbound-fire']);
  });

  it('reads a context whose only fire belongs to an earlier incarnation as idle', async () => {
    const { registry } = build();
    await admit(registry, 'previous-fire', {
      incarnation: 'incarnation-0',
      kind: 'schedule-fire',
    });

    const activity = await registry.activityOf(['context-1']);

    expect(activity.get('context-1')).toBe('idle');
  });
});

describe('a task’s pending wakeup (COR-1987)', () => {
  async function wakeAtOf(
    registry: ReturnType<typeof build>['registry'],
    taskId: string,
  ): Promise<string | null | undefined> {
    const view = await registry.get(taskId);
    return view?.wakeAt;
  }
  const WAKE_AT = Date.parse('2026-10-18T06:00:00.000Z');

  it('reads null for a task that never scheduled one', async () => {
    const { registry, held } = build();
    await admit(registry, 'run-1');
    held.live.set('run-1', running);

    expect(await wakeAtOf(registry, 'run-1')).toBeNull();
  });

  it('shows a recorded wakeup as an ISO 8601 time while the run is working and the time is ahead', async () => {
    const { registry, held } = build();
    await admit(registry, 'run-1');
    held.live.set('run-1', running);

    await registry.recordWakeup('run-1', WAKE_AT);

    expect(await wakeAtOf(registry, 'run-1')).toBe('2026-10-18T06:00:00.000Z');
    const listed = await registry.enumerate({ limit: 50, offset: 0 });
    expect(listed.tasks.map((task) => task.wakeAt)).toEqual(['2026-10-18T06:00:00.000Z']);
  });

  it('shows it for a durable run this process holds no live run for', async () => {
    const { registry } = build();
    await admit(registry, 'run-1');
    await registry.recordWakeup('run-1', WAKE_AT);

    const view = await registry.get('run-1');
    expect(view).toMatchObject({ status: 'working', wakeAt: '2026-10-18T06:00:00.000Z' });
  });

  it('survives a restart: a second registry over the same store reads it', async () => {
    const first = build();
    await admit(first.registry, 'run-1');
    await first.registry.recordWakeup('run-1', WAKE_AT);

    const second = build(undefined, { kv: first.kv });
    expect(await wakeAtOf(second.registry, 'run-1')).toBe('2026-10-18T06:00:00.000Z');
  });

  it('replaces an earlier wakeup with a later one', async () => {
    const { registry } = build();
    await admit(registry, 'run-1');
    await registry.recordWakeup('run-1', WAKE_AT);
    await registry.recordWakeup('run-1', WAKE_AT + 3_600_000);

    expect(await wakeAtOf(registry, 'run-1')).toBe('2026-10-18T07:00:00.000Z');
  });

  it('clears when a null time is recorded, as a human wait parking the run does', async () => {
    const { registry, kv } = build();
    await admit(registry, 'run-1');
    await registry.recordWakeup('run-1', WAKE_AT);
    await registry.recordWakeup('run-1', null);

    expect(await wakeAtOf(registry, 'run-1')).toBeNull();
    const raw = await kv.get(`${TASK_RECORD_KEY_PREFIX}run-1`);
    expect(Object.hasOwn(JSON.parse(raw ?? '{}') as object, 'pendingWakeup')).toBe(false);
  });

  it('reads null once the time has passed on the registry clock', async () => {
    const { registry, runtime } = build();
    await admit(registry, 'run-1');
    await registry.recordWakeup('run-1', Date.parse('2026-10-18T00:00:10.000Z'));
    expect(await wakeAtOf(registry, 'run-1')).toBe('2026-10-18T00:00:10.000Z');

    await runtime.advance(10_000);

    expect(await wakeAtOf(registry, 'run-1')).toBeNull();
  });

  it('reads null for a task that has settled, whatever was recorded', async () => {
    const { registry } = build();
    await admit(registry, 'run-1');
    await registry.recordWakeup('run-1', WAKE_AT);
    await registry.recordSettled('run-1', {
      at: '2026-10-18T01:00:00.000Z',
      status: 'completed',
      finishReason: 'stop-condition',
      message: null,
    });

    expect(await registry.get('run-1')).toMatchObject({ status: 'completed', wakeAt: null });
  });

  it('reads null while a human wait is open', async () => {
    const { registry, held } = build();
    await admit(registry, 'run-1');
    held.live.set('run-1', running);
    await registry.recordWakeup('run-1', WAKE_AT);
    held.reviews = [humanWait('run-1')];

    expect(await registry.get('run-1')).toMatchObject({ status: 'input-required', wakeAt: null });
  });

  it('applies writes asked without waiting in the order they were asked, so a clear is not undone by an earlier set', async () => {
    const { registry } = build();
    await admit(registry, 'run-1');

    const writes = [
      registry.recordWakeup('run-1', WAKE_AT),
      registry.recordWakeup('run-1', null),
      registry.recordWakeup('run-1', WAKE_AT + 3_600_000),
      registry.recordWakeup('run-1', null),
    ];
    await Promise.all(writes);

    expect(await wakeAtOf(registry, 'run-1')).toBeNull();
    const record = await registry.record('run-1');
    expect(record?.pendingWakeup).toBeUndefined();
  });

  it('does not count as a change of the record: its revision stays', async () => {
    const { registry } = build();
    await admit(registry, 'run-1');
    const before = await registry.record('run-1');
    await registry.recordWakeup('run-1', WAKE_AT);
    const after = await registry.record('run-1');

    expect(after?.revision).toBe(before?.revision);
    expect(after?.pendingWakeup).toEqual({ wakeAt: WAKE_AT });
  });

  it('resolves without writing for a task with no record', async () => {
    const { registry, kv } = build();

    await registry.recordWakeup('run-missing', WAKE_AT);

    expect(await kv.get(`${TASK_RECORD_KEY_PREFIX}run-missing`)).toBeNull();
  });
});

describe('redactSettlement (COR-1934)', () => {
  it('drops the settlement’s message and answer, keeps its status, and changes nothing twice', async () => {
    const { registry } = build();
    await admit(registry, 'run-1');
    await registry.recordSettled('run-1', {
      at: '2026-10-18T01:00:00.000Z',
      status: 'failed',
      finishReason: 'error',
      message: 'the model said SECRET',
      answer: { text: 'SECRET', truncated: false },
    });
    await admit(registry, 'run-2');

    expect(await registry.redactSettlement('run-1')).toBe(true);
    const redacted = await registry.record('run-1');
    expect(redacted?.settled).toEqual({
      at: '2026-10-18T01:00:00.000Z',
      status: 'failed',
      finishReason: 'error',
      message: null,
    });
    expect(await registry.redactSettlement('run-1')).toBe(false);
    // An unsettled task, and one that does not exist, are left as they are.
    expect(await registry.redactSettlement('run-2')).toBe(false);
    expect(await registry.redactSettlement('run-9')).toBe(false);
  });

  it('empties the history of a settled task that is a context of its own, such as a delegated child’s', async () => {
    const { registry } = build();
    await admit(registry, 'child-1', { contextId: 'child-1', incarnation: '' });
    await registry.recordSettled('child-1', {
      at: '2026-10-18T01:00:00.000Z',
      status: 'completed',
      finishReason: 'stop-condition',
      message: null,
    });
    expect(await registry.history('child-1')).not.toEqual([]);

    expect(await registry.redactSettlement('child-1')).toBe(true);
    expect(await registry.history('child-1')).toEqual([]);
    expect(await registry.redactSettlement('child-1')).toBe(false);
  });
});

describe('usage and cost (COR-2524)', () => {
  const FIRST_STEP = { promptTokens: 10, completionTokens: 5, totalTokens: 15, costUsd: 0.25 };
  const SECOND_STEP = { promptTokens: 20, completionTokens: 10, totalTokens: 30, costUsd: 0.5 };
  const TOTAL = { promptTokens: 21, completionTokens: 11, totalTokens: 32, costUsd: 0.52 };
  const SETTLEMENT = {
    at: '2026-10-18T01:00:00.000Z',
    status: 'completed' as const,
    finishReason: 'stop',
    message: null,
  };

  it('reads a task with no recorded usage as null, and a record written before the field as it was', async () => {
    const { registry, kv } = build();
    await admit(registry, 'run-1');
    expect(await viewField(registry, 'run-1', 'usage')).toBeNull();

    // A record as the previous release wrote it: no `usage` key at all.
    const stored = JSON.parse((await kv.get(`${TASK_RECORD_KEY_PREFIX}run-1`)) as string);
    expect('usage' in stored).toBe(false);
    expect(await recordField(registry, 'run-1', 'usage')).toBeUndefined();
    expect(await viewField(registry, 'run-1', 'usage')).toBeNull();
  });

  it('keeps the latest step figure, moves no revision, and writes nothing for an unchanged figure', async () => {
    const { registry, kv } = build();
    await admit(registry, 'run-1');
    const before = await kv.get(`${TASK_RECORD_KEY_PREFIX}run-1`);

    await registry.recordUsage('run-1', FIRST_STEP);
    await registry.recordUsage('run-1', SECOND_STEP);
    expect(await viewField(registry, 'run-1', 'usage')).toEqual(SECOND_STEP);
    expect(await recordField(registry, 'run-1', 'revision')).toBeUndefined();

    const after = await kv.get(`${TASK_RECORD_KEY_PREFIX}run-1`);
    await registry.recordUsage('run-1', SECOND_STEP);
    expect(await kv.get(`${TASK_RECORD_KEY_PREFIX}run-1`)).toBe(after);
    expect(after).not.toBe(before);
  });

  it('applies a task’s figures in the order they were asked', async () => {
    const { registry } = build();
    await admit(registry, 'run-1');
    await Promise.all([
      registry.recordUsage('run-1', FIRST_STEP),
      registry.recordUsage('run-1', SECOND_STEP),
    ]);
    expect(await viewField(registry, 'run-1', 'usage')).toEqual(SECOND_STEP);
  });

  it('records a cost of null, never 0, for a run with nothing priced', async () => {
    const { registry } = build();
    await admit(registry, 'run-1');
    await registry.recordUsage('run-1', { ...FIRST_STEP, costUsd: null });
    const usage = await viewField(registry, 'run-1', 'usage');
    expect(usage?.costUsd).toBeNull();
  });

  it('replaces the step figure with the run’s total in the settlement’s own write, and refuses a later step', async () => {
    const { registry } = build();
    await admit(registry, 'run-1');
    await registry.recordUsage('run-1', FIRST_STEP);
    await registry.recordSettled('run-1', { ...SETTLEMENT, usage: TOTAL });
    expect(await viewField(registry, 'run-1', 'usage')).toEqual(TOTAL);
    expect(await recordField(registry, 'run-1', 'settled')).toEqual(SETTLEMENT);

    // A step figure that lands after the settlement is stale and is never written.
    await registry.recordUsage('run-1', SECOND_STEP);
    expect(await viewField(registry, 'run-1', 'usage')).toEqual(TOTAL);
  });

  it('leaves the last step figure standing when another process settles the task without one', async () => {
    const { registry } = build();
    await admit(registry, 'run-1');
    await registry.recordUsage('run-1', FIRST_STEP);
    await registry.recordSettled('run-1', {
      ...SETTLEMENT,
      status: 'canceled',
      finishReason: 'aborted',
    });
    expect(await viewField(registry, 'run-1', 'usage')).toEqual(FIRST_STEP);
  });

  it('COR-3643: a process that takes a run over keeps what its record says the last one learned, and never its own earlier figures', async () => {
    const before = build();
    await admit(before.registry, 'run-1');
    const learned = {
      ...FIRST_STEP,
      costIncomplete: true as const,
      billing: ['api-key', 'plan'] as const,
      tokensUnstated: true as const,
      runtime: 'local' as const,
    };
    await before.registry.recordUsage('run-1', learned);

    // This process only sees the parent's own calls, then a child of its own that is still running.
    const { registry } = build({}, { kv: before.kv });
    const own = { ...SECOND_STEP, billing: ['api-key'] as const, runtime: 'local' as const };
    await registry.recordUsage('run-1', { ...own, billing: ['api-key', 'unknown'] });
    const usage = await viewField(registry, 'run-1', 'usage');
    expect(usage?.billing).toEqual(['api-key', 'plan', 'unknown']);

    await registry.recordSettled('run-1', { ...SETTLEMENT, usage: { ...TOTAL, ...own } });
    expect(await viewField(registry, 'run-1', 'usage')).toEqual({
      ...TOTAL,
      ...own,
      costIncomplete: true,
      billing: ['api-key', 'plan'],
      tokensUnstated: true,
    });
  });

  it('(m) takes no figure from a process another live claim has replaced, and takes it again once the claim is gone', async () => {
    const { registry, held } = build();
    await admit(registry, 'run-1');
    await registry.recordUsage('run-1', FIRST_STEP);

    // This process was deposed: the run's figures are the successor's to write.
    held.claimedElsewhere.add('run-1');
    await registry.recordUsage('run-1', SECOND_STEP);
    expect(await viewField(registry, 'run-1', 'usage')).toEqual(FIRST_STEP);

    held.claimedElsewhere.delete('run-1');
    await registry.recordUsage('run-1', SECOND_STEP);
    expect(await viewField(registry, 'run-1', 'usage')).toEqual(SECOND_STEP);
  });

  it('(m) loses a write to a takeover that lands between its claim read and its swap, and the retry sees the successor', async () => {
    const { registry, held, kv } = build();
    await admit(registry, 'run-1');
    await registry.recordUsage('run-1', FIRST_STEP);

    // The successor takes the claim after this process judged it held and before its write swaps:
    // the holder record it read is stale, so the swap must fail instead of landing on the successor's task.
    let reads = 0;
    held.afterClaimRead = async (taskId) => {
      reads += 1;
      if (reads > 1) return;
      held.claimedElsewhere.add(taskId);
      await kv.set(`claim-holder:${taskId}`, 'successor');
    };
    await registry.recordUsage('run-1', SECOND_STEP);

    expect(reads).toBe(2);
    expect(await viewField(registry, 'run-1', 'usage')).toEqual(FIRST_STEP);
  });

  it('(m) reports no stall or loop when a takeover fails the swap, so no attention event is published', async () => {
    const { registry, held, kv } = build();
    await admit(registry, 'run-1');

    // The first attempt's mutation judges a change; the takeover fails its swap, and the retry
    // sees the successor and writes nothing. Nothing committed, so nothing may be reported.
    let reads = 0;
    let takeovers = 0;
    held.afterClaimRead = async (taskId) => {
      reads += 1;
      if (reads > 1) return;
      takeovers += 1;
      held.claimedElsewhere.add(taskId);
      await kv.set(`claim-holder:${taskId}`, `successor-${String(takeovers)}`);
    };
    expect(await registry.recordStall('run-1', '2026-10-18T00:02:00.000Z')).toBe(false);
    expect(reads).toBe(2);

    reads = 0;
    held.claimedElsewhere.delete('run-1');
    expect(await registry.recordLooping('run-1', '2026-10-18T00:03:00.000Z')).toBe(false);
    expect(reads).toBe(2);
    expect(await viewField(registry, 'run-1', 'attention')).toEqual([]);
    expect(await recordField(registry, 'run-1', 'attention')).toBeUndefined();
  });

  it('writes nothing for a task with no record', async () => {
    const { registry } = build();
    await registry.recordUsage('missing', FIRST_STEP);
    expect(await registry.get('missing')).toBeUndefined();
  });
});

describe('attention: stalled and looping (COR-2526)', () => {
  const STALLED_AT = '2026-10-18T00:02:00.000Z';
  const LATER = '2026-10-18T00:05:00.000Z';
  const SETTLEMENT = {
    at: '2026-10-18T01:00:00.000Z',
    status: 'canceled' as const,
    finishReason: 'aborted',
    message: null,
  };

  it('is empty for a task that was never stalled or looping, and for a record written before the field', async () => {
    const { registry, kv } = build();
    await admit(registry, 'run-1');
    const view = await registry.get('run-1');
    expect(view?.attention).toEqual([]);
    expect(view?.stalledSince).toBeNull();
    const stored = JSON.parse((await kv.get(`${TASK_RECORD_KEY_PREFIX}run-1`)) as string);
    expect('attention' in stored).toBe(false);
  });

  it('records a stall once per episode, with the instant it began, and clears it', async () => {
    const { registry, held } = build();
    await admit(registry, 'run-1');
    held.live.set('run-1', running);

    expect(await registry.recordStall('run-1', STALLED_AT)).toBe(true);
    // A stall already recorded changes nothing and keeps the instant it began at.
    expect(await registry.recordStall('run-1', LATER)).toBe(false);
    expect(await registry.get('run-1')).toMatchObject({
      attention: ['stalled'],
      stalledSince: STALLED_AT,
    });
    expect(await recordField(registry, 'run-1', 'revision')).toBeUndefined();

    expect(await registry.recordStall('run-1', null)).toBe(true);
    expect(await registry.recordStall('run-1', null)).toBe(false);
    expect(await registry.get('run-1')).toMatchObject({ attention: [], stalledSince: null });
    expect(await recordField(registry, 'run-1', 'attention')).toBeUndefined();

    // A second stall is a new episode.
    expect(await registry.recordStall('run-1', LATER)).toBe(true);
    expect(await viewField(registry, 'run-1', 'stalledSince')).toBe(LATER);
  });

  it('applies a task’s stall writes in the order they were asked, and announces only a stall that began', async () => {
    const { registry, held } = build();
    await admit(registry, 'run-1');
    held.live.set('run-1', running);
    const results = await Promise.all([
      registry.recordStall('run-1', STALLED_AT),
      registry.recordStall('run-1', null),
      registry.recordStall('run-1', LATER),
    ]);
    expect(results).toEqual([true, true, true]);
    expect(await viewField(registry, 'run-1', 'stalledSince')).toBe(LATER);
  });

  it('is looping from the first report until the task settles, and reports it once', async () => {
    const { registry, held } = build();
    await admit(registry, 'run-1');
    held.live.set('run-1', running);

    expect(await registry.recordLooping('run-1', STALLED_AT)).toBe(true);
    expect(await registry.recordLooping('run-1', LATER)).toBe(false);
    expect(await viewField(registry, 'run-1', 'attention')).toEqual(['looping']);
    // It is not a stall: `stalledSince` stays null.
    expect(await viewField(registry, 'run-1', 'stalledSince')).toBeNull();

    held.live.set('run-1', { ...running, phase: 'aborted', finishReason: 'aborted' });
    await registry.recordSettled('run-1', SETTLEMENT);
    expect(await viewField(registry, 'run-1', 'attention')).toEqual([]);
    expect(await recordField(registry, 'run-1', 'attention')).toBeUndefined();
  });

  it('lists both kinds in a fixed order, and filters on either', async () => {
    const { registry, held } = build();
    for (const id of ['run-1', 'run-2', 'run-3']) {
      await admit(registry, id);
      held.live.set(id, running);
    }
    await registry.recordStall('run-1', STALLED_AT);
    await registry.recordLooping('run-1', STALLED_AT);
    await registry.recordLooping('run-2', STALLED_AT);

    expect(await viewField(registry, 'run-1', 'attention')).toEqual(['stalled', 'looping']);
    const ids = async (attention: 'stalled' | 'looping') => {
      const page = await registry.enumerate({ attention, limit: 10, offset: 0 });
      return page.tasks.map((task) => task.id).toSorted();
    };
    expect(await ids('stalled')).toEqual(['run-1']);
    expect(await ids('looping')).toEqual(['run-1', 'run-2']);
  });

  it('binds a page token to the attention filter it was issued for', async () => {
    const { registry, held } = build();
    for (const id of ['run-1', 'run-2', 'run-3']) {
      await admit(registry, id);
      held.live.set(id, running);
      await registry.recordLooping(id, STALLED_AT);
    }
    const first = await registry.list({
      principal: OWNER,
      attention: 'looping',
      limit: 1,
    });
    expect(first.nextPageToken).not.toBeNull();
    const refused = await rejectionOf(
      registry.list({
        principal: OWNER,
        limit: 1,
        pageToken: first.nextPageToken as string,
      }),
    );
    expect(refused).toMatchObject({ reason: 'filters' });
  });

  it('is never shown for an ended task, and writes nothing once the task has settled', async () => {
    const { registry, held } = build();
    await admit(registry, 'run-1');
    held.live.set('run-1', running);
    await registry.recordStall('run-1', STALLED_AT);
    await registry.recordSettled('run-1', SETTLEMENT);
    held.live.delete('run-1');

    expect(await viewField(registry, 'run-1', 'attention')).toEqual([]);
    expect(await recordField(registry, 'run-1', 'attention')).toBeUndefined();
    // A holder that is a moment behind cannot bring it back.
    expect(await registry.recordStall('run-1', LATER)).toBe(false);
    expect(await registry.recordLooping('run-1', LATER)).toBe(false);
    expect(await recordField(registry, 'run-1', 'attention')).toBeUndefined();
  });

  it('is dropped by a cancel from a process that does not hold the run, which writes the settlement itself', async () => {
    const { registry, held } = build();
    await admit(registry, 'run-1');
    await registry.recordStall('run-1', STALLED_AT);
    await registry.recordLooping('run-1', STALLED_AT);
    // This process holds no live run, so the cancel goes to the engine.
    expect(held.live.has('run-1')).toBe(false);

    const outcome = await registry.cancel('run-1', 0);
    expect(outcome?.receipt).toBe('canceled');
    expect(held.durableCancelled).toEqual(['run-1']);
    const record = await registry.record('run-1');
    expect(record?.settled?.status).toBe('canceled');
    expect(record?.attention).toBeUndefined();
    expect(await viewField(registry, 'run-1', 'attention')).toEqual([]);
  });

  it('is dropped by an owner-lost settlement, and a stall is never recorded from a dead holder afterwards', async () => {
    const { registry, held } = build({}, { processId: 'process-a' });
    await admit(registry, 'run-1');
    held.live.set('run-1', running);
    await registry.recordStall('run-1', STALLED_AT);
    held.live.delete('run-1');
    expect(await viewField(registry, 'run-1', 'attention')).toEqual(['stalled']);

    // The lease of the process that held the run is gone, so the next boot settles the task lost.
    const result = await registry.settleAbandoned(
      'run-1',
      'process-a',
      { key: 'bureau-process:v1:process-a', expected: null },
      {
        at: LATER,
        status: 'failed',
        finishReason: TASK_OWNER_LOST_FINISH_REASON,
        message: null,
      },
    );
    expect(result).toBe('written');
    const record = await registry.record('run-1');
    expect(record?.settled?.finishReason).toBe(TASK_OWNER_LOST_FINISH_REASON);
    expect(record?.attention).toBeUndefined();
    expect(await viewField(registry, 'run-1', 'attention')).toEqual([]);

    // A dead holder's snapshot, arriving late, writes nothing back.
    expect(await registry.recordStall('run-1', LATER)).toBe(false);
    expect(await recordField(registry, 'run-1', 'attention')).toBeUndefined();
  });

  it('(n) is not written, cleared or announced by a process another live claim has replaced', async () => {
    const { registry, held } = build();
    await admit(registry, 'run-1');
    held.live.set('run-1', running);

    // The successor holds the claim and has no stall: the deposed holder's stall and loop writes
    // answer false, which is what keeps `run.stalled` and `run.looping` from being announced.
    held.claimedElsewhere.add('run-1');
    expect(await registry.recordStall('run-1', STALLED_AT)).toBe(false);
    expect(await registry.recordLooping('run-1', STALLED_AT)).toBe(false);
    expect(await recordField(registry, 'run-1', 'attention')).toBeUndefined();

    // The successor's own stall and loop, written while it was the holder, stand against the
    // deposed holder's late clear.
    held.claimedElsewhere.delete('run-1');
    expect(await registry.recordStall('run-1', STALLED_AT)).toBe(true);
    expect(await registry.recordLooping('run-1', STALLED_AT)).toBe(true);
    held.claimedElsewhere.add('run-1');
    expect(await registry.recordStall('run-1', null)).toBe(false);
    expect(await viewField(registry, 'run-1', 'attention')).toEqual(['stalled', 'looping']);
  });

  it('shows a stall only while no person is asked anything: a run waiting on a review is not stalled', async () => {
    const { registry, held } = build();
    await admit(registry, 'run-1');
    held.live.set('run-1', running);
    await registry.recordStall('run-1', STALLED_AT);
    await registry.recordLooping('run-1', STALLED_AT);

    held.reviews = [humanWait('run-1')];
    const waiting = await registry.get('run-1');
    expect(waiting?.status).toBe('input-required');
    expect(waiting?.attention).toEqual(['looping']);
    expect(waiting?.stalledSince).toBeNull();

    // The review closes and the silence is still there: it reads as the stall it is.
    held.reviews = [];
    expect(await viewField(registry, 'run-1', 'attention')).toEqual(['stalled', 'looping']);
  });

  it('reads a record whose attention is malformed as unreadable, like any other bad field', async () => {
    const { registry, kv, diagnostics } = build();
    await admit(registry, 'run-1');
    const key = `${TASK_RECORD_KEY_PREFIX}run-1`;
    const stored = JSON.parse((await kv.get(key)) as string);
    await kv.set(key, JSON.stringify({ ...stored, attention: { stalledSince: 'not a time' } }));
    expect(await registry.get('run-1')).toBeUndefined();
    expect(diagnostics.length).toBeGreaterThan(0);
  });
});

describe('the paired Worker of a task’s run (COR-3671)', () => {
  const WORKER = { installationId: 'one', connection: 'openai', billing: 'api-key' } as const;

  it('is kept with the record through its end, in no view, and moves no revision', async () => {
    const { registry } = build();
    await admit(registry, 'run-1');
    expect(await registry.workerOf('run-1')).toBeUndefined();
    const before = await registry.record('run-1');
    await registry.recordWorker('run-1', WORKER);
    expect(await recordField(registry, 'run-1', 'worker')).toEqual(WORKER);
    expect(await recordField(registry, 'run-1', 'revision')).toBe(before?.revision);

    await registry.recordWorker('run-1', { ...WORKER, reason: 'worker-refused' });
    await registry.recordSettled('run-1', {
      at: '2026-10-18T01:00:00.000Z',
      status: 'failed',
      finishReason: 'error',
      message: 'refused',
      usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0, costUsd: null },
    });
    expect(await registry.workerOf('run-1')).toEqual({ ...WORKER, reason: 'worker-refused' });
    expect(JSON.stringify(await registry.get('run-1'))).not.toContain('"installationId"');
  });

  it('keeps the code alone of a run that was ended before any Worker was looked at', async () => {
    const { registry } = build();
    await admit(registry, 'run-1');
    await registry.recordWorker('run-1', { reason: 'worker-key-run' });
    expect(await recordField(registry, 'run-1', 'worker')).toEqual({ reason: 'worker-key-run' });
    expect(await registry.workerReasonOf('run-1')).toBe('worker-key-run');
    // So a reader that knows only whole Workers, as an older build does, reads none.
    expect(await registry.workerOf('run-1')).toBeUndefined();
  });

  it('costs the record nothing when it is damaged, and is stored for no unknown task', async () => {
    const { registry, kv } = build();
    await admit(registry, 'run-1');
    const key = `${TASK_RECORD_KEY_PREFIX}run-1`;
    const stored = JSON.parse((await kv.get(key))!) as object;
    await kv.set(key, JSON.stringify({ ...stored, worker: { installationId: 7, reason: 7 } }));
    expect(await registry.workerOf('run-1')).toBeUndefined();
    expect(await registry.workerReasonOf('run-1')).toBeUndefined();
    expect(await viewField(registry, 'run-1', 'status')).toBe('working');

    await registry.recordWorker('nobody', WORKER);
    expect(await registry.record('nobody')).toBeUndefined();
  });
});

describe('a model’s explanation of a failed task (COR-2534)', () => {
  const EXPLANATION = {
    text: 'The card was declined.',
    model: 'anthropic/claude-haiku-5-5',
    generatedAt: '2026-10-18T02:00:00.000Z',
    costUsd: 0.002,
  };
  const USAGE = { promptTokens: 10, completionTokens: 5, totalTokens: 15, costUsd: 0.5 };
  const settle = (status: 'failed' | 'completed') => ({
    at: '2026-10-18T01:00:00.000Z',
    status,
    finishReason: status === 'failed' ? 'error' : 'stop-condition',
    message: status === 'failed' ? 'the card was declined' : null,
    usage: USAGE,
  });

  /** The fence a request takes when it reads the failure, before it asks the model. */
  async function fenceOf(registry: ReturnType<typeof build>['registry'], taskId: string) {
    const fence = modelExplanationFenceOf(await registry.record(taskId));
    if (fence === undefined) throw new Error(`${taskId} has not failed`);
    return fence;
  }

  it('is kept on a failed task, replaced by the next, and leaves the run’s usage and revision as they were', async () => {
    const { registry } = build();
    await admit(registry, 'run-1');
    await registry.recordSettled('run-1', settle('failed'));
    const before = await registry.record('run-1');
    const fence = await fenceOf(registry, 'run-1');

    expect(await registry.recordModelExplanation('run-1', EXPLANATION, fence)).toBe('stored');
    const stored = await registry.record('run-1');
    expect(stored?.modelExplanation).toEqual(EXPLANATION);
    expect(stored?.usage).toEqual(USAGE);
    expect(stored?.revision).toBe(before?.revision);

    const second = { ...EXPLANATION, text: 'Again.', costUsd: null };
    // Writing moves no revision, so the same fence still holds for the next explanation.
    expect(await registry.recordModelExplanation('run-1', second, fence)).toBe('stored');
    expect(await recordField(registry, 'run-1', 'modelExplanation')).toEqual(second);
    // The view the operations serve carries none of it: it is read from the record alone.
    expect(JSON.stringify(await registry.get('run-1'))).not.toContain('Again.');
  });

  it('writes nothing for a task that did not fail, is still going, or does not exist', async () => {
    const { registry } = build();
    await admit(registry, 'done');
    await registry.recordSettled('done', settle('completed'));
    await admit(registry, 'going');

    const fence = {
      revision: 0,
      settledAt: settle('failed').at,
      finishReason: 'error',
      message: null,
    };
    expect(await registry.recordModelExplanation('done', EXPLANATION, fence)).toBe('stale');
    expect(await registry.recordModelExplanation('going', EXPLANATION, fence)).toBe('stale');
    expect(await registry.recordModelExplanation('nope', EXPLANATION, fence)).toBe('stale');
    expect(await recordField(registry, 'done', 'modelExplanation')).toBeUndefined();
    expect(await recordField(registry, 'going', 'modelExplanation')).toBeUndefined();
  });

  it('stays through a later writer of the same failure, and goes when the run’s real end replaces the failure it explained', async () => {
    const { registry } = build();
    await admit(registry, 'run-1');
    await registry.recordSettled('run-1', settle('failed'));
    await registry.recordModelExplanation('run-1', EXPLANATION, await fenceOf(registry, 'run-1'));
    // The catalog hook writes the same failure again, with the answer.
    await registry.recordSettled('run-1', { ...settle('failed'), message: 'later' });
    expect(await recordField(registry, 'run-1', 'modelExplanation')).toEqual(EXPLANATION);

    // An owner-lost inference is replaced by the owner's real end: the explanation was of a failure
    // that did not happen.
    await admit(registry, 'run-2');
    await registry.recordSettled('run-2', {
      ...settle('failed'),
      finishReason: TASK_OWNER_LOST_FINISH_REASON,
    });
    await registry.recordModelExplanation('run-2', EXPLANATION, await fenceOf(registry, 'run-2'));
    await registry.recordSettled('run-2', settle('completed'));
    expect(await recordField(registry, 'run-2', 'modelExplanation')).toBeUndefined();
  });

  it('is dropped with the settlement’s text when a chat’s content is purged', async () => {
    const { registry } = build();
    await admit(registry, 'run-1');
    await registry.recordSettled('run-1', settle('failed'));
    await registry.recordModelExplanation('run-1', EXPLANATION, await fenceOf(registry, 'run-1'));

    expect(await registry.redactSettlement('run-1')).toBe(true);
    expect(await recordField(registry, 'run-1', 'modelExplanation')).toBeUndefined();
    expect(await registry.redactSettlement('run-1')).toBe(false);
  });

  it('is not stored when a purge lands between reading the failure and writing the text', async () => {
    const { registry } = build();
    await admit(registry, 'run-1');
    await registry.recordSettled('run-1', settle('failed'));
    // The request read the failure, with its message, and is now waiting on the model.
    const fence = await fenceOf(registry, 'run-1');
    expect(fence.message).toBe('the card was declined');

    // The chat's content is purged: the status stays failed, the message goes.
    expect(await registry.redactSettlement('run-1')).toBe(true);

    expect(await registry.recordModelExplanation('run-1', EXPLANATION, fence)).toBe('stale');
    expect(await recordField(registry, 'run-1', 'modelExplanation')).toBeUndefined();
  });

  it('is not stored when the run’s real end replaces the failure it was asked about', async () => {
    const { registry } = build();
    await admit(registry, 'run-1');
    await registry.recordSettled('run-1', {
      ...settle('failed'),
      finishReason: TASK_OWNER_LOST_FINISH_REASON,
    });
    const fence = await fenceOf(registry, 'run-1');

    // The owner's real end replaces the inference, here with a failure of its own.
    await registry.recordSettled('run-1', {
      ...settle('failed'),
      at: '2026-10-18T03:00:00.000Z',
      finishReason: 'error',
      message: 'the real failure',
    });
    const replaced = await fenceOf(registry, 'run-1');
    expect(replaced.message).toBe('the real failure');

    expect(await registry.recordModelExplanation('run-1', EXPLANATION, fence)).toBe('stale');
    expect(await recordField(registry, 'run-1', 'modelExplanation')).toBeUndefined();
  });
});

describe('failure and retrying (COR-2531)', () => {
  const FAILED_AT = '2026-10-18T01:00:00.000Z';
  const FAILURE = {
    step: { index: 2, label: 'charge-card' },
    errorCode: 'UNKNOWN',
    errorKind: 'tool',
    toolCall: { name: 'charge-card', callId: 'call-1' },
  };
  const failed = (extra: object = {}) => ({
    at: FAILED_AT,
    status: 'failed' as const,
    finishReason: 'error',
    message: 'it failed',
    ...extra,
  });

  it('keeps the failure on the record beside the settlement, not inside it, and shows it for a failed task', async () => {
    const { registry } = build();
    await admit(registry, 'run-1');
    await registry.recordSettled('run-1', failed({ failure: FAILURE }));

    const record = await registry.record('run-1');
    expect(record?.failure).toEqual(FAILURE);
    expect(record?.settled).toEqual({
      at: FAILED_AT,
      status: 'failed',
      finishReason: 'error',
      message: 'it failed',
    });
    expect(await viewField(registry, 'run-1', 'failure')).toEqual({
      step: { index: 2, label: 'charge-card' },
      errorCode: 'UNKNOWN',
      errorKind: 'tool',
      toolCall: { name: 'charge-card', callId: 'call-1' },
    });
  });

  it('shows each unknown part of a stored failure as null, and no failure for a failure that names nothing', async () => {
    const { registry } = build();
    await admit(registry, 'run-1');
    await admit(registry, 'run-2');
    await registry.recordSettled('run-1', failed({ failure: { errorCode: 'UNKNOWN' } }));
    await registry.recordSettled('run-2', failed());

    expect(await viewField(registry, 'run-1', 'failure')).toEqual({
      step: null,
      errorCode: 'UNKNOWN',
      errorKind: null,
      toolCall: null,
    });
    expect(await viewField(registry, 'run-2', 'failure')).toBeNull();
  });

  it('leaves a stored failure standing when a later writer of the failed settlement knows none, and drops it when the settlement that stands is not a failure', async () => {
    const { registry } = build();
    await admit(registry, 'run-1');
    await registry.recordSettled('run-1', failed({ failure: FAILURE }));
    // The catalog hook writes the same failure, with the answer and no failure of its own.
    await registry.recordSettled('run-1', failed({ message: 'later' }));
    expect(await recordField(registry, 'run-1', 'failure')).toEqual(FAILURE);

    // An owner-lost inference is replaced by the owner's real end: a completion has no failure.
    await admit(registry, 'run-2');
    await registry.recordSettled('run-2', {
      at: FAILED_AT,
      status: 'failed',
      finishReason: TASK_OWNER_LOST_FINISH_REASON,
      message: 'lost',
    });
    await registry.recordSettled('run-2', {
      at: FAILED_AT,
      status: 'completed',
      finishReason: 'stop-condition',
      message: null,
    });
    expect(await recordField(registry, 'run-2', 'failure')).toBeUndefined();
    expect(await viewField(registry, 'run-2', 'failure')).toBeNull();

    // A failure stored for a task whose settlement then says canceled is not shown for it.
    await admit(registry, 'run-3');
    await registry.recordSettled('run-3', failed({ failure: FAILURE }));
    await registry.recordSettled('run-3', {
      at: FAILED_AT,
      status: 'canceled',
      finishReason: 'aborted',
      message: null,
    });
    expect(await recordField(registry, 'run-3', 'failure')).toBeUndefined();
  });

  it('keeps the failure when the settlement’s text is redacted', async () => {
    const { registry } = build();
    await admit(registry, 'run-1');
    await registry.recordSettled('run-1', failed({ failure: FAILURE }));

    expect(await registry.redactSettlement('run-1')).toBe(true);
    expect(await recordField(registry, 'run-1', 'failure')).toEqual(FAILURE);
  });

  it('records a step on its second or later try while the task runs, and clears it', async () => {
    const { registry, held } = build();
    await admit(registry, 'run-1');
    held.live.set('run-1', running);

    expect(await registry.recordRetrying('run-1', { label: 'model', attempt: 2 })).toBe(true);
    // The same attempt again changes nothing; the next attempt does.
    expect(await registry.recordRetrying('run-1', { label: 'model', attempt: 2 })).toBe(false);
    expect(await viewField(registry, 'run-1', 'retrying')).toEqual({ label: 'model', attempt: 2 });
    expect(await registry.recordRetrying('run-1', { label: 'model', attempt: 3 })).toBe(true);
    expect(await viewField(registry, 'run-1', 'retrying')).toEqual({ label: 'model', attempt: 3 });
    expect(await recordField(registry, 'run-1', 'revision')).toBeUndefined();

    expect(await registry.recordRetrying('run-1', null)).toBe(true);
    expect(await registry.recordRetrying('run-1', null)).toBe(false);
    expect(await viewField(registry, 'run-1', 'retrying')).toBeNull();
    expect(await recordField(registry, 'run-1', 'retrying')).toBeUndefined();
  });

  it('shows no retry for a task waiting on a person, and drops it at the settlement, which a late write cannot restore', async () => {
    const { registry, held } = build();
    await admit(registry, 'run-1');
    held.live.set('run-1', running);
    await registry.recordRetrying('run-1', { label: 'model', attempt: 2 });

    held.reviews = [humanWait('run-1')];
    expect(await viewField(registry, 'run-1', 'retrying')).toBeNull();
    held.reviews = [];
    expect(await viewField(registry, 'run-1', 'retrying')).toEqual({ label: 'model', attempt: 2 });

    await registry.recordSettled('run-1', failed());
    expect(await recordField(registry, 'run-1', 'retrying')).toBeUndefined();
    expect(await registry.recordRetrying('run-1', { label: 'model', attempt: 4 })).toBe(false);
    expect(await recordField(registry, 'run-1', 'retrying')).toBeUndefined();
  });

  it('takes no retry from a process another live claim has replaced', async () => {
    const { registry, held } = build();
    await admit(registry, 'run-1');
    held.live.set('run-1', running);
    await registry.recordRetrying('run-1', { label: 'model', attempt: 2 });

    held.claimedElsewhere.add('run-1');
    expect(await registry.recordRetrying('run-1', null)).toBe(false);
    expect(await registry.recordRetrying('run-1', { label: 'model', attempt: 3 })).toBe(false);
    expect(await viewField(registry, 'run-1', 'retrying')).toEqual({ label: 'model', attempt: 2 });
  });

  it('reads a record whose failure or retry is malformed as unreadable, like any other bad field', async () => {
    const { registry, kv, diagnostics } = build();
    await admit(registry, 'run-1');
    await admit(registry, 'run-2');
    for (const [taskId, change] of [
      ['run-1', { failure: { step: { index: -1, label: 'x' } } }],
      ['run-2', { retrying: { label: 'model', attempt: 1 } }],
    ] as const) {
      const key = `${TASK_RECORD_KEY_PREFIX}${taskId}`;
      const stored = JSON.parse((await kv.get(key)) as string);
      await kv.set(key, JSON.stringify({ ...stored, ...change }));
      expect(await registry.get(taskId)).toBeUndefined();
    }
    expect(diagnostics.length).toBeGreaterThan(0);
  });
});
