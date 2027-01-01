/**
 * COR-3728 — a canceled run's approval stays closed once the host that canceled it is killed, for a
 * host beside it and after a close, over SQLite and PostgreSQL. PostgreSQL runs wherever a server
 * can be reached. `canceled-approvals.test.ts` has every order of a cancel and an answer.
 *
 * Each scenario boots processes or opens several hosts, so it runs once at module scope, off Bun's
 * per-test clock (see `test/hoisted-scenario.ts`).
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { HANG_GUARD_MILLISECONDS, spawnWithHangGuard } from '@lostgradient/testing/hang-guard';
import { openPostgresTestDatabase } from '@lostgradient/testing/postgres-server';
import { waitUntil } from '@lostgradient/testing/wait-until';
import { afterAll, describe, expect, it } from 'bun:test';

import { APPROVAL_INTERRUPTED_OUTCOME } from './a2a-continuation.ts';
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
import type { EndedRunStore } from './test/ended-run-host.ts';
import {
  expectScenarioPassed,
  type ScenarioOutcome,
  type ScenarioScope,
  settleScenario,
} from './test/hoisted-scenario.ts';

const CHILD = join(import.meta.dir, 'test', 'canceled-approval-crash-child.ts');
/** Past every claim and lease a killed host still holds, and before an approval runs out. */
const AHEAD = 60 * 1000;

const directory = mkdtempSync(join(tmpdir(), 'corvidae-canceled-approval-'));
const database = await openPostgresTestDatabase();
afterAll(async () => {
  rmSync(directory, { recursive: true, force: true });
  await database?.[Symbol.asyncDispose]();
});

type Canceler = (typeof CANCELERS)[number];

/** Runs `work` with a way to open hosts on `store`, and closes those it opened. */
async function withHosts(
  scope: ScenarioScope,
  store: EndedRunStore,
  work: (open: (options?: CanceledApprovalHostOptions) => Promise<CanceledApprovalHost>) => unknown,
): Promise<void> {
  const hosts: CanceledApprovalHost[] = [];
  const closeAll = async () => {
    for (const host of hosts.splice(0)) await host.close();
  };
  scope.onHang(closeAll);
  try {
    await work(async (options) => {
      const host = await openCanceledApprovalHost(store, options);
      hosts.push(host);
      await host.bureau.recovery();
      return host;
    });
  } finally {
    await closeAll();
  }
}

async function expectClosed(
  hosts: readonly CanceledApprovalHost[],
  contextId: string,
  review: string,
): Promise<void> {
  for (const host of hosts) {
    expect(await host.held(contextId)).toEqual(nothingHeldBut(review));
    expect(await host.listed()).toEqual([]);
    expect(await host.decide(review)).toMatch(CANCELED);
    expect(host.charges).toEqual([]);
  }
}

/** Boots a host that dies as `state` says (`test/canceled-approval-crash-child.ts`). */
async function hostThatDied(
  scope: ScenarioScope,
  store: EndedRunStore,
  canceler: Canceler,
  state: 'ended' | 'going' | 'charging' | 'canceled-charging' | 'reserved-charging' | 'asked',
) {
  const child = spawnWithHangGuard(['bun', CHILD, JSON.stringify(store), canceler, state], {
    stdout: 'pipe',
    stderr: 'pipe',
  });
  scope.onHang(() => child.kill());
  const [printed, errors] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);
  await child.exited;
  expect(child.signalCode ?? errors).toBe('SIGKILL');
  return JSON.parse(printed) as {
    runId: string;
    contextId: string;
    review: string;
    outcome?: string;
  };
}

const killed =
  (canceler: Canceler, state: 'ended' | 'going') =>
  async (scope: ScenarioScope, store: EndedRunStore): Promise<void> => {
    const { runId, contextId, review, outcome } = await hostThatDied(scope, store, canceler, state);
    expect(outcome).toBe('canceled');

    await withHosts(scope, store, async (open) => {
      const next = await open({ ahead: AHEAD });
      await expectClosed([next], contextId, review);
      expect(await next.statusOf(runId)).toBe('canceled');
      expect(await next.say(contextId, 'next-run', 'Just talk.')).toContain('Talking.');
      expect(next.charges).toEqual([]);
    });
  };

/** What the chat says of its one tool call. */
async function rowOf(host: CanceledApprovalHost, contextId: string): Promise<unknown> {
  const { conversationHistory } = await host.sessionOf(contextId);
  return conversationHistory.ids
    .map((id) => conversationHistory.messages[id]?.toolResult)
    .find((result) => result !== undefined)?.content;
}

