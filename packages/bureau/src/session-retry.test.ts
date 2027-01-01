/**
 * COR-3702 — answering the message a failed run left without an answer. `contexts.resumeTurn` takes
 * a run that failed before it wrote a row, so a Retry adds no second copy of the person's message;
 * each retry leaves one hidden continuation row; and calls that race, in one Bureau or in two on
 * one store, start one run and ask the model once.
 */
import {
  createAgent,
  createAgentSession,
  type AgentSession,
  type GenerateContext,
  MEMORY_EVIDENCE_METADATA_KEY,
} from '@lostgradient/operative';
import { createTool } from 'armorer';
import { Conversation, createConversationHistory } from 'conversationalist';
import { afterEach, describe, expect, it } from 'bun:test';
import { encodeStorageKeyComponent, MemoryStorage, type Storage } from '@lostgradient/storage';
import { createDefaultRuntimeServices } from '@lostgradient/lifecycle';
import { quietFor } from '@lostgradient/testing/wait-until';
import { z } from 'zod';

import type { AgentDefinitions } from './agent-catalog';
import { BureauShuttingDownError, ContextArchivedError } from './bureau-errors';
import type { Bureau } from './bureau-types/facade';
import { createBureau } from './create-bureau';
import { createAgUiLeases } from './http/ag-ui-lease';
import { removeSessionTurn } from './session-discard';
import { createSessionInputMailbox } from './session-input-durability';
import { judgeResumableTurn, SessionResumeRefusedError } from './session-resume';
import { waitForCondition, waitForTaskState } from './test';
import { createSqliteStorageFixture } from './test/storage-fixtures';
import { startTaskFrom } from './test/task-start-request.ts';
import { createVendorCatalog } from './testing/vendor-catalog.test-support';

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()!();
});

const ALICE = 'alice';

/** What the model does when it is asked: fail, answer, or call a tool. */
type Turn = 'fails' | 'answers' | 'calls';

/** An agent whose model does what `script` says, one entry a call, and counts what it was sent. */
function scripted(...script: Turn[]) {
  const asked: string[][] = [];
  const agent = createAgent({
    name: 'agent',
    tools: {
      noop: createTool({
        name: 'noop',
        description: 'Does nothing',
        input: z.object({}),
        execute: async () => 'ok',
      }),
    },
    generate: async ({ conversation }: GenerateContext) => {
      asked.push(conversation.getMessages().map((message) => message.id));
      const turn = script.shift();
      if (turn === undefined) throw new Error('The model was asked more often than the test says.');
      if (turn === 'fails') throw new Error('the model failed');
      return turn === 'answers'
        ? { content: 'the answer', toolCalls: [] }
        : {
            content: 'part of the answer',
            toolCalls: [{ id: `c-${asked.length}`, name: 'noop', arguments: {} }],
          };
    },
  });
  return { agent, asked };
}

async function open(
  agent: ReturnType<typeof createAgent>,
  storage: Storage = new MemoryStorage(),
): Promise<Bureau<AgentDefinitions>> {
  const bureau = await createBureau<AgentDefinitions>({
    models: { catalog: createVendorCatalog().descriptors },
    agents: { agent },
    storage,
    durable: true,
  });
  cleanups.push(() => bureau.dispose());
  return bureau;
}

const retry = (
  bureau: Bureau<AgentDefinitions>,
  contextId: string,
  runId: string,
  commandId = `retry:${runId}`,
) => bureau.contexts.resumeTurn(contextId, { owner: ALICE, commandId, runId });

const reasonOf = (error: unknown): string =>
  error instanceof SessionResumeRefusedError ? error.reason : `not a refusal: ${String(error)}`;

async function untilEnded(bureau: Bureau<AgentDefinitions>, contextId: string, runId: string) {
  await waitForTaskState(bureau, runId);
  await waitForCondition(async () => {
    const record = await bureau.internals.taskRegistry.record(runId);
    const session = await bureau.contexts.get(contextId);
    return (
      record?.settled !== undefined &&
      session?.metadata['lastRunId'] === runId &&
      session.metadata['lastRunStatus'] !== 'running'
    );
  }, 'the run has ended and the chat records it');
  return (await bureau.contexts.get(contextId))!;
}

