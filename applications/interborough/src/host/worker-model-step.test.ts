/**
 * COR-3669: one model step of an agent on its paired Worker, paid for at most once, at a real host.
 * What counts as paid for is a call the Worker was given.
 */
import { canonicalJson } from '@lostgradient/backchannel/internals';
import { ANONYMOUS_LOCAL_OWNER, modelWorkflowId } from '@lostgradient/bureau';
import { sha256HexSync } from '@lostgradient/cryptography';
import type { GenerateContext } from '@lostgradient/operative';
import { quietFor, waitUntil } from '@lostgradient/testing/wait-until';
import { decode, type RemoteWorker } from '@lostgradient/weft';
import { WEFT_WORKER_FAILURE_MESSAGES } from '@lostgradient/worker-host/weft';
import { afterAll, afterEach, beforeAll, describe, expect, spyOn, test } from 'bun:test';

import {
  barrier,
  loseStanding,
  newKey,
  pluck,
  proof,
  SharedStorage,
  type Peer,
} from './worker-enrollment.test-support.ts';
import { again, movedTo, PAST_A_LEASE, withTicks } from './worker-hosts.test-support.ts';
import {
  completed,
  modelWorker,
  modelWorld,
  taskIn,
  tasksOf,
  type Call,
  type ModelWorld,
} from './worker-model-step.test-support.ts';
import { pairAgain, pairedPeer, queueOf } from './worker-presence.test-support.ts';

const LOST =
  'The provider may have answered this, but the answer was lost. Trying again may be charged again.';
const NOT_PAIRED = "This Worker isn't paired.";
const CHANGED =
  'This step was already sent with different content. The earlier request may have been charged. Run the agent again.';
/** The host's own key, which no step may fall back to. */
const HOST_KEY = 'sk-planted-key-of-the-host';

const cleanups: (() => unknown)[] = [];
/** Requests that left this process for anywhere but itself. */
const abroad: string[] = [];
const realFetch = globalThis.fetch;
let watched: { mockRestore(): void };
/** The one-person host of every test that doesn't close or restart it. */
let solo: ModelWorld;
/** The host with members of every test that needs them. */
let shared: ModelWorld;

const withKey = { environment: { OPENAI_API_KEY: HOST_KEY } };

beforeAll(async () => {
  watched = spyOn(globalThis, 'fetch').mockImplementation(((
    ...parameters: Parameters<typeof fetch>
  ) => {
    const [target] = parameters;
    const url = new URL(target instanceof Request ? target.url : String(target));
    if (url.hostname !== '127.0.0.1' && url.hostname !== 'localhost') abroad.push(url.href);
    return realFetch(...parameters);
  }) as typeof fetch);
  solo = await modelWorld(withKey);
  shared = await modelWorld({ ...withKey, solo: false });
});
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) await cleanup();
  for (const world of [solo, shared]) {
    world.around(undefined);
    world.codes.length = 0;
    world.seams.failReads = false;
  }
  expect(abroad).toEqual([]);
});
afterAll(async () => {
  watched.mockRestore();
  await Promise.all([solo.close(), shared.close()]);
});

/** A new Worker paired at `world`, which is what every later step is sent to. */
async function pairedAt(world: ModelWorld, actor = world === shared ? 'admin' : 'local') {
  const own = await pairedPeer(world, actor);
  world.choose(own);
  return own;
}

/** {@link modelWorker}, gone when the test ends. */
async function connected(
  world: ModelWorld,
  own: Peer,
  answer?: (call: Call) => Promise<unknown>,
  options?: Parameters<typeof modelWorker>[3],
) {
  const held = await modelWorker(world, own, answer, options);
  cleanups.push(() => held.worker[Symbol.dispose]());
  return held;
}

/** Connects a Worker again after its socket closed, as its program does, with what it still holds. */
async function back(worker: RemoteWorker): Promise<void> {
  await waitUntil(() => !worker.connected, { message: 'the socket to close' });
  await worker.connect();
}

const stepOf = (world: ModelWorld, run: string, step = 0) =>
  world.host().engine.get(modelWorkflowId(run, step));

/** Waits until the workflow of a run's step was canceled. */
const stepCanceled = (world: ModelWorld, run: string) =>
  waitUntil(
    async () => {
      const step = await stepOf(world, run);
      return step?.status === 'cancelled';
    },
    { message: 'the step to be canceled' },
  );

/** Holds the next read of which Workers are connected, which a step makes after the pairing's. */
function heldRead(world: ModelWorld) {
  const read = world.seams.hold('read', 'presence:');
  cleanups.push(read.release);
  return read;
}

/** Waits until a step has read the pairing and found nobody connected. */
async function waiting(world: ModelWorld, start: () => Promise<string>): Promise<string> {
  const read = heldRead(world);
  const run = await start();
  await read.entered;
  read.release();
  return run;
}

/** Each way a Worker's access ends at the one-person host. */
const ENDINGS: readonly [string, (own: Peer) => Promise<unknown>][] = [
  ['access is removed', (own) => solo.revoke(own.installationId, 'local')],
  [
    'the Worker is paired again',
    async (own) => {
      await solo.revoke(own.installationId, 'local');
      await pairAgain(solo, own, 'local');
    },
  ],
  [
    'its key is changed',
    async (own) => expect(await pluck(own.rotate(newKey()), 'json')).toEqual({ ok: true }),
  ],
];

