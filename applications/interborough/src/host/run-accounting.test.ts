/**
 * COR-3643 — who each of the host's routes says a run billed, who may read that a run billed the
 * ChatGPT plan, and that nothing else the host answers says so. Codex, which only a one-person home
 * runs and which starts processes, is in `run-accounting.integration.test.ts`.
 */
import type { resolveProviderGenerate } from '@lostgradient/bureau';
import { definePlugin } from '@lostgradient/interborough-plugin';
import { readBackendDescriptors, withBackendDescriptors } from '@lostgradient/operative';
import { waitUntil } from '@lostgradient/testing/wait-until';
import { afterEach, describe, expect, test } from 'bun:test';

import { sharedWorkspace } from './connection-workspace.test-support.ts';
import { workspacePlugins } from './plugins.ts';
import { vendorRows } from './provider-fixtures.test-support.ts';
import { fakeProvider } from './stub-provider.ts';

type Workspace = Awaited<ReturnType<typeof sharedWorkspace>>;

const SAVED_KEY = 'sentinel-saved-key-0123456789';
const DEPLOYMENT_KEY = 'sentinel-deployment-key-0123456789';
const LOCAL = 'sentinel-local-provider';

const agentFile = (model: string) => `---\nname: Agent\nmodel: ${model}\n---\nAnswer.\n`;
const FILES = {
  'agents/keyed.md': agentFile('anthropic/sonnet'),
  'agents/localized.md': agentFile(`${LOCAL}/one`),
};

/** The shared home's agent on the plan. A file nobody is known to have written may not use it. */
const ON_THE_PLAN = 'planner';

/** A provider that declares no secret, as one for a model on this machine does. */
const localPlugin = definePlugin({
  name: LOCAL,
  version: '1.0.0',
  description: 'Answers with no key.',
  setup: () => ({
    providers: [
      {
        name: LOCAL,
        generate: () => async () => ({
          content: 'local',
          toolCalls: [],
          usage: { prompt: 1, completion: 1, total: 2 },
        }),
        stream: () => {
          throw new Error('The fixture provider does not stream.');
        },
        rows: [{ ...vendorRows()[0]!, provider: LOCAL, model: 'one', aliases: [] }],
      },
    ],
  }),
});

const cleanups: (() => unknown)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

/** A shared home whose model calls can be held after the provider answered, before the run hears. */
async function start(options: Parameters<typeof sharedWorkspace>[1] = {}) {
  const held = { reached: Promise.withResolvers<void>(), gate: Promise.withResolvers<void>() };
  let holding: string | undefined;
  let failure: Error | undefined;
  cleanups.push(() => held.gate.resolve());
  const { resolver } = fakeProvider('answered');
  const holdable: typeof resolveProviderGenerate = (...given) => {
    const generate = resolver(...given);
    return withBackendDescriptors<typeof generate>(async (context) => {
      if (failure !== undefined) throw failure;
      const answer = await generate(context);
      if (holding === 'every' || holding === given[1].provider) {
        held.reached.resolve();
        await held.gate.promise;
      }
      return answer;
    }, readBackendDescriptors(generate));
  };
  const workspace = await sharedWorkspace(FILES, {
    ...options,
    options: {
      ...options.options,
      plugins: [
        ...workspacePlugins(),
        { descriptor: localPlugin, source: 'package', location: '@fixture/local' },
      ],
      resolveProviderGenerate: holdable,
    },
  });
  return {
    ...workspace,
    /** Holds each later model call of `provider`, or of every provider, until `release`. */
    hold: (provider?: string) => {
      holding = provider ?? 'every';
      return held.reached.promise;
    },
    /** Fails each later model call with `error`. */
    fail: (error: Error) => {
      failure = error;
    },
    release: () => {
      holding = undefined;
      held.gate.resolve();
    },
  };
}

async function rpc(workspace: Workspace, actor: string, method: string, params: object = {}) {
  const reply = await workspace.call(actor, 'POST', '/bureau/jsonrpc', {
    jsonrpc: '2.0',
    id: 1,
    method,
    params,
  });
  const body = JSON.parse(reply.text) as { result?: any; error?: unknown };
  return { result: body.result, error: body.error, text: reply.text };
}

