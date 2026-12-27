/**
 * COR-3235: one workspace with members over the real host, a fake issuer and a plan endpoint that
 * counts every request. Each suite that imports it closes what it started after every test.
 */
import { principalFromApiKey } from '@lostgradient/backchannel';
import { openBungalow } from '@lostgradient/bungalow';
import { BUREAU_SCOPES, type WorkspaceMembership } from '@lostgradient/bureau';
import { createFakeIssuer } from '@lostgradient/chatgpt-sign-in/testing';
import { createAgent } from '@lostgradient/operative';
import { waitUntil } from '@lostgradient/testing/wait-until';
import { AUTHORIZATION_SCOPES } from '@lostgradient/weft';
import { afterEach, expect } from 'bun:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { startHost, type Host, type HostOptions } from './host.ts';

const homes: string[] = [];
const hosts: Host[] = [];
const servers: Array<{ stop(force?: boolean): unknown }> = [];

afterEach(async () => {
  for (const host of hosts.splice(0)) await host.close();
  for (const server of servers.splice(0)) await server.stop(true);
  for (const home of homes.splice(0)) await rm(home, { recursive: true, force: true });
});

function streamedAnswer(): string {
  const item = {
    type: 'message',
    id: 'message-1',
    role: 'assistant',
    status: 'completed',
    content: [{ type: 'output_text', text: 'planned', annotations: [] }],
  };
  const events = [
    { type: 'response.output_text.delta', delta: 'planned' },
    { type: 'response.output_item.done', output_index: 0, item },
    {
      type: 'response.completed',
      response: {
        id: 'response-1',
        status: 'completed',
        output: [item],
        usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 },
      },
    },
  ];
  return events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join('');
}