describe('a step on a paired Worker', () => {
  test('sends the shapes, with the instructions and the earlier messages', async () => {
    const own = await pairedAt(solo);
    const { calls } = await connected(solo, own);
    const first = await solo.ask('What is two and two?');
    expect(await solo.ending(first)).toEqual({ status: 'completed', content: 'Four.' });
    const { contextId } = (await solo.host().bureau.tasks.get(first))!;
    // A run ends before its answer is saved with its chat.
    await waitUntil(async () => {
      const chat = await solo.host().bureau.contexts.get(contextId);
      return JSON.stringify(chat).includes('Four.');
    });
    const second = await solo.ask('And three and one?', { contextId });
    expect(await solo.ending(second)).toEqual({ status: 'completed', content: 'Four.' });
    expect(calls).toHaveLength(2);

    const pairing = await solo.record(own.installationId);
    const { scopeId } = own.destination();
    const queue = queueOf(own.installationId);
    const reference = { scope: scopeId, id: 'openai' };
    const claim = {
      version: 1,
      principal: pairing!.record.ownerId,
      scope: scopeId,
      installationId: own.installationId,
      expectedGeneration: 1,
      connection: { reference, revision: 1 },
      billingIntent: 'api-key',
    };
    const stored = await stepOf(solo, second);
    expect(stored).toMatchObject({ type: 'model', status: 'completed' });
    const sent = stored!.input as { task: { input: { messages: { content: string }[] } } };
    // What the host remembers of earlier chats comes last, and is the host's own to word.
    const remembered = sent.task.input.messages.filter(({ content }) =>
      content.startsWith('<memory-evidence>'),
    );
    const task = {
      model: 'test-model',
      tools: [],
      input: {
        messages: [
          { role: 'system', content: 'Answer in one word.' },
          { role: 'user', content: 'What is two and two?' },
          { role: 'assistant', content: 'Four.' },
          { role: 'user', content: 'And three and one?' },
          ...remembered.map(({ content }) => ({ role: 'system', content })),
        ],
      },
    };
    expect(stored!.input).toEqual({
      version: 1,
      run: second,
      step: 0,
      queue,
      claim,
      task,
      digest: sha256HexSync(canonicalJson({ queue, reference, billingIntent: 'api-key', task })),
    });
    expect(stored!.result).toEqual({ version: 1, status: 'answered', answer: completed() });
    expect(calls[1]).toMatchObject({ claim, task });
  });

  test('has its header set for `model` alone', () => {
    const { activity } = solo.steps().modelWorkflow.interceptor;
    const interception = {
      workflowId: 'another-workflow',
      activityName: 'generate',
      input: {},
      attempt: 1,
      headers: new Map<string, string>(),
    };
    const seen: unknown[] = [];
    const running = activity!(interception, function* (given) {
      seen.push(given);
      return 'untouched';
    });
    expect(running.next()).toEqual({ done: true, value: 'untouched' });
    expect(seen).toEqual([interception]);
    expect(interception.headers.size).toBe(0);
  });

  test('records the provider’s counts, the claimed payer, whose computer it was, and no cost', async () => {
    const own = await pairedAt(solo);
    await connected(solo, own);
    const run = await solo.ask();
    await solo.ending(run);
    const view = await solo.host().bureau.tasks.get(run);
    expect(view?.usage).toMatchObject({
      promptTokens: 10,
      completionTokens: 3,
      totalTokens: 15,
      costUsd: null,
      billing: ['api-key'],
      runtime: 'customer-managed',
    });
    expect(view?.usage?.tokensUnstated).toBeUndefined();
  });

  test('says when the provider stated no counts', async () => {
    const own = await pairedAt(solo);
    await connected(solo, own, async () => completed('Four.', {}));
    const run = await solo.ask();
    expect(await solo.ending(run)).toEqual({ status: 'completed', content: 'Four.' });
    const view = await solo.host().bureau.tasks.get(run);
    expect(view?.usage).toMatchObject({ tokensUnstated: true, runtime: 'customer-managed' });
  });
});

describe('a retry of a turn whose call failed (COR-3702)', () => {
  test('answers the message the chat has, with one more call to the Worker', async () => {
    const own = await pairedAt(solo);
    let failing = true;
    const { calls } = await connected(solo, own, async () => {
      if (!failing) return completed();
      failing = false;
      return { status: 'failed', dispatched: true, code: 'provider_error' };
    });
    const { bureau } = solo.host();
    const failed = await solo.ask();
    expect(await solo.ending(failed)).toHaveProperty('error');
    const { contextId } = (await bureau.tasks.get(failed))!;
    const chatEnds = async (status: string) => {
      const chat = (await bureau.contexts.get(contextId))!;
      return chat.metadata['lastRunStatus'] === status ? chat : undefined;
    };
    await waitUntil(async () => (await chatEnds('error')) !== undefined);

    const { runId } = await bureau.contexts.resumeTurn(contextId, {
      owner: ANONYMOUS_LOCAL_OWNER,
      commandId: `retry:${failed}`,
      runId: failed,
    });

    expect(await solo.ending(runId)).toEqual({ status: 'completed', content: 'Four.' });
    await waitUntil(async () => (await chatEnds('completed')) !== undefined);
    const answered = await chatEnds('completed');
    const { ids, messages } = answered!.conversationHistory;
    expect(
      ids.flatMap((id) => {
        const row = messages[id]!;
        return row.role === 'user' && !row.hidden ? [row.content] : [];
      }),
    ).toEqual(['Hello?']);
    expect(calls).toHaveLength(2);
  });
});

