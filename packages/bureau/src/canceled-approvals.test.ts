/**
 * COR-3728 — the cancel of a run that waits for an approval closes the approval for good: the chat's
 * session says so before the cancel answers, no host lists it, and an answer runs nothing. An answer
 * that came first is carried out, once, and is the last thing the run does.
 *
 * Every host here is in this process, over one SQLite file. A killed host, and PostgreSQL, are in
 * `canceled-approvals.slow.test.ts`.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { JSONValue } from '@lostgradient/operative';
import { throwingRejectionOf } from '@lostgradient/testing/promise-outcome';
import { waitUntil } from '@lostgradient/testing/wait-until';
import { afterAll, afterEach, describe, expect, it } from 'bun:test';

import { withClosedRowsOf } from './canceled-approvals.ts';
import {
  CANCELED,
  CANCELERS,
  CHANGED_CENTS,
  type CanceledApprovalHost,
  type CanceledApprovalHostOptions,
  nothingHeldBut,
  openCanceledApprovalHost,
  RUNS,
  writesOf,
} from './test/canceled-approval-host.ts';
import { deferred, savesSessionAs, textOf } from './test/session-input-fixtures.ts';

const directory = mkdtempSync(join(tmpdir(), 'corvidae-canceled-approval-'));
const open = new Set<CanceledApprovalHost>();
/** Lets go of everything a test holds, so that a test that failed still closes its hosts. */
const held = new Set<() => void>();
let files = 0;

afterEach(async () => {
  for (const release of held) release();
  held.clear();
  for (const host of open) await host.close();
  open.clear();
});
afterAll(() => rmSync(directory, { recursive: true, force: true }));

/** What a tool, a model or a policy waits for until the test goes on. */
function gate() {
  const opened = deferred();
  held.add(() => opened.resolve());
  return opened;
}

/** Holds the next write of `host` that `matches` accepts. */
function holdWrite(
  host: CanceledApprovalHost,
  matches: Parameters<CanceledApprovalHost['seam']['holdWrite']>[0],
) {
  const write = host.seam.holdWrite(matches);
  held.add(write.release);
  return write;
}

/** One store, the hosts opened on it, and every charge any of them makes. */
function deployment(shared: CanceledApprovalHostOptions = {}) {
  files += 1;
  const store = { kind: 'sqlite' as const, path: join(directory, `${files}.sqlite`) };
  const charges: number[] = [];
  return {
    charges,
    host: async (options: CanceledApprovalHostOptions = {}) => {
      const host = await openCanceledApprovalHost(store, { charges, ...shared, ...options });
      open.add(host);
      await host.bureau.recovery();
      return host;
    },
    close: async (host: CanceledApprovalHost) => {
      open.delete(host);
      await host.close();
    },
  };
}

const startsDeciding = writesOf('approvalResolutionStartedIds');
const savesDecision = writesOf('resolvedReviewDecisions');

