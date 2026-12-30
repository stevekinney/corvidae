/**
 * One home whose ChatGPT plan and OpenAI key both offer the same model, for the tests of who pays
 * for an agent (COR-3265). Both providers are loopback servers that count every request for an
 * answer, and the issuer is a fake, so nothing leaves the machine and every credential is made up.
 *
 * Each provider answers from what it is sent, so both speak the same script: an agent whose
 * instructions say `LEAD <id>` hands its work to that agent, waits for it and then answers, one
 * whose instructions say `ASK` calls one tool and then answers, and any other one just answers.
 */
import { principalFromApiKey } from '@lostgradient/backchannel';
import { openBungalow } from '@lostgradient/bungalow';
import {
  BUREAU_SCOPES,
  createBureauHandler,
  type WorkspaceMembership,
  type WorkspaceMembershipOptions,
} from '@lostgradient/bureau';
import { createFakeIssuer } from '@lostgradient/chatgpt-sign-in/testing';
import { waitUntil } from '@lostgradient/testing/wait-until';
import { AUTHORIZATION_SCOPES } from '@lostgradient/weft';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';

import { startHost, type Host, type HostOptions } from './host.ts';

/** The model both the plan and the key offer. */
export const MODEL = 'gpt-4.1';
/** The made-up key the home is given, which no record of an agent or a run may hold. */
export const API_KEY = 'sk-test-made-up-shared-key';

export type Payer = 'plan' | 'key';
type Json = Record<string, unknown>;

/** The home's files outside the folders that hold its secrets, by relative path. */
export async function filesOf(home: string): Promise<Map<string, Buffer>> {
  const files = new Map<string, Buffer>();
  for (const entry of await readdir(home, { recursive: true, withFileTypes: true })) {
    const path = relative(home, join(entry.parentPath, entry.name));
    if (entry.isFile() && !/^(?:\.managed-)?secrets\//u.test(path))
      files.set(path, await readFile(join(home, path)));
  }
  return files;
}

/** What a provider does with the next request for an answer. */
interface Behavior {
  /** How many of the next requests fail in a way that may be retried. */
  failures: number;
  /** Waited for before each answer, so a test can change something while one is asked for. */
  gate: Promise<void> | undefined;
}

interface Turn {
  readonly text: string;
  readonly call?: { readonly name: string; readonly input: object } | undefined;
}

/** What the scripted agents answer, given the whole request and its tool results so far. */
function scripted(body: string, tools: readonly string[], results: readonly unknown[]): Turn {
  const tool = (suffix: string) => tools.find((name) => name.endsWith(suffix)) ?? suffix;
  const child = /LEAD ([a-z-]+)/u.exec(body)?.[1];
  if (child !== undefined) {
    if (results.length === 0) {
      return {
        text: '',
        call: { name: tool('child-runs-dispatch'), input: { agent: child, input: 'work' } },
      };
    }
    const childRunId = /"childRunId":"([^"]+)"/u.exec(String(results[0]))?.[1];
    if (results.length === 1 && childRunId !== undefined)
      return { text: '', call: { name: tool('child-runs-wait'), input: { childRunId } } };
    // Only whether the child answered: a guardrail stops a reply that repeats its numbers.
    return { text: String(results.at(-1)).includes('answered') ? 'led' : 'nothing came back' };
  }
  if (body.includes('ASK') && results.length === 0)
    return { text: '', call: { name: tool('child-runs-list'), input: {} } };
  return { text: 'answered' };
}

const events = (chunks: readonly string[]) =>
  new Response(chunks.join(''), { headers: { 'content-type': 'text/event-stream' } });