describe('before a dispatch', () => {
  /** The run failed as `code`, nothing was started, and the Worker was given nothing. */
  async function refused(world: ModelWorld, run: string, code: string, error: string) {
    expect(await world.ending(run)).toEqual({ status: 'completed', error });
    expect(world.codes).toEqual([code]);
    expect(await stepOf(world, run)).toBeNull();
    expect(await tasksOf(world, run)).toEqual([]);
  }

  test('a Worker that isn’t connected is waited for, and nothing is stored', async () => {
    const own = await pairedAt(solo);
    const run = await waiting(solo, () => solo.ask());
    expect(await stepOf(solo, run)).toBeNull();
    const { calls } = await connected(solo, own);
    expect(await solo.ending(run)).toEqual({ status: 'completed', content: 'Four.' });
    expect(calls).toHaveLength(1);
  });

  test('a pairing that can’t be read is waited for too', async () => {
    const own = await pairedAt(solo);
    const { calls } = await connected(solo, own);
    solo.seams.failReads = true;
    const reads = solo.seams.reads;
    const run = await solo.ask();
    await waitUntil(() => solo.seams.reads > reads);
    expect(await stepOf(solo, run)).toBeNull();
    solo.seams.failReads = false;
    solo.steps().changed();
    expect(await solo.ending(run)).toEqual({ status: 'completed', content: 'Four.' });
    expect(calls).toHaveLength(1);
  });

  test('no pairing, and a removed one', async () => {
    const own = await pairedAt(solo);
    const { calls } = await connected(solo, own);
    solo.choose({ ...own, installationId: crypto.randomUUID() });
    await refused(solo, await solo.ask(), 'worker-not-paired', NOT_PAIRED);
    solo.codes.length = 0;
    solo.choose(own);
    await solo.revoke(own.installationId, 'local');
    await refused(solo, await solo.ask(), 'worker-not-paired', NOT_PAIRED);
    expect(calls).toEqual([]);
  });

  test('a pairing somebody else made', async () => {
    const own = await pairedAt(shared, 'other-admin');
    const { calls } = await connected(shared, own);
    const run = await shared.ask('Hello?', { principal: 'team:admin' });
    await refused(shared, run, 'worker-not-paired', NOT_PAIRED);
    expect(calls).toEqual([]);
  });

  const AGAIN = 'This Worker was paired again. Run the agent again.';
  test.each([
    [...ENDINGS[0]!, 'worker-not-paired', NOT_PAIRED],
    [...ENDINGS[1]!, 'worker-paired-again', AGAIN],
    [...ENDINGS[2]!, 'worker-paired-again', AGAIN],
  ] as const)('%s while the step waits', async (_name, end, code, error) => {
    const own = await pairedAt(solo);
    // Held once it has read the pairing, so it sees only what the change came to.
    const read = heldRead(solo);
    const run = await solo.ask();
    await read.entered;
    await end(own);
    read.release();
    await refused(solo, run, code, error);
  });

  test.each(['demoted', 'removed', 'failing'] as const)('whoever paired it is %s', async (how) => {
    const own = await pairedAt(shared);
    const { calls } = await connected(shared, own);
    // Nobody without a standing can start a run, and the Worker's own socket needs one to open.
    const read = heldRead(shared);
    const run = await shared.ask('Hello?', { principal: 'team:admin' });
    await read.entered;
    cleanups.push(loseStanding(shared, how));
    read.release();
    await refused(shared, run, 'worker-owner-unconfirmed', NOT_PAIRED);
    expect(calls).toEqual([]);
  });

  test.each([
    ['somebody else’s work is in the run', { known: true, people: ['team:admin', 'team:bob'] }],
    ['whose work is in the run isn’t known', { known: false }],
    ['nobody is named for the run', { known: true, people: [] }],
  ] as const)('%s', async (_name, people) => {
    const own = await pairedAt(shared);
    const { calls } = await connected(shared, own);
    const { bureau } = shared.host();
    const shaped = spyOn(bureau, 'contributorsOf').mockResolvedValue(people);
    cleanups.push(() => shaped.mockRestore());
    const run = await shared.ask('Hello?', { principal: 'team:admin' });
    await refused(shared, run, 'worker-not-only-yours', NOT_PAIRED);
    expect(calls).toEqual([]);
  });

  test('the person who paired it, alone in the run, is answered on an install with members', async () => {
    const own = await pairedAt(shared);
    const { calls } = await connected(shared, own);
    const run = await shared.ask('Hello?', { principal: 'team:admin' });
    expect(await shared.ending(run)).toEqual({ status: 'completed', content: 'Four.' });
    expect(calls).toHaveLength(1);
  });

  test.each([
    ['connection', { connection: 'another' }],
    ['payer', { billing: 'plan' }],
    ['model', { model: 'another-model' }],
  ] as const)('a %s the Worker doesn’t offer', async (_name, choice) => {
    const own = await pairedAt(solo);
    const { calls } = await connected(solo, own);
    solo.choose(own, choice);
    await refused(
      solo,
      await solo.ask(),
      'worker-choice-not-offered',
      "This Worker doesn't offer that model on that connection.",
    );
    expect(calls).toEqual([]);
  });

  /** The step with the last row of its chat changed, as an earlier turn may have left one. */
  const withRow =
    (change: object) =>
    (context: GenerateContext): GenerateContext => {
      const { current } = context.conversation;
      const id = current.ids.at(-1)!;
      const messages = { ...current.messages, [id]: { ...current.messages[id], ...change } };
      const conversation = { current: { ...current, messages } } as GenerateContext['conversation'];
      return { ...context, conversation };
    };
  const image = { type: 'image', source: { kind: 'inline', data: 'iVBORw0KGgo=' } };
  const TOO_MUCH: readonly [string, (context: GenerateContext) => GenerateContext][] = [
    ['an image in the chat', withRow({ content: [{ type: 'text', text: 'What is it?' }, image] })],
    ['a file in the chat', withRow({ content: [{ ...image, type: 'file' }] })],
    ['a tool call in the chat', withRow({ role: 'tool-call' })],
    ['a tool result in the chat', withRow({ role: 'tool-result' })],
    [
      'a tool',
      (context) => ({ ...context, toolbox: { ...context.toolbox, tools: () => [{}] } as never }),
    ],
    [
      'a required answer format',
      (context) => ({ ...context, responseFormat: { type: 'json_object' } as never }),
    ],
  ];
  test.each(TOO_MUCH)('%s', async (_name, change) => {
    const own = await pairedAt(solo);
    const { calls } = await connected(solo, own);
    solo.around((context, step) => step(change(context)));
    await refused(
      solo,
      await solo.ask(),
      'worker-text-only',
      'This Worker can only answer with text.',
    );
    expect(calls).toEqual([]);
  });
});

describe('a step asked for again', () => {
  test('at the same time gets the one answer', async () => {
    const own = await pairedAt(solo);
    const { calls } = await connected(solo, own);
    let answers: unknown[] = [];
    solo.around(async (context, step) => {
      const both = await Promise.all([step(context), step(context)]);
      answers = both;
      return both[0];
    });
    const run = await solo.ask();
    expect(await solo.ending(run)).toEqual({ status: 'completed', content: 'Four.' });
    expect(answers[0]).toEqual(answers[1]);
    expect(calls).toHaveLength(1);
  });

  test('is attached to, and refused with other content only until a restart', async () => {
    const world = await modelWorld();
    cleanups.push(world.close);
    const own = await pairedAt(world);
    const { calls, worker } = await connected(world, own);
    let asked: GenerateContext | undefined;
    world.around((context, step) => {
      // The conversation as it is now: the run writes its answer into it.
      const { current } = context.conversation;
      asked = { ...context, conversation: { current } as GenerateContext['conversation'] };
      return step(context);
    });
    const run = await world.ask();
    expect(await world.ending(run)).toEqual({ status: 'completed', content: 'Four.' });
    const choice = {
      installationId: own.installationId,
      connection: 'openai',
      billing: 'api-key',
      model: 'test-model',
    } as const;
    async function again(withOtherContent: string) {
      const { signal: _signal, ...context } = asked!;
      const same = await world.steps().generateOn(choice)(context);
      expect(same.content).toBe('Four.');
      for (const changed of [{ model: 'other' }, { connection: 'other' }, { billing: 'plan' }])
        expect(
          await Promise.resolve(
            world.steps().generateOn({ ...choice, ...changed } as never)(context),
          ).then(
            ({ content }) => content,
            (error: Error) => error.message,
          ),
        ).toBe(withOtherContent);
    }
    await again(CHANGED);
    worker[Symbol.dispose]();
    await world.restart();
    // The Worker isn't there, and a repeat needs neither it nor its pairing.
    await world.revoke(own.installationId, 'local');
    // The request that was sent is the step's request, whatever this host makes of it now.
    await again('Four.');
    expect(calls).toHaveLength(1);
  });
});

