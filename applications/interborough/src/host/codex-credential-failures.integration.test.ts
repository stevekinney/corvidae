/**
 * Which credential a failed Codex turn or chat blocks (COR-3257): the saved key and the ChatGPT
 * sign-in are tracked apart, only a rejection blocks, and only while the credential it rejected is
 * still the one in use.
 */
import { waitUntil } from '@lostgradient/testing/wait-until';
import { describe, expect, test } from 'bun:test';

import {
  API_KEY,
  errorOf,
  KEY_ID,
  PLAN_TOKEN,
  scenario,
  type CodexHarness,
} from './codex-processes.test-support.ts';

const running = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/** A workspace with members: chats use the plan and Codex uses the key. */
const keyHome = { shared: true, key: true } as const;
/** One person's machine with a key saved before the plan was signed in. */
const bothHome = { plan: false, key: true } as const;

type When = 'before' | 'during' | 'after';
const MOMENTS: readonly When[] = ['before', 'during', 'after'];
const FAILURES = [
  { name: 'rejected', task: 'unauthorized' },
  { name: 'passing', task: 'fail' },
] as const;

/** Whether the next Codex turn runs, on the daemon and as a child agent. */
async function codexRuns(harness: CodexHarness) {
  let direct: boolean;
  try {
    direct = (await errorOf(harness.send('hello'))) === undefined;
  } catch {
    // The agent does not resolve to a runner while its credential is blocked.
    direct = false;
  }
  return { direct, child: (await errorOf(harness.delegate('hello').result)) === undefined };
}

const RUNS = { direct: true, child: true };
const BLOCKED = { direct: false, child: false };

/** One failed turn, with its credential replaced before, during or after it. */
async function failedTurn(
  harness: CodexHarness,
  when: When,
  task: string,
  replace: () => Promise<unknown>,
) {
  if (when === 'before') await replace();
  if (when !== 'during') return void (await harness.send(task));
  const held = harness.holdFailure();
  // The host has the turn once it streams from it: the replacement lands on a running turn.
  const streaming = Promise.withResolvers<void>();
  const events = harness.resolveAgent().runTurn(harness.turnInput(task));
  const ended = (async () => {
    try {
      for await (const event of events) {
        if (JSON.stringify(event).includes('held')) streaming.resolve();
      }
    } catch {
      // How the turn ends is judged by the turns after it.
    }
  })();
  await Promise.all([held.reached, streaming.promise]);
  await replace();
  held.release();
  await ended;
}

describe('a failed turn on the saved key, with plan chats beside it', () => {
  for (const when of MOMENTS) {
    for (const failure of FAILURES) {
      test(
        `${failure.name}, key replaced ${when}: the key, the child agent and the chat`,
        scenario(keyHome, async (harness) => {
          const replace = async () => {
            await harness.saveKey(`${API_KEY}-new`);
            await harness.host.modelChoices();
          };
          await failedTurn(harness, when, failure.task, replace);
          const rejected = failure.name === 'rejected';
          if (when === 'after') {
            expect(await codexRuns(harness)).toEqual(rejected ? BLOCKED : RUNS);
            expect(await harness.chatsRun()).toBe(true);
            await replace();
          }
          // Only the key that was rejected, and is still the saved one, is blocked.
          expect(await codexRuns(harness)).toEqual(rejected && when === 'before' ? BLOCKED : RUNS);
          expect(await harness.chatsRun()).toBe(true);
        }),
      );
    }
  }
});

/** The key's selection, which a sign-out records again only where it can no longer be used. */
const keyGeneration = (harness: CodexHarness) => {
  const saved = harness.store.records.get('eligibility-state')?.value as
    { selections: Record<string, { generation: number }> } | undefined;
  return saved?.selections[KEY_ID]?.generation;
};

