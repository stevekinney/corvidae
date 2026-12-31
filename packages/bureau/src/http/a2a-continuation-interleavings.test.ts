/**
 * What becomes of an A2A task when something else happens at the moment its approval is settled or
 * its next run starts: another answer, a stopped host, a refused start, a message sent again. Each
 * test holds that moment open, so the order it is about is the order it runs in.
 */
import { createAgentSession, type GenerateFunction } from '@lostgradient/operative';
import { throwingRejectionOf } from '@lostgradient/testing/promise-outcome';
import { quietFor, waitUntil } from '@lostgradient/testing/wait-until';
import { afterEach, describe, expect, it, spyOn } from 'bun:test';
import { createConversationHistory } from 'conversationalist';

import { MODEL_WORKFLOW_TYPE } from '../model-workflow.ts';
import {
  approvalOf,
  charge,
  chargesThenReports,
  chargesTimes,
  cleanUp,
  cleanups,
  COMPLETED,
  DAY,
  EXPIRED,
  expire,
  FAILED,
  gate,
  heldTask,
  HOUR,
  INPUT_REQUIRED,
  INTERRUPTED,
  type Json,
  keptOf,
  message,
  nextHost,
  nextRunOf,
  openServed,
  question,
  readTask,
  runsOf,
  type Seen,
  settle,
  stateOf,
  statesOf,
  stoppingStore,
  TASK_CONTINUATIONS_METADATA_KEY,
  taskIn,
  textOf,
  WORKING,
} from '../testing/expired-reviews.test-support.ts';

afterEach(cleanUp);

/** Waits until what the session keeps of the task is in `state`. */
async function untilKept(state: string, ...of: Parameters<typeof keptOf>): Promise<void> {
  await waitUntil(
    async () => {
      const kept = await keptOf(...of);
      return kept?.state === state;
    },
    { message: `the task to be kept as ${state}` },
  );
}

/** Lets a flow-control window pass when the test says so. */
function window() {
  let key = 'first';
  return {
    flowControl: { rateLimit: { limit: 1, windowMilliseconds: HOUR, key: () => key } },
    pass() {
      key = 'next';
    },
  };
}

describe('a start that something overtakes', () => {
  it('goes on again when the next approval is settled before the start has reported back', async () => {
    const store = stoppingStore();
    const served = await openServed({ storage: store.storage, generate: chargesTimes(2) });
    const { id, contextId, review } = await heldTask(served);
    const held = store.hold((written) => written.includes('"state":"started"'));
    await settle(served, review, 'approved');
    await held.reached;
    const second = await approvalOf(served.bureau, await nextRunOf(served, contextId, id));
    await settle(served, second.id, 'approved');
    await untilKept('owed', served, contextId, id);
    held.open();

    expect(textOf(await taskIn(served, id, COMPLETED))).toBe('Asked 2 times.');
    expect(await runsOf(served, contextId)).toHaveLength(3);
  });

  for (const durableHistory of [true, false]) {
    it(`goes on once a refused start is let through, ${durableHistory ? 'over a store that lasts' : 'in memory'}`, async () => {
      const limit = window();
      const served = await openServed({
        durableHistory,
        generate: chargesThenReports(),
        bureauOptions: { flowControl: limit.flowControl },
      });
      const { id, contextId, review } = await heldTask(served);
      await settle(served, review, 'approved');
      await served.bureau.maintain();
      expect(await stateOf(served, id)).toBe(WORKING);
      expect(await runsOf(served, contextId)).toEqual([id]);

      limit.pass();
      await served.bureau.maintain();
      expect(textOf(await taskIn(served, id, COMPLETED))).toBe('It ended as success.');
      expect(await runsOf(served, contextId)).toHaveLength(2);
    });
  }

  it('goes on once a run of another context ends, when only so many may go at once', async () => {
    const other = gate();
    const reports = chargesThenReports();
    const served = await openServed({
      durableHistory: false,
      bureauOptions: { flowControl: { concurrency: { limit: 1 } } },
      generate: async (context) => {
        const last = context.conversation.getMessages().at(-1);
        if (JSON.stringify(last?.content).includes('Meanwhile')) {
          await other.opened;
          return { content: 'Also done.', toolCalls: [] };
        }
        return reports(context);
      },
    });
    const { id, review } = await heldTask(served);
    const busy = await served.start('Meanwhile');
    await settle(served, review, 'approved');
    await quietFor(100);
    expect(await stateOf(served, id)).toBe(WORKING);

    other.open();
    await taskIn(served, busy.id, COMPLETED);
    await taskIn(served, id, COMPLETED);
  });
});