describe('after a dispatch', () => {
  const REFUSED = 'The Worker refused this. Nothing was sent.';
  const answers: readonly [string, unknown, string, string][] = [
    ['denied', { status: 'denied', dispatched: false }, 'worker-refused', REFUSED],
    ['disconnected', { status: 'disconnected', dispatched: false }, 'worker-refused', REFUSED],
    [
      'signed out',
      { status: 'reauthentication', dispatched: false },
      'worker-sign-in',
      "Sign in again on the Worker's computer. Nothing was sent.",
    ],
    [
      'rejected by the provider',
      { status: 'reauthentication', dispatched: true },
      'worker-credential-rejected',
      "The provider rejected the Worker's sign-in or key.",
    ],
    [
      'out of quota',
      { status: 'quota', dispatched: true },
      'worker-quota',
      "The Worker's account has reached its limit.",
    ],
    ['ambiguous', { status: 'ambiguous', dispatched: true }, 'ambiguous', LOST],
    ['nothing this host knows', { status: 'later', dispatched: true }, 'ambiguous', LOST],
    ['an answer without its `dispatched`', { status: 'denied' }, 'ambiguous', LOST],
    [
      'a completed answer without its output',
      { status: 'completed', dispatched: true },
      'ambiguous',
      LOST,
    ],
    ['nothing at all', null, 'ambiguous', LOST],
  ];

  /** The run failed as `code` after one call, and its workflow completed with a stored outcome. */
  async function ended(world: ModelWorld, run: string, code: string, error: string) {
    expect(await world.ending(run)).toEqual({ status: 'completed', error });
    expect(new Set(world.codes)).toEqual(new Set([code]));
    expect(await stepOf(world, run)).toMatchObject({ status: 'completed' });
  }

  test.each(answers)('%s, also with `retry` set', async (_name, answer, code, error) => {
    const own = await pairedAt(solo);
    const { calls } = await connected(solo, own, async () => answer);
    await ended(solo, await solo.ask(), code, error);
    expect(calls).toHaveLength(1);
    await ended(solo, await solo.ask('Hello?', { agent: 'retrying' }), code, error);
    expect(calls).toHaveLength(2);
  });

  /** Failures of the Activity that prove no request was made. */
  const NOTHING_SENT = [
    'invalid_claim',
    'invalid_input',
    'admission_failed',
    'unsafe_request',
    'unknown_feature',
    'runtime_unsupported',
    'capability_unavailable',
    'no_candidates',
    'grant_revoked',
    'grant_principal_mismatch',
    'grant_scope_mismatch',
    'grant_activity_missing',
    'grant_capability_missing',
    'grant_connection_missing',
    'grant_billing_missing',
    'connection_unknown',
    'connection_revoked',
    'connection_revision_changed',
    'connection_offline',
    'connection_exhausted',
    'connection_not_verified',
    'scope_changed',
    'installation_changed',
    'generation_changed',
    'registration_missing',
    'local_permission_disabled',
    'activity_not_accepted',
  ];
  const NO_PROOF = ['activity_failed', 'invalid_result', 'unknown_outcome', 'Task cancelled'];

  test('every message the Worker’s packages export has a row', () => {
    expect([...NOTHING_SENT, ...NO_PROOF].toSorted()).toEqual(
      [...WEFT_WORKER_FAILURE_MESSAGES].toSorted(),
    );
  });

  test.each([...NOTHING_SENT, ...NO_PROOF])(
    'the message `%s` ends the step as its row says, after one call',
    async (message) => {
      const own = await pairedAt(solo);
      const { calls } = await connected(solo, own, async () => {
        throw new Error(message);
      });
      const run = await solo.ask('Hello?', { agent: 'retrying' });
      if (NO_PROOF.includes(message)) await ended(solo, run, 'ambiguous', LOST);
      else await ended(solo, run, 'worker-refused', REFUSED);
      expect(calls).toHaveLength(1);
    },
  );
});