describe('the cancel of a run that waits for an approval', () => {
  for (const canceler of CANCELERS) {
    for (const [run, { goesOn, elsewhere }] of Object.entries(RUNS)) {
      it(`closes it for good, by ${canceler}, when the run ${run}`, async () => {
        const { host, charges } = deployment({ goesOn });
        const first = await host();
        const { runId, contextId, review } = await first.ask(
          canceler === 'an A2A caller' ? 'a2a' : 'task',
        );
        await (goesOn ? first.modelWaits : first.bureau.internals.whenTaskRecorded(runId));
        const second = await host();
        if (!goesOn) expect(await second.listed()).toEqual([review]);

        expect(await (elsewhere ? second : first).cancel(canceler, runId)).toBe('canceled');

        // Read at once: the cancel answers only after the session holds all of it.
        expect(await first.held(contextId)).toEqual(nothingHeldBut(review));
        // The page reads the run to its end after Stop, and only then lets the person write.
        await (elsewhere ? second : first).follow(runId);
        // The host that listed the approval before, and has not been told of the cancel.
        expect(await second.say(contextId, 'next-run', 'Just talk.')).toContain('Talking.');
        const third = await host();
        for (const each of [first, second, third]) {
          expect(await each.listed()).toEqual([]);
          expect(await each.decide(review)).toMatch(CANCELED);
        }
        expect(charges).toEqual([]);
        await waitUntil(async () => (await first.statusOf(runId)) === 'canceled');
      });
    }
  }

  it('leaves a chat that takes a new message', async () => {
    const { host, charges } = deployment();
    const first = await host();
    const { runId, contextId } = await first.ask('page');
    await first.bureau.internals.whenTaskRecorded(runId);

    await first.stop(runId);

    expect(await first.outcomes(contextId)).toEqual(['error']);
    expect(await first.say(contextId, 'next-run', 'Just talk.')).toContain('Talking.');
    expect(charges).toEqual([]);
  });

  it('is not reported while the session cannot be written, and the approval still waits', async () => {
    const { host, charges } = deployment();
    const first = await host();
    const { runId, contextId, review } = await first.ask();
    await first.bureau.internals.whenTaskRecorded(runId);
    const failing = first.seam.failWrites(
      (operations) => operations.some(({ key }) => key.startsWith('agent-session')),
      new Error('The disk is full.'),
    );

    expect(await throwingRejectionOf(first.bureau.tasks.cancel(runId))).toThrow(
      'The disk is full.',
    );

    failing.stop();
    expect(await first.listed()).toEqual([review]);
    expect(await first.statusOf(runId)).toBe('input-required');
    expect(await first.bureau.tasks.cancel(runId)).toEqual({ receipt: 'canceled' });
    expect(await first.held(contextId)).toMatchObject({ approvals: [], resolved: [review] });
    expect(charges).toEqual([]);
  });

  it('is finished by the next one when it stopped a run and the session could not be written', async () => {
    const { host, charges } = deployment({ goesOn: true });
    const first = await host();
    const { runId, contextId, review } = await first.ask('page');
    await first.modelWaits;
    const failing = first.seam.failWrites(
      (operations) => operations.some(({ key }) => key.startsWith('agent-session')),
      new Error('The disk is full.'),
    );
    expect(await first.stop(runId)).toMatchObject({ status: 500 });
    failing.stop();

    expect(await first.stop(runId)).toEqual({ status: 200, body: { runId, status: 'aborted' } });

    expect(await first.held(contextId)).toMatchObject({ approvals: [], resolved: [review] });
    expect(await first.listed()).toEqual([]);
    expect(await first.decide(review)).toMatch(CANCELED);
    expect(await first.say(contextId, 'next-run', 'Just talk.')).toContain('Talking.');
    expect(charges).toEqual([]);
  });

  it('is not reported by a host that does not hold the run either', async () => {
    const { host, charges } = deployment({ goesOn: true });
    const first = await host();
    const { runId, contextId, review } = await first.ask();
    await first.modelWaits;
    const canceler = await host();
    const failing = canceler.seam.failWrites(
      (operations) => operations.some(({ key }) => key.startsWith('agent-session')),
      new Error('The disk is full.'),
    );

    expect(await throwingRejectionOf(canceler.bureau.tasks.cancel(runId))).toThrow(
      'The disk is full.',
    );

    failing.stop();
    // Nothing says that the task was canceled while its approval may still wait.
    expect(await canceler.bureau.internals.taskRegistry.record(runId)).not.toHaveProperty(
      'cleanup',
      'canceled',
    );
    expect(await canceler.cancel('tasks.cancel', runId)).toBe('canceled');
    expect(await canceler.held(contextId)).toEqual(nothingHeldBut(review));
    expect(await canceler.statusOf(runId)).toBe('canceled');
    expect(await canceler.say(contextId, 'next-run', 'Just talk.')).toContain('Talking.');
    expect(charges).toEqual([]);
  });

  for (const [run, goesOn] of [
    ['ended on the approval', false],
    ['is still going', true],
  ] as const) {
    it(`ends an A2A task and closes it in one write, when the run ${run}`, async () => {
      const { host, charges } = deployment({ goesOn });
      const first = await host();
      const { runId, contextId, review } = await first.ask('a2a');
      await (goesOn ? first.modelWaits : first.bureau.internals.whenTaskRecorded(runId));
      const failing = first.seam.failWrites(
        writesOf('resolvedReviewIds'),
        new Error('The disk is full.'),
      );

      const failed = await first.a2a('CancelTask', { id: runId });
      expect(failed.error).toBeDefined();

      const { metadata } = await first.sessionOf(contextId);
      expect(metadata['taskContinuations'] ?? {}).toEqual({});
      failing.stop();
      // A run that is still going has stopped by now, so its task is over for the caller.
      expect(await first.cancel('an A2A caller', runId)).toMatch(
        goesOn ? /is canceled/ : 'canceled',
      );
      expect(await first.held(contextId)).toMatchObject({ approvals: [], resolved: [review] });
      const second = await host();
      for (const each of [first, second]) {
        expect(await each.listed()).toEqual([]);
        expect(await each.decide(review)).toMatch(CANCELED);
        expect(await each.statusOf(runId)).toBe('canceled');
      }
      expect(charges).toEqual([]);
    });
  }

  it('leaves an A2A task to an answer that another host finished first', async () => {
    const { host, charges } = deployment();
    const first = await host();
    const { runId, contextId, review } = await first.ask('a2a');
    await first.bureau.internals.whenTaskRecorded(runId);
    const second = await host();
    const closing = holdWrite(first, writesOf('resolvedReviewIds'));

    const canceled = first.bureau.tasks.cancel(runId);
    await closing.reached;
    expect(await second.decide(review)).toBe('accepted');
    closing.release();

    expect(await canceled).toMatchObject({ receipt: 'rejected' });
    expect(charges).toEqual([500]);
    // Not canceled, so the agent goes on from the result.
    await waitUntil(async () => {
      const { result } = await second.a2a('GetTask', { id: runId });
      return (result as { status?: { state?: string } }).status?.state === 'TASK_STATE_COMPLETED';
    });
    expect(await second.runsOf(contextId)).toHaveLength(2);
  });

  it('closes it by Stop on a host that never listed it', async () => {
    const { host, charges } = deployment();
    const second = await host();
    const first = await host();
    const { runId, contextId, review } = await first.ask();
    await first.bureau.internals.whenTaskRecorded(runId);
    expect(await second.statusOf(runId)).toBe('completed');

    expect(await second.cancel('Stop on the page', runId)).toBe('canceled');

    expect(await first.held(contextId)).toEqual(nothingHeldBut(review));
    expect(await first.decide(review)).toMatch(CANCELED);
    expect(charges).toEqual([]);
  });

  it('gives an answer on the page and in Reviews the reason, on every host', async () => {
    const { host, charges } = deployment();
    const first = await host();
    const { runId, contextId, review } = await first.ask('page');
    await first.bureau.internals.whenTaskRecorded(runId);
    const second = await host();
    expect(await second.listed()).toEqual([review]);

    await first.stop(runId);

    // The host that listed it finds out as it answers.
    const late = await second.approveInChat(contextId, 'late-second', review);
    expect(late).toContain('INTERRUPT_NOT_FOUND');
    expect(late).toContain('was closed when its run was canceled');
    for (const [index, each] of [first, second, await host()].entries()) {
      const answer = await each.approveInChat(contextId, `late-${index}`, review);
      expect(answer).toContain('was closed when its run was canceled');
      expect(await each.approveInReviews(review)).toEqual({
        refused: expect.stringMatching(CANCELED),
      });
    }
    expect(charges).toEqual([]);
  });

  it('closes it before the run’s own end is saved, also for a host that boots in between', async () => {
    const { host, charges } = deployment({ goesOn: true });
    const first = await host();
    const { runId, review, contextId } = await first.ask();
    await first.modelWaits;
    const save = holdWrite(first, savesSessionAs('aborted'));

    const canceled = first.bureau.tasks.cancel(runId);
    await save.reached;
    const booted = await host();

    expect(await booted.listed()).toEqual([]);
    expect(await booted.decide(review)).toMatch(CANCELED);
    save.release();
    await canceled;
    await first.bureau.internals.whenTaskRecorded(runId);
    expect(await booted.outcomes(contextId)).toEqual(['error']);
    expect(await booted.listed()).toEqual([]);
    expect(charges).toEqual([]);
  });

  for (const elsewhere of [false, true]) {
    it(`closes a question the run asks after it${elsewhere ? ', when another host canceled' : ''}`, async () => {
      const asking = deferred();
      const mayAsk = gate();
      const { host, charges } = deployment({ goesOn: true });
      const first = await host({
        beforeAsk: async () => {
          asking.resolve();
          await mayAsk.promise;
        },
      });
      const { runId, contextId } = await first.start();
      await asking.promise;
      const canceler = elsewhere ? await host() : first;

      const canceled = canceler.bureau.tasks.cancel(runId);
      if (elsewhere) await canceled;
      mayAsk.resolve();
      await canceled;
      await waitUntil(async () => (await canceler.statusOf(runId)) === 'canceled');

      const third = await host();
      for (const each of [first, canceler, third]) expect(await each.listed()).toEqual([]);
      expect(await third.held(contextId)).toMatchObject({ approvals: [], authorities: [] });
      expect(charges).toEqual([]);
    });
  }

  it('releases what such a question reserved, when another host canceled', async () => {
    const asking = deferred();
    const mayAsk = gate();
    const released: string[] = [];
    const { host, charges } = deployment({ goesOn: true, released });
    const holder = await host({
      beforeAsk: async () => {
        asking.resolve();
        await mayAsk.promise;
      },
    });
    const { runId, contextId } = await holder.start();
    await asking.promise;
    const canceler = await host();

    expect(await canceler.cancel('tasks.cancel', runId)).toBe('canceled');
    expect(released).toEqual([]);
    mayAsk.resolve();

    await waitUntil(() => released.length > 0, { message: 'the release of the charge' });
    expect(released).toEqual([runId]);
    expect(await canceler.held(contextId)).toMatchObject({ approvals: [] });
    expect(charges).toEqual([]);
  });

  for (const [run, goesOn] of [
    ['ended on the approval', false],
    ['is still going', true],
  ] as const) {
    it(`is on an A2A task in the write that closes its approval, when the run ${run}`, async () => {
      const { host } = deployment({ goesOn });
      const first = await host();
      const { runId } = await first.ask('a2a');
      await (goesOn ? first.modelWaits : first.bureau.internals.whenTaskRecorded(runId));
      const closing = holdWrite(first, writesOf('resolvedReviewIds'));

      const canceled = first.a2a('CancelTask', { id: runId });
      const written = await closing.reached;

      const session = written.find((operation) => writesOf('resolvedReviewIds')([operation]))!;
      const { metadata } = JSON.parse(textOf(session)) as { metadata: Record<string, unknown> };
      expect(JSON.stringify(metadata['taskContinuations'])).toContain('"state":"canceled"');
      closing.release();
      await canceled;
    });
  }

  for (const reads of [true, false]) {
    it(`gives ${reads ? 'the reason' : 'no reason'} on the page to somebody who ${reads ? 'may' : 'may not'} read the approval`, async () => {
      let mayRead = true;
      const { host, charges } = deployment({
        reviewPolicy: {
          matches: () => true,
          mayRead: () => mayRead,
          mayDecide: () => true,
          effect: async () => undefined,
        },
      });
      const first = await host();
      const { runId, contextId, review } = await first.ask('page');
      await first.bureau.internals.whenTaskRecorded(runId);
      const second = await host();
      expect(await second.listed()).toEqual([review]);
      await first.stop(runId);
      // Everyone here is the owner of the run, and only the policy can keep the approval from them.
      mayRead = reads;

      // The second host finds out as it answers, the first one before it does.
      for (const [index, each] of [second, second, first].entries()) {
        const answer = await each.approveInChat(contextId, `late-${index}`, review);
        expect(answer).toContain('INTERRUPT_NOT_FOUND');
        expect(answer).toContain(reads ? 'was closed when its run was canceled' : 'was not found');
        if (!reads) expect(answer).not.toContain('canceled');
      }
      expect(charges).toEqual([]);
    });
  }

  it('closes a question its run asks elsewhere after the chat has gone on to a new message', async () => {
    const asking = deferred();
    const mayAsk = gate();
    const { host, charges } = deployment({ goesOn: true });
    const holder = await host({
      beforeAsk: async () => {
        asking.resolve();
        await mayAsk.promise;
      },
    });
    const { runId, contextId } = await holder.start();
    await asking.promise;
    const canceler = await host();

    expect(await canceler.cancel('tasks.cancel', runId)).toBe('canceled');
    expect(await canceler.say(contextId, 'next-run', 'Just talk.')).toContain('Talking.');
    const asks = holder.seam.awaitWriteCommitted(
      (operations) =>
        writesOf('pendingApprovalOverrides')(operations) ||
        writesOf('resolvedReviewIds')(operations),
    );
    mayAsk.resolve();
    await asks;

    const third = await host();
    const review = `approval:${runId}:call-1`;
    for (const each of [holder, canceler, third]) {
      expect(await each.listed()).toEqual([]);
      expect(await each.decide(review)).toMatch(CANCELED);
    }
    expect(await third.held(contextId)).toMatchObject({ approvals: [], authorities: [] });
    expect(charges).toEqual([]);
  });
});