/** The plan's answer: the events of the Responses protocol. */
function planAnswer(body: Json, text: string): Response {
  const input = body['input'] as Json[];
  const asked = input.findLastIndex((item) => item['role'] === 'user');
  const results = input
    .slice(asked)
    .filter((item) => item['type'] === 'function_call_output')
    .map((item) => item['output']);
  const names = ((body['tools'] ?? []) as Json[]).map((tool) => String(tool['name']));
  const turn = scripted(text, names, results);
  const item =
    turn.call === undefined
      ? {
          type: 'message',
          id: `message-${crypto.randomUUID()}`,
          role: 'assistant',
          status: 'completed',
          content: [{ type: 'output_text', text: turn.text, annotations: [] }],
        }
      : {
          type: 'function_call',
          id: `item-${crypto.randomUUID()}`,
          call_id: `call-${crypto.randomUUID()}`,
          name: turn.call.name,
          arguments: JSON.stringify(turn.call.input),
          status: 'completed',
        };
  const usage = { input_tokens: 1, output_tokens: 1, total_tokens: 2 };
  const sent = [
    ...(turn.call === undefined ? [{ type: 'response.output_text.delta', delta: turn.text }] : []),
    { type: 'response.output_item.done', output_index: 0, item },
    {
      type: 'response.completed',
      response: { id: 'response-1', status: 'completed', output: [item], usage },
    },
  ];
  return events(sent.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`));
}

/** The key's answer: the chunks, or the whole, of a chat completion. */
function keyAnswer(body: Json, text: string): Response {
  const messages = body['messages'] as Json[];
  const asked = messages.findLastIndex((message) => message['role'] === 'user');
  const results = messages
    .slice(asked)
    .filter((message) => message['role'] === 'tool')
    .map((message) => message['content']);
  const names = ((body['tools'] ?? []) as { function: { name: string } }[]).map(
    (tool) => tool.function.name,
  );
  const turn = scripted(text, names, results);
  const answer = {
    id: 'completion-1',
    created: 0,
    model: MODEL,
    usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
  };
  const calls =
    turn.call === undefined
      ? undefined
      : [
          {
            index: 0,
            id: `call-${crypto.randomUUID()}`,
            type: 'function',
            function: { name: turn.call.name, arguments: JSON.stringify(turn.call.input) },
          },
        ];
  const message = { role: 'assistant', content: turn.text, ...(calls && { tool_calls: calls }) };
  const finish = calls === undefined ? 'stop' : 'tool_calls';
  if (body['stream'] !== true)
    return Response.json({
      ...answer,
      object: 'chat.completion',
      choices: [{ index: 0, message, finish_reason: finish }],
    });
  const chunk = (delta: object, reason: string | null) =>
    `data: ${JSON.stringify({
      ...answer,
      object: 'chat.completion.chunk',
      choices: [{ index: 0, delta, finish_reason: reason }],
    })}\n\n`;
  return events([chunk(message, null), chunk({}, finish), 'data: [DONE]\n\n']);
}

/** A loopback provider that keeps every request for an answer, with the credential it came with. */
function startProvider(payer: Payer) {
  const asked: { body: string; authorization: string | null }[] = [];
  const behavior: Behavior = { failures: 0, gate: undefined };
  const server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    fetch: async (request) => {
      const path = new URL(request.url).pathname;
      if (path.endsWith('/models'))
        return Response.json(
          payer === 'plan'
            ? { models: [{ slug: MODEL, display_name: 'GPT-4.1', visibility: 'list' }] }
            : { object: 'list', data: [{ id: MODEL, object: 'model' }] },
        );
      const text = await request.text();
      asked.push({ body: text, authorization: request.headers.get('authorization') });
      await behavior.gate;
      if (behavior.failures > 0) {
        behavior.failures -= 1;
        return Response.json({ error: { message: 'Try again.' } }, { status: 503 });
      }
      const body = JSON.parse(text) as Json;
      return payer === 'plan' ? planAnswer(body, text) : keyAnswer(body, text);
    },
  });
  return { asked, behavior, server, baseURL: `http://127.0.0.1:${server.port}/v1` };
}

const PEOPLE = ['admin', 'other-admin', 'bob'] as const;
export type Person = (typeof PEOPLE)[number];

/**
 * Makes the home. `members` gives it a workspace of `admin`, who signs in and so has the plan,
 * another administrator, and bob, who may use the workspace and not manage it.
 */
export async function createPayerWorld({ members = false } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'interborough-payer-'));
  const home = join(root, 'home');
  const buildDirectory = join(root, 'build');
  await mkdir(join(buildDirectory, 'assets'), { recursive: true });
  await writeFile(join(buildDirectory, 'index.html'), '<!doctype html><div id="app"></div>');
  const bungalow = await openBungalow({
    name: 'interborough',
    environment: { INTERBOROUGH_HOME: home },
  });
  const { workspaceId } = bungalow;
  bungalow.close();
  const plan = startProvider('plan');
  const key = startProvider('key');
  const issuer = await createFakeIssuer({ now: () => Date.now() });
  await writeFile(
    join(home, 'configuration.json'),
    JSON.stringify({ plugins: { openai: { configuration: { baseURL: key.baseURL } } } }),
  );

  const directory = PEOPLE.map((actorId): WorkspaceMembership & { owner: string } => ({
    version: 1,
    workspaceId,
    actorId,
    actorKind: 'user',
    owner: `team:${actorId}`,
    membershipRevision: 'revision-1',
    capabilities: actorId === 'bob' ? ['workspace:use'] : ['workspace:use', 'workspace:manage'],
  }));
  const principalOf = (subject: string) =>
    principalFromApiKey({ subject, scopes: [...AUTHORIZATION_SCOPES, ...BUREAU_SCOPES] });
  const workspace: WorkspaceMembershipOptions = {
    workspaceId,
    resolveMembership: async ({ subject }) =>
      directory.find((entry) => entry.actorId === subject) ?? null,
    resolveOwnerMembership: async (owner) =>
      directory.find((entry) => entry.owner === owner) ?? null,
  };
  const workspaceAuthentication: HostOptions['workspaceAuthentication'] = {
    authentication: { resolveApiKeyPrincipal: async (subject) => principalOf(subject) },
    workspace,
  };

  let host: Host | undefined;
  const start = async () => {
    host = await startHost({
      environment: { INTERBOROUGH_HOME: home },
      port: 0,
      buildDirectory,
      workspaceId,
      log: () => undefined,
      warn: () => undefined,
      chatgptPlan: {
        issuerFetch: issuer.fetch,
        planBaseURL: plan.baseURL,
        now: () => Date.now(),
        wait: () => Promise.resolve(),
      },
      ...(members ? { workspaceAuthentication } : {}),
    });
    return host;
  };
  const stop = async () => {
    await host?.close();
    host = undefined;
  };

  /** One request as `person`, whom a home without members never asks about. */
  const request = async (person: Person, method: string, path: string, body?: unknown) => {
    const response = await fetch(new URL(path, host!.url), {
      method,
      headers: {
        'content-type': 'application/json',
        ...(members ? { 'x-api-key': person, origin: host!.url.origin } : {}),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: response.status, text: await response.text() };
  };
  /** One operation as `person`: its result, or the error it was refused with. */
  type Answer = { result?: any; error?: { message: string; data?: Json } };
  const operation = async (person: Person, method: string, params: object = {}) => {
    const { text } = await request(person, 'POST', '/bureau/jsonrpc', {
      jsonrpc: '2.0',
      id: 1,
      method,
      params,
    });
    return JSON.parse(text) as Answer;
  };
  /**
   * One operation as `person` signed in to a browser, on the host's own Bureau: only a signed-in
   * person can make an agent whose tools ask for less than their defaults.
   */
  const signedIn = async (person: Person, method: string, params: object): Promise<Answer> => {
    const { bureau } = host!;
    const handler = createBureauHandler(bureau, {
      workspace: bureau.workspaceBinding!,
      authenticateRequest: async () => ({
        method: 'browser-session',
        principal: { ...principalOf(person), method: 'browser-session' },
      }),
    });
    const response = await handler(
      new Request('http://localhost/jsonrpc', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      }),
    );
    return (await response.json()) as Answer;
  };
  const accepted = async (person: Person, method: string, params: object = {}) => {
    const { result, error } = await operation(person, method, params);
    if (error !== undefined) throw new Error(`${method} was refused: ${JSON.stringify(error)}`);
    return result;
  };

  return {
    home,
    issuer,
    start,
    stop,
    host: () => host!,
    request,
    operation,
    accepted,
    behavior: { plan: plan.behavior, key: key.behavior },
    asked: { plan: plan.asked, key: key.asked },
    /** How many answers each payer was asked for so far. */
    counts: () => ({ plan: plan.asked.length, key: key.asked.length }),
    /** Has the administrator sign in with ChatGPT. */
    async signIn(): Promise<void> {
      const begun = await request('admin', 'POST', '/host/chatgpt/sign-in');
      const { authorizationUrl } = JSON.parse(begun.text) as { authorizationUrl: string };
      const url = new URL(authorizationUrl);
      const redirect = new URL(url.searchParams.get('redirect_uri') ?? '');
      await fetch(`${redirect.origin}${redirect.pathname}?${issuer.authorize(url)}`);
      await waitUntil(
        () =>
          host!.bureau.models
            .catalog()
            .descriptors.some(
              (row) => row.provider === 'chatgpt' && row.availability === 'available',
            ),
        { message: 'the plan to be signed in' },
      );
    },
    async signOut(): Promise<void> {
      await request('admin', 'DELETE', '/host/chatgpt');
    },
    /** Lets `person` use the administrator's plan, and answers what ends that. */
    async grantPlan(person: Person): Promise<() => Promise<void>> {
      const { connections } = await accepted('admin', 'interborough.connections.list');
      const { id: connectionId } = (connections as { id: string; provider: string }[]).find(
        (connection) => connection.provider === 'chatgpt',
      )!;
      const grant = { connectionId, grantee: `team:${person}` };
      await accepted('admin', 'interborough.connections.grants.create', {
        ...grant,
        permissions: ['use'],
      });
      return () => accepted('admin', 'interborough.connections.grants.revoke', grant);
    },
    /** Saves the made-up API key, or removes it. */
    async changeKey(method: 'PUT' | 'DELETE'): Promise<void> {
      const listed = await request('admin', 'GET', '/host/providers');
      const { configurationRevision } = JSON.parse(listed.text) as {
        configurationRevision: string | null;
      };
      const answered = await request('admin', method, '/host/providers/openai', {
        ...(method === 'PUT' ? { apiKey: API_KEY } : {}),
        operationId: crypto.randomUUID(),
        expectedRevision: configurationRevision,
      });
      if (answered.status !== 200) throw new Error(`The key was not changed: ${answered.text}`);
    },
    /** Creates an agent on `payer`'s model as `person` signed in, through the app's own operation. */
    create: (person: Person, id: string, payer: Payer, more: object = {}) =>
      // The one caller of a home without members is signed in as it is.
      (members ? signedIn : operation)(person, 'bureau.agents.definitions.create', {
        id,
        definition: definitionOn(payer, more),
      }),
    /** Sends a message to `agent` in `threadId`, and reads the whole answer. */
    chat: (person: Person, agent: string, threadId: string, content = 'go') =>
      request(person, 'POST', `/bureau/ag-ui/agents/${encodeURIComponent(agent)}/run`, {
        threadId,
        runId: crypto.randomUUID(),
        messages: [{ id: crypto.randomUUID(), role: 'user', content }],
        tools: [],
        context: [],
        state: {},
        forwardedProps: {},
      }),
    async dispose(): Promise<void> {
      await stop();
      await plan.server.stop(true);
      await key.server.stop(true);
      await rm(root, { recursive: true, force: true });
    },
  };
}

/** A definition on the model `payer` serves. */
export function definitionOn(payer: Payer, more: object = {}) {
  return {
    name: 'Agent',
    model: `${payer === 'plan' ? 'chatgpt' : 'openai'}/${MODEL}`,
    instructions: 'Answer.',
    ...more,
  };
}