/** A turn whose run failed, once the chat records it. */
async function failedTurn(bureau: Bureau<AgentDefinitions>) {
  const run = await startTaskFrom(bureau, { input: 'go', agentName: 'agent', principal: ALICE });
  return { run, before: await untilEnded(bureau, run.contextId, run.id) };
}

const rowsOf = (session: AgentSession) =>
  session.conversationHistory.ids.map((id) => session.conversationHistory.messages[id]!);
const personsRows = (session: AgentSession) =>
  rowsOf(session).filter((row) => row.role === 'user' && !row.hidden);
const hiddenRows = (session: AgentSession) =>
  rowsOf(session)
    .filter((row) => row.hidden)
    .map((row) => row.id);

async function runsOf(bureau: Bureau<AgentDefinitions>, contextId: string): Promise<string[]> {
  const page = await bureau.internals.taskRegistry.enumerate({ contextId, limit: 20, offset: 0 });
  return page.tasks.map((task) => task.id);
}

/** Holds the first two session reads of `bureaus` until both have come. */
function barrier(...bureaus: Bureau<AgentDefinitions>[]): void {
  const both = Promise.withResolvers<void>();
  let arrived = 0;
  for (const bureau of new Set(bureaus)) {
    const sessions = bureau.internals.sessionStore!;
    const load = sessions.load.bind(sessions);
    Object.defineProperty(sessions, 'load', {
      configurable: true,
      value: async (id: string) => {
        const session = await load(id);
        arrived += 1;
        if (arrived === 2) both.resolve();
        await both.promise;
        return session;
      },
    });
  }
}

describe('a run that failed before it wrote a row', () => {
  it('is answered by one new run over the message the thread has', async () => {
    const { agent, asked } = scripted('fails', 'answers');
    const bureau = await open(agent);
    const { run, before } = await failedTurn(bureau);
    expect(personsRows(before)).toHaveLength(1);

    const result = await retry(bureau, run.contextId, run.id);
    const after = await untilEnded(bureau, run.contextId, result.runId);

    expect(personsRows(after).map((row) => row.id)).toEqual(
      personsRows(before).map((row) => row.id),
    );
    expect(after.conversationHistory.ids[0]).toBe(before.conversationHistory.ids[0]);
    expect(hiddenRows(after)).toEqual([`${run.id}:continuation`]);
    expect(rowsOf(after).at(-1)?.content).toBe('the answer');
    // The model was asked over the person's message alone: a hidden row is never sent.
    expect(asked.slice(1)).toEqual([[before.conversationHistory.ids[0]!]]);
  });

  it('is answered when the retry comes before the chat has saved how the run ended', async () => {
    const { agent, asked } = scripted('fails', 'answers');
    const bureau = await open(agent);
    const sessions = bureau.internals.sessionStore!;
    const update = sessions.update.bind(sessions);
    const reached = Promise.withResolvers<void>();
    const held = Promise.withResolvers<void>();
    // Holds the save of the run's end, which comes once the run's task says it failed or just before.
    Object.defineProperty(sessions, 'update', {
      configurable: true,
      value: async (id: string, change: Parameters<typeof update>[1]) => {
        if (asked.length === 1) {
          reached.resolve();
          await held.promise;
        }
        return update(id, change);
      },
    });
    const run = await startTaskFrom(bureau, { input: 'go', agentName: 'agent', principal: ALICE });
    await reached.promise;
    await waitForCondition(async () => {
      const record = await bureau.internals.taskRegistry.record(run.id);
      return record?.settled !== undefined;
    }, 'the task says the run failed');
    const unsaved = await bureau.contexts.get(run.contextId);
    expect(unsaved?.metadata['lastRunStatus']).toBe('running');

    let answered = false;
    const retrying = retry(bureau, run.contextId, run.id).finally(() => {
      answered = true;
    });
    // Refusing it takes a few reads of memory; it is still waiting long after them.
    await quietFor(100);
    const answeredEarly = answered;
    held.resolve();
    const { runId } = await retrying;
    expect(answeredEarly).toBe(false);
    const after = await untilEnded(bureau, run.contextId, runId);

    expect(personsRows(after)).toHaveLength(1);
    expect(rowsOf(after).at(-1)?.content).toBe('the answer');
    expect(asked).toHaveLength(2);
  });

  it('is answered after two retries failed too, with one hidden row for each', async () => {
    const { agent, asked } = scripted('fails', 'fails', 'fails', 'answers');
    const bureau = await open(agent);
    const { run } = await failedTurn(bureau);
    const second = await retry(bureau, run.contextId, run.id);
    await untilEnded(bureau, run.contextId, second.runId);
    const third = await retry(bureau, run.contextId, second.runId);
    await untilEnded(bureau, run.contextId, third.runId);

    const fourth = await retry(bureau, run.contextId, third.runId);
    const after = await untilEnded(bureau, run.contextId, fourth.runId);

    expect(personsRows(after)).toHaveLength(1);
    expect(hiddenRows(after)).toEqual([
      `${run.id}:continuation`,
      `${second.runId}:continuation`,
      `${third.runId}:continuation`,
    ]);
    expect(rowsOf(after).at(-1)?.content).toBe('the answer');
    expect(asked).toHaveLength(4);
  });

  it('is answered when it continued a partial reply', async () => {
    const { agent, asked } = scripted('calls', 'fails', 'fails', 'answers');
    const bureau = await open(agent);
    const { run } = await failedTurn(bureau);
    const second = await retry(bureau, run.contextId, run.id);
    await untilEnded(bureau, run.contextId, second.runId);

    const third = await retry(bureau, run.contextId, second.runId);
    const after = await untilEnded(bureau, run.contextId, third.runId);

    expect(personsRows(after)).toHaveLength(1);
    expect(hiddenRows(after)).toEqual([`${run.id}:continuation`, `${second.runId}:continuation`]);
    expect(rowsOf(after).at(-1)?.content).toBe('the answer');
    expect(asked).toHaveLength(4);
  });
});

