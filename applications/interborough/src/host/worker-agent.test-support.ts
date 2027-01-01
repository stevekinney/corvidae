/**
 * COR-3670: a host with members whose agent files may name a paired Worker, and an OpenAI key of its
 * own that offers the same model, so a run that fell back to it would be answered and counted. The
 * provider is a loopback server, and every key is made up.
 */
import { openBungalow } from '@lostgradient/bungalow';
import { ANONYMOUS_LOCAL_OWNER, BUREAU_SCOPES } from '@lostgradient/bureau';
import { definePlugin } from '@lostgradient/interborough-plugin';
import type { GenerateContext, GenerateResponse } from '@lostgradient/operative';
import openai from '@lostgradient/plugin-openai';
import { AUTHORIZATION_SCOPES, MCP_LEGACY_PROTOCOL_VERSION } from '@lostgradient/weft';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { vendorRows } from './provider-fixtures.test-support.ts';
import {
  createBrowserSignIn,
  SHARED_ORIGIN,
} from './server-integration/browser-sign-in.test-support.ts';
import { createWorld, type Peer, type WorldOptions } from './worker-enrollment.test-support.ts';

/** The model that both the Worker and the host's own key offer. */
export const MODEL = 'gpt-4.1';
const HOST_KEY = 'sk-planted-key-of-the-host';
/** An installation that never existed. */
export const NOWHERE = '99999999-9999-4999-8999-999999999999';

/** The definition of an agent on one Worker. */
export const onWorker = (installation: string, changes: object = {}) => ({
  name: 'Agent',
  model: `worker/openai/${MODEL}`,
  worker: { installation, billing: 'api-key' },
  instructions: 'Answer.\n',
  ...changes,
});

/** The same as a file a person writes. */
export const fileOnWorker = (installation: string, billing = 'api-key', model = MODEL) =>
  [
    '---',
    'name: Agent',
    `model: worker/openai/${model}`,
    'worker:',
    `  installation: ${installation}`,
    `  billing: ${billing}`,
    '---',
    'Answer.',
    '',
  ].join('\n');

/** The definition of an agent on the host's own key. */
export const onHost = (changes: object = {}) => ({
  name: 'Agent',
  model: `openai/${MODEL}`,
  instructions: 'Answer.\n',
  ...changes,
});

/** The host's provider: it answers everything, and counts what it is asked. */
function startProvider() {
  const asked: string[] = [];
  const server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    async fetch(request) {
      if (new URL(request.url).pathname.endsWith('/models'))
        return Response.json({ object: 'list', data: [{ id: MODEL, object: 'model' }] });
      const text = await request.text();
      asked.push(text);
      const answer = {
        id: 'answer',
        created: 1,
        model: MODEL,
        usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
      };
      const message = { role: 'assistant', content: 'from the host' };
      if ((JSON.parse(text) as { stream?: boolean }).stream !== true)
        return Response.json({
          ...answer,
          object: 'chat.completion',
          choices: [{ index: 0, message, finish_reason: 'stop' }],
        });
      const chunk = {
        ...answer,
        object: 'chat.completion.chunk',
        choices: [{ index: 0, delta: message, finish_reason: 'stop' }],
      };
      return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, {
        headers: { 'content-type': 'text/event-stream' },
      });
    },
  });
  return { asked, server };
}

/** The file of an agent that hands its work to `child`, waits for it and answers `led`. */
export const fileOfLead = (child: string) =>
  [
    '---',
    'name: Lead',
    'model: script/lead',
    `children: [${child}]`,
    "tools: ['bureau:child-runs-dispatch', 'bureau:child-runs-wait']",
    "approvals: { 'bureau:child-runs-dispatch': never }",
    '---',
    `Give the work to ${child}.`,
    '',
  ].join('\n');

/** What the Worker of the test's own process answers, and what the shipped one's provider does. */
const WORKER_ANSWERS = ['Four.', 'The answer of the Worker.'];

