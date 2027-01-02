/**
 * COR-3670: agent files that name a paired Worker, at a real host with members. The Worker is Weft's
 * own client, connected as a test says, and each call it is given counts as paid for. The host has
 * an OpenAI key of its own for the same model, whose requests are counted too.
 */
import { quietFor, waitUntil } from '@lostgradient/testing/wait-until';
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test';

import {
  agentWorld,
  fileOfLead,
  fileOnWorker,
  MODEL,
  NOWHERE,
  onHost,
  onWorker,
  type AgentWorld,
  type Answered,
} from './worker-agent.test-support.ts';
import { loseStanding, peer, type Peer } from './worker-enrollment.test-support.ts';
import { completed, modelWorker } from './worker-model-step.test-support.ts';
import { pairedPeer } from './worker-presence.test-support.ts';

const NOT_PAIRED = "This Worker isn't paired.";
const NOT_OFFERED = "This Worker doesn't offer that model on that connection.";
const UNSAVED =
  'This host has several people, so this file has to be saved in Interborough by the person who paired the Worker.';
const waits = (message: string) => `needs-setup: ${message}`;
const refusal = (reason: string, message: string) => ({
  message,
  data: { weftCode: 'Unprocessable', reason },
});

const cleanups: (() => unknown)[] = [];
let world: AgentWorld;
let made = 0;
const fresh = (name: string) => `${name}-${++made}`;

/** The host with one person, and the one with members. Each `describe` says which it uses. */
const worlds: { solo?: AgentWorld; shared?: AgentWorld; bare?: AgentWorld } = {};
const uses = (which: 'solo' | 'shared') =>
  beforeAll(() => {
    world = worlds[which]!;
  });

beforeAll(async () => {
  worlds.solo = await agentWorld({ solo: true });
  worlds.shared = await agentWorld();
});
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) await cleanup();
  world.hostAsked.length = 0;
});
afterAll(async () => {
  await worlds.solo?.dispose();
  await worlds.shared?.dispose();
  await worlds.bare?.dispose();
});

const pair = (actor = world.me, label = 'Studio desktop') => pairedPeer(world, actor, label);

/** Connects the Worker, offering {@link MODEL} unless told otherwise, until the test ends. */
async function connect(own: Peer, options: Parameters<typeof modelWorker>[3] = {}) {
  const held = await modelWorker(world, own, undefined, { models: [MODEL], ...options });
  cleanups.push(() => held.worker[Symbol.dispose]());
  return {
    calls: held.calls,
    /** Its program stops, and the host has seen it go. */
    async leave(): Promise<void> {
      await held.worker.disconnect();
      await waitUntil(async () => (await stateOf(own)) === 'offline', {
        message: 'the Worker to read offline',
      });
    },
  };
}

async function stateOf(own: Peer) {
  const workers = await world.list(world.me);
  return workers.find(({ installationId }) => installationId === own.installationId)?.presence
    ?.state;
}

const start = (agent: string) =>
  world.host().bureau.tasks.start(agent, 'Hello?', { principal: world.owner });
const statusOf = async (taskId: string) => {
  const task = await world.host().bureau.tasks.get(taskId);
  return task?.status;
};
/** Every run of `agent` that was stored for whoever paired the Workers. */
async function runsOf(agent: string) {
  const { tasks } = world.host().bureau;
  const page = await tasks.list({ principal: world.owner, limit: 100 });
  return JSON.stringify(page).split(`"agentName":"${agent}"`).slice(1);
}
/** Whether a direct start is refused before any run exists. */
const startIsRefused = (agent: string) =>
  start(agent).then(
    () => false,
    () => true,
  );

async function accepted(asking: Promise<Answered>): Promise<any> {
  const { result, error } = await asking;
  expect(error).toBeUndefined();
  return result;
}