describe('a run that failed before it wrote a row is not answered', () => {
  it('while a follow-up the person sent is queued', async () => {
    const { agent, asked } = scripted('fails');
    const storage = new MemoryStorage();
    const bureau = await open(agent, storage);
    const { run, before } = await failedTurn(bureau);
    // A run's end cancels what is queued for it, so this is one that came as the run was ending.
    const mailbox = createSessionInputMailbox(storage, run.contextId, before.incarnation, 100);
    const admission = await mailbox.admit({
      caller: ALICE,
      target: run.contextId,
      kind: 'session-input:followup',
      payload: {
        form: 'inline',
        value: { incarnation: before.incarnation, payload: 'and this' },
      },
      idempotencyKey: 'and-this',
    });
    expect(admission.status).toBe('admitted');

    expect(await retry(bureau, run.contextId, run.id).catch(reasonOf)).toBe('follow-ups-queued');
    expect(asked).toHaveLength(1);
  });

  it('while its chat is archived', async () => {
    const { agent, asked } = scripted('fails');
    const bureau = await open(agent);
    const { run } = await failedTurn(bureau);
    await bureau.contexts.archive(run.contextId);

    const refused = await retry(bureau, run.contextId, run.id).catch((error: unknown) => error);

    expect(refused).toBeInstanceOf(ContextArchivedError);
    expect(asked).toHaveLength(1);
  });

  it('for a person whose chat it is not', async () => {
    const { agent, asked } = scripted('fails');
    const bureau = await open(agent);
    const { run } = await failedTurn(bureau);

    const refused = await bureau.contexts
      .resumeTurn(run.contextId, { owner: 'mallory', commandId: 'x', runId: run.id })
      .catch((error: unknown) => error);

    expect(refused).toMatchObject({ code: 'NOT_FOUND' });
    expect(asked).toHaveLength(1);
  });
});