describe('a failed turn on the plan sign-in, with a saved key beside it', () => {
  for (const when of MOMENTS) {
    for (const failure of FAILURES) {
      test(
        `${failure.name}, sign-in replaced ${when}: Codex, the child agent, the chat and the key`,
        scenario(bothHome, async (harness) => {
          await harness.signIn();
          await harness.host.modelChoices();
          const chosen = keyGeneration(harness);
          const replace = async () => {
            await harness.signIn();
            await harness.host.modelChoices();
          };
          await failedTurn(harness, when, failure.task, replace);
          const rejected = failure.name === 'rejected';
          if (when === 'after') {
            expect(await codexRuns(harness)).toEqual(rejected ? BLOCKED : RUNS);
            expect(await harness.chatsRun()).toBe(!rejected);
            await replace();
          }
          const blocked = rejected && when === 'before';
          expect(await codexRuns(harness)).toEqual(blocked ? BLOCKED : RUNS);
          expect(await harness.chatsRun()).toBe(!blocked);
          // The key was never rejected: signing out leaves its choice as it was, and it runs.
          await harness.signOut();
          await harness.host.modelChoices();
          expect(keyGeneration(harness)).toBe(chosen);
          expect(await codexRuns(harness)).toEqual(RUNS);
        }),
      );
    }
  }
});

/** One ChatGPT chat that fails as `code`. */
async function failedChat(harness: CodexHarness, code: 'transient' | 'runtime-unavailable') {
  const chat = await harness.chatCall();
  await chat.fail(code);
}

async function rejectedChat(harness: CodexHarness) {
  const chat = await harness.chatCall();
  await chat.fail('reauthorize');
}

describe('a failed chat beside Codex', () => {
  test(
    'a passing failure blocks neither the key nor the chats',
    scenario(keyHome, async (harness) => {
      await failedChat(harness, 'transient');
      expect(await codexRuns(harness)).toEqual(RUNS);
      expect(await harness.chatsRun()).toBe(true);
    }),
  );

  test(
    'a passing failure blocks neither Codex on the plan nor the chats',
    scenario({}, async (harness) => {
      await failedChat(harness, 'runtime-unavailable');
      expect(await codexRuns(harness)).toEqual(RUNS);
      expect(await harness.chatsRun()).toBe(true);
    }),
  );

  test(
    'a rejected sign-in blocks the chats and leaves the key alone',
    scenario(keyHome, async (harness) => {
      await rejectedChat(harness);
      expect(await harness.chatsRun()).toBe(false);
      expect(await codexRuns(harness)).toEqual(RUNS);
    }),
  );

  test(
    'a rejected sign-in stops Codex on the plan too',
    scenario({}, async (harness) => {
      await rejectedChat(harness);
      expect(await harness.chatsRun()).toBe(false);
      expect(await codexRuns(harness)).toEqual(BLOCKED);
    }),
  );

  test(
    'a chat at the usage limit stops the sign-in, Codex on it too, and leaves the key alone',
    scenario({}, async (harness) => {
      const chat = await harness.chatCall();
      await chat.fail('quota-exhausted');
      expect(await harness.chatsRun()).toBe(false);
      expect(await codexRuns(harness)).toEqual(BLOCKED);
      await harness.signOut();
      await harness.saveKey(API_KEY);
      await harness.host.modelChoices();
      expect(await codexRuns(harness)).toEqual(RUNS);
    }),
  );

  test(
    'a chat of the old sign-in that is rejected late blocks neither',
    scenario({}, async (harness) => {
      const chat = await harness.chatCall();
      await harness.signIn();
      await harness.host.modelChoices();
      await chat.fail('reauthorize');
      expect(await harness.chatsRun()).toBe(true);
      expect(await codexRuns(harness)).toEqual(RUNS);
    }),
  );

  test(
    'a chat rejected after a sign-out leaves the newly chosen key alone',
    scenario(bothHome, async (harness) => {
      await harness.signIn();
      const chat = await harness.chatCall();
      await harness.signOut();
      await harness.host.modelChoices();
      await chat.fail('reauthorize');
      expect(await codexRuns(harness)).toEqual(RUNS);
    }),
  );
});

