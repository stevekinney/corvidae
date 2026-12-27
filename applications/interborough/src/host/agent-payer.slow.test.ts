/**
 * COR-3265: an agent's saved model says who pays, and nothing moves its requests to another payer.
 * A real host has a ChatGPT plan and an API key that offer the same model, on loopback providers
 * that count every request for an answer (`agent-payer.test-support.ts`).
 *
 * It starts and restarts real hosts, which is why this file is in the slow lane.
 */
import { waitUntil } from '@lostgradient/testing/wait-until';
import { afterEach, describe, expect, test } from 'bun:test';
import { readdir, readFile } from 'node:fs/promises';
import { join, relative } from 'node:path';

import {
  API_KEY,
  createPayerWorld,
  definitionOn,
  MODEL,
  type Payer,
  type Person,
} from './agent-payer.test-support.ts';

type World = Awaited<ReturnType<typeof createPayerWorld>>;

const worlds: World[] = [];
afterEach(async () => {
  for (const world of worlds.splice(0)) await world.dispose();
});

/** A started home with the plan signed in and the key saved. */
async function open(options: { members?: boolean } = {}): Promise<World> {
  const world = await createPayerWorld(options);
  worlds.push(world);
  await world.start();
  await world.changeKey('PUT');
  await world.signIn();
  return world;
}

/** How many answers each payer was asked for while `work` ran. */
async function during(world: World, work: () => Promise<unknown>) {
  const before = world.counts();
  await work();
  const after = world.counts();
  return { plan: after.plan - before.plan, key: after.key - before.key };
}

const ONE = { plan: { plan: 1, key: 0 }, key: { plan: 0, key: 1 } } as const;
const NONE = { plan: 0, key: 0 };
const other = (payer: Payer): Payer => (payer === 'plan' ? 'key' : 'plan');
const PAYERS = ['plan', 'key'] as const;
const LIST_TOOL = 'bureau:child-runs-list';

/** The reply a chat's stream carried, which a fork can start from. */
function replyIn(stream: { text: string }): string {
  return /"messageId":"([^"]+)"/u.exec(stream.text)![1]!;
}

/** Waits for the review that a chat's run waits on. */
async function reviewOf(world: World, contextId: string): Promise<string> {
  let id: string | undefined;
  await waitUntil(
    async () => {
      const { reviews } = await world.accepted('admin', 'bureau.reviews.list');
      id = (reviews as { id: string; sessionId?: string }[]).find(
        (review) => review.sessionId === contextId,
      )?.id;
      return id !== undefined;
    },
    { message: `a review of ${contextId}` },
  );
  return id!;
}

