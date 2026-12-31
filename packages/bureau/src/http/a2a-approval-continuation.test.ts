/**
 * What an agent does on an A2A task once the approval it waited on is answered or expires: it goes
 * on, once, in the same context, and the caller follows one task from start to end.
 */
import { createDefaultRuntimeServices } from '@lostgradient/lifecycle';
import { type GenerateFunction, stopWhen } from '@lostgradient/operative';
import { quietFor, waitUntil } from '@lostgradient/testing/wait-until';
import { afterEach, describe, expect, it } from 'bun:test';

import {
  approvalOf,
  askForChild,
  askingToolbox,
  CANCELED,
  charge,
  chargesThenReports,
  chargeTool,
  cleanUp,
  cleanups,
  COMPLETED,
  DAY,
  dayForKeyRuns,
  deadlineOf,
  decide,
  expectNoCall,
  expire,
  EXPIRED,
  FAILED,
  gate,
  heldAfterApproval,
  heldTask,
  INPUT_REQUIRED,
  INTERRUPTED,
  type Json,
  message,
  nextHost,
  nextRunOf,
  nextWorld,
  openServed,
  person,
  question,
  readTask,
  runsOf,
  type Seen,
  settle,
  SETTLED,
  stateOf,
  statesOf,
  stoppingStore,
  TASK_CONTINUATIONS_METADATA_KEY,
  taskIn,
  textOf,
  withTakeover,
  WORKING,
} from '../testing/expired-reviews.test-support.ts';
import { call as callPush, openPushBureau, webhook } from './a2a-push.test-support.ts';

afterEach(cleanUp);

describe('a task whose approval is settled', () => {
  for (const settled of SETTLED) {
    it(`goes on once ${settled}, and ends with the agent’s answer`, async () => {
      const seen: Seen = [];
      const { opened, open } = gate();
      const served = await openServed({ generate: heldAfterApproval(opened, seen) });
      const { id, contextId, review } = await heldTask(served);

      await settle(served, review, settled);
      await nextRunOf(served, contextId, id);
      expect(await stateOf(served, id)).toBe(WORKING);
      open();
      const task = await taskIn(served, id, COMPLETED);

      expect(seen).toHaveLength(1);
      expect(task.id).toBe(id);
      expect(task.contextId).toBe(contextId);
      expect(textOf(task)).toBe(`It ended as ${seen[0]!.outcome}.`);
      expect(task.artifacts.map((artifact: Json) => artifact.parts[0].text)).toEqual([
        `It ended as ${seen[0]!.outcome}.`,
      ]);
      expect(served.world.charges).toEqual(settled === 'approved' ? [4242] : []);
      expectNoCall(task);
    });
  }

  it('goes on in a Bureau that names nobody to answer', async () => {
    const served = await openServed({ authority: undefined, generate: chargesThenReports() });
    const { id, contextId, review } = await heldTask(served);
    await settle(served, review, 'approved');
    expect(textOf(await taskIn(served, id, COMPLETED))).toBe('It ended as success.');
    expect(await runsOf(served, contextId)).toHaveLength(2);
  });

  it('waits for the last approval of the turn', async () => {
    const asked = [
      { ...charge, id: 'first' },
      { ...charge, id: 'second', arguments: { cents: 7 } },
    ];
    let shown: unknown[] = [];
    const served = await openServed({
      generate: async ({ conversation }) => {
        const results = conversation.getMessages().filter((row) => row.toolResult !== undefined);
        if (results.length === 0) return { content: 'Asking first.', toolCalls: asked };
        shown = results.map((row) => row.toolResult?.outcome);
        return { content: 'Both are settled.', toolCalls: [] };
      },
    });
    const task = await served.start();
    await waitUntil(() => served.bureau.reviews.list().length === 2, { message: 'both approvals' });
    const [first, second] = served.bureau.reviews.list();

    await decide(served.bureau, first!.id, person);
    await quietFor(100);
    expect(await runsOf(served, task.contextId)).toEqual([task.id]);
    expect(await stateOf(served, task.id)).toBe(WORKING);

    await decide(served.bureau, second!.id, person);
    expect(textOf(await taskIn(served, task.id, COMPLETED))).toBe('Both are settled.');
    expect(shown).toEqual(['success', 'success']);
    expect(await runsOf(served, task.contextId)).toHaveLength(2);
  });

  it('starts nothing for a child’s approval, whose run is still going', async () => {
    const { opened, open } = gate();
    const served = await openServed({
      generate: async () => {
        await opened;
        return { content: 'Done.', toolCalls: [] };
      },
    });
    const task = await served.start();
    const child = await askForChild(served.bureau, task.id);

    await decide(served.bureau, child.id, person);
    await waitUntil(() => child.answers.length === 1, { message: 'the child to be answered' });
    open();

    expect(textOf(await taskIn(served, task.id, COMPLETED))).toBe('Done.');
    await quietFor(100);
    expect(await runsOf(served, task.contextId)).toEqual([task.id]);
  });
});