describe('the standing of an agent (AC4)', () => {
  uses('solo');

  test('follows its Worker with no restart and no change to its file', async () => {
    const own = await pair();
    const agent = fresh('agent');
    const file = fileOnWorker(own.installationId);
    await world.put(agent, file);

    // Never connected: it is ready, and a run waits for the Worker.
    expect(await world.standing(agent)).toBe('ready');
    const waiting = await start(agent);
    await quietFor(200);
    expect(await statusOf(waiting.id)).toBe('working');

    let worker = await connect(own);
    expect(await waiting.result()).toMatchObject({ content: 'Four.' });
    expect(worker.calls).toHaveLength(1);
    expect(await world.standing(agent)).toBe('ready');
    world.drain(own);
    expect(await world.standing(agent)).toBe('ready');
    world.drain(own, 'resume');
    await worker.leave();
    expect(await world.standing(agent)).toBe('ready');

    // The connection, the payer and the model are each checked once it is connected.
    for (const offer of [{ models: ['another'] }, { billing: 'plan' as const }]) {
      worker = await connect(own, offer);
      expect(await world.standing(agent)).toBe(waits(NOT_OFFERED));
      expect(await startIsRefused(agent)).toBe(true);
      expect(worker.calls).toEqual([]);
      await worker.leave();
      expect(await world.standing(agent)).toBe('ready');
    }
    await world.put(agent, file.replace('worker/openai/', 'worker/openrouter/'));
    worker = await connect(own);
    expect(await world.standing(agent)).toBe(waits(NOT_OFFERED));
    await world.put(agent, file);
    expect(await world.standing(agent)).toBe('ready');

    // Removed, and the listing says so without anyone asking for the agent.
    await world.revoke(own.installationId, world.me);
    await waitUntil(
      () =>
        world
          .host()
          .bureau.agents.list()
          .find(({ id }) => id === agent)?.problem?.message === NOT_PAIRED,
      { message: 'the agent to read as not paired' },
    );
    expect(await world.standing(agent)).toBe(waits(NOT_PAIRED));
    expect(await startIsRefused(agent)).toBe(true);
    expect(worker.calls).toEqual([]);
    expect(await world.bytes(agent)).toBe(file);
    expect(world.hostAsked).toEqual([]);
  });

  test('is not paired for a Worker that never existed, or whose setup never finished', async () => {
    const { code, scopeId } = await world.code(world.me);
    const unfinished = peer(world, scopeId);
    await unfinished.start(code);
    for (const installation of [NOWHERE, unfinished.installationId]) {
      const agent = fresh('agent');
      await world.put(agent, fileOnWorker(installation));
      expect(await world.standing(agent)).toBe(waits(NOT_PAIRED));
      expect(await startIsRefused(agent)).toBe(true);
    }
  });

  test('is invalid with a forbidden setting, naming the key', async () => {
    const own = await pair();
    const agent = fresh('agent');
    await world.put(
      agent,
      fileOnWorker(own.installationId).replace('\n---\nAnswer', '\neffort: high\n---\nAnswer'),
    );
    expect(await world.read(agent)).toMatchObject({
      problem: { code: 'invalid-frontmatter', issues: [{ path: 'effort' }] },
    });
    expect(await startIsRefused(agent)).toBe(true);
  });

  test('refuses another model in a chat, and an effort is never sent to the Worker', async () => {
    const own = await pair();
    const worker = await connect(own);
    const agent = fresh('agent');
    await world.put(agent, fileOnWorker(own.installationId));
    const contextId = fresh('chat');
    expect(await world.chat(world.me, agent, contextId)).toContain('Four.');

    for (const override of [
      { provider: 'openai', model: MODEL },
      { provider: 'worker', model: `openai/${MODEL}` },
    ]) {
      const { error, result } = await world.call(world.me, 'bureau.contexts.steer', {
        contextId,
        commandId: fresh('switch'),
        override,
      });
      expect(error).toBeUndefined();
      expect(result.outcome, override.provider).toBe('rejected');
    }
    expect(await world.chat(world.me, agent, contextId)).toContain('Four.');
    expect(worker.calls).toHaveLength(2);
    expect(world.hostAsked).toEqual([]);
  });

  test('is the same in a chat gone on with, in its fork and below a parent', async () => {
    const own = await pair();
    const worker = await connect(own);
    const agent = fresh('agent');
    await world.put(agent, fileOnWorker(own.installationId));
    const lead = fresh('lead');
    await world.put(lead, fileOfLead(agent));
    const contextId = fresh('chat');
    const answered = await world.chat(world.me, agent, contextId);
    const { contextId: forked } = await accepted(
      world.call(world.me, 'bureau.contexts.fork', {
        contextId,
        throughMessageId: /"messageId":"([^"]+)"/u.exec(answered)![1]!,
        commandId: fresh('fork'),
      }),
    );
    expect(await world.chat(world.me, agent, contextId)).toContain('Four.');
    expect(await world.chat(world.me, agent, forked)).toContain('Four.');
    expect(await world.chat(world.me, lead, fresh('chat'))).toMatch(/led: .*Four\./u);
    expect(worker.calls).toHaveLength(4);

    // Once the Worker is removed, each of them stops, and nothing else answers.
    await world.revoke(own.installationId, world.me);
    expect(await world.standing(agent)).toBe(waits(NOT_PAIRED));
    for (const [name, thread] of [
      [agent, contextId],
      [agent, forked],
      [lead, fresh('chat')],
    ] as const)
      expect(await world.chat(world.me, name, thread), name).not.toContain('Four.');
    expect(worker.calls).toHaveLength(4);
    expect(world.hostAsked).toEqual([]);
  });

  test('is what an unsaved agent is tried by, and its answer is the Worker’s', async () => {
    const own = await pair();
    const worker = await connect(own);
    const { taskId } = await accepted(world.try(world.me, onWorker(own.installationId)));
    const run = await world.host().bureau.tasks.wait(taskId);
    expect(run?.result).toMatchObject({ content: 'Four.' });
    expect(worker.calls).toHaveLength(1);
    expect(world.hostAsked).toEqual([]);
  });
});

/** Every write that chooses `definition`, each over an agent that does not choose it yet. */
async function writes(actor: string, installation: string, changes: object = {}) {
  const definition = onWorker(installation, changes);
  // A file whose second version is on the host, and whose first one chose the Worker.
  const kept = fresh('kept');
  await world.put(kept, fileOnWorker(installation));
  await world.put(
    kept,
    fileOnWorker(installation).replace(/model: .*\nworker:\n.*\n.*\n/u, `model: openai/${MODEL}\n`),
  );
  const shipped = fresh('shipped');
  await world.ship(shipped, fileOnWorker(installation));
  const before = await world.bytes(kept);
  const created = fresh('created');
  const answers: Record<string, Answered> = {
    create: await world.create(actor, created, definition),
    duplicate: await world.call(actor, 'bureau.agents.definitions.duplicate', {
      id: `shipper:${shipped}`,
    }),
    try: await world.try(actor, definition),
    update: await world.update(actor, kept, definition),
  };
  const updated = await world.bytes(kept);
  // Only a refused update leaves the restore something to change.
  if (updated === before) answers['restore'] = await world.restore(actor, kept, 1);
  return {
    answers,
    /** What the refused writes would have written. */
    written: [
      await world.bytes(created),
      await world.bytes(shipped),
      (await world.bytes(kept)) === before ? undefined : 'changed',
    ].filter((bytes) => bytes !== undefined),
  };
}