/** The model of {@link fileOfLead}, which runs in this process: no provider is asked for it. */
const lead = async (context: GenerateContext): Promise<GenerateResponse> => {
  const messages = context.conversation.getMessages();
  const asked = messages.findLastIndex(({ role }) => role === 'user');
  const results = messages.slice(asked).filter(({ role }) => role === 'tool-result');
  const tools = context.toolbox.tools().map(({ name }) => name);
  const calling = (suffix: string, input: object) => ({
    content: '',
    toolCalls: [
      {
        id: `call-${crypto.randomUUID()}`,
        name: tools.find((name) => name.endsWith(suffix)) ?? suffix,
        arguments: input as never,
      },
    ],
  });
  const child = /Give the work to ([a-z0-9-]+)/u.exec(JSON.stringify(messages))?.[1];
  if (results.length === 0) return calling('child-runs-dispatch', { agent: child, input: 'work' });
  const childRunId = /childRunId\\*":\\*"([^"\\]+)/u.exec(JSON.stringify(results[0]))?.[1];
  if (results.length === 1) return calling('child-runs-wait', { childRunId });
  // Only the child's words: a guardrail stops a reply that repeats its numbers.
  const answered = JSON.stringify(results.at(-1));
  const words = WORKER_ANSWERS.find((answer) => answered.includes(answer)) ?? 'nothing';
  return { content: `led: ${words}`, toolCalls: [] };
};

/** What an operation answers. */
export type Answered = {
  readonly result?: any;
  readonly error?: { readonly message: string; readonly data?: Record<string, unknown> };
};

/**
 * The host, its provider, and a plugin named `shipper` whose agents a test writes. A `solo` host has
 * one person, who is asked for no sign-in and named `local`.
 */
export async function agentWorld({
  solo = false,
  providers = true,
  timers,
}: {
  readonly solo?: boolean;
  /** The timers of the host's runtime, in place of real ones. */
  readonly timers?: WorldOptions['timers'];
  /** `false` for a host with no model provider, so with no key and nothing it could ask itself. */
  readonly providers?: boolean;
} = {}) {
  const me = solo ? 'local' : 'admin';
  const provider = startProvider();
  const content = await mkdtemp(join(tmpdir(), 'interborough-worker-agent-'));
  await mkdir(join(content, 'agents'));
  const shipper = definePlugin({
    name: 'shipper',
    version: '1.0.0',
    description: 'Ships agents.',
    content: pathToFileURL(`${content}/`),
  });
  const [row] = vendorRows();
  const script = definePlugin({
    name: 'script',
    version: '1.0.0',
    description: 'A model that runs in this process.',
    secrets: ['script-api-key'],
    setup: () => ({
      providers: [
        {
          name: 'script',
          generate: () => lead,
          stream: () => {
            throw new Error('The script does not stream.');
          },
          rows: [{ ...row!, provider: 'script', model: 'lead', aliases: [] }],
        },
      ],
    }),
  });
  /** What every webhook of the host was sent, by its address. */
  const hooked: { readonly url: string; readonly body: any }[] = [];
  const people = await createBrowserSignIn([...AUTHORIZATION_SCOPES, ...BUREAU_SCOPES]);
  const world = await createWorld({
    solo,
    ...(timers === undefined ? {} : { timers }),
    async prepare(home) {
      const bungalow = await openBungalow({
        name: 'interborough',
        environment: { INTERBOROUGH_HOME: home },
      });
      if (providers) {
        await bungalow.deploymentSecrets.write('openai-api-key', HOST_KEY);
        await bungalow.deploymentSecrets.write('script-api-key', 'made-up');
      }
      bungalow.close();
      await mkdir(join(home, 'agents'), { recursive: true });
      await mkdir(join(home, 'validators'), { recursive: true });
      await writeFile(
        join(home, 'validators', 'ok.json'),
        JSON.stringify({ kind: 'match', description: 'ok', phrases: ['Four.'] }),
      );
      const baseURL = `http://127.0.0.1:${provider.server.port}/v1`;
      const plugins = providers ? { openai: { configuration: { baseURL } } } : {};
      await writeFile(join(home, 'configuration.json'), JSON.stringify({ plugins }));
    },
    host: {
      ...(solo ? {} : { sharedBrowserSignIn: people.options }),
      hookFetch: (async (url: unknown, init?: RequestInit) => {
        hooked.push({ url: String(url), body: await new Response(init?.body).json() });
        return new Response('ok');
      }) as unknown as typeof fetch,
      plugins: [
        { descriptor: shipper, source: 'package', location: '@fixture/shipper' },
        ...(providers
          ? ([
              { descriptor: openai, source: 'package', location: '@lostgradient/plugin-openai' },
              { descriptor: script, source: 'package', location: '@fixture/script' },
            ] as const)
          : []),
      ],
    },
  });

  const cookies = new Map<string, string>();
  for (const person of solo ? [] : ['admin', 'other-admin', 'bob'])
    cookies.set(person, await people.signIn(world.host().url, person));
  /** A person signed in to a browser, or `key:<member>` for an API key of theirs. */
  function credentialOf(actor: string): Record<string, string> {
    if (actor === 'local') return {};
    if (actor.startsWith('key:')) return { 'x-api-key': actor.slice('key:'.length) };
    const { host } = new URL(SHARED_ORIGIN);
    return { host, origin: SHARED_ORIGIN, cookie: cookies.get(actor)! };
  }
  const post = (actor: string, path: string, body: object) =>
    fetch(new URL(path, world.host().url), {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...credentialOf(actor) },
      body: JSON.stringify(body),
    });

  /** One operation as `actor`. */
  async function call(actor: string, method: string, params: object = {}): Promise<Answered> {
    const request = { jsonrpc: '2.0', id: 1, method, params };
    const response = await post(actor, '/bureau/jsonrpc', request);
    const text = await response.text();
    try {
      return JSON.parse(text) as Answered;
    } catch {
      return { error: { message: text, data: { httpStatus: response.status } } };
    }
  }

  /** The same as an MCP client: the answer's text, or the refusal. */
  async function callTool(actor: string, name: string): Promise<string> {
    const response = await fetch(new URL('/bureau/mcp', world.host().url), {
      method: 'POST',
      headers: {
        accept: 'application/json, text/event-stream',
        'content-type': 'application/json',
        'mcp-protocol-version': MCP_LEGACY_PROTOCOL_VERSION,
        ...credentialOf(actor),
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name, arguments: {} },
      }),
    });
    return response.text();
  }

  const fileOf = (id: string) => join(world.home, 'agents', `${id}.md`);
  const read = async (id: string) => {
    const { result } = await call(me, 'bureau.agents.definitions.get', { id });
    return result;
  };

  return Object.assign(world, {
    /** Who pairs the Workers unless a test says otherwise, and whom a run of theirs belongs to. */
    me,
    owner: solo ? ANONYMOUS_LOCAL_OWNER : `team:${me}`,
    /** What the host's own key was asked, which nothing on a Worker may add to. */
    hostAsked: provider.asked,
    hooked,
    call,
    /** A request of `actor`'s own making, which carries what shows who they are. */
    fetchAs: (actor: string, path: string, init: RequestInit = {}) =>
      fetch(new URL(path, world.host().url), {
        ...init,
        headers: { ...Object.fromEntries(new Headers(init.headers)), ...credentialOf(actor) },
      }),
    callTool,
    /** Writes an agent file by hand, as a person does, and has the host read it. */
    async put(id: string, text: string): Promise<void> {
      await writeFile(fileOf(id), text);
      await world.host().bureau.agents.refresh();
    },
    /** Has the plugin ship an agent, listed as `shipper:<id>`. */
    async ship(id: string, text: string): Promise<void> {
      await writeFile(join(content, 'agents', `${id}.md`), text);
      await world.host().bureau.agents.refresh();
    },
    bytes: (id: string) => readFile(fileOf(id), 'utf8').catch(() => undefined),
    read,
    /** The state of an agent and what a person reads about it. */
    async standing(id: string) {
      const detail = await read(id);
      return detail.problem === null
        ? detail.state
        : `${detail.problem.code}: ${detail.problem.message}`;
    },
    create: (actor: string, id: string, definition: object) =>
      call(actor, 'bureau.agents.definitions.create', { id, definition }),
    async update(actor: string, id: string, definition: object) {
      const { hash } = await read(id);
      return call(actor, 'bureau.agents.definitions.update', {
        id,
        expectedHash: hash,
        definition,
      });
    },
    async restore(actor: string, id: string, revision: number) {
      const { hash } = await read(id);
      return call(actor, 'bureau.agents.versions.restore', { id, revision, expectedHash: hash });
    },
    try: (actor: string, definition: object) =>
      call(actor, 'bureau.agents.try', { definition, message: 'Hello?' }),
    /** Sends a message in a chat, and answers the whole stream. */
    async chat(actor: string, agent: string, threadId: string, text = 'Hello?'): Promise<string> {
      const path = `/bureau/ag-ui/agents/${encodeURIComponent(agent)}/run`;
      const response = await post(actor, path, {
        threadId,
        runId: crypto.randomUUID(),
        messages: [{ id: crypto.randomUUID(), role: 'user', content: text }],
        tools: [],
        context: [],
        state: {},
        forwardedProps: {},
      });
      return `${response.status} ${await response.text()}`;
    },
    /** Drains a connected Worker, or takes it back, as an operator does. */
    drain(own: Peer, method: 'drain' | 'resume' = 'drain'): void {
      const { registry } = world.host().server;
      if (method === 'drain')
        registry.markWorkerDraining(own.installationId, { updatedAt: world.clock.now() });
      else registry.clearWorkerDrain(own.installationId);
    },
    async dispose(): Promise<void> {
      await world.close();
      await people.stop();
      await provider.server.stop(true);
      await rm(content, { recursive: true, force: true });
    },
  });
}

/** See {@link agentWorld}. */
export type AgentWorld = Awaited<ReturnType<typeof agentWorld>>;