describe('a cancel and an answer at the same time', () => {
  it('runs nothing when the cancel commits while the answer is about to be recorded', async () => {
    const { host, charges } = deployment();
    const first = await host();
    const { runId, contextId, review } = await first.ask();
    await first.bureau.internals.whenTaskRecorded(runId);
    const second = await host();
    const answer = holdWrite(second, startsDeciding);

    const decided = second.decide(review);
    await answer.reached;
    expect(await first.bureau.tasks.cancel(runId)).toEqual({ receipt: 'canceled' });
    answer.release();

    expect(await decided).toMatch(CANCELED);
    expect(await second.listed()).toEqual([]);
    expect(await second.outcomes(contextId)).toEqual(['error']);
    expect(charges).toEqual([]);
  });

  for (const elsewhere of [false, true]) {
    const where = elsewhere ? 'on another host' : 'on the same host';

    it(`lets the tool finish when the answer came first, and nothing goes on, ${where}`, async () => {
      const charging = deferred<AbortSignal | undefined>();
      const mayCharge = gate();
      const { host, charges } = deployment({
        beforeCharge: async (signal) => {
          charging.resolve(signal);
          await mayCharge.promise;
        },
      });
      const first = await host();
      const { runId, contextId, review } = await first.ask('page');
      await first.bureau.internals.whenTaskRecorded(runId);
      const canceler = elsewhere ? await host() : first;

      const decided = first.approveInReviews(review);
      const signal = await charging.promise;
      expect(await canceler.cancel('Stop on the page', runId)).toBe('canceled');
      expect(await canceler.statusOf(runId)).toBe('canceled');
      expect(signal?.aborted ?? false).toBe(false);
      mayCharge.resolve();

      expect(await decided).toMatchObject({
        continuation: { status: 'not-started', reason: expect.stringContaining('was canceled') },
      });
      expect(charges).toEqual([500]);
      expect(await canceler.outcomes(contextId)).toEqual(['success']);
      expect(await canceler.statusOf(runId)).toBe('canceled');
      expect(await canceler.listed()).toEqual([]);
      expect(await canceler.held(contextId)).toMatchObject({ approvals: [], authorities: [] });
      expect(first.requests).toHaveLength(1);
      expect(await canceler.runsOf(contextId)).toEqual([runId]);
    });

    it(`keeps the result of a run that was still going, ${where}`, async () => {
      const charging = deferred();
      const mayCharge = gate();
      const { host, charges } = deployment({
        goesOn: true,
        beforeCharge: async () => {
          charging.resolve();
          await mayCharge.promise;
        },
      });
      const first = await host();
      const { runId, contextId, review } = await first.ask();
      await first.modelWaits;
      const asked = first.requests.length;
      const canceler = elsewhere ? await host() : first;

      const decided = first.decide(review);
      await charging.promise;
      const canceled = canceler.bureau.tasks.cancel(runId);
      await waitUntil(async () => (await canceler.statusOf(runId)) === 'canceled');
      await canceled;
      mayCharge.resolve();

      expect(await decided).toBe('accepted');
      expect(charges).toEqual([500]);
      expect(await canceler.outcomes(contextId)).toEqual(['success']);
      expect(await canceler.statusOf(runId)).toBe('canceled');
      expect(await canceler.held(contextId)).toMatchObject({ approvals: [], authorities: [] });
      expect(first.requests).toHaveLength(asked);
    });

    for (const goesOn of [false, true]) {
      const run = goesOn ? 'is still going' : 'ended on the approval';
      it(`keeps the result of an A2A task whose run ${run}, ${where}`, async () => {
        const charging = deferred();
        const mayCharge = gate();
        const { host, charges } = deployment({
          goesOn,
          beforeCharge: async () => {
            charging.resolve();
            await mayCharge.promise;
          },
        });
        const first = await host();
        const { runId, contextId, review } = await first.ask('a2a');
        await (goesOn ? first.modelWaits : first.bureau.internals.whenTaskRecorded(runId));
        const asked = first.requests.length;
        const canceler = elsewhere ? await host() : first;

        const decided = first.decide(review);
        await charging.promise;
        const { result } = await canceler.a2a('CancelTask', { id: runId });
        expect(result?.status?.state).toBe('TASK_STATE_CANCELED');
        mayCharge.resolve();

        expect(await decided).toBe('accepted');
        expect(charges).toEqual([500]);
        expect(await canceler.outcomes(contextId)).toEqual(['success']);
        expect(await canceler.statusOf(runId)).toBe('canceled');
        expect(first.requests).toHaveLength(asked);
        expect(await canceler.runsOf(contextId)).toEqual([runId]);
      });
    }
  }

  it('starts nothing from the chat when the run is canceled while its answer is carried out', async () => {
    const charging = deferred();
    const mayCharge = gate();
    const { host, charges } = deployment({
      beforeCharge: async () => {
        charging.resolve();
        await mayCharge.promise;
      },
    });
    const first = await host();
    const { runId, contextId, review } = await first.ask('page');
    await first.bureau.internals.whenTaskRecorded(runId);

    const resumed = first.approveInChat(contextId, 'resumed-run', review);
    await charging.promise;
    await first.stop(runId);
    mayCharge.resolve();

    expect(await resumed).toContain('RUN_ERROR');
    expect(charges).toEqual([500]);
    expect(await first.outcomes(contextId)).toEqual(['success']);
    expect(first.requests).toHaveLength(1);
    expect(await first.say(contextId, 'next-run', 'Just talk.')).toContain('Talking.');
  });

  it('keeps the result when the cancel comes between the tool’s return and the saved answer', async () => {
    const { host, charges } = deployment();
    const first = await host();
    const { runId, contextId, review } = await first.ask();
    await first.bureau.internals.whenTaskRecorded(runId);
    const saved = holdWrite(first, savesDecision);

    const decided = first.decide(review);
    await saved.reached;
    expect(charges).toEqual([500]);
    expect(await first.bureau.tasks.cancel(runId)).toEqual({ receipt: 'canceled' });
    saved.release();

    expect(await decided).toBe('accepted');
    expect(await first.outcomes(contextId)).toEqual(['success']);
    expect(await first.statusOf(runId)).toBe('canceled');
    expect(charges).toEqual([500]);
  });

  it('closes a call the policy asks about again after the cancel', async () => {
    const gating = deferred();
    const mayGate = gate();
    const { host, charges } = deployment({
      beforeGate: async () => {
        gating.resolve();
        await mayGate.promise;
      },
    });
    const first = await host();
    const { runId, contextId, review } = await first.ask();
    await first.bureau.internals.whenTaskRecorded(runId);

    const decided = first.decide(review, 'approve', { arguments: { cents: CHANGED_CENTS } });
    await gating.promise;
    expect(await first.bureau.tasks.cancel(runId)).toEqual({ receipt: 'canceled' });
    mayGate.resolve();

    expect(await decided).toMatch(CANCELED);
    expect(await first.listed()).toEqual([]);
    expect(await first.held(contextId)).toMatchObject({ approvals: [], authorities: [] });
    const second = await host();
    expect(await second.listed()).toEqual([]);
    expect(charges).toEqual([]);
  });

  for (const [run, goesOn] of [
    ['ended on the approval', false],
    ['is still going', true],
  ] as const) {
    it(`closes such a call once the chat has gone on to a new message, when the run ${run}`, async () => {
      const gating = deferred();
      const mayGate = gate();
      const { host, charges } = deployment({
        goesOn,
        beforeGate: async () => {
          gating.resolve();
          await mayGate.promise;
        },
      });
      const first = await host();
      const { runId, contextId, review } = await first.ask('a2a');
      await (goesOn ? first.modelWaits : first.bureau.internals.whenTaskRecorded(runId));
      // Another host answers only a run that has ended: one that goes on is answered where it runs.
      const second = goesOn ? first : await host();

      const decided = second.decide(review, 'approve', { arguments: { cents: CHANGED_CENTS } });
      await gating.promise;
      expect(await first.cancel('tasks.cancel', runId)).toBe('canceled');
      await waitUntil(async () => (await first.statusOf(runId)) === 'canceled');
      // The page waits for the answer under way. An A2A caller does not.
      const next = await first.a2a('SendMessage', {
        message: {
          messageId: 'next',
          role: 'ROLE_USER',
          contextId,
          parts: [{ text: 'Just talk.' }],
        },
      });
      expect(next.error).toBeUndefined();
      mayGate.resolve();

      expect(await decided).toMatch(CANCELED);
      const third = await host();
      for (const each of [first, second, third]) {
        expect(await each.listed()).toEqual([]);
        expect(await each.decide(review)).toMatch(CANCELED);
      }
      expect(await third.held(contextId)).toMatchObject({ approvals: [], authorities: [] });
      expect(charges).toEqual([]);
    });
  }

  for (const goesOn of [false, true]) {
    const run = goesOn ? 'is still going' : 'ended on the approval';
    it(`closes a call asked about again before the cancel is on the task, when the run ${run}`, async () => {
      const gating = deferred();
      const mayGate = gate();
      const { host, charges } = deployment({
        goesOn,
        beforeGate: async () => {
          gating.resolve();
          await mayGate.promise;
        },
      });
      const first = await host();
      const { runId, contextId, review } = await first.ask();
      await (goesOn ? first.modelWaits : first.bureau.internals.whenTaskRecorded(runId));
      const canceler = await host();
      const recorded = holdWrite(canceler, (operations) =>
        operations.some(
          (operation) =>
            operation.key.includes(runId) && textOf(operation).includes('"cleanup":"canceled"'),
        ),
      );

      const decided = first.decide(review, 'approve', { arguments: { cents: CHANGED_CENTS } });
      await gating.promise;
      const canceled = canceler.cancel('tasks.cancel', runId);
      await recorded.reached;
      mayGate.resolve();
      await decided;
      recorded.release();
      expect(await canceled).toBe('canceled');

      const third = await host();
      for (const each of [first, canceler, third]) {
        expect(await each.listed()).toEqual([]);
        expect(await each.decide(review)).toMatch(CANCELED);
      }
      expect(await third.held(contextId)).toMatchObject({ approvals: [], authorities: [] });
      expect(charges).toEqual([]);
    });
  }

  it('keeps the result of a call an A2A task finished before the cancel, while its run goes on', async () => {
    const { host, charges } = deployment({ goesOn: true });
    const first = await host();
    const { runId, contextId, review } = await first.ask('a2a');
    await first.modelWaits;
    expect(await first.decide(review)).toBe('accepted');

    expect(await first.cancel('an A2A caller', runId)).toBe('canceled');

    await first.bureau.internals.whenTaskRecorded(runId);
    expect(await first.outcomes(contextId)).toEqual(['success']);
    expect(charges).toEqual([500]);
  });

  for (const decision of ['approve', 'deny'] as const) {
    it(`leaves nothing waiting when another host was given ${decision} while the run is going`, async () => {
      const { host, charges } = deployment({ goesOn: true });
      const first = await host();
      const { runId, contextId, review } = await first.ask();
      await first.modelWaits;
      const second = await host();

      await second.decide(review, decision);
      expect(await first.cancel('tasks.cancel', runId)).toBe('canceled');

      expect(await first.held(contextId)).toMatchObject(nothingHeldBut(review));
      const third = await host();
      for (const each of [first, second, third]) expect(await each.listed()).toEqual([]);
      expect(await third.decide(review)).not.toBe('accepted');
      expect(charges).toEqual([]);
    });
  }
});