describe('a plan sign-out beside what a key pays for', () => {
  test(
    'leaves a delegated call on the key running',
    scenario(bothHome, async (harness) => {
      const answer = Promise.withResolvers<'approve' | 'deny'>();
      harness.childApprovals.answer = answer.promise;
      const call = harness.delegate('approve-command');
      await harness.childApprovals.waiting.promise;
      await harness.signIn();
      await harness.signOut();
      answer.resolve('approve');
      expect(await errorOf(call.result)).toBeUndefined();
      expect(harness.childMethods()).toContain('approval-answer:accept');
    }),
  );

  test(
    'closes a plan child that runs beside one the key pays for, before signing out',
    scenario(bothHome, async (harness) => {
      const keyAnswer = Promise.withResolvers<'approve' | 'deny'>();
      harness.childApprovals.answer = keyAnswer.promise;
      const onKey = harness.delegate('approve-command');
      await harness.childApprovals.waiting.promise;
      await harness.signIn();
      await harness.host.modelChoices();
      harness.childApprovals.answer = Promise.withResolvers<'approve' | 'deny'>().promise;
      const onPlan = harness.delegate('approve-command');
      await Promise.race([
        waitUntil(() => harness.childApprovals.asked.length === 2, {
          message: 'the plan child to ask',
        }),
        onPlan.result.then(({ value, error }) => {
          throw new Error(`The plan call ended first: ${error?.stack ?? JSON.stringify(value)}`);
        }),
      ]);
      const child = harness.children().at(-1)!;
      expect(child.token).toBe(PLAN_TOKEN);
      let runningAtSignOut: boolean | undefined;
      await harness.host.disconnectPlan(async () => {
        runningAtSignOut = running(child.pid);
        harness.plan.signedIn = false;
        harness.plan.revision += 1;
      });
      expect(runningAtSignOut).toBe(false);
      expect(await errorOf(onPlan.result)).toBeDefined();
      keyAnswer.resolve('approve');
      expect(await errorOf(onKey.result)).toBeUndefined();
    }),
  );

  test(
    'lets a late rejection of a key replaced under the plan block nothing',
    scenario(bothHome, async (harness) => {
      const held = harness.holdFailure();
      const streaming = Promise.withResolvers<void>();
      const events = harness.resolveAgent().runTurn(harness.turnInput('unauthorized'));
      const ended = harness.collect(
        (async function* () {
          for await (const event of events) {
            if (JSON.stringify(event).includes('held')) streaming.resolve();
            yield event;
          }
        })(),
      );
      await Promise.all([held.reached, streaming.promise]);
      await harness.signIn();
      await harness.saveKey(`${API_KEY}-new`);
      await harness.signOut();
      await harness.host.modelChoices();
      held.release();
      await ended;
      expect(await codexRuns(harness)).toEqual(RUNS);
    }),
  );

  test(
    'leaves a direct turn on the key running',
    scenario(bothHome, async (harness) => {
      const answer = Promise.withResolvers<'approve' | 'deny'>();
      harness.review.answer = answer.promise;
      const turn = harness.send('approve-command');
      await harness.review.waiting.promise;
      await harness.signIn();
      await harness.signOut();
      answer.resolve('approve');
      expect(await errorOf(turn)).toBeUndefined();
    }),
  );
});

describe('a plan sign-out while the model list starts', () => {
  test(
    'sends no list request with the signed-out token',
    scenario({}, async (harness) => {
      const listed = () =>
        harness.childMethods().filter((method) => method === 'model/list').length;
      const before = listed();
      const held = await harness.holdChild();
      const listing = harness.host.modelChoices();
      await held.reached;
      await harness.signOut();
      await held.release();
      await listing.catch(() => undefined);
      expect(listed()).toBe(before);
    }),
  );
});