describe('what the agent is shown', () => {
  it('is the tool’s result', async () => {
    const seen: Seen = [];
    const served = await openServed({ generate: chargesThenReports(seen) });
    const { id, review } = await heldTask(served);
    await settle(served, review, 'approved');
    await taskIn(served, id, COMPLETED);
    expect(seen).toEqual([{ outcome: 'success', content: { charged: 4242 } }]);
  });

  it('is a denial, without the owner’s note', async () => {
    const rows: string[] = [];
    const kept: string[] = [];
    const seen: Seen = [];
    const generate = chargesThenReports(seen);
    const served = await openServed({
      generate: async (context) => {
        // A row's metadata keeps the note for people, and no provider sends it.
        const said = context.conversation.getMessages();
        kept.push(JSON.stringify(said.map(({ metadata }) => metadata)));
        rows.push(JSON.stringify(said.map(({ metadata: _kept, ...row }) => row)));
        return generate(context);
      },
    });
    const { id, contextId, review } = await heldTask(served);
    await settle(served, review, 'denied');
    await taskIn(served, id, COMPLETED);

    expect(seen).toHaveLength(1);
    expect(JSON.stringify(seen)).toContain('denied');
    // A later message in the context reads the same conversation.
    const next: Json = await served.rpc('SendMessage', {
      message: message('Why?', { contextId }),
      configuration: { returnImmediately: true },
    });
    await approvalOf(served.bureau, next.result.task.id);
    expect(rows).toHaveLength(3);
    expect(rows.join()).not.toContain('Private');
    // The chat reads from the row that the agent wasn't given the note kept beside it.
    expect(kept.at(-1)).toContain('Private');
    expect(kept.at(-1)).toContain('"noteWithheld":true');
  });

  it('is that nobody answered in time', async () => {
    const seen: Seen = [];
    const served = await openServed({ generate: chargesThenReports(seen) });
    const { id, review } = await heldTask(served);
    await settle(served, review, 'expired');
    await taskIn(served, id, COMPLETED);
    expect(seen).toHaveLength(1);
    expect(JSON.stringify(seen)).toContain(EXPIRED);
    expect(JSON.stringify(seen)).not.toContain('Operator approval');
  });
});

