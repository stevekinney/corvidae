/**
 * What an A2A caller sees of its task while someone else decides an approval in it: the task is
 * working. A question the agent asks is still the caller's to answer.
 */
import { createDefaultRuntimeServices } from '@lostgradient/lifecycle';
import { stopWhen } from '@lostgradient/operative';
import { rejectionOf } from '@lostgradient/testing/promise-outcome';
import { quietFor, waitUntil } from '@lostgradient/testing/wait-until';
import { afterEach, describe, expect, it } from 'bun:test';

import type { ApprovalAuthority } from '../approval-authority.ts';
import { digestCommandPayload } from '../command-ledger.ts';
import { INTERACTIVE_SURFACE_CONTRACT_VERSION } from '../interactive-surface/types.ts';
import { createTasksRespondLedger } from '../run-request-validation.ts';
import { TASKS_RESPOND_OPERATION_VERSION } from '../tasks/respond-to-task.ts';
import {
  approvalOf,
  askForChild,
  askingToolbox,
  chargesOnce,
  chargeTool,
  DAY,
  dayForKeyRuns,
  decide,
  person,
} from '../testing/expired-reviews.test-support.ts';
import { A2UI_EXTENSION_URI } from '../a2ui/catalogs.ts';
import {
  asksFirst,
  CANCELED,
  charge,
  cleanUp,
  cleanups,
  COMPLETED,
  expectNoCall,
  heldTask,
  INPUT_REQUIRED,
  type Json,
  message,
  openServed as serve,
  question,
  readTask,
  type Served,
  statesOf,
  WORKING,
} from './a2a-approval.test-support.ts';
import { COMMAND_RECEIPTS_EXTENSION_URI } from './a2a-command-receipts.ts';
import { call as callPush, openPushBureau, webhook } from './a2a-push.test-support.ts';

afterEach(cleanUp);

