/**
 * COR-3235: the connection gate as `startHost` wires it. Members of one workspace sign in, run
 * agents on the plan and manage grants through the real host, over a plan endpoint that counts every
 * request. A host that stopped asking the gate, or asked it about the wrong member, fails here.
 */
import { principalFromApiKey } from '@lostgradient/backchannel';
import { openBungalow } from '@lostgradient/bungalow';
import { BUREAU_SCOPES, type WorkspaceMembership } from '@lostgradient/bureau';
import { createFakeIssuer } from '@lostgradient/chatgpt-sign-in/testing';
import { createAgent } from '@lostgradient/operative';
import { waitUntil } from '@lostgradient/testing/wait-until';
import { AUTHORIZATION_SCOPES } from '@lostgradient/weft';
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { startHost, type Host } from './host.ts';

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
async function sharedWorkspace() {
  const requests: string[] = [];
  const planEndpoint = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    fetch: (request) => {
      const path = new URL(request.url).pathname;
      requests.push(path);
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
  bungalow.close();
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
  const planAgent: { host?: Host } = {};
  const host = await startHost({
    environment: { INTERBOROUGH_HOME: home },
    port: 0,
    buildDirectory,
    workspaceId,
    log: () => undefined,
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
        resolveOwnerMembership: async (owner) =>
          [...directory.values()].find((entry) => entry.owner === owner) ?? null,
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
  return { host, issuer, requests, responses, directory, call, run, signIn };
}

describe('a workspace with members', () => {
  test('the plan is its signer’s: others neither manage nor spend it without a grant', async () => {
    const workspace = await sharedWorkspace();
    const { call, run, responses, signIn } = workspace;
    await signIn('admin');

    const answered = await call('admin', 'GET', '/host/connections');
    const listed = JSON.parse(answered.text) as {
      connections: Array<{ id: string; ownership: string; access: string }>;
    };
    const plan = listed.connections.find((entry) => entry.ownership === 'personal')!;
    expect(plan.access).toBe('owner');
    for (const actor of ['other-admin', 'bob']) {
      const seen = await call(actor, 'GET', '/host/connections');
      expect(seen.text).not.toContain(plan.id);
      expect(await call(actor, 'GET', `/host/connections/${plan.id}`)).toMatchObject({
        status: 404,
      });
    }
    // The settings routes an administrator reaches are the holder's alone too.
    for (const [method, path] of [
      ['GET', '/host/chatgpt'],
      ['DELETE', '/host/chatgpt'],
      ['POST', '/host/chatgpt/sign-in'],
      ['DELETE', '/host/chatgpt/sign-in'],
    ] as const)
      expect(await call('other-admin', method, path), `${method} ${path}`).toMatchObject({
        status: 403,
      });
    expect(await call('admin', 'GET', '/host/chatgpt')).toMatchObject({ status: 200 });
    // Codex asks outside any run, so in a shared workspace it is never handed the plan.
    const codex = await call('other-admin', 'GET', '/host/codex');
    expect(codex.status).toBe(200);
    expect(JSON.parse(codex.text)).not.toHaveProperty('billing');
    // Another administrator's reload asks the plan nothing.
    const asked = workspace.requests.length;
    expect(await call('other-admin', 'POST', '/host/providers/reload')).toMatchObject({
      status: 200,
    });
    expect(workspace.requests).toHaveLength(asked);

    await run('bob');
    await run('other-admin');
    expect(responses()).toBe(0);
    await run('admin');
    expect(responses()).toBe(1);

    const grants = `/host/connections/${plan.id}/grants`;
    const made = await call('admin', 'POST', grants, {
      grantee: 'team:bob',
      permissions: ['use'],
    });
    expect(made.status, made.text).toBe(200);
    await run('bob');
    expect(responses()).toBe(2);
    await run('other-admin');
    expect(responses()).toBe(2);

    expect(await call('bob', 'DELETE', `${grants}/team%3Abob`)).toMatchObject({ status: 403 });
    expect(await call('admin', 'DELETE', `${grants}/team%3Abob`)).toMatchObject({ status: 200 });
    await run('bob');
    expect(responses()).toBe(2);
    // Refusing a member spent nothing of the owner's selection.
    await run('admin');
    expect(responses()).toBe(3);

    // A disconnect ends the grants, and signing in again revives none.
    await call('admin', 'POST', grants, { grantee: 'team:bob', permissions: ['use'] });
    expect(await call('admin', 'DELETE', '/host/chatgpt')).toMatchObject({ status: 200 });
    await signIn('admin');
    expect(await call('admin', 'GET', grants)).toMatchObject({ text: '{"grants":[]}' });
    await run('bob');
    expect(responses()).toBe(3);

    // A holder who leaves cannot spend it, and an administrator may then disconnect it.
    workspace.directory.delete('admin');
    expect(await call('other-admin', 'DELETE', `/host/connections/${plan.id}`)).toMatchObject({
      status: 200,
    });
  });
});