describe('one task over two runs', () => {
  it('is listed once, under its first id', async () => {
    const { opened, open } = gate();
    const served = await openServed({ generate: heldAfterApproval(opened) });
    const { id, contextId, review } = await heldTask(served);
    await settle(served, review, 'approved');
    const second = await nextRunOf(served, contextId, id);

    const listed = async (extra: Json = {}): Promise<Array<[string, string]>> => {
      const answer = await served.rpc('ListTasks', { contextId, ...extra });
      return answer.result.tasks.map((task: Json) => [task.id, task.status.state]);
    };
    expect(await listed()).toEqual([[id, WORKING]]);
    expect(await listed({ status: COMPLETED })).toEqual([]);
    open();
    await taskIn(served, id, COMPLETED);
    expect(await listed()).toEqual([[id, COMPLETED]]);
    expect(await listed({ status: COMPLETED })).toEqual([[id, COMPLETED]]);

    for (const method of ['GetTask', 'CancelTask', 'SubscribeToTask']) {
      const own: Json = await served.rpc(method, { id: second });
      expect(own.error.code).toBe(-32001);
    }
  });

  it('answers a blocking send with the agent’s last answer', async () => {
    const served = await openServed({ generate: chargesThenReports() });
    const sending = served.rpc('SendMessage', { message: message('Charge it') });
    await waitUntil(() => served.bureau.reviews.list().length > 0, { message: 'the approval' });
    const [review] = served.bureau.reviews.list();
    await settle(served, review!.id, 'approved');

    const answer = await sending;
    const { task } = answer.result;
    expect(task.id).toBe(review!.runId);
    expect(task.status.state).toBe(COMPLETED);
    expect(textOf(task)).toBe('It ended as success.');
  });

  for (const durableHistory of [true, false]) {
    it(`streams to its end ${durableHistory ? 'from the durable history' : 'without a durable history'}`, async () => {
      const { opened, open } = gate();
      const served = await openServed({ durableHistory, generate: heldAfterApproval(opened) });
      const sent = await served.follow('SendStreamingMessage', { message: message('Charge it') });
      await waitUntil(() => served.bureau.reviews.list().length > 0, { message: 'the approval' });
      const { id: review, runId } = served.bureau.reviews.list()[0]!;
      const id = runId;
      const { contextId } = await readTask(served, id);

      await settle(served, review, 'approved');
      await nextRunOf(served, contextId, id);
      const joined = await served.follow('SubscribeToTask', { id });
      await waitUntil(() => joined.length > 0, { message: 'the snapshot' });
      open();
      await waitUntil(() => [sent, joined].every((each) => statesOf(each).at(-1) === COMPLETED), {
        message: 'both streams to end',
      });

      expect(statesOf(joined)).toEqual([WORKING, COMPLETED]);
      expect(statesOf(sent).filter((state) => state === COMPLETED)).toHaveLength(1);
      for (const frames of [sent, joined]) {
        const ids = frames.map(
          (frame) =>
            (frame.task?.id ?? (frame.statusUpdate ?? frame.artifactUpdate).taskId) as string,
        );
        expect(new Set(ids)).toEqual(new Set([id]));
        expect(JSON.stringify(frames)).toContain('It ended as success.');
        expect(JSON.stringify(frames.at(-1))).not.toContain('Asking first.');
      }
      expectNoCall([sent, joined]);
    });
  }

  it('is followed from the last event a caller saw, across the approval', async () => {
    const { opened, open } = gate();
    const served = await openServed({ generate: heldAfterApproval(opened) });
    const { id, contextId, review } = await heldTask(served);
    await settle(served, review, 'approved');
    await nextRunOf(served, contextId, id);
    // The first event the task's first run kept.
    const page = (await served.bureau.tasks.events(id, { limit: 1 })) as Json;

    const resumed = await served.follow(
      'SubscribeToTask',
      { id },
      { 'Last-Event-ID': page.events[0].cursor },
    );
    open();
    await waitUntil(() => statesOf(resumed).at(-1) === COMPLETED, { message: 'the stream to end' });

    expect(statesOf(resumed).filter((state) => state !== WORKING)).toEqual([COMPLETED]);
    expect(JSON.stringify(resumed)).toContain('It ended as success.');
    expectNoCall(resumed);
  });

  it('is pushed as one task, whose end is told once', async () => {
    const charges: number[] = [];
    const fixture = await openPushBureau(chargesThenReports(), {
      agent: {
        toolbox: askingToolbox(chargeTool(charges), createDefaultRuntimeServices()),
        stopWhen: stopWhen.some(stopWhen.pendingApproval(), stopWhen.noToolCalls()),
      },
      bureauOptions: { approvalAuthority: dayForKeyRuns },
    });
    cleanups.push(() => fixture.dispose());
    fixture.startDelivery();
    const sent = await callPush(fixture, 'SendMessage', {
      message: message('Charge it'),
      configuration: { returnImmediately: true, taskPushNotificationConfig: webhook(fixture) },
    });
    const { id } = sent.result.task;
    const review = await approvalOf(fixture.opened.bureau, id);
    await decide(fixture.opened.bureau, review.id, person);
    await waitUntil(() => fixture.receiver.kinds().includes(`status:${COMPLETED}`), {
      message: 'the end to be delivered',
    });
    await quietFor(100);

    const bodies = fixture.receiver.requests.map((request) => request.body);
    const ends = bodies.filter((body) => body.statusUpdate?.status.state === COMPLETED);
    expect(ends).toHaveLength(1);
    expect(ends[0].statusUpdate.taskId).toBe(id);
    expect(JSON.stringify(bodies)).toContain('It ended as success.');
    expect(JSON.stringify(bodies)).not.toContain('Asking first.');
    expect(charges).toEqual([4242]);
  });
});