/** Starts `agent` over HTTP as `actor`, once its model can be called, and reads the run's stream. */
async function startRun(
  workspace: Workspace,
  agent: string,
  actor = 'admin',
  content = 'Go.',
  threadId = `session-${crypto.randomUUID()}`,
) {
  await waitUntil(() => workspace.host.bureau.agents.find(agent) !== undefined, {
    message: `${agent} to be ready`,
  });
  const stream = listen(workspace, actor, `/bureau/ag-ui/agents/${agent}/run`, {
    threadId,
    runId: crypto.randomUUID(),
    messages: [{ id: crypto.randomUUID(), role: 'user', content }],
    tools: [],
    context: [],
    state: {},
    forwardedProps: {},
  });
  await waitUntil(() => /"runId":"run-[^"]+"/u.test(stream.text), { message: 'the run to start' });
  return { id: /"runId":"(run-[^"]+)"/u.exec(stream.text)![1]!, stream };
}

/** Waits for the call `held` says is held, and fails when the run ends without making it. */
async function calling(held: Promise<void>, { stream }: Awaited<ReturnType<typeof startRun>>) {
  const early = stream.ended.then(() => {
    throw new Error(`The run ended before its call was held: ${stream.text.slice(-600)}`);
  });
  await Promise.race([held, early]);
  early.catch(() => undefined);
}

/** The usage recorded for a run that ended as `status`, as Bureau itself reads it. */
async function recorded(
  workspace: Workspace,
  taskId: string,
  status: 'completed' | 'failed' = 'completed',
) {
  const { bureau } = workspace.host;
  await bureau.internals.whenTaskRecorded(taskId);
  await bureau.internals.taskRegistry.settlementWritten(taskId);
  const task = await bureau.tasks.get(taskId);
  expect(task?.status).toBe(status);
  return task?.usage;
}

/** Opens a stream as `actor`; `text` is what it has said so far. */
function listen(workspace: Workspace, actor: string, path: string, body?: object) {
  const abort = new AbortController();
  cleanups.push(() => abort.abort());
  const opened = Promise.withResolvers<void>();
  const stream = { text: '', opened: opened.promise, ended: Promise.resolve() };
  const decoder = new TextDecoder();
  stream.ended = (async () => {
    try {
      const response = await fetch(new URL(path, workspace.host.url), {
        ...(body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) }),
        headers: {
          'x-api-key': actor,
          accept: 'text/event-stream',
          'content-type': 'application/json',
        },
        signal: abort.signal,
      });
      expect(response.status, path).toBe(200);
      opened.resolve();
      for await (const chunk of response.body!)
        stream.text += decoder.decode(chunk, { stream: true });
    } catch (error) {
      if (!abort.signal.aborted) throw error;
    }
  })();
  // A stream nobody waits for ends with its host.
  stream.ended.catch((error: unknown) => opened.reject(error));
  opened.promise.catch(() => undefined);
  return stream;
}

/** Every JSON value of a Server-Sent Events body. */
const framesOf = (text: string): any[] =>
  text
    .split('\n')
    .filter((line) => line.startsWith('data: ') || line.startsWith('data:{'))
    .map((line) => JSON.parse(line.slice(line.indexOf(':') + 1)));

/** The `billing` of the `RUN_FINISHED` a stream ended on. */
function finishedBilling(text: string): unknown {
  const last = framesOf(text).at(-1);
  expect(last?.type, text.slice(-600)).toBe('RUN_FINISHED');
  return last.usage[0].billing;
}

const attachPath = (runId: string) => `/bureau/ag-ui/runs/${encodeURIComponent(runId)}`;

/** Every event stream that serves a run, as `actor`. */
function listenToRun(workspace: Workspace, actor: string, runId: string) {
  const id = encodeURIComponent(runId);
  return [
    attachPath(runId),
    `/bureau/v1/subscriptions/bureau.tasks.events?taskId=${id}`,
    `/bureau/v1/subscriptions/operative.runs.events?runId=${id}`,
  ].map((path) => listen(workspace, actor, path));
}

/** Waits until each stream has said that the run completed. */
const allFinished = (streams: readonly { readonly text: string }[]) =>
  waitUntil(() => streams.every((stream) => /RUN_FINISHED|completed/u.test(stream.text)), {
    message: 'each stream to say the run completed',
  });

/**
 * What `actor` is answered by every operation the host lists that `named` is enough to ask, but for
 * the ones that end what the others read.
 */
