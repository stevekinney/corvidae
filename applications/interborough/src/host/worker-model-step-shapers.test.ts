/**
 * COR-3669: whose work a paired Worker takes on an install with one person, at a real host. Nobody
 * but that person can have shaped it, unless an API key did, and a key's edits are kept under its
 * own name. With members, work that somebody unknown shaped is refused.
 */
import { waitUntil } from '@lostgradient/testing/wait-until';
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import {
  modelWorker,
  modelWorld,
  SECOND_ANSWER,
  type Call,
  type ModelWorld,
} from './worker-model-step.test-support.ts';
import { pairedPeer } from './worker-presence.test-support.ts';

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) await cleanup();
});

const HOUR = 60 * 60 * 1000;

const workflow = <More extends object>(more?: More, message = 'Write the digest') => ({
  trigger: { kind: 'manual' as const },
  steps: [
    { kind: 'activity' as const, handler: 'agent' as const, input: { agent: 'personal', message } },
  ],
  ...more,
});

/** The workflow `by-hand`, which is a file somebody put in the folder. */
async function byHand(home: string): Promise<void> {
  await mkdir(join(home, 'workflows'), { recursive: true });
  await writeFile(
    join(home, 'workflows', 'by-hand.json'),
    `${JSON.stringify(workflow({ name: 'by-hand' }), null, 2)}\n`,
  );
}

type Opened = { readonly world: ModelWorld; readonly calls: Call[] };

/** A host whose person has paired a connected Worker, or one with members, where `admin` has. */
async function opened(options: Parameters<typeof modelWorld>[0] = {}): Promise<Opened> {
  const world = await modelWorld(options);
  cleanups.push(world.close);
  const own = await pairedPeer(world, options.solo === false ? 'admin' : 'local');
  world.choose(own);
  const { worker, calls } = await modelWorker(world, own);
  cleanups.push(() => worker[Symbol.dispose]());
  return { world, calls };
}

/** An operation, as the pages of the person, or a caller with `key`, ask for it. */
async function call(
  world: ModelWorld,
  method: string,
  params: object,
  key = '',
  path = '/bureau/jsonrpc',
): Promise<Record<string, unknown>> {
  const { url } = world.host();
  const response = await fetch(new URL(path, url), {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'A2A-Version': '1.0',
      ...(key === '' ? { origin: url.origin } : { 'x-api-key': key }),
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  });
  const answered = (await response.json()) as { result?: Record<string, unknown> };
  if (answered.result === undefined) throw new Error(`${method}: ${JSON.stringify(answered)}`);
  return answered.result;
}

/** Waits until `count` steps ended, answered or refused, and says why each refused one was. */
async function refusals({ world }: Opened, count = 1): Promise<readonly string[]> {
  await waitUntil(() => world.answers.length + world.codes.length >= count, {
    message: `${count} steps to end`,
  });
  return world.codes;
}

/** Edits the built-in agent `personal`, as `savedBy`, or as nobody in particular. */
async function edited(world: ModelWorld, savedBy?: string): Promise<void> {
  const { agents } = world.host().bureau;
  const { hash: expectedHash } = (await agents.overrides.get('personal'))!;
  await agents.overrides.save(
    'personal',
    { limits: { steps: 7 } },
    { expectedHash, ...(savedBy === undefined ? {} : { savedBy }) },
  );
}

async function editedOnThePage(world: ModelWorld): Promise<void> {
  const { hash } = await call(world, 'bureau.agents.overrides.get', { id: 'personal' });
  await call(world, 'bureau.agents.overrides.update', {
    id: 'personal',
    expectedHash: hash,
    overrides: { limits: { steps: 7 } },
  });
}

/** An API key with every scope that this install gives one. */
const issued = (world: ModelWorld) =>
  call(
    world,
    'api.keys.issue',
    { subject: 'a2a', label: 'A client', scopes: ['bureau.assets:read', 'bureau.assets:write'] },
    '',
    '/host/api-keys/jsonrpc',
  );

/** A run that an API key issued on this install starts, which no key may do on a Worker. */
async function runOfAKey(world: ModelWorld): Promise<string> {
  const { secret } = await issued(world);
  const message = { messageId: crypto.randomUUID(), role: 'ROLE_USER', parts: [{ text: 'Hi?' }] };
  const sent = await call(
    world,
    'SendMessage',
    { message, configuration: { returnImmediately: true } },
    secret as string,
    '/bureau/a2a/personal',
  );
  const { id } = sent['task'] as { id: string };
  await world.ending(id);
  expect(world.codes.splice(0)).toEqual(['worker-key-run']);
  return id;
}

