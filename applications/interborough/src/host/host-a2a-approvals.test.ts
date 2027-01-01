/**
 * COR-3664 — a tool call an A2A caller's task waits on, on the real host: a person who manages the
 * workspace answers it, for 24 hours; it is canceled once its agent is not shared or no A2A key
 * works. Every home is a fresh directory, every key is issued in it, and only the model is a stub.
 */
import { principalFromApiKey } from '@lostgradient/backchannel';
import {
  ANONYMOUS_LOCAL_OWNER,
  resolveProviderGenerate,
  type WorkspaceMembership,
} from '@lostgradient/bureau';
import { createDefaultRuntimeServices } from '@lostgradient/lifecycle';
import { quietFor, waitUntil } from '@lostgradient/testing/wait-until';
import { createTool, type Tool } from 'armorer';
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';

import { startHost, type Host, type HostOptions } from './host.ts';
import {
  createBrowserSignIn,
  SHARED_ORIGIN,
} from './server-integration/browser-sign-in.test-support.ts';
import { writeProviderHome } from './stub-provider.ts';

const HOUR = 60 * 60 * 1000;

// A JSON-RPC body read back from the wire: each test asserts the shape it needs.
type Json = any;

const directories: string[] = [];
const hosts = new Set<Host>();
const issuers: { stop(): unknown }[] = [];

afterEach(async () => {
  model.requests = [];
  model.answers = Promise.resolve();
  model.asksNext = [];
  for (const host of hosts) await host.close();
  hosts.clear();
  for (const issuer of issuers.splice(0)) await issuer.stop();
  for (const directory of directories.splice(0)) {
    await rm(directory, { recursive: true, force: true });
  }
});

/** Real services whose clock a test moves ahead at once: the timers stay the process's own. */
function movableRuntime() {
  const runtime = createDefaultRuntimeServices();
  let ahead = 0;
  const now = () => runtime.clock.now() + ahead;
  return {
    ...runtime,
    clock: { now, nowISO: () => new Date(now()).toISOString() },
    moveTo: (milliseconds: number) => {
      ahead = milliseconds;
    },
  };
}

/**
 * Every request the model was sent, what it waits for before it answers one, and what it asks to
 * charge after a tool's result, each once, before it says that it is done.
 */
const model = {
  requests: [] as string[],
  answers: Promise.resolve() as Promise<unknown>,
  asksNext: [] as number[],
};

/** A model that asks for `charge-card` when a person spoke last, and says it is done after a tool. */
const modelClient = {
  messages: {
    create: async (body: { messages: { content: unknown }[] }) => {
      model.requests.push(JSON.stringify(body.messages));
      await model.answers;
      const blocks: unknown = body.messages.at(-1)?.content;
      const last: unknown = Array.isArray(blocks) ? blocks.at(-1) : undefined;
      const next =
        (last as { type?: string } | undefined)?.type === 'tool_result'
          ? model.asksNext.shift()
          : 4242;
      const afterTool = next === undefined;
      return {
        id: 'message-1',
        type: 'message',
        role: 'assistant',
        model: 'claude-sonnet-5',
        content: afterTool
          ? [{ type: 'text', text: 'Done.' }]
          : [
              {
                type: 'tool_use',
                id: `toolu_${crypto.randomUUID()}`,
                name: 'charge-card',
                input: { cents: next },
              },
            ],
        stop_reason: afterTool ? 'end_turn' : 'tool_use',
        stop_sequence: null,
        usage: { input_tokens: 1, output_tokens: 1 },
      };
    },
  },
};

const resolveProvider: NonNullable<HostOptions['resolveProviderGenerate']> = (
  definitions,
  provider,
  streamEventTarget,
  streaming,
) =>
  resolveProviderGenerate(
    definitions,
    Object.assign({}, provider, { client: modelClient }),
    streamEventTarget,
    streaming,
  );

const agentFile = (a2a: boolean) =>
  [
    '---',
    'name: Payer',
    'model: anthropic/sonnet',
    'tools: [charge-card]',
    `a2a: ${a2a}`,
    '---',
    'Charge the card.',
    '',
  ].join('\n');

function chargeTool(charges: number[]): Tool {
  return createTool({
    name: 'charge-card',
    version: '1.0.0',
    description: 'Charge a payment card',
    input: z.object({ cents: z.number() }),
    metadata: { mutates: true },
    async execute({ cents }) {
      charges.push(cents);
      return { charged: cents };
    },
  });
}

/** One home the host opens as often as a test likes, over one clock. */
async function createHome(options: Partial<HostOptions> = {}) {
  const home = await mkdtemp(join(tmpdir(), 'interborough-a2a-approvals-'));
  directories.push(home);
  await writeProviderHome(home);
  await mkdir(join(home, 'agents'), { recursive: true });
  const agentPath = join(home, 'agents', 'payer.md');
  await writeFile(agentPath, agentFile(true));
  const charges: number[] = [];
  const runtime = movableRuntime();
  const start = async (more: Partial<HostOptions> = {}): Promise<Host> => {
    const host = await startHost({
      environment: { INTERBOROUGH_HOME: home },
      port: 0,
      runtime,
      resolveProviderGenerate: resolveProvider,
      extraTools: { 'charge-card': chargeTool(charges) },
      ...options,
      ...more,
    });
    hosts.add(host);
    return host;
  };
  const stop = async (host: Host): Promise<void> => {
    hosts.delete(host);
    await host.close();
  };
  return { home, agentPath, charges, runtime, start, stop };
}

/** An API key, or the session of a person who signed in. Without either, a page of the host's own. */
type Caller = string | { readonly cookie: string } | undefined;

function headersOf(host: Host, caller: Caller): Record<string, string> {
  if (caller === undefined) return { origin: host.url.origin };
  if (typeof caller === 'string') return { 'x-api-key': caller };
  return { cookie: caller.cookie, host: new URL(SHARED_ORIGIN).host, origin: SHARED_ORIGIN };
}