describe('a host that stops', () => {
  for (const settled of SETTLED) {
    for (const side of ['before', 'after'] as const) {
      it(`${side} the write that keeps the outcome continues a task ${settled} once`, async () => {
        const store = stoppingStore();
        const first = await openServed({ storage: store.storage, generate: chargesThenReports() });
        const { id, contextId, review } = await heldTask(first);
        store.stopAt(side);
        await settle(first, review, settled);

        const seen: Seen = [];
        const ahead = settled === 'expired' && side === 'after' ? DAY + 180_000 : 60_000;
        const next = await nextHost(
          await store.left(),
          { generate: chargesThenReports(seen) },
          ahead,
        );
        if (side === 'before') {
          // Nothing was kept, so the approval still holds the task, until it expires.
          await quietFor(100);
          expect(await stateOf(next, id)).toBe(WORKING);
          expect(seen).toEqual([]);
          await expire(next);
        }
        const task = await taskIn(next, id, COMPLETED);

        expect(seen).toHaveLength(1);
        expect(textOf(task)).toBe(`It ended as ${seen[0]!.outcome}.`);
        // An answer whose outcome was not kept is not told as one that nobody gave.
        const interrupted = side === 'before' && settled !== 'expired';
        expect(JSON.stringify(seen).includes(INTERRUPTED)).toBe(interrupted);
        expect(JSON.stringify(seen).includes(EXPIRED)).toBe(settled === 'expired');
        expect(await runsOf(next, contextId)).toHaveLength(2);
        // The call ran on the host that stopped, and never again.
        expect(next.world.charges).toEqual([]);
      });
    }
  }

  it('leaves one run to start when two hosts open its home at once', async () => {
    const store = stoppingStore();
    const first = await openServed({ storage: store.storage, generate: chargesThenReports() });
    const { id, contextId, review } = await heldTask(first);
    store.stopAt('after');
    await settle(first, review, 'approved');

    const seen: Seen = [];
    const generate = chargesThenReports(seen);
    const left = await store.left();
    const hosts = await Promise.all([nextHost(left, { generate }), nextHost(left, { generate })]);
    await Promise.all(hosts.map((host) => taskIn(host, id, COMPLETED)));
    await quietFor(200);

    expect(seen).toHaveLength(1);
    expect(await runsOf(hosts[0], contextId)).toHaveLength(2);
    for (const host of hosts) {
      expect(textOf(await readTask(host, id))).toBe('It ended as success.');
    }
  });

  it('is not needed for an approval that ran out while no host was open', async () => {
    const seen: Seen = [];
    const served = await openServed({ generate: chargesThenReports(seen) });
    const { id, contextId } = await heldTask(served);
    served.world.runtime.moveTo(DAY + 60_000);
    const next = await served.reopen();
    await next.bureau.maintain();

    await taskIn(next, id, COMPLETED);
    expect(seen).toHaveLength(1);
    expect(JSON.stringify(seen)).toContain(EXPIRED);
    expect(await runsOf(next, contextId)).toHaveLength(2);
  });

  it('during the run that continues a task leaves that run to the next host', async () => {
    const { opened, open } = gate();
    const store = stoppingStore();
    const first = await openServed({
      storage: store.storage,
      generate: heldAfterApproval(opened),
    });
    const { id, contextId, review } = await heldTask(first);
    await settle(first, review, 'approved');
    const second = await nextRunOf(first, contextId, id);
    await waitUntil(
      async () => {
        const session = await first.bureau.internals.sessionStore!.load(contextId);
        const held = session!.metadata[TASK_CONTINUATIONS_METADATA_KEY] as Json;
        return held[id].state === 'started';
      },
      { message: 'the run to have started' },
    );

    const seen: Seen = [];
    const left = await store.stop();
    const next = await withTakeover(() => nextHost(left, { generate: chargesThenReports(seen) }));
    next.takeOver();
    expect(textOf(await taskIn(next, id, COMPLETED))).toBe('It ended as success.');
    expect(seen).toHaveLength(1);
    const runIds = await runsOf(next, contextId);
    expect(runIds.toSorted()).toEqual([id, second].toSorted());
    expect(next.world.charges).toEqual([]);
    // The stopped host closes once its model has answered.
    open();
  });

  it('leaves a task that ended without an intent as it ended', async () => {
    const seen: Seen = [];
    const served = await openServed({ generate: chargesThenReports(seen) });
    const { id, contextId, review } = await heldTask(served);
    await settle(served, review, 'denied');
    await taskIn(served, id, COMPLETED);
    // The home as a Bureau that saves no intent leaves it.
    await served.bureau.internals.sessionStore!.update(contextId, (session) => {
      const { [TASK_CONTINUATIONS_METADATA_KEY]: _intent, ...metadata } = session!.metadata;
      return { ...session!, metadata };
    });

    const next = await served.reopen();
    await quietFor(200);

    expect(await stateOf(next, id)).toBe(COMPLETED);
    expect(seen).toHaveLength(1);
    expect(await runsOf(next, contextId)).toHaveLength(2);
  });

  it('has started one run when the decision was repeated and raced', async () => {
    const seen: Seen = [];
    const served = await openServed({ generate: chargesThenReports(seen) });
    const { id, contextId, review } = await heldTask(served);

    await Promise.allSettled([
      settle(served, review, 'approved'),
      settle(served, review, 'approved'),
      settle(served, review, 'denied'),
    ]);
    await taskIn(served, id, COMPLETED);
    await settle(served, review, 'approved').catch(() => undefined);
    const next = await served.reopen();
    await quietFor(200);

    expect(textOf(await readTask(next, id))).toBe(`It ended as ${seen[0]!.outcome}.`);
    expect(seen).toHaveLength(1);
    expect(served.world.charges.length).toBeLessThanOrEqual(1);
    expect(await runsOf(next, contextId)).toHaveLength(2);
  });
});

