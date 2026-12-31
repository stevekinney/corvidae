/**
 * What an expiry does to a question that another host asks again under the same id: nothing. The
 * newer question waits on both hosts, with a day of its own. Each test holds the write that ends the
 * older one, so the newer one lands between what the pass read and what it writes.
 */
import { throwingRejectionOf } from '@lostgradient/testing/promise-outcome';
import { waitUntil } from '@lostgradient/testing/wait-until';
import { afterEach, describe, expect, it } from 'bun:test';

import type { Bureau } from '../bureau-types/facade.ts';
import {
  approvalOf,
  chargesThenReports,
  cleanUp,
  COMPLETED,
  DAY,
  deadlineOf,
  EXPIRED,
  expireReviews,
  heldTask,
  HOUR,
  INTERRUPTED,
  nextHost,
  openServed,
  person,
  decide,
  runsOf,
  type Seen,
  type Served,
  startAsKey,
  stateOf,
  stoppingStore,
  taskIn,
  WORKING,
} from '../testing/expired-reviews.test-support.ts';

afterEach(cleanUp);

const MINUTE = 60_000;
const manual = { maintenance: 'manual' } as const;
type Host = Omit<Served, 'reopen'>;

/** The review ids a host lists. */
const listedOn = (bureau: Bureau): string[] => bureau.reviews.list().map(({ id }) => id);

/** The write that takes the only approval of a session out of those that wait. */
const endsTheQuestion = (written: string): boolean =>
  written.includes('"pendingApprovalOverrides":{}');

/**
 * Two hosts over one store: the one that asked, and one that opened later. `passes` runs the pass,
 * through the store whose writes a test can hold, and `decides` answers.
 */
async function twoHosts(passing: 'asked' | 'opened later', seen: Seen = []) {
  const store = stoppingStore();
  let reason = 'Over the limit';
  const options = {
    generate: chargesThenReports(seen),
    asksAgain: () => reason,
    bureauOptions: manual,
  };
  const [asked, other] =
    passing === 'asked' ? [store.storage, store.shared] : [store.shared, store.storage];
  const first = await openServed({ ...options, storage: asked });
  return {
    store,
    first,
    /** Opens the second host, which takes up what waits in the store. */
    async open(): Promise<{ passes: Host; decides: Host }> {
      const second = await nextHost(other, options, 0);
      return passing === 'asked'
        ? { passes: first, decides: second }
        : { passes: second, decides: first };
    },
    /** From here on the policy asks for another reason, so an approval given for the last asks again. */
    changePolicy: () => {
      reason = 'The limit is lower';
    },
  };
}

/** Expires the question on one host while the other, whose clock is a little behind, asks it again. */
async function askedAgainDuringThePass(
  { store, changePolicy }: Awaited<ReturnType<typeof twoHosts>>,
  { passes, decides }: { passes: Host; decides: Host },
  review: string,
): Promise<void> {
  decides.world.runtime.moveTo(DAY - MINUTE);
  passes.world.runtime.moveTo(DAY + MINUTE);
  const ending = store.hold(endsTheQuestion);
  const pass = passes.bureau.maintain();
  await ending.reached;
  changePolicy();
  await decide(decides.bureau, review, person);
  ending.open();
  await pass;
}

describe('a task’s question that is asked again while a pass expires it', () => {
  for (const passing of ['asked', 'opened later'] as const) {
    for (const answering of ['passes', 'decides'] as const) {
      it(`waits on both hosts and is answered on the one that ${answering}, when the pass is of the one that ${passing}`, async () => {
        const seen: Seen = [];
        const hosts = await twoHosts(passing, seen);
        const { id, contextId, review } = await heldTask(hosts.first);
        const pair = await hosts.open();
        await askedAgainDuringThePass(hosts, pair, review);

        expect(listedOn(pair.passes.bureau)).toEqual([review]);
        expect(listedOn(pair.decides.bureau)).toEqual([review]);
        expect(await stateOf(pair.passes, id)).toBe(WORKING);
        expect(seen).toEqual([]);

        await decide(pair[answering].bureau, review, person);
        await waitUntil(
          async () => {
            await pair[answering].bureau.maintain();
            return (await stateOf(pair[answering], id)) === COMPLETED;
          },
          { message: 'the agent to go on' },
        );
        expect(pair[answering].world.charges).toEqual([4242]);
        expect(seen).toHaveLength(1);
        expect(await runsOf(hosts.first, contextId)).toHaveLength(2);
      });
    }

    it(`expires after its own day, when the pass is of the one that ${passing}`, async () => {
      const seen: Seen = [];
      const hosts = await twoHosts(passing, seen);
      const { id, contextId, review } = await heldTask(hosts.first);
      const pair = await hosts.open();
      await askedAgainDuringThePass(hosts, pair, review);

      const { passes } = pair;
      passes.world.runtime.moveTo(2 * DAY - HOUR);
      expect(await expireReviews(passes.bureau)).toBe(0);
      expect(listedOn(passes.bureau)).toEqual([review]);
      passes.world.runtime.moveTo(2 * DAY);
      expect(await expireReviews(passes.bureau)).toBe(1);
      await taskIn(passes, id, COMPLETED);
      expect(JSON.stringify(seen)).toContain(EXPIRED);
      expect(seen).toHaveLength(1);
      expect(await runsOf(hosts.first, contextId)).toHaveLength(2);
    });
  }

  it('is left alone by a host that holds nothing of the task', async () => {
    const hosts = await twoHosts('opened later');
    // Open while nothing is asked yet, so it knows the question from the store alone.
    const pair = await hosts.open();
    const { id, review } = await heldTask(hosts.first);
    await askedAgainDuringThePass(hosts, pair, review);
    expect(listedOn(pair.decides.bureau)).toEqual([review]);
    pair.decides.world.runtime.moveTo(DAY + HOUR);
    await decide(pair.decides.bureau, review, person);
    await taskIn(pair.decides, id, COMPLETED);
    expect(pair.decides.world.charges).toEqual([4242]);
  });
});

