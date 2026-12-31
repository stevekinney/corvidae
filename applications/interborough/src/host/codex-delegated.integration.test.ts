/** Delegated Codex calls through the shared lifecycle and binding (COR-3257). */
import { waitUntil } from '@lostgradient/testing/wait-until';
import { describe, expect, test } from 'bun:test';

import {
  API_KEY,
  errorOf,
  PLAN_TOKEN,
  scenario,
  type CodexHarness,
} from './codex-processes.test-support.ts';

const spent = (harness: CodexHarness) =>
  Object.keys(
    (harness.store.records.get('eligibility-state')?.value as { blocked: object } | undefined)
      ?.blocked ?? {},
  ).length > 0;

const keyHome = { plan: false, key: true } as const;
const received = (harness: CodexHarness, method: string) =>
  harness.childMethods().filter((entry) => entry === method).length;

/** The children that ran a delegated call: listing models starts children that start no thread. */
const lastChild = (harness: CodexHarness) => harness.children().at(-1)!;

const gone = (pid: number) => {
  try {
    process.kill(pid, 0);
    return false;
  } catch {
    return true;
  }
};

const billingOf = (harness: CodexHarness) =>
  harness.childEvents.flatMap((event) => {
    const progress = (event as { progress?: { checkpoint?: { billing?: string } } }).progress;
    return progress?.checkpoint?.billing === undefined ? [] : [progress.checkpoint.billing];
  });

/** A delegated call whose command is waiting on a person. */
async function waitingCall(harness: CodexHarness, key?: string) {
  const answer = Promise.withResolvers<'approve' | 'deny'>();
  harness.childApprovals.answer = answer.promise;
  const cancel = new AbortController();
  const call = harness.delegate('approve-command', {
    signal: cancel.signal,
    ...(key === undefined ? {} : { durableOperationKey: key }),
  });
  await harness.childApprovals.waiting.promise;
  return { answer, cancel, ...call };
}

describe('billing fixed at admission (AC2, AC18)', () => {
  for (const [home, billing, token] of [
    [{}, 'plan-token', PLAN_TOKEN],
    [keyHome, 'api-key', API_KEY],
  ] as const) {
    test(
      `${billing}: the child holds that credential and its progress says so`,
      scenario(home, async (harness) => {
        const outcome = await harness.delegate('hello').result;
        expect(outcome.error).toBeUndefined();
        expect(lastChild(harness).token).toBe(token);
        expect(billingOf(harness)).toEqual([billing]);
      }),
    );
  }
});

describe('a plan sign-out during a delegated call (AC5)', () => {
  test(
    'closes the child and its review, and records nothing',
    scenario({ key: true }, async (harness) => {
      const call = await waitingCall(harness);
      const child = lastChild(harness);
      await harness.signOut();
      const outcome = await call.result;
      expect(outcome.error).toBeDefined();
      expect(harness.childApprovals.closed).toBe(1);
      expect(spent(harness)).toBe(false);
      expect(harness.children().some(({ token }) => token === API_KEY)).toBe(false);
      await waitUntil(() => gone(child.pid), { message: 'the child to exit' });
    }),
  );
});

describe('a token renewal while a delegated call runs (AC6)', () => {
  test(
    'keeps the running child, and a new child reads the renewed token',
    scenario({}, async (harness) => {
      const call = await waitingCall(harness);
      harness.plan.token = `${PLAN_TOKEN}-renewed`;
      call.answer.resolve('approve');
      expect(await errorOf(call.result)).toBeUndefined();
      expect(await errorOf(harness.delegate('hello').result)).toBeUndefined();
      expect(lastChild(harness).token).toBe(`${PLAN_TOKEN}-renewed`);
    }),
  );
});

describe('a rejected sign-in or key (AC7)', () => {
  for (const [name, home, again] of [
    ['plan', {}, (harness: CodexHarness) => harness.signIn()],
    ['key', keyHome, (harness: CodexHarness) => harness.saveKey(API_KEY)],
  ] as const) {
    test(
      `a rejected ${name} fails once and blocks until a new choice`,
      scenario(home, async (harness) => {
        expect(await errorOf(harness.delegate('unauthorized').result)).toBeDefined();
        expect(spent(harness)).toBe(true);
        const before = received(harness, 'turn/start');
        expect(await errorOf(harness.delegate('hello').result)).toBeDefined();
        expect(received(harness, 'turn/start')).toBe(before);
        if (name === 'plan') expect(await harness.chatsRun()).toBe(false);
        await again(harness);
        expect(await errorOf(harness.delegate('hello').result)).toBeUndefined();
      }),
    );
  }
});

describe('a host restart (AC8)', () => {
  test(
    'neither resumes nor resends a delegated call',
    scenario({}, async (harness) => {
      const call = await waitingCall(harness, 'call-1');
      const starts = received(harness, 'turn/start');
      await harness.restart();
      call.cancel.abort();
      await call.result;
      const replay = await harness.delegate('approve-command', {
        durableOperationKey: 'call-1',
      }).result;
      expect(replay.error?.name).toBe('CodexDelegationInterruptedError');
      expect(received(harness, 'turn/start')).toBe(starts);
    }),
  );
});