describe('retries that race', () => {
  for (const [label, commands] of [
    ['the same command', ['retry-a', 'retry-a']],
    ['different commands', ['retry-a', 'retry-b']],
  ] as const) {
    for (const bureaus of ['one Bureau', 'two Bureaus on one store'] as const) {
      it(`start one run and ask the model once: ${label}, ${bureaus}`, async () => {
        const fixture = createSqliteStorageFixture();
        cleanups.push(() => fixture.dispose());
        const { agent, asked } = scripted('fails', 'answers');
        const first = await open(agent, fixture.storage);
        const second = bureaus === 'one Bureau' ? first : await open(agent, fixture.storage);
        const { run } = await failedTurn(first);
        // The same command in one Bureau is one attempt, which reads the session once.
        if (first !== second || commands[0] !== commands[1]) barrier(first, second);

        const outcomes = await Promise.allSettled([
          retry(first, run.contextId, run.id, commands[0]),
          retry(second, run.contextId, run.id, commands[1]),
        ]);

        const started = outcomes.flatMap((outcome) =>
          outcome.status === 'fulfilled' ? [outcome.value.runId] : [],
        );
        const refused = outcomes.flatMap((outcome) =>
          outcome.status === 'rejected' ? [reasonOf(outcome.reason)] : [],
        );
        if (commands[0] === commands[1]) {
          expect(refused).toEqual([]);
          expect(new Set(started).size).toBe(1);
        } else {
          expect(started).toHaveLength(1);
          expect(refused).toEqual(['not-latest-turn']);
        }
        const owner = outcomes[0].status === 'fulfilled' ? first : second;
        const after = await untilEnded(owner, run.contextId, started[0]!);
        expect(asked).toHaveLength(2);
        expect(personsRows(after)).toHaveLength(1);
        expect(await runsOf(first, run.contextId)).toEqual([started[0]!, run.id]);
      });
    }
  }
});

describe('a retry whose start fails', () => {
  it('tells its own failure, not that the store went away as it was taken back', async () => {
    const { agent } = scripted('fails');
    const bureau = await open(agent);
    const { run } = await failedTurn(bureau);
    const sessions = bureau.internals.sessionStore!;
    const registry = bureau.internals.taskRegistry;
    Object.defineProperty(registry, 'recordAdmission', {
      configurable: true,
      value: async () => {
        Object.defineProperty(sessions, 'update', {
          configurable: true,
          value: () =>
            Promise.reject(Object.assign(new Error('gone'), { code: 'STORAGE_UNAVAILABLE' })),
        });
        throw new Error('the task was not admitted');
      },
    });

    const told = await retry(bureau, run.contextId, run.id).catch((error: unknown) => error);

    expect((told as Error).message).toBe('the task was not admitted');
  });
});