describe('a write that chooses a Worker (AC5)', () => {
  uses('shared');

  test.each(['nowhere', 'somebody else’s', 'removed'])(
    'is refused as not paired when it is %s',
    async (which) => {
      let installation = NOWHERE;
      if (which !== 'nowhere') {
        const own = await pair(which === 'removed' ? 'admin' : 'other-admin');
        if (which === 'removed') await world.revoke(own.installationId);
        else await connect(own);
        installation = own.installationId;
      }
      const { answers, written } = await writes('admin', installation);
      expect(Object.keys(answers)).toHaveLength(5);
      for (const [way, { error }] of Object.entries(answers))
        expect(error, way).toMatchObject(refusal('worker-not-paired', NOT_PAIRED));
      expect(written).toEqual([]);
    },
  );

  test.each([{ models: ['another'] }, { billing: 'plan' as const }])(
    'is refused as not offered when the connected Worker offers %p',
    async (offer) => {
      const own = await pair();
      const worker = await connect(own, offer);
      const { answers, written } = await writes('admin', own.installationId);
      expect(Object.keys(answers)).toHaveLength(5);
      for (const [way, { error }] of Object.entries(answers))
        expect(error, way).toMatchObject(refusal('worker-choice-not-offered', NOT_OFFERED));
      expect(written).toEqual([]);
      expect(worker.calls).toEqual([]);
    },
  );

  test.each(['offered', 'draining', 'offline', 'never connected'])(
    'is saved when the Worker is %s',
    async (which) => {
      const own = await pair();
      if (which === 'offered') await connect(own);
      if (which === 'draining' || which === 'offline') {
        // It last announced another model, which refuses nothing while it takes no work.
        const worker = await connect(own, { models: ['another'] });
        if (which === 'draining') world.drain(own);
        else await worker.leave();
      }
      const { answers } = await writes('admin', own.installationId);
      for (const [way, { error }] of Object.entries(answers)) expect(error, way).toBeUndefined();
      const { taskId } = answers['try']!.result;
      // Whoever tries an agent wrote it, so their own Worker runs it.
      if (which === 'offered')
        expect(await world.host().bureau.tasks.wait(taskId)).toMatchObject({
          result: { content: 'Four.' },
        });
      else await world.call('admin', 'bureau.tasks.cancel', { taskId });
      expect(world.hostAsked).toEqual([]);
    },
  );

  test('that leaves the choice as it is, is saved with the Worker gone', async () => {
    const own = await pair();
    const agent = fresh('agent');
    await accepted(world.create('admin', agent, onWorker(own.installationId)));
    await accepted(
      world.update('admin', agent, onWorker(own.installationId, { description: 'Two' })),
    );
    await world.revoke(own.installationId);
    await accepted(
      world.update('admin', agent, onWorker(own.installationId, { description: 'Three' })),
    );
    await accepted(world.restore('admin', agent, 1));
    // Also by a key, which may choose none.
    await accepted(
      world.update('key:admin', agent, onWorker(own.installationId, { description: 'Four' })),
    );
    expect(await world.standing(agent)).toBe(waits(NOT_PAIRED));
    const before = await world.bytes(agent);
    const { error } = await world.update(
      'admin',
      agent,
      onWorker(own.installationId, { model: 'worker/openai/another' }),
    );
    expect(error).toMatchObject(refusal('worker-not-paired', NOT_PAIRED));
    expect(await world.bytes(agent)).toBe(before);
  });
});

describe('an agent whose Worker can’t take it, beside one that could (AC7)', () => {
  uses('shared');

  test.each(['removed', 'offline', 'offers only the other payer'])(
    'is given to nobody when it is %s',
    async (which) => {
      const named = await pair();
      const agent = fresh('agent');
      await accepted(world.create('admin', agent, onWorker(named.installationId)));
      const contextId = fresh('chat');
      const first = await connect(named);
      expect(await world.chat('admin', agent, contextId)).toContain('Four.');
      expect(first.calls).toHaveLength(1);
      await first.leave();
      // The same name, connection, payer and model, and free.
      const other = await connect(await pair());
      let again: typeof other | undefined;
      if (which === 'removed') await world.revoke(named.installationId);
      if (which.startsWith('offers')) again = await connect(named, { billing: 'plan' });

      if (which === 'offline') {
        const task = await start(agent);
        await quietFor(500);
        expect(await statusOf(task.id)).toBe('working');
        await accepted(world.call('admin', 'bureau.tasks.cancel', { taskId: task.id }));
      } else {
        expect(await world.standing(agent)).toBe(
          waits(which === 'removed' ? NOT_PAIRED : NOT_OFFERED),
        );
        expect(await startIsRefused(agent)).toBe(true);
        expect(await world.chat('admin', agent, contextId)).not.toContain('Four.');
      }
      expect(other.calls).toEqual([]);
      expect(again?.calls ?? []).toEqual([]);
      expect(world.hostAsked).toEqual([]);
    },
  );

  test('while the host’s own key does answer an agent on it (the control)', async () => {
    const agent = fresh('agent');
    await accepted(world.create('admin', agent, onHost()));
    expect(await world.chat('admin', agent, fresh('chat'))).toContain('from the host');
    expect(world.hostAsked).toHaveLength(1);
  });
});

/** An answer without what differs between any two agents, runs and moments. */
function comparable(answer: unknown): string {
  return JSON.stringify(answer)
    .replaceAll(/[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}/gu, 'ID')
    .replaceAll(/[0-9a-f]{64}/gu, 'HASH')
    .replaceAll(/\b(filed|control)\b/gu, 'AGENT')
    .replaceAll(/\d{4}-\d\d-\d\dT[\d:.]+Z/gu, 'TIME')
    .replaceAll(/[a-z]+-\d+(?=\W)/gu, 'MADE')
    .replaceAll(
      /(?:timestamp|startedAt|createdAt|updatedAt|updatedAtMs|createdAtMs|durationMs)\\*":\d+/gu,
      'TIME',
    );
}