describe('an answer that is sent again', () => {
  it('answers the question it was sent for, not one the task asks later', async () => {
    const store = stoppingStore();
    let calls = 0;
    const generate: GenerateFunction = async () => {
      calls += 1;
      if (calls === 1) return { content: '', toolCalls: [question('first')] };
      if (calls === 2) return { content: 'Asking.', toolCalls: [charge] };
      if (calls === 3) return { content: '', toolCalls: [question('second')] };
      return { content: 'All done.', toolCalls: [] };
    };
    const served = await openServed({ storage: store.storage, generate });
    const { id, contextId } = await served.start();
    await taskIn(served, id, INPUT_REQUIRED);
    const answer = message('The blue one', { taskId: id });
    // The answer lands, and what the send writes after it does not.
    store.refuse(
      (written) => written.includes('bureau-a2a-task:') && written.includes('The blue one'),
    );
    const lost: Json = await served.rpc('SendMessage', { message: answer });
    expect(lost.error).toBeDefined();
    const review = await approvalOf(served.bureau, id);
    await settle(served, review.id, 'approved');
    await taskIn(served, id, INPUT_REQUIRED);
    const [open] = served.bureau.reviews.list();
    expect(open).toMatchObject({ signalName: 'second' });

    const again: Json = await served.rpc('SendMessage', {
      message: answer,
      configuration: { returnImmediately: true },
    });
    expect(again.error).toBeUndefined();
    await quietFor(100);
    expect(await stateOf(served, id)).toBe(INPUT_REQUIRED);
    expect(served.bureau.reviews.list()).toHaveLength(1);
    expect(calls).toBe(3);

    await served.rpc('SendMessage', { message: message('The red one', { taskId: id }) });
    await taskIn(served, id, COMPLETED);
    expect(await runsOf(served, contextId)).toHaveLength(2);
  });
});

/** The host that stops keeps its lease only as long as it renews it, which it does when told to. */
const manual = { maintenance: 'manual' } as const;

describe('a host that stops while another is open', () => {
  for (const opened of ['before', 'after'] as const) {
    it(`during the approved call, with the other open ${opened} the question, ends the wait at its deadline`, async () => {
      const store = stoppingStore();
      const seen: Seen = [];
      const other = () => nextHost(store.shared, { generate: chargesTimes(0, seen) }, 0);
      const early = opened === 'before' ? await other() : undefined;
      const first = await openServed({
        storage: store.storage,
        generate: chargesTimes(1),
        beforeCharge: async () => store.leave(),
      });
      const { id, contextId, review } = await heldTask(first);
      const open = early ?? (await other());
      await settle(first, review, 'approved').catch(() => undefined);
      expect(first.world.charges).toEqual([4242]);

      open.world.runtime.moveTo(HOUR);
      await open.bureau.maintain();
      await quietFor(100);
      expect(await stateOf(open, id)).toBe(WORKING);

      await expire(open);
      await taskIn(open, id, COMPLETED);
      expect(seen).toHaveLength(1);
      expect(JSON.stringify(seen)).toContain(INTERRUPTED);
      expect(await runsOf(open, contextId)).toHaveLength(2);
      expect(open.world.charges).toEqual([]);
    });
  }

  it('leaves the call to a host that is still running it past the deadline', async () => {
    const store = stoppingStore();
    const call = gate();
    let running = false;
    const seen: Seen = [];
    const first = await openServed({
      storage: store.storage,
      generate: chargesTimes(1, seen),
      bureauOptions: manual,
      beforeCharge: async () => {
        running = true;
        await call.opened;
      },
    });
    cleanups.push(() => call.open());
    const { id, contextId, review } = await heldTask(first);
    const other = await nextHost(
      store.shared,
      { generate: chargesTimes(0, seen), bureauOptions: manual },
      0,
    );
    const deciding = settle(first, review, 'approved');
    await waitUntil(() => running, { message: 'the call to run' });
    first.world.runtime.moveTo(DAY + 60_000);
    await first.bureau.maintain();
    await expire(other);
    await quietFor(100);
    expect(await stateOf(other, id)).toBe(WORKING);
    expect(await keptOf(other, contextId, id)).toBeUndefined();

    call.open();
    await deciding;
    await taskIn(first, id, COMPLETED);
    expect(seen).toHaveLength(1);
    expect(seen[0]!.outcome).toBe('success');
    expect(await runsOf(first, contextId)).toHaveLength(2);
  });

  it('with a task it owes a run leaves the run to the other', async () => {
    const store = stoppingStore();
    const other = await nextHost(store.shared, { generate: chargesThenReports() }, 0);
    const limit = window();
    const first = await openServed({
      storage: store.storage,
      generate: chargesThenReports(),
      bureauOptions: { flowControl: limit.flowControl },
    });
    const { id, contextId, review } = await heldTask(first);
    await settle(first, review, 'approved');
    await untilKept('owed', first, contextId, id);
    store.leave();
    other.world.runtime.moveTo(60_000);
    await other.bureau.maintain();

    expect(textOf(await taskIn(other, id, COMPLETED))).toBe('It ended as success.');
    expect(await runsOf(other, contextId)).toHaveLength(2);
  });
});

