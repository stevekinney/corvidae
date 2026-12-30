/**
 * What `bureau.reviews.get` answers of a tool approval nobody decided in time, between its deadline
 * and the maintenance pass that records its expiry (COR-3664).
 */
import { createManualRuntimeServices } from '@lostgradient/lifecycle';
import {
  createAgent,
  type GenerateFunction,
  stopWhen,
  type Toolbox,
} from '@lostgradient/operative';
import { createTool, createToolbox } from 'armorer';
import { afterEach, describe, expect, it } from 'bun:test';
import { z } from 'zod';

import { ReviewExpiredEvent } from './events';
import { as, openBureau, OWNER, rpc } from './http/management/management-fixtures.test-support.ts';
import { pollUntil } from './schedule-fire-fixtures.test-support';

const LIFETIME_MILLISECONDS = 1_000;
const cleanups: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) await cleanup();
});

const charge = (step: number) => ({
  content: '',
  toolCalls: [{ id: `charge-${step + 1}`, name: 'charge-card', arguments: { cents: 100 } }],
});

/** A Bureau whose maintenance only the test runs, with `asks` approvals, half a second apart. */
async function openWaiting(options: { asks?: number; execute?: () => Promise<void> } = {}) {
  const { asks = 1, execute } = options;
  const runtime = createManualRuntimeServices();
  const toolbox = createToolbox(
    [
      createTool({
        name: 'charge-card',
        version: '1.0.0',
        description: 'Charge a payment card',
        input: z.object({ cents: z.number() }),
        async execute({ cents }) {
          await execute?.();
          return { charged: cents };
        },
      }),
    ],
    {
      approvalSecret: 'review-expiry-read-secret',
      approvalBindingTtlMs: LIFETIME_MILLISECONDS,
      runtime,
      policy: {
        beforeExecute: () => ({
          allow: false,
          status: 'needs_approval',
          reason: 'Operator approval required',
          action: { message: 'Approve charge' },
        }),
      },
    },
  ) as unknown as Toolbox;
  const generate: GenerateFunction = async ({ step }) => {
    if (step >= asks) return { content: 'done', toolCalls: [] };
    if (step > 0) await runtime.advance(LIFETIME_MILLISECONDS / 2);
    return charge(step);
  };
  const { bureau, dispose, handler } = await openBureau({
    agents: {
      payer: createAgent({ name: 'payer', generate, toolbox, stopWhen: stopWhen.noToolCalls() }),
    },
    a2aAgents: ['payer'],
    durableHistory: true,
    bureauOptions: { maintenance: 'manual', runtime },
    handlerOptions: { publicUrl: 'http://localhost' },
  });
  cleanups.push(dispose);
  const expiries: string[] = [];
  bureau.addEventListener(ReviewExpiredEvent.type, (event) => {
    expiries.push(event.reviewId);
  });
  const callA2A = (method: string, params: unknown) =>
    handler(
      new Request('http://localhost/a2a/payer', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'A2A-Version': '1.0',
          ...as('alice-key'),
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      }),
    );
  const sent = await callA2A('SendMessage', {
    message: { messageId: 'message-1', role: 'ROLE_USER', parts: [{ text: 'charge' }] },
    configuration: { returnImmediately: true },
  });
  const sentBody = (await sent.json()) as { result: { task: { id: string } } };
  const taskId = sentBody.result.task.id;
  await pollUntil(
    () => (bureau.reviews.list().length === asks ? true : undefined),
    'the approvals',
  );
  const review = bureau.reviews.list()[0]!;
  if (review.kind !== 'tool-approval') throw new Error('expected a tool approval');
  const deadline = review.approval.approvalBinding!.expiresAt;
  const recorded = async () => {
    const entries = (await bureau.internals.auditTrail?.query({ runId: taskId })) ?? [];
    return entries.filter((entry) => entry.type.startsWith('review.')).map(({ type }) => type);
  };
  const get = (key = 'alice-key', id = review.id) =>
    rpc(handler, 'bureau.reviews.get', { id }, key);
  /** What its owner reads of it. */
  const shown = async () => {
    const { result } = await get();
    return result;
  };
  return {
    bureau,
    callA2A,
    deadline,
    expiries,
    get,
    handler,
    recorded,
    review,
    runtime,
    shown,
    taskId,
  };
}

/** A task as A2A shows it: its state, and the calls it names as open. */
type Shown = { status: { state: string; message: { metadata: { callIds: string[] } } } };