describe('races', () => {
  test('a cancel during the wait starts nothing', async () => {
    const own = await pairedAt(solo);
    const run = await waiting(solo, () => solo.ask());
    await solo.host().bureau.tasks.cancel(run);
    expect(await solo.ending(run)).toMatchObject({ status: 'cancelled' });
    const { calls } = await connected(solo, own);
    // Another run's step is answered, and by then the canceled one's would have been too.
    expect(await solo.ending(await solo.ask())).toMatchObject({ content: 'Four.' });
    expect(await stepOf(solo, run)).toBeNull();
    expect(calls).toHaveLength(1);
  });

  /** A step whose task the Worker is about to take: its claim is held before it is written. */
  async function untaken() {
    const own = await pairedAt(solo);
    const { calls, worker } = await connected(solo, own);
    const claim = solo.seams.hold('guarded', 'pairing:');
    cleanups.push(claim.release);
    const run = await solo.ask();
    await claim.entered;
    await taskIn(solo, run, 'queued');
    return { own, calls, worker, claim, run };
  }

  test('a cancel before the Worker takes the task', async () => {
    const { run, claim, calls } = await untaken();
    await solo.host().bureau.tasks.cancel(run);
    await stepCanceled(solo, run);
    await taskIn(solo, run, 'terminal');
    claim.release();
    expect(await solo.ending(await solo.ask())).toMatchObject({ content: 'Four.' });
    expect(calls).toHaveLength(1);
  });

  test.each(ENDINGS)('%s while the task is queued and was never taken', async (_name, end) => {
    const { own, run, claim, calls } = await untaken();
    await end(own);
    expect(await solo.ending(run)).toEqual({ status: 'completed', error: NOT_PAIRED });
    expect(solo.codes).toEqual(['worker-not-paired']);
    claim.release();
    expect(calls).toEqual([]);
  });

  /** A step whose task the Worker holds, and has not answered. */
  async function taken() {
    const own = await pairedAt(solo);
    const answer = barrier();
    cleanups.push(answer.release);
    const { calls, worker } = await connected(solo, own, async () => {
      await answer.pause();
      return completed();
    });
    const run = await solo.ask();
    await answer.entered;
    return { own, calls, worker, answer, run };
  }

  test.each(ENDINGS)('%s while the Worker holds the task', async (_name, end) => {
    const { own, run, answer, calls } = await taken();
    await end(own);
    expect(await solo.ending(run)).toEqual({ status: 'completed', error: LOST });
    expect(solo.codes).toEqual(['ambiguous']);
    answer.release();
    expect(calls).toHaveLength(1);
  });

  test('a cancel while the Worker holds the task, whose late answer changes nothing', async () => {
    const { run, answer, calls } = await taken();
    await solo.host().bureau.tasks.cancel(run);
    expect(await solo.ending(run)).toMatchObject({ status: 'cancelled' });
    await stepCanceled(solo, run);
    answer.release();
    expect(await solo.ending(await solo.ask())).toMatchObject({ content: 'Four.' });
    expect(await stepOf(solo, run)).toMatchObject({ status: 'cancelled' });
    expect(calls).toHaveLength(2);
  });

  test('access is removed after a Worker failed the task in a way nobody knows', async () => {
    const own = await pairedAt(solo);
    const { calls } = await connected(solo, own, async () => {
      // The write of this failure passes. The second task is held before it is taken, so no
      // `startedAt` tells it from a first.
      solo.seams.hold('guarded', 'pairing:').release();
      cleanups.push(solo.seams.hold('guarded', 'pairing:').release);
      throw new Error('Something else went wrong.');
    });
    const run = await solo.ask();
    await waitUntil(async () => {
      // The engine's timers, as they are once the second before another try is over.
      await solo.host().engine.runMaintenance(Date.now() + 1_000);
      const tasks = await tasksOf(solo, run);
      return tasks.some((task) => task.state === 'queued' && task.operationId.endsWith(':2'));
    });
    await solo.revoke(own.installationId, 'local');
    expect(await solo.ending(run)).toEqual({ status: 'completed', error: LOST });
    expect(calls).toHaveLength(1);
  });

  /** Runs `send` after each answer a Worker sends to `solo`, which passes it on over a socket too. */
  function onAnswer(send: (socket: WebSocket, again: () => void) => void): void {
    const real = WebSocket.prototype.send;
    const spy = spyOn(WebSocket.prototype, 'send').mockImplementation(function (
      this: WebSocket,
      data,
    ) {
      real.call(this, data);
      if (new URL(this.url).port !== String(solo.port())) return;
      if (typeof data === 'string' && data.includes('"type":"taskResult"'))
        send(this, () => real.call(this, data));
    });
    cleanups.push(() => spy.mockRestore());
  }

  test('an answer is sent twice', async () => {
    let sent = 0;
    onAnswer((_socket, again) => {
      sent += 1;
      again();
    });
    const own = await pairedAt(solo);
    const { calls } = await connected(solo, own);
    const run = await solo.ask();
    expect(await solo.ending(run)).toEqual({ status: 'completed', content: 'Four.' });
    // Its next step is answered on the same socket, after the first one's second answer.
    expect(await solo.ending(await solo.ask())).toMatchObject({ content: 'Four.' });
    expect([sent, calls.length]).toEqual([2, 2]);
    expect(await tasksOf(solo, run)).toMatchObject([{ state: 'terminal' }]);
    expect(await stepOf(solo, run)).toMatchObject({ result: { answer: completed() } });
  });

  test('the acknowledgement of an answer is lost, and the Worker sends it again', async () => {
    let sent = 0;
    onAnswer((socket) => {
      sent += 1;
      if (sent === 1) socket.close();
    });
    const own = await pairedAt(solo);
    const { calls, worker } = await connected(solo, own);
    const run = await solo.ask();
    expect(await solo.ending(run)).toEqual({ status: 'completed', content: 'Four.' });
    expect([sent, worker.unacknowledgedResultCount]).toEqual([1, 1]);
    await back(worker);
    await waitUntil(() => worker.unacknowledgedResultCount === 0, {
      message: 'the acknowledgement',
    });
    expect(sent).toBe(2);
    expect(calls).toHaveLength(1);
    expect(await tasksOf(solo, run)).toMatchObject([{ state: 'terminal' }]);
    expect(await stepOf(solo, run)).toMatchObject({ result: { answer: completed() } });
  });

  /** Storage that loses each write which would end a step's task, while a test says so. */
  class LosesEndings extends SharedStorage {
    losing = false;

    override async conditionalBatch(
      ...parameters: Parameters<SharedStorage['conditionalBatch']>
    ): Promise<boolean> {
      const ends = parameters[1].some(
        (operation) =>
          operation.type === 'put' &&
          operation.key.startsWith('task-ledger:') &&
          ['terminal', 'deadLettered'].includes(
            (decode(operation.value) as { state: string }).state,
          ),
      );
      return this.losing && ends ? false : super.conditionalBatch(...parameters);
    }
  }

  test.each(['by the running host', 'by the next start'])(
    'access is removed after the answer was accepted and before its task ended, which is ended %s',
    async (by) => {
      const failed = spyOn(console, 'error').mockImplementation(() => {});
      cleanups.push(() => failed.mockRestore());
      const storage = new LosesEndings();
      const world = await withTicks(() => modelWorld({ storage }));
      cleanups.push(world.close);
      const own = await pairedAt(world);
      const { calls, worker } = await connected(world, own);
      storage.losing = true;
      const run = await world.ask();
      await taskIn(world, run, 'completing');
      await world.revoke(own.installationId, 'local');
      await waitUntil(() => !worker.connected);
      storage.losing = false;
      expect(await tasksOf(world, run)).toMatchObject([{ state: 'completing' }]);

      const realNow = Date.now.bind(Date);
      const now = spyOn(Date, 'now').mockImplementation(() => realNow() + PAST_A_LEASE);
      cleanups.push(() => now.mockRestore());
      // What the host does every minute, which finds the task whoever else forgot it.
      if (by === 'by the running host') world.tick(60_000);
      else await world.restart();
      expect(await world.ending(run)).toEqual({ status: 'completed', content: 'Four.' });
      expect(await tasksOf(world, run)).toMatchObject([{ state: 'terminal' }]);
      expect(calls).toHaveLength(1);
    },
  );

  test('the host stops while a step waits, and while its task is queued', async () => {
    const world = await withTicks(() => modelWorld());
    cleanups.push(world.close);
    const offered: number[] = [];
    world.around((context, step) => {
      offered.push(context.toolbox.tools().length);
      return step(context);
    });
    const own = await pairedAt(world);
    const run = await waiting(world, () => world.ask());
    await world.restart();
    expect(await stepOf(world, run)).toBeNull();

    const claim = world.seams.hold('guarded', 'pairing:');
    const before = await modelWorker(world, own);
    await claim.entered;
    await taskIn(world, run, 'queued');
    const restarted = again(world);
    claim.release();
    before.worker[Symbol.dispose]();
    await restarted;
    expect(await stepOf(world, run)).toMatchObject({ status: 'running' });

    // The host leased the task to a Worker that left without it. The next start can't tell that from
    // a Worker that holds the call, so it offers the task to nobody until the lease, of 30 seconds,
    // has run out: the call could be paid for twice otherwise. The Worker is back long before.
    const { leaseDeadline } = await taskIn(world, run, 'leased');
    const after = await connected(world, own);
    const realNow = Date.now.bind(Date);
    const now = spyOn(Date, 'now').mockImplementation(() => leaseDeadline! - 1);
    cleanups.push(() => now.mockRestore());
    world.tick(5_000);
    world.tick(60_000);
    await quietFor(100);
    expect([before.calls, after.calls]).toEqual([[], []]);
    expect(await tasksOf(world, run)).toMatchObject([{ state: 'leased' }]);
    expect(await world.host().bureau.tasks.get(run)).toMatchObject({ status: 'working' });

    now.mockImplementation(() => realNow() + PAST_A_LEASE);
    world.tick(5_000);
    expect(await world.ending(run)).toEqual({ status: 'completed', content: 'Four.' });
    expect(before.calls.length + after.calls.length).toBe(1);
    // The run was granted none of its own tools, at its start and each time it was recovered.
    expect(offered).toEqual([0, 0, 0]);
    const { taskRegistry } = world.host().bureau.internals;
    expect(await pluck(taskRegistry.record(run), 'tools')).toEqual({
      humanInput: false,
      wakeup: false,
      decide: false,
    });
  });
});