/** Whether the turn is the one that `text` began. */
const isTurnOf = (conversation: Parameters<GenerateFunction>[0]['conversation'], text: string) => {
  const last = conversation.getMessages().at(-1);
  return last?.role === 'user' && JSON.stringify(last.content).includes(text);
};

describe('a context with more than one task', () => {
  it('continues a task once the run that is going has ended', async () => {
    const other = gate();
    const reports = chargesThenReports();
    const served = await openServed({
      generate: async (context) => {
        if (isTurnOf(context.conversation, 'Meanwhile')) {
          await other.opened;
          return { content: 'Also done.', toolCalls: [] };
        }
        if (isTurnOf(context.conversation, 'has its result')) {
          return { content: 'Back to it.', toolCalls: [] };
        }
        return reports(context);
      },
    });
    const { id, contextId, review } = await heldTask(served);
    const sent: Json = await served.rpc('SendMessage', {
      message: message('Meanwhile', { contextId }),
      configuration: { returnImmediately: true },
    });
    const meanwhile = sent.result.task.id;

    await settle(served, review, 'approved');
    await quietFor(200);
    expect(await runsOf(served, contextId)).toHaveLength(2);
    expect(await stateOf(served, id)).toBe(WORKING);

    other.open();
    expect(textOf(await taskIn(served, meanwhile, COMPLETED))).toBe('Also done.');
    expect(textOf(await taskIn(served, id, COMPLETED))).toBe('Back to it.');
    expect(await runsOf(served, contextId)).toHaveLength(3);
  });

  it('continues a task while another waits on an approval of its own', async () => {
    let calls = 0;
    const served = await openServed({
      generate: async ({ conversation }) => {
        const asks = isTurnOf(conversation, 'Charge it') || isTurnOf(conversation, 'And another');
        if (!asks || isTurnOf(conversation, 'has its result')) {
          return { content: 'Finished.', toolCalls: [] };
        }
        calls += 1;
        return { content: 'Asking.', toolCalls: [{ ...charge, id: `charge-${calls}` }] };
      },
    });
    const { id, contextId, review } = await heldTask(served);
    const sent: Json = await served.rpc('SendMessage', {
      message: message('And another', { contextId }),
      configuration: { returnImmediately: true },
    });
    const other = sent.result.task.id;
    const waiting = await approvalOf(served.bureau, other);

    await settle(served, review, 'approved');
    expect(textOf(await taskIn(served, id, COMPLETED))).toBe('Finished.');

    expect(served.bureau.reviews.list().map((each) => each.id)).toEqual([waiting.id]);
    const session = await served.bureau.internals.sessionStore!.load(contextId);
    const waits = Object.values(session!.conversationHistory.messages)
      .map((row) => row?.toolResult)
      .filter((result) => result?.outcome === 'action_required');
    expect(waits.map((result) => result?.callId)).toEqual(['charge-2']);
    expect(await stateOf(served, other)).toBe(WORKING);

    await settle(served, waiting.id, 'denied');
    expect(textOf(await taskIn(served, other, COMPLETED))).toBe('Finished.');
  });
});