/** Whether a write saves the record of a run that goes on with the task `id`. */
const savesNextRecord = (id: string) => (written: string) =>
  written.includes('bureau-task:v1:') &&
  written.includes(`"a2aTask":"${id}"`) &&
  !written.includes(`"taskId":"${id}"`);

/** Whether a write saves the workflow of a run other than `id` as being in `status`. */
const savesNextWorkflow = (id: string, status: string) => (written: string) =>
  written
    .split('\n')
    .some((line) => /^wf:[^: ]+ /.test(line) && line.includes(status) && !line.includes(id));

describe('a host that stops while it starts the run that goes on', () => {
  for (const [saved, matches] of [
    ['its record', savesNextRecord],
    ['its workflow', (id: string) => savesNextWorkflow(id, 'pending')],
  ] as const) {
    for (const other of ['another that is open', 'one that opens later'] as const) {
      it(`with only ${saved} saved leaves the start to ${other}`, async () => {
        const store = stoppingStore();
        const seen: Seen = [];
        const first = await openServed({ storage: store.storage, generate: chargesThenReports() });
        const { id, contextId, review } = await heldTask(first);
        const next = () => nextHost(store.shared, { generate: chargesThenReports(seen) }, 0);
        const open = other === 'another that is open' ? await next() : undefined;
        const stopped = store.leaveAfter(matches(id));
        await settle(first, review, 'approved');
        await stopped;
        expect(first.world.charges).toEqual([4242]);

        const host = open ?? (await nextHost(store.shared, { generate: chargesThenReports(seen) }));
        const read = await host.follow('SubscribeToTask', { id });
        host.world.runtime.moveTo(60_000);
        await host.bureau.maintain();

        expect(textOf(await taskIn(host, id, COMPLETED))).toBe('It ended as success.');
        await waitUntil(() => statesOf(read).includes(COMPLETED), {
          message: 'the end to be read',
        });
        expect(statesOf(read).filter((state) => state !== WORKING)).toEqual([COMPLETED]);
        expect(seen).toHaveLength(1);
        expect(host.world.charges).toEqual([]);
        expect(await runsOf(host, contextId)).toHaveLength(2);
      });
    }
  }

  it('with the start recorded and its workflow not launched leaves it to one that is open', async () => {
    const store = stoppingStore();
    const seen: Seen = [];
    const first = await openServed({ storage: store.storage, generate: chargesThenReports() });
    const { id, contextId, review } = await heldTask(first);
    const other = await nextHost(store.shared, { generate: chargesThenReports(seen) }, 0);
    const launch = store.hold(savesNextWorkflow(id, 'running'));
    await settle(first, review, 'approved');
    await launch.reached;
    await untilKept('starting', first, contextId, id);
    const run = await nextRunOf(first, contextId, id);
    store.leave();
    // A host from before COR-3735 says that the run started once its workflow is prepared.
    await other.bureau.internals.sessionStore!.update(contextId, (session) => ({
      ...session!,
      metadata: {
        ...session!.metadata,
        [TASK_CONTINUATIONS_METADATA_KEY]: { [id]: { runs: [run], state: 'started' } },
      },
    }));
    await other.bureau.maintain();
    await quietFor(100);
    expect(await stateOf(other, id)).toBe(WORKING);
    expect(seen).toEqual([]);

    other.world.runtime.moveTo(60_000);
    await other.bureau.maintain();
    expect(textOf(await taskIn(other, id, COMPLETED))).toBe('It ended as success.');
    expect(seen).toHaveLength(1);
    expect(await runsOf(other, contextId)).toHaveLength(2);
  });
});