describe('a key’s run outside A2A whose question is asked again', () => {
  it('keeps the newer question when it lands during the pass', async () => {
    const hosts = await twoHosts('opened later');
    const { id: review } = await approvalOf(
      hosts.first.bureau,
      await startAsKey(hosts.first.bureau),
    );
    const pair = await hosts.open();
    await askedAgainDuringThePass(hosts, pair, review);
    const { passes, decides } = pair;
    expect(listedOn(passes.bureau)).toEqual([review]);
    expect(listedOn(decides.bureau)).toEqual([review]);

    await decide(passes.bureau, review, person);
    expect(passes.world.charges).toEqual([4242]);
  });

  it('keeps the newer question when it lands ahead of the pass of the host that asked', async () => {
    const hosts = await twoHosts('asked');
    const { id: review } = await approvalOf(
      hosts.first.bureau,
      await startAsKey(hosts.first.bureau),
    );
    const { passes, decides } = await hosts.open();
    decides.world.runtime.moveTo(DAY - MINUTE);
    hosts.changePolicy();
    await decide(decides.bureau, review, person);
    passes.world.runtime.moveTo(DAY + MINUTE);
    expect(await expireReviews(passes.bureau)).toBe(0);
    expect(listedOn(passes.bureau)).toEqual([review]);

    passes.world.runtime.moveTo(2 * DAY);
    expect(await expireReviews(passes.bureau)).toBe(1);
    expect(listedOn(passes.bureau)).toEqual([]);
  });

  it('expires the question nobody asked again, on either host', async () => {
    const hosts = await twoHosts('opened later');
    const asked = await approvalOf(hosts.first.bureau, await startAsKey(hosts.first.bureau));
    const { passes } = await hosts.open();
    passes.world.runtime.moveTo(deadlineOf(asked) - Date.now() + MINUTE);
    expect(await expireReviews(passes.bureau)).toBe(1);
    expect(listedOn(passes.bureau)).toEqual([]);
    const session = await passes.bureau.internals.sessionStore!.load(
      (asked as { sessionId: string }).sessionId,
    );
    expect(session!.metadata['pendingApprovalOverrides']).toEqual({});
  });
});

describe('a question that another host settled while it was being asked again', () => {
  it('is not put back, and the decision is refused', async () => {
    const seen: Seen = [];
    const hosts = await twoHosts('asked', seen);
    const { store, first } = hosts;
    const { id, contextId, review } = await heldTask(first);
    const { decides: other } = await hosts.open();
    first.world.runtime.moveTo(DAY - MINUTE);
    hosts.changePolicy();
    const asking = store.hold((written) => written.includes(`"${review}":1`));
    const decision = throwingRejectionOf(decide(first.bureau, review, person));
    await asking.reached;
    // Past the deadline, and past the lease of the host that decides.
    other.world.runtime.moveTo(DAY + HOUR);
    await other.bureau.maintain();
    await taskIn(other, id, COMPLETED);
    asking.open();

    expect(await decision).toThrow(`Review with id "${review}" is already resolved`);
    expect(listedOn(first.bureau)).toEqual([]);
    expect(listedOn(other.bureau)).toEqual([]);
    const session = await other.bureau.internals.sessionStore!.load(contextId);
    expect(session!.metadata['pendingApprovalOverrides']).toEqual({});
    expect(JSON.stringify(seen)).toContain(INTERRUPTED);
    await first.bureau.maintain();
    expect(await stateOf(first, id)).toBe(COMPLETED);
    expect(await runsOf(other, contextId)).toHaveLength(2);
    expect(first.world.charges).toEqual([]);
  });
});