describe('a run that continues a task', () => {
  it('is the caller’s, and holds the task again when it asks for another approval', async () => {
    let calls = 0;
    const served = await openServed({
      generate: async () => {
        calls += 1;
        return calls <= 2
          ? { content: 'Asking.', toolCalls: [{ ...charge, id: `charge-${calls}` }] }
          : { content: 'Both charged.', toolCalls: [] };
      },
    });
    const { id, contextId, review } = await heldTask(served);
    await settle(served, review, 'approved');
    const secondRun = await nextRunOf(served, contextId, id);
    const second = await approvalOf(served.bureau, secondRun);
    const { status } = await readTask(served, id);
    expect(status.state).toBe(WORKING);
    expect(status.message).toBeUndefined();

    // The same rules, after a restart too: a person answers, within the day the authority gives.
    const next = await served.reopen();
    const { taskRegistry } = next.bureau.internals;
    const firstRecord = await taskRegistry.record(id);
    expect(firstRecord!.startedBy).toBe('api-key');
    expect(await taskRegistry.record(secondRun)).toMatchObject({
      startedBy: 'api-key',
      owner: firstRecord!.owner,
      a2aTask: id,
    });
    const restored = await approvalOf(next.bureau, secondRun);
    expect(deadlineOf(restored)).toBeGreaterThan(0);
    expect(deadlineOf(restored)).toBe(deadlineOf(second));
    expect(await stateOf(next, id)).toBe(WORKING);
    const refused: Json = await next.rpc('SendMessage', {
      message: message('Yes, go on', { taskId: id }),
    });
    expect(refused.error.message).toContain('is still working');
    expect(next.bureau.reviews.list()).toHaveLength(1);

    await settle(next, second.id, 'approved');
    expect(textOf(await taskIn(next, id, COMPLETED))).toBe('Both charged.');
    expect(await runsOf(next, contextId)).toHaveLength(3);
    expect(served.world.charges).toEqual([4242, 4242]);
  });

  it('keeps the task until its last run is due for removal, and then removes all of it', async () => {
    let calls = 0;
    const served = await openServed({
      bureauOptions: { retention: { tasks: { olderThan: DAY } } },
      generate: async () => {
        calls += 1;
        return calls <= 2
          ? { content: 'Asking.', toolCalls: [{ ...charge, id: `charge-${calls}` }] }
          : { content: 'Both charged.', toolCalls: [] };
      },
    });
    const { id, contextId, review } = await heldTask(served);
    served.world.runtime.moveTo(DAY - 60_000);
    await settle(served, review, 'approved');
    const second = await approvalOf(served.bureau, await nextRunOf(served, contextId, id));
    // The first run is due for removal by then, and the approval still waits.
    served.world.runtime.moveTo(2 * DAY - 120_000);
    await served.bureau.maintain();
    await served.bureau.maintain();
    expect(await stateOf(served, id)).toBe(WORKING);

    await settle(served, second.id, 'approved');
    await taskIn(served, id, COMPLETED);
    served.world.runtime.moveTo(5 * DAY);
    await served.bureau.maintain();
    await served.bureau.maintain();
    expect(await runsOf(served, contextId)).toEqual([]);
  });

  it('reads as input required when it asks its caller, whose answer it takes', async () => {
    let calls = 0;
    const served = await openServed({
      generate: async () => {
        calls += 1;
        if (calls === 1) return { content: 'Asking first.', toolCalls: [charge] };
        if (calls === 2) return { content: '', toolCalls: [question()] };
        return { content: 'All done.', toolCalls: [] };
      },
    });
    const { id, review } = await heldTask(served);
    const frames = await served.follow('SubscribeToTask', { id });
    await settle(served, review, 'approved');

    await taskIn(served, id, INPUT_REQUIRED);
    await waitUntil(() => statesOf(frames).at(-1) === INPUT_REQUIRED, {
      message: 'the stream to ask',
    });

    const answered: Json = await served.rpc('SendMessage', {
      message: message('The blue one', { taskId: id }),
    });
    expect(answered.error).toBeUndefined();
    expect(answered.result.task.id).toBe(id);
    const task = await taskIn(served, id, COMPLETED);
    expect(textOf(task)).toBe('All done.');
    expectNoCall(task);
  });
});