describe('a cancelled delegated child (AC11)', () => {
  test(
    'interrupts a turn whose start has not answered yet',
    scenario({}, async (harness) => {
      const held = Promise.withResolvers<void>();
      // The check made once the turn exists waits, so the caller has no turn while the child
      // already asks for a command.
      harness.plan.identityHold = () =>
        received(harness, 'turn/start') > 0 ? held.promise : undefined;
      const call = await waitingCall(harness);
      call.cancel.abort();
      held.resolve();
      const outcome = await call.result;
      expect(outcome.error?.name).toBe('AbortError');
      expect(received(harness, 'turn/interrupt')).toBe(1);
      expect(spent(harness)).toBe(false);
    }),
  );

  test(
    'one interrupt, one aborted settlement, and nothing left behind',
    scenario({}, async (harness) => {
      const call = await waitingCall(harness);
      const child = lastChild(harness);
      call.cancel.abort();
      const outcome = await call.result;
      expect(outcome.error?.name).toBe('AbortError');
      expect(received(harness, 'turn/interrupt')).toBe(1);
      expect(harness.childApprovals.closed).toBe(1);
      expect(spent(harness)).toBe(false);
      await waitUntil(() => gone(child.pid), { message: 'the child to exit' });
      expect(await errorOf(harness.delegate('hello').result)).toBeUndefined();
    }),
  );
});

describe('a child that ends badly (AC12, AC13)', () => {
  test(
    'a child that exits mid-turn fails once, and the next call runs',
    scenario({}, async (harness) => {
      expect(await errorOf(harness.delegate('exit').result)).toBeDefined();
      expect(spent(harness)).toBe(false);
      expect(await errorOf(harness.delegate('hello').result)).toBeUndefined();
    }),
  );

  for (const task of ['fail', 'rate-limit', 'interrupted-elsewhere']) {
    for (const [name, home] of [
      ['plan', {}],
      ['key', keyHome],
    ] as const) {
      test(
        `${task} on a ${name} spends nothing and nothing is resent`,
        scenario(home, async (harness) => {
          expect(await errorOf(harness.delegate(task).result)).toBeDefined();
          expect(spent(harness)).toBe(false);
          expect(await errorOf(harness.delegate('hello').result)).toBeUndefined();
          expect(received(harness, 'turn/start')).toBe(2);
        }),
      );
    }
  }
});

const changes = [
  { name: 'sign-out', home: {}, apply: (harness: CodexHarness) => harness.signOut() },
  {
    name: 'key replacement',
    home: keyHome,
    apply: (harness: CodexHarness) => harness.saveKey(`${API_KEY}-replaced`),
  },
  {
    name: 'key removal',
    home: keyHome,
    apply: (harness: CodexHarness) => harness.saveKey(undefined),
  },
];

describe('a change while the host waits (AC14)', () => {
  for (const change of changes) {
    test(
      `${change.name} during a queued connection sends nothing on the thread`,
      scenario(change.home, async (harness) => {
        const held = await harness.holdChild();
        const call = harness.delegate('hello');
        await held.reached();
        const changed = change.apply(harness);
        await held.release();
        await changed;
        expect(await errorOf(call.result)).toBeDefined();
        expect(received(harness, 'thread/start')).toBe(0);
        expect(received(harness, 'turn/start')).toBe(0);
      }),
    );

    test(
      `${change.name} during a turn start sends no turn`,
      scenario(change.home, async (harness) => {
        const written = Promise.withResolvers<void>();
        harness.journalHold.write = written.promise;
        const call = harness.delegate('hello', { durableOperationKey: 'call-1' });
        await harness.journalHold.reached.promise;
        const changed = change.apply(harness);
        written.resolve();
        await changed;
        expect(await errorOf(call.result)).toBeDefined();
        expect(received(harness, 'turn/start')).toBe(0);
      }),
    );

    test(
      `${change.name} during an approval wait declines and stops`,
      scenario(change.home, async (harness) => {
        const call = await waitingCall(harness);
        await change.apply(harness);
        call.answer.resolve('approve');
        expect(await errorOf(call.result)).toBeDefined();
        expect(harness.childApprovals.asked).toHaveLength(1);
        const answers = harness
          .childMethods()
          .filter((entry) => entry.startsWith('approval-answer:'));
        // A sign-out closes the review with its child; a changed key declines the late approval.
        if (change.name === 'sign-out') {
          expect(harness.childApprovals.closed).toBe(1);
          expect(answers).not.toContain('approval-answer:accept');
        } else expect(answers).toEqual(['approval-answer:decline']);
      }),
    );
  }
});

describe('nothing a delegated call saves or says holds a credential (AC19)', () => {
  for (const [home, token] of [
    [{}, PLAN_TOKEN],
    [keyHome, API_KEY],
  ] as const) {
    test(
      `${home === keyHome ? 'key' : 'plan'} billing`,
      scenario(home, async (harness) => {
        const outcomes = [
          await harness.delegate('approve-command', { durableOperationKey: 'call-1' }).result,
          await harness.delegate('unauthorized').result,
          await harness.delegate('hello').result,
        ];
        const said = JSON.stringify([
          outcomes.map(({ value, error }) => [value, error?.message, error?.stack]),
          harness.childApprovals.asked,
          harness.childEvents.map((event) => Object.entries(event)),
        ]);
        // The scan reads what it claims to: the billing each child ran under is in it.
        expect(said).toContain(home === keyHome ? 'api-key' : 'plan-token');
        expect(harness.savedText()).toContain('selections');
        for (const text of [said, harness.savedText()]) expect(text).not.toContain(token);
      }),
    );
  }
});