describe('two hosts whose clocks differ', () => {
  for (const decision of ['approved', 'denied'] as const) {
    it(`refuse an approval ${decision} on one after it expired on the other`, async () => {
      const store = stoppingStore();
      const seen: Seen = [];
      const generate = chargesThenReports(seen);
      const first = await openServed({
        storage: store.storage,
        generate,
        bureauOptions: manual,
      });
      const { id, contextId, review } = await heldTask(first);
      const ahead = await nextHost(store.shared, { generate, bureauOptions: manual }, 0);
      ahead.world.runtime.moveTo(DAY + 60_000);
      await ahead.bureau.maintain();
      await taskIn(ahead, id, COMPLETED);
      expect(first.bureau.reviews.list().map((waiting) => waiting.id)).toEqual([review]);

      const refused = await throwingRejectionOf(settle(first, review, decision));
      expect(refused).toThrow(`Review with id "${review}" is already resolved`);
      expect(first.world.charges).toEqual([]);
      expect(JSON.stringify(seen)).toContain(EXPIRED);
      expect(seen).toHaveLength(1);
      expect(await runsOf(first, contextId)).toHaveLength(2);

      await first.bureau.maintain();
      const session = await first.bureau.internals.sessionStore!.load(contextId);
      expect(session!.metadata['approvalResolutionStartedIds'] ?? []).toEqual([]);
    });
  }
});

describe('the pass over the stored sessions', () => {
  it('opens none but those with an approval that ran out or a task that waits for its run', async () => {
    const store = stoppingStore();
    const first = await openServed({ storage: store.storage, generate: chargesThenReports() });
    const held = await heldTask(first);
    const { sessionStore } = first.bureau.internals;
    for (let index = 0; index < 20; index += 1) {
      const conversationHistory = createConversationHistory();
      await sessionStore!.save(
        createAgentSession({ agentName: 'payer', id: `chat-${index}`, conversationHistory }),
      );
    }
    // Each chat's first save leaves an entry that is delivered once, and delivering it opens the chat.
    await first.bureau.maintain();
    await quietFor(100);
    // A body's key holds the session's id, each character as its four-digit code.
    const chats = Array.from('chat-', (letter) =>
      letter.charCodeAt(0).toString(16).padStart(4, '0'),
    );
    const read = spyOn(store.shared, 'get');
    cleanups.push(() => read.mockRestore());
    const opened = () => read.mock.calls.filter(([key]) => key.includes(chats.join('')));
    await sessionStore!.load('chat-0');
    expect(opened()).toHaveLength(1);

    await first.bureau.maintain();
    await expire(first);
    await taskIn(first, held.id, COMPLETED);
    expect(opened()).toHaveLength(1);
  });
});