describe('a canceled task', () => {
  for (const settled of SETTLED) {
    it(`never goes on, though its approval is then ${settled}`, async () => {
      const seen: Seen = [];
      const served = await openServed({ generate: chargesThenReports(seen) });
      const { id, contextId, review } = await heldTask(served);
      const canceled: Json = await served.rpc('CancelTask', { id });
      expect(canceled.result.status.state).toBe(CANCELED);

      await settle(served, review, settled).catch(() => undefined);
      const next = await served.reopen();
      await quietFor(200);

      expect(await stateOf(next, id)).toBe(CANCELED);
      expect(seen).toEqual([]);
      expect(await runsOf(next, contextId)).toEqual([id]);
      expect(served.world.charges).toEqual([]);
    });
  }

  it('stops the run that continues it', async () => {
    const { opened } = gate();
    const served = await openServed({ generate: heldAfterApproval(opened) });
    const { id, contextId, review } = await heldTask(served);
    const frames = await served.follow('SubscribeToTask', { id });
    await settle(served, review, 'approved');
    const second = await nextRunOf(served, contextId, id);

    const canceled: Json = await served.rpc('CancelTask', { id });
    expect(canceled.error).toBeUndefined();
    await taskIn(served, id, CANCELED);
    await waitUntil(() => statesOf(frames).at(-1) === CANCELED, { message: 'the stream to end' });
    await waitUntil(
      async () => {
        const record = await served.bureau.internals.taskRegistry.record(second);
        return record?.settled?.status === 'canceled';
      },
      { message: 'the run to stop' },
    );
    const again: Json = await served.rpc('CancelTask', { id });
    expect(again.error.code).toBe(-32002);
    expect(await stateOf(await served.reopen(), id)).toBe(CANCELED);
  });

  it('never goes on when it is canceled while the approved call runs', async () => {
    const { opened, open } = gate();
    const seen: Seen = [];
    let running = false;
    const served = await openServed({
      generate: chargesThenReports(seen),
      beforeCharge: async () => {
        running = true;
        await opened;
      },
    });
    // Before the Bureau closes, which waits for the call.
    cleanups.push(() => open());
    const { id, contextId, review } = await heldTask(served);
    const deciding = settle(served, review, 'approved').catch(() => undefined);
    await waitUntil(() => running, { message: 'the call to run' });
    expect(await stateOf(served, id)).toBe(WORKING);

    const canceled: Json = await served.rpc('CancelTask', { id });
    expect(canceled.result.status.state).toBe(CANCELED);
    open();
    await deciding;
    await quietFor(200);

    expect(await stateOf(served, id)).toBe(CANCELED);
    expect(seen).toEqual([]);
    expect(await runsOf(served, contextId)).toEqual([id]);
  });

  it('never goes on when it is canceled between the decision and the start', async () => {
    const other = gate();
    const seen: Seen = [];
    const reports = chargesThenReports(seen);
    const served = await openServed({
      generate: async (context) => {
        if (!isTurnOf(context.conversation, 'Meanwhile')) return reports(context);
        await other.opened;
        return { content: 'Also done.', toolCalls: [] };
      },
    });
    const { id, contextId, review } = await heldTask(served);
    const sent: Json = await served.rpc('SendMessage', {
      message: message('Meanwhile', { contextId }),
      configuration: { returnImmediately: true },
    });
    await settle(served, review, 'approved');
    const frames = await served.follow('SubscribeToTask', { id });
    await waitUntil(() => frames.length > 0, { message: 'the snapshot' });

    const canceled: Json = await served.rpc('CancelTask', { id });
    expect(canceled.result.status.state).toBe(CANCELED);
    await waitUntil(() => statesOf(frames).at(-1) === CANCELED, { message: 'the stream to end' });
    other.open();
    await taskIn(served, sent.result.task.id, COMPLETED);
    await quietFor(200);

    expect(await stateOf(served, id)).toBe(CANCELED);
    expect(seen).toEqual([]);
    expect(await runsOf(served, contextId)).toHaveLength(2);
  });
});