describe('an agent on somebody else’s Worker (AC8)', () => {
  // Definition reads and writes inspect the host's catalog. Keep unrelated agents out of it.
  let comparisonHost: AgentWorld;
  beforeAll(async () => {
    comparisonHost = await agentWorld();
    world = comparisonHost;
  });
  afterAll(async () => {
    await comparisonHost?.dispose();
  });

  /** The file of an agent whose only child is `child`, which the host's own key runs. */
  const parentOf = (child: string) =>
    `---\nname: Parent\nmodel: openai/${MODEL}\nchildren: [${child}]\n---\nLead.\n`;
  /** Chats that `actor` had with each agent before it named a Worker. */
  const chats = new Map<string, { contextId: string; throughMessageId: string }>();

  /** Everything `actor` can ask about `agent` and `installation`, and the whole of each answer. */
  async function asked(
    actor: string,
    agent: string,
    installation: string,
    plainId: string,
    holderId: string,
  ) {
    const answers: Record<string, unknown> = {};
    const chat = chats.get(`${actor} ${agent}`)!;
    const definition = onWorker(installation);
    // Read a single state before any of the attempted writes. The writes stay ordered.
    const [plain, holder, get, revisions, versions, parent, models] = await Promise.all([
      world.read(plainId),
      world.read(holderId),
      world.call(actor, 'bureau.agents.definitions.get', { id: agent }),
      world.call(actor, 'bureau.agents.definitions.revisions', { id: agent }),
      world.call(actor, 'bureau.agents.versions.list', { id: agent }),
      world.call(actor, 'bureau.agents.definitions.get', { id: `parent-${agent}` }),
      world.call(actor, 'bureau.agents.models', { agentName: agent }),
    ]);
    Object.assign(answers, { get, revisions, versions, 'parent’s get': parent, models });
    const calls: Record<string, [string, object]> = {
      create: ['bureau.agents.definitions.create', { id: fresh('new'), definition }],
      'create with it as a child': [
        'bureau.agents.definitions.update',
        { id: holderId, expectedHash: holder.hash, definition: onHost({ children: [agent] }) },
      ],
      repoint: [
        'bureau.agents.definitions.update',
        { id: plainId, expectedHash: plain.hash, definition },
      ],
      try: ['bureau.agents.try', { definition, message: 'go' }],
      duplicate: ['bureau.agents.definitions.duplicate', { id: `shipper:shipped-${agent}` }],
      schedule: ['bureau.schedules.create', { agentName: agent, spec: '1d', input: 'Go.' }],
      window: ['bureau.contexts.window', { contextId: chat.contextId }],
      steer: [
        'bureau.contexts.steer',
        {
          contextId: chat.contextId,
          commandId: fresh('steer'),
          override: { provider: 'openai', model: MODEL },
        },
      ],
    };
    for (const [way, [method, parameters]] of Object.entries(calls))
      answers[way] = await world.call(actor, method, parameters);
    const listed = await world.call(actor, 'bureau.agents.definitions.list');
    answers['list'] = listed.result?.agents.filter(({ id }: { id: string }) =>
      [agent, `parent-${agent}`].includes(id),
    );
    answers['catalog'] = JSON.stringify(await world.call(actor, 'bureau.agents.list')).includes(
      `"${agent}"`,
    );
    answers['chat'] = await world.chat(actor, agent, fresh('chat'));
    answers['the old chat'] = await world.chat(actor, agent, chat.contextId);
    answers['delegation'] = await world.chat(actor, `parent-${agent}`, fresh('chat'));
    const fork = await world.call(actor, 'bureau.contexts.fork', {
      ...chat,
      commandId: fresh('fork'),
    });
    answers['fork'] = fork;
    answers['the fork'] = await world.chat(actor, agent, fork.result?.contextId ?? fresh('none'));
    return Object.fromEntries(
      Object.entries(answers).map(([way, answer]) => [way, comparable(answer ?? null)]),
    );
  }

  test.each(['other-admin', 'bob', 'key:other-admin'])(
    '%s cannot distinguish a Worker they did not pair from no installation in any state',
    async (actor) => {
      const prefix = fresh('case');
      const filed = `${prefix}-filed`;
      const control = `${prefix}-control`;
      const holderId = `${prefix}-holder`;
      const plainId = `${prefix}-plain`;
      const own = await pair();
      const { installationId } = own;
      for (const id of [plainId, holderId]) await accepted(world.create('admin', id, onHost()));
      const agents = [filed, control];
      for (const agent of agents) {
        await world.put(agent, `---\nname: Agent\nmodel: openai/${MODEL}\n---\nAnswer.\n`);
        await world.put(`parent-${agent}`, parentOf(agent));
      }
      // Both chats must have a reply from the host before either agent moves to a Worker.
      const replies = await Promise.all(
        agents.map(async (agent) => {
          const contextId = fresh('chat');
          const text = await world.chat(actor, agent, contextId);
          return { agent, contextId, text };
        }),
      );
      for (const { agent, contextId, text } of replies) {
        expect(text).toContain('from the host');
        const throughMessageId = /"messageId":"([^"]+)"/u.exec(text)![1]!;
        chats.set(`${actor} ${agent}`, { contextId, throughMessageId });
        const file = fileOnWorker(agent === filed ? installationId : NOWHERE);
        await world.put(agent, file);
        // Saved as it is, so that whoever paired the Worker is its author.
        const choice = onWorker(agent === filed ? installationId : NOWHERE);
        await accepted(world.update('admin', agent, choice));
        expect(await world.bytes(agent)).toBe(file);
        await world.ship(`shipped-${agent}`, file);
      }
      world.hostAsked.length = 0;
      const plain = await world.bytes(plainId);

      const calls: unknown[][] = [];
      const compare = async (state: string) => {
        const theirs = await asked(actor, filed, installationId, plainId, holderId);
        const none = await asked(actor, control, NOWHERE, plainId, holderId);
        for (const way of Object.keys(none))
          expect(theirs[way], `${state}, ${actor}, ${way}`).toBe(none[way]);
        expect(JSON.stringify(theirs)).not.toContain('Studio desktop');
        if (actor === 'other-admin') {
          for (const way of ['create', 'repoint', 'try', 'duplicate'])
            expect(theirs[way], way).toContain('worker-not-paired');
          for (const way of ['chat', 'the old chat', 'the fork', 'delegation'])
            expect(theirs[way], way).toContain('THREAD_NOT_FOUND');
        }
        expect(await world.bytes(plainId)).toBe(plain);
      };
      await compare('never connected');
      let worker = await connect(own);
      calls.push(worker.calls);
      // The control: whoever paired it does tell the two apart.
      expect(await world.standing(filed)).toBe('ready');
      expect(await world.standing(control)).toBe(waits(NOT_PAIRED));
      await compare('offered');
      await worker.leave();
      await compare('offline');
      worker = await connect(own, { models: ['another'] });
      calls.push(worker.calls);
      await compare('not offered');
      await world.revoke(installationId);
      await compare('removed');

      expect(calls).toEqual([[], []]);
      expect(world.hostAsked).toEqual([]);
    },
  );

  test('can’t be chosen by an API key of whoever paired it', async () => {
    const own = await pair();
    await connect(own);
    const { answers, written } = await writes('key:admin', own.installationId);
    for (const [way, { error }] of Object.entries(answers))
      expect(error, way).toMatchObject(refusal('worker-not-paired', NOT_PAIRED));
    expect(written).toEqual([]);
  });
});