describe('a task an approval holds', () => {
  it('reads as working, with no message, wherever the caller reads it', async () => {
    const served = await serve();
    const { id, contextId } = await heldTask(served);

    const task = await readTask(served, id);
    expect(task.status.state).toBe(WORKING);
    expect(task.status.message).toBeUndefined();
    expectNoCall(task);

    const other = await served.start('Charge it');
    await approvalOf(served.bureau, other.id);
    const working: Json = await served.rpc('ListTasks', { status: WORKING, pageSize: 1 });
    expect(working.result).toMatchObject({ totalSize: 2, pageSize: 1 });
    const second: Json = await served.rpc('ListTasks', {
      status: WORKING,
      pageSize: 1,
      pageToken: working.result.nextPageToken,
    });
    const listed: Json[] = [...working.result.tasks, ...second.result.tasks];
    expect(new Set(listed.map((each) => each.id))).toEqual(new Set([id, other.id]));
    expectNoCall([working, second]);
    const waiting: Json = await served.rpc('ListTasks', { status: INPUT_REQUIRED });
    expect(waiting.result).toMatchObject({ totalSize: 0 });
    const inContext: Json = await served.rpc('ListTasks', { contextId });
    expect(inContext.result.tasks[0].status.state).toBe(WORKING);
  });

  it('is what a send answers when it returns at once, and its revision names no call', async () => {
    const served = await serve();
    const active = { 'A2A-Extensions': COMMAND_RECEIPTS_EXTENSION_URI };
    const first = message('Charge it');
    const params = { message: first, configuration: { returnImmediately: true } };
    const sent: Json = await served.rpc('SendMessage', params, active);
    await approvalOf(served.bureau, sent.result.task.id);

    const retried: Json = await served.rpc('SendMessage', params, active);
    expect(retried.result.task.id).toBe(sent.result.task.id);
    expect(retried.result.task.status.state).toBe(WORKING);
    expect(retried.result.task.metadata[COMMAND_RECEIPTS_EXTENSION_URI].revision).toBe(
      'working::1',
    );
    expectNoCall(retried);
  });

  it('keeps a blocking send waiting until the task ends', async () => {
    const served = await serve();
    let answered: Json;
    const sending = served.rpc('SendMessage', { message: message('Charge it') }).then((answer) => {
      answered = answer;
    });
    await waitUntil(() => served.bureau.reviews.list().length > 0, { message: 'the approval' });
    await quietFor(100);
    expect(answered).toBeUndefined();

    await decide(served.bureau, served.bureau.reviews.list()[0]!.id, person);
    await sending;

    expect(answered.result.task.status.state).toBe(COMPLETED);
    expectNoCall(answered);
  });

  for (const durableHistory of [true, false]) {
    it(`streams no change ${durableHistory ? 'from the durable history' : 'without a durable history'}`, async () => {
      const served = await serve({ durableHistory });
      const sent = await served.follow('SendStreamingMessage', { message: message('Charge it') });
      const review = await waitForReview(served);
      const joined = await served.follow('SubscribeToTask', { id: review.runId });
      await waitUntil(() => joined.length > 0, { message: 'the snapshot' });
      await quietFor(100);

      expect(new Set(statesOf(sent))).toEqual(
        new Set(statesOf(sent).filter((state) => state !== INPUT_REQUIRED)),
      );
      expect(statesOf(sent).at(-1)).toBe(WORKING);
      expect(statesOf(joined)).toEqual([WORKING]);

      await decide(served.bureau, review.id, person);
      await waitUntil(() => [sent, joined].every((each) => statesOf(each).at(-1) === COMPLETED), {
        message: 'both streams to end',
      });
      expect(statesOf(joined)).toEqual([WORKING, COMPLETED]);
      expectNoCall([sent, joined]);
    });
  }

  for (const [outcome, settle] of [
    ['approved', (served, id) => decide(served.bureau, id, person)],
    ['denied', (served, id) => decide(served.bureau, id, person, { decision: 'deny' })],
    [
      'expired',
      async (served) => {
        served.world.runtime.moveTo(DAY + 60_000);
        await served.bureau.maintain();
      },
    ],
  ] satisfies readonly (readonly [string, (served: Served, id: string) => Promise<unknown>])[]) {
    it(`ends as it does on any task once ${outcome}, naming no call`, async () => {
      const served = await serve();
      const { id, review } = await heldTask(served);
      const frames = await served.follow('SubscribeToTask', { id });

      await settle(served, review);

      let task: Json;
      await waitUntil(
        async () => {
          task = await readTask(served, id);
          return task.status.state !== WORKING;
        },
        { message: 'the task to end' },
      );
      expect(['TASK_STATE_COMPLETED', 'TASK_STATE_FAILED']).toContain(task.status.state);
      await waitUntil(() => statesOf(frames).at(-1) === task.status.state, {
        message: 'the stream to say so',
      });
      expectNoCall([task, frames]);
      expect(served.world.charges).toEqual(outcome === 'approved' ? [4242] : []);
    });
  }

  it('takes no message, and says how to start another task', async () => {
    const served = await serve();
    const { id, contextId } = await heldTask(served);

    const refused: Json = await served.rpc('SendMessage', {
      message: message('Hurry up', { taskId: id }),
    });

    expect(refused.error.code).toBe(-32004);
    expect(refused.error.message).toContain('is still working');
    expect(refused.error.message).toContain('without a taskId starts another');
    expectNoCall(refused);

    const next = await served.start('Something else');
    expect(next.id).not.toBe(id);
    const sameContext: Json = await served.rpc('SendMessage', {
      message: message('And this', { contextId }),
      configuration: { returnImmediately: true },
    });
    expect(sameContext.result.task.id).not.toBe(id);
  });

  it('is canceled with its approval, and the tool never runs', async () => {
    const served = await serve();
    const { id, review } = await heldTask(served);

    const canceled: Json = await served.rpc('CancelTask', { id });

    expect(canceled.result.status.state).toBe(CANCELED);
    expectNoCall(canceled);
    expect(served.bureau.reviews.list().map((each) => each.id)).not.toContain(review);
    expect(await served.bureau.reviews.get(review)).toMatchObject({ status: 'canceled' });
    expect(served.world.charges).toEqual([]);
  });
});

/** The approval of the one task, once it waits. */
async function waitForReview(served: Served) {
  await waitUntil(() => served.bureau.reviews.list().length > 0, { message: 'the approval' });
  return served.bureau.reviews.list()[0]!;
}