async function post(host: Host, path: string, body: unknown, caller?: Caller): Promise<Json> {
  const response = await fetch(new URL(path, host.url), {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'A2A-Version': '1.0',
      ...headersOf(host, caller),
    },
    body: JSON.stringify(body),
  });
  return response.json().catch(() => ({ status: response.status }));
}

const rpc = (host: Host, path: string, method: string, params: unknown, caller?: Caller) =>
  post(host, path, { jsonrpc: '2.0', id: 1, method, params }, caller);

/** What `method` answers `caller`, which must not be refused. */
async function call(host: Host, caller: Caller, method: string, params: object): Promise<Json> {
  const answered = await rpc(host, '/bureau/jsonrpc', method, params, caller);
  expect(answered.error).toBeUndefined();
  return answered.result;
}

/** What an A2A key may hold: it can also be one that only reads. */
const KEY_SCOPES = [['bureau.assets:read', 'bureau.assets:write'], ['bureau.assets:read']] as const;

async function issueKey(host: Host, more: { expiresAt?: number; scopes?: readonly string[] } = {}) {
  const issued = await rpc(host, '/host/api-keys/jsonrpc', 'api.keys.issue', {
    subject: 'a2a',
    label: 'A client',
    scopes: KEY_SCOPES[0],
    ...more,
  });
  return issued.result as { id: string; secret: string };
}

const revokeKey = (host: Host, id: string) =>
  rpc(host, '/host/api-keys/jsonrpc', 'api.keys.revoke', { id });

/** Approves as `caller`, or as the local owner without one: what was decided, or how it was refused. */
async function decide(host: Host, id: string, caller?: Caller): Promise<string | undefined> {
  const answered = await rpc(
    host,
    '/bureau/jsonrpc',
    'bureau.reviews.resolve',
    { id, decision: 'approve' },
    caller,
  );
  if (answered.error?.data?.httpStatus === 404) return 'NOT_FOUND';
  return answered.result?.decision ?? answered.error?.message ?? answered.error;
}

/** What a late answer is told by the Reviews of a host whose run was canceled. */
const closedByCancel = (runId: string, reviewId: string): string =>
  `Run "${runId}" was canceled, so review "${reviewId}" is closed`;

const deny = (host: Host, id: string, reason: string, caller?: Caller) =>
  rpc(host, '/bureau/jsonrpc', 'bureau.reviews.resolve', { id, decision: 'deny', reason }, caller);

const pendingIds = async (host: Host): Promise<string[]> => {
  const pending = await host.bureau.reviews.listPending();
  return pending.map(({ id }) => id);
};

/** Waits for a call to wait, and answers with its review. */
async function firstPending(host: Host): Promise<string> {
  let ids: string[] = [];
  await waitUntil(
    async () => {
      ids = await pendingIds(host);
      return ids.length > 0;
    },
    { message: 'a call to wait' },
  );
  return ids[0]!;
}

/** What Done lists for `caller`: each review's id, how it ended, and the name of who decided it. */
async function decidedReviews(host: Host, caller?: Caller): Promise<Json[]> {
  const params = { status: 'resolved' };
  const answered = await rpc(host, '/bureau/jsonrpc', 'bureau.reviews.list', params, caller);
  return (answered.result?.reviews ?? []).map((review: Json) => [
    review.id,
    review.status,
    review.resolution?.decidedByName,
  ]);
}

async function stateOf(host: Host, taskId: string): Promise<string | undefined> {
  const task = await host.bureau.tasks.get(taskId);
  return task?.status;
}

/** Rewrites what the host's store holds, as another version of it would have left it. */
async function rewriteRecords(
  host: Host,
  rewrite: (record: string, at: string) => string,
): Promise<void> {
  const store = host.bureau.internals.kv!;
  let rewritten = 0;
  for (const at of await store.list('')) {
    // The engine keeps its own records beside these, and they are not text.
    const record = await store.get(at).catch(() => null);
    if (record === null) continue;
    const next = rewrite(record, at);
    if (next === record) continue;
    await store.set(at, next);
    rewritten += 1;
  }
  expect(rewritten).toBeGreaterThan(0);
}

/** A task a caller with `key` begins. */
async function sendOverA2A(
  host: Host,
  key: string | undefined,
  agent = 'payer',
  contextId?: string,
  callerName?: string,
): Promise<string> {
  const sent = await rpc(
    host,
    `/bureau/a2a/${agent}`,
    'SendMessage',
    {
      message: {
        messageId: crypto.randomUUID(),
        ...(contextId === undefined ? {} : { contextId }),
        role: 'ROLE_USER',
        parts: [{ text: 'Charge it' }],
        ...(callerName === undefined ? {} : { metadata: { callerName } }),
      },
      configuration: { returnImmediately: true },
    },
    key,
  );
  return sent.result.task.id as string;
}

/** The task as its caller reads it once the agent is done, which goes on after each decision. */
async function endedTask(host: Host, key: string, id: string, agent = 'payer'): Promise<Json> {
  let task: Json;
  await waitUntil(
    async () => {
      const answer = await rpc(host, `/bureau/a2a/${agent}`, 'GetTask', { id }, key);
      task = answer.result;
      return task.status.state === 'TASK_STATE_COMPLETED';
    },
    { message: 'the agent to end the task' },
  );
  return task;
}

/** A task a caller with `key` began, once its call waits. */
async function askOverA2A(
  host: Host,
  key: string | undefined,
  agent = 'payer',
  callerName?: string,
) {
  const taskId = await sendOverA2A(host, key, agent, undefined, callerName);
  let reviewId = '';
  await waitUntil(
    async () => {
      const pending = await host.bureau.reviews.listPending();
      reviewId = pending.find((review) => review.runId === taskId)?.id ?? '';
      return reviewId !== '';
    },
    { message: 'the call to wait for a person' },
  );
  return { taskId, reviewId };
}