/** The home's files outside the folders that hold its secrets, by relative path. */
async function filesOf(home: string): Promise<Map<string, Buffer>> {
  const files = new Map<string, Buffer>();
  for (const entry of await readdir(home, { recursive: true, withFileTypes: true })) {
    const path = relative(home, join(entry.parentPath, entry.name));
    if (entry.isFile() && !/^(?:\.managed-)?secrets\//u.test(path))
      files.set(path, await readFile(join(home, path)));
  }
  return files;
}

describe('an agent on the plan and one on the key, for the same model', () => {
  test('each keeps its payer through an edit, a restart, a resumed run, a model switch and a fork', async () => {
    const world = await open();
    const more = { tools: [LIST_TOOL], approvals: { [LIST_TOOL]: 'always' } };
    for (const payer of PAYERS) {
      const created = await world.create('admin', `on-${payer}`, payer, more);
      expect(created.error).toBeUndefined();
    }
    const connections = async () => ({
      plan: await world.host().connectionForChoice(`chatgpt/${MODEL}`),
      key: await world.host().connectionForChoice(`openai/${MODEL}`),
    });
    const connected = await connections();
    expect(connected).toMatchObject({ plan: { kind: 'plan' }, key: { kind: 'api-key' } });

    const replies = { plan: '', key: '' };
    const say = (payer: Payer) => async () => {
      replies[payer] = replyIn(await world.chat('admin', `on-${payer}`, `chat-${payer}`));
    };
    for (const payer of PAYERS)
      expect(await during(world, say(payer)), `created on the ${payer}`).toEqual(ONE[payer]);

    for (const payer of PAYERS) {
      const { hash } = await world.accepted('admin', 'bureau.agents.definitions.get', {
        id: `on-${payer}`,
      });
      await world.accepted('admin', 'bureau.agents.definitions.update', {
        id: `on-${payer}`,
        expectedHash: hash,
        definition: definitionOn(payer, { ...more, instructions: 'ASK, then answer.' }),
      });
    }
    // Each run now stops for an approval, and the host stops with both waiting.
    const parked = await during(world, async () => {
      for (const payer of PAYERS) {
        world.chat('admin', `on-${payer}`, `parked-${payer}`).catch(() => undefined);
        await reviewOf(world, `parked-${payer}`);
      }
    });
    expect(parked).toEqual({ plan: 1, key: 1 });
    await world.stop();
    await world.start();
    expect(await connections()).toEqual(connected);

    for (const payer of PAYERS) {
      const resumed = await during(world, async () => {
        const id = await reviewOf(world, `parked-${payer}`);
        await world.accepted('admin', 'bureau.reviews.resolve', { id, decision: 'approve' });
        await waitUntil(() => world.counts()[payer] > 0, { message: 'an answer' });
        await waitUntil(
          async () => {
            const context = await world.accepted('admin', 'bureau.contexts.get', {
              contextId: `parked-${payer}`,
            });
            return JSON.stringify(context).includes('answered');
          },
          { message: `the run on the ${payer} to end` },
        );
      });
      expect(resumed, `resumed on the ${payer}`).toEqual(ONE[payer]);
    }

    for (const payer of PAYERS) {
      const switched = other(payer);
      const contextId = `chat-${payer}`;
      await world.accepted('admin', 'bureau.contexts.steer', {
        contextId,
        commandId: `switch-${payer}`,
        override: { provider: switched === 'plan' ? 'chatgpt' : 'openai', model: MODEL },
      });
      const fork = await world.accepted('admin', 'bureau.contexts.fork', {
        contextId,
        commandId: `fork-${payer}`,
        throughMessageId: replies[payer],
      });
      const asked = await during(world, async () => {
        const { text } = await world.chat('admin', `on-${payer}`, fork.contextId);
        expect(text).toContain('answered');
      });
      expect(asked, `forked from the ${payer} to the ${switched}`).toEqual(ONE[switched]);

      // The switch was the chat's own: the agent's next chat is on the agent's payer.
      const next = await during(world, async () => {
        world.chat('admin', `on-${payer}`, `next-${payer}`).catch(() => undefined);
        await reviewOf(world, `next-${payer}`);
      });
      expect(next, `a new chat on the ${payer}`).toEqual(ONE[payer]);
    }
  });

  test('a retry stays on the key, and a failure on the plan is not retried anywhere', async () => {
    const world = await open();
    const retry = { retry: { attempts: 2 } };
    for (const payer of PAYERS) {
      const created = await world.create('admin', `on-${payer}`, payer, retry);
      expect(created.error).toBeUndefined();
      world.behavior[payer].failures = 1;
    }
    const answers: Record<string, string> = {};
    const say = (payer: Payer) => async () => {
      const { text } = await world.chat('admin', `on-${payer}`, `chat-${payer}`);
      answers[payer] = text;
    };

    expect(await during(world, say('key'))).toEqual({ plan: 0, key: 2 });
    expect(await during(world, say('plan'))).toEqual({ plan: 1, key: 0 });
    expect(answers['key']).toContain('answered');
    expect(answers['plan']).not.toContain('answered');
  });
});

/** Lets `person` use the administrator's plan, and answers what ends that. */
async function grantPlan(world: World, person: Person): Promise<() => Promise<void>> {
  const { connections } = await world.accepted('admin', 'interborough.connections.list');
  const { id: connectionId } = (connections as { id: string; provider: string }[]).find(
    (connection) => connection.provider === 'chatgpt',
  )!;
  const grant = { connectionId, grantee: `team:${person}` };
  await world.accepted('admin', 'interborough.connections.grants.create', {
    ...grant,
    permissions: ['use'],
  });
  return () => world.accepted('admin', 'interborough.connections.grants.revoke', grant);
}

/** The control for a refusal: the same person does run an agent the administrator made on the key. */
async function answersOnTheKey(world: World, person: Person): Promise<void> {
  const created = await world.create('admin', 'keyed', 'key');
  expect(created.error).toBeUndefined();
  let text = '';
  const asked = await during(world, async () => {
    ({ text } = await world.chat(person, 'keyed', 'control-chat'));
  });
  expect(asked).toEqual(ONE.key);
  expect(text).toContain('answered');
}

describe('a member who may not use the plan', () => {
  // The other administrator may change every agent, so only the plan stands in the way.
  test.each(['other-admin', 'bob'] as const)(
    '%s cannot make, try, repoint, run, delegate to or fork an agent on it, and nothing is asked',
    async (person) => {
      const world = await open({ members: true });
      const planned = await world.create('admin', 'planned', 'plan');
      expect(planned.error).toBeUndefined();
      const lead = await world.create('admin', 'lead', 'key', {
        instructions: 'LEAD planned',
        children: ['planned'],
        ...DELEGATES,
      });
      expect(lead.error).toBeUndefined();
      await answersOnTheKey(world, person);
      // The fork a person can reach is of their own chat, from when they could use the plan.
      const endGrant = await grantPlan(world, person);
      const throughMessageId = replyIn(await world.chat(person, 'planned', 'granted-chat'));
      const fork = { contextId: 'granted-chat', throughMessageId };
      const forked = await world.accepted(person, 'bureau.contexts.fork', {
        ...fork,
        commandId: 'fork-while-granted',
      });
      const inFork = () => world.chat(person, 'planned', forked.contextId);
      expect(await during(world, inFork)).toEqual(ONE.plan);
      await endGrant();
      const keyed = await world.accepted(person, 'bureau.agents.definitions.get', { id: 'keyed' });

      const answers: Record<string, string> = {};
      const asked = await during(world, async () => {
        const ways = {
          create: ['agents.definitions.create', { id: 'new', definition: definitionOn('plan') }],
          try: ['agents.try', { definition: definitionOn('plan'), message: 'go' }],
          repoint: [
            'agents.definitions.update',
            { id: 'keyed', expectedHash: keyed.hash, definition: definitionOn('plan') },
          ],
        } as const;
        for (const [way, [method, params]] of Object.entries(ways)) {
          const { error } = await world.operation(person, `bureau.${method}`, params);
          answers[way] = String(error?.data?.['weftCode']);
        }
        const again = await world.operation(person, 'bureau.contexts.fork', {
          ...fork,
          commandId: 'fork-after-grant',
        });
        // Their own chat is theirs to copy; what they may not do is run anything in the copy.
        expect(again.error).toBeUndefined();
        for (const [way, agent, thread] of [
          ['run', 'planned', 'own-chat'],
          ['fork', 'planned', again.result.contextId],
          ['delegate', 'lead', 'lead-chat'],
        ] as const) {
          const { text } = await world.chat(person, agent, thread);
          answers[way] = String(/"type":"(RUN_ERROR|RUN_FINISHED)"/u.exec(text)?.[1]);
        }
      });

      const written = person === 'bob' ? 'Forbidden' : 'Unprocessable';
      expect(answers).toEqual({
        create: written,
        try: written,
        repoint: written,
        run: 'RUN_ERROR',
        fork: 'RUN_ERROR',
        delegate: 'RUN_ERROR',
      });
      expect(asked).toEqual(NONE);
    },
  );
});

describe('a payer that goes away while a run is on it', () => {
  /** Has an agent ask its payer once, takes the payer away before it answers, and lets it answer. */
  async function interrupted(world: World, person: Person, payer: Payer, end: () => Promise<void>) {
    const made = await world.create('admin', 'asks', payer, {
      instructions: 'ASK, then answer.',
      tools: [LIST_TOOL],
      approvals: { [LIST_TOOL]: 'never' },
    });
    expect(made.error).toBeUndefined();
    const gate = Promise.withResolvers<void>();
    world.behavior[payer].gate = gate.promise;
    let text = '';
    const asked = await during(world, async () => {
      const chat = world.chat(person, 'asks', 'chat');
      await waitUntil(() => world.counts()[payer] === 1, { message: 'the first request' });
      await end();
      gate.resolve();
      ({ text } = await chat);
    });
    return { asked, text };
  }

  test('the control: such a run asks its payer twice', async () => {
    const world = await open();
    const { asked, text } = await interrupted(world, 'admin', 'key', async () => undefined);
    expect(asked).toEqual({ plan: 0, key: 2 });
    expect(text).toContain('answered');
  });

  test.each(PAYERS)('the %s: nothing more is asked of it or of the other', async (payer) => {
    const world = await open();
    const { asked, text } = await interrupted(world, 'admin', payer, () =>
      payer === 'plan' ? world.signOut() : world.changeKey('DELETE'),
    );
    expect(asked).toEqual(ONE[payer]);
    expect(text).not.toContain('answered');

    // Nor does the next message, or another payer's agent being there, move it.
    const beside = await world.create('admin', 'beside', other(payer));
    expect(beside.error).toBeUndefined();
    expect(await during(world, () => world.chat('admin', 'asks', 'next'))).toEqual(NONE);
  });

  test.each([
    { grant: 'kept', asks: 2 },
    { grant: 'ended', asks: 1 },
  ])(
    'a grant of the plan that is $grant: bob asks it $asks times, and never the key',
    async (row) => {
      const world = await open({ members: true });
      const endGrant = await grantPlan(world, 'bob');
      const { asked, text } = await interrupted(world, 'bob', 'plan', async () => {
        if (row.grant === 'ended') await endGrant();
      });

      expect(asked).toEqual({ plan: row.asks, key: 0 });
      expect(text.includes('answered')).toBe(row.grant === 'kept');
    },
  );
});

const DELEGATES = {
  tools: ['bureau:child-runs-dispatch', 'bureau:child-runs-wait'],
  approvals: { 'bureau:child-runs-dispatch': 'never' },
};

describe('a parent and a child on different payers', () => {
  test.each(PAYERS)('each asks its own, for a parent on the %s', async (payer) => {
    const world = await open();
    const child = await world.create('admin', 'worker', other(payer));
    expect(child.error).toBeUndefined();
    const parent = await world.create('admin', 'lead', payer, {
      instructions: 'LEAD worker',
      children: ['worker'],
      ...DELEGATES,
    });
    expect(parent.error).toBeUndefined();

    let text = '';
    const asked = await during(world, async () => {
      ({ text } = await world.chat('admin', 'lead', 'chat'));
    });

    expect(text).toContain('"led"');
    expect(asked).toEqual(payer === 'key' ? { plan: 1, key: 3 } : { plan: 3, key: 1 });
  });

  test.each(PAYERS)(
    'asks the plan nothing for a person without it, for a parent on the %s',
    async (payer) => {
      const world = await open({ members: true });
      const child = await world.create('admin', 'worker', other(payer));
      expect(child.error).toBeUndefined();
      const parent = await world.create('admin', 'lead', payer, {
        instructions: 'LEAD worker',
        children: ['worker'],
        ...DELEGATES,
      });
      expect(parent.error).toBeUndefined();

      await answersOnTheKey(world, 'bob');

      let text = '';
      const asked = await during(world, async () => {
        ({ text } = await world.chat('bob', 'lead', 'chat'));
      });

      // To bob the parent names an agent that is not there, so it does not start at all.
      expect(asked).toEqual(NONE);
      expect(text).toContain('RUN_ERROR');
    },
  );
});

test('no key, token or account address is in what an agent, a run or the trail records', async () => {
  const world = await open();
  for (const payer of PAYERS) {
    const created = await world.create('admin', `on-${payer}`, payer);
    expect(created.error).toBeUndefined();
    await world.chat('admin', `on-${payer}`, `chat-${payer}`);
  }
  const answers: unknown[] = [
    await world.accepted('admin', 'bureau.agents.definitions.list'),
    await world.accepted('admin', 'bureau.audit.query'),
    await world.accepted('admin', 'bureau.tasks.list'),
  ];
  for (const payer of PAYERS) {
    const id = `on-${payer}`;
    for (const method of ['definitions.get', 'definitions.revisions', 'versions.list'])
      answers.push(await world.accepted('admin', `bureau.agents.${method}`, { id }));
  }
  // The control: the host does hold the account's address, and says it where the account is shown.
  const { text: account } = await world.request('admin', 'GET', '/host/chatgpt');
  expect(account).toContain('@example.test');
  const tokens = [...world.asked.plan, ...world.asked.key].map(({ authorization }) =>
    (authorization ?? '').replace('Bearer ', ''),
  );
  await world.stop();
  const files = await filesOf(world.home);
  const stored = Buffer.concat([...files.values()]);

  const secrets = [...new Set([API_KEY, ...tokens, ...world.issuer.issuedTokens])];
  expect(tokens.every((token) => token.length > 8)).toBe(true);
  expect(secrets.length).toBeGreaterThan(2);
  // The scan reads the records it is about: the agents' files, their snapshots and references.
  expect([...files.keys()].filter((path) => path.startsWith('agents/'))).toHaveLength(2);
  for (const record of [
    'bureau-agent-snapshot:v1:',
    'bureau-agent-run:v1:',
    `"resolvedModel":"chatgpt/${MODEL}"`,
    `"resolvedModel":"openai/${MODEL}"`,
  ])
    expect(stored.includes(record), record).toBe(true);
  const said = JSON.stringify(answers);
  for (const [index, secret] of [...secrets, '@example.test'].entries()) {
    expect(said.includes(secret), `an answer holds value ${index}`).toBe(false);
    expect(stored.includes(secret), `a file holds value ${index}`).toBe(false);
  }
});
