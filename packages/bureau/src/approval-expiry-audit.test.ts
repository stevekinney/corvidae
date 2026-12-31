/**
 * The audit entry of an approval's expiry: one, whatever the host or its store does around the write
 * that ends the question. A schedule's fire is covered in `schedule-fire-review-audit.test.ts`.
 */
import { MemoryStorage, type Storage } from '@lostgradient/storage';
import { waitUntil } from '@lostgradient/testing/wait-until';
import { afterEach, describe, expect, it } from 'bun:test';

import type { Bureau } from './bureau-types/facade.ts';
import {
  approvalOf,
  chargesThenReports,
  cleanUp,
  COMPLETED,
  createApprovalWorld,
  cleanups,
  DAY,
  dayForKeyRuns,
  expireReviews,
  heldTask,
  HOUR,
  nextHost,
  nextWorld,
  openServed,
  startAsKey,
  stoppingStore,
  taskIn,
} from './testing/expired-reviews.test-support.ts';

afterEach(cleanUp);

const options = { bureauOptions: { maintenance: 'manual' } } as const;

/** The write that takes the only approval of a session out of those that wait. */
const endsTheQuestion = (written: string): boolean =>
  written.includes('"pendingApprovalOverrides":{}');

/** The expiries an approval has in the audit trail. */
async function entriesOf(bureau: Bureau, review: string): Promise<number> {
  const runId = review.split(':')[1]!;
  const type = 'review.tool-approval.expired';
  const records = (await bureau.internals.auditTrail?.query({ runId, type })) ?? [];
  return records.length;
}

/**
 * Another host, which takes the run up from the store, and whose clock then passes the deadline: its
 * pass ends the question in the session.
 */
async function passesTheDeadline(storage: Storage): Promise<Bureau> {
  const world = await nextWorld(storage, options, 0);
  const bureau = await world.open();
  world.runtime.moveTo(DAY + HOUR);
  return bureau;
}

/** Expects one entry on `bureau`, once it is there and after one more pass, and the review to say so. */
async function expectOneEntry(bureau: Bureau, review: string): Promise<void> {
  await waitUntil(async () => (await entriesOf(bureau, review)) > 0, {
    message: 'the expiry to be in the audit trail',
  });
  await bureau.maintain();
  expect(await entriesOf(bureau, review)).toBe(1);
  expect(await bureau.reviews.get(review)).toMatchObject({ status: 'expired' });
}

describe('an expiry whose host stops right after the session keeps it', () => {
  it('is in the audit trail once for an A2A task, which goes on at the next boot', async () => {
    const store = stoppingStore();
    const generate = chargesThenReports();
    const first = await openServed({ ...options, storage: store.storage, generate });
    const { id, review } = await heldTask(first);
    const stopped = store.leaveAfter(endsTheQuestion);
    first.world.runtime.moveTo(DAY + HOUR);
    void first.bureau.maintain().catch(() => undefined);
    await stopped;

    const next = await nextHost(store.shared, { ...options, generate }, DAY + 2 * HOUR);
    await taskIn(next, id, COMPLETED);
    await expectOneEntry(next.bureau, review);
  });

  it('is in the audit trail once for a key’s run', async () => {
    const store = stoppingStore();
    const first = await openServed({ ...options, storage: store.shared });
    const { id: review } = await approvalOf(first.bureau, await startAsKey(first.bureau));
    const bureau = await passesTheDeadline(store.storage);
    const stopped = store.leaveAfter(endsTheQuestion);
    void bureau.maintain().catch(() => undefined);
    await stopped;

    const next = await nextWorld(store.shared, options, DAY + 2 * HOUR);
    await expectOneEntry(await next.open(), review);
  });
});

describe('an expiry whose session write keeps nothing', () => {
  it('is in the audit trail at once when the store refuses, and once after the next boot', async () => {
    const store = stoppingStore();
    const first = await openServed({ ...options, storage: store.shared });
    const { id: review } = await approvalOf(first.bureau, await startAsKey(first.bureau));
    const bureau = await passesTheDeadline(store.storage);
    store.refuse(endsTheQuestion, Number.POSITIVE_INFINITY);
    await expireReviews(bureau);
    expect(await entriesOf(bureau, review)).toBe(1);

    const next = await nextWorld(store.shared, options, DAY + 2 * HOUR);
    const opened = await next.open();
    await opened.maintain();
    await expectOneEntry(opened, review);
  });

  it('is in the audit trail at once on the host that ran it, which leaves the session as it is', async () => {
    const world = await createApprovalWorld({
      ...options,
      authority: dayForKeyRuns,
      storage: new MemoryStorage(),
    });
    cleanups.push(() => world.dispose());
    const bureau = await world.open();
    const { id: review, sessionId } = await approvalOf(bureau, await startAsKey(bureau));
    const held = async () => {
      const session = await bureau.internals.sessionStore!.load(sessionId!);
      return Object.keys(session!.metadata['pendingApprovalOverrides'] as object).join();
    };
    await waitUntil(
      async () => {
        const waiting = await held();
        return waiting === review;
      },
      { message: 'the session to hold the approval' },
    );
    world.runtime.moveTo(DAY + HOUR);
    expect(await expireReviews(bureau)).toBe(1);
    expect(await held()).toBe(review);
    expect(await entriesOf(bureau, review)).toBe(1);
    const again = await world.open();
    await again.maintain();
    await expectOneEntry(again, review);
  });
});
