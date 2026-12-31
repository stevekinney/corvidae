/** Direct Codex chat turns through the shared lifecycle, catalog and binding (COR-3257). */
import { waitUntil } from '@lostgradient/testing/wait-until';
import { describe, expect, test } from 'bun:test';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import {
  API_KEY,
  errorOf,
  KEY_ID,
  PLAN_ID,
  PLAN_TOKEN,
  scenario,
  withHarness,
  type CodexHarness,
} from './codex-processes.test-support.ts';

interface SavedEligibility {
  readonly blocked: Record<string, number>;
  readonly selections: Record<string, unknown>;
}

const eligibility = (harness: CodexHarness) =>
  harness.store.records.get('eligibility-state')?.value as SavedEligibility | undefined;
const spent = (harness: CodexHarness) =>
  Object.keys(eligibility(harness)?.blocked ?? {}).length > 0;

const keyHome = { plan: false, key: true } as const;
const answers = () => Promise.withResolvers<'approve' | 'deny'>();

/** Starts a turn that asks to run a command and returns once the person is being asked. */
async function waitingTurn(harness: CodexHarness) {
  const answer = answers();
  harness.review.answer = answer.promise;
  const turn = harness.send('approve-command');
  await harness.review.waiting.promise;
  return { answer, turn };
}

describe('a connection the host replaces or revokes (AC2, AC3, AC9)', () => {
  for (const change of ['replace', 'revoke'] as const) {
    test(
      `${change}: an approval answer is declined and the turn stops`,
      scenario({}, async (harness) => {
        const { answer, turn } = await waitingTurn(harness);
        if (change === 'replace') await harness.signIn('account-2');
        else harness.plan.signedIn = false;
        answer.resolve('approve');
        const outcome = await turn;
        expect(outcome.error).toBeDefined();
        expect(JSON.stringify(outcome.events)).not.toContain('"accept"');
        expect(harness.daemon.count('turn/interrupt')).toBe(1);
      }),
    );
  }

  test(
    'a follow-up is refused after the account changed',
    scenario({}, async (harness) => {
      const answer = answers();
      harness.review.answer = answer.promise;
      const followUp = Promise.withResolvers<void>();
      let claimed = false;
      const turn = harness.send('approve-command', {
        claimInput: async (deliver) => {
          await followUp.promise;
          if (claimed) return [];
          claimed = true;
          await deliver?.('and this');
          return [];
        },
      });
      await harness.review.waiting.promise;
      await harness.signIn('account-2');
      followUp.resolve();
      answer.resolve('approve');
      expect(await errorOf(turn)).toBeDefined();
      expect(harness.daemon.count('turn/steer')).toBe(0);
    }),
  );

  test(
    'a send is refused once the selection is revoked',
    scenario({}, async (harness) => {
      await harness.send('unauthorized');
      const before = harness.daemon.count('turn/start');
      expect(await errorOf(harness.send('hello'))).toBeDefined();
      expect(harness.daemon.count('turn/start')).toBe(before);
    }),
  );

  test(
    'a saved key is used only after sign-out, and a runner resolved before it reloads',
    scenario({}, async (harness) => {
      const resolved = harness.resolveAgent();
      await harness.saveKey(API_KEY);
      await harness.send('hello');
      expect(harness.daemon.count('turn/start')).toBe(1);
      expect(eligibility(harness)?.selections[KEY_ID]).toBeUndefined();
      await harness.signOut();
      expect(eligibility(harness)?.selections[KEY_ID]).toBeDefined();
      const outcome = await harness.collect(resolved.runTurn(harness.turnInput('hello')));
      expect(outcome.error?.message).toContain('Reload Codex models');
      await harness.host.modelChoices();
      expect(await errorOf(harness.send('hello'))).toBeUndefined();
    }),
  );

  test(
    'saving a key with no plan signed in is the explicit choice',
    scenario({ plan: false }, async (harness) => {
      await harness.saveKey(API_KEY);
      expect(eligibility(harness)?.selections[KEY_ID]).toBeDefined();
      await harness.host.modelChoices();
      expect(await errorOf(harness.send('hello'))).toBeUndefined();
    }),
  );
});