describe('another way to start a `model` workflow', () => {
  type Headers = Record<string, string>;
  /** The input of a step that was answered, whose workflow has the ID its input names. */
  async function answeredStep(world: ModelWorld) {
    const own = await pairedAt(world);
    const { calls } = await connected(world, own);
    const principal = world === shared ? { principal: 'team:admin' } : {};
    const run = await world.ask('Hello?', principal);
    expect(await world.ending(run)).toMatchObject({ content: 'Four.' });
    expect(calls).toHaveLength(1);
    const { input } = (await stepOf(world, run))!;
    return { own, calls, run, input: input as object };
  }

  async function post(world: ModelWorld, path: string, body: object, headers: Headers = {}) {
    const response = await fetch(new URL(path, world.host().url), {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify(body),
    });
    // A refusal may be plain text.
    const answered = response.ok ? ((await response.json()) as Record<string, unknown>) : {};
    return { status: response.status, body: answered };
  }

  async function rpc(world: ModelWorld, method: string, params: object, headers: Headers = {}) {
    const answered = await post(
      world,
      '/jsonrpc',
      { jsonrpc: '2.0', id: 1, method, params },
      headers,
    );
    const result = answered.body['result'] as Record<string, string> | undefined;
    return { ...answered, result };
  }

  /** Every task on the ledger for one Worker, whoever queued it. */
  async function tasksFor(world: ModelWorld, own: Peer): Promise<string[]> {
    const found: string[] = [];
    for await (const [key, bytes] of world.storage().scan('task-ledger:'))
      if ((decode(bytes) as { queue: string }).queue === queueOf(own.installationId))
        found.push(key);
    return found;
  }

  type Step = { readonly run: string; readonly input: object };
  type Sent = { readonly status: number; readonly id: string | undefined };
  /** Each route, as it is asked for, and the ID of the workflow it started. */
  const ROUTES: readonly [
    string,
    (world: ModelWorld, step: Step, headers?: Headers) => Promise<Sent>,
  ][] = [
    [
      'weft.workflows.start',
      async (world, { input }, headers) => {
        const params = { type: 'model', input, id: `by-hand-${crypto.randomUUID()}` };
        const { status, result } = await rpc(world, 'weft.workflows.start', params, headers);
        return { status, id: result?.['id'] };
      },
    ],
    [
      'weft.workflows.startorsignal',
      async (world, { input }, headers) => {
        const id = `by-hand-${crypto.randomUUID()}`;
        const params = { type: 'model', input, id, signalName: 'any', signalId: id };
        const answered = await rpc(world, 'weft.workflows.startorsignal', params, headers);
        return { status: answered.status, id: answered.result?.['id'] };
      },
    ],
    [
      'weft.workflows.fork',
      async (world, { run }, headers) => {
        // Its first checkpoint, from which the Activity runs again.
        const params = { workflowId: modelWorkflowId(run, 0), fromStep: 1 };
        const { status, result } = await rpc(world, 'weft.workflows.fork', params, headers);
        return { status, id: result?.['id'] };
      },
    ],
    [
      'weft.schedules.create',
      async (world, { input }, headers) => {
        const params = { type: 'model', input, every: '1h', id: `daily-${crypto.randomUUID()}` };
        const { status, result } = await rpc(world, 'weft.schedules.create', params, headers);
        if (result === undefined) return { status, id: undefined };
        const fired = await rpc(world, 'weft.schedules.runnow', { scheduleId: result['id'] });
        return { status, id: fired.result?.['workflowId'] };
      },
    ],
    [
      'POST /v1/workflows',
      async (world, { input }, headers) => {
        const sent = { type: 'model', input, id: `by-hand-${crypto.randomUUID()}` };
        const { status, body } = await post(world, '/v1/workflows', sent, headers);
        return { status, id: body['id'] as string | undefined };
      },
    ],
    [
      'POST /v1/workflows/:id/fork',
      async (world, { run }, headers) => {
        const path = `/v1/workflows/${encodeURIComponent(modelWorkflowId(run, 0))}/fork`;
        const { status, body } = await post(world, path, { fromStep: 1 }, headers);
        return { status, id: body['id'] as string | undefined };
      },
    ],
  ];

  const finished = async (world: ModelWorld, id: string) => {
    const { engine } = world.host();
    await waitUntil(async () => {
      const state = await engine.get(id);
      return state?.status === 'completed' || state?.status === 'failed';
    });
    return pluck(engine.get(id), 'result');
  };

  test.each(ROUTES)('%s under another ID queues nothing', async (name, send) => {
    const step = await answeredStep(solo);
    const before = await tasksFor(solo, step.own);
    const { status, id } = await send(solo, step);
    expect(status).toBeLessThan(300);
    expect(id).toBeString();
    // Bureau ends what a schedule starts when it isn't an agent, before the workflow's body runs.
    expect(await finished(solo, id!)).toEqual(
      name === 'weft.schedules.create'
        ? undefined
        : { version: 1, status: 'failed', code: 'worker-refused' },
    );
    expect(await tasksFor(solo, step.own)).toEqual(before);
    expect(step.calls).toHaveLength(1);
  });

  test('weft.workflows.start under the ID its input names pays once', async () => {
    const { calls, input } = await answeredStep(solo);
    const run = crypto.randomUUID();
    const id = modelWorkflowId(run, 0);
    const params = { type: 'model', input: { ...input, run }, id };
    expect(await rpc(solo, 'weft.workflows.start', params)).toMatchObject({ result: { id } });
    expect(await finished(solo, id)).toMatchObject({ status: 'answered', answer: completed() });
    // The same ID again is no second step.
    expect(await pluck(rpc(solo, 'weft.workflows.start', params), 'result')).toBeUndefined();
    expect(calls).toHaveLength(2);
  });

  test('weft.workflows.bulk.retryfailed finds no step that was refused', async () => {
    const own = await pairedAt(solo);
    const { calls } = await connected(solo, own, async () => {
      throw new Error('grant_revoked');
    });
    const run = await solo.ask();
    expect(await solo.ending(run)).toMatchObject({ error: expect.stringContaining('refused') });
    const before = await tasksFor(solo, own);
    const method = 'weft.workflows.bulk.retryfailed';
    const looked = await rpc(solo, method, { type: 'model', dryRun: true });
    const { confirmationToken } = looked.result!;
    expect(confirmationToken).toBeString();
    const retried = await rpc(solo, method, { type: 'model', confirmationToken });
    expect(retried.result).toBeDefined();
    expect(JSON.stringify([looked.result, retried.result])).not.toContain(run);
    expect(await stepOf(solo, run)).toMatchObject({ status: 'completed' });
    expect(await tasksFor(solo, own)).toEqual(before);
    expect(calls).toHaveLength(1);
  });

  test('is refused to everyone on an install with members', async () => {
    const step = await answeredStep(shared);
    const before = await tasksFor(shared, step.own);
    const callers: readonly [string, Headers][] = [
      ['nobody', {}],
      ['a member', { 'x-api-key': 'bob' }],
      ['an administrator', { 'x-api-key': 'admin' }],
      ['the paired Worker', proof(step.own.key)],
      ['another pairing key', proof(newKey())],
    ];
    const matching: (typeof ROUTES)[number] = [
      'weft.workflows.start under the ID its input names',
      async (world, { input }, headers) => {
        const run = crypto.randomUUID();
        const params = { type: 'model', input: { ...input, run }, id: modelWorkflowId(run, 0) };
        const { status, result } = await rpc(world, 'weft.workflows.start', params, headers);
        return { status, id: result?.['id'] };
      },
    ];
    for (const [caller, headers] of callers)
      for (const [route, send] of [...ROUTES, matching])
        expect([caller, route, await send(shared, step, headers)]).toEqual([
          caller,
          route,
          // Without a credential there is nobody to forbid it to.
          { status: caller === 'nobody' ? 401 : 403, id: undefined },
        ]);
    expect(await tasksFor(shared, step.own)).toEqual(before);
    expect(step.calls).toHaveLength(1);
  });
});