describe('a task whose child waits on an approval', () => {
  /** The task works until `finish`, with a child of it held on an approval. */
  async function withChild() {
    let finish: () => void = () => undefined;
    const finished = new Promise<void>((resolve) => {
      finish = resolve;
    });
    cleanups.push(() => finish());
    const served = await serve({
      generate: async () => {
        await finished;
        return { content: 'Done.', toolCalls: [] };
      },
    });
    const task = await served.start('Look around');
    const child = await askForChild(served.bureau, task.id);
    return { served, id: task.id as string, child, finish };
  }

  it('reads as working, and takes a message as input', async () => {
    const { served, id } = await withChild();

    const task = await readTask(served, id);
    expect(task.status.state).toBe(WORKING);
    expect(task.status.message).toBeUndefined();
    expectNoCall(task);
    const accepted: Json = await served.rpc('SendMessage', {
      message: message('Also this', { taskId: id }),
      configuration: { returnImmediately: true },
    });
    expect(accepted.result.task.status.state).toBe(WORKING);
    expectNoCall(accepted);
  });

  it('cancels with the child’s approval', async () => {
    const { served, id, child } = await withChild();

    const canceled: Json = await served.rpc('CancelTask', { id });

    expect(canceled.result.status.state).toBe(CANCELED);
    expect(served.bureau.reviews.list()).toEqual([]);
    await waitUntil(() => child.answers.length > 0, { message: 'the child to be answered' });
  });
});

describe('a question the agent asks', () => {
  it('is the caller’s to answer', async () => {
    const served = await serve({ generate: asksFirst() });
    const task = await served.start('Ask me');
    await waitForReview(served);

    const waiting = await readTask(served, task.id);
    expect(waiting.status.state).toBe(INPUT_REQUIRED);
    expect(waiting.status.message.metadata.signalNames).toEqual(['which']);
    const answered: Json = await served.rpc('SendMessage', {
      message: message('The blue one', { taskId: task.id }),
    });

    expect(answered.result.task.status.state).toBe(COMPLETED);
  });

  it('is all the caller sees beside an open approval, and answering it leaves the task working', async () => {
    let calls = 0;
    const served = await serve({
      generate: async () => {
        calls += 1;
        return calls === 1
          ? { content: '', toolCalls: [question(), charge] }
          : { content: 'Done.', toolCalls: [] };
      },
    });
    const task = await served.start('Ask and charge');
    await waitUntil(() => served.bureau.reviews.list().length === 2, { message: 'both waits' });
    const frames = await served.follow('SubscribeToTask', { id: task.id });

    const waiting = await readTask(served, task.id);
    expect(waiting.status.state).toBe(INPUT_REQUIRED);
    expect(waiting.status.message.metadata.signalNames).toEqual(['which']);
    expectNoCall(waiting);
    // A bare answer goes to the one wait the caller sees.
    const answered: Json = await served.rpc('SendMessage', {
      message: message('The blue one', { taskId: task.id }),
      configuration: { returnImmediately: true },
    });

    expect(answered.result.task.status.state).toBe(WORKING);
    expectNoCall(answered);
    await waitUntil(() => statesOf(frames).at(-1) === WORKING, { message: 'the stream to say so' });
    expect(statesOf(frames)).toEqual([INPUT_REQUIRED, WORKING]);
    expectNoCall(frames);
  });
});