describe('a plan sign-out during an active turn (AC5)', () => {
  test(
    'closes the turn, stops the daemon, then signs out, and never asks for the key',
    scenario({ key: true }, async (harness) => {
      const { answer, turn } = await waitingTurn(harness);
      const starts = harness.daemon.connections;
      await harness.signOut();
      answer.resolve('approve');
      const outcome = await turn;
      expect(outcome.error).toBeDefined();
      expect(harness.daemon.actions()).toContain('stop');
      expect(spent(harness)).toBe(false);
      expect(harness.daemon.connections).toBe(starts);
      expect(harness.children().some(({ token }) => token === API_KEY)).toBe(false);
      await waitUntil(() => harness.daemon.live === 0, { message: 'every client to close' });
    }),
  );
});

describe('a token renewal while a turn runs (AC6)', () => {
  test(
    'keeps the turn, refuses a second connection, then restarts with the new token',
    scenario({}, async (harness) => {
      const { answer, turn } = await waitingTurn(harness);
      harness.plan.token = `${PLAN_TOKEN}-renewed`;
      const second = await harness.send('hello', { sessionId: 'second', runId: 'second' });
      expect(second.error).toBeDefined();
      expect(spent(harness)).toBe(false);
      answer.resolve('approve');
      expect(await errorOf(turn)).toBeUndefined();
      expect(await errorOf(harness.send('hello'))).toBeUndefined();
      expect(harness.daemon.actions()).toContain('restart');
    }),
  );
});

describe('a rejected sign-in or key (AC7)', () => {
  test(
    'a rejected plan sign-in fails once, spends the plan and stops ChatGPT chats',
    scenario({ key: true }, async (harness) => {
      const outcome = await harness.send('unauthorized');
      expect(outcome.error).toBeDefined();
      expect(spent(harness)).toBe(true);
      expect(await harness.chatsRun()).toBe(false);
      expect(await errorOf(harness.send('hello'))).toBeDefined();
      expect(harness.daemon.count('turn/start')).toBe(1);
      expect(harness.children().some(({ token }) => token === API_KEY)).toBe(false);
      await harness.signIn();
      expect(await errorOf(harness.send('hello'))).toBeUndefined();
    }),
  );

  test(
    'a rejected key blocks until it is saved again',
    scenario(keyHome, async (harness) => {
      expect(await errorOf(harness.send('unauthorized'))).toBeDefined();
      expect(spent(harness)).toBe(true);
      expect(await errorOf(harness.send('hello'))).toBeDefined();
      expect(harness.daemon.count('turn/start')).toBe(1);
      await harness.saveKey(API_KEY);
      expect(await errorOf(harness.send('hello'))).toBeUndefined();
    }),
  );

  test(
    'a restart leaves a spent selection spent',
    scenario(keyHome, async (harness) => {
      await harness.send('unauthorized');
      await harness.restart();
      expect(await errorOf(harness.send('hello'))).toBeDefined();
      expect(harness.daemon.count('turn/start')).toBe(1);
    }),
  );
});

/** Detaches with an approval waiting, as a host shutdown does, and returns what was saved. */
async function detachedTurn(harness: CodexHarness) {
  const answer = answers();
  harness.review.answer = answer.promise;
  const detaching = new AbortController();
  const turn = harness.send('approve-command', { detaching: detaching.signal });
  await waitUntil(() => harness.checkpoints.length > 0, { message: 'the checkpoint' });
  detaching.abort();
  const first = await turn;
  const state = first.events.findLast((event) => event.type === 'state');
  if (state?.type !== 'state') throw new Error('The turn saved no thread.');
  return { state: state.state, checkpoint: harness.checkpoints.at(-1)! };
}