/** What `answer` says, without its random identifiers, whose digits can spell an amount. */
const wordsOf = (answer: unknown): string =>
  JSON.stringify(answer).replaceAll(/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/g, '');

async function shareSetting(host: Host, record: Record<string, boolean> | null): Promise<void> {
  const { revision } = await host.bureau.settings.get();
  const changed = await host.bureau.settings.update(
    { 'a2a.agents': record },
    { expectedRevision: revision },
  );
  expect(changed.outcome).toBe('applied');
}

describe('a call an A2A caller’s task waits on', () => {
  test('is the owner’s to answer in Reviews, for 24 hours and over a restart', async () => {
    const { charges, runtime, start, stop } = await createHome();
    const first = await start();
    const key = await issueKey(first);
    const asked = await askOverA2A(first, key.secret);
    const later = await askOverA2A(first, key.secret);
    expect(await stateOf(first, asked.taskId)).toBe('input-required');
    const seen = await rpc(first, '/bureau/a2a/payer', 'GetTask', { id: asked.taskId }, key.secret);
    expect(seen.result.status.state).toBe('TASK_STATE_WORKING');

    expect(await decide(first, asked.reviewId, key.secret)).toBe('NOT_FOUND');
    expect(charges).toEqual([]);

    await stop(first);
    runtime.moveTo(23 * HOUR);
    const second = await start();
    const listed = await rpc(second, '/bureau/jsonrpc', 'bureau.reviews.list', {
      status: 'pending',
    });
    expect(listed.result.reviews.map((review: Json) => [review.id, review.caller])).toEqual(
      expect.arrayContaining([[asked.reviewId, { task: true }]]),
    );
    expect(await decide(second, asked.reviewId)).toBe('approve');
    await waitUntil(async () => (await stateOf(second, asked.taskId)) === 'completed', {
      message: 'the approved call to end its task',
    });
    expect(charges).toEqual([4242]);

    runtime.moveTo(25 * HOUR);
    expect(await decide(second, later.reviewId)).not.toBe('approve');
    expect(charges).toEqual([4242]);
  });

  test('is the owner’s for 24 hours when the key only reads', async () => {
    const { charges, runtime, start } = await createHome();
    const host = await start();
    const key = await issueKey(host, { scopes: KEY_SCOPES[1] });
    const { taskId, reviewId } = await askOverA2A(host, key.secret);
    const late = await askOverA2A(host, key.secret);
    runtime.moveTo(23 * HOUR);

    expect(await decide(host, reviewId, key.secret)).toBe('NOT_FOUND');
    expect(await decide(host, reviewId)).toBe('approve');

    await waitUntil(async () => (await stateOf(host, taskId)) === 'completed', {
      message: 'the approved call to end its task',
    });
    runtime.moveTo(25 * HOUR);
    expect(await decide(host, late.reviewId)).not.toBe('approve');
    expect(charges).toEqual([4242]);
  });

  test.each([
    ['an approval', (host: Host, id: string) => decide(host, id)],
    ['a denial', (host: Host, id: string) => deny(host, id, 'Not this card')],
    [
      'an expiry',
      async (host: Host, _id: string, runtime: Home['runtime']) => {
        runtime.moveTo(25 * HOUR);
        await host.bureau.maintain();
      },
    ],
  ] as const)('goes on after %s, and ends with the agent’s answer', async (_ended, end) => {
    const { runtime, start } = await createHome();
    const host = await start();
    const key = await issueKey(host);
    const { taskId, reviewId } = await askOverA2A(host, key.secret);
    const asked = model.requests.length;

    await end(host, reviewId, runtime);

    const result = await endedTask(host, key.secret, taskId);
    expect(result.status.message.parts).toEqual([{ text: 'Done.' }]);
    expect(wordsOf(result)).not.toMatch(/charge-card|4242|approv|den(?:y|ied)|this card/i);
    // One turn follows, which is given what came of the call and not the owner's words.
    expect(model.requests).toHaveLength(asked + 1);
    expect(model.requests.at(-1)).not.toContain('this card');
  });

  test('reads as expired in Reviews from its deadline, the same before and after the Bureau records it', async () => {
    const { runtime, start } = await createHome();
    const host = await start();
    const key = await issueKey(host);
    const { reviewId } = await askOverA2A(host, key.secret);
    const read = async (id = reviewId, caller?: Caller) => {
      const answered = await rpc(host, '/bureau/jsonrpc', 'bureau.reviews.get', { id }, caller);
      return answered.result ?? answered.error?.data?.httpStatus;
    };
    const waiting = await read();
    expect(waiting.status).toBe('pending');

    runtime.moveTo(24 * HOUR + 1_000);
    const before = await read();
    expect(await read(reviewId, key.secret)).toBe(404);
    await host.bureau.maintain();
    const after = await read();

    for (const review of [before, after]) {
      expect(review.status).toBe('expired');
      expect(review.approval.action.expiresAt).toBe(waiting.approval.action.expiresAt);
    }
    expect(before.resolution.decidedAt).toBe(Date.parse(waiting.approval.action.expiresAt));
  });

  test('keeps the note of a denial from its agent, also once the caller writes again', async () => {
    const { start } = await createHome();
    const host = await start();
    const key = await issueKey(host);
    const { taskId, reviewId } = await askOverA2A(host, key.secret);
    await deny(host, reviewId, 'Not this card');
    const { contextId } = await endedTask(host, key.secret, taskId);
    const asked = model.requests.length;

    await sendOverA2A(host, key.secret, 'payer', contextId);

    await waitUntil(() => model.requests.length > asked, { message: 'the agent’s next turn' });
    expect(model.requests.join()).not.toContain('Not this card');
    const review = await rpc(host, '/bureau/jsonrpc', 'bureau.reviews.get', { id: reviewId });
    expect(review.result.resolution.reason).toBe('Not this card');
  });

  test('is a new request when its task had the same call decided, and says how', async () => {
    model.asksNext = [4242, 1, 4242];
    const { charges, start } = await createHome();
    const host = await start();
    const key = await issueKey(host);
    const { taskId, reviewId } = await askOverA2A(host, key.secret, 'payer', 'Nightly planner');
    const waiting = async (): Promise<Json> => {
      await firstPending(host);
      const listed = await call(host, undefined, 'bureau.reviews.list', { status: 'pending' });
      const [review] = listed.reviews;
      const read = await call(host, undefined, 'bureau.reviews.get', { id: review.id });
      expect(read.caller).toEqual(review.caller);
      return review;
    };
    const of = { name: 'Nightly planner', task: true };
    const first = await waiting();
    expect([first.id, first.caller]).toEqual([reviewId, of]);
    await deny(host, reviewId, 'Not this card');

    const second = await waiting();
    expect(second.id).not.toBe(reviewId);
    expect(second.caller).toEqual({
      ...of,
      earlierDecision: { decision: 'deny', decidedAt: expect.any(Number) },
    });
    await decide(host, second.id);
    // Another amount is another call.
    const third = await waiting();
    expect(third.caller).toEqual(of);
    await decide(host, third.id);
    // The latest decision on the call is the one it says.
    const fourth = await waiting();
    expect(fourth.caller.earlierDecision.decision).toBe('approve');
    await deny(host, fourth.id, 'Enough');
    await endedTask(host, key.secret, taskId);

    expect(charges).toEqual([4242, 1]);
    const { reviews } = await call(host, undefined, 'bureau.reviews.list', { status: 'resolved' });
    expect(reviews.map(({ caller }: Json) => caller)).toEqual([of, of, of, of]);
    // The caller's next task asks the same, and is another task.
    const next = await askOverA2A(host, key.secret, 'payer', 'Nightly planner');
    const asked = await waiting();
    expect([asked.id, asked.caller]).toEqual([next.reviewId, of]);
  });

  /** What `host` notified of each approval and question: whose it is, its title and its body. */
  const notified = async (host: Host): Promise<Json[]> => {
    const told: Json[] = [];
    for (const owner of [ANONYMOUS_LOCAL_OWNER, 'api-key:a2a', 'owner:admin']) {
      const { notifications } = await host.bureau.notifications.list({ owner });
      for (const { kind, title, body } of notifications) {
        if (kind === 'review.waiting') told.push([owner, title, body]);
      }
    }
    return told;
  };

  /** A Codex run of `runId` asks for a command to be approved. */
  const askForChild = (host: Host, runId: string): void => {
    void host.bureau.childApprovals.request({
      parentRunId: runId,
      childRunId: 'codex-1',
      requestId: '7',
      protocol: 'codex',
      action: 'command',
      command: 'ls',
      cwd: '/work',
      reason: 'look around',
      prompt: 'Codex asks to run ls',
      signal: new AbortController().signal,
    });
  };

  test.each([
    ['its name', 'Nightly planner', 'Asked by remote agent “Nightly planner”'],
    ['no name', undefined, 'Asked by a remote agent'],
  ] as const)(
    'notifies the local owner, by %s, and so does its child’s',
    async (_named, name, body) => {
      const { start } = await createHome();
      const host = await start();
      const key = await issueKey(host);
      const { taskId } = await askOverA2A(host, key.secret, 'payer', name);
      askForChild(host, taskId);
      const each = [ANONYMOUS_LOCAL_OWNER, 'Payer needs your approval', body];
      let told: unknown[] = [];
      await waitUntil(
        async () => {
          told = await notified(host);
          return told.length > 1;
        },
        { message: 'both to be told' },
      );
      expect(told).toEqual([each, each]);
    },
  );

  test('notifies nobody on a host with members', async () => {
    const { host, key, signIn } = await membersHome();
    const { taskId } = await askOverA2A(host, key.secret, 'payer', 'Nightly planner');
    askForChild(host, taskId);
    await waitUntil(
      async () => {
        const waiting = await pendingIds(host);
        return waiting.length > 1;
      },
      { message: 'both calls to wait' },
    );
    const admin = await signIn('admin');
    const inbox = await call(host, admin, 'bureau.reviews.list', { status: 'pending' });
    expect(inbox.total).toBe(2);
    await quietFor(100);
    expect(await notified(host)).toEqual([]);
  });

  test('is decided over the API as the local owner', async () => {
    const { charges, start } = await createHome();
    const host = await start();
    const key = await issueKey(host);
    const { reviewId } = await askOverA2A(host, key.secret);

    const decided = await post(host, `/api/reviews/${encodeURIComponent(reviewId)}/decision`, {
      decision: 'approve',
    });

    expect(decided.decision).toBe('approve');
    await waitUntil(() => charges.length > 0, { message: 'the approved call to run' });
  });

  test('is the owner’s for the agent’s usual time when they called it without a key', async () => {
    const { charges, runtime, start } = await createHome();
    const host = await start();
    const kept = await askOverA2A(host, undefined);
    const late = await askOverA2A(host, undefined);
    expect(await decide(host, kept.reviewId)).toBe('approve');
    await waitUntil(() => charges.length > 0, { message: 'the approved call to run' });
    runtime.moveTo(HOUR);
    expect(await decide(host, late.reviewId)).not.toBe('approve');
    expect(charges).toEqual([4242]);
  });
});