describe('interborough.workers.choices (AC9)', () => {
  uses('shared');

  const choices = (actor: string) => world.call(actor, 'interborough.workers.choices');

  test('answers the caller’s own Workers in each state, and nothing else about them', async () => {
    const theirs = await pair('admin', 'Not mine');
    await connect(theirs);
    const label = (name: string) => `Choice ${name}`;
    const workers = {
      connected: await pair('other-admin', label('connected')),
      draining: await pair('other-admin', label('draining')),
      offline: await pair('other-admin', label('offline')),
      'never-connected': await pair('other-admin', label('never-connected')),
      removed: await pair('other-admin', label('removed')),
    };
    await connect(workers.connected, { billing: 'plan' });
    await connect(workers.draining);
    world.drain(workers.draining);
    const leaving = await connect(workers.offline);
    await leaving.leave();
    await world.revoke(workers.removed.installationId);
    const { code, scopeId } = await world.code('other-admin', label('unfinished'));
    await peer(world, scopeId).start(code);

    const connection = (billing: string) => ({
      id: 'openai',
      provider: 'openai',
      billing,
      models: [MODEL],
    });
    const { workers: served } = await accepted(choices('other-admin'));
    const mine = served.filter((worker: { label: string }) => worker.label.startsWith('Choice '));
    const byLabel = (a: { label: string }, b: { label: string }) => a.label.localeCompare(b.label);
    expect(mine.toSorted(byLabel)).toEqual(
      (
        [
          ['connected', [connection('plan')]],
          ['draining', [connection('api-key')]],
          ['never-connected', []],
          ['offline', [connection('api-key')]],
        ] as const
      ).map(([state, connections]) => ({
        installationId: workers[state].installationId,
        label: label(state),
        state,
        connections,
      })),
    );
    // Nobody else's is there: not the one paired by another administrator either.
    expect(JSON.stringify(served)).not.toContain(theirs.installationId);
    expect(JSON.stringify(served)).not.toContain('team:');
  });

  test('refuses whoever may not edit agents, and offers an API key none', async () => {
    await connect(await pair());
    for (const actor of ['bob', 'key:robot', 'key:a-stranger'])
      expect(await choices(actor), actor).toMatchObject({ error: { data: { httpStatus: 403 } } });
    expect(await accepted(choices('key:admin'))).toEqual({ workers: [] });
    expect(await accepted(choices('admin'))).not.toEqual({ workers: [] });
  });
});