/** The host died while an approved tool ran, so nobody knows what came of the call. */
const killedCharging =
  (canceler: Canceler, state: 'charging' | 'canceled-charging') =>
  async (scope: ScenarioScope, store: EndedRunStore): Promise<void> => {
    const { runId, contextId, review } = await hostThatDied(scope, store, canceler, state);

    await withHosts(scope, store, async (open) => {
      const next = await open({ goesOn: state === 'charging', ahead: AHEAD });
      if (state === 'charging') {
        await next.modelWaits;
        expect(await next.cancel(canceler, runId)).toBe('canceled');
      } else {
        // The first cancel left the approval to the answer, which came to nothing.
        expect(await next.listed()).toEqual([review]);
        await next.cancel(canceler, runId);
      }

      // The run's end is announced before its chat is saved, and the task is recorded after both.
      await next.follow(runId);
      await next.bureau.internals.whenTaskRecorded(runId);
      await expectClosed([next], contextId, review);
      expect(await rowOf(next, contextId)).toBe(APPROVAL_INTERRUPTED_OUTCOME);
      expect(await next.statusOf(runId)).toBe('canceled');
      if (state === 'charging') {
        // The chat says that someone stopped the run this host had taken over.
        const { metadata } = await next.sessionOf(contextId);
        expect(metadata).toMatchObject({ lastRunStatus: 'aborted', lastRunEndReason: null });
      }
      expect(await next.say(contextId, 'next-run', 'Just talk.')).toContain('Talking.');
      expect(next.charges).toEqual([]);
    });
  };

/** A call that may have run keeps what it reserved. One that never ran gives it back. */
async function keepsReservation(scope: ScenarioScope, store: EndedRunStore): Promise<void> {
  const died = await hostThatDied(scope, store, 'tasks.cancel', 'reserved-charging');
  await withHosts(scope, store, async (open) => {
    const released: string[] = [];
    const next = await open({ released, ahead: AHEAD });
    expect(await next.listed()).toEqual([died.review]);
    expect(await next.cancel('tasks.cancel', died.runId)).toBe('canceled');
    expect(await rowOf(next, died.contextId)).toBe(APPROVAL_INTERRUPTED_OUTCOME);

    // The releases go out in the order they were written, so one of the first would be here by now.
    const { runId } = await next.ask();
    await next.bureau.internals.whenTaskRecorded(runId);
    expect(await next.cancel('tasks.cancel', runId)).toBe('canceled');
    await waitUntil(() => released.includes(runId), { message: 'the second release' });
    expect(released).toEqual([runId]);
    expect(next.charges).toEqual([]);
  });
}

/** A host takes over a run from one that died, and closes. The next host finishes the run. */
async function takenOverAndClosed(scope: ScenarioScope, store: EndedRunStore): Promise<void> {
  const { runId, contextId, review } = await hostThatDied(scope, store, 'tasks.cancel', 'asked');
  await withHosts(scope, store, async (open) => {
    const second = await open({ goesOn: true, ahead: AHEAD });
    await second.modelWaits;
    await second.close();

    const third = await open({ ahead: AHEAD });
    await third.bureau.internals.whenTaskRecorded(runId);
    expect(await third.statusOf(runId)).toBe('input-required');
    expect(await third.listed()).toEqual([review]);
    const asked = await third.decide(review, 'approve', { arguments: { cents: CHANGED_CENTS } });
    expect(asked).not.toMatch(CANCELED);
    expect(await third.listed()).toEqual([review]);
    expect(third.charges).toEqual([]);

    expect(await third.decide(review)).toBe('accepted');
    expect(await third.outcomes(contextId)).toEqual(['success']);
    expect(third.charges).toEqual([CHANGED_CENTS]);
  });
}

const canceledBeside =
  (canceler: Canceler, { goesOn, elsewhere }: (typeof RUNS)[keyof typeof RUNS]) =>
  (scope: ScenarioScope, store: EndedRunStore): Promise<void> =>
    withHosts(scope, store, async (open) => {
      const first = await open({ goesOn });
      const { runId, contextId, review } = await first.ask(
        canceler === 'an A2A caller' ? 'a2a' : 'task',
      );
      await (goesOn ? first.modelWaits : first.bureau.internals.whenTaskRecorded(runId));
      const second = await open({ goesOn });
      if (!goesOn) expect(await second.listed()).toEqual([review]);

      expect(await (elsewhere ? second : first).cancel(canceler, runId)).toBe('canceled');

      await expectClosed([first, second], contextId, review);
      await first.close();
      await expectClosed([second, await open()], contextId, review);
    });

/** One host cancels as another approves. Whichever the session takes first, the two agree. */
async function atOnce(scope: ScenarioScope, store: EndedRunStore): Promise<void> {
  await withHosts(scope, store, async (open) => {
    const first = await open();
    for (let round = 0; round < 8; round += 1) {
      const { runId, contextId, review } = await first.ask();
      await first.bureau.internals.whenTaskRecorded(runId);
      const second = await open();
      expect(await second.listed()).toEqual([review]);

      const [answer, canceled] = await Promise.all([
        second.decide(review),
        first.cancel('tasks.cancel', runId),
      ]);

      const ran = second.charges.length === 1;
      expect(second.charges).toEqual(ran ? [500] : []);
      if (ran) expect(answer).toBe('accepted');
      else expect(answer).toMatch(CANCELED);
      // An answer that was all done by then left nothing to cancel.
      if (!ran) expect(canceled).toBe('canceled');
      expect(await second.outcomes(contextId)).toEqual([ran ? 'success' : 'error']);
      expect(await first.listed()).toEqual([]);
      expect(await second.listed()).toEqual([]);
    }
    expect(first.charges).toEqual([]);
  });
}