type Home = Awaited<ReturnType<typeof createHome>>;

/** Each way a waiting call loses its caller: what a person does to the host or its home. */
const WITHDRAWALS: readonly {
  readonly what: string;
  /** Applied to the running host. */
  readonly running: (home: Home, host: Host, keyId: string) => Promise<unknown>;
  /** Applied while the host is stopped, where that can happen; otherwise just before it stops. */
  readonly stopped?: (home: Home) => Promise<unknown>;
}[] = [
  {
    what: 'its agent is unshared in Settings',
    running: (_home, host) => shareSetting(host, { payer: false }),
  },
  {
    what: 'its agent’s file stops sharing it',
    running: async ({ agentPath }, host) => {
      await writeFile(agentPath, agentFile(false));
      await host.bureau.agents.refresh();
    },
    stopped: ({ agentPath }) => writeFile(agentPath, agentFile(false)),
  },
  {
    what: 'its agent is deleted',
    running: async ({ agentPath }, host) => {
      await rm(agentPath);
      await host.bureau.agents.refresh();
    },
    stopped: ({ agentPath }) => rm(agentPath),
  },
  { what: 'the last A2A key is revoked', running: (_home, host, id) => revokeKey(host, id) },
];

describe('a waiting call is canceled', () => {
  for (const { what, running, stopped } of WITHDRAWALS) {
    test(`with its task when ${what} while the host runs`, async () => {
      const home = await createHome();
      const host = await home.start();
      const key = await issueKey(host);
      const { taskId, reviewId } = await askOverA2A(host, key.secret);

      await running(home, host, key.id);

      await waitUntil(async () => (await stateOf(host, taskId)) === 'canceled', {
        message: 'the task to be canceled',
      });
      expect(await pendingIds(host)).toEqual([]);
      expect(await decide(host, reviewId)).toBe(closedByCancel(taskId, reviewId));
      expect(home.charges).toEqual([]);
    });

    if (stopped === undefined) continue;
    test(`at the next start when ${what} while the host is stopped`, async () => {
      const home = await createHome();
      const first = await home.start();
      const key = await issueKey(first);
      const { taskId, reviewId } = await askOverA2A(first, key.secret);
      await home.stop(first);

      await stopped(home);
      const host = await home.start();

      expect(await stateOf(host, taskId)).toBe('canceled');
      expect(await pendingIds(host)).toEqual([]);
      expect(await decide(host, reviewId)).toBe(closedByCancel(taskId, reviewId));
      expect(home.charges).toEqual([]);
    });
  }

  test('when the last A2A key has expired and a person answers it', async () => {
    const { charges, runtime, start } = await createHome();
    const host = await start();
    const key = await issueKey(host, { expiresAt: runtime.clock.now() + HOUR });
    const { taskId, reviewId } = await askOverA2A(host, key.secret);
    runtime.moveTo(2 * HOUR);

    expect(await decide(host, reviewId)).toBe('NOT_FOUND');

    expect(await stateOf(host, taskId)).toBe('canceled');
    expect(await pendingIds(host)).toEqual([]);
    expect(charges).toEqual([]);
  });

  test('by the host’s maintenance once the last A2A key has expired, with nobody answering', async () => {
    const { charges, runtime, start } = await createHome();
    const host = await start();
    const key = await issueKey(host, { expiresAt: runtime.clock.now() + HOUR });
    const { taskId } = await askOverA2A(host, key.secret);
    await host.bureau.maintain();
    expect(await stateOf(host, taskId)).toBe('input-required');
    runtime.moveTo(2 * HOUR);

    await host.bureau.maintain();

    expect(await stateOf(host, taskId)).toBe('canceled');
    expect(await pendingIds(host)).toEqual([]);
    expect(charges).toEqual([]);
  });

  test('at the next start when the last A2A key expired while the host was stopped', async () => {
    const { charges, runtime, start, stop } = await createHome();
    const first = await start();
    const key = await issueKey(first, { expiresAt: runtime.clock.now() + HOUR });
    const { taskId } = await askOverA2A(first, key.secret);
    await stop(first);
    runtime.moveTo(2 * HOUR);

    const host = await start();

    expect(await stateOf(host, taskId)).toBe('canceled');
    expect(await pendingIds(host)).toEqual([]);
    expect(charges).toEqual([]);
  });

  test('at the next start once Accept A2A calls is off', async () => {
    const { start, stop } = await createHome();
    const first = await start();
    const key = await issueKey(first);
    const { taskId } = await askOverA2A(first, key.secret);
    const { revision } = await first.bureau.settings.get();
    await first.bureau.settings.update({ 'a2a.enabled': false }, { expectedRevision: revision });
    expect(await stateOf(first, taskId)).toBe('input-required');
    await stop(first);

    const host = await start();

    expect(await stateOf(host, taskId)).toBe('canceled');
    expect(await pendingIds(host)).toEqual([]);
  });

  test('when its agent asks after it is unshared', async () => {
    const { charges, start } = await createHome();
    const host = await start();
    const key = await issueKey(host);
    const working = Promise.withResolvers<void>();
    model.answers = working.promise;
    const taskId = await sendOverA2A(host, key.secret);
    await waitUntil(() => model.requests.length > 0, { message: 'the agent’s model to work' });
    await shareSetting(host, { payer: false });

    working.resolve();

    await waitUntil(async () => (await stateOf(host, taskId)) === 'canceled', {
      message: 'the task to be canceled',
    });
    expect(await pendingIds(host)).toEqual([]);
    expect(charges).toEqual([]);
  });

  test('and reads as canceled to its owner while its agent is not shared', async () => {
    const { start } = await createHome();
    const host = await start();
    const key = await issueKey(host);
    const { taskId, reviewId } = await askOverA2A(host, key.secret);
    await shareSetting(host, { payer: false });
    await waitUntil(async () => (await stateOf(host, taskId)) === 'canceled', {
      message: 'the task to be canceled',
    });

    const read = (caller?: Caller) =>
      rpc(host, '/bureau/jsonrpc', 'bureau.reviews.get', { id: reviewId }, caller);
    const own = await read();
    expect(own.result?.status).toBe('canceled');
    const theirs = await read(key.secret);
    expect(theirs.error?.data?.httpStatus).toBe(404);
  });

  test('and stays canceled when its agent is shared again', async () => {
    const { charges, start } = await createHome();
    const host = await start();
    const key = await issueKey(host);
    const { taskId, reviewId } = await askOverA2A(host, key.secret);
    await shareSetting(host, { payer: false });
    await waitUntil(async () => (await stateOf(host, taskId)) === 'canceled', {
      message: 'the task to be canceled',
    });

    await shareSetting(host, { payer: true });

    expect(await decide(host, reviewId)).toBe(closedByCancel(taskId, reviewId));
    expect(await stateOf(host, taskId)).toBe('canceled');
    expect(charges).toEqual([]);
  });

  test('at the next start when its task ended as canceled before the call was closed', async () => {
    const { charges, start, stop } = await createHome();
    const first = await start();
    const key = await issueKey(first);
    const { taskId, reviewId } = await askOverA2A(first, key.secret);
    const ended = {
      at: new Date().toISOString(),
      status: 'canceled',
      finishReason: 'aborted',
      message: null,
    };
    await rewriteRecords(first, (record, at) =>
      at === `bureau-task:v1:${taskId}`
        ? JSON.stringify({ ...JSON.parse(record), settled: ended })
        : record,
    );
    await stop(first);

    const host = await start();

    expect(await stateOf(host, taskId)).toBe('canceled');
    expect(await pendingIds(host)).toEqual([]);
    expect(await decide(host, reviewId)).toBe(closedByCancel(taskId, reviewId));
    expect(charges).toEqual([]);
  });
});