/** A shared workspace on a local home: two administrators and one member. */
export async function sharedWorkspace(
  /** Files written into the home before the host opens, by path. */
  files: Readonly<Record<string, string>> = {},
  setup: {
    /** Keys the home's own secrets hold before the host opens, as a deployment supplies them. */
    readonly deploymentSecrets?: Readonly<Record<string, string>>;
    /** What the host is started with besides. */
    readonly options?: Pick<HostOptions, 'plugins' | 'resolveProviderGenerate' | 'hookFetch'>;
  } = {},
) {
  const requests: string[] = [];
  /** What each request of the plan's model carried. */
  const sent: string[] = [];
  const planEndpoint = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    fetch: async (request) => {
      const path = new URL(request.url).pathname;
      requests.push(path);
      if (path.endsWith('/responses')) sent.push(await request.text());
      return path.endsWith('/models')
        ? Response.json({
            models: [{ slug: 'gpt-5', display_name: 'GPT-5', visibility: 'list' }],
          })
        : new Response(streamedAnswer(), { headers: { 'content-type': 'text/event-stream' } });
    },
  });
  servers.push(planEndpoint);
  const issuer = await createFakeIssuer({ now: () => Date.now() });
  const home = await mkdtemp(join(tmpdir(), 'interborough-connections-'));
  const buildDirectory = await mkdtemp(join(tmpdir(), 'interborough-connections-build-'));
  homes.push(home, buildDirectory);
  await mkdir(join(buildDirectory, 'assets'));
  await writeFile(join(buildDirectory, 'index.html'), '<!doctype html><div id="app"></div>');
  const bungalow = await openBungalow({
    name: 'interborough',
    environment: { INTERBOROUGH_HOME: home },
  });
  const workspaceId = bungalow.workspaceId;
  for (const [key, value] of Object.entries(setup.deploymentSecrets ?? {}))
    await bungalow.deploymentSecrets.write(key, value);
  bungalow.close();
  // A file agent with no list of models, which the whole catalog is allowed.
  await mkdir(join(home, 'agents'), { recursive: true });
  await writeFile(
    join(home, 'agents', 'open.md'),
    '---\nname: Open\nmodel: anthropic/sonnet\n---\nAnswer.\n',
  );
  for (const [path, text] of Object.entries(files)) {
    await mkdir(dirname(join(home, path)), { recursive: true });
    await writeFile(join(home, path), text);
  }
  const directory = new Map<string, WorkspaceMembership>(
    ['admin', 'other-admin', 'bob'].map((actorId) => [
      actorId,
      {
        version: 1,
        workspaceId,
        actorId,
        actorKind: 'user',
        owner: `team:${actorId}`,
        membershipRevision: 'revision-1',
        capabilities: actorId.endsWith('admin')
          ? ['workspace:use', 'workspace:manage']
          : ['workspace:use'],
      },
    ]),
  );
  /** Runs before each lookup of an owner identity, for a change that lands during one request. */
  const lookups: { before: ((owner: string) => void) | undefined } = { before: undefined };
  const planAgent: { host?: Host } = {};
  /** The run of each call the `either` agent was asked for, in order. */
  const answeredRuns: string[] = [];
  /** Every line the host logged or warned. */
  const logged: string[] = [];
  const host = await startHost({
    ...setup.options,
    environment: { INTERBOROUGH_HOME: home },
    port: 0,
    buildDirectory,
    workspaceId,
    log: (message) => logged.push(message),
    warn: (message) => logged.push(message),
    chatgptPlan: {
      issuerFetch: issuer.fetch,
      planBaseURL: `http://127.0.0.1:${planEndpoint.port}/v1`,
      now: () => Date.now(),
      wait: () => Promise.resolve(),
    },
    extraAgents: {
      agents: {
        planner: createAgent({
          name: 'planner',
          generate: (context) =>
            planAgent.host!.generateFor({ provider: 'chatgpt', model: 'gpt-5' })(context),
        }),
        // Answers on a key everyone may use when the last words say so, and otherwise on the plan.
        either: createAgent({
          name: 'either',
          generate: async (context) => {
            answeredRuns.push(context.runId ?? '');
            const last = context.conversation
              .getMessages()
              .findLast((message) => message.role === 'user');
            const asked = JSON.stringify(last?.content ?? '');
            // Repeats what it was asked, as an answer about someone's message does.
            return asked.includes('SHARED-KEY')
              ? { content: `answered on the shared key: ${asked}`, toolCalls: [] }
              : planAgent.host!.generateFor({ provider: 'chatgpt', model: 'gpt-5' })(context);
          },
        }),
      },
    },
    workspaceAuthentication: {
      authentication: {
        resolveApiKeyPrincipal: async (key) =>
          principalFromApiKey({
            subject: key,
            scopes: [...AUTHORIZATION_SCOPES, ...BUREAU_SCOPES],
          }),
      },
      workspace: {
        workspaceId,
        resolveMembership: async ({ subject }) => directory.get(subject ?? '') ?? null,
        resolveOwnerMembership: async (owner) => {
          lookups.before?.(owner);
          return [...directory.values()].find((entry) => entry.owner === owner) ?? null;
        },
      },
    },
  });
  planAgent.host = host;
  hosts.push(host);

  const call = async (actor: string, method: string, path: string, body?: unknown) => {
    const response = await fetch(new URL(path, host.url), {
      method,
      headers: { 'x-api-key': actor, origin: host.url.origin, 'content-type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: response.status, text: await response.text() };
  };
  /** One connection operation, as its caller's JSON-RPC request. */
  const operation = async (actor: string, name: string, params: object = {}) => {
    const answered = await call(actor, 'POST', '/bureau/jsonrpc', {
      jsonrpc: '2.0',
      id: 1,
      method: `interborough.connections.${name}`,
      params,
    });
    // A caller with no membership is refused before the request is read as JSON-RPC.
    if (answered.status !== 200)
      return { result: undefined, fault: String(answered.status), text: answered.text };
    const body = JSON.parse(answered.text) as {
      result?: unknown;
      error?: { data?: { weftCode?: string } };
    };
    return {
      result: body.result,
      fault: body.error === undefined ? undefined : body.error.data?.weftCode,
      text: answered.text,
    };
  };
  const run = async (actor: string) => {
    const response = await fetch(new URL('/bureau/ag-ui/agents/planner/run', host.url), {
      method: 'POST',
      headers: {
        'x-api-key': actor,
        'content-type': 'application/json',
        accept: 'text/event-stream',
      },
      body: JSON.stringify({
        threadId: `session-${crypto.randomUUID()}`,
        runId: crypto.randomUUID(),
        messages: [{ id: crypto.randomUUID(), role: 'user', content: 'plan' }],
        tools: [],
        context: [],
        state: {},
        forwardedProps: {},
      }),
    });
    return response.text();
  };
  const signIn = async (actor: string) => {
    const started = await call(actor, 'POST', '/host/chatgpt/sign-in');
    expect(started.status).toBe(200);
    const url = new URL(
      (JSON.parse(started.text) as { authorizationUrl: string }).authorizationUrl,
    );
    const query = issuer.authorize(url);
    const redirect = new URL(url.searchParams.get('redirect_uri') ?? '');
    await fetch(`${redirect.origin}${redirect.pathname}?${query}`);
    await waitUntil(() =>
      host.bureau.models
        .catalog()
        .descriptors.some((row) => row.provider === 'chatgpt' && row.availability === 'available'),
    );
  };
  const responses = () => requests.filter((path) => path.endsWith('/responses')).length;
  return {
    host,
    home,
    logged,
    issuer,
    requests,
    sent,
    answeredRuns,
    responses,
    directory,
    call,
    operation,
    run,
    signIn,
    lookups,
  };
}
