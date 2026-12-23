/**
 * COR-3267: every connection command, stopped at each write and request it makes, and a removal of
 * unreadable connections, stopped at each filesystem step. Every stop replays whole commands, which
 * is seconds of real work, so it runs in the slow lane.
 */
import { cpSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';

import { afterEach, describe, expect, test } from 'bun:test';

import {
  connectChatgpt,
  connectionsLeft,
  connectOpenai,
  dyingAfter,
  honestDisconnect,
  installation,
  liveTokens,
  models,
  put,
  refresh,
  registrationOf,
  removalLeft,
  removeChatgpt,
  unreadableHome,
  type Installation,
} from './connection-installation.test-support.ts';
import {
  createProviderWorld,
  unauthorized,
  type ProviderWorld,
} from './connection.test-support.ts';
import { freshDirectory, removeFreshDirectories } from './worker.test-support.ts';

afterEach(removeFreshDirectories);

const hour = 3600 * 1000;

type Interrupted = {
  readonly setup: readonly (readonly string[])[];
  readonly damage?: boolean;
  /** Whether the access token has expired by the time the command runs. */
  readonly expired?: boolean;
  readonly command: readonly string[];
  /** What the issuer or provider does while the command runs, and no longer. */
  readonly answering?: (world: ProviderWorld) => void;
  /** Whether the command's deadline passes as the token request is answered. */
  readonly late?: boolean;
};

const noPlan = (world: ProviderWorld) => {
  world.issuer.state.scope = 'openid profile email offline_access';
};
const failingRevocation = (world: ProviderWorld) => {
  world.issuer.state.onRevocation = () => new Response('', { status: 503 });
};

const both = [connectOpenai, connectChatgpt];

const interrupted: readonly (readonly [string, Interrupted])[] = [
  ['a first ChatGPT sign-in', { setup: [connectOpenai], command: connectChatgpt }],
  ['a repeated ChatGPT sign-in', { setup: both, command: connectChatgpt }],
  ['an API key connect', { setup: [connectChatgpt], command: connectOpenai }],
  ['a renewal', { setup: both, command: refresh }],
  ['a model list that renews', { setup: both, expired: true, command: models('chatgpt') }],
  ['a disconnect', { setup: both, command: removeChatgpt }],
  ['a disconnect of a damaged record', { setup: both, damage: true, command: removeChatgpt }],
  ['an API key disconnect', { setup: both, command: ['disconnect', '--provider', 'openai'] }],
  ['a reconnect past its deadline', { setup: both, late: true, command: connectChatgpt }],
  [
    'a reconnect past its deadline that cannot revoke',
    { setup: both, late: true, answering: failingRevocation, command: connectChatgpt },
  ],
  ['a sign-in without the plan', { setup: both, answering: noPlan, command: connectChatgpt }],
  [
    'a sign-in without the plan that cannot revoke',
    {
      setup: both,
      answering: (world) => {
        noPlan(world);
        failingRevocation(world);
      },
      command: connectChatgpt,
    },
  ],
  [
    'a disconnect that cannot revoke',
    { setup: both, answering: failingRevocation, command: removeChatgpt },
  ],
  ['sharing the capability', { setup: both, command: ['capability', '--share'] }],
  [
    'withdrawing the capability',
    { setup: [...both, ['capability', '--share']], command: ['capability', '--withdraw'] },
  ],
  [
    'a refused model list',
    {
      setup: both,
      answering: (world) => {
        world.provider.answer = unauthorized;
      },
      command: models('chatgpt'),
    },
  ],
];

/** Runs a scenario up to its command, and the command until it dies after `last` steps. */
async function interrupt(scenario: Interrupted, last: number) {
  let now = Date.now();
  const worker = await installation(await createProviderWorld({ now: () => now }));
  const clock = { now: () => now };
  for (const command of scenario.setup) await worker.run(command, { ports: clock });
  if (scenario.damage === true) await put(worker.home, registrationOf, { version: 1, junk: true });
  if (scenario.expired === true) now += hour;
  const reported = new Set<string>();
  const dying = dyingAfter(worker, last);
  const { issuer, provider } = worker.world;
  const usual = { scope: issuer.state.scope, answer: provider.answer };
  scenario.answering?.(worker.world);
  const deadline = new AbortController();
  const result = await worker.run(scenario.command, {
    ...(scenario.late === true ? { deadline: deadline.signal } : {}),
    ports: {
      ...dying.ports,
      ...clock,
      fetch: async (input, init) => {
        const answer = await dying.ports.fetch(input, init);
        if (scenario.late === true && input.endsWith('/oauth/token')) deadline.abort();
        return answer;
      },
    },
  });
  issuer.state.scope = usual.scope;
  issuer.state.onRevocation = undefined;
  provider.answer = usual.answer;
  // What an interrupted disconnect printed before it died has been told.
  if (result.output.includes('removed here'))
    for (const token of liveTokens(worker)) reported.add(token);
  return { worker, reported, made: dying.made(), clock };
}

/** Every command after an interruption answers, and leaves the other provider where it was. */
async function followUp(scenario: Interrupted, last: number): Promise<void> {
  const touchesOpenai = scenario.command.includes('openai');
  const openaiStays = async (worker: Installation) => {
    const state = await worker.state('openai');
    if (!touchesOpenai) expect(state).toBe('connected');
    else expect(['connected', 'not_connected', 'reauthorize_required']).toContain(String(state));
  };

  const first = await interrupt(scenario, last);
  await openaiStays(first.worker);
  await honestDisconnect(first.worker, first.reported);
  await openaiStays(first.worker);
  expect(await first.worker.state('chatgpt')).toBe('not_connected');
  await honestDisconnect(first.worker, first.reported);

  const second = await interrupt(scenario, last);
  const { worker, clock } = second;
  expect([0, 5, 6]).toContain(await worker.code(refresh, { ports: clock }));
  expect([0, 5, 6]).toContain(await worker.code(models('chatgpt'), { ports: clock }));
  expect(await worker.code(connectChatgpt, { ports: clock })).toBe(0);
  expect(await worker.state('chatgpt')).toBe('connected');
  await openaiStays(worker);
  await honestDisconnect(worker, second.reported);
}

const disconnects = [
  ['chatgpt', removeChatgpt],
  ['openai', ['disconnect', '--provider', 'openai']],
] as const;

describe('a removal of unreadable connections that is interrupted', () => {
  /**
   * One unreadable home, put back before each case: connecting two providers for every case is slow,
   * and a removal's steps depend on the entries of the home it is counted on.
   */
  async function interruptions() {
    const worker = await unreadableHome();
    const saved = join(freshDirectory('unreadable'), 'home');
    cpSync(worker.home, saved, { recursive: true });
    async function killAfter(last: number): Promise<number> {
      rmSync(worker.home, { recursive: true });
      cpSync(saved, worker.home, { recursive: true });
      const dying = dyingAfter(worker, last);
      await worker.run(removeChatgpt, { ports: dying.ports });
      return dying.made();
    }
    const steps = await killAfter(Infinity);
    // The rename, one call for each entry, and the last one that forgets.
    expect(steps).toBeGreaterThan(10);
    expect(removalLeft(worker) || connectionsLeft(worker)).toBe(false);
    return { worker, steps, killAfter };
  }

  test.each(disconnects)(
    'at any filesystem step, is finished and reported by a %s disconnect',
    async (_provider, command) => {
      const { worker, steps, killAfter } = await interruptions();

      for (let last = 0; last < steps; last += 1) {
        expect(await killAfter(last)).toBe(last + 1);
        expect(connectionsLeft(worker)).toBe(last === 0);
        expect(await worker.code(command)).toBe(4);
        expect(removalLeft(worker)).toBe(false);
      }
    },
  );

  test.each(disconnects)(
    'at any filesystem step, is finished by a read and still reported by a %s disconnect',
    async (provider, command) => {
      const { worker, steps, killAfter } = await interruptions();
      const connect = provider === 'openai' ? connectOpenai : connectChatgpt;

      for (let last = 0; last < steps; last += 1) {
        const started = last > 0;
        expect(await killAfter(last)).toBe(last + 1);
        expect(await worker.code(['connections'])).toBe(0);
        // That command finished the removal: what is left says only that one was started.
        if (started)
          expect(readdirSync(join(worker.home, 'model-connections.removing'))).toEqual([]);
        // A removal that never started leaves the unreadable home, which refuses a connect.
        expect(await worker.code(connect)).toBe(started ? 0 : 3);
        expect(removalLeft(worker)).toBe(started);
        expect(await worker.code(command)).toBe(4);
        expect(removalLeft(worker)).toBe(false);
      }
    },
  );
});

describe('a command interrupted anywhere', () => {
  test.each(interrupted)(
    'after %s, every later command answers and no sign-out claims too much',
    async (_name, scenario) => {
      const whole = await interrupt(scenario, Infinity);
      expect(whole.made).toBeGreaterThan(0);
      for (let last = 0; last < whole.made; last += 1) await followUp(scenario, last);
    },
  );
});