describe('a waiting call stays', () => {
  test('when one of two A2A keys is revoked, whichever began it', async () => {
    const { charges, start } = await createHome();
    const host = await start();
    const kept = await issueKey(host);
    const revoked = await issueKey(host);
    const ofKept = await askOverA2A(host, kept.secret);
    const ofRevoked = await askOverA2A(host, revoked.secret);

    await revokeKey(host, revoked.id);
    await host.bureau.internals.approvals!.closeUnanswerable();

    expect(new Set(await pendingIds(host))).toEqual(new Set([ofKept.reviewId, ofRevoked.reviewId]));
    expect(await decide(host, ofRevoked.reviewId)).toBe('approve');
    await waitUntil(() => charges.length > 0, { message: 'the approved call to run' });
  });

  test('while its agent is disabled, and when another agent is unshared', async () => {
    const { home, start } = await createHome();
    await writeFile(
      join(home, 'agents', 'other.md'),
      await readFile(join(home, 'agents', 'payer.md')),
    );
    const host = await start();
    const key = await issueKey(host);
    const { reviewId } = await askOverA2A(host, key.secret);
    await host.bureau.agents.disable('payer', { disabledBy: 'anonymous:local' });
    await shareSetting(host, { other: false });
    await host.bureau.internals.approvals!.closeUnanswerable();
    expect(await pendingIds(host)).toEqual([reviewId]);
  });

  test('decided, when its agent is unshared after the decision', async () => {
    const { charges, start } = await createHome();
    const host = await start();
    const key = await issueKey(host);
    const { taskId, reviewId } = await askOverA2A(host, key.secret);
    expect(await decide(host, reviewId)).toBe('approve');
    await waitUntil(async () => (await stateOf(host, taskId)) === 'completed', {
      message: 'the approved call to end its task',
    });

    await shareSetting(host, { payer: false });
    await host.bureau.internals.approvals!.closeUnanswerable();

    expect(await stateOf(host, taskId)).toBe('completed');
    expect(charges).toEqual([4242]);
  });
});