describe('the lease on the thread', () => {
  async function heldThread() {
    const { agent, asked } = scripted('fails', 'answers');
    const bureau = await open(agent);
    const { run } = await failedTurn(bureau);
    const leases = createAgUiLeases({
      kv: bureau.internals.kv!,
      runtime: createDefaultRuntimeServices(),
    });
    const lease = (await leases.acquire('thread', run.contextId))!;
    // The retry has found the thread held once it has asked for the lease and read nothing back.
    const kv = bureau.internals.kv!;
    const get = kv.get.bind(kv);
    const refused = Promise.withResolvers<void>();
    (kv as { get: typeof kv.get }).get = async (key) => {
      const value = await get(key);
      if (key.startsWith('ag-ui-lease:v1:thread:')) refused.resolve();
      return value;
    };
    return { bureau, run, lease, asked, refused: refused.promise };
  }

  it('is waited for, and the retry starts once it is given up', async () => {
    const { bureau, run, lease, asked, refused } = await heldThread();
    const pending = retry(bureau, run.contextId, run.id);
    await refused;
    expect(await runsOf(bureau, run.contextId)).toEqual([run.id]);

    await lease.release();
    const result = await pending;

    await untilEnded(bureau, run.contextId, result.runId);
    expect(asked).toHaveLength(2);
  });

  it('that was lost before the start starts nothing, and the retry waits for it again', async () => {
    const { bureau, run, lease, asked } = await heldThread();
    await lease.release();
    const kv = bureau.internals.kv!;
    const key = `ag-ui-lease:v1:thread:${encodeStorageKeyComponent(run.contextId)}`;
    const rival = JSON.stringify({ claimant: 'rival', expiresAt: Number.MAX_SAFE_INTEGER });
    // The first of the two the retry does next: a wait for the rival, or the start of its run.
    const next = Promise.withResolvers<'waits' | 'starts'>();
    const sessions = bureau.internals.sessionStore!;
    const load = sessions.load.bind(sessions);
    let taken = false;
    // Another claimant takes the lease over once the retry holds it and has begun to judge the turn.
    Object.defineProperty(sessions, 'load', {
      configurable: true,
      value: async (id: string) => {
        const held = taken ? null : await kv.get(key);
        if (held !== null) {
          taken = true;
          await kv.conditionalBatch(
            [{ key, expectedValue: held }],
            [{ type: 'set', key, value: rival }],
          );
        }
        return load(id);
      },
    });
    // The rival is read by the renewal, by giving the lost lease up, and by asking for it again.
    const get = kv.get.bind(kv);
    let rivalReads = 0;
    (kv as { get: typeof kv.get }).get = async (read) => {
      const value = await get(read);
      if (read === key && value === rival) rivalReads += 1;
      if (rivalReads === 3) next.resolve('waits');
      return value;
    };
    const registry = bureau.internals.taskRegistry;
    const admit = registry.recordAdmission.bind(registry);
    Object.defineProperty(registry, 'recordAdmission', {
      configurable: true,
      value: (...parameters: Parameters<typeof admit>) => {
        next.resolve('starts');
        return admit(...parameters);
      },
    });

    const pending = retry(bureau, run.contextId, run.id);
    expect(await next.promise).toBe('waits');
    expect(await runsOf(bureau, run.contextId)).toEqual([run.id]);
    expect(asked).toHaveLength(1);

    await kv.conditionalBatch([{ key, expectedValue: rival }], [{ type: 'delete', key }]);
    const result = await pending;
    const after = await untilEnded(bureau, run.contextId, result.runId);
    expect(await runsOf(bureau, run.contextId)).toEqual([result.runId, run.id]);
    expect(personsRows(after)).toHaveLength(1);
    expect(asked).toHaveLength(2);
  });

  it('is not needed to answer for a turn that already went on', async () => {
    const { bureau, run, lease, asked } = await heldThread();
    await lease.release();
    const { runId } = await retry(bureau, run.contextId, run.id);
    await untilEnded(bureau, run.contextId, runId);
    const held = await createAgUiLeases({
      kv: bureau.internals.kv!,
      runtime: createDefaultRuntimeServices(),
    }).acquire('thread', run.contextId);
    expect(held === undefined).toBe(false);

    // Neither answer waits: the lease is not given up until both have come.
    const repeated = await retry(bureau, run.contextId, run.id);
    expect(repeated.runId).toBe(runId);
    expect(await retry(bureau, run.contextId, run.id, 'other').catch(reasonOf)).toBe(
      'not-latest-turn',
    );
    expect(asked).toHaveLength(2);
    await held?.release();
  });

  it('is given up after the retry has started its run', async () => {
    const { bureau, run, lease } = await heldThread();
    await lease.release();
    const result = await retry(bureau, run.contextId, run.id);

    const next = await createAgUiLeases({
      kv: bureau.internals.kv!,
      runtime: createDefaultRuntimeServices(),
    }).acquire('thread', run.contextId);

    expect(next === undefined).toBe(false);
    await next?.release();
    await untilEnded(bureau, run.contextId, result.runId);
  });

  it('ends the wait when the Bureau shuts down, and nothing is started', async () => {
    const { bureau, run, lease, refused } = await heldThread();
    const pending = retry(bureau, run.contextId, run.id).catch((error: unknown) => error);
    await refused;

    await bureau.shutdown();

    expect(await pending).toBeInstanceOf(BureauShuttingDownError);
    await lease.release().catch(() => undefined);
  });
});