async function resume(harness: CodexHarness, saved: Awaited<ReturnType<typeof detachedTurn>>) {
  const runner = harness.resolveAgent();
  return harness.collect(
    runner.resumeTurn!(
      harness.turnInput('approve-command', { state: saved.state }),
      saved.checkpoint,
    ),
  );
}

describe('a host restart (AC8, AC9)', () => {
  test(
    'rejoins the saved turn and asks its approval once',
    scenario({ reconnectable: true }, async (harness) => {
      const saved = await detachedTurn(harness);
      expect(harness.daemon.count('turn/interrupt')).toBe(0);
      await harness.restart();
      harness.review.answer = Promise.resolve('approve');
      const asked = harness.reviews.length;
      const outcome = await resume(harness, saved);
      expect(outcome.error).toBeUndefined();
      expect(harness.reviews.length).toBe(asked + 1);
      expect(harness.daemon.count('turn/start')).toBe(1);
    }),
  );

  for (const change of ['account', 'token'] as const) {
    test(
      `refuses to reattach after the ${change} changed, without restarting the daemon`,
      scenario({ reconnectable: true }, async (harness) => {
        const saved = await detachedTurn(harness);
        if (change === 'account') await harness.signIn('account-2');
        harness.plan.token = `${PLAN_TOKEN}-other`;
        await harness.restart();
        const actions = harness.daemon.actions().length;
        const outcome = await resume(harness, saved);
        expect(outcome.error).toBeDefined();
        expect(harness.daemon.actions().slice(actions)).not.toContain('restart');
        expect(harness.daemon.actions().slice(actions)).not.toContain('start');
      }),
    );
  }
});

describe.each(['approve-file', 'approve-command'])(
  '%s allowed for the rest of a chat',
  (prompt) => {
    test(
      'lasts while the host runs, for that chat alone',
      scenario({}, async (harness) => {
        let asked = 0;
        // Each send resolves the agent again, so each turn has a new runner.
        const send = async (sessionId: string) => {
          const before = asked;
          const outcome = await harness.send(prompt, {
            sessionId,
            approvals: {
              request: async () => 'deny',
              requestDecision: async () => {
                asked += 1;
                return { outcome: 'approve', remember: true };
              },
            },
          });
          expect(outcome.error).toBeUndefined();
          expect(JSON.stringify(outcome.events)).toContain('accept');
          expect(JSON.stringify(outcome.events)).not.toContain('acceptForSession');
          return asked > before;
        };
        expect(await send('chat-1')).toBe(true);
        expect(await send('chat-1')).toBe(false);
        expect(await send('chat-2')).toBe(true);
        await harness.restart();
        expect(await send('chat-1')).toBe(true);
      }),
    );
  },
);

describe('a missing or wrong-release executable (AC10)', () => {
  for (const [version, reason] of [
    [undefined, 'executable-missing'],
    ['0.0.1', 'version-mismatch'],
  ] as const) {
    test(
      `${reason}: refused before anything starts, and says to install Codex`,
      scenario({}, async (harness) => {
        const runner = harness.resolveAgent();
        await harness.replaceInstallation(version);
        const children = harness.children().length;
        const outcome = await harness.collect(runner.runTurn(harness.turnInput('hello')));
        expect(outcome.error?.reason).toBe(reason);
        expect(outcome.error?.message).toContain('Install Codex');
        expect(harness.daemon.connections).toBe(0);
        expect(harness.children().length).toBe(children);
        expect(await harness.host.ready()).toBe(false);
      }),
    );
  }
});