describe('the person’s own work on a one-person install is sent', () => {
  test('a workflow saved on the page', async () => {
    const host = await opened();
    await call(host.world, 'bureau.workflows.create', {
      id: 'saved',
      definition: workflow(),
    });
    await call(host.world, 'bureau.workflows.start', { id: 'saved' });
    expect(await refusals(host)).toEqual([]);
    expect(host.calls).toHaveLength(1);
  });

  test('a workflow that is a file', async () => {
    const host = await opened({ prepare: byHand });
    await call(host.world, 'bureau.workflows.start', { id: 'by-hand' });
    expect(await refusals(host)).toEqual([]);
    expect(host.calls).toHaveLength(1);
  });

  test('a workflow whose own schedule fires', async () => {
    const host = await opened();
    const { world } = host;
    await call(world, 'bureau.workflows.create', {
      id: 'hourly',
      definition: workflow({ trigger: { kind: 'schedule', spec: '1h' } }),
    });
    world.clock.advance(HOUR);
    await world.host().bureau.maintain(world.clock.now());
    expect(await refusals(host)).toEqual([]);
    expect(host.calls).toHaveLength(1);
  });

  const scheduled = (world: ModelWorld) =>
    call(world, 'bureau.schedules.create', {
      agentName: 'personal',
      spec: '1h',
      input: 'Check in.',
    });

  test('a schedule of an agent, when it fires', async () => {
    const host = await opened();
    const { world } = host;
    await scheduled(world);
    world.clock.advance(HOUR);
    await world.host().bureau.maintain(world.clock.now());
    expect(await refusals(host)).toEqual([]);
    expect(host.calls).toHaveLength(1);
  });

  test('a schedule of an agent, when they run it by hand', async () => {
    const host = await opened();
    const { world } = host;
    const { id: scheduleId } = await scheduled(world);
    await call(world, 'bureau.schedules.runnow', { scheduleId });
    expect(await refusals(host)).toEqual([]);
    expect(host.calls).toHaveLength(1);
  });

  test('a chat with a built-in agent they edited, and its next message', async () => {
    const host = await opened();
    const { world } = host;
    await editedOnThePage(world);
    const first = await world.ask();
    expect(await world.ending(first)).toEqual({ status: 'completed', content: 'Four.' });
    const { contextId } = (await world.host().bureau.tasks.get(first))!;
    const second = await world.ask('And then?', { contextId });
    expect(await world.ending(second)).toEqual({ status: 'completed', content: 'Four.' });
    expect(host.calls).toHaveLength(2);
  });

  test('a run of their workflow that failed and is tried again', async () => {
    const host = await opened();
    const { world } = host;
    await call(world, 'bureau.workflows.create', { id: 'saved', definition: workflow() });
    world.around(() => Promise.reject(new Error('The planted failure.')));
    const { runId } = await call(world, 'bureau.workflows.start', { id: 'saved' });
    await waitUntil(
      async () => {
        const run = await world.host().engine.get(runId as string);
        return run?.status === 'failed';
      },
      { message: 'the run to fail' },
    );
    world.codes.length = 0;
    world.around(undefined);
    await call(world, 'bureau.workflows.runs.retry', { runId });
    expect(await refusals(host)).toEqual([]);
    expect(host.calls).toHaveLength(1);
  });

  test('a run they send another message while it goes on', async () => {
    const host = await opened();
    const { world } = host;
    const sent = Promise.withResolvers<void>();
    cleanups.push(sent.resolve);
    world.around(async (context, step) => {
      await sent.promise;
      return step(context);
    });
    const run = await world.ask();
    const { contextId } = (await world.host().bureau.tasks.get(run))!;
    await call(world, 'bureau.contexts.input', {
      contextId,
      input: { id: 'another', payload: 'And this?' },
    });
    sent.resolve();
    expect(await world.ending(run)).toEqual({ status: 'completed', content: 'Four.' });
    expect(world.codes).toEqual([]);
    expect(host.calls).toHaveLength(2);
  });

  test('a goal, before and after they change it', async () => {
    const host = await opened();
    const { world } = host;
    const { name, version } = SECOND_ANSWER.identity;
    // The first attempt's step waits until the goal is changed.
    const changed = Promise.withResolvers<void>();
    const asked = Promise.withResolvers<void>();
    cleanups.push(changed.resolve);
    world.around(async (context, step) => {
      asked.resolve();
      await changed.promise;
      return step(context);
    });
    const { goal } = (await call(world, 'bureau.goals.create', {
      agentName: 'personal',
      prompt: 'Say hello.',
      identity: { name: 'say-hello', version: '1' },
      validator: { name, version },
      bounds: { maximumAttempts: 2, maximumTotalSteps: 5 },
      retryPolicy: { retryOn: ['validator-fail-retryable'] },
    })) as { goal: { goalRunId: string } };
    const { goalRunId } = goal;
    await asked.promise;
    const { revision: expectedRevision } = await call(world, 'bureau.goals.get', { goalRunId });
    const change = { goalRunId, expectedRevision, prompt: 'Say goodbye.' };
    const updated = await call(world, 'bureau.goals.update', change);
    expect(updated).toMatchObject({ outcome: 'updated' });
    changed.resolve();
    expect(await refusals(host, 2)).toEqual([]);
    expect(host.calls).toHaveLength(2);
  });

  test('a child run of an agent they edited', async () => {
    const host = await opened();
    const { world } = host;
    await editedOnThePage(world);
    // The parent's step waits until its child has started.
    const started = Promise.withResolvers<void>();
    cleanups.push(started.resolve);
    world.around(async (context, step) => {
      await started.promise;
      return step(context);
    });
    const parent = await world.ask();
    const dispatched = await world.host().bureau.children.dispatch({
      parentRunId: parent,
      agentName: 'personal',
      input: 'And for the child?',
    });
    expect(dispatched.outcome).toBe('started');
    started.resolve();
    expect(await refusals(host, 2)).toEqual([]);
    expect(host.calls).toHaveLength(2);
  });
});