/**
 * A host whose workspace has an administrator and a member, and one A2A key issued before, with
 * `scopes`. A key of a member's holds `memberScopes`.
 */
async function membersHome(
  scopes: readonly string[] = KEY_SCOPES[0],
  memberScopes: readonly string[] = scopes,
) {
  const people = await createBrowserSignIn(['system:read', 'reviews:read']);
  issuers.push(people);
  const home = await createHome();
  const alone = await home.start();
  const key = await issueKey(alone, { scopes });
  const { workspaceId } = alone;
  await home.stop(alone);
  const member = (actorId: string, manages: boolean): WorkspaceMembership => ({
    version: 1,
    workspaceId,
    actorId,
    actorKind: 'user',
    owner: `owner:${actorId}`,
    displayName: `Name of ${actorId}`,
    membershipRevision: 'revision-1',
    capabilities: manages ? ['workspace:use', 'workspace:manage'] : ['workspace:use'],
  });
  const directory = new Map([
    ['admin', member('admin', true)],
    ['member', member('member', false)],
    // A service that has the administrator's own owner.
    [
      'service',
      { ...member('service', false), actorKind: 'service', owner: 'owner:admin' } as const,
    ],
  ]);
  const host = await home.start({
    workspaceId,
    workspaceAuthentication: {
      authentication: {
        // `<member>-key` is a key issued to that member.
        resolveApiKeyPrincipal: async (presented) => {
          const subject = presented.replace(/-key$/, '');
          return presented !== subject && directory.has(subject)
            ? principalFromApiKey({ subject, scopes: [...memberScopes] })
            : null;
        },
      },
      workspace: {
        workspaceId,
        resolveMembership: async ({ subject }) => directory.get(subject ?? '') ?? null,
        resolveOwnerMembership: async (owner) =>
          [...directory.values()].find((entry) => entry.owner === owner) ?? null,
      },
    },
    sharedBrowserSignIn: people.options,
  });
  /** The session of `actorId`, through the issuer's own sign-in. */
  const signIn = async (actorId: string): Promise<Caller> => ({
    cookie: await people.signIn(host.url, actorId),
  });
  return { ...home, host, key, directory, member, signIn };
}