test('nothing of a step stays once its chat is deleted', async () => {
  const world = await modelWorld();
  cleanups.push(world.close);
  const asked = 'planted-question-of-the-chat';
  const answer = 'planted-answer-of-the-worker';
  const own = await pairedAt(world);
  await connected(world, own, async () => completed(answer));
  // The audit log keeps the title of a deleted chat, which is how its first message begins.
  const run = await world.ask(`${'What is two and two? '.repeat(50)}${asked}`);
  expect(await world.ending(run)).toMatchObject({ content: answer });
  const holding = async (words: string) => {
    const keys: string[] = [];
    for await (const [key, value] of world.storage().scan(''))
      if (`${decodeURIComponent(key)}\n${new TextDecoder().decode(value)}`.includes(words))
        keys.push(key);
    return keys;
  };
  const [task] = await tasksOf(world, run);
  const { contextId } = (await world.host().bureau.tasks.get(run))!;
  await waitUntil(async () => {
    const chat = await world.host().bureau.contexts.get(contextId);
    return JSON.stringify(chat).includes(answer);
  });
  for (const words of [asked, answer, task!.operationId])
    expect(await holding(words)).not.toEqual([]);

  await world.host().bureau.contexts.delete(contextId);
  await waitUntil(async () => (await stepOf(world, run)) === null);
  const left: Record<string, string[]> = {};
  for (const words of [asked, answer, task!.operationId]) left[words] = await holding(words);
  expect(left).toEqual({ [asked]: [], [answer]: [], [task!.operationId]: [] });
});