async function everyAnswer(workspace: Workspace, actor: string, named: Record<string, unknown>) {
  const { result: discovered } = await rpc(workspace, actor, 'rpc.discover');
  const answers = new Map<string, unknown>();
  const { methods } = discovered as { methods: { name: string; params: any[] }[] };
  for (const { name, params } of methods) {
    // The description of the interface names every value a field may hold.
    if (name === 'rpc.discover') continue;
    const required = params.filter((parameter) => parameter.required).map(({ name: key }) => key);
    if (!required.every((key) => Object.hasOwn(named, key))) continue;
    if (/\.(delete|discard\w*|forget\w*|archive|disable|test|duplicate|generate)$/u.test(name))
      continue;
    const given = Object.fromEntries(required.map((key) => [key, named[key]]));
    const { result } = await rpc(workspace, actor, name, given);
    if (result !== undefined) answers.set(name, result);
  }
  // The collection reached what it is about.
  for (const name of [
    'bureau.tasks.list',
    'bureau.tasks.get',
    'bureau.tasks.inspect',
    'bureau.tasks.cancel',
    'bureau.runs.timeline',
    'bureau.contexts.get',
    'bureau.audit.query',
  ]) {
    expect([...answers.keys()], actor).toContain(name);
  }
  return answers;
}

/** Every value held under a `billing` key in `value`, however deep. */
function billingsIn(value: unknown): unknown[] {
  if (typeof value !== 'object' || value === null) return [];
  return Object.entries(value).flatMap(([key, held]) => [
    ...(key === 'billing' ? [held] : []),
    ...billingsIn(held),
  ]);
}

async function planIdOf(workspace: Workspace): Promise<string> {
  const { result } = await workspace.operation('admin', 'list');
  const { connections } = result as { connections: { id: string; provider?: string }[] };
  return JSON.stringify(connections).includes('chatgpt')
    ? connections.find((connection) => JSON.stringify(connection).includes('chatgpt'))!.id
    : connections[0]!.id;
}

describe('who each route says a run billed', () => {
  test.each([
    [
      'a saved API key',
      'keyed',
      'api-key',
      (workspace: Workspace) =>
        workspace.host.providers.connect({
          provider: 'anthropic',
          apiKey: SAVED_KEY,
          models: ['sonnet'],
        }),
      (workspace: Workspace) => workspace.host.providers.disconnect('anthropic'),
    ],
    [
      'a deployment key',
      'keyed',
      'api-key',
      async () => undefined,
      // A saved key takes its place while the call is away.
      (workspace: Workspace) =>
        workspace.host.providers.connect({
          provider: 'anthropic',
          apiKey: SAVED_KEY,
          models: ['sonnet'],
        }),
    ],
    [
      'the ChatGPT plan',
      ON_THE_PLAN,
      'plan',
      (workspace: Workspace) => workspace.signIn('admin'),
      async (workspace: Workspace) => {
        const signedOut = await workspace.call('admin', 'DELETE', '/host/chatgpt');
        expect(signedOut.status, signedOut.text).toBe(200);
      },
    ],
    [
      'a provider that needs no key',
      'localized',
      'none',
      async () => undefined,
      async () => undefined,
    ],
  ] as const)(
    '%s, as it was when the call was sent',
    async (route, agent, billing, connect, change) => {
      const workspace = await start(
        route === 'a deployment key'
          ? { deploymentSecrets: { 'anthropic-api-key': DEPLOYMENT_KEY } }
          : {},
      );
      await connect(workspace);
      const reached = workspace.hold();
      const task = await startRun(workspace, agent);
      await calling(reached, task);
      await change(workspace);
      workspace.release();
      await task.stream.ended;

      expect(await recorded(workspace, task.id)).toMatchObject({
        billing: [billing],
        runtime: 'local',
      });
    },
  );

  test('a child agent bills what its own model does, and joins what its parent billed', async () => {
    const workspace = await start({ deploymentSecrets: { 'anthropic-api-key': DEPLOYMENT_KEY } });
    await workspace.signIn('admin');
    const reached = workspace.hold('chatgpt');
    const task = await startRun(workspace, ON_THE_PLAN);
    await calling(reached, task);
    const { children } = workspace.host.bureau;
    const child = await children.dispatch({
      parentRunId: task.id,
      agentName: 'keyed',
      input: 'Help.',
    });
    if (child.outcome !== 'started') throw new Error('expected a started child');
    await children.wait({ parentRunId: task.id, childRunId: child.child.childRunId });
    workspace.release();
    await task.stream.ended;

    expect(await recorded(workspace, task.id)).toMatchObject({
      billing: ['api-key', 'plan'],
      costIncomplete: true,
    });
  });

  test('a call that failed after it was billed says who it billed, and one with no usage nothing', async () => {
    const workspace = await start({ deploymentSecrets: { 'anthropic-api-key': DEPLOYMENT_KEY } });
    workspace.fail(
      Object.assign(new Error('The answer could not be read.'), {
        usage: { prompt: 5, completion: 2, total: 7 },
      }),
    );
    const billed = await startRun(workspace, 'keyed');
    await billed.stream.ended;
    expect(await recorded(workspace, billed.id, 'failed')).toMatchObject({
      totalTokens: 7,
      billing: ['api-key'],
    });

    workspace.fail(new Error('The call was refused.'));
    const refused = await startRun(workspace, 'keyed');
    await refused.stream.ended;
    expect(await recorded(workspace, refused.id, 'failed')).not.toHaveProperty('billing');
  });

  test('an agent whose code answers itself is unknown', async () => {
    const workspace = await start();
    const task = await startRun(workspace, 'either', 'admin', 'SHARED-KEY');
    await task.stream.ended;
    expect(await recorded(workspace, task.id)).toMatchObject({
      billing: ['unknown'],
      costIncomplete: true,
      tokensUnstated: true,
    });
  });
});