describe('a decision sent over A2A', () => {
  const everyoneMayAnswer: ApprovalAuthority = async () => ({ mayAnswer: () => true });

  for (const [who, authority] of [
    ['when a person answers', dayForKeyRuns],
    ['when anyone but a key may answer', everyoneMayAnswer],
    ['when the run’s owner answers', async () => undefined],
  ] satisfies readonly (readonly [string, ApprovalAuthority])[]) {
    it(`decides nothing ${who}`, async () => {
      const served = await serve({ authority });
      const { id, review } = await heldTask(served);

      for (const extra of [
        {},
        { metadata: { callId: 'charge-1' } },
        { metadata: { signalName: review } },
      ]) {
        for (const decision of ['approve', 'deny']) {
          const refused: Json = await served.rpc('SendMessage', {
            message: message('', { taskId: id, parts: [{ data: { decision } }], ...extra }),
          });
          expect(refused.error.code).toBe(-32004);
          expectNoCall(refused);
        }
      }

      expect(served.world.charges).toEqual([]);
      expect(served.bureau.reviews.list().map((each) => each.id)).toEqual([review]);
    });
  }

  it('decides nothing when it repeats a command that named the approval', async () => {
    // The caller is the run's own owner, whom nothing but the message's own path stops.
    const served = await serve({ authority: async () => undefined });
    const { bureau } = served;
    const run = await bureau.tasks.start('payer', 'Charge it');
    const review = await approvalOf(bureau, run.id);
    const command = { taskId: run.id, messageId: 'cut-short', decision: 'approve' as const };
    // The first attempt claimed the command in the Bureau's own ledger and ended there.
    await createTasksRespondLedger(bureau.internals.kv, bureau.runtimeServices).claim(
      {
        callerId: 'anonymous:local',
        target: run.id,
        requestId: command.messageId,
        operationVersion: TASKS_RESPOND_OPERATION_VERSION,
      },
      digestCommandPayload({ decision: 'approve' }),
      { reviewId: review.id },
    );
    const owner = { principal: 'anonymous:local', reviewer: person };

    const refused = await rejectionOf(
      bureau.tasks.respond({ ...command, ...owner, questionsOnly: true }),
    );

    expect(refused).toMatchObject({ code: 'CONFLICT' });
    expect(served.world.charges).toEqual([]);
    // The same command takes the approval on the path that may decide one.
    await bureau.tasks.respond({ ...command, ...owner });
    expect(served.world.charges).toEqual([4242]);
  });

  it('decides nothing beside a question, by call id or by a child’s signal', async () => {
    const served = await serve({ generate: asksFirst() });
    const task = await served.start('Ask me');
    await waitForReview(served);
    const child = await askForChild(served.bureau, task.id);
    const { signalName } = (await served.bureau.reviews.get(child.id)) as Json;

    for (const metadata of [{ callId: 'charge-1' }, { signalName }]) {
      const refused: Json = await served.rpc('SendMessage', {
        message: message('', {
          taskId: task.id,
          parts: [{ data: { decision: 'approve' } }],
          metadata,
        }),
      });
      expect(refused.error).toBeDefined();
    }

    expect(child.answers).toEqual([]);
    expect(served.bureau.reviews.list()).toHaveLength(2);
  });

  it('is not shown, or taken from, a surface that approves a call', async () => {
    const served = await serve({ authority: async () => undefined });
    const { id, review } = await heldTask(served);
    const owner = (await served.bureau.internals.taskRegistry.get(id))!.owner;
    const created = await served.bureau.surfaces!.create(
      {
        type: 'surface.create',
        contractVersion: INTERACTIVE_SURFACE_CONTRACT_VERSION,
        commandId: 'create-approval',
        taskId: id,
        surfaceId: 'approve',
        summary: 'Approve the charge-card call.',
        representation: { kind: 'input-form', schema: { type: 'object' } },
        actions: [
          {
            name: 'approve',
            intent: 'approve',
            continuation: { type: 'review', reviewId: review },
          },
        ],
      },
      { principal: owner },
    );
    expect(created.outcome).toBe('accepted');
    const active = { 'A2A-Extensions': A2UI_EXTENSION_URI };

    expectNoCall(await readTask(served, id, active));
    expectNoCall(await readTask(served, id));
    const refused: Json = await served.rpc(
      'SendMessage',
      {
        message: message('', {
          taskId: id,
          parts: [
            {
              data: [
                {
                  version: 'v0.9.1',
                  action: {
                    name: 'approve',
                    surfaceId: 'approve',
                    sourceComponentId: 'button',
                    timestamp: '2026-10-23T12:00:00.000Z',
                    context: {},
                  },
                },
              ],
            },
          ],
        }),
      },
      active,
    );

    expect(refused.error.code).toBe(-32004);
    expect(served.world.charges).toEqual([]);
  });
});

describe('a push notification', () => {
  it('says nothing of an approval, and tells the end of the task once', async () => {
    const charges: number[] = [];
    const runtime = createDefaultRuntimeServices();
    const fixture = await openPushBureau(chargesOnce(), {
      agent: {
        toolbox: askingToolbox(chargeTool(charges), runtime),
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
    const review = await approvalOf(fixture.opened.bureau, sent.result.task.id);
    await quietFor(100);
    expect(fixture.receiver.kinds()).not.toContain(`status:${INPUT_REQUIRED}`);

    await decide(fixture.opened.bureau, review.id, person);
    await waitUntil(() => fixture.receiver.kinds().includes(`status:${COMPLETED}`), {
      message: 'the completion to be delivered',
    });

    expect(charges).toEqual([4242]);
    expect(fixture.receiver.kinds().filter((kind) => kind.startsWith('status:'))).toEqual([
      `status:${COMPLETED}`,
    ]);
    expectNoCall(fixture.receiver.requests);
  });
});