describe('two hosts on one storage, with the Worker at A and the run at B', () => {
  type Ticking = ModelWorld & { readonly tick: (every: number) => void };
  let storage: SharedStorage;
  let a: Ticking;
  let b: Ticking;
  beforeAll(async () => {
    storage = new SharedStorage();
    a = await withTicks(() => modelWorld({ storage }));
    b = await withTicks(() => modelWorld({ storage, workspaceId: a.workspaceId }));
  });
  afterEach(() => {
    b.codes.length = 0;
    a.seams.failWrites = false;
  });
  afterAll(async () => {
    await Promise.all([a.close(), b.close()]);
  });

  /** A new Worker paired at A, which is what B's later steps are sent to. */
  async function pairedForB() {
    const own = await pairedPeer(a, 'local');
    a.choose(own);
    b.choose(own);
    return own;
  }

  /**
   * What each host does by itself: A offers waiting tasks again, and B looks at its steps, and in
   * storage for an answer another host accepted.
   */
  function look(): void {
    a.tick(60_000);
    b.tick(10_000);
    b.tick(5_000);
  }

  /** How a run ends at `world`, while the hosts go on looking. */
  async function endingAt(world: ModelWorld, run: string, looks: () => void) {
    await waitUntil(
      async () => {
        looks();
        const task = await world.host().bureau.tasks.get(run);
        return ['completed', 'failed', 'canceled'].includes(task!.status);
      },
      { message: 'the run to end' },
    );
    return world.ending(run);
  }
  const endingAtB = (run: string) => endingAt(b, run, look);

  const weftAtA = async (method: string, own: Peer) => {
    const response = await fetch(new URL('/jsonrpc', a.host().url), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method,
        params: { workerId: own.installationId },
      }),
    });
    expect(await response.json()).toHaveProperty('result');
  };

  test('the Worker answers after one call', async () => {
    const own = await pairedForB();
    const { calls } = await connected(a, own);
    expect(await endingAtB(await b.ask())).toEqual({ status: 'completed', content: 'Four.' });
    expect(calls).toHaveLength(1);
  });

  test('B waits for a Worker that is nowhere, and goes on once it is at A', async () => {
    const own = await pairedForB();
    const run = await waiting(b, () => b.ask());
    look();
    expect(await stepOf(b, run)).toBeNull();
    const { calls } = await connected(a, own);
    expect(await endingAtB(run)).toEqual({ status: 'completed', content: 'Four.' });
    expect(calls).toHaveLength(1);
  });

  test('a Worker that is draining at A gets the task once it takes work again', async () => {
    const own = await pairedForB();
    const { calls } = await connected(a, own);
    await weftAtA('weft.workers.drain', own);
    const run = await b.ask();
    await taskIn(b, run, 'queued');
    look();
    await quietFor(100);
    expect(await tasksOf(b, run)).toMatchObject([{ state: 'queued' }]);
    expect(calls).toEqual([]);
    await weftAtA('weft.workers.resume', own);
    expect(await endingAtB(run)).toEqual({ status: 'completed', content: 'Four.' });
    expect(calls).toHaveLength(1);
  });

  const AGAIN = 'This Worker was paired again. Run the agent again.';
  /** Each way access ends, with how a step that still waits ends. */
  const ELSEWHERE: readonly [string, (own: Peer) => Promise<unknown>, string, string][] = [
    [
      'access is removed at A',
      (own) => a.revoke(own.installationId, 'local'),
      'worker-not-paired',
      NOT_PAIRED,
    ],
    [
      'access is removed at B',
      (own) => b.revoke(own.installationId, 'local'),
      'worker-not-paired',
      NOT_PAIRED,
    ],
    [
      'the Worker is paired again at B',
      async (own) => {
        await b.revoke(own.installationId, 'local');
        await pairAgain(b, await movedTo(b, storage, own), 'local');
      },
      'worker-paired-again',
      AGAIN,
    ],
    [
      'its key is changed at B',
      async (own) => {
        const there = await movedTo(b, storage, own);
        expect(await pluck(there.rotate(newKey()), 'json')).toEqual({ ok: true });
      },
      'worker-paired-again',
      AGAIN,
    ],
  ];

  test.each(ELSEWHERE)('%s while the step waits', async (_name, end, code, error) => {
    const own = await pairedForB();
    const read = heldRead(b);
    const run = await b.ask();
    await read.entered;
    await end(own);
    read.release();
    expect(await endingAtB(run)).toEqual({ status: 'completed', error });
    expect(b.codes).toEqual([code]);
    expect(await stepOf(b, run)).toBeNull();
  });

  test.each(ELSEWHERE)('%s while the task is queued and was never taken', async (_name, end) => {
    const own = await pairedForB();
    const { calls } = await connected(a, own);
    const claim = a.seams.hold('guarded', 'pairing:');
    cleanups.push(claim.release);
    const run = await b.ask();
    await taskIn(b, run, 'queued');
    a.tick(60_000);
    await claim.entered;
    await end(own);
    expect(await endingAtB(run)).toEqual({ status: 'completed', error: NOT_PAIRED });
    expect(b.codes).toEqual(['worker-not-paired']);
    claim.release();
    expect(await tasksOf(b, run)).toMatchObject([{ state: 'terminal' }]);
    expect(calls).toEqual([]);
  });

  /** A step at B whose task the Worker holds at A, and has not answered. */
  async function heldAtA() {
    const own = await pairedForB();
    const answer = barrier();
    cleanups.push(answer.release);
    const { calls, worker } = await connected(a, own, async () => {
      await answer.pause();
      return completed('the late answer');
    });
    const run = await b.ask();
    await taskIn(b, run, 'queued');
    a.tick(60_000);
    await answer.entered;
    return { own, answer, calls, worker, run };
  }

  /** The Worker's late answer leaves the step as it ended, at either host. */
  async function changesNothing({ run, answer }: { run: string; answer: { release(): void } }) {
    const before = await stepOf(b, run);
    expect(before).toMatchObject({ status: 'cancelled' });
    answer.release();
    look();
    await quietFor(100);
    for (const world of [a, b]) expect(await stepOf(world, run)).toEqual(before);
  }

  test.each(ELSEWHERE)('%s while the Worker holds the task', async (_name, end) => {
    const held = await heldAtA();
    await end(held.own);
    expect(await endingAtB(held.run)).toEqual({ status: 'completed', error: LOST });
    expect(b.codes).toEqual(['ambiguous']);
    await changesNothing(held);
    expect(held.calls).toHaveLength(1);
    // Its access is gone, so its answer isn't accepted for the task either.
    for (const world of [a, b]) {
      const [task] = await tasksOf(world, held.run);
      expect(task).toBeDefined();
      expect(task).not.toMatchObject({ status: 'completed' });
    }
  });

  test('the run is canceled at B while the Worker holds the task', async () => {
    const held = await heldAtA();
    await b.host().bureau.tasks.cancel(held.run);
    expect(await endingAtB(held.run)).toMatchObject({ status: 'cancelled' });
    await stepCanceled(b, held.run);
    await changesNothing(held);
    expect(held.calls).toHaveLength(1);
  });

  test('A was killed, and the task waits until the Worker is back at another host', async () => {
    const own = await pairedForB();
    const { worker } = await connected(a, own);
    await waitUntil(async () => {
      const rows = await a.rows(`presence:${own.installationId}`);
      return rows.length === 1;
    });
    // What a killed host leaves: a stored row that still names it.
    a.seams.failWrites = true;
    await worker.disconnect();
    const run = await b.ask();
    await taskIn(b, run, 'queued');
    const { calls } = await connected(b, await movedTo(b, storage, own));
    b.tick(60_000);
    expect(await endingAtB(run)).toEqual({ status: 'completed', content: 'Four.' });
    expect(calls).toHaveLength(1);
  });

  // The last two tests, because no other has the same two hosts after them.
  test('B stops during the call, and A takes the run over', async () => {
    const { answer, calls, run } = await heldAtA();
    await b.host().close();
    answer.release();
    // A looks for runs that no host holds any more.
    const ending = await endingAt(a, run, () => a.tick(5_000));
    expect(ending).toEqual({ status: 'completed', content: 'the late answer' });
    expect(calls).toHaveLength(1);
    await again(b);
  });

  test('A stops during the call, and the Worker answers once it is back', async () => {
    const { answer, calls, worker, run } = await heldAtA();
    await again(a);
    await back(worker);
    answer.release();
    expect(await endingAtB(run)).toEqual({ status: 'completed', content: 'the late answer' });
    expect(calls).toHaveLength(1);
  });
});