describe('who reads that a run billed the plan', () => {
  test('the holder and a member it is lent to, until the loan ends', async () => {
    const workspace = await start();
    await workspace.signIn('admin');
    const connectionId = await planIdOf(workspace);
    const toBob = { connectionId, grantee: 'team:bob' };
    const lent = await workspace.operation('admin', 'grants.create', {
      ...toBob,
      permissions: ['use'],
    });
    expect(lent.fault, lent.text).toBeUndefined();

    /** What `actor` reads of its own task, wherever a task is served. */
    const read = async (actor: string, taskId: string) => {
      const answers = {
        list: await rpc(workspace, actor, 'bureau.tasks.list'),
        get: await rpc(workspace, actor, 'bureau.tasks.get', { taskId }),
        inspect: await rpc(workspace, actor, 'bureau.tasks.inspect', { taskId }),
        cancel: await rpc(workspace, actor, 'bureau.tasks.cancel', { taskId }),
      };
      const listed = answers.list.result.tasks.find((task: any) => task.id === taskId);
      return [
        listed,
        answers.get.result,
        answers.inspect.result.task,
        answers.cancel.result.task,
      ].map((task) => task.usage.billing);
    };

    // Both are answered on the plan, and read so.
    for (const actor of ['admin', 'bob']) {
      const task = await startRun(workspace, ON_THE_PLAN, actor);
      await task.stream.ended;
      expect(finishedBilling(task.stream.text)).toEqual(['plan']);
      expect(await recorded(workspace, task.id)).toMatchObject({ billing: ['plan'] });
      expect(await read(actor, task.id)).toEqual(Array.from({ length: 4 }, () => ['plan']));
    }

    // A loan that ends after the call was sent ends what its borrower is told of the run.
    const reached = workspace.hold();
    const contextId = 'session-lent';
    const task = await startRun(workspace, ON_THE_PLAN, 'bob', 'Go.', contextId);
    const streams = listenToRun(workspace, 'bob', task.id);
    const [live] = streams;
    await calling(reached, task);
    await Promise.all(streams.map((stream) => stream.opened));
    const revoked = await workspace.operation('admin', 'grants.revoke', toBob);
    expect(revoked.fault, revoked.text).toBeUndefined();
    workspace.release();
    await task.stream.ended;
    await allFinished(streams);

    expect(await recorded(workspace, task.id)).toMatchObject({ billing: ['plan'] });
    expect(finishedBilling(live!.text)).toEqual(['unknown']);
    expect(await read('bob', task.id)).toEqual(Array.from({ length: 4 }, () => ['unknown']));

    // Nor does anything else the host answers him say that the run billed the plan.
    const late = listen(workspace, 'bob', attachPath(task.id));
    await late.ended;
    const answers = await everyAnswer(workspace, 'bob', {
      taskId: task.id,
      runId: task.id,
      contextId,
      agentName: ON_THE_PLAN,
      agentId: ON_THE_PLAN,
      id: 'keyed',
    });
    const said = [
      ...answers.values(),
      ...[task.stream, ...streams, late].map((stream) => framesOf(stream.text)),
    ].flatMap(billingsIn);
    expect(said).toContainEqual(['unknown']);
    expect(said.filter((billing) => JSON.stringify(billing).includes('plan'))).toEqual([]);
  });
});

/** The fields that hold a call's counts or a run's accounting, on an event, a step or a message. */
const COUNTS = new Set(['usage', 'stepUsage', 'totalUsage', 'tokenUsage', 'accounting']);

/**
 * Where `value` says who a call bills, other than on a served task or on `RUN_FINISHED`, whose usage
 * is the one a caller is judged for, and which alone names a cost beside it.
 */