describe('a turn that ends badly (AC12, AC13)', () => {
  test(
    'a daemon that exits mid-turn fails it once and records nothing',
    scenario({}, async (harness) => {
      expect(await errorOf(harness.send('exit'))).toBeDefined();
      expect(spent(harness)).toBe(false);
      expect(await errorOf(harness.send('hello'))).toBeUndefined();
    }),
  );

  for (const message of ['fail', 'rate-limit', 'interrupted-elsewhere']) {
    for (const [name, home] of [
      ['plan', {}],
      ['key', keyHome],
    ] as const) {
      test(
        `${message} on a ${name} spends nothing and the next message runs`,
        scenario(home, async (harness) => {
          expect(await errorOf(harness.send(message))).toBeDefined();
          expect(spent(harness)).toBe(false);
          expect(await errorOf(harness.send('hello'))).toBeUndefined();
          expect(harness.daemon.count('turn/start')).toBe(2);
        }),
      );
    }
  }

  test(
    'a person cancelling records nothing',
    scenario({}, async (harness) => {
      const cancel = new AbortController();
      const turn = harness.send('hold', { signal: cancel.signal });
      await harness.daemon.reached('turn/start');
      cancel.abort();
      await turn;
      expect(spent(harness)).toBe(false);
      expect(await errorOf(harness.send('hello'))).toBeUndefined();
    }),
  );
});

/** The three changes of AC14, each on the home whose turns it must stop. */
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
      `${change.name} during a queued connection sends no turn`,
      scenario(change.home, async (harness) => {
        const connected = Promise.withResolvers<void>();
        harness.daemon.hold('initialize', connected.promise);
        const first = harness.send('hello');
        await harness.daemon.reached('initialize');
        // A send not yet admitted may run on a replacement key, which saving it chose, so only the
        // changes that leave nothing to run on queue a second one behind the first.
        const second =
          change.name === 'key replacement'
            ? undefined
            : harness.send('hello', { sessionId: 'second', runId: 'second' });
        const changed = change.apply(harness);
        harness.daemon.release('initialize');
        connected.resolve();
        await changed;
        expect(await errorOf(first)).toBeDefined();
        if (second !== undefined) expect(await errorOf(second)).toBeDefined();
        expect(harness.daemon.count('turn/start')).toBe(0);
      }),
    );

    test(
      `${change.name} during a turn start sends no turn`,
      scenario(change.home, async (harness) => {
        const opened = Promise.withResolvers<void>();
        harness.daemon.hold('thread/start', opened.promise);
        const turn = harness.send('hello');
        await harness.daemon.reached('thread/start');
        const changed = change.apply(harness);
        harness.daemon.release('thread/start');
        opened.resolve();
        await changed;
        expect(await errorOf(turn)).toBeDefined();
        expect(harness.daemon.count('turn/start')).toBe(0);
      }),
    );

    test(
      `${change.name} during an approval wait declines and stops`,
      scenario(change.home, async (harness) => {
        const { answer, turn } = await waitingTurn(harness);
        await change.apply(harness);
        answer.resolve('approve');
        const outcome = await turn;
        expect(outcome.error).toBeDefined();
        expect(JSON.stringify(outcome.events)).not.toContain('"accept"');
      }),
    );
  }
});

describe('records the host cannot read (AC16)', () => {
  const records = {
    truncated: { version: 1, generation: 1 },
    contradictory: {
      version: 1,
      generation: 0,
      blocked: {},
      selections: { [PLAN_ID]: { connectionId: 'another', generation: -1 } },
    },
  };
  for (const [name, value] of Object.entries(records)) {
    test(
      `a ${name} eligibility record refuses the start and stays as it is`,
      scenario({}, async (harness) => {
        const runner = harness.resolveAgent();
        const record = { value, revision: 'broken' };
        harness.store.records.set('eligibility-state', record);
        const outcome = await harness.collect(runner.runTurn(harness.turnInput('hello')));
        expect(outcome.error).toBeDefined();
        expect(harness.daemon.count('thread/start')).toBe(0);
        expect(harness.store.records.get('eligibility-state')).toBe(record);
      }),
    );
  }

  for (const [name, text] of [
    ['truncated', '{"version":1,"billing":"plan-token"'],
    ['contradictory', '{"version":1,"billing":"plan-token","account":"account-1"}'],
  ] as const) {
    test(
      `a ${name} identity label offers no list to an unreadable account`,
      scenario({}, async (harness) => {
        await writeFile(join(harness.home, 'codex', 'identity.json'), text);
        harness.plan.unknown = true;
        const host = await harness.restart();
        const choices = await host.modelChoices();
        expect(choices.models).toEqual([]);
        expect(harness.daemon.count('thread/start')).toBe(0);
        expect(spent(harness)).toBe(false);
      }),
    );
  }

  for (const [name, state] of [
    ['truncated', {}],
    ['contradictory', { threadId: 5 }],
  ] as const) {
    test(
      `a ${name} saved turn state refuses the start and spends nothing`,
      scenario({}, async (harness) => {
        expect(await errorOf(harness.send('hello', { state }))).toBeDefined();
        const runner = harness.resolveAgent();
        const recovered = await harness.collect(
          runner.resumeTurn!(harness.turnInput('hello'), state),
        );
        expect(recovered.error).toBeDefined();
        expect(harness.daemon.count('turn/start')).toBe(0);
        expect(spent(harness)).toBe(false);
      }),
    );
  }
});

