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
import { rejectionOf } from '@lostgradient/testing/promise-outcome';
import { createTool, createToolbox } from 'armorer';
import { afterEach, describe, expect, it } from 'bun:test';
import { z } from 'zod';

import type { AgentDefinitions } from './agent-catalog';
import { createBureau } from './create-bureau';
import { ReviewExpiredEvent } from './events';
import { OWNER } from './http/management/management-fixtures.test-support.ts';
import { pollUntil } from './schedule-fire-fixtures.test-support';
import {
  createSqliteStorageFixture,
  type PersistentBureauStorageFixture,
} from './test/storage-fixtures';

const LIFETIME_MILLISECONDS = 1_000;
const fixtures: PersistentBureauStorageFixture[] = [];
const cleanups: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) await cleanup();
  for (const fixture of fixtures.splice(0)) await fixture.dispose();
});

const chargesOnce: GenerateFunction = async (context) =>
  context.step > 0
    ? { content: 'done', toolCalls: [] }
    : {
        content: '',
        toolCalls: [{ id: 'charge-1', name: 'charge-card', arguments: { cents: 100 } }],
      };

/** A Bureau whose maintenance only the test runs, with one approval waiting for a second. */
async function openWaiting(execute: (cents: number) => Promise<void> = async () => undefined) {
  const runtime = createManualRuntimeServices();
  const fixture = createSqliteStorageFixture();
  fixtures.push(fixture);
  const toolbox = createToolbox(
    [
      createTool({
        name: 'charge-card',
        version: '1.0.0',
        description: 'Charge a payment card',
        input: z.object({ cents: z.number() }),
        async execute({ cents }) {
          await execute(cents);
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
  const bureau = await createBureau<AgentDefinitions>({
    id: 'review-expiry-read',
    agents: {
      default: createAgent({
        generate: chargesOnce,
        toolbox,
        stopWhen: stopWhen.some(stopWhen.pendingApproval(), stopWhen.noToolCalls()),
      }),
    },
    storage: fixture.storage,
    durable: true,
    maintenance: 'manual',
    runtime,
  });
  cleanups.push(() => bureau.shutdown());
  const expiries: string[] = [];
  bureau.addEventListener(ReviewExpiredEvent.type, (event) => {
    expiries.push(event.reviewId);
  });
  const run = await bureau.tasks.start('default', 'charge', { principal: OWNER.alice });
  const review = await pollUntil(
    () => bureau.reviews.list().find((listed) => listed.runId === run.id),
    'the approval',
  );
  if (review.kind !== 'tool-approval') throw new Error('expected a tool approval');
  const deadline = review.approval.approvalBinding!.expiresAt;
  const recorded = async () => {
    const entries = (await bureau.internals.auditTrail?.query({ runId: run.id })) ?? [];
    return entries.filter((entry) => entry.type.startsWith('review.')).map(({ type }) => type);
  };
  return { bureau, deadline, expiries, recorded, review, runtime };
}

describe('an approval nobody decided in time', () => {
  it('reads as expired from its deadline, and nothing is written until maintenance runs', async () => {
    const { bureau, deadline, expiries, recorded, review, runtime } = await openWaiting();
    expect(await bureau.reviews.get(review.id)).toMatchObject({ status: 'pending' });
    const before = await recorded();

    await runtime.advance(deadline - runtime.clock.now() - 1);
    expect(bureau.reviews.list()).toHaveLength(1);
    expect(await bureau.reviews.get(review.id)).toMatchObject({ status: 'pending' });

    await runtime.advance(1);
    expect(bureau.reviews.list()).toEqual([]);
    const lapsed = await bureau.reviews.get(review.id);
    expect(lapsed).toMatchObject({
      id: review.id,
      status: 'expired',
      resolvedBy: 'system:expiry',
      resolvedAt: deadline,
    });
    await bureau.reviews.get(review.id);
    expect(await recorded()).toEqual(before);
    expect(expiries).toEqual([]);

    await runtime.advance(60_000);
    await bureau.maintain();
    await bureau.maintain();
    expect(expiries).toEqual([review.id]);
    expect(await recorded()).toEqual([...before, 'review.tool-approval.expired']);
    const swept = await bureau.reviews.get(review.id);
    // The record keeps when the pass closed it, which is after the deadline.
    expect(swept).toMatchObject({
      status: 'expired',
      resolvedBy: 'system:expiry',
      resolvedAt: deadline + 60_000,
    });
  });

  it('is not read as expired while a decision on it is in flight', async () => {
    const running = Promise.withResolvers<void>();
    const finish = Promise.withResolvers<void>();
    const { bureau, deadline, review, runtime } = await openWaiting(async () => {
      running.resolve();
      await finish.promise;
    });
    const deciding = bureau.reviews.resolve({
      id: review.id,
      decision: 'approve',
      principal: OWNER.alice,
    });
    await running.promise;
    await runtime.advance(deadline - runtime.clock.now() + 1);

    const meanwhile = await bureau.reviews.get(review.id);
    expect(meanwhile?.status).not.toBe('expired');
    finish.resolve();
    await deciding;
    expect(await bureau.reviews.get(review.id)).toMatchObject({
      status: 'approved',
      resolvedBy: OWNER.alice,
    });
  });

  it('is refused both decisions once it reads as expired', async () => {
    const { bureau, deadline, review, runtime } = await openWaiting();
    await runtime.advance(deadline - runtime.clock.now());
    for (const decision of ['approve', 'deny'] as const) {
      const refused = await rejectionOf(
        bureau.reviews.resolve({ id: review.id, decision, principal: OWNER.alice }),
      );
      expect(refused).toMatchObject({ code: 'NOT_FOUND' });
    }
    expect(await bureau.reviews.get(review.id)).toMatchObject({ status: 'expired' });
  });
});