function leaks(value: unknown, path = '$'): string[] {
  if (Array.isArray(value)) return value.flatMap((item, index) => leaks(item, `${path}[${index}]`));
  if (typeof value !== 'object' || value === null) return [];
  return Object.entries(value).flatMap(([key, held]) => [
    ...(COUNTS.has(key) &&
    typeof held === 'object' &&
    held !== null &&
    'billing' in held &&
    !('costUsd' in held)
      ? [`${path}.${key}.billing`]
      : []),
    ...leaks(held, `${path}.${key}`),
  ]);
}

test('nothing else the host answers says who a call billed, and what does names nobody', async () => {
  const hooked: unknown[] = [];
  const workspace = await start({
    deploymentSecrets: { 'anthropic-api-key': DEPLOYMENT_KEY },
    options: {
      hookFetch: (async (_url: unknown, init?: RequestInit) => {
        hooked.push(await new Response(init?.body).json());
        return new Response('ok');
      }) as unknown as typeof fetch,
    },
  });
  await workspace.signIn('admin');
  const { bureau } = workspace.host;
  const { result: catalog } = await rpc(workspace, 'admin', 'bureau.events.catalog');
  const kinds = JSON.stringify(catalog);
  const hook = await rpc(workspace, 'admin', 'bureau.hooks.create', {
    name: 'Everything',
    events: ['run.settled', 'run.completed', 'step.completed'].filter((kind) =>
      kinds.includes(`"${kind}"`),
    ),
    action: { type: 'webhook', url: 'https://hooks.example.com/receive' },
  });
  expect(hook.error, hook.text).toBeUndefined();

  const contextId = 'session-collected';
  const reached = workspace.hold();
  const chat = await startRun(workspace, ON_THE_PLAN, 'admin', 'plan', contextId);
  await calling(reached, chat);
  const runId = chat.id;
  const streams = listenToRun(workspace, 'admin', runId);
  await Promise.all(streams.map((stream) => stream.opened));
  const frames: unknown[] = [];
  cleanups.push(bureau.frames((frame) => frames.push(JSON.parse(JSON.stringify(frame)))));
  workspace.release();
  await chat.stream.ended;
  await recorded(workspace, runId);
  await allFinished(streams);

  // A regenerated answer is a message the host writes itself.
  const thread = await rpc(workspace, 'admin', 'bureau.contexts.get', { contextId });
  const history = await bureau.contexts.get(contextId);
  const messageId = history!.conversationHistory.ids.at(-1)!;
  const regenerated = await rpc(workspace, 'admin', 'bureau.contexts.regenerate', {
    commandId: 'regenerate-1',
    contextId,
    messageId,
  });
  expect(regenerated.error, regenerated.text).toBeUndefined();
  await waitUntil(() => hooked.length > 0, { message: 'a delivery' });

  const named: Record<string, unknown> = {
    taskId: runId,
    runId,
    contextId,
    agentName: ON_THE_PLAN,
    agentId: ON_THE_PLAN,
    id: 'keyed',
    hookId: hook.result.id,
    bureauId: bureau.id,
  };
  const answers = new Map<string, unknown>([
    ...(await everyAnswer(workspace, 'admin', named)),
    ['the chat', framesOf(chat.stream.text)],
    ['the saved chat', await bureau.contexts.get(contextId)],
    ['the chat before', thread.result],
    ['the live frames', frames],
    ['the deliveries', hooked],
    ...streams.map((stream, index) => [`stream ${index}`, framesOf(stream.text)] as const),
  ]);
  for (const [name, answer] of answers) {
    expect(JSON.stringify(answer)?.length, name).toBeGreaterThan(2);
  }
  // The durable history and the held run's own detail answer the host's pages and its command line.
  answers.set('the held run', bureau.tasks.detail(runId));

  expect(Object.fromEntries([...answers].map(([name, answer]) => [name, leaks(answer)]))).toEqual(
    Object.fromEntries([...answers].map(([name]) => [name, []])),
  );

  const task = await rpc(workspace, 'admin', 'bureau.tasks.get', { taskId: runId });
  const { billing, costBasis, costIncomplete, tokensUnstated, runtime } = task.result.usage;
  expect(billing).toEqual(['plan']);
  const said = JSON.stringify({ billing, costBasis, costIncomplete, tokensUnstated, runtime });
  for (const particular of [
    await planIdOf(workspace),
    DEPLOYMENT_KEY,
    LOCAL,
    'chatgpt',
    'anthropic',
    'team:admin',
  ]) {
    expect(said).not.toContain(particular);
  }
});
