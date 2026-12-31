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
import { afterAll, describe, expect, it } from 'bun:test';

import {
  CANCELED,
  CANCELERS,
  type CanceledApprovalHost,
  type CanceledApprovalHostOptions,
  nothingHeldBut,
  openCanceledApprovalHost,
  RUNS,
} from './test/canceled-approval-host.ts';
import type { EndedRunStore } from './test/ended-run-host.ts';
import {
  expectScenarioPassed,
  type ScenarioOutcome,
  type ScenarioScope,
  settleScenario,
} from './test/hoisted-scenario.ts';

const CHILD = join(import.meta.dir, 'test', 'canceled-approval-crash-child.ts');
/** Past every claim and lease a killed host still holds. */
const AHEAD = 10 * 60 * 1000;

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

const killed =
  (canceler: Canceler, state: 'ended' | 'going') =>
  async (scope: ScenarioScope, store: EndedRunStore): Promise<void> => {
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
    const { runId, contextId, review, outcome } = JSON.parse(printed) as Record<string, string>;
    expect(outcome).toBe('canceled');

    await withHosts(scope, store, async (open) => {
      const next = await open({ ahead: AHEAD });
      await expectClosed([next], contextId!, review!);
      expect(await next.statusOf(runId!)).toBe('canceled');
      expect(await next.say(contextId!, 'next-run', 'Just talk.')).toContain('Talking.');
      expect(next.charges).toEqual([]);
    });
  };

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
      // The session closes the approval a moment before the task's record says why.
      else expect(answer).toMatch(/is already resolved$|was canceled, so review ".+" is closed$/);
      // An answer that was all done by then left nothing to cancel.
      if (!ran) expect(canceled).toBe('canceled');
      expect(await second.outcomes(contextId)).toEqual([ran ? 'success' : 'error']);
      expect(await first.listed()).toEqual([]);
      expect(await second.listed()).toEqual([]);
    }
    expect(first.charges).toEqual([]);
  });
}

const SCENARIOS: Record<string, (scope: ScenarioScope, store: EndedRunStore) => Promise<void>> = {
  'agrees with an answer that another host is given at the same time': atOnce,
};
for (const canceler of CANCELERS) {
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