/** The task a stream opens with. */
async function openingOf(response: Response): Promise<Shown> {
  const decoder = new TextDecoder();
  let text = '';
  for await (const chunk of response.body!) {
    text += decoder.decode(chunk, { stream: true });
    const data = /^data: ?(.*)\n/m.exec(text)?.[1];
    if (data !== undefined) return (JSON.parse(data) as { result: { task: Shown } }).result.task;
  }
  throw new Error(`The stream ended without a task: ${text}`);
}

describe('an approval nobody decided in time', () => {
  it('reads as expired from its deadline, and nothing is written until maintenance runs', async () => {
    const { bureau, deadline, expiries, get, recorded, review, runtime, shown } =
      await openWaiting();
    const before = await recorded();

    await runtime.advance(deadline - runtime.clock.now() - 1);
    expect(bureau.reviews.list()).toHaveLength(1);
    expect(await shown()).toMatchObject({ status: 'pending' });

    await runtime.advance(1);
    expect(bureau.reviews.list()).toEqual([]);
    const { result: lapsed } = await get();
    expect(lapsed).toMatchObject({
      id: review.id,
      status: 'expired',
      resolution: { decidedBy: 'system:expiry', decidedAt: deadline },
    });
    // The Bureau's own readers wait for the record.
    expect(await bureau.reviews.get(review.id)).toBeUndefined();
    expect(await recorded()).toEqual(before);
    expect(expiries).toEqual([]);

    await runtime.advance(60_000);
    await bureau.maintain();
    await bureau.maintain();
    expect(expiries).toEqual([review.id]);
    expect(await recorded()).toEqual([...before, 'review.tool-approval.expired']);
    const { result: swept } = await get();
    // The record keeps when the pass closed it; what was asked, and its deadline, read the same.
    expect(swept).toMatchObject({
      status: 'expired',
      approval: lapsed!['approval'] as object,
      resolution: { decidedBy: 'system:expiry', decidedAt: deadline + 60_000 },
    });
  });

  it('is not read as expired while a decision on it is in flight', async () => {
    const running = Promise.withResolvers<void>();
    const finish = Promise.withResolvers<void>();
    const { bureau, deadline, get, review, runtime, shown } = await openWaiting({
      execute: async () => {
        running.resolve();
        await finish.promise;
      },
    });
    const deciding = bureau.reviews.resolve({
      id: review.id,
      decision: 'approve',
      principal: OWNER.alice,
    });
    await running.promise;
    await runtime.advance(deadline - runtime.clock.now() + 1);

    const meanwhile = await get();
    expect(meanwhile.result?.['status']).not.toBe('expired');
    finish.resolve();
    await deciding;
    expect(await shown()).toMatchObject({
      status: 'approved',
      resolution: { decidedBy: OWNER.alice },
    });
  });

  it('is refused both decisions once it reads as expired', async () => {
    const { deadline, handler, review, runtime, shown } = await openWaiting();
    await runtime.advance(deadline - runtime.clock.now());
    for (const decision of ['approve', 'deny']) {
      const refused = await rpc(
        handler,
        'bureau.reviews.resolve',
        { id: review.id, decision },
        'alice-key',
      );
      expect(refused.error?.data?.httpStatus).toBe(404);
    }
    expect(await shown()).toMatchObject({ status: 'expired' });
  });

  it('is not found by another person, as one that never existed is', async () => {
    const { deadline, get, review, runtime, shown } = await openWaiting();
    await runtime.advance(deadline - runtime.clock.now());
    const missing = review.id.replace('charge-1', 'charge-9');

    const refused = await get('bob-key');
    const unknown = await get('bob-key', missing);

    expect(refused.error?.data?.httpStatus).toBe(404);
    expect(JSON.stringify(refused).replaceAll(review.id, missing)).toBe(JSON.stringify(unknown));
    expect(await shown()).toMatchObject({ status: 'expired' });
  });

  it('is not among the open calls of its task, on a stream or a read, while another one waits', async () => {
    const { callA2A, deadline, runtime, shown, taskId } = await openWaiting({ asks: 2 });
    const openCalls = async () => {
      const answered = await callA2A('GetTask', { id: taskId });
      const read = (await answered.json()) as { result: Shown };
      const streamed = await openingOf(await callA2A('SubscribeToTask', { id: taskId }));
      return [read.result, streamed].map(({ status }) => [
        status.state,
        status.message.metadata.callIds,
      ]);
    };
    const waiting = (callIds: string[]) => ['TASK_STATE_INPUT_REQUIRED', callIds];
    expect(await openCalls()).toEqual(
      Array.from({ length: 2 }, () => waiting(['charge-1', 'charge-2'])),
    );

    await runtime.advance(deadline - runtime.clock.now());

    expect(await shown()).toMatchObject({ status: 'expired' });
    expect(await openCalls()).toEqual(Array.from({ length: 2 }, () => waiting(['charge-2'])));
  });
});