/** The write that closes the approval fails once. The next cancel finishes what the first left. */
const failedWrite =
  (canceler: 'Stop on the page' | 'an A2A caller') =>
  (scope: ScenarioScope, store: EndedRunStore): Promise<void> =>
    withHosts(scope, store, async (open) => {
      const goesOn = canceler === 'Stop on the page';
      const first = await open({ goesOn });
      const { runId, contextId, review } = await first.ask(goesOn ? 'page' : 'a2a');
      await (goesOn ? first.modelWaits : first.bureau.internals.whenTaskRecorded(runId));
      const failing = first.seam.failWrites(
        writesOf('resolvedReviewIds'),
        new Error('The disk is full.'),
      );
      expect(await first.cancel(canceler, runId)).not.toBe('canceled');
      const { metadata } = await first.sessionOf(contextId);
      expect(metadata['taskContinuations'] ?? {}).toEqual({});
      failing.stop();

      // The run that was going has stopped, so Stop says that it is over.
      expect(await first.cancel(canceler, runId)).toMatch(goesOn ? /"aborted"/ : 'canceled');

      expect(await first.held(contextId)).toMatchObject({ approvals: [], resolved: [review] });
      for (const each of [first, await open()]) {
        expect(await each.listed()).toEqual([]);
        expect(await each.decide(review)).toMatch(CANCELED);
        expect(await each.statusOf(runId)).toBe('canceled');
        expect(each.charges).toEqual([]);
      }
    });

/** Every host tells a late answer why, on the page and in Reviews. */
async function lateAnswers(scope: ScenarioScope, store: EndedRunStore): Promise<void> {
  await withHosts(scope, store, async (open) => {
    const first = await open();
    const { runId, contextId, review } = await first.ask('page');
    await first.bureau.internals.whenTaskRecorded(runId);
    const second = await open();
    expect(await second.listed()).toEqual([review]);

    await first.stop(runId);

    for (const [index, each] of [second, first, await open()].entries()) {
      const answer = await each.approveInChat(contextId, `late-${index}`, review);
      expect(answer).toContain('INTERRUPT_NOT_FOUND');
      expect(answer).toContain('was closed when its run was canceled');
      const { refused } = (await each.approveInReviews(review)) as { refused?: string };
      expect(refused).toMatch(CANCELED);
      expect(each.charges).toEqual([]);
    }
  });
}

const SCENARIOS: Record<string, (scope: ScenarioScope, store: EndedRunStore) => Promise<void>> = {
  'agrees with an answer that another host is given at the same time': atOnce,
  'is closed by the next Stop when the write that closes it fails': failedWrite('Stop on the page'),
  'is closed in the write that ends its A2A task, by the next cancel when that write fails':
    failedWrite('an A2A caller'),
  'gives a late answer the reason, on the page and in Reviews': lateAnswers,
  'keeps what the call reserved when its host was killed as it ran': keepsReservation,
  'still waits when the host that took the run over closes': takenOverAndClosed,
};
for (const canceler of CANCELERS) {
  // The next host takes a run over after some seconds, so the shared path runs once.
  if (canceler !== 'tasks.cancel') {
    SCENARIOS[
      `says that the call may have run when ${canceler} cancels after its host was killed`
    ] = killedCharging(canceler, 'charging');
  }
  SCENARIOS[`is closed by ${canceler} again when the host that was charging was killed`] =
    killedCharging(canceler, 'canceled-charging');
  SCENARIOS[
    `is closed for the next host when ${canceler} canceled its ended run and the host was killed`
  ] = killed(canceler, 'ended');
  SCENARIOS[
    `is closed for the next host when ${canceler} canceled its going run and the host was killed`
  ] = killed(canceler, 'going');
  for (const [run, state] of Object.entries(RUNS)) {
    SCENARIOS[`is closed beside and after the host when ${canceler} cancels and the run ${run}`] =
      canceledBeside(canceler, state);
  }
}

const outcomes = new Map<string, ScenarioOutcome>();
for (const [index, [name, run]] of Object.entries(SCENARIOS).entries()) {
  outcomes.set(
    `sqlite ${name}`,
    await settleScenario(
      (scope) => run(scope, { kind: 'sqlite', path: join(directory, `${index}.sqlite`) }),
      HANG_GUARD_MILLISECONDS,
    ),
  );
  if (database === null) continue;
  outcomes.set(
    `postgres ${name}`,
    await settleScenario(
      (scope) => run(scope, { kind: 'postgres', url: database.url, table: `canceled_${index}` }),
      HANG_GUARD_MILLISECONDS,
    ),
  );
}

for (const [backend, name] of [
  ['sqlite', 'SQLite'],
  ['postgres', 'PostgreSQL'],
] as const) {
  describe.skipIf(backend === 'postgres' && database === null)(
    `the approval of a canceled run, over ${name},`,
    () => {
      for (const scenario of Object.keys(SCENARIOS)) {
        it(scenario, () => {
          expectScenarioPassed(outcomes.get(`${backend} ${scenario}`));
        });
      }
    },
  );
}