describe('what an API key changed on a one-person install is the key’s', () => {
  test('which the key can’t do itself, so only a run of the key can', async () => {
    const { world } = await opened();
    const { secret } = await issued(world);
    const { hash } = await call(world, 'bureau.agents.overrides.get', { id: 'personal' });
    const params = { id: 'personal', expectedHash: hash, overrides: { limits: { steps: 7 } } };
    const asked = call(world, 'bureau.agents.overrides.update', params, secret as string);
    expect(await asked.catch(String)).toContain('Forbidden');
  });

  test('an agent that a run of the key edited', async () => {
    const host = await opened({ host: { a2aAgents: ['personal'] } });
    const { world } = host;
    await edited(world, `agent-run:${await runOfAKey(world)}`);
    await world.ending(await world.ask());
    expect(world.codes).toEqual(['worker-not-only-yours']);
    expect(host.calls).toEqual([]);
  });

  test('also in a workflow that the person saved', async () => {
    const host = await opened({ host: { a2aAgents: ['personal'] } });
    const { world } = host;
    await edited(world, `agent-run:${await runOfAKey(world)}`);
    await call(world, 'bureau.workflows.create', { id: 'saved', definition: workflow() });
    await call(world, 'bureau.workflows.start', { id: 'saved' });
    expect(await refusals(host)).toEqual(['worker-not-only-yours']);
    expect(host.calls).toEqual([]);
  });

  test('a workflow with a version that it saved, until the person saves another', async () => {
    const host = await opened();
    const { world } = host;
    const { workflows } = world.host().bureau;
    const { hash } = await workflows!.create('saved', workflow({ name: 'saved' }), {
      actor: 'api-key:a2a',
    });
    await call(world, 'bureau.workflows.start', { id: 'saved' });
    expect(await refusals(host)).toEqual(['worker-not-only-yours']);
    expect(host.calls).toEqual([]);

    const definition = workflow({}, 'Write another digest');
    await call(world, 'bureau.workflows.update', { id: 'saved', expectedHash: hash, definition });
    await call(world, 'bureau.workflows.start', { id: 'saved' });
    expect(await refusals(host, 2)).toEqual(['worker-not-only-yours']);
    expect(host.calls).toHaveLength(1);
  });
});

describe('with members, what somebody unknown changed is refused', () => {
  test('a workflow that is a file', async () => {
    const host = await opened({ solo: false, prepare: byHand });
    // As `admin` themselves: a run of their key is refused for that before anything else.
    const { workflows } = host.world.host().bureau;
    await workflows!.start('by-hand', { owner: 'team:admin' });
    expect(await refusals(host)).toEqual(['worker-not-only-yours']);
    expect(host.calls).toEqual([]);
  });

  test('a built-in agent', async () => {
    const host = await opened({ solo: false });
    const { world } = host;
    await edited(world);
    await world.ending(await world.ask('Hello?', { principal: 'team:admin' }));
    expect(world.codes).toEqual(['worker-not-only-yours']);
    expect(host.calls).toEqual([]);
  });
});