describe('a decision whose outcome was not saved', () => {
  it('is told to the agent as one that may have run', async () => {
    const store = stoppingStore();
    const first = await openServed({
      storage: store.storage,
      generate: chargesThenReports(),
      beforeCharge: async () => store.leave(),
    });
    const { id, review } = await heldTask(first);
    await settle(first, review, 'approved').catch(() => undefined);
    expect(first.world.charges).toEqual([4242]);

    const seen: Seen = [];
    const next = await nextHost(store.shared, { generate: chargesThenReports(seen) }, HOUR);
    await expire(next);
    await taskIn(next, id, COMPLETED);
    expect(JSON.stringify(seen)).toContain(INTERRUPTED);
    expect(JSON.stringify(seen)).not.toContain(EXPIRED);
    expect(next.world.charges).toEqual([]);
  });

  it('ends at the deadline on the host that could not save it', async () => {
    const store = stoppingStore();
    const seen: Seen = [];
    let failing = true;
    const served = await openServed({
      storage: store.storage,
      generate: chargesThenReports(seen),
      beforeCharge: async () => refuseOutcomes(),
    });
    const refuseOutcomes = () =>
      store.refuse((written) => {
        const settles = written.includes('"resolvedReviewIds":["approval:');
        if (settles && failing) queueMicrotask(refuseOutcomes);
        return settles && failing;
      });
    const { id, contextId, review } = await heldTask(served);
    expect(await throwingRejectionOf(settle(served, review, 'approved'))).toThrow();
    failing = false;
    expect(await stateOf(served, id)).toBe(WORKING);

    await expire(served);
    await taskIn(served, id, COMPLETED);
    expect(JSON.stringify(seen)).toContain(INTERRUPTED);
    expect(served.world.charges).toEqual([4242]);
    expect(await runsOf(served, contextId)).toHaveLength(2);
  });
});

describe('a decision made in the chat by the task’s own owner', () => {
  for (const order of ['first', 'second'] as const) {
    it(`continues the one task when the chat asks ${order}`, async () => {
      const store = stoppingStore();
      const seen: Seen = [];
      const served = await openServed({
        storage: store.storage,
        authority: undefined,
        generate: chargesThenReports(seen),
      });
      const { id, contextId, review } = await heldTask(served);
      // The Bureau's own start waits at the write that takes the intent.
      const held =
        order === 'first'
          ? store.hold((written) => /"state":"owed"[^}]*"process"/.test(written))
          : undefined;
      const answered = served.resumeInChat(contextId, review);
      if (held !== undefined) {
        await held.reached;
        await quietFor(200);
        held.open();
      }
      expect(await answered).toContain('RUN_FINISHED');

      expect(textOf(await taskIn(served, id, COMPLETED))).toBe('It ended as success.');
      await served.bureau.maintain();
      const listed: Json = await served.rpc('ListTasks', { contextId });
      expect(listed.result.tasks.map((task: Json) => task.id)).toEqual([id]);
      expect(await runsOf(served, contextId)).toHaveLength(2);
      expect(seen).toHaveLength(1);
    });
  }
});