describe('a file on a host with members that whoever paired the Worker didn’t save', () => {
  uses('shared');

  const needsSave = waits(UNSAVED);
  const failureOf = (asking: Promise<Answered>) => asking.then(({ error }) => error?.message);

  /** Everything set up on `agent` while it runs, and each way of starting it from there. */
  async function setUp(agent: string) {
    const me = world.me;
    const contextId = fresh('chat');
    const chatted = await world.chat(me, agent, contextId);
    expect(chatted).toContain('Four.');
    const messageId = /"messageId":"([^"]+)"/u.exec(chatted)![1]!;
    const lead = fresh('lead');
    await world.put(lead, fileOfLead(agent));
    const { id: scheduleId } = await accepted(
      world.call(me, 'bureau.schedules.create', { agentName: agent, spec: '1d', input: 'Go.' }),
    );
    const other = fresh('host');
    await accepted(world.create(me, other, onHost()));
    const { id: movable } = await accepted(
      world.call(me, 'bureau.schedules.create', { agentName: other, spec: '1d', input: 'Go.' }),
    );
    const workflow = fresh('workflow');
    await accepted(
      world.call(me, 'bureau.workflows.create', {
        id: workflow,
        definition: {
          title: 'Title',
          description: 'Description',
          trigger: { kind: 'manual' },
          steps: [
            {
              title: 'Step',
              kind: 'activity',
              handler: 'agent',
              input: { agent, message: 'hello' },
            },
          ],
        },
      }),
    );
    const { validators } = await accepted(world.call(me, 'bureau.validators.list'));
    const goal = () => ({
      agentName: agent,
      prompt: 'work',
      identity: { name: fresh('goal'), version: '1' },
      validator: { name: 'ok', version: validators[0].version },
      bounds: { maximumAttempts: 1, maximumTotalSteps: 3 },
    });
    /** What a run that is settled says went wrong. */
    const ended = async (taskId: string) =>
      JSON.stringify(await world.host().bureau.tasks.wait(taskId));

    return async (): Promise<Record<string, string | undefined>> => {
      const fork = await accepted(
        world.call(me, 'bureau.contexts.fork', {
          contextId,
          throughMessageId: messageId,
          commandId: fresh('fork'),
        }),
      );
      const started = await accepted(
        world.call(me, 'bureau.workflows.start', { id: workflow, input: null }),
      );
      let steps: any;
      await waitUntil(async () => {
        steps = await accepted(
          world.call(me, 'bureau.workflows.runs.get', { runId: started.runId }),
        );
        return steps.status !== 'running';
      });
      const fired = await accepted(world.call(me, 'bureau.schedules.runnow', { scheduleId }));
      return {
        task: await start(agent).then(
          () => undefined,
          (error: Error) => error.message,
        ),
        chat: await world.chat(me, agent, fresh('chat')),
        'old chat': await world.chat(me, agent, contextId),
        fork: await world.chat(me, agent, fork.contextId),
        'answer again': JSON.stringify(
          await world.call(me, 'bureau.contexts.regenerate', {
            contextId,
            messageId,
            commandId: fresh('again'),
          }),
        ),
        delegation: await world.chat(me, lead, fresh('chat')),
        schedule: await failureOf(
          world.call(me, 'bureau.schedules.create', { agentName: agent, spec: '1d', input: 'Go.' }),
        ),
        'schedule moved to it': await failureOf(
          world.call(me, 'bureau.schedules.update', {
            scheduleId: movable,
            agentName: agent,
            spec: '1d',
          }),
        ),
        'fire of a schedule': await ended(fired.taskId),
        goal: await failureOf(world.call(me, 'bureau.goals.create', goal())),
        'workflow step': JSON.stringify(steps),
      };
    };
  }

  test('says so and starts nowhere, whatever was set up before a hand edited it', async () => {
    const own = await pair();
    const worker = await connect(own);
    const agent = fresh('agent');
    await accepted(world.create(world.me, agent, onWorker(own.installationId)));
    expect(await world.standing(agent)).toBe('ready');
    const ways = await setUp(agent);
    const before = worker.calls.length;

    const saved = (await world.bytes(agent))!;
    const edited = saved.replace('Answer.', 'Answer somebody else.');
    await world.put(agent, edited);
    expect(await world.standing(agent)).toBe(needsSave);
    for (const [way, answer] of Object.entries(await ways()))
      expect(answer, way).toContain(UNSAVED);
    expect(worker.calls).toHaveLength(before);
    expect(world.hostAsked).toEqual([]);

    // To anybody else it is an agent on no Worker at all.
    for (const actor of ['other-admin', 'bob']) {
      const { result } = await world.call(actor, 'bureau.agents.definitions.get', { id: agent });
      expect(JSON.stringify(result ?? null), actor).not.toContain(UNSAVED);
      expect(await world.chat(actor, agent, fresh('chat')), actor).not.toContain(UNSAVED);
    }

    // A save that doesn't say the text was shown to her leaves it waiting.
    const { definition, hash } = await world.read(agent);
    for (const asked of [{}, { shownHash: 'a'.repeat(64) }]) {
      await accepted(
        world.call(world.me, 'bureau.agents.definitions.update', {
          id: agent,
          expectedHash: hash,
          definition,
          ...asked,
        }),
      );
      expect(await world.standing(agent)).toBe(needsSave);
    }
    await accepted(
      world.call('key:admin', 'bureau.agents.definitions.update', {
        id: agent,
        expectedHash: hash,
        definition,
        shownHash: hash,
      }),
    );
    expect(await world.standing(agent)).toBe(needsSave);
    // Her own save of it as it stands makes the words hers, and it runs.
    await accepted(world.update(world.me, agent, definition));
    expect(await world.bytes(agent)).toBe(edited);
    expect(await world.standing(agent)).toBe('ready');
    expect(await world.chat(world.me, agent, fresh('chat'))).toContain('Four.');
    expect(worker.calls).toHaveLength(before + 1);
  });

  test('and starts nowhere once whoever paired the Worker is no administrator', async () => {
    const own = await pair();
    const worker = await connect(own);
    const agent = fresh('agent');
    await accepted(world.create(world.me, agent, onWorker(own.installationId)));
    const ways = await setUp(agent);
    const before = worker.calls.length;
    const runs = await runsOf(agent);

    const back = loseStanding(world, 'demoted');
    try {
      // No page was read in between: the start itself asks.
      expect(await start(agent).catch(String)).toContain(NOT_PAIRED);
      expect(await world.standing(agent)).toBe(waits(NOT_PAIRED));
      for (const [way, answer] of Object.entries(await ways()))
        expect(answer, way).toMatch(
          // Only an administrator sets work up, whatever it runs on.
          /^(?:schedule|goal)/u.test(way)
            ? new RegExp(`Workspace administration required|${NOT_PAIRED}`, 'u')
            : NOT_PAIRED,
        );
    } finally {
      back();
    }
    expect(worker.calls).toHaveLength(before);
    expect(world.hostAsked).toEqual([]);
    // The fire of a schedule is a run from the moment it is due. No other way left one.
    expect(await runsOf(agent)).toHaveLength(runs.length + 1);
    expect(await world.standing(agent)).toBe('ready');
    expect(await start(agent).then((run) => run.result())).toBeDefined();
    expect(worker.calls).toHaveLength(before + 1);
  });

  test('and no run of it starts from what somebody else changed', async () => {
    const own = await pair();
    const worker = await connect(own);
    const agent = fresh('agent');
    const lead = fresh('lead');
    await accepted(world.create(world.me, agent, onWorker(own.installationId)));
    await accepted(
      world.create(world.me, lead, {
        name: 'Lead',
        model: 'script/lead',
        children: [agent],
        tools: ['bureau:child-runs-dispatch', 'bureau:child-runs-wait'],
        approvals: { 'bureau:child-runs-dispatch': 'never' },
        instructions: `Give the work to ${agent}.\n`,
      }),
    );
    const step = (name: string) => ({
      title: 'Step',
      kind: 'activity',
      handler: 'agent',
      input: { agent: name, message: 'hello' },
    });
    const definition = (name: string, description: string) => ({
      title: 'Title',
      description,
      trigger: { kind: 'manual' },
      steps: [step(name)],
    });
    for (const [name, answer] of [
      [agent, 'Four.'],
      [lead, 'led: Four.'],
    ] as const) {
      const workflow = fresh('workflow');
      const { hash } = await accepted(
        world.call(world.me, 'bureau.workflows.create', {
          id: workflow,
          definition: definition(name, 'Hers.'),
        }),
      );
      const ended = async () => {
        const { runId } = await accepted(
          world.call(world.me, 'bureau.workflows.start', { id: workflow, input: null }),
        );
        let run: any;
        await waitUntil(async () => {
          run = await accepted(world.call(world.me, 'bureau.workflows.runs.get', { runId }));
          return run.status !== 'running';
        });
        return JSON.stringify(run);
      };
      expect(await ended(), name).toContain(answer);
      const calls = worker.calls.length;
      const runs = await runsOf(agent);
      await accepted(
        world.call('other-admin', 'bureau.workflows.update', {
          id: workflow,
          expectedHash: hash,
          definition: definition(name, 'Theirs.'),
        }),
      );
      const refused = await ended();
      if (name === agent) expect(refused).toContain(NOT_PAIRED);
      else expect(refused).toContain('led: nothing');
      expect(worker.calls, name).toHaveLength(calls);
      expect(await runsOf(agent), name).toHaveLength(runs.length);
    }
    expect(world.hostAsked).toEqual([]);
  });

  test('and one that a hook starts is a key’s once a key wrote the hook, and runs for whoever wrote it', async () => {
    const own = await pair();
    const { calls } = await connect(own);
    const [agent, workflow] = [fresh('agent'), fresh('workflow')];
    await accepted(world.create(world.me, agent, onWorker(own.installationId)));
    await accepted(
      world.call(world.me, 'bureau.workflows.create', {
        id: workflow,
        definition: {
          title: 'Title',
          trigger: { kind: 'manual' },
          steps: [{ kind: 'activity', handler: 'agent', input: { agent, message: 'hello' } }],
        },
      }),
    );
    const action = { type: 'start-workflow', workflowId: workflow };
    /** A hook of `actor`'s own, which nobody else can change. */
    const hookOf = async (actor: string): Promise<string> => {
      const { id: hookId } = await accepted(
        world.call(actor, 'bureau.hooks.create', { action, events: ['run.settled'] }),
      );
      cleanups.push(() => world.call(actor, 'bureau.hooks.delete', { hookId }));
      return hookId;
    };
    // What her key starts itself runs on her Worker, so what it starts through a hook does too.
    expect(await world.chat('key:admin', agent, fresh('chat'))).toContain('Four.');
    expect(calls).toHaveLength(1);
    const hookId = await hookOf(world.me);
    /** The newest instance of the workflow, once a chat of `actor`'s has set one off. */
    const fired = async (actor: string, chatted: string) => {
      const newest = async () => {
        const page = await accepted(world.call(actor, 'bureau.workflows.runs.list', { workflow }));
        return page.runs[0];
      };
      const before = await newest();
      await world.chat(actor, chatted, fresh('chat'));
      let run: any;
      await waitUntil(async () => {
        run = await newest();
        return run !== undefined && run.id !== before?.id && run.status !== 'running';
      });
      const { bureau } = world.host();
      return {
        status: run.status as string,
        failure: run.failure as string | null,
        startedBy: await bureau.internals.runStarter(run.id),
        people: await bureau.contributorsOf(run.id),
      };
    };
    const hers = {
      status: 'completed',
      failure: null,
      people: { known: true, people: [world.owner] },
    };
    expect(await fired(world.me, agent)).toEqual({ ...hers, startedBy: undefined });
    expect(calls).toHaveLength(3);
    // Her own key: the instance is a key's from now on, and it is hers all the same.
    await accepted(
      world.call('key:admin', 'bureau.hooks.update', {
        hookId,
        action: { ...action, input: 'event' },
      }),
    );
    expect(await fired(world.me, agent)).toEqual({ ...hers, startedBy: 'api-key' });
    expect(calls).toHaveLength(5);
    // Somebody else's hook, which their chat with an ordinary agent sets off.
    const ordinary = fresh('ordinary');
    await accepted(world.create(world.me, ordinary, onHost()));
    await hookOf('other-admin');
    expect(await fired('other-admin', ordinary)).toEqual({
      status: 'failed',
      failure: `Agent "${agent}" is unavailable: ${NOT_PAIRED}`,
      startedBy: undefined,
      people: { known: true, people: [world.owner, 'team:other-admin'] },
    });
    expect(calls).toHaveLength(5);
    // That chat alone: the refused step was not answered here instead.
    expect(world.hostAsked).toHaveLength(1);
  });

  test('and a goal somebody else changed makes no further attempt', async () => {
    const own = await pair();
    const [asked, changed] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
    cleanups.push(changed.resolve);
    const { worker, calls } = await modelWorker(
      world,
      own,
      async () => {
        asked.resolve();
        await changed.promise;
        return completed('Not that.');
      },
      { models: [MODEL] },
    );
    cleanups.push(() => worker[Symbol.dispose]());
    const agent = fresh('agent');
    await accepted(world.create(world.me, agent, onWorker(own.installationId)));
    const { validators } = await accepted(world.call(world.me, 'bureau.validators.list'));
    const { goal } = await accepted(
      world.call(world.me, 'bureau.goals.create', {
        agentName: agent,
        prompt: 'work',
        identity: { name: fresh('goal'), version: '1' },
        validator: { name: 'ok', version: validators[0].version },
        bounds: { maximumAttempts: 2, maximumTotalSteps: 5 },
        retryPolicy: { retryOn: ['validator-fail-retryable'] },
      }),
    );
    await asked.promise;
    const { goalRunId } = goal;
    const read = () => accepted(world.call(world.me, 'bureau.goals.get', { goalRunId }));
    const { revision: expectedRevision } = await read();
    const update = { expectedRevision, prompt: 'Their work.', editedBy: 'team:other-admin' };
    expect(await world.host().bureau.goals.update(goalRunId, update)).toMatchObject({
      outcome: 'updated',
    });
    changed.resolve();
    let ended: any;
    await waitUntil(async () => {
      ended = await read();
      return ['succeeded', 'exhausted', 'failed', 'cancelled'].includes(ended.status);
    });
    expect(ended).toMatchObject({ status: 'failed', terminalReason: 'attempt-run-failed' });
    expect(ended.attempts).toHaveLength(1);
    expect(await runsOf(agent)).toHaveLength(1);
    expect(calls).toHaveLength(1);
  });

  test('is one written by hand, a plugin’s, or one somebody else saved', async () => {
    const own = await pair();
    const worker = await connect(own);
    const byHand = fresh('hand');
    await world.put(byHand, fileOnWorker(own.installationId));
    const shipped = fresh('shipped');
    await world.ship(shipped, fileOnWorker(own.installationId));
    const others = fresh('others');
    await accepted(world.create(world.me, others, onWorker(own.installationId)));
    // Another administrator may edit the file, and leaves its Worker as it is.
    await accepted(
      world.update(
        'other-admin',
        others,
        onWorker(own.installationId, { instructions: 'Theirs.\n' }),
      ),
    );
    for (const agent of [byHand, `shipper:${shipped}`, others]) {
      expect(await world.standing(agent), agent).toBe(needsSave);
      expect(await world.chat(world.me, agent, fresh('chat')), agent).toContain(UNSAVED);
    }
    expect(worker.calls).toEqual([]);

    // An API key of hers is nobody in particular, and what it saves stays nobody's.
    await world.update('key:admin', byHand, onWorker(own.installationId));
    expect(await world.standing(byHand)).toBe(needsSave);
    expect(await world.try('key:admin', onWorker(own.installationId))).toMatchObject({
      error: refusal('worker-not-paired', NOT_PAIRED),
    });
    // What the Worker itself can't do comes first: a save would not help.
    await world.revoke(own.installationId);
    expect(await world.standing(byHand)).toBe(waits(NOT_PAIRED));
    expect(worker.calls).toEqual([]);
  });

  test('is told to its owner’s MCP client as one on a Worker, and to nobody else’s at all', async () => {
    const own = await pair();
    await connect(own);
    const agent = fresh('agent');
    await accepted(world.create(world.me, agent, onWorker(own.installationId)));
    const ordinary = fresh('ordinary');
    await accepted(world.create(world.me, ordinary, onHost()));
    const listed = async (actor: string) => {
      const text = await world.callTool(actor, 'bureau.agents.list');
      const answer = JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1));
      const { agents } = answer.result.structuredContent;
      const named = (id: string) => agents.find(({ name }: { name: string }) => name === id);
      expect(named(ordinary)).toMatchObject({ kind: 'file' });
      expect(named(ordinary)).not.toHaveProperty('worker');
      return { text, entry: named(agent) };
    };

    const hers = await listed('key:admin');
    expect(hers.entry).toMatchObject({ kind: 'file', worker: true });
    // That it runs on one, and not which, whose, or who pays.
    expect(hers.text).not.toContain(own.installationId);
    expect(JSON.stringify(hers.entry)).not.toMatch(/billing|installation|api-key/);
    const theirs = await listed('key:other-admin');
    expect(theirs.entry).toBeUndefined();
    expect(theirs.text).not.toContain(agent);
  });

  test('tells no hook of anybody else that its Worker changed', async () => {
    const own = await pair();
    const address = (actor: string) => `https://hooks.example.com/${actor}`;
    for (const actor of [world.me, 'other-admin'])
      await accepted(
        world.call(actor, 'bureau.hooks.create', {
          name: `Files of ${actor}`,
          events: ['definitions.changed'],
          action: { type: 'webhook', url: address(actor) },
        }),
      );
    const agent = fresh('agent');
    const about = (id: string) =>
      world.hooked.filter(({ body }) => JSON.stringify(body).includes(`"${id}"`));
    await accepted(world.create(world.me, agent, onWorker(own.installationId)));
    await waitUntil(() => about(agent).length === 2, { message: 'the save to be told' });

    // It connects without the model, offers it again, and is removed.
    const without = await connect(own, { models: ['another'] });
    await waitUntil(async () => (await world.standing(agent)) === waits(NOT_OFFERED));
    await without.leave();
    await waitUntil(async () => (await world.standing(agent)) === 'ready');
    await world.revoke(own.installationId);
    expect(await world.standing(agent)).toBe(waits(NOT_PAIRED));
    // A later change of any file is told after all of those.
    const last = fresh('last');
    await accepted(world.create(world.me, last, onHost()));
    await waitUntil(() => about(last).length === 2, { message: 'the later save to be told' });
    // Not even an empty one: its moment would tell that somebody's Worker changed.
    const told = [...about(agent), ...about(last)];
    expect(world.hooked.filter((delivery) => !told.includes(delivery))).toEqual([]);
    expect(about(agent)).toHaveLength(2);
    // Whether it can run is left out for whoever another administrator points the hook at.
    for (const { body } of about(agent)) expect(JSON.stringify(body)).toContain('"rejected":["');
  });
});