describe('a discard', () => {
  it('is recorded in the chat with the run it took, so a retry of that run is refused', async () => {
    const { agent, asked } = scripted('calls', 'fails');
    const bureau = await open(agent);
    const { run } = await failedTurn(bureau);
    await bureau.contexts.discardTurn(run.contextId, {
      owner: ALICE,
      commandId: 'discard-1',
      runId: run.id,
    });

    const refused = await retry(bureau, run.contextId, run.id).catch(reasonOf);

    expect(refused).toBe('nothing-to-resume');
    expect(asked).toHaveLength(2);
  });
});

describe('which run without a row may be answered again', () => {
  const R = 'crafted:run';
  type Row = {
    readonly id: string;
    readonly role?: string;
    readonly hidden?: boolean;
    readonly metadata?: Record<string, unknown>;
  };
  const person: Row = { id: 'person', role: 'user' };
  const continuation = (of: string, run: string): Row => ({
    id: `${of}:continuation`,
    role: 'user',
    hidden: true,
    metadata: { 'bureau:continuationOf': of, 'bureau:continuationRun': run },
  });
  const sessionOf = (rows: readonly Row[], metadata: Record<string, string> = {}): AgentSession => {
    const conversation = new Conversation(createConversationHistory({ id: 'crafted' }));
    for (const row of rows) {
      conversation.appendMessages({ role: 'assistant', content: row.id, ...row } as never);
    }
    return createAgentSession({
      id: 'crafted',
      agentName: 'agent',
      conversationHistory: conversation.current,
      metadata: { lastRunId: R, lastRunStatus: 'error', lastFinishReason: 'error', ...metadata },
    });
  };
  const judge = (session: AgentSession) => {
    const judged = judgeResumableTurn(session, R);
    return judged.ok ? 'resumable' : judged.reason;
  };

  it.each<[string, Row[]]>([
    ['the person’s message is the last row', [person]],
    [
      'a memory recall follows the message',
      [person, { id: 'recall', role: 'system', metadata: { [MEMORY_EVIDENCE_METADATA_KEY]: {} } }],
    ],
    ['it is a retry of the message', [person, continuation('first', R)]],
    [
      'it is a retry of a retry that continued a partial reply',
      [person, { id: 'first:step:0' }, continuation('first', 'second'), continuation('second', R)],
    ],
  ])('may when %s', (_label, rows) => {
    expect(judge(sessionOf(rows))).toBe('resumable');
  });

  it.each<[string, Row[], Record<string, string>, string]>([
    ['the person stopped it', [person], { lastRunStatus: 'aborted' }, 'nothing-to-resume'],
    ['it ended for another reason', [person], { lastFinishReason: 'x' }, 'nothing-to-resume'],
    ['it is not the chat’s last run', [person], { lastRunId: 'other' }, 'turn-running'],
    ['it is still going', [person], { lastRunStatus: 'running' }, 'turn-running'],
    ['it finished', [person], { lastRunStatus: 'completed' }, 'turn-finished'],
    ['the chat ends on another row', [person, { id: 'reply' }], {}, 'nothing-to-resume'],
    ['the chat is empty', [], {}, 'nothing-to-resume'],
    [
      'a retry’s row names another run',
      [person, continuation('first', 'other')],
      {},
      'nothing-to-resume',
    ],
    [
      'a hidden row of another kind is last',
      [person, { id: 'hidden', role: 'user', hidden: true }],
      {},
      'nothing-to-resume',
    ],
    [
      'the message is a follow-up that was delivered',
      [person, { id: 'more', role: 'user', metadata: { sessionInputCommandId: 'x' } }],
      {},
      'nothing-to-resume',
    ],
    ['it already went on', [person, continuation(R, 'next')], {}, 'not-latest-turn'],
  ])('may not when %s', (_label, rows, metadata, reason) => {
    expect(judge(sessionOf(rows, metadata))).toBe(reason);
  });

  it('may not once its turn was discarded', () => {
    const session = sessionOf([person, { id: `${R}:step:0` }]);
    const discarded = removeSessionTurn(session, R, [`${R}:step:0`], session.updatedAt);
    expect(judge(discarded)).toBe('nothing-to-resume');
  });
});