describe('what a session keeps of its tasks', () => {
  it('goes when the task’s runs are removed', async () => {
    const served = await openServed({
      bureauOptions: { retention: { tasks: { olderThan: DAY } } },
      generate: chargesThenReports(),
    });
    const { id, contextId, review } = await heldTask(served);
    await settle(served, review, 'approved');
    await taskIn(served, id, COMPLETED);
    expect(await keptOf(served, contextId, id)).toBeDefined();
    served.world.runtime.moveTo(3 * DAY);
    await served.bureau.maintain();
    await served.bureau.maintain();
    expect(await runsOf(served, contextId)).toEqual([]);
    await waitUntil(async () => (await keptOf(served, contextId, id)) === undefined, {
      message: 'the entry to go',
    });
  });

  it('stays with a run whose model workflows cannot be removed yet, and goes with it later', async () => {
    const served = await openServed({
      bureauOptions: { retention: { tasks: { olderThan: DAY } } },
      generate: chargesThenReports(),
    });
    const { id, contextId, review } = await heldTask(served);
    await settle(served, review, 'approved');
    await taskIn(served, id, COMPLETED);
    const engine = served.bureau.durableEngine()!;
    const list = engine.list.bind(engine);
    let refused = 0;
    const listing = spyOn(engine, 'list').mockImplementation(async (filter) => {
      if (filter?.type !== MODEL_WORKFLOW_TYPE) return list(filter);
      refused += 1;
      throw new Error('The store is away.');
    });
    served.world.runtime.moveTo(3 * DAY);
    await served.bureau.maintain();
    await served.bureau.maintain();
    expect(refused).toBeGreaterThan(0);
    expect(await runsOf(served, contextId)).toContain(id);
    expect(await keptOf(served, contextId, id)).toBeDefined();

    listing.mockRestore();
    await served.bureau.maintain();
    await served.bureau.maintain();
    expect(await runsOf(served, contextId)).toEqual([]);
    expect(await keptOf(served, contextId, id)).toBeUndefined();
  });

  it('is not an intent for ever when the run it follows has failed', async () => {
    const served = await openServed({
      bureauOptions: { retention: { tasks: { olderThan: DAY } } },
      generate: async () => {
        throw new Error('The model is gone.');
      },
    });
    const { id, contextId } = await served.start();
    await taskIn(served, id, FAILED);
    // An approval that was settled while the run was still on its way to failing.
    await served.bureau.internals.sessionStore!.update(contextId, (session) => ({
      ...session!,
      metadata: {
        ...session!.metadata,
        [TASK_CONTINUATIONS_METADATA_KEY]: { [id]: { runs: [], state: 'owed' } },
      },
    }));
    await served.bureau.maintain();
    await untilKept('started', served, contextId, id);
    expect(await stateOf(served, id)).toBe(FAILED);
    served.world.runtime.moveTo(3 * DAY);
    await served.bureau.maintain();
    await served.bureau.maintain();
    expect(await runsOf(served, contextId)).toEqual([]);
  });

  it('reads as no task once the record of the run that went on last is removed', async () => {
    const served = await openServed({ generate: chargesThenReports() });
    const { id, contextId, review } = await heldTask(served);
    await settle(served, review, 'approved');
    await taskIn(served, id, COMPLETED);
    const { taskRegistry } = served.bureau.internals;
    await taskRegistry.remove(await nextRunOf(served, contextId, id));

    const read: Json = await served.rpc('GetTask', { id });
    expect(read.error.code).toBe(-32001);
    const listed: Json = await served.rpc('ListTasks', { contextId });
    expect(listed.result.tasks).toEqual([]);
  });

  it('puts a reply right that was recorded while the task was still owed its run', async () => {
    const answer = gate();
    const reports = chargesThenReports();
    const served = await openServed({
      generate: async (context) => {
        if (context.conversation.getMessages().at(-1)?.toolResult !== undefined)
          await answer.opened;
        return reports(context);
      },
    });
    const { id, contextId, review } = await heldTask(served);
    // What a host that knows no continuation leaves when it reads the task between its runs.
    const { kv } = served.bureau.internals;
    const key = `bureau-a2a-task:v1:${encodeURIComponent(id)}`;
    const record = JSON.parse((await kv!.get(key))!);
    const stale = {
      messageId: `${id}:reply`,
      taskId: id,
      contextId,
      role: 'ROLE_AGENT',
      parts: [{ text: 'Asking first.' }],
    };
    await kv!.set(
      key,
      JSON.stringify({ ...record, replyRecorded: true, history: [...record.history, stale] }),
    );
    await settle(served, review, 'approved');
    await nextRunOf(served, contextId, id);
    expect(JSON.stringify(await readTask(served, id))).not.toContain('Asking first.');
    answer.open();

    const task = await taskIn(served, id, COMPLETED);
    expect(textOf(task)).toBe('It ended as success.');
    expect(JSON.stringify(task)).not.toContain('Asking first.');
    expect(JSON.stringify(task.history)).toContain('It ended as success.');
  });

  it('gives the agent an outcome whose row the conversation has lost', async () => {
    const shown: string[] = [];
    let calls = 0;
    const served = await openServed({
      generate: async ({ conversation }) => {
        calls += 1;
        if (calls === 1) return { content: 'Asking first.', toolCalls: [charge] };
        shown.push(JSON.stringify(conversation.getMessages().at(-1)?.content));
        return { content: 'Gone on.', toolCalls: [] };
      },
    });
    const { id, contextId, review } = await heldTask(served);
    await served.bureau.internals.sessionStore!.update(contextId, (session) => {
      const { conversationHistory: history } = session!;
      const ids = history.ids.filter((row) => {
        const { toolCall, toolResult } = history.messages[row]!;
        return toolCall === undefined && toolResult === undefined;
      });
      const messages = Object.fromEntries(ids.map((row) => [row, history.messages[row]!]));
      return { ...session!, conversationHistory: { ...history, ids, messages } };
    });
    await settle(served, review, 'approved');

    expect(textOf(await taskIn(served, id, COMPLETED))).toBe('Gone on.');
    expect(shown).toHaveLength(1);
    expect(shown[0]).toContain('4242');
  });
});