it('keeps the approval of a run that a closing host stopped, and an answer runs it once', async () => {
  const { host, close, charges } = deployment({ goesOn: true });
  const first = await host();
  const { contextId, review } = await first.ask();
  await first.modelWaits;

  await close(first);

  const second = await host();
  expect(await second.listed()).toEqual([review]);
  expect(await second.held(contextId)).toMatchObject({ approvals: [review], resolved: [] });
  const third = await host();
  expect(await third.listed()).toEqual([review]);
  expect(await second.decide(review)).toBe('accepted');
  // Answered, and nobody canceled the run: a second answer is not told that someone did.
  for (const each of [third, await host()]) {
    const late = await each.decide(review, 'deny');
    expect(late).not.toBe('accepted');
    expect(late).not.toMatch(CANCELED);
  }
  expect(charges).toEqual([500]);
});

it('does not say that such a run was canceled once its approval has run out', async () => {
  const { host, close, charges } = deployment({ goesOn: true });
  const first = await host();
  const { contextId, review } = await first.ask('a2a');
  await first.modelWaits;
  await close(first);
  const second = await host();
  expect(await second.listed()).toEqual([review]);

  const later = await host({ ahead: 400 * 24 * 3_600_000 });
  await later.bureau.maintain();
  expect(await later.held(contextId)).toMatchObject({ approvals: [], resolved: [review] });

  const late = await second.decide(review);
  expect(late).not.toBe('accepted');
  expect(late).not.toMatch(CANCELED);
  expect(charges).toEqual([]);
});