describe('a file on a host with one person', () => {
  uses('solo');

  test('runs written by hand, from a plugin or edited after a save', async () => {
    const own = await pair();
    const worker = await connect(own);
    const [byHand, shipped, edited] = [fresh('hand'), fresh('shipped'), fresh('edited')];
    await world.put(byHand, fileOnWorker(own.installationId));
    await world.ship(shipped, fileOnWorker(own.installationId));
    await accepted(world.create(world.me, edited, onWorker(own.installationId)));
    await world.put(edited, (await world.bytes(edited))!.replace('Answer.', 'Answer now.'));
    for (const agent of [byHand, `shipper:${shipped}`, edited]) {
      expect(await world.standing(agent), agent).toBe('ready');
      expect(await world.chat(world.me, agent, fresh('chat')), agent).toContain('Four.');
    }
    expect(worker.calls).toHaveLength(3);
    expect(world.hostAsked).toEqual([]);
  });
});

describe('a host with no model provider at all', () => {
  beforeAll(async () => {
    world = worlds.bare = await agentWorld({ solo: true, providers: false });
  });

  test('chats with an agent on a paired Worker, and lists it as one that needs no provider', async () => {
    const own = await pair();
    const worker = await connect(own);
    const agent = fresh('agent');
    await world.put(agent, fileOnWorker(own.installationId));
    const answered = await fetch(new URL('/host/providers', world.host().url));
    const { providers } = (await answered.json()) as { providers: { connected: boolean }[] };
    expect(providers.filter(({ connected }) => connected)).toEqual([]);

    const listed = async () => {
      const { agents } = await accepted(world.call(world.me, 'bureau.agents.list'));
      return agents.find(({ name }: { name: string }) => name === agent);
    };
    expect(await listed()).toMatchObject({ worker: true });
    expect(await world.chat(world.me, agent, fresh('chat'))).toContain('Four.');
    expect(worker.calls).toHaveLength(1);

    // One that isn't ready is in no list a chat is offered from.
    await world.put(agent, fileOnWorker(NOWHERE));
    expect(await listed()).toBeUndefined();
  });
});