describe('a task whose agent is gone', () => {
  it('keeps an approval nobody settled, and goes on once the agent is back', async () => {
    const store = stoppingStore();
    const first = await openServed({ storage: store.storage, generate: chargesThenReports() });
    const { id } = await heldTask(first);
    const left = await store.stop();
    const world = await nextWorld(left, { bureauOptions: { agents: {} } });
    const bureau = await world.open();
    await expire({ bureau, world });
    await bureau.dispose();

    const seen: Seen = [];
    const again = await nextHost(left, { generate: chargesThenReports(seen) }, DAY + 120_000);
    expect(await stateOf(again, id)).toBe(WORKING);
    await again.bureau.maintain();
    await taskIn(again, id, COMPLETED);
    expect(seen).toHaveLength(1);
    expect(JSON.stringify(seen)).toContain(EXPIRED);
  });

  it('fails, naming no call or tool, and stays failed', async () => {
    const store = stoppingStore();
    const first = await openServed({ storage: store.storage, generate: chargesThenReports() });
    const { id, contextId, review } = await heldTask(first);
    store.stopAt('after');
    await settle(first, review, 'approved');
    const left = await store.left();

    const world = await nextWorld(left, { bureauOptions: { agents: {} } });
    const bureau = await world.open();
    await waitUntil(
      async () => {
        const session = await bureau.internals.sessionStore!.load(contextId);
        const held = session!.metadata[TASK_CONTINUATIONS_METADATA_KEY] as Json;
        return held[id].state === 'failed';
      },
      { message: 'the task to fail' },
    );
    await bureau.dispose();

    // A host that serves the agent again reads the task as it ended.
    const seen: Seen = [];
    const again = await nextHost(left, { generate: chargesThenReports(seen) }, 120_000);
    const task = await taskIn(again, id, FAILED);
    expect(textOf(task)).toBe('The agent could not continue this task.');
    expectNoCall(task);
    expect(seen).toEqual([]);
    expect(await runsOf(again, contextId)).toEqual([id]);
    const frames = await again.follow('SubscribeToTask', { id });
    await quietFor(100);
    expectNoCall(frames);
  });
});