it('keeps a call of such a run waiting when the policy asks about it again', async () => {
  const { host, close, charges } = deployment({ goesOn: true });
  const first = await host();
  const { contextId, review } = await first.ask();
  await first.modelWaits;
  await close(first);

  const second = await host();
  const decided = await second.decide(review, 'approve', { arguments: { cents: CHANGED_CENTS } });

  expect(decided).not.toMatch(CANCELED);
  expect(await second.listed()).toEqual([review]);
  expect(await second.held(contextId)).toMatchObject({ approvals: [review], resolved: [] });
  expect(charges).toEqual([]);
});

it('leaves the row of an approval that ran out to the task that goes on after it', async () => {
  const { host } = deployment();
  const first = await host();
  const { runId, contextId, review } = await first.ask();
  await first.bureau.internals.whenTaskRecorded(runId);
  const asked = await first.sessionOf(contextId);
  const settled = (outcomes: JSONValue) => ({
    ...asked,
    metadata: {
      ...asked.metadata,
      pendingApprovalOverrides: {},
      resolvedReviewIds: [review],
      taskContinuations: { [runId]: { runs: [], state: 'owed', outcomes } },
    },
  });
  const rowOf = (session: typeof asked) =>
    Object.values(session.conversationHistory.messages).find((row) => row.toolResult)?.toolResult
      ?.outcome;

  const result = { callId: 'call-1', outcome: 'error', content: 'It ran out.' };
  const ranOut = settled({ 'call-1': { runId, result, metadata: {} } });
  expect(rowOf(withClosedRowsOf(ranOut, runId))).toBe('action_required');
  expect(rowOf(withClosedRowsOf(settled({}), runId))).toBe('error');
});