describe('a home of its own (AC17)', () => {
  test(
    'a second home cannot resume the first one’s thread or use its CODEX_HOME',
    scenario({}, async (first) => {
      const turn = await first.send('hello');
      const state = turn.events.find((event) => event.type === 'state');
      if (state?.type !== 'state') throw new Error('The turn saved no thread.');
      await withHarness({}, async (second) => {
        const outcome = await second.send('hello', { state: state.state });
        expect(outcome.error).toBeDefined();
        expect(second.daemon.count('turn/start')).toBe(0);
      });
      expect(await errorOf(first.send('hello', { state: state.state }))).toBeUndefined();
    }),
  );

  test(
    'a closed host frees its home for another',
    scenario({}, async (harness) => {
      await harness.send('hello');
      await harness.restart();
      expect(await errorOf(harness.send('hello'))).toBeUndefined();
    }),
  );
});

describe('an upgraded home (AC4)', () => {
  for (const [name, home, id] of [
    ['a signed-in plan', {}, PLAN_ID],
    ['a key only', keyHome, KEY_ID],
  ] as const) {
    test(
      `${name}: new turns start with no new step, and only once`,
      scenario(home, async (harness) => {
        const selection = eligibility(harness)?.selections[id];
        expect(selection).toBeDefined();
        await harness.restart();
        expect(eligibility(harness)?.selections[id]).toEqual(selection);
        expect(await errorOf(harness.send('hello'))).toBeUndefined();
      }),
    );
  }

  test(
    'a key on a home that confirms no single person keeps working',
    scenario({ ...keyHome, personal: false }, async (harness) => {
      const selection = eligibility(harness)?.selections[KEY_ID];
      expect(selection).toBeDefined();
      await harness.restart();
      expect(eligibility(harness)?.selections[KEY_ID]).toEqual(selection);
      expect(await errorOf(harness.send('hello'))).toBeUndefined();
      expect(await errorOf(harness.delegate('hello').result)).toBeUndefined();
    }),
  );
});

describe('nothing a run saves or says holds a credential (AC19)', () => {
  for (const home of [{ key: true }, keyHome]) {
    test(
      `${'plan' in home ? 'key' : 'plan'} billing`,
      scenario(home, async (harness) => {
        const outcomes = [
          await harness.send('approve-command'),
          await harness.send('unauthorized'),
          await harness.send('hello'),
        ];
        const said = JSON.stringify([
          outcomes.map(({ events, error }) => [events, error?.message, error?.stack]),
          harness.reviews,
          harness.checkpoints,
        ]);
        // The scan reads what it claims to: something each text must hold is in it.
        expect(said).toContain('rm -rf build');
        expect(harness.savedText()).toContain('selections');
        expect(harness.savedText()).toContain('account');
        for (const text of [said, harness.savedText()]) {
          expect(text).not.toContain(PLAN_TOKEN);
          expect(text).not.toContain(API_KEY);
        }
      }),
    );
  }
});