describe('on a host with an administrator and a member', () => {
  test.each(KEY_SCOPES.map((scopes) => [scopes.join(' and '), scopes] as const))(
    'only the administrator, signed in, answers it, for a key with %s',
    async (_named, scopes) => {
      const { host, key, charges, signIn } = await membersHome(scopes);
      const { taskId, reviewId } = await askOverA2A(host, key.secret);
      const listed = async (who: Caller) => {
        const answered = await rpc(
          host,
          '/bureau/jsonrpc',
          'bureau.reviews.list',
          { status: 'pending' },
          who,
        );
        return (answered.result?.reviews ?? []).map((review: Json) => review.id);
      };

      const member = await signIn('member');
      for (const who of [member, 'member-key', 'admin-key', 'service-key', key.secret]) {
        expect([who, await listed(who)]).toEqual([who, []]);
        expect([who, await decide(host, reviewId, who)]).toEqual([who, 'NOT_FOUND']);
      }
      expect(await decide(host, reviewId)).toBe('No valid credentials provided');
      const signedOut = await post(host, `/api/reviews/${encodeURIComponent(reviewId)}/decision`, {
        decision: 'approve',
      });
      expect(signedOut.decision).toBeUndefined();
      expect(charges).toEqual([]);

      const admin = await signIn('admin');
      expect(await listed(admin)).toEqual([reviewId]);
      expect(await decide(host, reviewId, admin)).toBe('approve');
      await waitUntil(async () => (await stateOf(host, taskId)) === 'completed', {
        message: 'the approved call to end its task',
      });
      expect(charges).toEqual([4242]);
      expect(await decidedReviews(host, admin)).toEqual([[reviewId, 'approved', 'Name of admin']]);
      expect(await decidedReviews(host, member)).toEqual([]);
    },
  );

  test('only the administrator is told that a canceled call is closed', async () => {
    const { host, key, charges, signIn } = await membersHome();
    const { taskId, reviewId } = await askOverA2A(host, key.secret);
    await shareSetting(host, { payer: false });
    await waitUntil(async () => (await stateOf(host, taskId)) === 'canceled', {
      message: 'the task to be canceled',
    });
    const answer = async (id: string, who: Caller): Promise<string> => {
      const params = { id, decision: 'approve' };
      const answered = await rpc(host, '/bureau/jsonrpc', 'bureau.reviews.resolve', params, who);
      return JSON.stringify(answered.error).replaceAll(id, 'the review');
    };

    for (const who of [await signIn('member'), 'member-key', 'admin-key', key.secret]) {
      expect(await decide(host, reviewId, who)).toBe('NOT_FOUND');
      // The same answer as for a review there never was.
      const refused = await answer(reviewId, who);
      expect(refused).toBe(await answer('approval:no-run:no-call', who));
      expect(refused).not.toContain(taskId);
      expect(refused).not.toContain('canceled');
    }
    expect(await decide(host, reviewId, await signIn('admin'))).toBe(
      closedByCancel(taskId, reviewId),
    );
    expect(charges).toEqual([]);
  });

  test('each administrator reads what was decided, also once its agent is not shared', async () => {
    const { host, key, directory, member, signIn } = await membersHome();
    directory.set('second', member('second', true));
    const { reviewId } = await askOverA2A(host, key.secret);
    expect(await decide(host, reviewId, await signIn('admin'))).toBe('approve');
    await shareSetting(host, { payer: false });

    const decided = [[reviewId, 'approved', 'Name of admin']];
    expect(await decidedReviews(host, await signIn('second'))).toEqual(decided);
    expect(await decidedReviews(host, await signIn('member'))).toEqual([]);
  });

  for (const [what, sender, waits] of [
    ['asks for approval once a key sends it more', 'service-key', true],
    ['asks for none when its owner sends it more', 'admin', false],
  ] as const) {
    test(`a turn in a chat that allows everything ${what}`, async () => {
      const { host, charges, directory, member, signIn } = await membersHome(KEY_SCOPES[0], [
        'bureau.contexts:read',
        'bureau.contexts:write',
        'bureau.reviews:read',
        'bureau.reviews:resolve',
      ]);
      const admin = await signIn('admin');
      const person = { principal: 'owner:admin', origin: { kind: 'chat' } } as const;
      const greeted = await host.bureau.tasks.start('payer', 'Hello', person);
      const { contextId } = greeted;
      const first = await firstPending(host);
      const denied = await deny(host, first, 'Not yet', admin);
      expect(denied.result.decision).toBe('deny');
      await waitUntil(
        async () => {
          const chat = await host.bureau.contexts.get(contextId);
          return chat?.metadata['lastRunStatus'] === 'completed';
        },
        { message: 'the chat to be idle' },
      );
      const allowed = await host.bureau.contexts.steer(contextId, {
        id: 'allow',
        principal: 'owner:admin',
        requestedValue: { target: 'permission-mode', override: 'allow-all' },
      });
      expect(allowed.outcome).toBe('accepted');

      // The model waits, so what is sent reaches the turn while it works.
      const answers = Promise.withResolvers<void>();
      model.answers = answers.promise;
      const asked = model.requests.length;
      const { id } = await host.bureau.tasks.start('payer', 'Charge it', { ...person, contextId });
      await waitUntil(() => model.requests.length > asked, { message: 'the turn to begin' });
      const sent = await rpc(
        host,
        '/bureau/jsonrpc',
        'bureau.contexts.input',
        { contextId, input: { id: 'more-1', payload: 'And again' } },
        sender === 'admin' ? admin : sender,
      );
      expect(sent.result?.outcome).toBe('admitted');
      answers.resolve();

      if (!waits) {
        await waitUntil(async () => (await stateOf(host, id)) === 'completed', {
          message: 'the turn to end',
        });
        expect(charges).toEqual([4242, 4242]);
        expect(await pendingIds(host)).toEqual([]);
        return;
      }
      const review = await firstPending(host);
      expect(charges).toEqual([]);
      for (const who of ['service-key', 'admin-key', 'member-key']) {
        expect([who, await decide(host, review, who)]).toEqual([who, 'NOT_FOUND']);
      }

      // Another administrator may answer it and can't open the chat, whose title nothing tells them.
      directory.set('second', member('second', true));
      const second = await signIn('second');
      const ask = (who: Caller, method: string, params: object) =>
        rpc(host, '/bureau/jsonrpc', method, params, who);
      const title = 'Refund order 4471';
      const renamed = await ask(admin, 'bureau.contexts.rename', { contextId, title });
      expect(renamed.error).toBeUndefined();
      const theirs = await ask(admin, 'bureau.contexts.get', { contextId });
      expect(JSON.stringify(theirs)).toContain(title);
      const refused = await ask(second, 'bureau.contexts.get', { contextId });
      expect(refused.error.data.httpStatus).toBe(404);
      expect(JSON.stringify(refused)).not.toContain(title);
      const readBySecond = async (status: string) => {
        const listed = await ask(second, 'bureau.reviews.list', { status });
        const read = await ask(second, 'bureau.reviews.get', { id: review });
        expect(JSON.stringify([listed, read])).not.toContain(title);
        const found = listed.result.reviews.find((one: Json) => one.id === review);
        return [found.caller, read.result.caller];
      };
      expect(await readBySecond('pending')).toEqual([{ chat: true }, { chat: true }]);

      expect(await decide(host, review, second)).toBe('approve');
      await waitUntil(() => charges.length > 0, { message: 'the approved call to run' });
      expect(await readBySecond('resolved')).toEqual([{ chat: true }, { chat: true }]);
    });
  }

  test('an administrator answers it only while holding the role', async () => {
    const { host, key, charges, directory, member, signIn } = await membersHome();
    const { reviewId } = await askOverA2A(host, key.secret);
    const admin = await signIn('admin');
    directory.set('admin', member('admin', false));

    expect(await decide(host, reviewId, admin)).toBe('NOT_FOUND');

    expect(await pendingIds(host)).toEqual([reviewId]);
    expect(charges).toEqual([]);
  });

  test('a manual run of a schedule belongs to whoever started it', async () => {
    const { host, charges, signIn } = await membersHome(KEY_SCOPES[0], [
      'bureau.schedules:write',
      'bureau.reviews:read',
      'bureau.reviews:resolve',
    ]);
    const admin = await signIn('admin');
    const schedule = await call(host, admin, 'bureau.schedules.create', {
      agentName: 'payer',
      input: 'Charge it',
      spec: '30d',
    });
    for (const [caller, startedBy] of [
      ['admin-key', 'api-key'],
      [admin, undefined],
    ] as const) {
      const run = await call(host, caller, 'bureau.schedules.runnow', { scheduleId: schedule.id });
      const reviewId = await firstPending(host);
      const review = await host.bureau.reviews.get(reviewId);
      expect(review?.runId).toBe(run.taskId);
      expect(await host.bureau.internals.runStarter(run.taskId)).toBe(startedBy);
      expect(await decide(host, reviewId, 'admin-key')).toBe('NOT_FOUND');
      expect(await decide(host, reviewId, admin)).toBe('approve');
      await waitUntil(async () => (await stateOf(host, run.taskId)) === 'completed', {
        message: 'the run to end',
      });
    }
    expect(charges).toEqual([4242, 4242]);
  });

  test('a retried workflow belongs to whoever retries it', async () => {
    const { host, signIn } = await membersHome(KEY_SCOPES[0], ['bureau.workflows:write']);
    const admin = await signIn('admin');
    await call(host, admin, 'bureau.workflows.create', {
      id: 'digest',
      definition: {
        trigger: { kind: 'schedule', spec: '30d' },
        steps: [
          { kind: 'activity', handler: 'agent', input: { agent: 'payer', message: 'Charge it' } },
        ],
      },
    });
    for (const [caller, startedBy] of [
      [admin, undefined],
      ['admin-key', 'api-key'],
    ] as const) {
      const { runId } = await call(host, admin, 'bureau.workflows.start', { id: 'digest' });
      const failed = async () => {
        const run = await call(host, admin, 'bureau.workflows.runs.get', { runId });
        return run.status === 'failed';
      };
      await waitUntil(failed, { message: 'the instance to fail' });
      const { runStarter } = host.bureau.internals;
      expect(await runStarter(runId)).toBeUndefined();

      await call(host, caller, 'bureau.workflows.runs.retry', { runId });
      expect(await runStarter(runId)).toBe(startedBy);
      await waitUntil(failed, { message: 'the retried instance to end' });
    }
  });
});

test('a waiting call whose record does not say how it began is the owner’s until it expires', async () => {
  const { charges, start, stop, runtime } = await createHome();
  const first = await start();
  const key = await issueKey(first);
  const { taskId, reviewId } = await askOverA2A(first, key.secret);
  const { reviewId: other } = await askOverA2A(first, key.secret);
  // The records as a home holds them when none says who began a run.
  await rewriteRecords(first, (record) => record.replaceAll(/,"startedBy":"api-key"/g, ''));
  await stop(first);

  const host = await start();
  expect(await host.bureau.internals.runStarter(taskId)).toBe('api-key');
  expect(await decide(host, reviewId, key.secret)).toBe('NOT_FOUND');
  expect(await decide(host, reviewId)).toBe('approve');
  await waitUntil(() => charges.length > 0, { message: 'the approved call to run' });
  runtime.moveTo(25 * HOUR);
  expect(await decide(host, other)).not.toBe('approve');
  expect(charges).toEqual([4242]);
});
